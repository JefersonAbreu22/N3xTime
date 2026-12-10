import cron from 'node-cron';
import { Op } from 'sequelize';
import { z } from 'zod';
import { sequelize } from '../config/database.js';
import { Company } from '../models/Company.js';
import { DailyAttendanceEmail } from '../models/DailyAttendanceEmail.js';
import { User } from '../models/User.js';
import { runWithTenant, runWithoutTenant } from '../tenancy/tenantContext.js';
import { attendanceCutoff, attendanceDate, buildDailyAttendanceReport, buildDailyAttendanceXlsx, DAILY_ATTENDANCE_CRON, DAILY_ATTENDANCE_TIME_ZONE, getDailyAttendanceEmployees, renderDailyAttendanceEmail } from './DailyAttendanceReportService.js';
import { createSmtpTransport, getSmtpConfiguration, getSmtpErrorDetails } from './SmtpService.js';

export const MAX_AUTOMATIC_ATTEMPTS = 3;
export const DAILY_ATTENDANCE_RETRY_MINUTES = 10;
const RETRY_DELAY_MS = DAILY_ATTENDANCE_RETRY_MINUTES * 60_000;
const STALE_SENDING_MS = 15 * 60_000;
export const isDailyAttendanceEmailEnabled = () => String(process.env.DISABLE_DAILY_ATTENDANCE_EMAIL || '').trim().toLowerCase() !== 'true';
const conflict = (message: string) => Object.assign(new Error(message), { statusCode: 409 });

export const isUncertainSmtpFailure = (error: unknown) => {
  const smtp = error as { command?: string; code?: string; responseCode?: number };
  if (smtp.responseCode >= 400 && smtp.responseCode <= 599) return false;
  return smtp.command === 'DATA' || (!smtp.command && ['ETIMEDOUT', 'ECONNRESET', 'ESOCKET', 'EPIPE'].includes(smtp.code));
};

export const attemptDailyAttendanceEmail = async (id: number, options: { manual?: boolean; acknowledgeDuplicateRisk?: boolean; now?: Date } = {}) => {
  if (!isDailyAttendanceEmailEnabled()) throw conflict('O envio diário de ponto está desabilitado pela configuração do servidor.');
  const now = options.now ?? new Date();
  const delivery = await sequelize.transaction(async transaction => {
    const row = await DailyAttendanceEmail.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!row) throw Object.assign(new Error('Envio não encontrado nesta empresa.'), { statusCode: 404 });
    if (options.manual) {
      if (!['failed', 'uncertain'].includes(row.status)) throw conflict('Somente envios com falha ou resultado incerto podem ser tentados novamente.');
      if (row.status === 'uncertain' && !options.acknowledgeDuplicateRisk) throw conflict('Confirme o risco de duplicidade antes de repetir um envio com resultado incerto.');
    } else if (!['pending', 'failed'].includes(row.status) || row.attempt_count >= MAX_AUTOMATIC_ATTEMPTS
      || row.next_attempt_at && new Date(row.next_attempt_at) > now) return null;
    await row.update({ status: 'sending', attempt_count: row.attempt_count + 1, attempted_at: now, next_attempt_at: null, error_message: null, smtp_code: null }, { transaction });
    return row;
  });
  if (!delivery) return null;

  let smtpStarted = false;
  let smtpAccepted = false;
  try {
    const [company, leader] = await Promise.all([
      Company.findByPk(delivery.company_id, { attributes: ['id', 'status'] }),
      User.findByPk(delivery.leader_id),
    ]);
    if (company?.status !== 'active' || !leader || leader.status !== 'active' || leader.role !== 'manager') {
      return delivery.update({ status: 'skipped', error_message: 'Empresa ou líder não está ativo para receber o relatório.' });
    }
    const employees = await getDailyAttendanceEmployees(leader.id, delivery.report_date);
    if (!employees.length) return delivery.update({ status: 'skipped', error_message: 'O líder não possui colaboradores com controle de ponto e permissão de consulta no escopo atual.' });
    const recipient = z.string().trim().email('O líder não possui um e-mail válido no perfil.').parse(leader.email);
    const allowedIds = new Set(employees.map(user => user.id));
    const snapshot = delivery.payload ?? await buildDailyAttendanceReport(leader, delivery.report_date, employees);
    // Never resend data for employees the recipient can no longer access.
    const report = { ...snapshot, leaderName: leader.name, rows: snapshot.rows.filter(row => allowedIds.has(row.userId)) };
    if (!report.rows.length) return delivery.update({ status: 'skipped', error_message: 'Os colaboradores deste comprovante não estão mais sob responsabilidade do líder.' });
    await delivery.update({ recipient, payload: report, employee_count: report.rows.length, no_marks_count: report.rows.filter(row => !row.recordCount).length });
    const content = renderDailyAttendanceEmail(report);
    const attachment = await buildDailyAttendanceXlsx(report);
    const smtp = getSmtpConfiguration();
    const transport = createSmtpTransport(smtp);
    smtpStarted = true;
    const result = await transport.sendMail({
      from: smtp.from, to: { name: leader.name, address: recipient }, ...content,
      attachments: [{ filename: `ponto-diario-${report.date}.xlsx`, content: attachment, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }],
    });
    if (!result.accepted?.some(address => String(address).toLowerCase() === recipient.toLowerCase())) {
      throw Object.assign(new Error('O servidor SMTP não aceitou o destinatário do relatório.'), { code: 'EENVELOPE', responseCode: 550 });
    }
    smtpAccepted = true;
    return await delivery.update({ status: 'sent', sent_at: options.now ?? new Date(), message_id: result.messageId || null, smtp_response: result.response || null, smtp_code: null, error_message: null });
  } catch (error) {
    const uncertain = smtpAccepted || smtpStarted && isUncertainSmtpFailure(error);
    const details = error instanceof z.ZodError ? { message: error.issues[0]?.message ?? 'E-mail do líder inválido.', code: 'INVALID_RECIPIENT' } : getSmtpErrorDetails(error);
    const nextAttempt = !uncertain && delivery.attempt_count < MAX_AUTOMATIC_ATTEMPTS ? new Date(now.getTime() + RETRY_DELAY_MS) : null;
    // If persistence fails after SMTP acceptance, leave the durable sending state.
    // Recovery marks it uncertain instead of automatically duplicating the email.
    await delivery.update({ status: uncertain ? 'uncertain' : 'failed', error_message: details.message, smtp_code: details.code, next_attempt_at: nextAttempt })
      .catch(logError => console.error('Unable to persist daily attendance email outcome:', { deliveryId: delivery.id, error: (logError as Error).message }));
    console.error('Daily attendance email failed:', { deliveryId: delivery.id, companyId: delivery.company_id, uncertain, error: details.message });
    return delivery;
  }
};

const processCompanyDailyAttendance = async (companyId: number, now: Date) => runWithTenant(companyId, async () => {
  const date = attendanceDate(now);
  // On restart, catch up today's scheduled delivery only after its scheduled time.
  if (now >= attendanceCutoff(date)) {
    const leaders = await User.findAll({ where: { status: 'active', role: 'manager' }, attributes: ['id'] });
    for (const leader of leaders) {
      if (await DailyAttendanceEmail.findOne({ where: { leader_id: leader.id, report_date: date }, attributes: ['id'] })) continue;
      if (!(await getDailyAttendanceEmployees(leader.id, date)).length) continue;
      await DailyAttendanceEmail.findOrCreate({ where: { leader_id: leader.id, report_date: date }, defaults: { leader_id: leader.id, report_date: date, status: 'pending', attempt_count: 0 } });
    }
  }
  await DailyAttendanceEmail.update({ status: 'uncertain', next_attempt_at: null, error_message: 'A execução foi interrompida sem confirmação do resultado SMTP. Confira antes de tentar novamente.' }, {
    where: { status: 'sending', attempted_at: { [Op.lt]: new Date(now.getTime() - STALE_SENDING_MS) } },
  });
  const queue = await DailyAttendanceEmail.findAll({ where: {
    status: { [Op.in]: ['pending', 'failed'] }, attempt_count: { [Op.lt]: MAX_AUTOMATIC_ATTEMPTS },
    [Op.or]: [{ next_attempt_at: null }, { next_attempt_at: { [Op.lte]: now } }],
  }, attributes: ['id'], order: [['created_at', 'ASC']], limit: 100 });
  for (const row of queue) {
    try { await attemptDailyAttendanceEmail(row.id); }
    catch (error) { console.error('Daily attendance queue item failed:', { id: row.id, error: (error as Error).message }); }
  }
});

export const dispatchDailyAttendanceEmails = async (now = new Date()) => {
  if (!isDailyAttendanceEmailEnabled()) return;
  const companies = await runWithoutTenant(() => Company.findAll({ where: { status: 'active' }, attributes: ['id'], order: [['id', 'ASC']] }));
  for (const company of companies) {
    try { await processCompanyDailyAttendance(company.id, now); }
    catch (error) { console.error('Daily attendance company dispatch failed:', { companyId: company.id, error: (error as Error).message }); }
  }
};

export const startDailyAttendanceEmailJobs = () => {
  let running = false;
  const run = async () => {
    if (running || !isDailyAttendanceEmailEnabled()) return;
    running = true;
    try { await dispatchDailyAttendanceEmails(); }
    catch (error) { console.error('Daily attendance scheduler failed:', (error as Error).message); }
    finally { running = false; }
  };
  const daily = cron.schedule(DAILY_ATTENDANCE_CRON, () => { void run(); }, { timezone: DAILY_ATTENDANCE_TIME_ZONE });
  const retries = cron.schedule('*/5 * * * *', () => { void run(); }, { timezone: DAILY_ATTENDANCE_TIME_ZONE });
  void run();
  return { stop() { daily.stop(); retries.stop(); } };
};
