import assert from 'node:assert/strict';
import { test } from 'node:test';
import ExcelJS from 'exceljs';
import { User, UserScheduleVersion, WorkSchedule } from '../models/index.js';
import type { TimeRecord } from '../models/TimeRecord.js';
import type { EmployeeRequest } from '../models/EmployeeRequest.js';
import { buildAttendanceEmailRows, buildDailyAttendanceXlsx, enrichAttendanceEmailRow, formatAttendanceDayBalance, renderDailyAttendanceEmail, type AttendanceEmailDayDetails } from '../services/DailyAttendanceReportService.js';
import { scheduleForDate } from '../services/UserScheduleService.js';
import { buildAttendanceMetrics } from '../services/AttendanceMetricsService.js';

const date = '2026-12-10';
const employee = User.build({ id: 20, name: 'Colaborador de teste', status: 'active', hire_date: '2026-01-01' });
const schedule = WorkSchedule.build({ id: 1, entry_time: '08:00', exit_time: '17:00', lunch_duration: 60, work_days: [1, 2, 3, 4, 5] });
const record = (id: number, type: TimeRecord['record_type'], time: string, status: TimeRecord['status'] = 'valid', day = date) =>
  ({ id, user_id: employee.id, record_type: type, record_time: new Date(`${day}T${time}:00-03:00`), status }) as TimeRecord;
const journey = (exit: string, status: TimeRecord['status'] = 'valid') => [record(1, 'entry', '08:00'), record(2, 'lunch_start', '12:00'), record(3, 'lunch_end', '13:00'), record(4, 'exit', exit, status)];
const request = (type: EmployeeRequest['request_type'], status: EmployeeRequest['status'] = 'approved', start: string | null = null, end: string | null = null) =>
  ({ request_type: type, status, absence_start_time: start, absence_end_time: end });
const enriched = (records: TimeRecord[] = [], overrides: Partial<AttendanceEmailDayDetails> = {}, day = date) =>
  enrichAttendanceEmailRow(buildAttendanceEmailRows([employee], records, day)[0], { employee, schedule, records, ...overrides });

test('saldo do e-mail e da planilha indica extra, déficit e equilíbrio com o cálculo do relatório', () => {
  for (const [exit, minutes, label] of [['18:00', 60, 'Extra +01h00'], ['16:00', -60, 'Déficit -01h00'], ['17:00', 0, 'Equilibrado 00h00']] as const) {
    const records = journey(exit);
    const row = enriched(records);
    assert.equal(row.balanceMinutes, minutes);
    assert.equal(formatAttendanceDayBalance(row), label);
    const noon = new Date(`${date}T12:00:00-03:00`);
    const screen = buildAttendanceMetrics(records, schedule, { start: noon, end: noon, holidayDates: new Set(), justifiedAbsenceDates: new Set(),
      nightShiftStart: '22:00', nightShiftEnd: '05:00', lateToleranceMinutes: 5, lunchToleranceMinutes: 10 });
    assert.equal(row.balanceMinutes, screen.dailyBalances[0].balanceMinutes);
  }
});

test('trabalho externo, folga, férias, atestado e declaração aprovados explicam dias sem ponto', () => {
  for (const [type, label] of [['external_work', 'Trabalho externo aprovado'], ['day_off', 'Folga aprovada'], ['vacation', 'Férias aprovadas'], ['medical_certificate', 'Atestado aprovado'], ['declaration', 'Declaração aprovada']] as const) {
    const row = enriched([], { requests: [request(type)] });
    assert.equal(row.balanceMinutes, 0, type);
    assert.equal(row.balanceStatus, 'balanced', type);
    assert(row.observations?.includes(label));
  }
});

test('declaração parcial reduz somente o período aprovado; pendente ou rejeitada não abona', () => {
  const records = journey('16:00');
  const approved = enriched(records, { requests: [request('declaration', 'approved', '16:00', '17:00')] });
  assert.equal(approved.balanceMinutes, 0);
  assert(approved.observations?.includes('Declaração aprovada (16:00 às 17:00)'));
  const pending = enriched(records, { requests: [request('declaration', 'pending', '16:00', '17:00')] });
  assert.equal(pending.balanceMinutes, -60);
  assert.equal(pending.balanceProvisional, true);
  assert(pending.observations?.some(note => note.includes('pendente de aprovação')));
  const rejected = enriched(records, { requests: [request('declaration', 'rejected', '16:00', '17:00')] });
  assert.equal(rejected.balanceMinutes, -60);
  assert(!rejected.observations?.some(note => note.includes('aprovada')));
});

test('marcações incompletas não geram extra fictícia; pontos sob aprovação ficam provisórios', () => {
  const incomplete = enriched([record(1, 'entry', '08:00')]);
  assert.equal(incomplete.balanceMinutes, null);
  assert.equal(formatAttendanceDayBalance(incomplete), 'A apurar');
  assert(incomplete.observations?.some(note => note.includes('incompletas')));
  const forgottenEntry = enriched(journey('17:00').slice(1));
  assert.equal(forgottenEntry.balanceMinutes, null);
  const forgottenLunchEnd = enriched(journey('17:00').filter(record => record.record_type !== 'lunch_end'));
  assert.equal(forgottenLunchEnd.balanceMinutes, null);
  const justifiedWithOpenPunch = enriched([record(1, 'entry', '08:00')], { requests: [request('medical_certificate')] });
  assert.equal(justifiedWithOpenPunch.balanceMinutes, null);
  const externalWithOpenPunch = enriched([record(1, 'entry', '08:00')], { requests: [request('external_work')] });
  assert.equal(externalWithOpenPunch.balanceMinutes, null);
  const pending = enriched(journey('18:00', 'pending_approval'));
  assert.equal(formatAttendanceDayBalance(pending), 'Extra +01h00 (provisório)');
  assert(pending.observations?.some(note => note.includes('aguardando aprovação')));
  const noSchedule = enriched(journey('17:00'), { schedule: null });
  assert.equal(noSchedule.balanceMinutes, null);
});

test('ausência sem informação é explícita; repouso, feriado e vínculo suspenso não viram falta', () => {
  const unexplained = enriched();
  assert.equal(unexplained.balanceMinutes, null);
  assert(unexplained.observations?.some(note => note.includes('sem justificativa aprovada')));
  const off = enriched([], {}, '2026-12-12');
  assert.equal(off.balanceMinutes, 0);
  assert(off.observations?.includes('Folga conforme a jornada vigente'));
  const holiday = enriched([], { holiday: { name: 'Feriado da empresa', is_paid: true } });
  assert.equal(holiday.balanceMinutes, 0);
  assert(holiday.observations?.includes('Feriado: Feriado da empresa'));
  const suspended = User.build({ id: employee.id, name: employee.name, status: 'suspended', suspension_start_date: date });
  const away = enriched([], { employee: suspended });
  assert.equal(away.balanceMinutes, 0);
  assert(away.observations?.some(note => note.includes('suspensão')));
});

test('compensação de banco e quitação em folha aparecem identificadas', () => {
  const compensated = enriched([], { compensations: [{ id: 1, mode: 'full_day', minutes: 480, startTime: null, endTime: null, reason: 'Não publicar esta observação privada' }] });
  assert.equal(compensated.balanceMinutes, -480);
  assert.equal(formatAttendanceDayBalance(compensated), 'Compensação -08h00');
  assert(compensated.observations?.some(note => note.includes('Folga compensatória')));
  assert(!compensated.observations?.some(note => note.includes('privada')));
  const settled = enriched([], { payrollSettledMinutes: 480, now: new Date('2026-12-11T12:00:00-03:00') });
  assert.equal(settled.balanceMinutes, 0);
  assert(settled.observations?.includes('Débito quitado em folha: 08h00'));
});

test('jornada programada para o futuro não altera o saldo da data do e-mail', () => {
  const user = User.build({ id: employee.id, name: employee.name, status: 'active' });
  const old = UserScheduleVersion.build({ effective_from: '1000-01-01' });
  old.schedule = schedule;
  const next = UserScheduleVersion.build({ effective_from: '2026-12-16' });
  next.schedule = WorkSchedule.build({ ...schedule.toJSON(), exit_time: '18:00' });
  user.schedule_versions = [old, next];
  const row = enriched(journey('17:00'), { employee: user, schedule: scheduleForDate(user, date) });
  assert.equal(row.balanceMinutes, 0);
});

test('saldo e justificativa ficam visíveis e idênticos no corpo e nas colunas G/H do XLSX', async () => {
  const rows = [enriched(journey('18:00')), { ...enriched([], { requests: [request('medical_certificate')] }), userId: 21, name: 'Colega em atestado' }];
  const report = { companyName: 'Empresa', leaderName: 'Líder', date, cutoffAt: new Date(`${date}T22:30:00-03:00`).toISOString(), rows };
  const mail = renderDailyAttendanceEmail(report);
  assert(mail.html.includes('Saldo do dia'));
  assert(mail.html.includes('Observações'));
  assert(mail.html.includes('Extra +01h00'));
  assert(mail.html.includes('Atestado aprovado'));
  const file = await buildDailyAttendanceXlsx(report);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(file as unknown as ExcelJS.Buffer);
  const sheet = workbook.worksheets[0];
  assert.equal(sheet.columnCount, 8);
  assert.equal(sheet.getCell('G2').value, 'Extra +01h00');
  assert.equal(sheet.getCell('H3').value, 'Atestado aprovado');
});
