const DAY_MS = 86_400_000;

export const MIN_REPORT_YEAR = 2000;
export const MAX_REPORT_PERIOD_DAYS = 366;

const dateParts = (value: string, currentYear: number) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < MIN_REPORT_YEAR || year > currentYear + 1) return null;

  const utc = new Date(Date.UTC(year, month - 1, day));
  if (utc.getUTCFullYear() !== year || utc.getUTCMonth() !== month - 1 || utc.getUTCDate() !== day) return null;
  return { year, month, day, timestamp: utc.getTime() };
};

export const normalizeReportDate = (value: string | null, fallback: string, now = new Date()) => (
  value && dateParts(value, now.getFullYear()) ? value : fallback
);

export const validateReportPeriod = (start: string, end: string, now = new Date()) => {
  const currentYear = now.getFullYear();
  const startParts = dateParts(start, currentYear);
  const endParts = dateParts(end, currentYear);
  if (!startParts || !endParts) {
    return `Informe datas válidas entre ${MIN_REPORT_YEAR} e ${currentYear + 1}.`;
  }
  if (startParts.timestamp > endParts.timestamp) {
    return 'A data inicial não pode ser posterior à data final.';
  }
  const inclusiveDays = Math.floor((endParts.timestamp - startParts.timestamp) / DAY_MS) + 1;
  if (inclusiveDays > MAX_REPORT_PERIOD_DAYS) {
    return `O período máximo permitido é de ${MAX_REPORT_PERIOD_DAYS} dias.`;
  }
  return null;
};

export const reportDateInputLimits = (now = new Date()) => ({
  min: `${MIN_REPORT_YEAR}-01-01`,
  max: `${now.getFullYear() + 1}-12-31`,
});
