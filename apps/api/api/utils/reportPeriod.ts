const DAY_MS = 86_400_000;

export const MIN_REPORT_YEAR = 2000;
export const MAX_REPORT_PERIOD_DAYS = 366;

export class ReportPeriodValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReportPeriodValidationError';
  }
}

const parseDateKey = (value: string, currentYear: number) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < MIN_REPORT_YEAR || year > currentYear + 1) return null;

  const date = new Date(year, month - 1, day);
  if (
    date.getFullYear() !== year
    || date.getMonth() !== month - 1
    || date.getDate() !== day
  ) return null;

  return date;
};

const utcDay = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());

export const resolveReportPeriod = (startValue?: string, endValue?: string, now = new Date()) => {
  const currentYear = now.getFullYear();
  const parsedEnd = endValue ? parseDateKey(endValue, currentYear) : new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (!parsedEnd) {
    throw new ReportPeriodValidationError(`Data final inválida. Informe uma data entre ${MIN_REPORT_YEAR} e ${currentYear + 1}.`);
  }

  const parsedStart = startValue
    ? parseDateKey(startValue, currentYear)
    : new Date(parsedEnd.getFullYear(), parsedEnd.getMonth(), parsedEnd.getDate() - 29);
  if (!parsedStart) {
    throw new ReportPeriodValidationError(`Data inicial inválida. Informe uma data entre ${MIN_REPORT_YEAR} e ${currentYear + 1}.`);
  }

  if (utcDay(parsedStart) > utcDay(parsedEnd)) {
    throw new ReportPeriodValidationError('A data inicial não pode ser posterior à data final.');
  }

  const inclusiveDays = Math.floor((utcDay(parsedEnd) - utcDay(parsedStart)) / DAY_MS) + 1;
  if (inclusiveDays > MAX_REPORT_PERIOD_DAYS) {
    throw new ReportPeriodValidationError(`O período do relatório não pode exceder ${MAX_REPORT_PERIOD_DAYS} dias.`);
  }

  return {
    start: new Date(parsedStart.getFullYear(), parsedStart.getMonth(), parsedStart.getDate(), 0, 0, 0, 0),
    end: new Date(parsedEnd.getFullYear(), parsedEnd.getMonth(), parsedEnd.getDate(), 23, 59, 59, 999),
  };
};
