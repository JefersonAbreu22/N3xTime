import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildRemoteWorkTimeline, checkpointSchedule, remoteWorkCheckpointCount, remoteWorkDate, type ClockEvent } from '../services/RemoteWorkTimeline.js';

const at = (time: string) => new Date(`2026-10-20T${time}:00-03:00`);
const event = (id: number, type: string, time: string, overrides: Partial<ClockEvent> = {}): ClockEvent => ({ id, record_type: type, record_time: at(time), method: 'web', status: 'valid', ...overrides });

test('confirmações seguem tempo de jornada e a janela de resposta pausa no almoço', () => {
  const records = [event(1, 'entry', '08:00'), event(2, 'lunch_start', '10:00')];
  const paused = buildRemoteWorkTimeline(records, at('10:30'))!;
  assert.equal(paused.phase, 'paused');
  assert.equal(checkpointSchedule(paused, 1, 120, 20).due_at?.getTime(), at('10:00').getTime());
  assert.equal(checkpointSchedule(paused, 1, 120, 20).expires_at, null);
  records.push(event(3, 'lunch_end', '11:00'));
  const resumed = buildRemoteWorkTimeline(records, at('11:10'))!;
  assert.equal(resumed.activeMs / 60_000, 130);
  assert.equal(checkpointSchedule(resumed, 1, 120, 20).expires_at?.getTime(), at('11:20').getTime());
  assert.equal(checkpointSchedule(resumed, 2, 120, 20).due_at?.getTime(), at('13:00').getTime());
});
test('saída dispensa confirmações ainda não alcançadas e mantém as anteriores para revisão', () => {
  const timeline = buildRemoteWorkTimeline([event(1, 'entry', '08:00'), event(2, 'exit', '11:00')], at('18:00'))!;
  assert.equal(timeline.phase, 'ended');
  assert.equal(timeline.activeMs / 60_000, 180);
  assert.equal(checkpointSchedule(timeline, 1, 120, 20).cancelled, false);
  assert.equal(checkpointSchedule(timeline, 1, 120, 20).late, true);
  assert.equal(checkpointSchedule(timeline, 2, 120, 20).cancelled, true);
});
test('pausa antes da confirmação não dispara aviso enquanto estiver no intervalo', () => {
  const timeline = buildRemoteWorkTimeline([event(1, 'entry', '08:00'), event(2, 'lunch_start', '09:00')], at('12:00'))!;
  assert.equal(checkpointSchedule(timeline, 1, 120, 20).due_at, null);
  assert.equal(checkpointSchedule(timeline, 1, 120, 20).elapsed, false);
});
test('marcação rejeitada ou futura não produz jornada e registro presencial não inicia acompanhamento remoto', () => {
  assert.equal(buildRemoteWorkTimeline([event(1, 'entry', '08:00', { status: 'rejected' })], at('09:00')), null);
  assert.equal(buildRemoteWorkTimeline([event(1, 'entry', '10:00')], at('09:00')), null);
  assert.equal(buildRemoteWorkTimeline([event(1, 'entry', '08:00', { method: 'facial' })], at('09:00')), null);
});
test('marcação de origem preserva o vínculo após ajuste de método e desaparece se for rejeitada', () => {
  const record = event(1, 'entry', '08:00', { method: 'manual' });
  assert.equal(buildRemoteWorkTimeline([record], at('09:00'), 1)?.entry.id, 1);
  assert.equal(buildRemoteWorkTimeline([{ ...record, status: 'rejected' }], at('09:00'), 1), null);
});
test('São Paulo determina o dia do acompanhamento após a virada UTC', () => {
  assert.equal(remoteWorkDate(new Date('2026-10-21T01:00:00Z')), '2026-10-20');
});

test('confirmações contínuas ultrapassam quatro e geram apenas os horários alcançados e o próximo', () => {
  const records = [event(1, 'entry', '08:00')];
  assert.equal(remoteWorkCheckpointCount(buildRemoteWorkTimeline(records, at('08:05'))!, 60, 0), 1);
  assert.equal(remoteWorkCheckpointCount(buildRemoteWorkTimeline(records, at('14:05'))!, 60, 0), 7);
  assert.equal(remoteWorkCheckpointCount(buildRemoteWorkTimeline(records, at('14:05'))!, 60, 3), 3);
  assert.equal(checkpointSchedule(buildRemoteWorkTimeline(records, at('14:05'))!, 6, 60, 20).due_at?.getTime(), at('14:00').getTime());
});

test('geração progressiva respeita almoço, limite configurado e saída', () => {
  const records = [event(1, 'entry', '08:00'), event(2, 'lunch_start', '10:00')];
  assert.equal(remoteWorkCheckpointCount(buildRemoteWorkTimeline(records, at('12:00'))!, 60, 0), 3);
  records.push(event(3, 'lunch_end', '13:00'), event(4, 'exit', '15:30'));
  const ended = buildRemoteWorkTimeline(records, at('18:00'))!;
  assert.equal(remoteWorkCheckpointCount(ended, 60, 0), 4);
  assert.equal(remoteWorkCheckpointCount(ended, 60, 2), 2);
  assert.equal(remoteWorkCheckpointCount(buildRemoteWorkTimeline([event(1, 'entry', '08:00'), event(2, 'exit', '08:15')], at('09:00'))!, 60, 0), 0);
});

test('consulta histórica limita o tempo ao dia consultado sem inventar uma saída', () => {
  const end = new Date('2026-10-20T23:59:59.999-03:00');
  const now = new Date('2026-10-24T12:00:00-03:00');
  const timeline = buildRemoteWorkTimeline([event(1, 'entry', '08:00')], now, undefined, end)!;
  assert.equal(timeline.activeMs, end.getTime() - at('08:00').getTime());
  assert.equal(timeline.endedAt, null);
  assert.equal(timeline.phase, 'working');
  assert.equal(remoteWorkCheckpointCount({ ...timeline, phase: 'ended' }, 60, 0), 15);
});
