import { TimeRecord } from '../models/TimeRecord.js';
import { WorkSchedule } from '../models/WorkSchedule.js';
import { CompanyProfile } from '../models/CompanyProfile.js';
import { AttendanceSummary } from '../models/AttendanceSummary.js';
import { User } from '../models/User.js';
import { Holiday } from '../models/Holiday.js';
import { EmployeeRequest } from '../models/EmployeeRequest.js';
import {
  getDateKey,
  getWorkedMinutesForDay,
  shouldRequireWorkday,
  getScheduleSummary,
  getNightMinutesBetween,
  getLateMinutes,
  getTimeRangeMinutes,
  applyPartialAbsenceCredit,
} from './AttendanceCalculator.js';
import { Op, type Transaction } from 'sequelize';
import { PayrollAbsenceSettlement } from '../models/PayrollAbsenceSettlement.js';
import { applyPayrollAbsenceSettlement } from './PayrollAbsenceCalculator.js';
import { BankHoursCompensation } from '../models/BankHoursCompensation.js';
import { bankHoursLeaveEffect, bankHoursLeaveView, entryAfterBankHoursLeave } from './BankHoursCompensation.js';
import { loadScheduleVersions, scheduleForDate } from './UserScheduleService.js';
import { getClosedPeriodForDate } from '../utils/monthlyClosing.js';

export const AttendanceService = {
  /**
   * Atualiza ou cria o resumo de presença de um usuário em uma data específica.
   * Deve ser chamado sempre que houver alteração em registros de ponto (inclusão, alteração, exclusão)
   * ou aprovação de atestados/férias que afetem a data.
   */
  async syncDailySummary(userId: number, dateKey: string, transaction?: Transaction) {
    if (await getClosedPeriodForDate(dateKey, transaction)) {
      return AttendanceSummary.findOne({ where: { user_id: userId, date: dateKey }, transaction });
    }
    // 1. Busca os registros do dia
    const startOfDay = new Date(`${dateKey}T00:00:00`);
    const endOfDay = new Date(`${dateKey}T23:59:59.999`);

    const records = await TimeRecord.findAll({
      transaction,
      where: {
        user_id: userId,
        record_time: {
          [Op.between]: [startOfDay, endOfDay],
        },
      },
      order: [['record_time', 'ASC']],
    });

    // 2. Busca o usuário e sua escala atual
    const user = await User.findByPk(userId, {
      transaction,
      include: [{ model: WorkSchedule, as: 'schedule' }],
    });

    if (!user || !user.requires_time_tracking || user.status === 'inactive') return null;

    await loadScheduleVersions([user], transaction);
    const schedule = scheduleForDate(user, dateKey);
    const scheduleSummary = getScheduleSummary(schedule);
    const isBeforeHire = Boolean(user.hire_date && dateKey < user.hire_date);
    const isOutsideEmployment = Boolean(
      user.status === 'suspended'
      && user.suspension_start_date
      && dateKey >= user.suspension_start_date
    );
    const calculationRecords = isBeforeHire || isOutsideEmployment ? [] : records;

    // 3. Busca regras da empresa
    const company = await CompanyProfile.findOne({ transaction });
    const lateTolerance = company?.late_tolerance_minutes ?? 5;
    const lunchTolerance = company?.lunch_tolerance_minutes ?? 10;
    const nightStart = company?.night_shift_start ?? '22:00';
    const nightEnd = company?.night_shift_end ?? '05:00';

    // 4. Busca feriados e ausências justificadas
    const holiday = await Holiday.findOne({ where: { holiday_date: dateKey }, transaction });
    
    const justifiedRequests = await EmployeeRequest.findAll({
      transaction,
      where: {
        user_id: userId,
        target_date: dateKey,
        status: 'approved',
        request_type: {
          [Op.in]: ['medical_certificate', 'declaration', 'vacation', 'day_off', 'external_work'],
        },
      },
    });

    const isHoliday = Boolean(holiday);
    const isPaidHoliday = Boolean(holiday?.is_paid);
    const isExternalWork = justifiedRequests.some((request) => request.request_type === 'external_work');
    const fullDayJustified = justifiedRequests.some((request) => (
      request.request_type !== 'external_work'
      && (
        request.request_type !== 'declaration' || !request.absence_start_time || !request.absence_end_time
      )
    ));
    const partialAbsenceMinutes = justifiedRequests
      .filter((request) => request.request_type === 'declaration' && request.absence_start_time && request.absence_end_time)
      .reduce((total, request) => total + getTimeRangeMinutes(request.absence_start_time, request.absence_end_time), 0);
    const partialAbsenceStartTime = justifiedRequests
      .filter((request) => request.request_type === 'declaration' && request.absence_start_time && request.absence_end_time)
      .map((request) => request.absence_start_time!)
      .sort()[0] ?? null;
    const compensations = await BankHoursCompensation.findAll({
      where: { user_id: userId, leave_date: dateKey, reversed_at: null }, transaction,
    });
    const leaveMinutes = compensations.reduce((sum, row) => sum + row.minutes, 0);
    const { compensatedMinutes } = bankHoursLeaveEffect(dateKey, isBeforeHire || isOutsideEmployment ? 0 : leaveMinutes);
    const isJustified = fullDayJustified || partialAbsenceMinutes > 0 || isExternalWork || leaveMinutes > 0;

    // 5. Cálculos
    const { workedMinutes, hasCompleteJourney, entryTime, exitTime } = getWorkedMinutesForDay(calculationRecords, schedule, {
      lunchToleranceMinutes: lunchTolerance,
      justifiedExitTime: partialAbsenceStartTime,
    });

    const requiredMinutesPerDay = scheduleSummary?.daily_workload_minutes ?? 0;
    const workDays = scheduleSummary?.work_days ?? [1, 2, 3, 4, 5];
    const weekday = new Date(`${dateKey}T12:00:00`).getDay();
    const customMinutes = scheduleSummary?.custom_workload?.[weekday];
    const expectedMinutesForDay = typeof customMinutes === 'number' ? customMinutes : requiredMinutesPerDay;

    const requiresWorkday = shouldRequireWorkday({
      dateKey,
      requiredMinutesPerDay,
      holidayDates: isPaidHoliday ? new Set([dateKey]) : new Set(),
      justifiedAbsenceDates: fullDayJustified ? new Set([dateKey]) : new Set(),
      workDays,
      hireDate: user.hire_date,
      customWorkload: scheduleSummary?.custom_workload,
    });

    let requiredMinutes = isOutsideEmployment ? 0 : (requiresWorkday ? expectedMinutesForDay : 0);
    requiredMinutes = Math.max(requiredMinutes - compensatedMinutes, 0);
    let finalWorkedMinutes = workedMinutes;
    const todayStr = getDateKey(new Date());

    if (isExternalWork && !isOutsideEmployment && dateKey <= todayStr) {
      finalWorkedMinutes = Math.max(workedMinutes, requiredMinutes);
    }

    // Regra: se o dia ainda não acabou e a jornada está incompleta, a carga exigida não deve gerar déficit falso
    if (dateKey > todayStr) {
      requiredMinutes = 0;
    } else if (dateKey === todayStr && !hasCompleteJourney && !isExternalWork) {
      requiredMinutes = Math.min(finalWorkedMinutes, requiredMinutes);
    }

    if (!fullDayJustified && partialAbsenceMinutes > 0) {
      requiredMinutes = applyPartialAbsenceCredit({
        requiredMinutes,
        workedMinutes: finalWorkedMinutes,
        absenceMinutes: partialAbsenceMinutes,
      }).requiredMinutes;
    }

    const settlements = await PayrollAbsenceSettlement.findAll({
      transaction,
      where: { user_id: userId, absence_date: dateKey, reversed_at: null },
    });
    const { balanceMinutes: attendanceBalance } = applyPayrollAbsenceSettlement(
      finalWorkedMinutes - requiredMinutes,
      dateKey < todayStr && records.length === 0 && !fullDayJustified && !isExternalWork && !isHoliday && !leaveMinutes && requiredMinutes > 0,
      settlements.reduce((sum, row) => sum + row.minutes, 0),
    );
    const balanceMinutes = attendanceBalance - compensatedMinutes;
    let overtimeMinutes = 0;
    let deficitMinutes = 0;

    if (attendanceBalance > 0) {
      overtimeMinutes = attendanceBalance;
    } else if (attendanceBalance < 0) {
      deficitMinutes = Math.abs(attendanceBalance);
    }

    const nightMinutes = getNightMinutesBetween(entryTime, exitTime, nightStart, nightEnd);
    
    let lateMinutes = 0;
    if (entryTime && schedule?.entry_time) {
      lateMinutes = getLateMinutes({
        scheduleEntryTime: entryAfterBankHoursLeave(String(schedule.entry_time), compensations.map(bankHoursLeaveView)),
        actualEntryTime: entryTime,
        lateToleranceMinutes: lateTolerance,
      });
    }

    let status: AttendanceSummary['status'] = 'absent';
    if (isBeforeHire || isOutsideEmployment) {
      status = 'day_off';
    } else if (isExternalWork) {
      status = 'justified';
    } else if (isJustified) {
      status = 'justified';
    } else if (isHoliday && workedMinutes === 0) {
      status = 'holiday';
    } else if (!requiresWorkday && workedMinutes === 0) {
      status = 'day_off';
    } else if (calculationRecords.length > 0) {
      status = hasCompleteJourney ? 'complete' : 'in_progress';
    }

    // 6. Persiste no banco de dados
    const summaryData = {
      user_id: userId,
      date: dateKey,
      worked_minutes: finalWorkedMinutes,
      required_minutes: requiredMinutes,
      late_minutes: lateMinutes,
      overtime_minutes: overtimeMinutes,
      deficit_minutes: deficitMinutes,
      bank_balance_minutes: balanceMinutes,
      night_minutes: nightMinutes,
      holiday_worked_minutes: isHoliday && finalWorkedMinutes > 0 ? finalWorkedMinutes : 0,
      status,
      has_complete_journey: hasCompleteJourney || (isExternalWork && dateKey <= todayStr),
      is_holiday: isHoliday,
      is_justified_absence: !isBeforeHire && !isOutsideEmployment && isJustified,
      record_count: calculationRecords.length,
      first_record_time: entryTime,
      last_record_time: exitTime,
    };

    const [summary] = await AttendanceSummary.upsert(summaryData, { transaction });
    return summary;
  },

  /**
   * Recalcula um intervalo inteiro para um usuário (ex: quando muda a escala ou feriados).
   */
  async syncPeriod(userId: number, startDateKey: string, endDateKey: string) {
    const start = new Date(`${startDateKey}T00:00:00`);
    const end = new Date(`${endDateKey}T00:00:00`);
    const cursor = new Date(start);

    while (cursor <= end) {
      await this.syncDailySummary(userId, getDateKey(cursor));
      cursor.setDate(cursor.getDate() + 1);
    }
  }
};
