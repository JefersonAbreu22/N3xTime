import { Op, type Transaction } from 'sequelize';
import { sequelize } from '../config/database.js';
import { RemoteWorkPolicy, RemoteWorkSession, RemoteWorkCheckIn, RemoteWorkEvent, RemoteWorkAttachment } from '../models/RemoteWork.js';
import { TimeRecord } from '../models/TimeRecord.js';
import { User } from '../models/User.js';
import { buildRemoteWorkTimeline, checkpointSchedule, remoteWorkCheckpointCount, remoteWorkDate } from './RemoteWorkTimeline.js';
import { resolveRemoteWorkRequirement } from './RemoteWorkRequirement.js';

export const DEFAULT_REMOTE_WORK_POLICY = { enabled: false, enabled_since: null, default_details_required: true, desktop_notifications_enabled: true, reminder_minutes: 10, requirements_changed_at: null, interval_minutes: 120, response_minutes: 20, retention_days: 180 };
export const remoteWorkPolicyView = (policy: RemoteWorkPolicy | null) => {
  const data = policy?.toJSON() ?? { ...DEFAULT_REMOTE_WORK_POLICY };
  delete data.max_check_ins;
  return data;
};
export class RemoteWorkError extends Error {
  constructor(public statusCode: number, message: string) { super(message); }
}
export const dateBounds = (date: string) => ({ start: new Date(`${date}T00:00:00-03:00`), end: new Date(`${date}T23:59:59.999-03:00`) });
export const getRemoteWorkPolicy = async (transaction?: Transaction) => await RemoteWorkPolicy.findOne({ transaction });

// Reconcile with the actual time records, including lunch and rejected punches.
// The evidence ledger never changes attendance, bank hours or payroll.
export async function syncRemoteWorkSession(userId: number, date = remoteWorkDate(), now = new Date(), transaction?: Transaction): Promise<RemoteWorkSession | null> {
  if (!transaction) return sequelize.transaction(tx => syncRemoteWorkSession(userId, date, now, tx));
  const user = await User.findByPk(userId, { transaction, lock: transaction.LOCK.UPDATE });
  if (!user) return null;
  const policy = await getRemoteWorkPolicy(transaction);
  let session = await RemoteWorkSession.findOne({ where: { user_id: userId, work_date: date }, transaction, lock: transaction.LOCK.UPDATE });
  if (!session && !resolveRemoteWorkRequirement(user, policy).required) return null;
  const bounds = dateBounds(date);
  const records = await TimeRecord.findAll({ where: { user_id: userId, record_time: { [Op.between]: [bounds.start, bounds.end] } }, order: [['record_time', 'ASC'], ['id', 'ASC']], transaction });
  const timeline = session && !session.entry_record_id ? null : buildRemoteWorkTimeline(records, now, session?.entry_record_id, bounds.end);
  if (!session) {
    const effectiveSince = Math.max(new Date(policy?.enabled_since ?? now).getTime(), user.remote_work_detail_changed_at ? new Date(user.remote_work_detail_changed_at).getTime() : 0,
      user.remote_work_detail_mode === 'inherit' && policy?.requirements_changed_at ? new Date(policy.requirements_changed_at).getTime() : 0);
    if (!timeline || !policy?.enabled_since || timeline.startedAt.getTime() < effectiveSince || timeline.startedAt.getTime() + policy.retention_days * 86_400_000 <= now.getTime()) return null;
    session = await RemoteWorkSession.create({ user_id: userId, work_date: date, entry_record_id: timeline.entry.id, started_at: timeline.startedAt,
      // Zero marks continuous confirmations. Positive snapshots belong to legacy sessions.
      interval_minutes: policy.interval_minutes, response_minutes: policy.response_minutes, max_check_ins: 0,
      retention_until: new Date(timeline.startedAt.getTime() + policy.retention_days * 86_400_000),
    }, { transaction });
  }
  if (new Date(session.retention_until) <= now) return null;
  // An old day without an exit is incomplete, never several days of continuous work.
  // Preserve the missing exit; do not manufacture a time record or an ended_at value.
  const incompletePastDay = Boolean(timeline && !timeline.endedAt && now > bounds.end);
  const clockState = incompletePastDay ? 'unavailable' : timeline?.phase ?? 'unavailable';
  const endedAt = timeline?.endedAt ?? null;
  const timestamp = (value?: Date | null) => value ? new Date(value).getTime() : null;
  const startedAt = timeline?.startedAt ?? session.started_at;
  if (session.clock_state !== clockState || timestamp(session.ended_at) !== timestamp(endedAt) || timestamp(session.started_at) !== timestamp(startedAt)) {
    await session.update({ clock_state: clockState, started_at: startedAt, ended_at: endedAt }, { transaction });
  }
  const checkIns = await RemoteWorkCheckIn.findAll({ where: { session_id: session.id }, transaction });
  if (timeline) {
    const existing = new Set(checkIns.map(checkIn => checkIn.ordinal));
    const count = remoteWorkCheckpointCount(incompletePastDay ? { ...timeline, phase: 'ended' } : timeline, session.interval_minutes, session.max_check_ins);
    for (let ordinal = 1; ordinal <= count; ordinal++) {
      if (!existing.has(ordinal)) checkIns.push(await RemoteWorkCheckIn.create({ session_id: session.id, ordinal }, { transaction }));
    }
  }
  for (const checkIn of checkIns) {
    // The original confirmation time and punctuality remain immutable evidence.
    if (checkIn.responded_at) continue;
    const schedule = timeline ? checkpointSchedule(timeline, checkIn.ordinal, session.interval_minutes, session.response_minutes) : null;
    const next = { due_at: schedule?.due_at ?? null, expires_at: schedule?.expires_at ?? null, cancelled: !schedule || schedule.cancelled || incompletePastDay && !schedule.elapsed };
    if (timestamp(checkIn.due_at) !== timestamp(next.due_at) || timestamp(checkIn.expires_at) !== timestamp(next.expires_at) || checkIn.cancelled !== next.cancelled) await checkIn.update(next, { transaction });
  }
  return session;
}

// Used after a successful punch. Failure is deferred without asking for another punch.
export async function saveRemoteWorkEntryPlan(sessionId: number, userId: number, body: string, now = new Date()) {
  return sequelize.transaction(async transaction => {
    await User.findByPk(userId, { transaction, lock: transaction.LOCK.UPDATE });
    const session = await RemoteWorkSession.findOne({ where: { id: sessionId, user_id: userId }, transaction, lock: transaction.LOCK.UPDATE });
    if (!session || new Date(session.retention_until) <= now) throw new RemoteWorkError(404, 'Jornada não encontrada.');
    if (session.plan === body) return;
    await session.update({ plan: body, planned_at: session.planned_at ?? now, review_state: pendingRemoteWorkReview(session) }, { transaction });
    await RemoteWorkEvent.create({ session_id: session.id, actor_id: userId, kind: 'plan', body }, { transaction });
  });
}

export function checkInState(checkIn: RemoteWorkCheckIn, session: RemoteWorkSession, now: Date) {
  if (checkIn.responded_at) return checkIn.on_time ? 'answered' : 'answered_late';
  if (checkIn.cancelled) return 'cancelled';
  if (!checkIn.due_at || new Date(checkIn.due_at) > now) return session.clock_state === 'paused' ? 'paused' : 'scheduled';
  if (session.clock_state === 'ended' || session.clock_state === 'unavailable' || checkIn.expires_at && new Date(checkIn.expires_at) < now) return 'missed';
  return session.clock_state === 'paused' ? 'paused' : 'due';
}

export const pendingRemoteWorkReview = (session: Pick<RemoteWorkSession, 'review_state'>) => session.review_state === 'clarification_requested' ? 'clarification_requested' : 'pending';

export async function serializeRemoteWorkSession(session: RemoteWorkSession, now = new Date(), transaction?: Transaction) {
  const [checkIns, events, worker, entry, attachments] = await Promise.all([
    RemoteWorkCheckIn.findAll({ where: { session_id: session.id }, order: [['ordinal', 'ASC']], transaction }),
    RemoteWorkEvent.findAll({ where: { session_id: session.id }, order: [['created_at', 'ASC'], ['id', 'ASC']], transaction }),
    User.findByPk(session.user_id, { attributes: ['id', 'name', 'department_id'], transaction }),
    session.entry_record_id ? TimeRecord.findByPk(session.entry_record_id, { attributes: ['status'], transaction }) : null,
    RemoteWorkAttachment.findAll({ where: { session_id: session.id }, attributes: ['id', 'session_id', 'event_id', 'check_in_id', 'stage', 'filename', 'mime_type', 'byte_size', 'created_at'], order: [['id', 'ASC']], transaction }),
  ]);
  const actors = await User.findAll({ where: { id: { [Op.in]: [...new Set(events.map(event => event.actor_id).filter(Boolean))] } }, attributes: ['id', 'name'], transaction });
  const names = new Map(actors.map(actor => [actor.id, actor.name]));
  const confirmations = checkIns.map(checkIn => ({ ...checkIn.toJSON(), state: checkInState(checkIn, session, now) }));
  return { ...session.toJSON(), worker_name: worker?.name ?? 'Colaborador', department_id: worker?.department_id ?? null, entry_status: entry?.status ?? null,
    check_ins: confirmations, attachments: attachments.map(file => file.toJSON()), events: events.map(event => ({ ...event.toJSON(), actor_name: names.get(event.actor_id) ?? 'Usuário indisponível' })),
    counts: { scheduled: confirmations.filter(item => item.state !== 'cancelled').length, answered: confirmations.filter(item => item.state === 'answered').length, late: confirmations.filter(item => item.state === 'answered_late').length, missing: confirmations.filter(item => item.state === 'missed').length },
  };
}

export async function answerRemoteWorkCheckIn(session: RemoteWorkSession, checkInId: number, activity: string, explanation: string | undefined, now: Date, transaction: Transaction) {
  const checkIn = await RemoteWorkCheckIn.findOne({ where: { id: checkInId, session_id: session.id }, transaction, lock: transaction.LOCK.UPDATE });
  if (!checkIn) throw new RemoteWorkError(404, 'Confirmação não encontrada.');
  if (checkIn.responded_at) {
    if (checkIn.activity === activity && (checkIn.explanation ?? '') === (explanation ?? '')) return checkIn;
    throw new RemoteWorkError(409, 'Esta confirmação já foi respondida. O horário e a resposta original foram preservados.');
  }
  const state = checkInState(checkIn, session, now);
  if (!['due', 'missed'].includes(state)) throw new RemoteWorkError(409, state === 'paused' ? 'As confirmações estão pausadas durante o intervalo.' : 'Esta confirmação ainda não está disponível.');
  if (state === 'missed' && (!explanation || explanation.trim().length < 10)) throw new RemoteWorkError(409, 'Explique por que não foi possível confirmar dentro da janela de resposta.');
  await checkIn.update({ activity, explanation: explanation || null, responded_at: now, on_time: state === 'due' }, { transaction });
  await session.update({ review_state: pendingRemoteWorkReview(session) }, { transaction });
  return checkIn;
}
