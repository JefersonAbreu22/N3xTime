import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import type { Response } from 'express';
import type { AuthRequest } from '../middlewares/authMiddleware.js';

dotenv.config({ quiet: true });
process.env.NODE_ENV = 'test';
process.env.DISABLE_TIME_RECORD_EMAIL = 'true';

const { sequelize } = await import('../config/database.js');
const { Company, User, WorkSchedule, PayrollAbsenceSettlement, AttendanceSummary, EmployeeRequest } = await import('../models/index.js');
const { runWithTenant } = await import('../tenancy/tenantContext.js');
const { AuditService } = await import('../services/AuditService.js');
const { createPayrollAbsenceSettlement, reversePayrollAbsenceSettlement, listPayrollAbsenceSettlements, getAttendanceReport, getCumulativeBankHours } = await import('../controllers/reportController.js');

// Real database verification with fictitious employees in every active company.
// All fixture and settlement writes share one outer transaction, ALWAYS rolled
// back. Nested controller transactions become savepoints; no payroll is posted.
const originalTransaction = sequelize.transaction.bind(sequelize);
const originalAudit = AuditService.log;
const root = await originalTransaction();
const hookName = `payroll-test-${randomUUID()}`;
const fixtureIds: number[] = [];
const fixtures: Array<{ companyId: number; adminId: number; employeeId: number }> = [];
const audit: string[] = [];
const results: Array<{ companyId: number; checks: string[] }> = [];

try {
  for (const model of Object.values(sequelize.models)) {
    model.addHook('beforeFind', hookName, (options: any) => { options.transaction ??= root; });
    model.addHook('beforeCount', hookName, (options: any) => { options.transaction ??= root; });
  }
  sequelize.transaction = ((callback: any) => originalTransaction({ transaction: root }, callback)) as any;
  AuditService.log = async params => { audit.push(params.action); };
  const companies = await Company.findAll({ where: { status: 'active' }, transaction: root, order: [['id', 'ASC']] });
  assert(companies.length >= 2, 'A verificação entre empresas exige ao menos duas empresas ativas.');

  for (const company of companies) await runWithTenant(company.id, async () => {
    const admin = await User.findOne({ where: { role: 'admin', status: 'active' }, transaction: root });
    assert(admin, `Empresa ${company.id} sem administrador ativo.`);
    const suffix = randomUUID();
    const schedule = await WorkSchedule.create({ name: `TESTE FOLHA ${suffix}`, type: 'fixed', entry_time: '08:00', exit_time: '17:00', lunch_duration: 60, work_days: [1, 2, 3, 4, 5] }, { transaction: root });
    const employee = await User.create({
      name: `TESTE TRANSACIONAL ${suffix}`, cpf: String(Date.now()).slice(-11), registration_number: `TEST-${suffix}`, email: `${suffix}@example.invalid`,
      password_hash: 'TEST-ONLY-NO-LOGIN', role: 'employee', work_type: 'presential', status: 'active', requires_time_tracking: true,
      schedule_id: schedule.id, hire_date: '2026-01-05', must_change_password: true,
    }, { transaction: root });
    fixtureIds.push(employee.id);
    fixtures.push({ companyId: company.id, adminId: admin.id, employeeId: employee.id });
  });

  const invoke = async (fixture: typeof fixtures[number], handler: any, body: unknown = {}, options: {
    params?: Record<string, string>; query?: Record<string, string>; role?: string;
  } = {}) => {
    const res = { statusCode: 200, body: null as any,
      status(code: number) { this.statusCode = code; return this; }, json(body: any) { this.body = JSON.parse(JSON.stringify(body)); return this; } };
    const req = { user: { id: fixture.adminId, role: options.role ?? 'admin', companyId: fixture.companyId }, body,
      params: options.params ?? {}, query: options.query ?? {}, headers: {} } as AuthRequest;
    await runWithTenant(fixture.companyId, () => handler(req, res as unknown as Response));
    return res;
  };

  for (const fixture of fixtures) {
    const checks: string[] = [];
    const body = { user_id: fixture.employeeId, absence_date: '2026-01-05', minutes: 300, payroll_month: '2026-01', reason: 'TESTE TRANSACIONAL - será revertido', request_key: randomUUID() };
    const report = () => invoke(fixture, getAttendanceReport, {}, { query: { userId: String(fixture.employeeId), startDate: '2026-01-05', endDate: '2026-01-05' } });
    const first = await invoke(fixture, createPayrollAbsenceSettlement, body);
    assert.equal(first.statusCode, 201, JSON.stringify(first.body));
    assert.equal(first.body.data.company_id, fixture.companyId);
    const replay = await invoke(fixture, createPayrollAbsenceSettlement, body);
    assert.equal(replay.statusCode, 200, JSON.stringify(replay.body));
    assert.equal(replay.body.data.id, first.body.data.id);
    assert.equal((await report()).body.data[0].bankHours.balanceMinutesTotal, -180);
    checks.push('baixa parcial e repetição sem duplicidade');

    const excessive = await invoke(fixture, createPayrollAbsenceSettlement, { ...body, minutes: 181, request_key: randomUUID() });
    assert.equal(excessive.statusCode, 409);
    const remaining = await invoke(fixture, createPayrollAbsenceSettlement, { ...body, minutes: 180, request_key: randomUUID() });
    assert.equal(remaining.statusCode, 201, JSON.stringify(remaining.body));
    const settled = await report();
    assert.equal(settled.statusCode, 200, JSON.stringify(settled.body));
    const metrics = settled.body.data[0].bankHours;
    assert.equal(metrics.balanceMinutesTotal, 0);
    assert.equal(metrics.payrollSettledMinutesTotal, 480);
    assert.equal(metrics.absenceDays, 1);
    assert.equal(metrics.workedMinutesTotal, 0);
    const summary = await runWithTenant(fixture.companyId, () => AttendanceSummary.findOne({ where: { user_id: fixture.employeeId, date: body.absence_date }, transaction: root }));
    assert.equal(summary?.bank_balance_minutes, 0);
    assert.equal(summary?.status, 'absent');
    const general = await invoke(fixture, getCumulativeBankHours, {}, { query: { userId: String(fixture.employeeId) } });
    assert.equal(general.statusCode, 200, JSON.stringify(general.body));
    assert.equal(general.body.data.bankHours.payrollSettledMinutesTotal, 480);
    assert.equal(general.body.data.bankHours.balanceMinutesTotal, general.body.data.bankHours.rawBalanceMinutesTotal + 480);
    checks.push('baixa integral, espelho, saldo geral e resumo persistido');

    const other = fixtures.find(item => item.companyId !== fixture.companyId)!;
    assert.equal((await invoke(other, createPayrollAbsenceSettlement, { ...body, request_key: randomUUID() })).statusCode, 404);
    assert.equal((await invoke(other, reversePayrollAbsenceSettlement, { reason: 'Tentativa cruzada' }, { params: { id: String(first.body.data.id) } })).statusCode, 404);
    assert.equal((await invoke(other, listPayrollAbsenceSettlements, {}, { query: { userId: String(fixture.employeeId) } })).statusCode, 404);
    assert.equal((await invoke(fixture, createPayrollAbsenceSettlement, body, { role: 'manager' })).statusCode, 403);
    checks.push('isolamento de criação, consulta e estorno; permissão de administrador');

    const reversal = await invoke(fixture, reversePayrollAbsenceSettlement, { reason: 'TESTE - estorno transacional' }, { params: { id: String(first.body.data.id) } });
    assert.equal(reversal.statusCode, 200, JSON.stringify(reversal.body));
    assert.equal((await report()).body.data[0].bankHours.balanceMinutesTotal, -300);
    const history = await invoke(fixture, listPayrollAbsenceSettlements, {}, { query: { userId: String(fixture.employeeId) } });
    assert.equal(history.statusCode, 200, JSON.stringify(history.body));
    assert.equal(history.body.data.length, 2);
    assert(history.body.data.find((item: any) => item.id === first.body.data.id)?.reversed_at);
    checks.push('estorno e preservação do histórico');

    await runWithTenant(fixture.companyId, () => EmployeeRequest.create({ user_id: fixture.employeeId, request_type: 'medical_certificate', status: 'approved', target_date: '2026-01-06', reason: 'TESTE - justificativa' }, { transaction: root }));
    assert.equal((await invoke(fixture, createPayrollAbsenceSettlement, { ...body, absence_date: '2026-01-06', request_key: randomUUID() })).statusCode, 409);
    checks.push('bloqueio de falta justificada');
    results.push({ companyId: fixture.companyId, checks });
  }
  assert.equal(audit.filter(action => action === 'SETTLE_ABSENCE_PAYROLL').length, fixtures.length * 2);
  console.log(JSON.stringify({ testedCompanies: results, fixturesRolledBack: true }, null, 2));
} finally {
  sequelize.transaction = originalTransaction as any;
  AuditService.log = originalAudit;
  for (const model of Object.values(sequelize.models)) {
    model.removeHook('beforeFind', hookName);
    model.removeHook('beforeCount', hookName);
  }
  await root.rollback();
  const remaining = await sequelize.query('SELECT COUNT(*) AS total FROM users WHERE id IN (:ids)', { replacements: { ids: fixtureIds.length ? fixtureIds : [0] }, type: 'SELECT' as any }) as any;
  assert.equal(Number(remaining[0].total), 0, 'Nenhum colaborador fictício deve permanecer após a reversão da transação.');
  await sequelize.close();
}
