import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildAttendanceMetrics } from '../controllers/reportController.js';
import { applyPayrollAbsenceSettlement } from '../services/PayrollAbsenceCalculator.js';
import type { WorkSchedule } from '../models/WorkSchedule.js';
import type { TimeRecord } from '../models/TimeRecord.js';

const date = '2026-01-05'; // Monday, fully elapsed.
const schedule = { entry_time: '08:00', exit_time: '17:00', lunch_duration: 60, work_days: [1, 2, 3, 4, 5] } as WorkSchedule;
const metrics = (settled: number, extra: Partial<Parameters<typeof buildAttendanceMetrics>[2]> = {}, records: TimeRecord[] = []) =>
  buildAttendanceMetrics(records, schedule, {
    start: new Date(2026, 0, 5), end: new Date(2026, 0, 5, 23, 59, 59),
    holidayDates: new Set(), justifiedAbsenceDates: new Set(), nightShiftStart: '22:00', nightShiftEnd: '05:00',
    lateToleranceMinutes: 5, lunchToleranceMinutes: 10,
    payrollSettlementsByDate: new Map([[date, settled]]), ...extra,
  });

test('desconto integral quita o déficit e preserva falta, carga e horas trabalhadas', () => {
  const result = metrics(480);
  assert.equal(result.balanceMinutesTotal, 0);
  assert.equal(result.rawBalanceMinutesTotal, -480);
  assert.equal(result.payrollSettledMinutesTotal, 480);
  assert.equal(result.absenceDays, 1);
  assert.equal(result.justifiedDays, 0);
  assert.equal(result.workedMinutesTotal, 0);
  assert.equal(result.requiredMinutesTotal, 480);
  assert.equal(result.deficitMinutes, 0);
  assert.equal(result.dailyBalances[0].isAbsence, true);
  assert.equal(result.monthlyBreakdown[0].payrollSettledMinutes, 480);
});

test('desconto parcial mantém somente a parcela pendente e estorno restaura o débito', () => {
  assert.equal(metrics(360).balanceMinutesTotal, -120);
  assert.equal(metrics(360).deficitMinutes, 120);
  assert.equal(metrics(0).balanceMinutesTotal, -480);
  assert.equal(metrics(0).absenceDays, 1);
});

test('quitação não gera crédito quando a jornada é reduzida ou a falta é justificada depois', () => {
  assert.equal(metrics(600).balanceMinutesTotal, 0);
  const justified = metrics(480, { justifiedAbsenceDates: new Set([date]) });
  assert.equal(justified.balanceMinutesTotal, 0);
  assert.equal(justified.payrollSettledMinutesTotal, 0);
  assert.equal(justified.justifiedDays, 1);
  const partial = metrics(480, { partialAbsenceMinutesByDate: new Map([[date, 60]]) });
  assert.equal(partial.payrollSettledMinutesTotal, 420);
  assert.equal(partial.balanceMinutesTotal, 0);
});

test('folgas, feriados, trabalho externo, datas antes da admissão e dias trabalhados não recebem quitação', () => {
  for (const options of [
    { holidayDates: new Set([date]) },
    { unpaidHolidayDates: new Set([date]) },
    { externalWorkDates: new Set([date]) },
    { hireDate: '2026-01-06' },
  ]) assert.equal(metrics(480, options).payrollSettledMinutesTotal, 0);
  const records = [
    { id: 1, record_type: 'entry', record_time: new Date(2026, 0, 5, 8), status: 'valid' },
    { id: 2, record_type: 'exit', record_time: new Date(2026, 0, 5, 15), status: 'valid' },
  ] as TimeRecord[];
  assert.equal(metrics(480, {}, records).payrollSettledMinutesTotal, 0);
  assert(metrics(480, {}, records).balanceMinutesTotal < 0);
});

test('quitação de uma falta preserva horas extras e outros débitos do colaborador', () => {
  const absence = applyPayrollAbsenceSettlement(-480, true, 480);
  const overtime = applyPayrollAbsenceSettlement(180, false, 0);
  const otherAbsence = applyPayrollAbsenceSettlement(-240, true, 0);
  assert.equal(absence.balanceMinutes + overtime.balanceMinutes, 180);
  assert.equal(absence.balanceMinutes + overtime.balanceMinutes + otherAbsence.balanceMinutes, -60);
});
