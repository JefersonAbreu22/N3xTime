import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import ExcelJS from 'exceljs';
import nodemailer from 'nodemailer';
import { Op } from 'sequelize';
import { BankHoursCompensation, Company, CompanyProfile, DailyAttendanceEmail, DepartmentLeaderAssignment, EmployeeRequest, Holiday, MonthlyClosing, PayrollAbsenceSettlement, TimeRecord, User, UserScheduleVersion, WorkSchedule } from '../models/index.js';
import { sequelize } from '../config/database.js';
import { getTenantContext, runWithTenant } from '../tenancy/tenantContext.js';
import { attendanceCutoff, attendanceDate, buildAttendanceEmailRows, buildDailyAttendanceXlsx, renderDailyAttendanceEmail, type DailyAttendanceReport } from '../services/DailyAttendanceReportService.js';
import { attemptDailyAttendanceEmail, dispatchDailyAttendanceEmails } from '../services/DailyAttendanceEmailService.js';

const date = '2026-12-10';
const now = attendanceCutoff(date);
const punch = (id: number, userId: number, type: TimeRecord['record_type'], time: string, status: TimeRecord['status'] = 'valid') =>
  ({ id, user_id: userId, record_type: type, record_time: new Date(`${date}T${time}:00-03:00`), status });

test('relatório respeita o dia em São Paulo, o corte, a equipe e as marcações rejeitadas', () => {
  assert.equal(attendanceDate(new Date('2026-12-11T02:59:00Z')), date);
  assert.equal(attendanceDate(new Date('2026-12-11T03:00:00Z')), '2026-12-11');
  const rows = buildAttendanceEmailRows([{ id: 20, name: 'Ana' }, { id: 21, name: 'Bia' }], [
    punch(1, 20, 'entry', '08:00'), punch(2, 20, 'entry', '08:05'), punch(3, 20, 'lunch_start', '12:00', 'pending_approval'),
    punch(4, 20, 'exit', '17:00', 'rejected'), punch(5, 20, 'exit', '22:30'), punch(6, 20, 'exit', '22:31'),
    punch(7, 999, 'entry', '09:00'),
  ], date);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].entry, '08:05');
  assert.equal(rows[0].lunchStart, '12:00');
  assert.equal(rows[0].exit, '22:30');
  assert.equal(rows[0].pendingCount, 1);
  assert.equal(rows[1].recordCount, 0);
  assert.equal(rows[1].entry, null);
});

test('corpo e XLSX preservam as oito colunas, os nomes como texto e quem não marcou ponto', async () => {
  const report: DailyAttendanceReport = { companyName: 'Empresa & Filhos', leaderName: 'Líder <teste>', date, cutoffAt: now.toISOString(),
    rows: buildAttendanceEmailRows([{ id: 20, name: '=HYPERLINK("https://example.com")' }, { id: 21, name: 'Bia <script>alert(1)</script>' }], [punch(1, 20, 'entry', '08:00', 'pending_approval')], date) };
  const content = renderDailyAttendanceEmail(report);
  assert(!content.html.includes('<script>'));
  assert(content.html.includes('Empresa &amp; Filhos'));
  assert(content.html.includes('Sem marcações de ponto válidas neste dia.'));
  assert(content.text.includes('aguardando aprovação'));
  const buffer = await buildDailyAttendanceXlsx(report);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);
  const sheet = workbook.getWorksheet('Ponto diário')!;
  assert.equal(sheet.rowCount, 3);
  assert.equal(sheet.columnCount, 8);
  assert.deepEqual((sheet.getRow(1).values as unknown[]).slice(1), ['Colaborador', 'Data', 'Entrada', 'Saída almoço', 'Retorno almoço', 'Saída', 'Saldo do dia', 'Observações']);
  const formulaName = report.rows.findIndex(row => row.userId === 20) + 2;
  assert.equal(sheet.getCell(formulaName, 1).type, ExcelJS.ValueType.String);
  assert.equal(sheet.getCell(formulaName, 1).value, report.rows.find(row => row.userId === 20)!.name);
  assert.equal((sheet.getCell(formulaName, 3).value as Date).toISOString().slice(11, 16), '08:00');
  assert.equal(sheet.getCell(formulaName, 3).numFmt, 'hh:mm');
  assert.equal((sheet.getCell(formulaName, 2).value as Date).toISOString().slice(0, 10), date);
  const emptyRow = report.rows.findIndex(row => row.userId === 21) + 2;
  assert.equal(sheet.getCell(emptyRow, 3).value, null);
  assert(sheet.getCell(emptyRow, 1).note);
  assert.equal(sheet.getCell(emptyRow, 7).value, 'A apurar');
  assert.equal(sheet.getCell(emptyRow, 8).value, 'Sem marcações de ponto válidas neste dia.');
  const empty = renderDailyAttendanceEmail({ ...report, rows: buildAttendanceEmailRows([{ id: 21, name: 'Bia' }], [], date) });
  assert(empty.text.includes('Não houve marcações de ponto válidas na sua equipe neste dia.'));
});

const fixture = (t: TestContext) => {
  const envKeys = ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM', 'DISABLE_DAILY_ATTENDANCE_EMAIL'];
  const before = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
  Object.assign(process.env, { SMTP_HOST: 'smtp.test', SMTP_USER: 'n3x@example.test', SMTP_PASS: 'test', SMTP_FROM: 'n3x@example.test', DISABLE_DAILY_ATTENDANCE_EMAIL: 'false' });
  t.after(() => { for (const key of envKeys) if (before[key] === undefined) delete process.env[key]; else process.env[key] = before[key]; });
  const companyId = () => getTenantContext()?.companyId;
  const scope = new Map([[1, [20, 21]], [2, [120]]]);
  const leaders = new Map([[1, User.build({ id: 10, company_id: 1, name: 'Líder A', email: 'leader-a@example.test', role: 'manager', status: 'active' })],
    [2, User.build({ id: 110, company_id: 2, name: 'Líder B', email: 'leader-b@example.test', role: 'manager', status: 'active' })]]);
  const deliveries: DailyAttendanceEmail[] = [];
  const messages: any[] = [];
  let smtpError: unknown = null;
  let rejected = false;
  let configuredWithoutPermission = false;
  let chain = Promise.resolve();
  t.mock.method(sequelize, 'transaction', async (callback: any) => {
    const previous = chain;
    let release: () => void;
    chain = new Promise<void>(resolve => { release = resolve; });
    await previous;
    try { return await callback({ LOCK: { UPDATE: 'UPDATE' } }); } finally { release!(); }
  });
  t.mock.method(Company, 'findAll', async () => [Company.build({ id: 1 }), Company.build({ id: 2 })]);
  t.mock.method(Company, 'findByPk', async (id: number) => id === companyId() ? Company.build({ id, status: 'active' }) : null);
  t.mock.method(CompanyProfile, 'findOne', async () => CompanyProfile.build({ trade_name: `Empresa ${companyId()}` }));
  t.mock.method(EmployeeRequest, 'findAll', async () => []);
  t.mock.method(Holiday, 'findOne', async () => null);
  t.mock.method(MonthlyClosing, 'findOne', async () => null);
  t.mock.method(BankHoursCompensation, 'findAll', async () => []);
  t.mock.method(PayrollAbsenceSettlement, 'findAll', async () => []);
  t.mock.method(UserScheduleVersion, 'findAll', async () => []);
  t.mock.method(DepartmentLeaderAssignment, 'findAll', async () => []);
  t.mock.method(DepartmentLeaderAssignment, 'count', async () => configuredWithoutPermission ? 1 : 0);
  t.mock.method(User, 'findByPk', async (id: number) => leaders.get(companyId())?.id === id ? leaders.get(companyId()) : null);
  t.mock.method(User, 'findAll', async (options: any) => {
    if (options.where.role === 'manager') return [leaders.get(companyId())!];
    if (options.where.manager_id !== undefined) return scope.get(companyId())!.map(id => User.build({ id }));
    const requested = options.where.id[Op.in];
    return scope.get(companyId())!.filter(id => requested.includes(id)).map(id => {
      const user = User.build({ id, name: `Colaborador ${id}`, status: 'active', requires_time_tracking: true });
      user.schedule = WorkSchedule.build({ entry_time: '08:00', exit_time: '17:00', lunch_duration: 60, work_days: [1, 2, 3, 4, 5] });
      return user;
    });
  });
  t.mock.method(TimeRecord, 'findAll', async () => [punch(1, scope.get(companyId())![0], 'entry', '08:00')]);
  const visible = () => deliveries.filter(row => row.company_id === companyId());
  const createRow = (leaderId: number) => {
    const row = DailyAttendanceEmail.build({ id: deliveries.length + 1, company_id: companyId(), leader_id: leaderId, report_date: date, status: 'pending', attempt_count: 0, created_at: now });
    t.mock.method(row, 'update', async (values: any) => { row.set(values); return row; });
    deliveries.push(row);
    return row;
  };
  t.mock.method(DailyAttendanceEmail, 'findByPk', async (id: number) => visible().find(row => row.id === id) ?? null);
  t.mock.method(DailyAttendanceEmail, 'findOne', async (options: any) => visible().find(row => row.leader_id === options.where.leader_id && row.report_date === options.where.report_date) ?? null);
  t.mock.method(DailyAttendanceEmail, 'findOrCreate', async (options: any) => [createRow(options.where.leader_id), true]);
  t.mock.method(DailyAttendanceEmail, 'findAll', async () => visible().filter(row => ['pending', 'failed'].includes(row.status) && row.attempt_count < 3 && (!row.next_attempt_at || row.next_attempt_at <= now)));
  t.mock.method(DailyAttendanceEmail, 'update', async () => [0]);
  t.mock.method(nodemailer, 'createTransport', () => ({ sendMail: async (message: any) => {
    messages.push({ companyId: companyId(), ...message });
    if (smtpError) throw smtpError;
    return { accepted: rejected ? [] : [message.to.address], rejected: rejected ? [message.to.address] : [], messageId: 'test-message', response: '250 accepted' };
  } }));
  return { scope, leaders, deliveries, messages, createRow, setSmtpError(value: unknown) { smtpError = value; }, setRejected(value: boolean) { rejected = value; }, denyPermission() { configuredWithoutPermission = true; } };
};

test('agendador envia uma vez por líder/dia, separa empresas e não dispara antes das 22h30', async t => {
  const data = fixture(t);
  await dispatchDailyAttendanceEmails(new Date(now.getTime() - 1000));
  assert.equal(data.messages.length, 0);
  await dispatchDailyAttendanceEmails(now);
  await dispatchDailyAttendanceEmails(now);
  assert.equal(data.deliveries.length, 2);
  assert.equal(data.messages.length, 2);
  assert.equal(data.messages[0].to.address, 'leader-a@example.test');
  assert(data.messages[0].html.includes('Colaborador 20'));
  assert(!data.messages[0].html.includes('Colaborador 120'));
  assert(data.messages[1].html.includes('Colaborador 120'));
  assert(!data.messages[1].html.includes('Colaborador 20'));
  assert.equal(data.messages[0].attachments[0].contentType, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  assert(data.deliveries.every(row => row.status === 'sent'));
});

test('concorrência, destinatário atual e ausência de acesso não duplicam nem vazam o comprovante', async t => {
  const data = fixture(t);
  const row = runWithTenant(1, () => data.createRow(10));
  data.leaders.get(1)!.email = 'updated@example.test';
  await runWithTenant(1, () => Promise.all([attemptDailyAttendanceEmail(row.id, { now }), attemptDailyAttendanceEmail(row.id, { now })]));
  assert.equal(data.messages.length, 1);
  assert.equal(data.messages[0].to.address, 'updated@example.test');
  await assert.rejects(runWithTenant(2, () => attemptDailyAttendanceEmail(row.id, { manual: true })), /não encontrado/);
  row.set({ status: 'failed' });
  data.scope.set(1, [22]);
  await runWithTenant(1, () => attemptDailyAttendanceEmail(row.id, { manual: true, now }));
  assert.equal(data.messages.length, 1);
  assert.equal(row.status, 'skipped');
});

test('aceitação incerta exige confirmação; falhas explícitas agendam nova tentativa e respeitam o limite', async t => {
  const data = fixture(t);
  const row = runWithTenant(1, () => data.createRow(10));
  data.setSmtpError(Object.assign(new Error('Conexão perdida após DATA'), { command: 'DATA', code: 'ETIMEDOUT' }));
  await runWithTenant(1, () => attemptDailyAttendanceEmail(row.id, { now }));
  assert.equal(row.status, 'uncertain');
  assert.equal(row.next_attempt_at, null);
  await runWithTenant(1, () => attemptDailyAttendanceEmail(row.id, { now }));
  assert.equal(data.messages.length, 1);
  await assert.rejects(runWithTenant(1, () => attemptDailyAttendanceEmail(row.id, { manual: true, now })), /risco de duplicidade/);
  data.setSmtpError(null);
  await runWithTenant(1, () => attemptDailyAttendanceEmail(row.id, { manual: true, acknowledgeDuplicateRisk: true, now }));
  assert.equal(row.status, 'sent');
  row.set({ status: 'failed', attempt_count: 0 });
  data.setRejected(true);
  await runWithTenant(1, () => attemptDailyAttendanceEmail(row.id, { now }));
  assert.equal(row.status, 'failed');
  assert.equal(row.attempt_count, 1);
  assert.equal(new Date(row.next_attempt_at!).getTime(), now.getTime() + 10 * 60_000);
  row.set({ attempt_count: 2, next_attempt_at: null });
  await runWithTenant(1, () => attemptDailyAttendanceEmail(row.id, { now }));
  assert.equal(row.attempt_count, 3);
  assert.equal(row.next_attempt_at, null);
  const attempts = data.messages.length;
  await runWithTenant(1, () => attemptDailyAttendanceEmail(row.id, { now }));
  assert.equal(data.messages.length, attempts);
});

test('hierarquia sem permissão de consultar ponto e líder inativo não recebem relatórios', async t => {
  const data = fixture(t);
  data.denyPermission();
  await dispatchDailyAttendanceEmails(now);
  assert.equal(data.deliveries.length, 0);
  assert.equal(data.messages.length, 0);
  const row = runWithTenant(1, () => data.createRow(10));
  data.leaders.get(1)!.status = 'suspended';
  await runWithTenant(1, () => attemptDailyAttendanceEmail(row.id, { now }));
  assert.equal(row.status, 'skipped');
  assert.equal(data.messages.length, 0);
});

test('chave de desativação bloqueia o agendador e as novas tentativas', async t => {
  const data = fixture(t);
  process.env.DISABLE_DAILY_ATTENDANCE_EMAIL = 'true';
  await dispatchDailyAttendanceEmails(now);
  assert.equal(data.messages.length, 0);
  await assert.rejects(runWithTenant(1, () => attemptDailyAttendanceEmail(1, { now })), /desabilitado/);
});
