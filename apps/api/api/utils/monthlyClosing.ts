import { MonthlyClosing } from '../models/MonthlyClosing.js';
import { Op, type Transaction } from 'sequelize';

export const getClosingPeriodBounds = (key: string) => {
  const match = /^(\d{4})-(\d{2})(?:-Q([12]))?$/.exec(key);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (year < 2000 || year > 2100 || month < 1 || month > 12) return null;
  const half = match[3] ? Number(match[3]) : null;
  return { start: new Date(year, month - 1, half === 2 ? 16 : 1),
    end: half === 1 ? new Date(year, month - 1, 15, 23, 59, 59, 999) : new Date(year, month, 0, 23, 59, 59, 999) };
};

export const getClosedPeriodForDate = async (date: string, transaction?: Transaction) => MonthlyClosing.findOne({
  transaction, where: { status: 'closed', period_start: { [Op.lte]: date }, period_end: { [Op.gte]: date } },
});

const parseDateLike = (value: Date | string): Date => {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return value;
    return parseDateLike(new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(value));
  }

  const dateOnlyMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (dateOnlyMatch) {
    const [, year, month, day] = dateOnlyMatch;
    return new Date(Number(year), Number(month) - 1, Number(day), 12, 0, 0, 0);
  }

  return parseDateLike(new Date(value));
};

export const getPeriodMonthFromDate = (value: Date | string) => {
  const parsed = parseDateLike(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error('Data inválida para validar a competência.');
  }

  return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, '0')}`;
};

export const assertPeriodOpen = async (
  value: Date | string,
  actionLabel = 'realizar alterações nesta competência',
  transaction?: Transaction
) => {
  const periodMonth = getPeriodMonthFromDate(value);
  const date = parseDateLike(value);
  const dateKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const closure = await getClosedPeriodForDate(dateKey, transaction);

  if (closure) {
    throw new Error(`A competência ${closure.period_month} está fechada. Reabra o período antes de ${actionLabel}.`);
  }

  return periodMonth;
};
