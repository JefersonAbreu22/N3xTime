import { Response } from 'express';
import { z } from 'zod';
import { AuthRequest } from '../middlewares/authMiddleware.js';
import { CompanyProfile } from '../models/CompanyProfile.js';
import { User } from '../models/User.js';
import { AuditService } from '../services/AuditService.js';
import { SmtpDiagnosticError, sendSmtpDiagnosticEmail } from '../services/SmtpDiagnosticService.js';
import { getSmtpConfigurationStatus } from '../services/SmtpService.js';
import { DailyAttendanceEmail } from '../models/DailyAttendanceEmail.js';
import { attemptDailyAttendanceEmail, isDailyAttendanceEmailEnabled, MAX_AUTOMATIC_ATTEMPTS, DAILY_ATTENDANCE_RETRY_MINUTES } from '../services/DailyAttendanceEmailService.js';
import { DAILY_ATTENDANCE_CRON, DAILY_ATTENDANCE_TIME_ZONE } from '../services/DailyAttendanceReportService.js';
import { dateOnlySchema } from '../validation/dateOnly.js';

const dailyEmailFields = ['id', 'leader_id', 'report_date', 'recipient', 'status', 'attempt_count', 'employee_count', 'no_marks_count',
  'attempted_at', 'next_attempt_at', 'sent_at', 'message_id', 'smtp_response', 'smtp_code', 'error_message', 'created_at', 'updated_at'];

export const getDailyAttendanceEmails = async (req: AuthRequest, res: Response) => {
  const query = z.object({ date: dateOnlySchema.optional(), limit: z.coerce.number().int().min(1).max(200).default(50) }).safeParse(req.query);
  if (!query.success) return res.status(400).json({ success: false, error: 'Informe uma data e um limite válidos.' });
  try {
    const logs = await DailyAttendanceEmail.findAll({
      where: query.data.date ? { report_date: query.data.date } : {}, attributes: dailyEmailFields,
      include: [{ model: User, as: 'leader', attributes: ['id', 'name'], required: false }],
      order: [['report_date', 'DESC'], ['id', 'DESC']], limit: query.data.limit,
    });
    const smtp = getSmtpConfigurationStatus();
    return res.json({ success: true, data: { enabled: isDailyAttendanceEmailEnabled(), time: '22:30', timezone: DAILY_ATTENDANCE_TIME_ZONE,
      cron: DAILY_ATTENDANCE_CRON, smtpConfigured: smtp.configured, from: smtp.from, maxAutomaticAttempts: MAX_AUTOMATIC_ATTEMPTS, retryMinutes: DAILY_ATTENDANCE_RETRY_MINUTES, logs } });
  } catch (error) {
    console.error('Daily attendance email history failed:', (error as Error).message);
    return res.status(500).json({ success: false, error: 'Não foi possível consultar os relatórios diários. Verifique se a migration foi aplicada.' });
  }
};

export const retryDailyAttendanceEmail = async (req: AuthRequest, res: Response) => {
  const input = z.object({ id: z.coerce.number().int().positive(), acknowledgeDuplicateRisk: z.boolean().default(false) })
    .safeParse({ id: req.params.id, acknowledgeDuplicateRisk: req.body?.acknowledgeDuplicateRisk });
  if (!input.success) return res.status(400).json({ success: false, error: 'Envio ou confirmação inválidos.' });
  try {
    const row = await attemptDailyAttendanceEmail(input.data.id, { manual: true, acknowledgeDuplicateRisk: input.data.acknowledgeDuplicateRisk });
    await AuditService.log({ user_id: req.user!.id, action: 'RETRY_DAILY_ATTENDANCE_EMAIL', entity_name: 'daily_attendance_emails', entity_id: row!.id,
      new_value: { status: row!.status, recipient: row!.recipient, report_date: row!.report_date, acknowledged_duplicate_risk: input.data.acknowledgeDuplicateRisk } }, req);
    return res.json({ success: true, data: { id: row!.id, status: row!.status }, message: row!.status === 'sent' ? 'Relatório aceito pelo servidor SMTP.' : 'Tentativa registrada. Confira o resultado no histórico.' });
  } catch (error) {
    const status = (error as { statusCode?: number }).statusCode;
    return res.status(status === 404 || status === 409 ? status : 500).json({ success: false,
      error: status === 404 || status === 409 ? (error as Error).message : 'Não foi possível repetir o envio do relatório.' });
  }
};

const testEmailSchema = z.object({
  recipient: z.string().trim().email('Informe um e-mail válido.').max(255),
});

export const getSmtpStatus = async (_req: AuthRequest, res: Response) => {
  return res.json({ success: true, data: getSmtpConfigurationStatus() });
};

export const sendSmtpTestEmail = async (req: AuthRequest, res: Response) => {
  const parsed = testEmailSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ success: false, error: parsed.error.issues[0]?.message || 'Destinatário inválido.' });
  }

  const adminId = Number(req.user?.id);
  try {
    const [admin, company] = await Promise.all([
      User.findByPk(adminId, { attributes: ['id', 'name'] }),
      CompanyProfile.findOne({ attributes: ['trade_name', 'legal_name'] }),
    ]);
    if (!admin) return res.status(403).json({ success: false, error: 'Administrador não encontrado.' });

    const companyName = company?.trade_name || company?.legal_name || 'N3xtime';
    const result = await sendSmtpDiagnosticEmail({
      recipient: parsed.data.recipient,
      requestedBy: admin.name,
      companyName,
    });

    await AuditService.log({
      user_id: admin.id,
      action: 'SMTP_TEST_SENT',
      entity_name: 'smtp_diagnostic',
      new_value: {
        recipient: result.recipient,
        messageId: result.messageId,
        smtpResponse: result.smtpResponse,
        durationMs: result.durationMs,
      },
    }, req);

    return res.json({
      success: true,
      message: `E-mail de teste enviado para ${result.recipient}.`,
      data: result,
    });
  } catch (error) {
    const diagnostic = error instanceof SmtpDiagnosticError
      ? error
      : new SmtpDiagnosticError('Não foi possível concluir o teste SMTP.', 'sending', null, 0);

    await AuditService.log({
      user_id: adminId || null,
      action: 'SMTP_TEST_FAILED',
      entity_name: 'smtp_diagnostic',
      new_value: {
        recipient: parsed.data.recipient,
        stage: diagnostic.stage,
        smtpCode: diagnostic.smtpCode,
        error: diagnostic.message,
        durationMs: diagnostic.durationMs,
      },
    }, req);

    console.error(`SMTP diagnostic failed at ${diagnostic.stage}:`, diagnostic.message);
    return res.status(diagnostic.stage === 'configuration' ? 503 : 502).json({
      success: false,
      error: diagnostic.message,
      data: {
        stage: diagnostic.stage,
        smtpCode: diagnostic.smtpCode,
        durationMs: diagnostic.durationMs,
      },
    });
  }
};
