import type { RemoteWorkSession } from '../../../services/remoteWorkApi';

export type RemoteWorkReminderItem = { key: string; title: string; body: string; href: string; label: string };
export const remoteNotificationScope = (companyId: number, userId: number) => `${companyId}:${userId}`;
const prefix = 'n3xtime:remote-notifications:';
export const notificationPreferenceEvent = 'n3xtime:remote-notifications-change';

export function getRemoteWorkReminder(session: RemoteWorkSession | null | undefined): RemoteWorkReminderItem | null {
  if (!session || ['paused', 'unavailable'].includes(session.clock_state)) return null;
  const href = `/dashboard/remote-work?view=mine&date=${session.work_date}`;
  const create = (key: string, title: string, body: string, label: string) => {
    const anchor = key.startsWith('clarification:') ? 'clarification' : key.replace(':', '-');
    return { key: `${session.id}:${key}`, title, body, href: `${href}#remote-${anchor}`, label };
  };
  if (session.review_state === 'clarification_requested') return create(`clarification:${session.events.filter(event => event.kind === 'clarification_request').slice(-1)[0]?.id ?? 0}`, 'Sua jornada precisa de um esclarecimento', 'Acesse o N3xTime para ler o pedido da liderança e responder.', 'Responder esclarecimento');
  const due = session.check_ins.find(checkIn => checkIn.state === 'due');
  if (due) return create(`check-in:${due.id}`, 'Hora de atualizar sua jornada', 'Uma confirmação de atividade está disponível. Acesse o N3xTime para responder.', 'Confirmar atividade');
  if (!session.plan) return create('plan', 'Qual é o plano para hoje?', 'Seu ponto está salvo. Acesse o N3xTime e informe o planejamento da jornada remota.', 'Informar planejamento');
  if (session.clock_state === 'ended' && !session.submitted_at) return create('delivery', 'Compartilhe as entregas do dia', 'Sua saída está registrada. Acesse o N3xTime para informar as entregas e os impedimentos.', 'Registrar entregas');
  const missed = session.check_ins.find(checkIn => checkIn.state === 'missed');
  return missed ? create(`check-in:${missed.id}`, 'Há uma confirmação para esclarecer', 'Acesse o N3xTime para informar a atividade e o contexto da resposta fora do prazo.', 'Informar atividade e contexto') : null;
}

export function desktopNotificationSupport() {
  return typeof window !== 'undefined' && window.isSecureContext && 'Notification' in window && 'serviceWorker' in navigator;
}
export function desktopRemindersEnabled(scope: string) {
  try { return localStorage.getItem(`${prefix}enabled:${scope}`) === 'true'; } catch { return false; }
}
export function setDesktopRemindersEnabled(scope: string, enabled: boolean) {
  localStorage.setItem(`${prefix}enabled:${scope}`, String(enabled));
  window.dispatchEvent(new Event(notificationPreferenceEvent));
}
export async function remoteNotificationRegistration() {
  const registration = await navigator.serviceWorker.register('/remote-work-notifications-sw.js', { scope: '/remote-work-notifications/' });
  if (!registration.active) await new Promise<void>((resolve, reject) => {
    const worker = registration.installing ?? registration.waiting;
    if (!worker) { reject(new Error('Não foi possível preparar os lembretes.')); return; }
    const cleanup = () => { window.clearTimeout(timeout); worker.removeEventListener('statechange', changed); };
    const changed = () => { if (worker.state === 'activated') { cleanup(); resolve(); } else if (worker.state === 'redundant') { cleanup(); reject(new Error('Não foi possível preparar os lembretes.')); } };
    const timeout = window.setTimeout(() => { cleanup(); reject(new Error('A preparação dos lembretes demorou. Tente novamente.')); }, 10_000);
    worker.addEventListener('statechange', changed);
    changed();
  });
  return registration;
}

type NotificationHistory = { at: number; count: number };
// Claim before awaiting the worker, so other tabs see the pending send.
export async function deliverRemoteReminder(storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>, scope: string, reminder: RemoteWorkReminderItem, repeatMinutes: number, show: () => Promise<void>, now = Date.now()) {
  const key = `${prefix}sent:${scope}:${reminder.key}`;
  let previous: NotificationHistory | null = null;
  try { previous = JSON.parse(storage.getItem(key) ?? 'null'); } catch { /* Treat a damaged entry as unsent. */ }
  if (previous && (previous.count >= 3 || now - previous.at < repeatMinutes * 60_000)) return false;
  const lease = JSON.stringify({ at: now, count: previous?.count ?? 0 });
  storage.setItem(key, lease);
  try {
    await show();
    storage.setItem(key, JSON.stringify({ at: now, count: (previous?.count ?? 0) + 1 }));
    return true;
  } catch (error) {
    if (storage.getItem(key) === lease) {
      if (previous) storage.setItem(key, JSON.stringify(previous));
      else storage.removeItem(key);
    }
    throw error;
  }
}

export async function showRemoteReminder(scope: string, reminder: RemoteWorkReminderItem, stillAllowed: () => boolean = () => true) {
  const registration = await remoteNotificationRegistration();
  if (!stillAllowed() || Notification.permission !== 'granted') throw new Error('Envio de lembrete cancelado.');
  const options: NotificationOptions & { renotify: boolean; timestamp: number } = { body: reminder.body, icon: '/favicon_n3_4.png', tag: `remote-work:${scope}:${reminder.key}`, renotify: true, data: { href: reminder.href, scope }, timestamp: Date.now() };
  await registration.showNotification(reminder.title, options);
}
