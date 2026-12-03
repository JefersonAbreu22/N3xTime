import { Op, UniqueConstraintError, type Transaction } from 'sequelize';
import { Response } from 'express';
import { AuthRequest } from '../middlewares/authMiddleware.js';
import { BiometricEvent } from '../models/BiometricEvent.js';
import { CompanyProfile } from '../models/CompanyProfile.js';
import { Company } from '../models/Company.js';
import { Department } from '../models/Department.js';
import { getManagedUserIds, isManagerResponsibleForUser } from '../utils/leadership.js';
import { EmployeeRequest } from '../models/EmployeeRequest.js';
import { Holiday } from '../models/Holiday.js';
import { MonthlyClosing } from '../models/MonthlyClosing.js';
import { TimeRecord } from '../models/TimeRecord.js';
import { User } from '../models/User.js';
import { WorkSchedule } from '../models/WorkSchedule.js';
import { applyPartialAbsenceCredit, getTimeRangeMinutes } from '../services/AttendanceCalculator.js';
import { PayrollAbsenceSettlement } from '../models/PayrollAbsenceSettlement.js';
import { applyPayrollAbsenceSettlement } from '../services/PayrollAbsenceCalculator.js';
import { BankHoursCompensation } from '../models/BankHoursCompensation.js';
import { bankHoursLeaveEffect, bankHoursLeaveView, entryAfterBankHoursLeave, bankHoursToday, shiftBankHoursDate, reservedBankHours, type BankHoursLeave } from '../services/BankHoursCompensation.js';
import { assertPeriodOpen, getClosingPeriodBounds } from '../utils/monthlyClosing.js';
import { sequelize } from '../config/database.js';
import { z } from 'zod';
import { dateOnlySchema } from '../validation/dateOnly.js';
import { AuditService } from '../services/AuditService.js';
import { AttendanceService } from '../services/AttendanceService.js';
import { ReportPeriodValidationError, resolveReportPeriod } from '../utils/reportPeriod.js';
import { UserScheduleVersion } from '../models/UserScheduleVersion.js';
import { loadScheduleVersions, resolveScheduleForDate, scheduleForDate } from '../services/UserScheduleService.js';

const REPORT_QUERY_BATCH_SIZE = 500;

const findAllInBatches = async <T>(loadBatch: (offset: number, limit: number) => Promise<T[]>) => {
  const rows: T[] = [];
  for (let offset = 0; ; offset += REPORT_QUERY_BATCH_SIZE) {
    const batch = await loadBatch(offset, REPORT_QUERY_BATCH_SIZE);
    rows.push(...batch);
    if (batch.length < REPORT_QUERY_BATCH_SIZE) return rows;
  }
};

const parseDateInput = (value?: string, endOfDay = false) => {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (match) {
    const [, year, month, day] = match;
    return endOfDay
      ? new Date(Number(year), Number(month) - 1, Number(day), 23, 59, 59, 999)
      : new Date(Number(year), Number(month) - 1, Number(day), 0, 0, 0, 0);
  }

  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }

  return endOfDay
    ? new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate(), 23, 59, 59, 999)
    : new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate(), 0, 0, 0, 0);
};

const getPeriodBounds = (startDate?: string, endDate?: string) => {
  const end = parseDateInput(endDate, true) ?? new Date();
  const start = parseDateInput(startDate, false)
    ?? new Date(end.getFullYear(), end.getMonth(), end.getDate() - 29, 0, 0, 0, 0);

  const normalizedStart = new Date(start.getFullYear(), start.getMonth(), start.getDate(), 0, 0, 0, 0);
  const normalizedEnd = new Date(end.getFullYear(), end.getMonth(), end.getDate(), 23, 59, 59, 999);
  return { start: normalizedStart, end: normalizedEnd };
};

const getMonthBounds = (periodMonth: string) => {
  const match = /^(\d{4})-(\d{2})$/.exec(periodMonth);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) return null;

  return {
    year,
    month,
    periodMonth,
    start: new Date(year, month - 1, 1, 0, 0, 0, 0),
    end: new Date(year, month, 0, 23, 59, 59, 999),
  };
};

const getTodayBounds = () => {
  const now = new Date();
  return {
    start: new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0),
    end: new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999),
  };
};

const getDayBoundsForDate = (value?: string) => {
  const baseDate = parseDateInput(value, false) ?? new Date();
  return {
    date: getDateKey(baseDate),
    start: new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate(), 0, 0, 0, 0),
    end: new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate(), 23, 59, 59, 999),
  };
};

const timeToMinutes = (value: string) => {
  const [hours, minutes] = String(value).slice(0, 5).split(':').map(Number);
  return (hours * 60) + minutes;
};

const formatTimeLabel = (value?: Date | string | null) => {
  if (!value) return null;
  const date = new Date(value);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
};

const getLateMinutes = ({
  scheduleEntryTime,
  actualEntryTime,
  lateToleranceMinutes,
}: {
  scheduleEntryTime?: string | null;
  actualEntryTime?: Date | string | null;
  lateToleranceMinutes: number;
}) => {
  if (!scheduleEntryTime || !actualEntryTime) return 0;
  const entryDate = new Date(actualEntryTime);
  const actualMinutes = entryDate.getHours() * 60 + entryDate.getMinutes();
  return Math.max(actualMinutes - timeToMinutes(scheduleEntryTime) - Math.max(lateToleranceMinutes, 0), 0);
};

const getScheduleSummary = (schedule?: WorkSchedule | null) => {
  if (!schedule) return null;
  const entry = schedule.entry_time ? String(schedule.entry_time).slice(0, 5) : '08:00';
  const exit = schedule.exit_time ? String(schedule.exit_time).slice(0, 5) : '18:00';
  const lunchDuration = Number(schedule.lunch_duration ?? 0);
  const workDays = Array.isArray(schedule.work_days) && schedule.work_days.length
    ? schedule.work_days.map(Number).filter((day) => day >= 0 && day <= 6)
    : [1, 2, 3, 4, 5];
    
  const entryMins = timeToMinutes(entry);
  let exitMins = timeToMinutes(exit);
  if (exitMins < entryMins) {
    exitMins += 24 * 60; // Adds 24 hours for night shifts crossing midnight
  }

  let dailyWorkload = Math.max(exitMins - entryMins - lunchDuration, 0);
  if (!schedule.entry_time || !schedule.exit_time) {
    dailyWorkload = 0; // Defaults to 0 so custom_workload takes over
  }

  return {
    entry_time: schedule.entry_time ? entry : null,
    exit_time: schedule.exit_time ? exit : null,
    lunch_duration: lunchDuration,
    flexible_lunch: Boolean(schedule.flexible_lunch),
    work_days: workDays,
    daily_workload_minutes: dailyWorkload,
    custom_workload: schedule.custom_workload as Record<string, number> | null,
  };
};

const createEmptyAttendanceMetrics = () => ({
  rawBalanceMinutesTotal: 0,
  payrollSettledMinutesTotal: 0,
  compensatedMinutesTotal: 0,
  workedMinutesTotal: 0,
  requiredMinutesTotal: 0,
  expectedMinutesTotal: 0,
  balanceMinutesTotal: 0,
  overtimeMinutes: 0,
  deficitMinutes: 0,
  nightMinutesTotal: 0,
  holidayWorkedMinutes: 0,
  completeDays: 0,
  incompleteDays: 0,
  absenceDays: 0,
  justifiedDays: 0,
  lateMinutesTotal: 0,
  dailyBalances: [] as Array<{
    date: string;
    entryTime: Date | string | null;
    exitTime: Date | string | null;
    workedMinutes: number;
    requiredMinutes: number;
    expectedMinutes: number;
    balanceMinutes: number;
    rawBalanceMinutes: number;
    payrollSettledMinutes: number;
    hasCompleteJourney: boolean;
    nightMinutes: number;
    isHoliday: boolean;
    holidayType: 'paid' | 'unpaid' | null;
    isJustifiedAbsence: boolean;
    isAbsence: boolean;
  }>,
  latestDailyBalance: null as {
    date: string;
    entryTime: Date | string | null;
    exitTime: Date | string | null;
    workedMinutes: number;
    requiredMinutes: number;
    balanceMinutes: number;
    hasCompleteJourney: boolean;
  } | null,
  monthlyBreakdown: [] as Array<{
    month: string;
    compensatedMinutes: number;
    payrollSettledMinutes: number;
    workedMinutes: number;
    requiredMinutes: number;
    expectedMinutes: number;
    balanceMinutes: number;
    overtimeMinutes: number;
    deficitMinutes: number;
    nightMinutes: number;
    holidayWorkedMinutes: number;
    absenceDays: number;
    justifiedDays: number;
  }>,
});

const getDateKey = (value: Date | string) => {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};

const accumulateMonthlyMetrics = (
  target: ReturnType<typeof createEmptyAttendanceMetrics>['monthlyBreakdown'],
  source: ReturnType<typeof createEmptyAttendanceMetrics>['monthlyBreakdown'],
) => {
  for (const row of source) {
    const current = target.find(item => item.month === row.month);
    if (!current) target.push({ ...row });
    else {
      const { month: _month, ...values } = row;
      for (const field of Object.keys(values) as Array<keyof typeof values>) current[field] += values[field];
    }
  }
  target.sort((a, b) => a.month.localeCompare(b.month));
};

const getWorkedMinutesForDay = (
  records: TimeRecord[],
  schedule?: WorkSchedule | null,
  options?: { lunchToleranceMinutes?: number; justifiedExitTime?: string | null }
) => {
  const validRecords = records.filter((record) => record.status !== 'rejected').sort(
    (a, b) => new Date(a.record_time).getTime() - new Date(b.record_time).getTime()
  );
  const entryRecord = validRecords.find((record) => record.record_type === 'entry');
  const exitRecord = [...validRecords].reverse().find((record) => record.record_type === 'exit');
  const lunchStartRecord = validRecords.find((record) => record.record_type === 'lunch_start');
  const lunchEndRecord = validRecords.find((record) => record.record_type === 'lunch_end');

  if (!entryRecord) {
    return {
      workedMinutes: 0,
      hasCompleteJourney: false,
      entryTime: null,
      exitTime: null,
      deductedLunchMinutes: 0,
    };
  }

  // Considera a jornada em andamento se a entrada foi há menos de 16 horas
  const hoursSinceEntry = (new Date().getTime() - new Date(entryRecord.record_time).getTime()) / 3600000;
  const inProgress = hoursSinceEntry < 16;
  let justifiedExitTime: Date | null = null;
  if (!exitRecord && options?.justifiedExitTime) {
    const [hours, minutes] = String(options.justifiedExitTime).slice(0, 5).split(':').map(Number);
    const candidate = new Date(entryRecord.record_time);
    candidate.setHours(hours, minutes, 0, 0);
    const lastRecordTime = validRecords.reduce(
      (latest, record) => Math.max(latest, new Date(record.record_time).getTime()),
      new Date(entryRecord.record_time).getTime()
    );
    if (Number.isFinite(hours) && Number.isFinite(minutes) && candidate.getTime() >= lastRecordTime) {
      justifiedExitTime = candidate;
    }
  }
  const effectiveExitTime = (exitRecord && entryRecord.id !== exitRecord.id) 
    ? exitRecord.record_time 
    : (justifiedExitTime ?? (inProgress ? new Date().toISOString() : entryRecord.record_time));
    
  const rawWorkedMinutes = Math.round((new Date(effectiveExitTime).getTime() - new Date(entryRecord.record_time).getTime()) / 60000);
  const plannedLunchMinutes = Number(schedule?.lunch_duration ?? 0);
  
  let actualLunchMinutes = null;
  if (lunchStartRecord && lunchEndRecord) {
    actualLunchMinutes = Math.max(
      Math.round((new Date(lunchEndRecord.record_time).getTime() - new Date(lunchStartRecord.record_time).getTime()) / 60000),
      0
    );
  } else if (lunchStartRecord && !lunchEndRecord) {
     if (inProgress) {
       actualLunchMinutes = Math.max(
        Math.round((new Date().getTime() - new Date(lunchStartRecord.record_time).getTime()) / 60000),
        0
      );
     } else {
       actualLunchMinutes = plannedLunchMinutes;
     }
  }

  const lunchToleranceMinutes = Math.max(Number(options?.lunchToleranceMinutes ?? 0), 0);
  let deductedLunchMinutes = 0;

  if (actualLunchMinutes !== null) {
    deductedLunchMinutes = actualLunchMinutes;
  } else {
    // Se não houve batida de almoço, mantém o intervalo previsto apenas em jornadas longas.
    if (rawWorkedMinutes > 360 && plannedLunchMinutes > 0) {
      deductedLunchMinutes = plannedLunchMinutes;
    }
  }

  const hasCompleteJourney = Boolean(entryRecord && exitRecord && entryRecord.id !== exitRecord.id);
  const workedMinutes = Math.max(rawWorkedMinutes - deductedLunchMinutes, 0);

  return {
    workedMinutes,
    hasCompleteJourney,
    entryTime: entryRecord.record_time,
    exitTime: exitRecord && entryRecord.id !== exitRecord.id ? exitRecord.record_time : null,
    deductedLunchMinutes,
  };
};

const getMonthKey = (dateKey: string) => dateKey.slice(0, 7);

const formatMonthLabel = (periodMonth: string) => {
  const bounds = getMonthBounds(periodMonth);
  if (!bounds) return periodMonth;

  return new Date(bounds.year, bounds.month - 1, 1).toLocaleDateString('pt-BR', {
    month: 'long',
    year: 'numeric',
  });
};

const getDateKeysInRange = (start: Date, end: Date) => {
  const result: string[] = [];
  const cursor = new Date(start.getFullYear(), start.getMonth(), start.getDate(), 0, 0, 0, 0);
  const final = new Date(end.getFullYear(), end.getMonth(), end.getDate(), 0, 0, 0, 0);

  while (cursor.getTime() <= final.getTime()) {
    result.push(getDateKey(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }

  return result;
};

const getWeekday = (dateKey: string) => {
  const date = new Date(`${dateKey}T00:00:00`);
  return date.getDay();
};

const isDateBeforeHire = (dateKey: string, hireDate?: string | null) => Boolean(hireDate && dateKey < hireDate);
const isDateOutsideEmployment = (dateKey: string, nonWorkingFromDate?: string | null) => (
  Boolean(nonWorkingFromDate && dateKey >= nonWorkingFromDate)
);

const getNonWorkingFromDate = (user: User) => (
  user.status === 'suspended' ? user.suspension_start_date : null
);

const shouldRequireWorkday = ({
  dateKey,
  requiredMinutesPerDay,
  holidayDates,
  justifiedAbsenceDates,
  workDays,
  customWorkload,
  hireDate,
}: {
  dateKey: string;
  requiredMinutesPerDay: number;
  holidayDates: Set<string>;
  justifiedAbsenceDates: Set<string>;
  workDays: number[];
  customWorkload?: Record<string, number> | null;
  hireDate?: string | null;
}) => {
  if (hireDate && dateKey < hireDate) {
    return false;
  }

  const weekday = getWeekday(dateKey);
  
  if (customWorkload && typeof customWorkload[weekday] === 'number') {
    if (customWorkload[weekday] <= 0) return false;
  } else {
    if (!requiredMinutesPerDay) return false;
    if (!workDays.includes(weekday)) return false;
  }
  
  if (holidayDates.has(dateKey)) return false;
  if (justifiedAbsenceDates.has(dateKey)) return false;
  return true;
};

const getGeoMapLink = (record?: TimeRecord | null) => {
  if (!record || record.latitude === null || record.longitude === null) return null;
  return `https://www.google.com/maps/search/?api=1&query=${record.latitude},${record.longitude}`;
};

const getNightMinutesBetween = (startValue: Date | string | null, endValue: Date | string | null, nightStart = '22:00', nightEnd = '05:00') => {
  if (!startValue || !endValue) return 0;
  const start = new Date(startValue);
  const end = new Date(endValue);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end.getTime() <= start.getTime()) return 0;

  const [nightStartHour, nightStartMinute] = nightStart.split(':').map(Number);
  const [nightEndHour, nightEndMinute] = nightEnd.split(':').map(Number);

  let totalMinutes = 0;
  const cursor = new Date(start.getFullYear(), start.getMonth(), start.getDate(), 0, 0, 0, 0);
  const final = new Date(end.getFullYear(), end.getMonth(), end.getDate(), 0, 0, 0, 0);

  while (cursor.getTime() <= final.getTime()) {
    const windowStart = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate(), nightStartHour, nightStartMinute, 0, 0);
    const windowEnd = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() + 1, nightEndHour, nightEndMinute, 0, 0);
    const overlapStart = Math.max(start.getTime(), windowStart.getTime());
    const overlapEnd = Math.min(end.getTime(), windowEnd.getTime());
    if (overlapEnd > overlapStart) {
      totalMinutes += Math.round((overlapEnd - overlapStart) / 60000);
    }
    cursor.setDate(cursor.getDate() + 1);
  }

  return totalMinutes;
};

type AttendanceDay = {
  date: string; entryTime: string | null; exitTime: string | null;
  workedMinutes: number; requiredMinutes: number; expectedMinutes: number;
  balanceMinutes: number; rawBalanceMinutes: number; payrollSettledMinutes: number;
  compensatedMinutes: number; scheduledCompensationMinutes: number; compensations: BankHoursLeave[];
  hasCompleteJourney: boolean; nightMinutes: number; lateMinutes: number;
  isHoliday: boolean; holidayType: 'paid' | 'unpaid' | null;
  isJustifiedAbsence: boolean; isAbsence: boolean; completeDay: boolean; incompleteDay: boolean;
};

const summarizeAttendanceDays = (dailyBalances: AttendanceDay[]) => {
  const monthlyMap = new Map<string, {
    month: string; workedMinutes: number; requiredMinutes: number; expectedMinutes: number; balanceMinutes: number;
    payrollSettledMinutes: number; compensatedMinutes: number; overtimeMinutes: number; deficitMinutes: number;
    nightMinutes: number; holidayWorkedMinutes: number; absenceDays: number; justifiedDays: number;
  }>();
  for (const day of dailyBalances) {
    const month = getMonthKey(day.date);
    const bucket = monthlyMap.get(month) ?? { month, workedMinutes: 0, requiredMinutes: 0, expectedMinutes: 0,
      balanceMinutes: 0, payrollSettledMinutes: 0, compensatedMinutes: 0, overtimeMinutes: 0, deficitMinutes: 0,
      nightMinutes: 0, holidayWorkedMinutes: 0, absenceDays: 0, justifiedDays: 0 };
    const attendanceBalance = day.balanceMinutes + day.compensatedMinutes;
    bucket.workedMinutes += day.workedMinutes;
    bucket.requiredMinutes += day.requiredMinutes;
    bucket.expectedMinutes += day.expectedMinutes;
    bucket.balanceMinutes += day.balanceMinutes;
    bucket.payrollSettledMinutes += day.payrollSettledMinutes;
    bucket.compensatedMinutes += day.compensatedMinutes;
    bucket.overtimeMinutes += Math.max(attendanceBalance, 0);
    bucket.deficitMinutes += Math.max(-attendanceBalance, 0);
    bucket.nightMinutes += day.nightMinutes;
    bucket.holidayWorkedMinutes += day.isHoliday ? day.workedMinutes : 0;
    bucket.absenceDays += Number(day.isAbsence);
    bucket.justifiedDays += Number(day.isJustifiedAbsence);
    monthlyMap.set(month, bucket);
  }
  const sum = (field: 'workedMinutes' | 'requiredMinutes' | 'expectedMinutes' | 'balanceMinutes' | 'rawBalanceMinutes' | 'payrollSettledMinutes' | 'compensatedMinutes' | 'nightMinutes' | 'lateMinutes') => dailyBalances.reduce((total, day) => total + day[field], 0);
  const months = [...monthlyMap.values()];
  return {
    workedMinutesTotal: sum('workedMinutes'), requiredMinutesTotal: sum('requiredMinutes'), expectedMinutesTotal: sum('expectedMinutes'),
    balanceMinutesTotal: sum('balanceMinutes'), rawBalanceMinutesTotal: sum('rawBalanceMinutes'), payrollSettledMinutesTotal: sum('payrollSettledMinutes'),
    compensatedMinutesTotal: sum('compensatedMinutes'), overtimeMinutes: months.reduce((total, month) => total + month.overtimeMinutes, 0),
    deficitMinutes: months.reduce((total, month) => total + month.deficitMinutes, 0), nightMinutesTotal: sum('nightMinutes'),
    holidayWorkedMinutes: months.reduce((total, month) => total + month.holidayWorkedMinutes, 0),
    completeDays: dailyBalances.filter(day => day.completeDay).length, incompleteDays: dailyBalances.filter(day => day.incompleteDay).length,
    absenceDays: dailyBalances.filter(day => day.isAbsence).length, justifiedDays: dailyBalances.filter(day => day.isJustifiedAbsence).length,
    lateMinutesTotal: sum('lateMinutes'), dailyBalances,
    latestDailyBalance: dailyBalances.find(day => day.date === getDateKey(new Date())) ?? null,
    monthlyBreakdown: months.sort((a, b) => a.month.localeCompare(b.month)),
  };
};

export const buildAttendanceMetrics = (
  records: TimeRecord[],
  schedule: WorkSchedule | null | undefined,
  options: {
    start: Date;
    end: Date;
    scheduleVersions?: UserScheduleVersion[];
    frozenDays?: Map<string, AttendanceDay>;
    holidayDates: Set<string>;
    unpaidHolidayDates?: Set<string>;
    allHolidayDates?: Set<string>;
    justifiedAbsenceDates: Set<string>;
    partialAbsenceMinutesByDate?: Map<string, number>;
    partialAbsenceStartTimeByDate?: Map<string, string>;
    externalWorkDates?: Set<string>;
    payrollSettlementsByDate?: Map<string, number>;
    bankHoursLeavesByDate?: Map<string, BankHoursLeave[]>;
    nightShiftStart: string;
    nightShiftEnd: string;
    lateToleranceMinutes: number;
    lunchToleranceMinutes: number;
    hireDate?: string | null;
    nonWorkingFromDate?: string | null;
  }
) => {
  const recordsByDate = new Map<string, TimeRecord[]>();

  for (const record of records) {
    const key = getDateKey(record.record_time);
    const bucket = recordsByDate.get(key) ?? [];
    bucket.push(record);
    recordsByDate.set(key, bucket);
  }

  const dailyBalances: AttendanceDay[] = getDateKeysInRange(options.start, options.end).map((date) => {
      const frozen = options.frozenDays?.get(date);
      if (frozen) return frozen;
      if (isDateBeforeHire(date, options.hireDate) || isDateOutsideEmployment(date, options.nonWorkingFromDate)) {
        return {
          date,
          entryTime: null,
          exitTime: null,
          workedMinutes: 0,
          requiredMinutes: 0,
          expectedMinutes: 0,
          balanceMinutes: 0,
          rawBalanceMinutes: 0,
          payrollSettledMinutes: 0, compensatedMinutes: 0, scheduledCompensationMinutes: 0, compensations: [],
          lateMinutes: 0, completeDay: false, incompleteDay: false,
          hasCompleteJourney: false,
          nightMinutes: 0,
          isHoliday: false,
          holidayType: null,
          isJustifiedAbsence: false,
          isAbsence: false,
        };
      }

      const daySchedule = resolveScheduleForDate(schedule, options.scheduleVersions, date);
      const scheduleSummary = getScheduleSummary(daySchedule);
      const requiredMinutesPerDay = scheduleSummary?.daily_workload_minutes ?? 0;
      const workDays = scheduleSummary?.work_days ?? [1, 2, 3, 4, 5];
      const compensations = options.bankHoursLeavesByDate?.get(date) ?? [];
      const scheduledCompensationMinutes = compensations.reduce((sum, row) => sum + row.minutes, 0);
      const { compensatedMinutes } = bankHoursLeaveEffect(date, scheduledCompensationMinutes);
      const dayRecords = recordsByDate.get(date) ?? [];
      const { workedMinutes, hasCompleteJourney, entryTime, exitTime } = getWorkedMinutesForDay(dayRecords, daySchedule, {
        lunchToleranceMinutes: options.lunchToleranceMinutes,
        justifiedExitTime: options.partialAbsenceStartTimeByDate?.get(date),
      });
      const requiresWorkday = shouldRequireWorkday({
        dateKey: date,
        requiredMinutesPerDay,
        holidayDates: options.holidayDates,
        justifiedAbsenceDates: options.justifiedAbsenceDates,
        workDays,
        customWorkload: scheduleSummary?.custom_workload,
        hireDate: options.hireDate,
      });

      const weekday = getWeekday(date);
      let expectedMinutesForDay = requiredMinutesPerDay;
      if (scheduleSummary?.custom_workload && typeof scheduleSummary.custom_workload[weekday] === 'number') {
        expectedMinutesForDay = scheduleSummary.custom_workload[weekday];
      }

      const isExternalWork = options.externalWorkDates?.has(date) ?? false;
      const expectedMinutes = requiresWorkday ? expectedMinutesForDay : 0;
      let lateMinutes = 0;
      if (entryTime && daySchedule?.entry_time && !isExternalWork) {
        lateMinutes = getLateMinutes({
          scheduleEntryTime: entryAfterBankHoursLeave(String(daySchedule.entry_time), compensations),
          actualEntryTime: entryTime,
          lateToleranceMinutes: options.lateToleranceMinutes,
        });
      }

      let requiredMinutes = Math.max(expectedMinutes - compensatedMinutes, 0);
      
      const todayStr = getDateKey(new Date());
      if (date > todayStr) {
        requiredMinutes = 0;
      } else if (date === todayStr && !isExternalWork) {
        // Durante o dia atual, não debita horas não trabalhadas antecipadamente no saldo banco.
        // Apenas o que a pessoa já trabalhou "abate" a exigência temporariamente, ou o saldo banco ficaria muito negativo durante a jornada.
        if (hasCompleteJourney) {
          requiredMinutes = Math.max(expectedMinutes - compensatedMinutes, 0);
        } else {
          requiredMinutes = Math.min(workedMinutes + lateMinutes, Math.max(expectedMinutes - compensatedMinutes, 0));
        }
      }

      let finalWorkedMinutes = workedMinutes;
      if (isExternalWork && date <= todayStr) {
        finalWorkedMinutes = Math.max(workedMinutes, expectedMinutes);
      }

      const partialAbsenceMinutes = options.partialAbsenceMinutesByDate?.get(date) ?? 0;
      if (partialAbsenceMinutes > 0) {
        requiredMinutes = applyPartialAbsenceCredit({
          requiredMinutes,
          workedMinutes: finalWorkedMinutes,
          absenceMinutes: partialAbsenceMinutes,
        }).requiredMinutes;
      }

      const isUnpaidHoliday = options.unpaidHolidayDates?.has(date) ?? false;
      const isAbsence = dayRecords.length === 0 && requiredMinutes > 0 && !isExternalWork && !isUnpaidHoliday;
      const { balanceMinutes: attendanceBalance, rawBalanceMinutes, payrollSettledMinutes } = applyPayrollAbsenceSettlement(
        finalWorkedMinutes - requiredMinutes,
        isAbsence && !scheduledCompensationMinutes,
        options.payrollSettlementsByDate?.get(date) ?? 0,
      );
      const balanceMinutes = attendanceBalance - compensatedMinutes;
      const nightMinutes = getNightMinutesBetween(entryTime, exitTime, options.nightShiftStart, options.nightShiftEnd);
      
      const isHolidayAny = options.allHolidayDates?.has(date) ?? options.holidayDates.has(date);

      return {
        date,
        entryTime: formatTimeLabel(entryTime),
        exitTime: formatTimeLabel(exitTime),
        workedMinutes: finalWorkedMinutes,
        requiredMinutes,
        expectedMinutes,
        balanceMinutes,
        rawBalanceMinutes,
        payrollSettledMinutes, compensatedMinutes, scheduledCompensationMinutes, compensations,
        hasCompleteJourney: hasCompleteJourney || (isExternalWork && date <= todayStr),
        nightMinutes, lateMinutes,
        completeDay: (dayRecords.length > 0 && hasCompleteJourney) || (isExternalWork && date <= todayStr),
        incompleteDay: dayRecords.length > 0 && !hasCompleteJourney && !(isExternalWork && date <= todayStr),
        isHoliday: isHolidayAny,
        holidayType: isHolidayAny ? (isUnpaidHoliday ? 'unpaid' as const : 'paid' as const) : null,
        isJustifiedAbsence: options.justifiedAbsenceDates.has(date) || partialAbsenceMinutes > 0 || scheduledCompensationMinutes > 0,
        isAbsence: dayRecords.length === 0 && requiredMinutes > 0 && !isExternalWork && !isUnpaidHoliday,
      };
    });

  return summarizeAttendanceDays(dailyBalances);
};

const buildDailyTimeline = (
  dateKey: string,
  records: TimeRecord[],
  schedule?: WorkSchedule | null,
  options?: { lunchToleranceMinutes?: number; lateToleranceMinutes?: number; isJustified?: boolean; partialAbsenceMinutes?: number; partialAbsenceStartTime?: string | null; isHoliday?: boolean; isExternalWork?: boolean; hireDate?: string | null; nonWorkingFromDate?: string | null; }
) => {
  if (isDateBeforeHire(dateKey, options?.hireDate) || isDateOutsideEmployment(dateKey, options?.nonWorkingFromDate)) {
    return {
      status: 'absent' as const,
      entryTime: null,
      lunchStartTime: null,
      lunchEndTime: null,
      exitTime: null,
      workedMinutes: 0,
      expectedMinutes: 0,
      requiredMinutes: 0,
      balanceMinutes: 0,
      recordCount: 0,
    };
  }

  const validRecords = records
    .filter((record) => record.status !== 'rejected')
    .sort((a, b) => new Date(a.record_time).getTime() - new Date(b.record_time).getTime());

  const scheduleSummary = getScheduleSummary(schedule);
  const requiredMinutesPerDay = scheduleSummary?.daily_workload_minutes ?? 0;
  const workDays = scheduleSummary?.work_days ?? [1, 2, 3, 4, 5];
  
  const isExternalWork = options?.isExternalWork ?? false;
  
  const requiresWorkday = shouldRequireWorkday({
    dateKey,
    requiredMinutesPerDay,
    holidayDates: new Set(options?.isHoliday ? [dateKey] : []),
    justifiedAbsenceDates: new Set(options?.isJustified ? [dateKey] : []),
    workDays,
    customWorkload: scheduleSummary?.custom_workload,
    hireDate: options?.hireDate,
  });

  const weekday = getWeekday(dateKey);
  let expectedMinutesForDay = requiredMinutesPerDay;
  if (scheduleSummary?.custom_workload && typeof scheduleSummary.custom_workload[weekday] === 'number') {
    expectedMinutesForDay = scheduleSummary.custom_workload[weekday];
  }
  const expectedMinutes = requiresWorkday ? expectedMinutesForDay : 0;

  if (!validRecords.length) {
    let requiredMinutes = expectedMinutes;
    const todayStr = getDateKey(new Date());
    if (dateKey > todayStr) requiredMinutes = 0;
    else if (dateKey === todayStr && !isExternalWork) requiredMinutes = 0; // Se não tem batida hoje ainda, não dá deficit antecipado
    
    let finalWorkedMinutes = 0;
    if (isExternalWork && dateKey <= todayStr) {
      finalWorkedMinutes = expectedMinutes;
      requiredMinutes = expectedMinutes;
    }
    if (options?.partialAbsenceMinutes) {
      requiredMinutes = applyPartialAbsenceCredit({
        requiredMinutes,
        workedMinutes: finalWorkedMinutes,
        absenceMinutes: options.partialAbsenceMinutes,
      }).requiredMinutes;
    }
    
    return {
      status: isExternalWork && dateKey <= todayStr ? 'complete' as const : 'absent' as const,
      entryTime: null,
      lunchStartTime: null,
      lunchEndTime: null,
      exitTime: null,
      workedMinutes: finalWorkedMinutes,
      expectedMinutes,
      requiredMinutes,
      balanceMinutes: finalWorkedMinutes - requiredMinutes,
      recordCount: 0,
    };
  }

  const entryRecord = validRecords.find((record) => record.record_type === 'entry');
  const lunchStartRecord = validRecords.find((record) => record.record_type === 'lunch_start');
  const lunchEndRecord = validRecords.find((record) => record.record_type === 'lunch_end');
  const exitRecord = [...validRecords].reverse().find((record) => record.record_type === 'exit');
  const workedSummary = getWorkedMinutesForDay(validRecords, schedule, {
    lunchToleranceMinutes: options?.lunchToleranceMinutes,
    justifiedExitTime: options?.partialAbsenceStartTime,
  });
  
  let lateMinutes = 0;
  if (workedSummary.entryTime && schedule?.entry_time && !isExternalWork) {
    lateMinutes = getLateMinutes({
      scheduleEntryTime: String(schedule.entry_time).slice(0, 5),
      actualEntryTime: workedSummary.entryTime,
      lateToleranceMinutes: options?.lateToleranceMinutes ?? 0,
    });
  }
  
  const todayStr = getDateKey(new Date());
  let requiredMinutes = expectedMinutes;
  if (dateKey > todayStr) {
    requiredMinutes = 0;
  } else if (dateKey === todayStr && !isExternalWork) {
    if (workedSummary.hasCompleteJourney) {
      requiredMinutes = expectedMinutes;
    } else {
      requiredMinutes = Math.min(workedSummary.workedMinutes + lateMinutes, expectedMinutes);
    }
  }
  
  let finalWorkedMinutes = workedSummary.workedMinutes;
  if (isExternalWork && dateKey <= todayStr) {
    finalWorkedMinutes = Math.max(workedSummary.workedMinutes, expectedMinutes);
    requiredMinutes = expectedMinutes;
  }
  if (options?.partialAbsenceMinutes) {
    requiredMinutes = applyPartialAbsenceCredit({
      requiredMinutes,
      workedMinutes: finalWorkedMinutes,
      absenceMinutes: options.partialAbsenceMinutes,
    }).requiredMinutes;
  }
  
  const hasExit = Boolean(exitRecord);

  return {
    status: (hasExit || (isExternalWork && dateKey <= todayStr)) ? 'complete' as const : 'in_progress' as const,
    entryTime: formatTimeLabel(entryRecord?.record_time),
    lunchStartTime: formatTimeLabel(lunchStartRecord?.record_time),
    lunchEndTime: formatTimeLabel(lunchEndRecord?.record_time),
    exitTime: formatTimeLabel(exitRecord?.record_time),
    workedMinutes: finalWorkedMinutes,
    expectedMinutes,
    requiredMinutes,
    balanceMinutes: finalWorkedMinutes - requiredMinutes,
    recordCount: validRecords.length,
  };
};

const getScopedUsers = async (req: AuthRequest, departmentId?: number | null, userId?: number | null) => {
  const requester = req.user;
  if (!requester) {
    throw new Error('Não autorizado.');
  }

  const where: Record<string, unknown> = { status: { [Op.ne]: 'inactive' }, requires_time_tracking: true };
  
  if (requester.role === 'employee') {
    where.id = requester.id;
  }
  
  if (departmentId && requester.role !== 'employee') {
    where.department_id = departmentId;
  }
  if (userId && requester.role !== 'employee') {
    where.id = userId;
  }

  const users = await User.findAll({
    where,
    attributes: ['id', 'name', 'registration_number', 'department_id', 'manager_id', 'work_type', 'status', 'remote_clock_in_enabled', 'hire_date', 'suspension_start_date'],
    include: [
      { model: Department, as: 'department', attributes: ['id', 'name'], required: false },
      { model: User, as: 'manager', attributes: ['id', 'name'], required: false },
      { model: WorkSchedule, as: 'schedule', attributes: ['id', 'entry_time', 'exit_time', 'lunch_duration', 'flexible_lunch', 'work_days', 'custom_workload'], required: false },
    ],
    order: [['name', 'ASC']],
  }) as Array<User & { department?: Department | null; manager?: User | null; schedule?: WorkSchedule | null }>;

  await loadScheduleVersions(users);
  if (requester.role === 'manager') {
    const managedIds = new Set(await getManagedUserIds(requester.id, null, 'view_reports'));
    return users.filter(user => managedIds.has(user.id));
  }

  return users;
};

const getScopedUser = async (req: AuthRequest, userId: number) => {
  const requester = req.user;
  if (!requester) {
    throw new Error('Não autorizado.');
  }

  const where: Record<string, unknown> = {
    status: { [Op.ne]: 'inactive' },
    requires_time_tracking: true,
  };

  if (requester.role === 'employee') {
    where.id = requester.id;
  } else {
    where.id = userId;
  }

  const user = await User.findOne({
    where,
    attributes: ['id', 'name', 'registration_number', 'department_id', 'manager_id', 'status', 'hire_date', 'suspension_start_date'],
    include: [
      { model: Department, as: 'department', attributes: ['id', 'name'], required: false },
      { model: User, as: 'manager', attributes: ['id', 'name'], required: false },
      { model: WorkSchedule, as: 'schedule', attributes: ['id', 'entry_time', 'exit_time', 'lunch_duration', 'flexible_lunch', 'work_days', 'custom_workload'], required: false },
    ],
  }) as (User & { department?: Department | null; manager?: User | null; schedule?: WorkSchedule | null }) | null;

  if (!user) return null;

  if (requester.role === 'manager') {
    if (!await isManagerResponsibleForUser(requester.id, null, user, 'view_reports')) return null;
  }

  await loadScheduleVersions([user]);
  return user;
};

const getReportingContext = async (userIds: number[], start: Date, end: Date, transaction?: Transaction) => {
  const [companyProfile, holidays, approvedRequests, payrollSettlements, bankHoursLeaves, closedPeriods] = await Promise.all([
    CompanyProfile.findOne({ transaction }),
    Holiday.findAll({
      transaction,
      where: {
        holiday_date: {
          [Op.between]: [getDateKey(start), getDateKey(end)],
        },
      },
      order: [['holiday_date', 'ASC']],
    }),
    EmployeeRequest.findAll({
      transaction,
      where: {
        user_id: { [Op.in]: userIds },
        status: 'approved',
        target_date: {
          [Op.between]: [getDateKey(start), getDateKey(end)],
        },
        request_type: { [Op.in]: ['medical_certificate', 'declaration', 'vacation', 'day_off', 'external_work'] },
      },
      order: [['target_date', 'ASC']],
    }),
    PayrollAbsenceSettlement.findAll({ transaction, where: {
      user_id: { [Op.in]: userIds }, reversed_at: null,
      absence_date: { [Op.between]: [getDateKey(start), getDateKey(end)] },
    } }),
    BankHoursCompensation.findAll({ transaction, where: { user_id: { [Op.in]: userIds }, reversed_at: null, leave_date: { [Op.between]: [getDateKey(start), getDateKey(end)] } } }),
    MonthlyClosing.findAll({ transaction, where: { status: 'closed', period_start: { [Op.lte]: getDateKey(end) }, period_end: { [Op.gte]: getDateKey(start) } } }),
  ]);

  const frozenDaysByUser = new Map<number, Map<string, AttendanceDay>>();
  for (const closing of closedPeriods) {
    const snapshot = closing.snapshot as { employeeDailyBalances?: Array<{ userId: number; days: AttendanceDay[] }> } | null;
    for (const employee of snapshot?.employeeDailyBalances ?? []) {
      if (!userIds.includes(employee.userId)) continue;
      const days = frozenDaysByUser.get(employee.userId) ?? new Map<string, AttendanceDay>();
      for (const day of employee.days) if (day.date >= getDateKey(start) && day.date <= getDateKey(end)) days.set(day.date, day);
      frozenDaysByUser.set(employee.userId, days);
    }
  }
  const bankHoursLeavesByUser = new Map<number, Map<string, BankHoursLeave[]>>();
  for (const row of bankHoursLeaves) {
    const dates = bankHoursLeavesByUser.get(row.user_id) ?? new Map<string, BankHoursLeave[]>();
    dates.set(row.leave_date, [...(dates.get(row.leave_date) ?? []), bankHoursLeaveView(row)]);
    bankHoursLeavesByUser.set(row.user_id, dates);
  }
  const holidayDates = new Set(holidays.filter(h => h.is_paid).map((holiday) => getDateKey(String(holiday.holiday_date))));
  const unpaidHolidayDates = new Set(holidays.filter(h => !h.is_paid).map((holiday) => getDateKey(String(holiday.holiday_date))));
  const allHolidayDates = new Set(holidays.map((holiday) => getDateKey(String(holiday.holiday_date))));
  
  const justifiedAbsencesByUser = new Map<number, Set<string>>();
  const partialAbsenceMinutesByUser = new Map<number, Map<string, number>>();
  const partialAbsenceStartTimeByUser = new Map<number, Map<string, string>>();
  const externalWorkByUser = new Map<number, Set<string>>();
  const payrollSettlementsByUser = new Map<number, Map<string, number>>();
  for (const settlement of payrollSettlements) {
    const dates = payrollSettlementsByUser.get(settlement.user_id) ?? new Map<string, number>();
    dates.set(settlement.absence_date, (dates.get(settlement.absence_date) ?? 0) + settlement.minutes);
    payrollSettlementsByUser.set(settlement.user_id, dates);
  }
  
  for (const request of approvedRequests) {
    if (request.request_type === 'external_work') {
      const bucket = externalWorkByUser.get(request.user_id) ?? new Set<string>();
      bucket.add(String(request.target_date));
      externalWorkByUser.set(request.user_id, bucket);
    } else if (request.request_type === 'declaration' && request.absence_start_time && request.absence_end_time) {
      const bucket = partialAbsenceMinutesByUser.get(request.user_id) ?? new Map<string, number>();
      const dateKey = String(request.target_date);
      bucket.set(dateKey, (bucket.get(dateKey) ?? 0) + getTimeRangeMinutes(request.absence_start_time, request.absence_end_time));
      partialAbsenceMinutesByUser.set(request.user_id, bucket);

      const startTimeBucket = partialAbsenceStartTimeByUser.get(request.user_id) ?? new Map<string, string>();
      const currentStartTime = startTimeBucket.get(dateKey);
      if (!currentStartTime || request.absence_start_time < currentStartTime) {
        startTimeBucket.set(dateKey, request.absence_start_time);
      }
      partialAbsenceStartTimeByUser.set(request.user_id, startTimeBucket);
    } else {
      const bucket = justifiedAbsencesByUser.get(request.user_id) ?? new Set<string>();
      bucket.add(String(request.target_date));
      justifiedAbsencesByUser.set(request.user_id, bucket);
    }
  }

  for (const row of bankHoursLeaves) {
    if (row.mode !== 'full_day') continue;
    const dates = justifiedAbsencesByUser.get(row.user_id) ?? new Set<string>();
    dates.add(row.leave_date);
    justifiedAbsencesByUser.set(row.user_id, dates);
  }

  return {
    companyProfile,
    holidays,
    holidayDates,
    unpaidHolidayDates,
    allHolidayDates,
    justifiedAbsencesByUser,
    partialAbsenceMinutesByUser,
    partialAbsenceStartTimeByUser,
    externalWorkByUser,
    payrollSettlementsByUser, bankHoursLeavesByUser, frozenDaysByUser,
  };
};

const getUsersForMonthlyClosing = async (transaction?: Transaction) => {
  const users = (await User.findAll({
    transaction, lock: transaction?.LOCK.UPDATE,
    where: { status: { [Op.ne]: 'inactive' }, requires_time_tracking: true },
    attributes: ['id', 'name', 'registration_number', 'department_id', 'manager_id', 'hire_date', 'status', 'suspension_start_date'],
    include: [
      { model: Department, as: 'department', attributes: ['id', 'name'], required: false },
      { model: User, as: 'manager', attributes: ['id', 'name'], required: false },
      { model: WorkSchedule, as: 'schedule', attributes: ['id', 'entry_time', 'exit_time', 'lunch_duration', 'flexible_lunch', 'work_days', 'custom_workload'], required: false },
    ],
    order: [['name', 'ASC']],
  })) as Array<User & { department?: Department | null; manager?: User | null; schedule?: WorkSchedule | null }>;
  await loadScheduleVersions(users, transaction);
  return users;
};

const formatClosingLabel = (key: string) => `${formatMonthLabel(key.slice(0, 7))}${key.endsWith('-Q1') ? ' · 1ª quinzena' : key.endsWith('-Q2') ? ' · 2ª quinzena' : ''}`;

const buildMonthlyClosingSnapshot = async (periodMonth: string, transaction?: Transaction) => {
  const bounds = getClosingPeriodBounds(periodMonth);
  if (!bounds) {
    throw new Error('Competência inválida. Use o formato AAAA-MM.');
  }

  const users = await getUsersForMonthlyClosing(transaction);
  const userIds = users.map((user) => user.id);

  if (!userIds.length) {
    return {
      periodMonth,
      periodLabel: formatClosingLabel(periodMonth),
      periodStart: getDateKey(bounds.start),
      periodEnd: getDateKey(bounds.end),
      totalEmployees: 0,
      bankHours: createEmptyAttendanceMetrics(),
      employeeDailyBalances: [] as Array<{ userId: number; days: AttendanceDay[] }>,
      snapshotVersion: 2,
    };
  }

  const [records, reportingContext] = await Promise.all([
    TimeRecord.findAll({
      transaction,
      where: {
        user_id: { [Op.in]: userIds },
        record_time: { [Op.between]: [bounds.start, bounds.end] },
      },
      order: [['record_time', 'ASC']],
    }),
    getReportingContext(userIds, bounds.start, bounds.end, transaction),
  ]);

  const recordsByUser = new Map<number, TimeRecord[]>();
  for (const record of records) {
    const bucket = recordsByUser.get(record.user_id) ?? [];
    bucket.push(record);
    recordsByUser.set(record.user_id, bucket);
  }

  const nightShiftStart = reportingContext.companyProfile?.night_shift_start ?? '22:00';
  const nightShiftEnd = reportingContext.companyProfile?.night_shift_end ?? '05:00';
  const lateToleranceMinutes = Number(reportingContext.companyProfile?.late_tolerance_minutes ?? 5);
  const lunchToleranceMinutes = Number(reportingContext.companyProfile?.lunch_tolerance_minutes ?? 10);

  const employeeDailyBalances: Array<{ userId: number; days: AttendanceDay[] }> = [];
  const bankHours = users.reduce((acc, user) => {
    const metrics = buildAttendanceMetrics(recordsByUser.get(user.id) ?? [], user.schedule, {
      scheduleVersions: user.schedule_versions,
        start: bounds.start,
        end: bounds.end,
        holidayDates: reportingContext.holidayDates,
        unpaidHolidayDates: reportingContext.unpaidHolidayDates,
        allHolidayDates: reportingContext.allHolidayDates,
        justifiedAbsenceDates: reportingContext.justifiedAbsencesByUser.get(user.id) ?? new Set<string>(),
        partialAbsenceMinutesByDate: reportingContext.partialAbsenceMinutesByUser.get(user.id) ?? new Map<string, number>(),
        partialAbsenceStartTimeByDate: reportingContext.partialAbsenceStartTimeByUser.get(user.id) ?? new Map<string, string>(),
        externalWorkDates: reportingContext.externalWorkByUser.get(user.id) ?? new Set<string>(),
        payrollSettlementsByDate: reportingContext.payrollSettlementsByUser.get(user.id),
        bankHoursLeavesByDate: reportingContext.bankHoursLeavesByUser.get(user.id),
        frozenDays: reportingContext.frozenDaysByUser.get(user.id),
        nightShiftStart,
        nightShiftEnd,
        lateToleranceMinutes,
        lunchToleranceMinutes,
        hireDate: user.hire_date,
        nonWorkingFromDate: getNonWorkingFromDate(user),
      });

    employeeDailyBalances.push({ userId: user.id, days: metrics.dailyBalances });
    acc.workedMinutesTotal += metrics.workedMinutesTotal;
    acc.requiredMinutesTotal += metrics.requiredMinutesTotal;
    acc.expectedMinutesTotal += metrics.expectedMinutesTotal;
    acc.balanceMinutesTotal += metrics.balanceMinutesTotal;
    acc.rawBalanceMinutesTotal += metrics.rawBalanceMinutesTotal;
    acc.payrollSettledMinutesTotal += metrics.payrollSettledMinutesTotal;
    acc.compensatedMinutesTotal += metrics.compensatedMinutesTotal;
    acc.overtimeMinutes += metrics.overtimeMinutes;
    acc.deficitMinutes += metrics.deficitMinutes;
    acc.nightMinutesTotal += metrics.nightMinutesTotal;
    acc.holidayWorkedMinutes += metrics.holidayWorkedMinutes;
    acc.completeDays += metrics.completeDays;
    acc.incompleteDays += metrics.incompleteDays;
    acc.absenceDays += metrics.absenceDays;
    acc.justifiedDays += metrics.justifiedDays;
    acc.lateMinutesTotal += metrics.lateMinutesTotal;
    accumulateMonthlyMetrics(acc.monthlyBreakdown, metrics.monthlyBreakdown);
    
    if (users.length === 1) {
      acc.latestDailyBalance = metrics.latestDailyBalance;
    }
    
    return acc;
  }, createEmptyAttendanceMetrics());

  return {
    periodMonth,
    periodLabel: formatClosingLabel(periodMonth),
    periodStart: getDateKey(bounds.start),
    periodEnd: getDateKey(bounds.end),
    totalEmployees: users.length,
    bankHours,
    employeeDailyBalances,
    snapshotVersion: 2,
  };
};

const serializeMonthlyClosing = (
  record: (MonthlyClosing & { closedByUser?: User | null; reopenedByUser?: User | null }) | null,
  fallbackPeriodMonth?: string
) => {
  const periodMonth = record?.period_month ?? fallbackPeriodMonth ?? '';
  const bounds = getClosingPeriodBounds(periodMonth);
  const { employeeDailyBalances: _privateDays, ...publicSnapshot } = (record?.snapshot ?? {}) as Record<string, unknown>;

  return {
    id: record?.id ?? null,
    periodMonth,
    periodLabel: formatClosingLabel(periodMonth),
    periodStart: record?.period_start ?? (bounds ? getDateKey(bounds.start) : ''),
    periodEnd: record?.period_end ?? (bounds ? getDateKey(bounds.end) : ''),
    status: record?.status ?? 'open',
    notes: record?.notes ?? null,
    reopenReason: record?.reopen_reason ?? null,
    closedAt: record?.closed_at ?? null,
    closedByName: record?.closedByUser?.name ?? null,
    reopenedAt: record?.reopened_at ?? null,
    reopenedByName: record?.reopenedByUser?.name ?? null,
    snapshot: record?.snapshot ? publicSnapshot : null,
  };
};

export const getHrSummary = async (req: AuthRequest, res: Response) => {
  try {
    const requester = req.user;
    if (!requester) {
      return res.status(401).json({ success: false, error: 'Usuário não autenticado.' });
    }

    const isManagement = ['admin', 'manager'].includes(requester.role);
    const departmentId = isManagement && req.query.departmentId ? Number(req.query.departmentId) : null;
    const userId = req.query.userId ? Number(req.query.userId) : null;
    
    const { start, end } = resolveReportPeriod(
      typeof req.query.startDate === 'string' ? req.query.startDate : undefined,
      typeof req.query.endDate === 'string' ? req.query.endDate : undefined
    );
    const { start: todayStart, end: todayEnd } = getTodayBounds();

    const scopedUsers = await getScopedUsers(req, departmentId, userId);
    const users = req.query.operationalOnly === 'true'
      ? scopedUsers.filter((user) => user.status === 'active')
      : scopedUsers;
    const userIds = users.map((user) => user.id);

    const emptyResponse = {
      metrics: {
        totalEmployees: 0,
        presentToday: 0,
        missingToday: 0,
        lateToday: 0,
        pendingApprovals: 0,
        adjustedRecords: 0,
        rejectedRecords: 0,
        pinFallbacks: 0,
        biometricFailures: 0,
      },
      lateArrivals: [],
      todayTimeRecords: [],
      bankHours: createEmptyAttendanceMetrics(),
      absenceDocumentStats: {
        total: 0,
        pending: 0,
        approved: 0,
        rejected: 0,
        medicalCertificates: 0,
        declarations: 0,
        vacations: 0,
        dayOffs: 0,
        withAttachment: 0,
      },
      absenceDocuments: [],
      departmentBreakdown: [],
      exceptionQueue: [],
      period: { start, end },
    };

    if (!userIds.length) {
      return res.json({ success: true, data: emptyResponse });
    }

    const reportingContext = await getReportingContext(userIds, start, end);
    const nightShiftStart = reportingContext.companyProfile?.night_shift_start ?? '22:00';
    const nightShiftEnd = reportingContext.companyProfile?.night_shift_end ?? '05:00';
    const lateToleranceMinutes = Number(reportingContext.companyProfile?.late_tolerance_minutes ?? 5);
    const lunchToleranceMinutes = Number(reportingContext.companyProfile?.lunch_tolerance_minutes ?? 10);
    const absenceDocuments = (await EmployeeRequest.findAll({
      where: {
        user_id: { [Op.in]: userIds },
        target_date: {
          [Op.between]: [getDateKey(start), getDateKey(end)],
        },
        request_type: { [Op.in]: ['medical_certificate', 'declaration', 'vacation', 'day_off', 'external_work', 'time_adjustment'] },
      },
      include: [
        {
          model: User,
          as: 'requester',
          attributes: ['id', 'name', 'registration_number', 'department_id', 'manager_id'],
          include: [{ model: Department, as: 'department', attributes: ['id', 'name'], required: false }],
        },
        {
          model: User,
          as: 'reviewer',
          attributes: ['id', 'name'],
          required: false,
        },
      ],
      order: [['target_date', 'DESC'], ['created_at', 'DESC']],
    })) as Array<EmployeeRequest & { requester?: (User & { department?: Department | null }) | null; reviewer?: User | null }>;

    const periodRecords = (await findAllInBatches((offset, limit) => TimeRecord.findAll({
      where: {
        user_id: { [Op.in]: userIds },
        record_time: { [Op.between]: [start, end] },
      },
      include: [
        {
          model: User,
          attributes: ['id', 'name', 'registration_number', 'department_id', 'manager_id'],
          include: [{ model: Department, as: 'department', attributes: ['id', 'name'], required: false }],
        },
        {
          model: User,
          as: 'reviewer',
          attributes: ['id', 'name'],
          required: false,
        },
      ],
      order: [['record_time', 'DESC'], ['id', 'DESC']],
      offset,
      limit,
    }))) as Array<TimeRecord & { User?: (User & { department?: Department | null }) | null; reviewer?: User | null }>;

    const todayRecords = await TimeRecord.findAll({
      where: {
        user_id: { [Op.in]: userIds },
        status: { [Op.ne]: 'rejected' },
        record_time: { [Op.between]: [todayStart, todayEnd] },
      },
      order: [['record_time', 'ASC']],
    });

    const biometricEvents = await findAllInBatches((offset, limit) => BiometricEvent.findAll({
      where: {
        user_id: { [Op.in]: userIds },
        created_at: { [Op.between]: [start, end] },
        event_type: { [Op.in]: ['pin_fallback', 'verification_failure'] },
      },
      order: [['created_at', 'DESC'], ['id', 'DESC']],
      offset,
      limit,
    }));

    const todayRecordMap = new Map<number, TimeRecord[]>();
    for (const record of todayRecords) {
      const bucket = todayRecordMap.get(record.user_id) ?? [];
      bucket.push(record);
      todayRecordMap.set(record.user_id, bucket);
    }

    const todayTimeRecordsMap = new Map<string, {
      departmentId: number | null;
      departmentName: string;
      collaborators: Array<{
        userId: number;
        userName: string;
        registrationNumber: string;
        records: Array<{
          id: number;
          recordTime: Date;
          recordType: TimeRecord['record_type'];
          method: TimeRecord['method'];
          status: TimeRecord['status'];
        }>;
      }>;
    }>();

    for (const user of users) {
      const records = todayRecordMap.get(user.id) ?? [];
      if (!records.length) continue;

      const key = String(user.department_id ?? 'none');
      const department = todayTimeRecordsMap.get(key) ?? {
        departmentId: user.department_id ?? null,
        departmentName: user.department?.name ?? 'Sem setor',
        collaborators: [],
      };
      department.collaborators.push({
        userId: user.id,
        userName: user.name,
        registrationNumber: user.registration_number,
        records: records.map((record) => ({
          id: record.id,
          recordTime: record.record_time,
          recordType: record.record_type,
          method: record.method,
          status: record.status,
        })),
      });
      todayTimeRecordsMap.set(key, department);
    }

    const todayTimeRecords = Array.from(todayTimeRecordsMap.values())
      .map((department) => ({
        ...department,
        collaborators: department.collaborators.sort((a, b) => a.userName.localeCompare(b.userName, 'pt-BR')),
      }))
      .sort((a, b) => a.departmentName.localeCompare(b.departmentName, 'pt-BR'));

    const periodRecordsByUser = new Map<number, TimeRecord[]>();
    for (const record of periodRecords) {
      const bucket = periodRecordsByUser.get(record.user_id) ?? [];
      bucket.push(record);
      periodRecordsByUser.set(record.user_id, bucket);
    }

    const presentToday = users.filter((user) => (todayRecordMap.get(user.id)?.length ?? 0) > 0).length;
    const lateArrivals = users.flatMap((user) => {
      const records = (todayRecordMap.get(user.id) ?? []).sort(
        (a, b) => new Date(a.record_time).getTime() - new Date(b.record_time).getTime()
      );
      const entryRecord = records.find((record) => record.record_type === 'entry');
      if (!entryRecord) return [];
      const scheduleEntryTime = entryAfterBankHoursLeave(user.schedule?.entry_time ? String(user.schedule.entry_time) : '09:00', reportingContext.bankHoursLeavesByUser.get(user.id)?.get(bankHoursToday()) ?? []);
      const delayMinutes = getLateMinutes({
        scheduleEntryTime,
        actualEntryTime: entryRecord.record_time,
        lateToleranceMinutes,
      });
      if (delayMinutes <= 0) return [];
      return [{
        userId: user.id,
        userName: user.name,
        departmentName: user.department?.name ?? 'Sem setor',
        scheduleEntryTime,
        actualEntryTime: entryRecord.record_time,
        delayMinutes,
        isRemote: entryRecord.method === 'web',
      }];
    });
    const lateToday = lateArrivals.length;

    const pinFallbacks = biometricEvents.filter((event) => event.event_type === 'pin_fallback').length;
    const biometricFailures = biometricEvents.filter((event) => event.event_type === 'verification_failure').length;
    const bankHours = users.reduce((acc, user) => {
      const metrics = buildAttendanceMetrics(periodRecordsByUser.get(user.id) ?? [], user.schedule, {
      scheduleVersions: user.schedule_versions,
        start,
        end,
        holidayDates: reportingContext.holidayDates,
        unpaidHolidayDates: reportingContext.unpaidHolidayDates,
        allHolidayDates: reportingContext.allHolidayDates,
        justifiedAbsenceDates: reportingContext.justifiedAbsencesByUser.get(user.id) ?? new Set<string>(),
        partialAbsenceMinutesByDate: reportingContext.partialAbsenceMinutesByUser.get(user.id) ?? new Map<string, number>(),
        partialAbsenceStartTimeByDate: reportingContext.partialAbsenceStartTimeByUser.get(user.id) ?? new Map<string, string>(),
        externalWorkDates: reportingContext.externalWorkByUser.get(user.id) ?? new Set<string>(),
        payrollSettlementsByDate: reportingContext.payrollSettlementsByUser.get(user.id),
        bankHoursLeavesByDate: reportingContext.bankHoursLeavesByUser.get(user.id),
        frozenDays: reportingContext.frozenDaysByUser.get(user.id),
        nightShiftStart,
        nightShiftEnd,
        lateToleranceMinutes,
        lunchToleranceMinutes,
        hireDate: user.hire_date,
        nonWorkingFromDate: getNonWorkingFromDate(user),
      });
      acc.workedMinutesTotal += metrics.workedMinutesTotal;
      acc.requiredMinutesTotal += metrics.requiredMinutesTotal;
      acc.expectedMinutesTotal += metrics.expectedMinutesTotal;
      acc.balanceMinutesTotal += metrics.balanceMinutesTotal;
      acc.rawBalanceMinutesTotal += metrics.rawBalanceMinutesTotal;
      acc.payrollSettledMinutesTotal += metrics.payrollSettledMinutesTotal;
      acc.compensatedMinutesTotal += metrics.compensatedMinutesTotal;
      acc.overtimeMinutes += metrics.overtimeMinutes;
      acc.deficitMinutes += metrics.deficitMinutes;
      acc.nightMinutesTotal += metrics.nightMinutesTotal;
      acc.holidayWorkedMinutes += metrics.holidayWorkedMinutes;
      acc.completeDays += metrics.completeDays;
      acc.incompleteDays += metrics.incompleteDays;
      acc.absenceDays += metrics.absenceDays;
      acc.justifiedDays += metrics.justifiedDays;
      acc.lateMinutesTotal += metrics.lateMinutesTotal;
      accumulateMonthlyMetrics(acc.monthlyBreakdown, metrics.monthlyBreakdown);

      if (users.length === 1) {
        acc.dailyBalances = metrics.dailyBalances;
        acc.latestDailyBalance = metrics.latestDailyBalance;
      }

      return acc;
    }, createEmptyAttendanceMetrics());

    const departmentBreakdownMap = new Map<
      string,
      { departmentId: number | null; departmentName: string; totalEmployees: number; presentToday: number; bankHoursFullDayOff: number; lateToday: number; pendingApprovals: number }
    >();

    for (const user of users) {
      const departmentName = user.department?.name ?? 'Sem setor';
      const key = String(user.department_id ?? 'none');
      const bucket = departmentBreakdownMap.get(key) ?? {
        departmentId: user.department_id ?? null,
        departmentName,
        totalEmployees: 0,
        presentToday: 0,
        bankHoursFullDayOff: 0,
        lateToday: 0,
        pendingApprovals: 0,
      };
      bucket.totalEmployees += 1;
      if (!(todayRecordMap.get(user.id)?.length) && reportingContext.bankHoursLeavesByUser.get(user.id)?.get(bankHoursToday())?.some(row => row.mode === 'full_day')) bucket.bankHoursFullDayOff += 1;
      if ((todayRecordMap.get(user.id)?.length ?? 0) > 0) bucket.presentToday += 1;
      const entryRecord = (todayRecordMap.get(user.id) ?? []).find((record) => record.record_type === 'entry');
      if (entryRecord) {
        const scheduleEntryTime = entryAfterBankHoursLeave(user.schedule?.entry_time ? String(user.schedule.entry_time) : '09:00', reportingContext.bankHoursLeavesByUser.get(user.id)?.get(bankHoursToday()) ?? []);
        if (
          getLateMinutes({
            scheduleEntryTime,
            actualEntryTime: entryRecord.record_time,
            lateToleranceMinutes,
          }) > 0
        ) {
          bucket.lateToday += 1;
        }
      }
      departmentBreakdownMap.set(key, bucket);
    }

    for (const record of periodRecords) {
      const key = String(record.User?.department_id ?? 'none');
      const bucket = departmentBreakdownMap.get(key);
      if (bucket && (record.status === 'pending_approval')) {
        bucket.pendingApprovals += 1;
      }
    }

    const exceptionQueue = periodRecords
      .filter((record) => record.status === 'pending_approval')
      .slice(0, 12)
      .map((record) => ({
        id: record.id,
        recordTime: record.record_time,
        recordType: record.record_type,
        method: record.method,
        status: record.status,
        userName: record.User?.name ?? 'Sem vínculo',
        registrationNumber: record.User?.registration_number ?? null,
        departmentName: record.User?.department?.name ?? 'Sem setor',
        reviewReason: record.review_reason ?? null,
        reviewedAt: record.reviewed_at ?? null,
        reviewedByName: record.reviewer?.name ?? null,
        mapUrl: getGeoMapLink(record),
        photoUrl: record.photo_url ?? null,
      }));

    const missingClockIns = users.flatMap((user) => {
      const scheduleSummary = getScheduleSummary(user.schedule);
      const requiredMinutesPerDay = scheduleSummary?.daily_workload_minutes ?? 0;
      if (!requiredMinutesPerDay) return [];
      
      const workDays = scheduleSummary?.work_days ?? [1, 2, 3, 4, 5];
      const todayStr = getDateKey(new Date());
      const records = todayRecordMap.get(user.id) ?? [];
      const hasEntry = records.some((r) => r.record_type === 'entry');
      const isOnExternalWork = (reportingContext.externalWorkByUser.get(user.id) ?? new Set<string>()).has(todayStr);

      // Trabalho externo aprovado compõe a jornada do dia e não deve gerar
      // alerta de esquecimento de ponto, mesmo quando não houver batida.
      if (isOnExternalWork) return [];
      
      if (!hasEntry && shouldRequireWorkday({
        dateKey: todayStr,
        requiredMinutesPerDay,
        holidayDates: reportingContext.holidayDates,
        justifiedAbsenceDates: reportingContext.justifiedAbsencesByUser.get(user.id) ?? new Set<string>(),
        workDays,
        customWorkload: scheduleSummary?.custom_workload,
      })) {
        const scheduleEntryTime = entryAfterBankHoursLeave(user.schedule?.entry_time ? String(user.schedule.entry_time) : '09:00', reportingContext.bankHoursLeavesByUser.get(user.id)?.get(bankHoursToday()) ?? []);
        const now = new Date();
        const expectedEntry = new Date(`${todayStr}T${scheduleEntryTime}:00`);
        const lateToleranceMinutes = Number(reportingContext.companyProfile?.late_tolerance_minutes ?? 5);
        expectedEntry.setMinutes(expectedEntry.getMinutes() + lateToleranceMinutes);
        
        if (now > expectedEntry) {
          const originalEntryTime = new Date(`${todayStr}T${scheduleEntryTime}:00`);
          const delayMinutes = Math.floor((now.getTime() - originalEntryTime.getTime()) / 60000);
          return [{
            userId: user.id,
            userName: user.name,
            departmentName: user.department?.name ?? 'Sem setor',
            scheduleEntryTime,
            delayMinutes,
          }];
        }
      }
      return [];
    });

    const absenceDocumentStats = absenceDocuments.reduce(
      (acc, item) => {
        acc.total += 1;
        if (item.status === 'pending') acc.pending += 1;
        if (item.status === 'approved') acc.approved += 1;
        if (item.status === 'rejected') acc.rejected += 1;
        if (item.request_type === 'medical_certificate') acc.medicalCertificates += 1;
        if (item.request_type === 'declaration') acc.declarations += 1;
        if (item.request_type === 'vacation') acc.vacations += 1;
        if (item.request_type === 'day_off') acc.dayOffs += 1;
        if (item.request_type === 'time_adjustment') acc.timeAdjustments += 1;
        if (item.attachment_url) acc.withAttachment += 1;
        return acc;
      },
      {
        total: 0,
        pending: 0,
        approved: 0,
        rejected: 0,
        medicalCertificates: 0,
        declarations: 0,
        vacations: 0,
        dayOffs: 0,
        timeAdjustments: 0,
        withAttachment: 0,
      }
    );

    const todayKey = getDateKey(new Date());
    const todayRequestByUser = new Map<number, EmployeeRequest>();
    for (const request of absenceDocuments) {
      if (getDateKey(String(request.target_date)) === todayKey && !todayRequestByUser.has(request.user_id)) {
        todayRequestByUser.set(request.user_id, request);
      }
    }

    const todayWorkforce = users.reduce<{
      present: Array<{
        userId: number;
        userName: string;
        departmentName: string;
        lastRecordAt: Date;
        lastRecordType: TimeRecord['record_type'];
        lastRecordMethod: TimeRecord['method'];
        isRemote: boolean;
        workType: User['work_type'];
      }>;
      statuses: Array<{
        userId: number;
        userName: string;
        departmentName: string;
        requestType: EmployeeRequest['request_type'] | 'bank_hours_compensation';
        requestStatus: EmployeeRequest['status'];
        reason: string;
        hasRecordToday: boolean;
        lastRecordAt: Date | null;
        isRemote: boolean;
        workType: User['work_type'];
      }>;
      absent: Array<{
        userId: number;
        userName: string;
        departmentName: string;
        scheduleEntryTime: string;
      }>;
    }>((acc, user) => {
      const records = todayRecordMap.get(user.id) ?? [];
      const lastRecord = records[records.length - 1] ?? null;
      const dayRequest = todayRequestByUser.get(user.id);
      const departmentName = user.department?.name ?? 'Sem setor';
      const isRemote = Boolean(lastRecord && (lastRecord.method === 'web' || lastRecord.photo_url));
      const scheduleSummary = getScheduleSummary(user.schedule);
      const requiredMinutesPerDay = scheduleSummary?.daily_workload_minutes ?? 0;
      const workDays = scheduleSummary?.work_days ?? [1, 2, 3, 4, 5];
      const isScheduledToday = requiredMinutesPerDay > 0 && shouldRequireWorkday({
        dateKey: todayKey,
        requiredMinutesPerDay,
        holidayDates: reportingContext.holidayDates,
        justifiedAbsenceDates: reportingContext.justifiedAbsencesByUser.get(user.id) ?? new Set<string>(),
        workDays,
        customWorkload: scheduleSummary?.custom_workload,
      });

      const leavesToday = reportingContext.bankHoursLeavesByUser.get(user.id)?.get(todayKey) ?? [];
      if (leavesToday.length) {
        acc.statuses.push({ userId: user.id, userName: user.name, departmentName, requestType: 'bank_hours_compensation', requestStatus: 'approved',
          reason: leavesToday.map(row => `${row.minutes} min: ${row.reason}`).join(' / '), hasRecordToday: Boolean(lastRecord), lastRecordAt: lastRecord?.record_time ?? null, isRemote, workType: user.work_type });
      } else if (dayRequest && dayRequest.request_type !== 'time_adjustment') {
        acc.statuses.push({
          userId: user.id,
          userName: user.name,
          departmentName,
          requestType: dayRequest.request_type,
          requestStatus: dayRequest.status,
          reason: dayRequest.reason,
          hasRecordToday: Boolean(lastRecord),
          lastRecordAt: lastRecord?.record_time ?? null,
          isRemote,
          workType: user.work_type,
        });
      } else if (lastRecord) {
        acc.present.push({
          userId: user.id,
          userName: user.name,
          departmentName,
          lastRecordAt: lastRecord.record_time,
          lastRecordType: lastRecord.record_type,
          lastRecordMethod: lastRecord.method,
          isRemote,
          workType: user.work_type,
        });
      } else if (isScheduledToday) {
        acc.absent.push({
          userId: user.id,
          userName: user.name,
          departmentName,
          scheduleEntryTime: user.schedule?.entry_time ? String(user.schedule.entry_time).slice(0, 5) : '09:00',
        });
      }
      return acc;
    }, { present: [], statuses: [], absent: [] });

    return res.json({
      success: true,
      data: {
        metrics: {
          totalEmployees: users.length,
          presentToday,
          missingToday: Math.max(users.length - presentToday - users.filter(user => !(todayRecordMap.get(user.id)?.length) && reportingContext.bankHoursLeavesByUser.get(user.id)?.get(bankHoursToday())?.some(row => row.mode === 'full_day')).length, 0),
          lateToday,
          pendingApprovals: (periodRecords.filter((record) => record.status === 'pending_approval').length) + absenceDocuments.filter(req => req.status === 'pending').length,
          adjustedRecords: periodRecords.filter((record) => record.status === 'adjusted').length,
          rejectedRecords: periodRecords.filter((record) => record.status === 'rejected').length,
          pinFallbacks,
          biometricFailures,
        },
        lateArrivals,
        todayTimeRecords,
        missingClockIns,
        todayWorkforce,
        bankHours,
        company: reportingContext.companyProfile
          ? {
              legalName: reportingContext.companyProfile.legal_name,
              tradeName: reportingContext.companyProfile.trade_name,
              nightShiftStart,
              nightShiftEnd,
              lateToleranceMinutes,
              lunchToleranceMinutes,
            }
          : null,
        holidays: reportingContext.holidays.map((holiday) => ({
          id: holiday.id,
          name: holiday.name,
          holidayDate: holiday.holiday_date,
          isPaid: holiday.is_paid,
        })),
        departmentBreakdown: Array.from(departmentBreakdownMap.values())
          .map((item) => ({
            ...item,
            missingToday: Math.max(item.totalEmployees - item.presentToday - item.bankHoursFullDayOff, 0),
          }))
          .sort((a, b) => b.totalEmployees - a.totalEmployees || a.departmentName.localeCompare(b.departmentName)),
        exceptionQueue,
        absenceDocumentStats,
        absenceDocuments: absenceDocuments.map((item) => ({
          id: item.id,
          userId: item.user_id,
          userName: item.requester?.name ?? 'Sem vínculo',
          registrationNumber: item.requester?.registration_number ?? null,
          departmentName: item.requester?.department?.name ?? 'Sem setor',
          requestType: item.request_type,
          status: item.status,
          targetDate: String(item.target_date),
          absenceStartTime: item.absence_start_time ?? null,
          absenceEndTime: item.absence_end_time ?? null,
          reason: item.reason,
          attachmentName: item.attachment_name ?? null,
          attachmentUrl: item.attachment_url ?? null,
          adminComment: item.admin_comment ?? null,
          reviewedAt: item.reviewed_at ?? null,
          reviewedByName: item.reviewer?.name ?? null,
        })),
        period: { start, end },
      },
    });
  } catch (error) {
    if (error instanceof ReportPeriodValidationError) {
      return res.status(400).json({ success: false, error: error.message });
    }
    console.error('Get HR summary error:', error);
    return res.status(500).json({ success: false, error: 'Erro ao gerar relatório executivo de RH.' });
  }
};

export const getCumulativeBankHours = async (req: AuthRequest, res: Response) => {
  try {
    const requester = req.user;
    if (!requester) {
      return res.status(401).json({ success: false, error: 'Usuário não autenticado.' });
    }

    const requestedUserId = typeof req.query.userId === 'string' ? Number(req.query.userId) : null;
    if (requester.role !== 'employee' && !requestedUserId) {
      return res.status(400).json({ success: false, error: 'Informe o colaborador para consultar o saldo geral.' });
    }
    if (requestedUserId !== null && (!Number.isInteger(requestedUserId) || requestedUserId <= 0)) {
      return res.status(400).json({ success: false, error: 'Colaborador inválido.' });
    }

    const scopedUsers = await getScopedUsers(req, null, requestedUserId);
    const user = scopedUsers[0] ?? null;

    if (!user) {
      return res.status(404).json({ success: false, error: 'Colaborador não encontrado no seu escopo de acesso.' });
    }

    const firstRecord = user.hire_date
      ? null
      : await TimeRecord.findOne({
          where: { user_id: user.id },
          attributes: ['record_time'],
          order: [['record_time', 'ASC']],
        });
    const todayKey = getDateKey(new Date());
    const configuredStartKey = user.hire_date ?? (firstRecord ? getDateKey(firstRecord.record_time) : todayKey);
    const startKey = configuredStartKey > todayKey ? todayKey : configuredStartKey;
    const { start, end } = getPeriodBounds(startKey, todayKey);
    const [records, reportingContext] = await Promise.all([
      TimeRecord.findAll({
        where: {
          user_id: user.id,
          record_time: { [Op.between]: [start, end] },
        },
        order: [['record_time', 'ASC']],
      }),
      getReportingContext([user.id], start, end),
    ]);

    const metrics = buildAttendanceMetrics(records, user.schedule, {
      scheduleVersions: user.schedule_versions,
      start,
      end,
      holidayDates: reportingContext.holidayDates,
      unpaidHolidayDates: reportingContext.unpaidHolidayDates,
      allHolidayDates: reportingContext.allHolidayDates,
      justifiedAbsenceDates: reportingContext.justifiedAbsencesByUser.get(user.id) ?? new Set<string>(),
      partialAbsenceMinutesByDate: reportingContext.partialAbsenceMinutesByUser.get(user.id) ?? new Map<string, number>(),
      partialAbsenceStartTimeByDate: reportingContext.partialAbsenceStartTimeByUser.get(user.id) ?? new Map<string, string>(),
      externalWorkDates: reportingContext.externalWorkByUser.get(user.id) ?? new Set<string>(),
      payrollSettlementsByDate: reportingContext.payrollSettlementsByUser.get(user.id),
      bankHoursLeavesByDate: reportingContext.bankHoursLeavesByUser.get(user.id),
        frozenDays: reportingContext.frozenDaysByUser.get(user.id),
      nightShiftStart: reportingContext.companyProfile?.night_shift_start ?? '22:00',
      nightShiftEnd: reportingContext.companyProfile?.night_shift_end ?? '05:00',
      lateToleranceMinutes: Number(reportingContext.companyProfile?.late_tolerance_minutes ?? 5),
      lunchToleranceMinutes: Number(reportingContext.companyProfile?.lunch_tolerance_minutes ?? 10),
      hireDate: user.hire_date,
      nonWorkingFromDate: getNonWorkingFromDate(user),
    });

    return res.json({
      success: true,
      data: {
        bankHours: {
          ...metrics,
          reservedCompensationMinutes: await reservedBankHours(user.id, shiftBankHoursDate(bankHoursToday(), 1)),
        },
        period: { start: getDateKey(start), end: getDateKey(end) },
      },
    });
  } catch (error) {
    console.error('Get cumulative bank hours error:', error);
    return res.status(500).json({ success: false, error: 'Erro ao calcular saldo geral do banco de horas.' });
  }
};

type BankLeaveUser = User & { schedule?: WorkSchedule | null };
const bankLeaveConflict = (message: string) => Object.assign(new Error(message), { statusCode: 409 });
const bankLeaveInput = z.object({
  user_id: z.coerce.number().int().positive(),
  leave_date: dateOnlySchema,
  mode: z.enum(['full_day', 'half_day', 'hours']),
  start_time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).optional(),
  end_time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).optional(),
});
const bankLeaveCreateInput = bankLeaveInput.extend({ reason: z.string().trim().min(5).max(1000), request_key: z.string().uuid() });
const bankLeaveError = (error: unknown, res: Response) => {
  if (error instanceof z.ZodError) return res.status(400).json({ success: false, error: error.issues[0]?.message || 'Dados inválidos.' });
  if (error instanceof UniqueConstraintError) return res.status(409).json({ success: false, error: 'Operação já registrada. Atualize o histórico antes de tentar novamente.' });
  const message = error instanceof Error ? error.message : '';
  const status = (error as { statusCode?: number })?.statusCode;
  if (status && status >= 400 && status < 500) return res.status(status).json({ success: false, error: message });
  if (message.includes('competência')) return res.status(409).json({ success: false, error: message });
  console.error('Bank hours compensation error:', error);
  return res.status(500).json({ success: false, error: 'Não foi possível processar a folga compensatória.' });
};

const getBankLeaveUser = async (req: AuthRequest, userId: number, manage = false) => {
  if (!req.user || (req.user.role === 'employee' && (manage || req.user.id !== userId))) return null;
  const user = await User.findOne({ where: { id: userId, requires_time_tracking: true, status: { [Op.ne]: 'inactive' } },
    include: [{ model: WorkSchedule, as: 'schedule', required: false }],
  }) as BankLeaveUser | null;
  if (user && req.user.role === 'manager' && (manage || user.id !== req.user.id)
    && !await isManagerResponsibleForUser(req.user.id, null, user, manage ? 'approve_requests' : 'view_reports')) return null;
  if (user) await loadScheduleVersions([user]);
  return user;
};

const cumulativeMetricsForLeave = async (user: BankLeaveUser, endKey: string, transaction?: Transaction) => {
  const first = user.hire_date ? null : await TimeRecord.findOne({ where: { user_id: user.id }, order: [['record_time', 'ASC']], transaction });
  const startKey = user.hire_date ?? (first ? getDateKey(first.record_time) : endKey);
  const { start, end } = getPeriodBounds(startKey > endKey ? endKey : startKey, endKey);
  const [records, context] = await Promise.all([
    TimeRecord.findAll({ where: { user_id: user.id, record_time: { [Op.between]: [start, end] } }, transaction, order: [['record_time', 'ASC']] }),
    getReportingContext([user.id], start, end, transaction),
  ]);
  return buildAttendanceMetrics(records, user.schedule, {
      scheduleVersions: user.schedule_versions,
    start, end, holidayDates: context.holidayDates, unpaidHolidayDates: context.unpaidHolidayDates, allHolidayDates: context.allHolidayDates,
    justifiedAbsenceDates: context.justifiedAbsencesByUser.get(user.id) ?? new Set(),
    partialAbsenceMinutesByDate: context.partialAbsenceMinutesByUser.get(user.id),
    partialAbsenceStartTimeByDate: context.partialAbsenceStartTimeByUser.get(user.id),
    externalWorkDates: context.externalWorkByUser.get(user.id), payrollSettlementsByDate: context.payrollSettlementsByUser.get(user.id),
    bankHoursLeavesByDate: context.bankHoursLeavesByUser.get(user.id),
    frozenDays: context.frozenDaysByUser.get(user.id),
    nightShiftStart: context.companyProfile?.night_shift_start ?? '22:00', nightShiftEnd: context.companyProfile?.night_shift_end ?? '05:00',
    lateToleranceMinutes: context.companyProfile?.late_tolerance_minutes ?? 5, lunchToleranceMinutes: context.companyProfile?.lunch_tolerance_minutes ?? 10,
    hireDate: user.hire_date, nonWorkingFromDate: getNonWorkingFromDate(user),
  });
};

const previewBankLeave = async (user: BankLeaveUser, payload: z.infer<typeof bankLeaveInput>, transaction?: Transaction) => {
  await loadScheduleVersions([user], transaction);
  const today = bankHoursToday();
  if (payload.mode === 'full_day' && (payload.start_time || payload.end_time)) throw bankLeaveConflict('A folga integral não utiliza um intervalo de horas.');
  if (payload.leave_date > shiftBankHoursDate(today, 365)) throw bankLeaveConflict('Agende a compensação em até um ano.');
  if (isDateBeforeHire(payload.leave_date, user.hire_date) || isDateOutsideEmployment(payload.leave_date, getNonWorkingFromDate(user))) {
    throw bankLeaveConflict('A data está fora do período de trabalho deste colaborador.');
  }
  await assertPeriodOpen(payload.leave_date, 'registrar ou alterar folgas compensatórias', transaction);
  const schedule = getScheduleSummary(scheduleForDate(user, payload.leave_date));
  const weekday = getWeekday(payload.leave_date);
  const custom = schedule?.custom_workload?.[weekday];
  const scheduledMinutes = typeof custom === 'number' ? custom : schedule?.work_days.includes(weekday) ? schedule.daily_workload_minutes : 0;
  if (!scheduledMinutes) throw bankLeaveConflict('Não existe jornada prevista para esta data. Confira a escala antes de lançar a folga.');
  if (await Holiday.findOne({ where: { holiday_date: payload.leave_date }, transaction })) throw bankLeaveConflict('A data é feriado. Selecione um dia de trabalho para compensar o banco.');
  const [requests, existing, settlements] = await Promise.all([
    EmployeeRequest.findAll({ where: { user_id: user.id, target_date: payload.leave_date, status: { [Op.in]: ['approved', 'pending'] }, request_type: { [Op.ne]: 'time_adjustment' } }, transaction }),
    BankHoursCompensation.findAll({ where: { user_id: user.id, leave_date: payload.leave_date, reversed_at: null }, transaction }),
    PayrollAbsenceSettlement.findOne({ where: { user_id: user.id, absence_date: payload.leave_date, reversed_at: null }, transaction }),
  ]);
  if (requests.length || settlements) throw bankLeaveConflict('Já existe ausência, abono ou desconto em folha nesta data. Resolva esse lançamento antes de compensar horas.');
  let minutes = payload.mode === 'full_day' ? scheduledMinutes : payload.mode === 'half_day' ? Math.floor(scheduledMinutes / 2) : 0;
  if (payload.mode !== 'full_day') {
    if (!payload.start_time || !payload.end_time || payload.end_time <= payload.start_time) throw bankLeaveConflict('Informe um intervalo válido, dentro do mesmo dia.');
    const interval = getTimeRangeMinutes(payload.start_time, payload.end_time);
    if (payload.mode === 'hours') minutes = interval;
    else if (interval < minutes || interval > minutes + (schedule?.lunch_duration ?? 0)) throw bankLeaveConflict('O intervalo deve corresponder ao meio expediente, acrescido apenas do almoço quando necessário.');
    const entry = schedule?.entry_time;
    const exit = schedule?.exit_time;
    if (entry && exit && exit > entry && (payload.start_time < entry || payload.end_time > exit)) throw bankLeaveConflict('O intervalo deve estar dentro do expediente da escala.');
  }
  const alreadyAssigned = existing.reduce((sum, row) => sum + row.minutes, 0);
  if (minutes <= 0 || minutes + alreadyAssigned > scheduledMinutes) throw bankLeaveConflict('As horas excedem a carga disponível deste dia ou ele já está compensado.');
  if (existing.some(row => row.mode !== 'hours') || (existing.length && payload.mode !== 'hours')
    || existing.some(row => row.start_time && row.end_time && payload.start_time! < row.end_time && payload.end_time! > row.start_time)) {
    throw bankLeaveConflict('Já existe compensação para este período. Consulte o histórico antes de lançar novamente.');
  }
  const bounds = getDayBoundsForDate(payload.leave_date);
  const records = await TimeRecord.findAll({ where: { user_id: user.id, status: { [Op.ne]: 'rejected' }, record_time: { [Op.between]: [bounds.start, bounds.end] } }, order: [['record_time', 'ASC']], transaction });
  const worked = getWorkedMinutesForDay(records, user.schedule);
  if (payload.mode !== 'full_day') {
    const leaveStart = new Date(`${payload.leave_date}T${payload.start_time}:00`).getTime();
    const leaveEnd = new Date(`${payload.leave_date}T${payload.end_time}:00`).getTime();
    let workStart: number | null = null;
    for (const record of records) {
      const time = new Date(record.record_time).getTime();
      if (record.record_type === 'entry' || record.record_type === 'lunch_end') workStart = time;
      else if ((record.record_type === 'lunch_start' || record.record_type === 'exit') && workStart !== null) {
        if (leaveStart < time && leaveEnd > workStart) throw bankLeaveConflict('O período da folga coincide com horas já registradas como trabalhadas. Confira o intervalo ou as marcações.');
        workStart = null;
      }
    }
  }
  if ((payload.mode === 'full_day' && records.length) || (payload.leave_date < today && records.length && !worked.hasCompleteJourney)) {
    throw bankLeaveConflict('Confira as marcações: use folga parcial para dias trabalhados e complete os horários do dia antes do lançamento retroativo.');
  }
  if (payload.leave_date <= today && worked.workedMinutes + alreadyAssigned + minutes > scheduledMinutes) throw bankLeaveConflict('As horas trabalhadas e compensadas ultrapassam a carga prevista do dia.');
  // Only completed days finance leave. Future overtime is never anticipated.
  const balanceDate = shiftBankHoursDate(payload.leave_date < today ? payload.leave_date : today, -1);
  const metrics = await cumulativeMetricsForLeave(user, balanceDate, transaction);
  const reservedMinutes = payload.leave_date >= today ? await reservedBankHours(user.id, today, transaction) : alreadyAssigned;
  const availableMinutes = metrics.balanceMinutesTotal - reservedMinutes;
  return { scheduledMinutes, minutes, accruedMinutes: metrics.balanceMinutesTotal, reservedMinutes, availableMinutes,
    remainingMinutes: availableMinutes - minutes, balanceDate, canConfirm: availableMinutes >= minutes };
};

export const previewBankHoursCompensation = async (req: AuthRequest, res: Response) => {
  try {
    const payload = bankLeaveInput.parse(req.query);
    const user = await getBankLeaveUser(req, payload.user_id, true);
    if (!user) return res.status(404).json({ success: false, error: 'Colaborador não encontrado no seu escopo de gestão.' });
    return res.json({ success: true, data: await previewBankLeave(user, payload) });
  } catch (error) { return bankLeaveError(error, res); }
};

export const listBankHoursCompensations = async (req: AuthRequest, res: Response) => {
  try {
    const userId = z.coerce.number().int().positive().parse(req.query.userId);
    const user = await getBankLeaveUser(req, userId);
    if (!user) return res.status(404).json({ success: false, error: 'Colaborador não encontrado.' });
    const start = dateOnlySchema.parse(req.query.startDate);
    const end = dateOnlySchema.parse(req.query.endDate);
    if (start > end) throw bankLeaveConflict('Informe um período válido.');
    const rows = await BankHoursCompensation.findAll({ where: { user_id: user.id, leave_date: { [Op.between]: [start, end] } }, order: [['leave_date', 'DESC'], ['id', 'DESC']] });
    const actors = await User.findAll({ where: { id: { [Op.in]: [...new Set(rows.flatMap(row => [row.created_by, row.reversed_by].filter(Boolean)))] } }, attributes: ['id', 'name'] });
    const names = new Map(actors.map(actor => [actor.id, actor.name]));
    const canManage = req.user?.role === 'admin' || (req.user?.role === 'manager' && await isManagerResponsibleForUser(req.user.id, null, user, 'approve_requests'));
    return res.json({ success: true, data: rows.map(row => ({ ...row.toJSON(), created_by_name: names.get(row.created_by), reversed_by_name: names.get(row.reversed_by) })), canManage });
  } catch (error) { return bankLeaveError(error, res); }
};

export const createBankHoursCompensation = async (req: AuthRequest, res: Response) => {
  try {
    const payload = bankLeaveCreateInput.parse(req.body);
    const scoped = await getBankLeaveUser(req, payload.user_id, true);
    if (!scoped) return res.status(404).json({ success: false, error: 'Colaborador não encontrado no seu escopo de gestão.' });
    const result = await sequelize.transaction(async transaction => {
      const user = await User.findByPk(scoped.id, { transaction, lock: transaction.LOCK.UPDATE, include: [{ model: WorkSchedule, as: 'schedule', required: false }] }) as BankLeaveUser | null;
      if (!user || !user.requires_time_tracking || user.status === 'inactive') throw bankLeaveConflict('O colaborador não está disponível para este lançamento.');
      const duplicate = await BankHoursCompensation.findOne({ where: { request_key: payload.request_key }, transaction });
      if (duplicate) {
        if (duplicate.reversed_at || duplicate.user_id !== user.id || duplicate.leave_date !== payload.leave_date || duplicate.mode !== payload.mode
          || duplicate.reason !== payload.reason || (duplicate.start_time ?? undefined) !== payload.start_time || (duplicate.end_time ?? undefined) !== payload.end_time) throw bankLeaveConflict('Identificador já utilizado para outra operação. Atualize o histórico.');
        return { row: duplicate, created: false };
      }
      const preview = await previewBankLeave(user, payload, transaction);
      if (!preview.canConfirm) throw bankLeaveConflict('Saldo disponível insuficiente para esta compensação. Não é permitido antecipar horas futuras.');
      const row = await BankHoursCompensation.create({ user_id: user.id, leave_date: payload.leave_date, mode: payload.mode, minutes: preview.minutes,
        start_time: payload.mode !== 'full_day' ? payload.start_time : null, end_time: payload.mode !== 'full_day' ? payload.end_time : null,
        reason: payload.reason, request_key: payload.request_key, created_by: req.user!.id,
        available_before: preview.availableMinutes, available_after: preview.remainingMinutes,
      }, { transaction });
      await AttendanceService.syncDailySummary(user.id, payload.leave_date, transaction);
      return { row, created: true };
    });
    if (result.created) await AuditService.log({ user_id: req.user!.id, action: 'ASSIGN_BANK_HOURS_LEAVE', entity_name: 'bank_hours_compensations', entity_id: result.row.id, new_value: result.row.toJSON() }, req);
    return res.status(result.created ? 201 : 200).json({ success: true, data: result.row, message: 'Folga compensatória registrada no banco de horas.' });
  } catch (error) { return bankLeaveError(error, res); }
};

export const reverseBankHoursCompensation = async (req: AuthRequest, res: Response) => {
  try {
    const id = z.coerce.number().int().positive().parse(req.params.id);
    const { reason } = z.object({ reason: z.string().trim().min(5).max(1000) }).parse(req.body);
    const original = await BankHoursCompensation.findByPk(id);
    if (!original || !await getBankLeaveUser(req, original.user_id, true)) return res.status(404).json({ success: false, error: 'Compensação não encontrada no seu escopo.' });
    const result = await sequelize.transaction(async transaction => {
      await User.findByPk(original.user_id, { transaction, lock: transaction.LOCK.UPDATE });
      const row = await BankHoursCompensation.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
      if (!row) throw bankLeaveConflict('Compensação não encontrada.');
      if (row.reversed_at) return { row, changed: false };
      await assertPeriodOpen(row.leave_date, 'cancelar a folga compensatória', transaction);
      row.reversed_by = req.user!.id; row.reversed_at = new Date(); row.reversal_reason = reason;
      await row.save({ transaction });
      await AttendanceService.syncDailySummary(row.user_id, row.leave_date, transaction);
      return { row, changed: true };
    });
    if (result.changed) await AuditService.log({ user_id: req.user!.id, action: 'REVERSE_BANK_HOURS_LEAVE', entity_name: 'bank_hours_compensations', entity_id: id, new_value: { reason, reversed_at: result.row.reversed_at } }, req);
    return res.json({ success: true, data: result.row, message: 'Compensação cancelada. Jornada e saldo recalculados; histórico preservado.' });
  } catch (error) { return bankLeaveError(error, res); }
};

const payrollSettlementSchema = z.object({
  user_id: z.number().int().positive(),
  absence_date: dateOnlySchema,
  minutes: z.number().int().positive().max(1440),
  payroll_month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  reason: z.string().trim().min(5).max(1000),
  request_key: z.string().uuid(),
});

const payrollConflict = (message: string) => Object.assign(new Error(message), { statusCode: 409 });
const payrollErrorResponse = (error: unknown, res: Response) => {
  if (error instanceof UniqueConstraintError) return res.status(409).json({ success: false, error: 'Identificador de operação já utilizado. Atualize a tela e consulte o histórico.' });
  if (error instanceof z.ZodError) return res.status(400).json({ success: false, error: error.issues[0]?.message });
  const statusCode = (error as { statusCode?: number })?.statusCode;
  if (statusCode && statusCode >= 400 && statusCode < 500) {
    return res.status(statusCode).json({ success: false, error: (error as Error).message });
  }
  console.error('Payroll absence settlement error:', error);
  return res.status(500).json({ success: false, error: 'Erro ao processar a quitação da falta.' });
};

export const listPayrollAbsenceSettlements = async (req: AuthRequest, res: Response) => {
  try {
    const userId = z.coerce.number().int().positive().parse(req.query.userId);
    if (req.user?.role === 'employee' && req.user.id !== userId) {
      return res.status(404).json({ success: false, error: 'Colaborador não encontrado.' });
    }
    const user = await getScopedUser(req, userId);
    if (!user) return res.status(404).json({ success: false, error: 'Colaborador não encontrado.' });
    const start = dateOnlySchema.optional().parse(req.query.startDate);
    const end = dateOnlySchema.optional().parse(req.query.endDate);
    const rows = await PayrollAbsenceSettlement.findAll({
      where: { user_id: user.id, ...(start || end ? { absence_date: {
        ...(start ? { [Op.gte]: start } : {}), ...(end ? { [Op.lte]: end } : {}),
      } } : {}) },
      order: [['absence_date', 'DESC'], ['id', 'DESC']],
    });
    const actors = await User.findAll({
      where: { id: { [Op.in]: [...new Set(rows.flatMap(row => [row.created_by, row.reversed_by].filter(Boolean)))] } },
      attributes: ['id', 'name'],
    });
    const names = new Map(actors.map(actor => [actor.id, actor.name]));
    return res.json({ success: true, data: rows.map(row => ({
      ...row.toJSON(), created_by_name: names.get(row.created_by), reversed_by_name: names.get(row.reversed_by),
    })) });
  } catch (error) { return payrollErrorResponse(error, res); }
};

export const createPayrollAbsenceSettlement = async (req: AuthRequest, res: Response) => {
  try {
    if (req.user?.role !== 'admin') return res.status(403).json({ success: false, error: 'Somente administradores podem registrar descontos em folha.' });
    const payload = payrollSettlementSchema.parse(req.body);
    const today = getDateKey(new Date());
    if (payload.absence_date >= today) throw payrollConflict('Selecione uma falta de um dia já encerrado.');
    if (payload.payroll_month < payload.absence_date.slice(0, 7) || payload.payroll_month > today.slice(0, 7)) {
      throw payrollConflict('A competência da folha deve estar entre o mês da falta e o mês atual.');
    }
    const user = await getScopedUser(req, payload.user_id);
    if (!user) return res.status(404).json({ success: false, error: 'Colaborador não encontrado.' });
    const result = await sequelize.transaction(async transaction => {
      // Serialize partial settlements and reversals for this employee.
      await User.findByPk(user.id, { transaction, lock: transaction.LOCK.UPDATE });
      const duplicate = await PayrollAbsenceSettlement.findOne({ where: { request_key: payload.request_key }, transaction });
      if (duplicate) {
        if (duplicate.reversed_at || duplicate.user_id !== payload.user_id || duplicate.absence_date !== payload.absence_date
          || duplicate.minutes !== payload.minutes || duplicate.payroll_month !== payload.payroll_month || duplicate.reason !== payload.reason) {
          throw payrollConflict('Identificador de operação já utilizado. Atualize a tela para um novo lançamento.');
        }
        return { record: duplicate, created: false };
      }
      const { start, end } = getPeriodBounds(payload.absence_date, payload.absence_date);
      const [records, context, active] = await Promise.all([
        TimeRecord.findAll({ where: { user_id: user.id, record_time: { [Op.between]: [start, end] } }, transaction }),
        getReportingContext([user.id], start, end),
        PayrollAbsenceSettlement.findAll({ where: { user_id: user.id, absence_date: payload.absence_date, reversed_at: null }, transaction }),
      ]);
      const day = buildAttendanceMetrics(records, user.schedule, {
      scheduleVersions: user.schedule_versions,
        start, end, holidayDates: context.holidayDates, unpaidHolidayDates: context.unpaidHolidayDates,
        justifiedAbsenceDates: context.justifiedAbsencesByUser.get(user.id) ?? new Set(),
        partialAbsenceMinutesByDate: context.partialAbsenceMinutesByUser.get(user.id),
        bankHoursLeavesByDate: context.bankHoursLeavesByUser.get(user.id),
    frozenDays: context.frozenDaysByUser.get(user.id),
        externalWorkDates: context.externalWorkByUser.get(user.id),
        nightShiftStart: '22:00', nightShiftEnd: '05:00', lateToleranceMinutes: 0, lunchToleranceMinutes: 0,
        hireDate: user.hire_date, nonWorkingFromDate: getNonWorkingFromDate(user),
      }).dailyBalances[0];
      if (!day?.isAbsence || day.isJustifiedAbsence || day.rawBalanceMinutes >= 0) {
        throw payrollConflict('A quitação é permitida somente para falta integral sem justificativa.');
      }
      const alreadySettled = active.reduce((sum, row) => sum + row.minutes, 0);
      if (payload.minutes > -day.rawBalanceMinutes - alreadySettled) {
        throw payrollConflict('As horas informadas excedem a pendência dessa falta ou ela já foi quitada.');
      }
      const record = await PayrollAbsenceSettlement.create({ ...payload, created_by: req.user!.id }, { transaction });
      await AttendanceService.syncDailySummary(user.id, payload.absence_date, transaction);
      return { record, created: true };
    });
    if (result.created) await AuditService.log({
      user_id: req.user.id, action: 'SETTLE_ABSENCE_PAYROLL', entity_name: 'payroll_absence_settlements',
      entity_id: result.record.id, new_value: result.record.toJSON(),
    }, req);
    return res.status(result.created ? 201 : 200).json({ success: true, data: result.record, message: 'Desconto em folha registrado.' });
  } catch (error) { return payrollErrorResponse(error, res); }
};

export const reversePayrollAbsenceSettlement = async (req: AuthRequest, res: Response) => {
  try {
    if (req.user?.role !== 'admin') return res.status(403).json({ success: false, error: 'Somente administradores podem estornar descontos em folha.' });
    const id = z.coerce.number().int().positive().parse(req.params.id);
    const { reason } = z.object({ reason: z.string().trim().min(5).max(1000) }).parse(req.body);
    const original = await PayrollAbsenceSettlement.findByPk(id);
    if (!original) return res.status(404).json({ success: false, error: 'Quitação não encontrada.' });
    const result = await sequelize.transaction(async transaction => {
      await User.findByPk(original.user_id, { transaction, lock: transaction.LOCK.UPDATE });
      const record = await PayrollAbsenceSettlement.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
      if (record.reversed_at) return { record, reversed: false };
      await record.update({ reversed_by: req.user!.id, reversed_at: new Date(), reversal_reason: reason }, { transaction });
      await AttendanceService.syncDailySummary(original.user_id, original.absence_date, transaction);
      return { record, reversed: true };
    });
    if (result.reversed) await AuditService.log({
      user_id: req.user.id, action: 'REVERSE_ABSENCE_PAYROLL', entity_name: 'payroll_absence_settlements', entity_id: id,
      new_value: { reason },
    }, req);
    return res.json({ success: true, data: result.record, message: 'Quitação estornada. As horas voltaram ao saldo pendente.' });
  } catch (error) { return payrollErrorResponse(error, res); }
};

export const getAttendanceReport = async (req: AuthRequest, res: Response) => {
  try {
    const requester = req.user;
    if (!requester) {
      return res.status(401).json({ success: false, error: 'Usuário não autenticado.' });
    }

    const isManagement = ['admin', 'manager'].includes(requester.role);
    const departmentId = isManagement && req.query.departmentId ? Number(req.query.departmentId) : null;
    const userId = req.query.userId ? Number(req.query.userId) : null;
    
    const { start, end } = resolveReportPeriod(
      typeof req.query.startDate === 'string' ? req.query.startDate : undefined,
      typeof req.query.endDate === 'string' ? req.query.endDate : undefined
    );
    const { start: todayStart, end: todayEnd } = getTodayBounds();

    const users = await getScopedUsers(req, departmentId, userId);
    const userIds = users.map((user) => user.id);

    if (!userIds.length) {
      return res.json({ success: true, data: [] });
    }

    const reportingContext = await getReportingContext(userIds, start, end);
    const nightShiftStart = reportingContext.companyProfile?.night_shift_start ?? '22:00';
    const nightShiftEnd = reportingContext.companyProfile?.night_shift_end ?? '05:00';
    const lateToleranceMinutes = Number(reportingContext.companyProfile?.late_tolerance_minutes ?? 5);
    const lunchToleranceMinutes = Number(reportingContext.companyProfile?.lunch_tolerance_minutes ?? 10);

    const records = (await findAllInBatches((offset, limit) => TimeRecord.findAll({
      where: {
        user_id: { [Op.in]: userIds },
        record_time: { [Op.between]: [start, end] },
      },
      order: [['record_time', 'ASC'], ['id', 'ASC']],
      offset,
      limit,
    }))) as TimeRecord[];

    const biometricEvents = await findAllInBatches((offset, limit) => BiometricEvent.findAll({
      where: {
        user_id: { [Op.in]: userIds },
        created_at: { [Op.between]: [start, end] },
        event_type: { [Op.in]: ['pin_fallback', 'verification_failure'] },
      },
      order: [['created_at', 'ASC'], ['id', 'ASC']],
      offset,
      limit,
    }));

    const todayRecords = (await TimeRecord.findAll({
      where: {
        user_id: { [Op.in]: userIds },
        status: { [Op.ne]: 'rejected' },
        record_time: { [Op.between]: [todayStart, todayEnd] },
      },
      order: [['record_time', 'ASC']],
    })) as TimeRecord[];

    const recordsByUser = new Map<number, TimeRecord[]>();
    for (const record of records) {
      const bucket = recordsByUser.get(record.user_id) ?? [];
      bucket.push(record);
      recordsByUser.set(record.user_id, bucket);
    }

    const eventsByUser = new Map<number, BiometricEvent[]>();
    for (const event of biometricEvents) {
      const userId = event.user_id ?? 0;
      const bucket = eventsByUser.get(userId) ?? [];
      bucket.push(event);
      eventsByUser.set(userId, bucket);
    }

    const todayRecordsByUser = new Map<number, TimeRecord[]>();
    for (const record of todayRecords) {
      const bucket = todayRecordsByUser.get(record.user_id) ?? [];
      bucket.push(record);
      todayRecordsByUser.set(record.user_id, bucket);
    }

    const rows = users.map((user) => {
      const userRecords = recordsByUser.get(user.id) ?? [];
      const userEvents = eventsByUser.get(user.id) ?? [];
      const dailyView = buildDailyTimeline(getDateKey(new Date()), todayRecordsByUser.get(user.id) ?? [], user.schedule, {
        lunchToleranceMinutes,
        lateToleranceMinutes,
        isJustified: (reportingContext.justifiedAbsencesByUser.get(user.id) ?? new Set()).has(getDateKey(new Date())),
        partialAbsenceMinutes: reportingContext.partialAbsenceMinutesByUser.get(user.id)?.get(getDateKey(new Date())) ?? 0,
        partialAbsenceStartTime: reportingContext.partialAbsenceStartTimeByUser.get(user.id)?.get(getDateKey(new Date())) ?? null,
        isExternalWork: (reportingContext.externalWorkByUser.get(user.id) ?? new Set()).has(getDateKey(new Date())),
        hireDate: user.hire_date,
        nonWorkingFromDate: getNonWorkingFromDate(user),
      });
      const uniqueDays = new Set(
        userRecords
          .filter((record) => record.status !== 'rejected')
          .map((record) => getDateKey(record.record_time))
      );
      const dateKeys = getDateKeysInRange(start, end);
      const allDailyViews = dateKeys.map(dateKey => {
         const bounds = getDayBoundsForDate(dateKey);
         const dayRecords = userRecords.filter(r => {
           const rt = new Date(r.record_time).getTime();
           return rt >= bounds.start.getTime() && rt <= bounds.end.getTime();
         });
         const timeline = dayRecords.map(record => ({
            id: record.id,
            recordTime: record.record_time,
            timeLabel: formatTimeLabel(record.record_time),
            recordType: record.record_type,
            method: record.method,
            mapUrl: getGeoMapLink(record),
            photoUrl: record.photo_url ?? null,
         }));
         return {
           date: dateKey,
           timeline,
           holidayType: reportingContext.holidayDates.has(dateKey)
             ? 'paid' as const
             : reportingContext.unpaidHolidayDates.has(dateKey)
               ? 'unpaid' as const
               : null,
           ...buildDailyTimeline(dateKey, dayRecords, scheduleForDate(user, dateKey), { 
             lunchToleranceMinutes, 
             lateToleranceMinutes,
             isHoliday: reportingContext.holidayDates.has(dateKey),
             isJustified: (reportingContext.justifiedAbsencesByUser.get(user.id) ?? new Set()).has(dateKey),
             partialAbsenceMinutes: reportingContext.partialAbsenceMinutesByUser.get(user.id)?.get(dateKey) ?? 0,
             partialAbsenceStartTime: reportingContext.partialAbsenceStartTimeByUser.get(user.id)?.get(dateKey) ?? null,
             isExternalWork: (reportingContext.externalWorkByUser.get(user.id) ?? new Set()).has(dateKey),
             hireDate: user.hire_date,
             nonWorkingFromDate: getNonWorkingFromDate(user),
           })
         };
      });

      const bankHours = buildAttendanceMetrics(userRecords, user.schedule, {
      scheduleVersions: user.schedule_versions,
        start,
        end,
        holidayDates: reportingContext.holidayDates,
        unpaidHolidayDates: reportingContext.unpaidHolidayDates,
        allHolidayDates: reportingContext.allHolidayDates,
        justifiedAbsenceDates: reportingContext.justifiedAbsencesByUser.get(user.id) ?? new Set<string>(),
        partialAbsenceMinutesByDate: reportingContext.partialAbsenceMinutesByUser.get(user.id) ?? new Map<string, number>(),
        partialAbsenceStartTimeByDate: reportingContext.partialAbsenceStartTimeByUser.get(user.id) ?? new Map<string, string>(),
        externalWorkDates: reportingContext.externalWorkByUser.get(user.id) ?? new Set<string>(),
        payrollSettlementsByDate: reportingContext.payrollSettlementsByUser.get(user.id),
        bankHoursLeavesByDate: reportingContext.bankHoursLeavesByUser.get(user.id),
        frozenDays: reportingContext.frozenDaysByUser.get(user.id),
        nightShiftStart,
        nightShiftEnd,
        lateToleranceMinutes,
        lunchToleranceMinutes,
        hireDate: user.hire_date,
        nonWorkingFromDate: getNonWorkingFromDate(user),
      });
      const balanceByDate = new Map(bankHours.dailyBalances.map(day => [day.date, day]));
      for (const view of allDailyViews) {
        const balance = balanceByDate.get(view.date);
        if (balance) Object.assign(view, {
          balanceMinutes: balance.balanceMinutes,
          rawBalanceMinutes: balance.rawBalanceMinutes,
          payrollSettledMinutes: balance.payrollSettledMinutes,
          compensatedMinutes: balance.compensatedMinutes ?? 0,
          scheduledCompensationMinutes: balance.scheduledCompensationMinutes ?? 0,
          compensations: balance.compensations ?? [],
          requiredMinutes: balance.requiredMinutes,
          expectedMinutes: balance.expectedMinutes,
          workedMinutes: balance.workedMinutes,
        });
      }
      const todayBalance = balanceByDate.get(bankHoursToday());
      if (todayBalance) Object.assign(dailyView, { requiredMinutes: todayBalance.requiredMinutes, balanceMinutes: todayBalance.balanceMinutes, compensatedMinutes: todayBalance.compensatedMinutes ?? 0, scheduledCompensationMinutes: todayBalance.scheduledCompensationMinutes ?? 0, compensations: todayBalance.compensations ?? [] });
      const firstRecord = userRecords[0] ?? null;
      const lastRecord = userRecords[userRecords.length - 1] ?? null;

      return {
        userId: user.id,
        name: user.name,
        registrationNumber: user.registration_number,
        departmentName: user.department?.name ?? 'Sem setor',
        managerName: user.manager?.name ?? 'Sem gestor',
        daysPresent: uniqueDays.size,
        totalRecords: userRecords.length,
        pendingApprovals: userRecords.filter((record) => record.status === 'pending_approval').length,
        adjustedRecords: userRecords.filter((record) => record.status === 'adjusted').length,
        rejectedRecords: userRecords.filter((record) => record.status === 'rejected').length,
        pinFallbacks: userEvents.filter((event) => event.event_type === 'pin_fallback').length,
        biometricFailures: userEvents.filter((event) => event.event_type === 'verification_failure').length,
        firstRecordAt: firstRecord?.record_time ?? null,
        lastRecordAt: lastRecord?.record_time ?? null,
        schedule: getScheduleSummary(user.schedule),
        dailyView,
        allDailyViews,
        bankHours,
        maps: {
          lastRecordMapUrl: getGeoMapLink(lastRecord),
        },
      };
    });

    return res.json({
      success: true,
      data: rows.sort((a, b) => b.pendingApprovals - a.pendingApprovals || b.biometricFailures - a.biometricFailures || a.name.localeCompare(b.name)),
    });
  } catch (error) {
    if (error instanceof ReportPeriodValidationError) {
      return res.status(400).json({ success: false, error: error.message });
    }
    console.error('Get attendance report error:', error);
    return res.status(500).json({ success: false, error: 'Erro ao gerar relatório de assiduidade.' });
  }
};

export const getDailySheetReport = async (req: AuthRequest, res: Response) => {
  try {
    const requester = req.user;
    if (!requester) {
      return res.status(401).json({ success: false, error: 'Usuário não autenticado.' });
    }

    const isManagement = ['admin', 'manager'].includes(requester.role);
    const userId = isManagement && req.query.userId ? Number(req.query.userId) : requester.id;
    
    if (!userId || Number.isNaN(userId)) {
      return res.status(400).json({ success: false, error: 'Colaborador inválido para o espelho diário.' });
    }

    const scopedUser = await getScopedUser(req, userId);
    if (!scopedUser) {
      return res.status(404).json({ success: false, error: 'Colaborador não encontrado no escopo atual.' });
    }

    const { date, start, end } = getDayBoundsForDate(typeof req.query.date === 'string' ? req.query.date : undefined);
    const schedule = getScheduleSummary(scheduleForDate(scopedUser, date));
    const reportingContext = await getReportingContext([scopedUser.id], start, end);
    const nightShiftStart = reportingContext.companyProfile?.night_shift_start ?? '22:00';
    const nightShiftEnd = reportingContext.companyProfile?.night_shift_end ?? '05:00';
    const lateToleranceMinutes = Number(reportingContext.companyProfile?.late_tolerance_minutes ?? 5);
    const lunchToleranceMinutes = Number(reportingContext.companyProfile?.lunch_tolerance_minutes ?? 10);

    const dayRecords = (await TimeRecord.findAll({
      where: {
        user_id: scopedUser.id,
        record_time: { [Op.between]: [start, end] },
      },
      include: [
        {
          model: User,
          as: 'reviewer',
          attributes: ['id', 'name'],
          required: false,
        },
      ],
      order: [['record_time', 'ASC']],
    })) as Array<TimeRecord & { reviewer?: User | null }>;

    const isBeforeHire = isDateBeforeHire(date, scopedUser.hire_date);
    const isOutsideEmployment = isDateOutsideEmployment(date, getNonWorkingFromDate(scopedUser));
    const calculationRecords = isBeforeHire || isOutsideEmployment ? [] : dayRecords;
    const partialAbsenceMinutes = reportingContext.partialAbsenceMinutesByUser.get(scopedUser.id)?.get(date) ?? 0;
    const partialAbsenceStartTime = reportingContext.partialAbsenceStartTimeByUser.get(scopedUser.id)?.get(date) ?? null;
    const isExternalWork = (reportingContext.externalWorkByUser.get(scopedUser.id) ?? new Set()).has(date);

    const dailyTimeline = buildDailyTimeline(date, calculationRecords, scheduleForDate(scopedUser, date), {
      lunchToleranceMinutes, 
      lateToleranceMinutes,
      isHoliday: reportingContext.holidayDates.has(date),
      isJustified: (reportingContext.justifiedAbsencesByUser.get(scopedUser.id) ?? new Set()).has(date),
      partialAbsenceMinutes,
      partialAbsenceStartTime,
      isExternalWork,
      hireDate: scopedUser.hire_date,
      nonWorkingFromDate: getNonWorkingFromDate(scopedUser),
    });
    const workedSummary = getWorkedMinutesForDay(calculationRecords, scheduleForDate(scopedUser, date), {
      lunchToleranceMinutes,
      justifiedExitTime: partialAbsenceStartTime,
    });
    const validRecords = calculationRecords.filter((record) => record.status !== 'rejected');
    const justifiedDates = reportingContext.justifiedAbsencesByUser.get(scopedUser.id) ?? new Set<string>();
    const weekday = getWeekday(date);
    let expectedMinutesForDay = schedule?.daily_workload_minutes ?? 0;
    if (schedule?.custom_workload && typeof schedule.custom_workload[weekday] === 'number') {
      expectedMinutesForDay = schedule.custom_workload[weekday];
    }

    const requiresWorkday = shouldRequireWorkday({
      dateKey: date,
      requiredMinutesPerDay: schedule?.daily_workload_minutes ?? 0,
      holidayDates: reportingContext.holidayDates,
      justifiedAbsenceDates: justifiedDates,
      workDays: schedule?.work_days ?? [1, 2, 3, 4, 5],
      customWorkload: schedule?.custom_workload,
      hireDate: scopedUser.hire_date,
    });
    
    const dayBalance = buildAttendanceMetrics(dayRecords, scopedUser.schedule, {
      scheduleVersions: scopedUser.schedule_versions,
      start, end, holidayDates: reportingContext.holidayDates, unpaidHolidayDates: reportingContext.unpaidHolidayDates, allHolidayDates: reportingContext.allHolidayDates,
      justifiedAbsenceDates: justifiedDates, partialAbsenceMinutesByDate: reportingContext.partialAbsenceMinutesByUser.get(scopedUser.id),
      partialAbsenceStartTimeByDate: reportingContext.partialAbsenceStartTimeByUser.get(scopedUser.id), externalWorkDates: reportingContext.externalWorkByUser.get(scopedUser.id),
      payrollSettlementsByDate: reportingContext.payrollSettlementsByUser.get(scopedUser.id), bankHoursLeavesByDate: reportingContext.bankHoursLeavesByUser.get(scopedUser.id),
        frozenDays: reportingContext.frozenDaysByUser.get(scopedUser.id),
      nightShiftStart, nightShiftEnd, lateToleranceMinutes, lunchToleranceMinutes, hireDate: scopedUser.hire_date, nonWorkingFromDate: getNonWorkingFromDate(scopedUser),
    }).dailyBalances[0];
    const requiredMinutes = dayBalance?.requiredMinutes ?? dailyTimeline.requiredMinutes ?? (requiresWorkday ? expectedMinutesForDay : 0);
    const lateMinutes = getLateMinutes({
      scheduleEntryTime: schedule?.entry_time ? entryAfterBankHoursLeave(schedule.entry_time, reportingContext.bankHoursLeavesByUser.get(scopedUser.id)?.get(date) ?? []) : null,
      actualEntryTime: validRecords.find((record) => record.record_type === 'entry')?.record_time ?? null,
      lateToleranceMinutes,
    });
    const nightMinutes = getNightMinutesBetween(workedSummary.entryTime, workedSummary.exitTime, nightShiftStart, nightShiftEnd);
    const settlementBalance = dayBalance ? {
      balanceMinutes: dayBalance.balanceMinutes, rawBalanceMinutes: dayBalance.rawBalanceMinutes, payrollSettledMinutes: dayBalance.payrollSettledMinutes,
      compensatedMinutes: dayBalance.compensatedMinutes ?? 0, scheduledCompensationMinutes: dayBalance.scheduledCompensationMinutes ?? 0, compensations: dayBalance.compensations ?? [],
    } : applyPayrollAbsenceSettlement(
      dailyTimeline.balanceMinutes,
      date < getDateKey(new Date()) && !isBeforeHire && !isOutsideEmployment && dayRecords.length === 0
        && requiredMinutes > 0 && !justifiedDates.has(date)
        && !isExternalWork && !reportingContext.allHolidayDates.has(date),
      reportingContext.payrollSettlementsByUser.get(scopedUser.id)?.get(date) ?? 0,
    );

    const timeline = dayRecords.map((record) => ({
      id: record.id,
      recordTime: record.record_time,
      timeLabel: formatTimeLabel(record.record_time),
      recordType: record.record_type,
      method: record.method,
      status: record.status,
      geo:
        record.latitude !== null && record.longitude !== null
          ? `${record.latitude}, ${record.longitude}`
          : null,
      mapUrl: getGeoMapLink(record),
      photoUrl: record.photo_url ?? null,
      deviceInfo: record.device_info ?? null,
      reviewReason: record.review_reason ?? null,
      reviewedAt: record.reviewed_at ?? null,
      reviewedByName: record.reviewer?.name ?? null,
    }));

    return res.json({
      success: true,
      data: {
        collaborator: {
          userId: scopedUser.id,
          name: scopedUser.name,
          registrationNumber: scopedUser.registration_number,
          departmentName: scopedUser.department?.name ?? 'Sem setor',
          managerName: scopedUser.manager?.name ?? 'Sem gestor',
        },
        date,
        schedule,
        summary: {
          status: dailyTimeline.status,
          workedMinutes: dayBalance?.workedMinutes ?? dailyTimeline.workedMinutes,
          requiredMinutes,
          ...settlementBalance,
          lateMinutes: dayBalance?.lateMinutes ?? lateMinutes,
          nightMinutes: dayBalance?.nightMinutes ?? nightMinutes,
          holidayWorkedMinutes: dayBalance?.isHoliday ? dayBalance.workedMinutes : 0,
          isHoliday: dayBalance?.isHoliday ?? reportingContext.allHolidayDates.has(date),
          isJustifiedAbsence: dayBalance?.isJustifiedAbsence ?? (!isBeforeHire && !isOutsideEmployment && (justifiedDates.has(date) || partialAbsenceMinutes > 0)),
          recordCount: dailyTimeline.recordCount,
          hasCompleteJourney: workedSummary.hasCompleteJourney || dailyTimeline.status === 'complete',
          entryTime: dailyTimeline.entryTime,
          lunchStartTime: dailyTimeline.lunchStartTime,
          lunchEndTime: dailyTimeline.lunchEndTime,
          exitTime: dailyTimeline.exitTime,
        },
        company: reportingContext.companyProfile
          ? {
              legalName: reportingContext.companyProfile.legal_name,
              nightShiftStart,
              nightShiftEnd,
              lateToleranceMinutes,
              lunchToleranceMinutes,
            }
          : null,
        timeline,
      },
    });
  } catch (error) {
    console.error('Get daily sheet report error:', error);
    return res.status(500).json({ success: false, error: 'Erro ao gerar espelho diário do colaborador.' });
  }
};

export const getRemoteRecords = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user || !['admin', 'manager'].includes(req.user.role)) {
      return res.status(403).json({ success: false, error: 'Acesso restrito.' });
    }

    const { startDate, endDate, departmentId, userId } = req.query;

    if (!startDate || !endDate) {
      return res.status(400).json({ success: false, error: 'startDate e endDate são obrigatórios.' });
    }

    const start = new Date(`${startDate}T00:00:00.000`);
    const end = new Date(`${endDate}T23:59:59.999`);

    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      return res.status(400).json({ success: false, error: 'Datas inválidas.' });
    }

    const whereUser: Record<string, unknown> = { requires_time_tracking: true };
    if (userId) {
      whereUser.id = Number(userId);
    } else if (departmentId) {
      whereUser.department_id = Number(departmentId);
    }
    if (req.user.role === 'manager') {
      whereUser.id = { [Op.in]: await getManagedUserIds(req.user.id, null, 'view_reports') };
    }

    const users = await User.findAll({
      where: Object.keys(whereUser).length > 0 ? whereUser : undefined,
      attributes: ['id'],
    });

    if (!users.length) {
      return res.json({ success: true, data: [] });
    }

    const userIds = users.map((u) => u.id);

    const records = await TimeRecord.findAll({
      where: {
        user_id: { [Op.in]: userIds },
        record_time: { [Op.between]: [start, end] },
        method: 'web',
        latitude: { [Op.not]: null },
        longitude: { [Op.not]: null }
      },
      include: [
        {
          model: User,
          attributes: ['id', 'name', 'registration_number', 'department_id', 'manager_id'],
        },
      ],
      order: [['record_time', 'DESC']],
    });

    return res.json({ success: true, data: records });
  } catch (error) {
    console.error('Remote records error:', error);
    return res.status(500).json({ success: false, error: 'Erro ao buscar registros remotos.' });
  }
};

const closingError = (error: unknown, res: Response) => {
  const status = (error as { statusCode?: number }).statusCode;
  if (status === 409) return res.status(409).json({ success: false, error: (error as Error).message });
  console.error('Closing period error:', error);
  return res.status(500).json({ success: false, error: 'N\u00e3o foi poss\u00edvel processar o fechamento.' });
};

export const getMonthlyClosings = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user || !['admin', 'manager'].includes(req.user.role)) return res.status(403).json({ success: false, error: 'Acesso restrito \u00e0 gest\u00e3o.' });
    const year = Math.max(2000, Math.min(2100, Number(req.query.year) || new Date().getFullYear()));
    const months = Array.from({ length: 12 }, (_, index) => year + '-' + String(index + 1).padStart(2, '0'));
    const cycle = req.query.cycle === 'fortnightly' ? 'fortnightly' : 'monthly';
    const keys = cycle === 'monthly' ? months : months.flatMap(month => [month + '-Q1', month + '-Q2']);
    const records = await MonthlyClosing.findAll({ where: { period_month: { [Op.like]: year + '-%' } },
      include: [{ model: User, as: 'closedByUser', attributes: ['id', 'name'], required: false }, { model: User, as: 'reopenedByUser', attributes: ['id', 'name'], required: false }],
    });
    const byKey = new Map(records.map(record => [record.period_month, record]));
    const today = bankHoursToday();
    return res.json({ success: true, data: keys.reverse().map(key => {
      const record = byKey.get(key) ?? null;
      const bounds = getClosingPeriodBounds(key)!;
      const blocked = records.find(other => other.status === 'closed' && other.period_month !== key
        && other.period_start <= getDateKey(bounds.end) && other.period_end >= getDateKey(bounds.start));
      return { ...serializeMonthlyClosing(record, key), isCurrentMonth: key.slice(0, 7) === today.slice(0, 7),
        canClose: getDateKey(bounds.end) < today && record?.status !== 'closed' && !blocked,
        canReopen: record?.status === 'closed', blockedBy: blocked?.period_month ?? null };
    }) });
  } catch (error) { return closingError(error, res); }
};

export const previewMonthlyClosing = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user || !['admin', 'manager'].includes(req.user.role)) return res.status(403).json({ success: false, error: 'Acesso restrito \u00e0 gest\u00e3o.' });
    const key = typeof req.query.periodMonth === 'string' ? req.query.periodMonth : '';
    if (!getClosingPeriodBounds(key)) return res.status(400).json({ success: false, error: 'Per\u00edodo inv\u00e1lido.' });
    const snapshot = await buildMonthlyClosingSnapshot(key);
    const { employeeDailyBalances: _privateDays, ...preview } = snapshot;
    return res.json({ success: true, data: preview });
  } catch (error) { return closingError(error, res); }
};

export const closeMonthlyClosing = async (req: AuthRequest, res: Response) => {
  try {
    if (req.user?.role !== 'admin') return res.status(403).json({ success: false, error: 'Somente administradores podem fechar o per\u00edodo.' });
    const key = typeof req.body.periodMonth === 'string' ? req.body.periodMonth : '';
    const bounds = getClosingPeriodBounds(key);
    if (!bounds) return res.status(400).json({ success: false, error: 'Per\u00edodo inv\u00e1lido.' });
    if (getDateKey(bounds.end) >= bankHoursToday()) return res.status(409).json({ success: false, error: 'Aguarde o t\u00e9rmino do per\u00edodo para fechar. O dia atual precisa ser conclu\u00eddo.' });
    const notes = typeof req.body.notes === 'string' ? req.body.notes.trim().slice(0, 2000) : null;
    const record = await sequelize.transaction(async transaction => {
      await Company.findByPk(req.user!.companyId, { transaction, lock: transaction.LOCK.UPDATE });
      const overlap = await MonthlyClosing.findOne({ transaction, where: { status: 'closed', period_start: { [Op.lte]: getDateKey(bounds.end) }, period_end: { [Op.gte]: getDateKey(bounds.start) } } });
      if (overlap) throw Object.assign(new Error('J\u00e1 existe um fechamento neste intervalo (' + overlap.period_month + '). Reabra-o antes de fechar novamente ou trocar o ciclo.'), { statusCode: 409 });
      const snapshot = await buildMonthlyClosingSnapshot(key, transaction);
      const existing = await MonthlyClosing.findOne({ where: { period_month: key }, transaction });
      const values = { period_month: key, period_start: snapshot.periodStart, period_end: snapshot.periodEnd, status: 'closed' as const, snapshot,
        notes, reopen_reason: null, closed_by: req.user!.id, closed_at: new Date(), reopened_by: null, reopened_at: null };
      return existing ? existing.update(values, { transaction }) : MonthlyClosing.create(values, { transaction });
    });
    await AuditService.log({ user_id: req.user.id, action: 'CLOSE_ATTENDANCE_PERIOD', entity_name: 'monthly_closings', entity_id: record.id, new_value: { period: key, notes } }, req);
    return res.json({ success: true, message: 'Per\u00edodo fechado. O resultado foi congelado e o saldo acumulado foi mantido.', data: serializeMonthlyClosing(record) });
  } catch (error) { return closingError(error, res); }
};

export const reopenMonthlyClosing = async (req: AuthRequest, res: Response) => {
  try {
    if (req.user?.role !== 'admin') return res.status(403).json({ success: false, error: 'Somente administradores podem reabrir o per\u00edodo.' });
    const key = typeof req.body.periodMonth === 'string' ? req.body.periodMonth : '';
    const reason = typeof req.body.reason === 'string' ? req.body.reason.trim() : '';
    if (!getClosingPeriodBounds(key)) return res.status(400).json({ success: false, error: 'Per\u00edodo inv\u00e1lido.' });
    if (reason.length < 5 || reason.length > 2000) return res.status(400).json({ success: false, error: 'Informe o motivo da reabertura, com 5 a 2000 caracteres.' });
    const result = await sequelize.transaction(async transaction => {
      await Company.findByPk(req.user!.companyId, { transaction, lock: transaction.LOCK.UPDATE });
      const existing = await MonthlyClosing.findOne({ where: { period_month: key, status: 'closed' }, transaction, lock: transaction.LOCK.UPDATE });
      if (!existing) throw Object.assign(new Error('Nenhum fechamento ativo encontrado para este per\u00edodo.'), { statusCode: 409 });
      const previous = existing.toJSON();
      const record = await existing.update({ status: 'open', reopen_reason: reason, reopened_by: req.user!.id, reopened_at: new Date() }, { transaction });
      return { record, previous };
    });
    await AuditService.log({ user_id: req.user.id, action: 'REOPEN_ATTENDANCE_PERIOD', entity_name: 'monthly_closings', entity_id: result.record.id, old_value: result.previous, new_value: { period: key, reason } }, req);
    return res.json({ success: true, message: 'Per\u00edodo reaberto. Os ajustes voltam a atualizar o saldo.', data: serializeMonthlyClosing(result.record) });
  } catch (error) { return closingError(error, res); }
};
