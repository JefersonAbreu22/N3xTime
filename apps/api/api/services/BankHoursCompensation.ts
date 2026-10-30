import { Op, type Transaction } from 'sequelize';
import { BankHoursCompensation } from '../models/BankHoursCompensation.js';

export type BankHoursLeave = {
  id: number; minutes: number; mode: 'full_day' | 'half_day' | 'hours';
  startTime: string | null; endTime: string | null; reason: string;
};

export const bankHoursToday = () => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date());

export const shiftBankHoursDate = (date: string, days: number) => {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};

// Reduce attendance obligations and post exactly one matching bank debit.
// Future leave reserves credit; it must not change the current balance.
export const bankHoursLeaveEffect = (date: string, minutes: number, today = bankHoursToday()) => ({
  compensatedMinutes: date <= today ? minutes : 0,
  reservedMinutes: date > today ? minutes : 0,
});

export const bankHoursLeaveView = (row: BankHoursCompensation): BankHoursLeave => ({
  id: row.id, minutes: row.minutes, mode: row.mode,
  startTime: row.start_time, endTime: row.end_time, reason: row.reason,
});

export const entryAfterBankHoursLeave = (entry: string, leaves: BankHoursLeave[]) => {
  let allowedEntry = String(entry).slice(0, 5);
  for (const row of [...leaves].sort((a, b) => (a.startTime ?? '').localeCompare(b.startTime ?? ''))) {
    if (row.startTime && row.endTime && row.startTime <= allowedEntry && row.endTime > allowedEntry) allowedEntry = row.endTime;
  }
  return allowedEntry;
};

export const assertNoBankHoursLeave = async (userId: number, date: string, transaction?: Transaction) => {
  if (await BankHoursCompensation.findOne({ where: { user_id: userId, leave_date: date, reversed_at: null }, transaction })) {
    throw Object.assign(new Error('Já existe folga compensatória nesta data. Cancele a compensação antes de lançar outro abono ou ausência.'), { statusCode: 409 });
  }
};

export const reservedBankHours = async (userId: number, fromDate: string, transaction?: Transaction) =>
  Number(await BankHoursCompensation.sum('minutes', { where: {
    user_id: userId, leave_date: { [Op.gte]: fromDate }, reversed_at: null,
  }, transaction })) || 0;
