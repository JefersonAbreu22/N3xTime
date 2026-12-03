import type { Response } from 'express';
import { Op } from 'sequelize';
import { z } from 'zod';
import type { AuthRequest } from '../middlewares/authMiddleware.js';
import { sequelize } from '../config/database.js';
import { Company, User, TimeRecord } from '../models/index.js';
import { RemoteWorkPolicy, RemoteWorkSession, RemoteWorkEvent, RemoteWorkAttachment } from '../models/RemoteWork.js';
import { remoteWorkPolicyView, RemoteWorkError, answerRemoteWorkCheckIn, dateBounds, getRemoteWorkPolicy, pendingRemoteWorkReview, serializeRemoteWorkSession, syncRemoteWorkSession } from '../services/RemoteWorkService.js';
import { remoteWorkDate } from '../services/RemoteWorkTimeline.js';
import { getManagedUserIds, isManagerResponsibleForUser } from '../utils/leadership.js';
import { dateOnlySchema } from '../validation/dateOnly.js';
import { AuditService } from '../services/AuditService.js';
import { TenantReferenceError } from '../tenancy/tenantReferenceGuard.js';
import { resolveRemoteWorkRequirement } from '../services/RemoteWorkRequirement.js';
import { remotePrintFiles, storeRemoteWorkPrints } from '../services/RemoteWorkAttachmentService.js';
import { getAvailableRecordTypes } from '../utils/timeRecordSequence.js';

const policySchema = z.object({ enabled: z.boolean(), default_details_required: z.boolean().default(true), desktop_notifications_enabled: z.boolean().default(true), reminder_minutes: z.number().int().min(5).max(60).default(10), interval_minutes: z.number().int().min(60).max(240), response_minutes: z.number().int().min(10).max(60), retention_days: z.number().int().min(30).max(730) }).refine(value => value.response_minutes < value.interval_minutes, 'A janela de resposta deve ser menor que o intervalo entre confirmações.');
const text = z.string().trim().min(10, 'Descreva a atividade com pelo menos 10 caracteres.').max(4000);
const note = z.string().trim().min(10, 'Informe uma observação com pelo menos 10 caracteres.').max(2000);
const link = z.string().trim().url('Informe um link válido.').max(2048).refine(value => { try { return ['http:', 'https:'].includes(new URL(value).protocol); } catch { return false; } }, 'Use links HTTP ou HTTPS.');
const contentSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('plan'), body: text }),
  z.object({ action: z.literal('delivery'), body: text, blockers: z.string().trim().max(2000).optional().default(''), links: z.array(link).max(5).optional().default([]) }),
  z.object({ action: z.literal('reply'), body: note }),
]);
const reviewSchema = z.object({ action: z.enum(['request_clarification', 'review']), body: note });
const answerSchema = z.object({ activity: text, explanation: z.string().trim().max(2000).optional() });
const positiveId = z.coerce.number().int().positive();

export const remoteWorkHandler = (fn: (req: AuthRequest, res: Response) => Promise<unknown>) => async (req: AuthRequest, res: Response) => {
  try { await fn(req, res); } catch (error) {
    if (error instanceof z.ZodError) return res.status(400).json({ success: false, error: error.issues[0]?.message ?? 'Dados inválidos.' });
    if (error instanceof RemoteWorkError || error instanceof TenantReferenceError) return res.status(error.statusCode).json({ success: false, error: error.message });
    console.error('Remote work error:', { name: (error as Error)?.name, message: (error as Error)?.message });
    const missingTable = (error as { original?: { code?: string } })?.original?.code === 'ER_NO_SUCH_TABLE';
    return res.status(missingTable ? 503 : 500).json({ success: false, error: missingTable ? 'A jornada remota ainda não foi disponibilizada neste servidor.' : 'Não foi possível concluir esta operação da jornada remota.' });
  }
};

export const readRemoteWorkPolicy = async (_req: AuthRequest, res: Response) => res.json({ success: true, data: remoteWorkPolicyView(await getRemoteWorkPolicy()) });
export const updateRemoteWorkPolicy = async (req: AuthRequest, res: Response) => {
  if (req.user?.role !== 'admin') throw new RemoteWorkError(403, 'Somente o administrador pode configurar a jornada remota.');
  const payload = policySchema.parse(req.body);
  const policy = await sequelize.transaction(async transaction => {
    await Company.findByPk(req.user!.companyId, { transaction, lock: transaction.LOCK.UPDATE });
    const previous = await getRemoteWorkPolicy(transaction);
    const values = { ...payload, max_check_ins: 0, enabled_since: payload.enabled && !previous?.enabled ? new Date() : previous?.enabled_since ?? null,
      requirements_changed_at: previous && previous.default_details_required !== payload.default_details_required ? new Date() : previous?.requirements_changed_at ?? null };
    return previous ? previous.update(values, { transaction }) : RemoteWorkPolicy.create(values, { transaction });
  });
  await AuditService.log({ user_id: req.user.id, action: 'CONFIGURE_REMOTE_WORK', entity_name: 'remote_work_policies', entity_id: policy.id, new_value: payload }, req);
  return res.json({ success: true, data: remoteWorkPolicyView(policy), message: 'Regras salvas para novas jornadas. Lembretes seguem a configuração atual.' });
};

export const getMyRemoteWork = async (req: AuthRequest, res: Response) => {
  const date = dateOnlySchema.parse(req.query.date ?? remoteWorkDate());
  const now = new Date();
  const session = await syncRemoteWorkSession(req.user!.id, date, now);
  const bounds = dateBounds(remoteWorkDate(now));
  const [policy, worker, recent, punches] = await Promise.all([getRemoteWorkPolicy(), User.findByPk(req.user!.id), RemoteWorkSession.findAll({ where: { user_id: req.user!.id, retention_until: { [Op.gt]: now } }, attributes: ['id', 'work_date', 'clock_state', 'submitted_at', 'review_state'], order: [['work_date', 'DESC']], limit: 30 }),
    TimeRecord.findAll({ where: { user_id: req.user!.id, status: { [Op.ne]: 'rejected' }, record_time: { [Op.between]: [bounds.start, bounds.end] } }, attributes: ['record_type'] })]);
  const availableRecordTypes = getAvailableRecordTypes(punches.map(punch => punch.record_type));
  const nextRecordType = availableRecordTypes[0] ?? null;
  const requirement = worker ? resolveRemoteWorkRequirement(worker, policy) : { required: false, mode: 'inherit', reason: 'not_eligible' };
  return res.json({ success: true, data: { policy: remoteWorkPolicyView(policy), requirement, next_record_type: nextRecordType, available_record_types: availableRecordTypes, session: session ? await serializeRemoteWorkSession(session, now) : null, recent, server_time: now } });
};

const permitted = async (req: AuthRequest, user: User, permission: 'view_time_records' | 'approve_requests') => req.user?.role === 'admin' || req.user?.role === 'manager' && await isManagerResponsibleForUser(req.user.id, null, user, permission);

export const listRemoteWork = async (req: AuthRequest, res: Response) => {
  if (!['admin', 'manager'].includes(req.user!.role)) throw new RemoteWorkError(403, 'Acesso restrito à gestão.');
  const start = dateOnlySchema.parse(req.query.startDate ?? remoteWorkDate());
  const end = dateOnlySchema.parse(req.query.endDate ?? start);
  if (start > end || new Date(end).getTime() - new Date(start).getTime() > 30 * 86_400_000) throw new RemoteWorkError(400, 'Selecione um período de até 31 dias.');
  const managedIds = req.user!.role === 'manager' ? await getManagedUserIds(req.user!.id, null, 'view_time_records') : null;
  const filterId = req.query.userId ? positiveId.parse(req.query.userId) : null;
  if (filterId && managedIds && !managedIds.includes(filterId)) throw new RemoteWorkError(404, 'Colaborador não encontrado no escopo atual.');
  const ids = filterId ? [filterId] : managedIds;
  const userFilter = ids ? { user_id: { [Op.in]: ids } } : {};
  const now = new Date();
  const policy = await getRemoteWorkPolicy();
  const existing = await RemoteWorkSession.findAll({ where: { ...userFilter, work_date: { [Op.between]: [start, end] }, retention_until: { [Op.gt]: now } }, order: [['work_date', 'DESC'], ['id', 'DESC']], limit: 201 });
  const candidates = new Map(existing.map(session => [`${session.user_id}:${session.work_date}`, { userId: session.user_id, date: session.work_date }]));
  if (policy?.enabled) {
    const records = await TimeRecord.findAll({ where: { ...userFilter, method: 'web', record_type: 'entry', status: { [Op.ne]: 'rejected' }, record_time: { [Op.between]: [dateBounds(start).start, dateBounds(end).end], [Op.gte]: policy.enabled_since } }, attributes: ['user_id', 'record_time'], order: [['record_time', 'DESC']], limit: 201 });
    for (const record of records) candidates.set(`${record.user_id}:${remoteWorkDate(new Date(record.record_time))}`, { userId: record.user_id, date: remoteWorkDate(new Date(record.record_time)) });
  }
  const data = [];
  const reviewIds = req.user!.role === 'manager' ? new Set(await getManagedUserIds(req.user!.id, null, 'approve_requests')) : null;
  const orderedCandidates = [...candidates.values()].sort((a, b) => b.date.localeCompare(a.date) || a.userId - b.userId);
  for (const candidate of orderedCandidates.slice(0, 200)) {
    const session = await syncRemoteWorkSession(candidate.userId, candidate.date, now);
    if (session) data.push({ ...await serializeRemoteWorkSession(session, now), can_review: session.user_id !== req.user!.id && (reviewIds === null || reviewIds.has(session.user_id)) });
  }
  return res.json({ success: true, data, truncated: candidates.size > 200, server_time: now });
};

export const saveRemoteWorkContent = async (req: AuthRequest, res: Response) => {
  const id = positiveId.parse(req.params.id);
  let input = req.body;
  if (req.is('multipart/form-data') && typeof req.body.links === 'string') {
    try { input = { ...req.body, links: JSON.parse(req.body.links) }; } catch { throw new RemoteWorkError(400, 'Links inválidos.'); }
  }
  const payload = contentSchema.parse(input);
  const files = remotePrintFiles(req.files);
  const now = new Date();
  const result = await sequelize.transaction(async transaction => {
    await User.findByPk(req.user!.id, { transaction, lock: transaction.LOCK.UPDATE });
    const session = await RemoteWorkSession.findOne({ where: { id, user_id: req.user!.id, retention_until: { [Op.gt]: now } }, transaction, lock: transaction.LOCK.UPDATE });
    if (!session) throw new RemoteWorkError(404, 'Jornada não encontrada.');
    if (payload.action === 'reply' && session.review_state !== 'clarification_requested') throw new RemoteWorkError(409, 'Não há pedido de esclarecimento aguardando sua resposta.');
    const attachments = await storeRemoteWorkPrints(session, payload.action, files, transaction);
    if (payload.action === 'plan') {
      if (session.plan === payload.body && !attachments.length) return session;
      await session.update({ plan: payload.body, planned_at: session.planned_at ?? now, review_state: pendingRemoteWorkReview(session) }, { transaction });
    } else if (payload.action === 'delivery') {
      if (session.deliveries === payload.body && (session.blockers ?? '') === payload.blockers && JSON.stringify(session.links ?? []) === JSON.stringify(payload.links) && !attachments.length) return session;
      await session.update({ deliveries: payload.body, blockers: payload.blockers || null, links: payload.links, submitted_at: now, review_state: pendingRemoteWorkReview(session) }, { transaction });
    } else await session.update({ review_state: 'replied' }, { transaction });
    const event = await RemoteWorkEvent.create({ session_id: id, actor_id: req.user!.id, kind: payload.action === 'reply' ? 'clarification_reply' : payload.action,
      body: payload.action === 'delivery' ? `${payload.body}${payload.blockers ? `\n\nImpedimentos: ${payload.blockers}` : ''}${payload.links.length ? `\n\nReferências:\n${payload.links.join('\n')}` : ''}` : payload.body }, { transaction });
    for (const attachment of attachments) await attachment.update({ event_id: event.id }, { transaction });
    return session;
  });
  await AuditService.log({ user_id: req.user!.id, action: `REMOTE_WORK_${payload.action.toUpperCase()}`, entity_name: 'remote_work_sessions', entity_id: id }, req);
  return res.json({ success: true, data: await serializeRemoteWorkSession(result, now), message: 'Registro salvo no histórico da jornada.' });
};

export const confirmRemoteWork = async (req: AuthRequest, res: Response) => {
  const id = positiveId.parse(req.params.id);
  const checkInId = positiveId.parse(req.params.checkInId);
  const payload = answerSchema.parse(req.body);
  const files = remotePrintFiles(req.files);
  const now = new Date();
  const session = await sequelize.transaction(async transaction => {
    await User.findByPk(req.user!.id, { transaction, lock: transaction.LOCK.UPDATE });
    const current = await RemoteWorkSession.findOne({ where: { id, user_id: req.user!.id, retention_until: { [Op.gt]: now } }, transaction, lock: transaction.LOCK.UPDATE });
    if (!current) throw new RemoteWorkError(404, 'Jornada não encontrada.');
    const synced = await syncRemoteWorkSession(current.user_id, current.work_date, now, transaction);
    if (!synced) throw new RemoteWorkError(409, 'Esta jornada não está disponível para confirmação.');
    await answerRemoteWorkCheckIn(synced, checkInId, payload.activity, payload.explanation, now, transaction);
    const attachments = await storeRemoteWorkPrints(synced, 'check_in', files, transaction, checkInId);
    if (attachments.length) await synced.update({ review_state: pendingRemoteWorkReview(synced) }, { transaction });
    return synced;
  });
  await AuditService.log({ user_id: req.user!.id, action: 'REMOTE_WORK_CONFIRM', entity_name: 'remote_work_check_ins', entity_id: checkInId }, req);
  return res.json({ success: true, data: await serializeRemoteWorkSession(session, now), message: 'Confirmação registrada com o horário do servidor.' });
};

export const readRemoteWorkAttachment = async (req: AuthRequest, res: Response) => {
  const id = positiveId.parse(req.params.id);
  const attachmentId = positiveId.parse(req.params.attachmentId);
  const session = await RemoteWorkSession.findOne({ where: { id, retention_until: { [Op.gt]: new Date() } } });
  if (!session) throw new RemoteWorkError(404, 'Print não encontrado ou prazo de retenção encerrado.');
  if (session.user_id !== req.user!.id) {
    const worker = await User.findByPk(session.user_id);
    if (!worker || !await permitted(req, worker, 'view_time_records')) throw new RemoteWorkError(404, 'Print não encontrado.');
  }
  const file = await RemoteWorkAttachment.scope('withFileData').findOne({ where: { id: attachmentId, session_id: id } });
  if (!file) throw new RemoteWorkError(404, 'Print não encontrado.');
  const extension = file.mime_type === 'image/png' ? 'png' : file.mime_type === 'image/jpeg' ? 'jpg' : 'webp';
  res.set({ 'Content-Type': file.mime_type, 'Content-Length': String(file.byte_size), 'Content-Disposition': `inline; filename="print-${file.id}.${extension}"`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
  return res.send(file.file_data);
};

export const reviewRemoteWork = async (req: AuthRequest, res: Response) => {
  const id = positiveId.parse(req.params.id);
  const payload = reviewSchema.parse(req.body);
  const now = new Date();
  const session = await sequelize.transaction(async transaction => {
    const current = await RemoteWorkSession.findOne({ where: { id, retention_until: { [Op.gt]: now } }, transaction, lock: transaction.LOCK.UPDATE });
    if (!current) throw new RemoteWorkError(404, 'Jornada não encontrada.');
    const worker = await User.findByPk(current.user_id, { transaction });
    if (!worker || current.user_id === req.user!.id || !await permitted(req, worker, 'approve_requests')) throw new RemoteWorkError(403, 'Sem permissão para revisar esta jornada.');
    await current.update({ review_state: payload.action === 'review' ? 'reviewed' : 'clarification_requested' }, { transaction });
    await RemoteWorkEvent.create({ session_id: id, actor_id: req.user!.id, kind: payload.action === 'review' ? 'review' : 'clarification_request', body: payload.body }, { transaction });
    return current;
  });
  await AuditService.log({ user_id: req.user!.id, action: payload.action === 'review' ? 'REVIEW_REMOTE_WORK' : 'CLARIFY_REMOTE_WORK', entity_name: 'remote_work_sessions', entity_id: id }, req);
  return res.json({ success: true, data: await serializeRemoteWorkSession(session, now), message: 'Revisão registrada. Os registros de ponto e o saldo não foram alterados.' });
};
