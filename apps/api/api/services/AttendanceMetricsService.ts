import type { TimeRecord } from '../models/TimeRecord.js';
import type { WorkSchedule } from '../models/WorkSchedule.js';
import type { UserScheduleVersion } from '../models/UserScheduleVersion.js';
import { applyPartialAbsenceCredit } from './AttendanceCalculator.js';
import { applyPayrollAbsenceSettlement } from './PayrollAbsenceCalculator.js';
import { bankHoursLeaveEffect, entryAfterBankHoursLeave, type BankHoursLeave } from './BankHoursCompensation.js';
import { resolveScheduleForDate } from './UserScheduleService.js';

export const timeToMinutes = (value: string) => {
  const [hours, minutes] = String(value).slice(0, 5).split(':').map(Number);
  return (hours * 60) + minutes;
};

export const formatTimeLabel = (value?: Date | string | null, timeZone?: string) => {
  if (!value) return null;
  const date = new Date(value);
  if (timeZone) return new Intl.DateTimeFormat('pt-BR', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
};

export const getLateMinutes = ({
  scheduleEntryTime,
  actualEntryTime,
  lateToleranceMinutes,
  timeZone,
}: {
  scheduleEntryTime?: string | null;
  actualEntryTime?: Date | string | null;
  lateToleranceMinutes: number;
  timeZone?: string;
}) => {
  if (!scheduleEntryTime || !actualEntryTime) return 0;
  const entryDate = new Date(actualEntryTime);
  const actualMinutes = timeZone ? timeToMinutes(formatTimeLabel(entryDate, timeZone)!) : entryDate.getHours() * 60 + entryDate.getMinutes();
  return Math.max(actualMinutes - timeToMinutes(scheduleEntryTime) - Math.max(lateToleranceMinutes, 0), 0);
};

export const getScheduleSummary = (schedule?: WorkSchedule | null) => {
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


export const getDateKey = (value: Date | string, timeZone?: string) => {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value);
  if (timeZone) return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};


export const getWorkedMinutesForDay = (
  records: TimeRecord[],
  schedule?: WorkSchedule | null,
  options?: { lunchToleranceMinutes?: number; justifiedExitTime?: string | null; now?: Date; timeZone?: string; dateKey?: string }
) => {
  const now = options?.now ?? new Date();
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
  const hoursSinceEntry = (now.getTime() - new Date(entryRecord.record_time).getTime()) / 3600000;
  const inProgress = hoursSinceEntry < 16;
  let justifiedExitTime: Date | null = null;
  if (!exitRecord && options?.justifiedExitTime) {
    const [hours, minutes] = String(options.justifiedExitTime).slice(0, 5).split(':').map(Number);
    const candidate = options?.timeZone === 'America/Sao_Paulo' && options.dateKey
      ? new Date(`${options.dateKey}T${String(options.justifiedExitTime).slice(0, 5)}:00-03:00`) : new Date(entryRecord.record_time);
    if (!(options?.timeZone === 'America/Sao_Paulo' && options.dateKey)) candidate.setHours(hours, minutes, 0, 0);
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
    : (justifiedExitTime ?? (inProgress ? now.toISOString() : entryRecord.record_time));
    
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
        Math.round((now.getTime() - new Date(lunchStartRecord.record_time).getTime()) / 60000),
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


export const getMonthKey = (dateKey: string) => dateKey.slice(0, 7);


export const getDateKeysInRange = (start: Date, end: Date) => {
  const result: string[] = [];
  const cursor = new Date(start.getFullYear(), start.getMonth(), start.getDate(), 0, 0, 0, 0);
  const final = new Date(end.getFullYear(), end.getMonth(), end.getDate(), 0, 0, 0, 0);

  while (cursor.getTime() <= final.getTime()) {
    result.push(getDateKey(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }

  return result;
};

export const getWeekday = (dateKey: string) => {
  const date = new Date(`${dateKey}T00:00:00`);
  return date.getDay();
};

export const isDateBeforeHire = (dateKey: string, hireDate?: string | null) => Boolean(hireDate && dateKey < hireDate);
export const isDateOutsideEmployment = (dateKey: string, nonWorkingFromDate?: string | null) => (
  Boolean(nonWorkingFromDate && dateKey >= nonWorkingFromDate)
);


export const shouldRequireWorkday = ({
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


export const getNightMinutesBetween = (startValue: Date | string | null, endValue: Date | string | null, nightStart = '22:00', nightEnd = '05:00') => {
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

export type AttendanceDay = {
  date: string; entryTime: string | null; exitTime: string | null;
  workedMinutes: number; requiredMinutes: number; expectedMinutes: number;
  balanceMinutes: number; rawBalanceMinutes: number; payrollSettledMinutes: number;
  compensatedMinutes: number; scheduledCompensationMinutes: number; compensations: BankHoursLeave[];
  hasCompleteJourney: boolean; nightMinutes: number; lateMinutes: number;
  isHoliday: boolean; holidayType: 'paid' | 'unpaid' | null;
  isJustifiedAbsence: boolean; isAbsence: boolean; completeDay: boolean; incompleteDay: boolean;
};

const summarizeAttendanceDays = (dailyBalances: AttendanceDay[], now = new Date(), timeZone?: string) => {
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
    latestDailyBalance: dailyBalances.find(day => day.date === getDateKey(now, timeZone)) ?? null,
    monthlyBreakdown: months.sort((a, b) => a.month.localeCompare(b.month)),
  };
};

export const buildAttendanceMetrics = (
  records: TimeRecord[],
  schedule: WorkSchedule | null | undefined,
  options: {
    start: Date;
    end: Date;
    now?: Date;
    timeZone?: string;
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
  const now = options.now ?? new Date();
  const recordsByDate = new Map<string, TimeRecord[]>();

  for (const record of records) {
    const key = getDateKey(record.record_time, options.timeZone);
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
      const { compensatedMinutes } = bankHoursLeaveEffect(date, scheduledCompensationMinutes, getDateKey(now, options.timeZone));
      const dayRecords = recordsByDate.get(date) ?? [];
      const { workedMinutes, hasCompleteJourney, entryTime, exitTime } = getWorkedMinutesForDay(dayRecords, daySchedule, {
        lunchToleranceMinutes: options.lunchToleranceMinutes,
        justifiedExitTime: options.partialAbsenceStartTimeByDate?.get(date),
        now, timeZone: options.timeZone, dateKey: date,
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
          timeZone: options.timeZone,
        });
      }

      let requiredMinutes = Math.max(expectedMinutes - compensatedMinutes, 0);
      
      const todayStr = getDateKey(now, options.timeZone);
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
        entryTime: formatTimeLabel(entryTime, options.timeZone),
        exitTime: formatTimeLabel(exitTime, options.timeZone),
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

  return summarizeAttendanceDays(dailyBalances, now, options.timeZone);
};

