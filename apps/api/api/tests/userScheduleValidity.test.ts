import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Response } from 'express';
import { Op, type Transaction } from 'sequelize';
import { sequelize } from '../config/database.js';
import { listTeam, updateUser } from '../controllers/userController.js';
import type { AuthRequest } from '../middlewares/authMiddleware.js';
import { BiometricSample, MonthlyClosing, User, UserScheduleVersion, WorkSchedule } from '../models/index.js';
import { buildAttendanceMetrics } from '../services/AttendanceMetricsService.js';
import { AuditService } from '../services/AuditService.js';
import { runWithTenant } from '../tenancy/tenantContext.js';

test('corrige a vigência salva sem duplicar a jornada e reapura a carga desde o novo início', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-18T15:00:00Z') });
  const schedule = (id: number, exit_time: string) => WorkSchedule.build({
    id, entry_time: '08:00', exit_time, lunch_duration: 60, work_days: [1, 2, 3, 4, 5],
  });
  const previous = schedule(1, '17:00');
  const current = schedule(2, '16:00');
  const future = schedule(3, '18:00');
  const employee = User.build({ id: 20, name: 'Colaborador', role: 'employee', schedule_id: future.id });
  const version = (id: number, effective_from: string, plan: WorkSchedule) => {
    const row = UserScheduleVersion.build({ id, user_id: employee.id, effective_from, schedule_id: plan.id });
    row.schedule = plan;
    return row;
  };
  const active = version(2, '2026-12-18', current);
  const versions = [version(1, '1000-01-01', previous), active, version(3, '2026-12-21', future)];
  const update = t.mock.method(active, 'update', async values => active.set(values));
  const create = t.mock.method(UserScheduleVersion, 'create', async () => assert.fail('Não deve duplicar a jornada'));
  t.mock.method(WorkSchedule, 'create', async () => assert.fail('Alterar só a data deve reutilizar os horários'));
  t.mock.method(User, 'findByPk', async () => employee);
  t.mock.method(User, 'findAll', async () => [employee]);
  t.mock.method(employee, 'save', async () => employee);
  t.mock.method(BiometricSample, 'findAll', async () => []);
  t.mock.method(UserScheduleVersion, 'findAll', async () => versions);
  t.mock.method(UserScheduleVersion, 'findOne', async () => versions.at(-1));
  t.mock.method(MonthlyClosing, 'findOne', async ({ where }) =>
    where.period_start[Op.lte] === '2026-12-15' ? { period_month: '2026-12-Q1' } : null);
  t.mock.method(sequelize, 'transaction', async (run: (transaction: Transaction) => unknown) =>
    run({ LOCK: { UPDATE: 'UPDATE' } } as Transaction));
  const audit = t.mock.method(AuditService, 'log', async () => {});

  async function call(handler: typeof updateUser, body = {}) {
    const req = { user: { id: 10, role: 'admin' }, params: { id: '20' }, body } as unknown as AuthRequest;
    const res = {
      statusCode: 200,
      body: null,
      status(code: number) { this.statusCode = code; return this; },
      json(value: unknown) { this.body = value; return this; },
    };
    await runWithTenant(1, () => handler(req, res as unknown as Response));
    return res;
  }

  const payload = { schedule_version_id: active.id, schedule_effective_from: '2026-12-16' };
  assert.equal((await call(updateUser, payload)).statusCode, 200);
  assert.deepEqual(audit.mock.calls[0].arguments[0].old_value, {
    schedule_id: current.id, effective_from: '2026-12-18',
  });
  assert.equal((await call(updateUser, payload)).statusCode, 200);
  assert.equal(update.mock.callCount(), 1);
  assert.equal(create.mock.callCount(), 0);

  const team = await call(listTeam);
  assert.equal(team.statusCode, 200);
  assert.deepEqual(team.body.data[0].schedule_versions.map(row => row.effective_from), ['1000-01-01', '2026-12-16', '2026-12-21']);
  assert.equal(team.body.data[0].schedule.exit_time, '16:00');

  const metrics = buildAttendanceMetrics([], employee.schedule, {
    scheduleVersions: employee.schedule_versions,
    start: new Date('2026-12-15T12:00:00-03:00'), end: new Date('2026-12-21T12:00:00-03:00'),
    holidayDates: new Set(), justifiedAbsenceDates: new Set(),
    nightShiftStart: '22:00', nightShiftEnd: '05:00', lateToleranceMinutes: 5, lunchToleranceMinutes: 10,
  });
  assert.deepEqual(metrics.dailyBalances.map(day => [day.date, day.expectedMinutes]), [
    ['2026-12-15', 480], ['2026-12-16', 420], ['2026-12-17', 420], ['2026-12-18', 420],
    ['2026-12-19', 0], ['2026-12-20', 0], ['2026-12-21', 540],
  ]);

  const closed = await call(updateUser, { ...payload, schedule_effective_from: '2026-12-15' });
  assert.equal(closed.statusCode, 409);
  assert.match(closed.body.error, /2026-12-Q1/);
  const occupied = await call(updateUser, { ...payload, schedule_effective_from: '2026-12-21' });
  assert.equal(occupied.statusCode, 409);
  assert.equal(update.mock.callCount(), 1);
});
