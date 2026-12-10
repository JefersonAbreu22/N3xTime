import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Op } from 'sequelize';
import type { Response } from 'express';
import type { AuthRequest } from '../middlewares/authMiddleware.js';
import { AttendanceSummary, BankHoursCompensation, CompanyProfile, DepartmentLeaderAssignment, Holiday, EmployeeRequest, MonthlyClosing, TimeRecord, User, UserScheduleVersion, WorkSchedule, BiometricEvent, PayrollAbsenceSettlement } from '../models/index.js';
import { sequelize } from '../config/database.js';
import { runWithTenant, getTenantContext } from '../tenancy/tenantContext.js';
import { AuditService } from '../services/AuditService.js';
import { createPayrollAbsenceSettlement, reversePayrollAbsenceSettlement, listPayrollAbsenceSettlements, getAttendanceReport, getCumulativeBankHours, getDailySheetReport } from '../controllers/reportController.js';

// Exercise controller validation and report calculations with an isolated store.
// Database constraints/locking are additionally covered by multitenancy.integration.ts.
test('quitação: autorização, idempotência, baixa parcial, estorno e saldo nos relatórios', async t => {
  let rows: any[] = [];
  let approvedRequests: any[] = [];
  const audit: string[] = [];
  let locks = 0;
  let savedSummary: any;
  const employee = User.build({
    id: 20, company_id: 1, name: 'Colaboradora', role: 'employee', status: 'active', requires_time_tracking: true,
    hire_date: '2026-01-05', department_id: null, manager_id: null,
  });
  employee.schedule = WorkSchedule.build({ entry_time: '08:00', exit_time: '17:00', lunch_duration: 60, work_days: [1, 2, 3, 4, 5] });
  const companyId = () => getTenantContext()?.companyId;
  const visibleRows = () => rows.filter(row => row.company_id === companyId());
  t.mock.method(User, 'findOne', async (options: any) =>
    companyId() === 1 && options.where.id === employee.id ? employee as any : null);
  t.mock.method(User, 'findByPk', async (id: any, options: any) => {
    if (options?.lock) locks++;
    return companyId() === 1 && id === employee.id ? employee as any : null;
  });
  t.mock.method(User, 'findAll', async (options: any) => {
    if (companyId() !== 1) return [];
    if (options?.attributes?.length === 2) return [{ id: 10, name: 'Admin' }] as any;
    return [employee] as any;
  });
  t.mock.method(CompanyProfile, 'findOne', async () => null);
  t.mock.method(UserScheduleVersion, 'findAll', async () => []);
  t.mock.method(MonthlyClosing, 'findOne', async () => null);
  t.mock.method(MonthlyClosing, 'findAll', async () => []);
  t.mock.method(BankHoursCompensation, 'findAll', async () => []);
  t.mock.method(BankHoursCompensation, 'sum', async () => 0);
  t.mock.method(DepartmentLeaderAssignment, 'findAll', async () => []);
  t.mock.method(DepartmentLeaderAssignment, 'count', async () => 0);
  t.mock.method(TimeRecord, 'findAll', async () => []);
  t.mock.method(BiometricEvent, 'findAll', async () => []);
  t.mock.method(Holiday, 'findAll', async () => []);
  t.mock.method(Holiday, 'findOne', async () => null);
  t.mock.method(EmployeeRequest, 'findAll', async () => approvedRequests);
  t.mock.method(PayrollAbsenceSettlement, 'findOne', async (options: any) =>
    visibleRows().find(row => row.request_key === options.where.request_key) ?? null);
  t.mock.method(PayrollAbsenceSettlement, 'findByPk', async (id: any) => visibleRows().find(row => row.id === id) ?? null);
  t.mock.method(PayrollAbsenceSettlement, 'findAll', async (options: any) => visibleRows().filter(row => {
    const where = options.where;
    if (typeof where.user_id === 'number' && row.user_id !== where.user_id) return false;
    if (where.user_id?.[Op.in] && !where.user_id[Op.in].includes(row.user_id)) return false;
    if (typeof where.absence_date === 'string' && row.absence_date !== where.absence_date) return false;
    if ('reversed_at' in where && row.reversed_at !== where.reversed_at) return false;
    return true;
  }));
  t.mock.method(PayrollAbsenceSettlement, 'create', async (payload: any) => {
    const values = { ...payload, company_id: companyId(), id: rows.length + 1, created_at: new Date(), reversed_at: null };
    const row = { ...values, toJSON: () => ({ ...values }), update: async (next: any) => { Object.assign(values, next); Object.assign(row, next); return row; } };
    rows.push(row);
    return row as any;
  });
  t.mock.method(sequelize, 'transaction', (async (callback: any) => callback({ LOCK: { UPDATE: 'UPDATE' } })) as any);
  t.mock.method(AttendanceSummary, 'upsert', (async (values: any, options: any) => {
    assert(options.transaction, 'O resumo e a quitação devem compartilhar a transação.');
    savedSummary = values;
    return [values, true];
  }) as any);
  t.mock.method(AuditService, 'log', async (params: any) => { audit.push(params.action); });

  const invoke = async (handler: any, body: any = {}, options: {
    role?: string; company?: number; params?: Record<string, string>; query?: Record<string, string>;
  } = {}) => {
    const response = { statusCode: 200, body: null as any,
      status(code: number) { this.statusCode = code; return this; }, json(value: any) { this.body = value; return this; } };
    const req = { user: { id: options.role === 'employee' ? 20 : 10, role: options.role ?? 'admin', companyId: options.company ?? 1 },
      body, params: options.params ?? {}, query: options.query ?? {} } as AuthRequest;
    await runWithTenant(options.company ?? 1, () => handler(req, response as unknown as Response));
    return response;
  };
  const payload = (minutes = 480) => ({ user_id: 20, absence_date: '2026-01-05', payroll_month: '2026-01',
    minutes, reason: 'Desconto realizado em folha', request_key: randomUUID() });
  const report = () => invoke(getAttendanceReport, {}, { query: { userId: '20', startDate: '2026-01-05', endDate: '2026-01-05' } });

  await t.test('administrador quita uma falta; repetição não duplica e relatório mantém a ausência', async () => {
    const body = payload();
    assert.equal((await invoke(createPayrollAbsenceSettlement, body)).statusCode, 201);
    assert.equal((await invoke(createPayrollAbsenceSettlement, body)).statusCode, 200);
    assert.equal(rows.length, 1);
    assert.equal(audit.filter(action => action === 'SETTLE_ABSENCE_PAYROLL').length, 1);
    const response = await report();
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.data[0].bankHours.balanceMinutesTotal, 0);
    assert.equal(response.body.data[0].bankHours.absenceDays, 1);
    assert.equal(response.body.data[0].allDailyViews[0].payrollSettledMinutes, 480);
    assert.equal(savedSummary.bank_balance_minutes, 0);
    assert.equal(savedSummary.status, 'absent');
    const general = await invoke(getCumulativeBankHours, {}, { query: { userId: '20' } });
    assert.equal(general.statusCode, 200);
    assert.equal(general.body.data.bankHours.payrollSettledMinutesTotal, 480);
    assert.equal(general.body.data.bankHours.balanceMinutesTotal, general.body.data.bankHours.rawBalanceMinutesTotal + 480);
    const sheet = await invoke(getDailySheetReport, {}, { query: { userId: '20', date: '2026-01-05' } });
    assert.equal(sheet.statusCode, 200);
    assert.equal(sheet.body.data.summary.payrollSettledMinutes, 480);
    assert.equal(sheet.body.data.summary.balanceMinutes, 0);
    assert.equal(sheet.body.data.summary.status, 'absent');
    assert.equal((await invoke(createPayrollAbsenceSettlement, payload())).statusCode, 409);
    assert(locks > 0, 'As mutações precisam bloquear o colaborador na transação.');
  });
  await t.test('estorno preserva histórico e restaura a pendência; repetição não duplica auditoria', async () => {
    const options = { params: { id: '1' } };
    assert.equal((await invoke(reversePayrollAbsenceSettlement, { reason: 'Desconto cancelado na folha' }, options)).statusCode, 200);
    assert.equal((await invoke(reversePayrollAbsenceSettlement, { reason: 'Desconto cancelado na folha' }, options)).statusCode, 200);
    assert.equal(rows.length, 1);
    assert(rows[0].reversed_at);
    assert.equal(audit.filter(action => action === 'REVERSE_ABSENCE_PAYROLL').length, 1);
    assert.equal((await report()).body.data[0].bankHours.balanceMinutesTotal, -480);
    assert.equal(savedSummary.bank_balance_minutes, -480);
  });
  await t.test('baixas parciais respeitam o total pendente', async () => {
    assert.equal((await invoke(createPayrollAbsenceSettlement, payload(360))).statusCode, 201);
    assert.equal((await report()).body.data[0].bankHours.balanceMinutesTotal, -120);
    assert.equal((await invoke(createPayrollAbsenceSettlement, payload(180))).statusCode, 409);
    assert.equal((await invoke(createPayrollAbsenceSettlement, payload(120))).statusCode, 201);
    assert.equal((await report()).body.data[0].bankHours.balanceMinutesTotal, 0);
  });
  await t.test('empresas distintas e papéis sem autorização não alteram os lançamentos', async () => {
    for (const role of ['manager', 'employee']) {
      assert.equal((await invoke(createPayrollAbsenceSettlement, payload(), { role })).statusCode, 403);
      assert.equal((await invoke(reversePayrollAbsenceSettlement, { reason: 'Tentativa indevida' }, { role, params: { id: '1' } })).statusCode, 403);
    }
    assert.equal((await invoke(createPayrollAbsenceSettlement, payload(), { company: 2 })).statusCode, 404);
    assert.equal((await invoke(reversePayrollAbsenceSettlement, { reason: 'Outra empresa' }, { company: 2, params: { id: '1' } })).statusCode, 404);
    const ownHistory = await invoke(listPayrollAbsenceSettlements, {}, { role: 'employee', query: { userId: '20' } });
    assert.equal(ownHistory.statusCode, 200);
    assert.equal(ownHistory.body.data.length, 3);
    assert.equal((await invoke(listPayrollAbsenceSettlements, {}, { role: 'employee', query: { userId: '30' } })).statusCode, 404);
  });
  await t.test('falta justificada, valores inválidos e competências futuras são recusados', async () => {
    rows = [];
    approvedRequests = [{ user_id: 20, target_date: '2026-01-05', request_type: 'medical_certificate' }];
    assert.equal((await invoke(createPayrollAbsenceSettlement, payload())).statusCode, 409);
    approvedRequests = [];
    assert.equal((await invoke(createPayrollAbsenceSettlement, payload(-1))).statusCode, 400);
    assert.equal((await invoke(createPayrollAbsenceSettlement, { ...payload(), payroll_month: '2999-01' })).statusCode, 409);
    assert.equal((await invoke(createPayrollAbsenceSettlement, { ...payload(), absence_date: '2026-02-30' })).statusCode, 400);
    assert.equal(rows.length, 0);
  });
  await t.test('jornada personalizada mantém o mesmo saldo no relatório e no resumo persistido', async () => {
    employee.schedule = { entry_time: null, exit_time: null, lunch_duration: 0, work_days: [], custom_workload: { 1: 360 } } as any;
    assert.equal((await invoke(createPayrollAbsenceSettlement, payload(180))).statusCode, 201);
    assert.equal((await report()).body.data[0].bankHours.balanceMinutesTotal, -180);
    assert.equal(savedSummary.bank_balance_minutes, -180);
    assert.equal(savedSummary.required_minutes, 360);
    assert.equal(savedSummary.worked_minutes, 0);
    assert.equal(savedSummary.status, 'absent');
  });
});
