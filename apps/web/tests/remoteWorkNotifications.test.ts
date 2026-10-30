import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import vm from 'node:vm';
import { deliverRemoteReminder, getRemoteWorkReminder, remoteNotificationScope, showRemoteReminder } from '../src/components/dashboard/remote-work/remoteWorkNotifications';
import type { RemoteWorkSession } from '../src/services/remoteWorkApi';
import { remoteConfirmationProgress } from '../src/components/dashboard/remote-work/remoteWorkUtils';

const session = (patch: Partial<RemoteWorkSession> = {}) => ({ id: 12, work_date: '2026-10-20', clock_state: 'working', plan: 'Texto privado que não deve aparecer no aviso.', check_ins: [], events: [], review_state: 'pending', ...patch }) as RemoteWorkSession;
const reminder = getRemoteWorkReminder(session({ plan: null }))!;
const memory = () => { const data = new Map<string, string>(); return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); }, removeItem: (key: string) => { data.delete(key); } }; };

test('progresso conta confirmações exigidas sem tratar a próxima e as dispensadas como pendências', () => {
  const current = session({ check_ins: ['answered', 'answered_late', 'missed', 'due', 'scheduled', 'paused', 'cancelled'].map((state, id) => ({ id, state })) as RemoteWorkSession['check_ins'] });
  assert.deepEqual(remoteConfirmationProgress(current), { required: 4, answered: 2 });
});
test('lembretes priorizam resposta disponível e esclarecimento, sem expor descrições privadas', () => {
  const due = { id: 4, state: 'due' } as RemoteWorkSession['check_ins'][number];
  const current = getRemoteWorkReminder(session({ plan: null, check_ins: [due] }))!;
  assert.match(current.key, /check-in:4/);
  assert.equal(current.href, '/dashboard/remote-work?view=mine&date=2026-10-20#remote-check-in-4');
  assert.doesNotMatch(JSON.stringify(current), /Texto privado/);
  const clarification = getRemoteWorkReminder(session({ review_state: 'clarification_requested', events: [{ id: 9, kind: 'clarification_request' }] as RemoteWorkSession['events'], check_ins: [due] }))!;
  assert.match(clarification.key, /clarification:9/);
});
test('almoço, marcação indisponível e jornada completa não geram lembrete', () => {
  for (const clock_state of ['paused', 'unavailable'] as const) assert.equal(getRemoteWorkReminder(session({ clock_state, plan: null })), null);
  assert.equal(getRemoteWorkReminder(session({ clock_state: 'ended', submitted_at: '2026-10-20T21:00:00Z' })), null);
  assert.equal(getRemoteWorkReminder(null), null);
  assert.match(getRemoteWorkReminder(session({ clock_state: 'ended' }))!.key, /delivery/);
});
test('cooldown evita duplicações e limita três avisos por pendência', async () => {
  const storage = memory(); let sends = 0; const show = async () => { sends++; };
  const start = 1_000_000;
  assert.equal(await deliverRemoteReminder(storage, '1:2', reminder, 10, show, start), true);
  assert.equal(await deliverRemoteReminder(storage, '1:2', reminder, 10, show, start + 30_000), false);
  assert.equal(await deliverRemoteReminder(storage, '1:2', reminder, 10, show, start + 600_000), true);
  assert.equal(await deliverRemoteReminder(storage, '1:2', reminder, 10, show, start + 1_200_000), true);
  assert.equal(await deliverRemoteReminder(storage, '1:2', reminder, 10, show, start + 1_800_000), false);
  assert.equal(sends, 3);
});
test('falha de exibição libera nova tentativa e empresas/usuários têm histórico separado', async () => {
  const storage = memory(); const now = 10_000;
  await assert.rejects(deliverRemoteReminder(storage, remoteNotificationScope(1, 2), reminder, 10, async () => { throw new Error('permission revoked'); }, now));
  for (const scope of ['1:2', '2:2', '1:3']) assert.equal(await deliverRemoteReminder(storage, scope, reminder, 10, async () => {}, now), true);
});
test('dois envios concorrentes compartilham a reserva antes da exibição assíncrona', async () => {
  const storage = memory(); let release!: () => void; let sent = 0;
  const pending = deliverRemoteReminder(storage, '1:2', reminder, 10, () => new Promise<void>(resolve => { sent++; release = resolve; }), 1000);
  assert.equal(await deliverRemoteReminder(storage, '1:2', reminder, 10, async () => { sent++; }, 1000), false);
  release(); assert.equal(await pending, true); assert.equal(sent, 1);
});
test('exibição usa worker dedicado e revalida autorização após preparar o navegador', async () => {
  const descriptors = new Map(['navigator', 'Notification'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const calls: unknown[][] = [];
  const registration = { active: {}, showNotification: async (...args: unknown[]) => { calls.push(args); } };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { serviceWorker: { register: async (script: string, options: unknown) => { calls.push([script, options]); return registration; } } } });
  const permission = { permission: 'granted' };
  Object.defineProperty(globalThis, 'Notification', { configurable: true, value: permission });
  try {
    await showRemoteReminder('1:2', reminder);
    assert.equal(calls[0][0], '/remote-work-notifications-sw.js');
    assert.deepEqual(calls[0][1], { scope: '/remote-work-notifications/' });
    assert.equal((calls[1][1] as any).data.scope, '1:2');
    assert.equal((calls[1][1] as any).data.href, reminder.href);
    calls.length = 0;
    await assert.rejects(showRemoteReminder('1:2', reminder, () => false));
    assert.equal(calls.length, 1, 'Mudança de conta cancela a exibição após registrar o worker.');
    permission.permission = 'denied';
    await assert.rejects(showRemoteReminder('1:2', reminder));
  } finally {
    for (const [key, descriptor] of descriptors) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
  }
});
test('clique do aviso foca o sistema e transporta escopo; URLs externas são rejeitadas', async () => {
  const handlers = new Map<string, (event: any) => void>(); const messages: unknown[] = [];
  const context = { self: { location: { origin: 'https://example.test' }, addEventListener: (type: string, callback: (event: any) => void) => handlers.set(type, callback), clients: { matchAll: async () => [{ url: 'https://example.test/dashboard/my-point', focus: async () => messages.push('focused'), postMessage: (data: unknown) => messages.push(data) }], openWindow: async (url: string) => messages.push(url) } }, URL };
  vm.runInNewContext(fs.readFileSync(new URL('../public/remote-work-notifications-sw.js', import.meta.url), 'utf8'), context);
  let pending: Promise<unknown> | undefined;
  const click = handlers.get('notificationclick')!;
  click({ notification: { close: () => {}, data: { href: reminder.href, scope: '1:2' } }, waitUntil: (promise: Promise<unknown>) => { pending = promise; } });
  await pending;
  assert.equal(messages[0], 'focused');
  assert.equal((messages[1] as any).scope, '1:2');
  const length = messages.length;
  click({ notification: { close: () => {}, data: { href: 'https://evil.invalid/dashboard/remote-work', scope: '1:2' } }, waitUntil: () => { throw new Error('external URL'); } });
  assert.equal(messages.length, length);
});
