import type { AttendanceReportResponse, HrSummaryResponse } from '../../../services/reportsApi';
import { formatMinutes } from '../dashboardUtils';

export const signedMinutes = (minutes: number) => `${minutes > 0 ? '+' : minutes < 0 ? '−' : ''}${formatMinutes(Math.abs(minutes))}`;
export const compactDate = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
export const analyticsToday = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
export const analyticsRangeStart = (preset: 'month' | '30' | '90', today: string) => {
  if (preset === 'month') return `${today.slice(0, 7)}-01`;
  const date = new Date(`${today}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - (preset === '30' ? 29 : 89));
  return date.toISOString().slice(0, 10);
};

export type AttendanceRow = AttendanceReportResponse['data'][number];
export type DailyView = AttendanceRow['allDailyViews'][number];
export type Occurrence = HrSummaryResponse['data']['absenceDocuments'][number];
export type DayTone = 'complete' | 'deficit' | 'incomplete' | 'missing' | 'authorized' | 'settled' | 'compensated' | 'ongoing' | 'neutral';
export type OccurrenceIndex = Map<string, Occurrence[]>;

export const dayStyles: Record<DayTone, { label: string; color: string; soft: string }> = {
  complete: { label: 'Jornada completa', color: '#117c72', soft: '#e9f5f2' },
  deficit: { label: 'Jornada com déficit', color: '#ba8540', soft: '#fbf3e7' },
  incomplete: { label: 'Marcações incompletas', color: '#d3a14a', soft: '#fff6e4' },
  missing: { label: 'Sem marcação', color: '#c36868', soft: '#fcf0ef' },
  authorized: { label: 'Ausência autorizada', color: '#8a7ab2', soft: '#f2eef8' },
  settled: { label: 'Falta quitada em folha', color: '#528da8', soft: '#edf5f9' },
  compensated: { label: 'Folga pelo banco de horas', color: '#568477', soft: '#edf5f0' },
  ongoing: { label: 'Dia em andamento', color: '#7aaea9', soft: '#edf7f6' },
  neutral: { label: 'Sem jornada / futuro', color: '#e4e8e7', soft: '#f4f6f5' },
};

export function indexOccurrences(documents: Occurrence[]): OccurrenceIndex {
  const index: OccurrenceIndex = new Map();
  for (const item of documents) {
    const key = `${item.userId}:${item.targetDate}`;
    index.set(key, [...(index.get(key) ?? []), item]);
  }
  return index;
}

export function getDaySignal(day: DailyView, documents: Occurrence[] = [], today: string) {
  const approved = documents.filter(item => item.status === 'approved');
  const hasRecords = (day.recordCount ?? day.timeline?.length ?? 0) > 0;
  const fullAbsence = approved.some(item => item.requestType !== 'declaration' || !item.absenceStartTime || !item.absenceEndTime);
  let tone: DayTone;
  let label: string;
  if ((day.scheduledCompensationMinutes ?? 0) > 0) { tone = 'compensated'; label = day.date && day.date > today ? 'Folga compensatória agendada' : 'Folga compensatória pelo banco de horas'; }
  else if (!day.date || day.date > today) { tone = 'neutral'; label = 'Data futura'; }
  else if (fullAbsence) {
    tone = 'authorized';
    label = approved.some(item => item.requestType === 'external_work') ? 'Trabalho externo aprovado' : 'Ausência autorizada';
  } else if (day.holidayType === 'paid' && !hasRecords) { tone = 'authorized'; label = 'Feriado remunerado'; }
  else if ((day.expectedMinutes ?? 0) === 0 && !hasRecords) { tone = 'neutral'; label = 'Sem jornada prevista'; }
  else if (day.date === today && day.status !== 'complete') { tone = 'ongoing'; label = 'Dia em andamento'; }
  else if (!hasRecords && (day.payrollSettledMinutes ?? 0) > 0) {
    tone = 'settled'; label = day.balanceMinutes < 0 ? 'Falta parcialmente quitada em folha' : 'Falta quitada em folha';
  } else if (!hasRecords) { tone = 'missing'; label = 'Sem marcação'; }
  else if (day.status !== 'complete') { tone = 'incomplete'; label = 'Marcações incompletas'; }
  else if (day.balanceMinutes < 0) { tone = 'deficit'; label = 'Jornada completa com déficit'; }
  else { tone = 'complete'; label = 'Jornada completa'; }
  const analyzable = Boolean(day.date && day.date < today && (day.expectedMinutes ?? 0) > 0 && !fullAbsence && !(day.scheduledCompensationMinutes ?? 0) && day.holidayType !== 'paid');
  return { tone, label, analyzable, pending: documents.filter(item => item.status === 'pending').length };
}

export function analyzeRows(rows: AttendanceRow[], occurrences: OccurrenceIndex, today: string) {
  return rows.map(row => {
    const days = row.allDailyViews.map(day => ({ day, ...getDaySignal(day, occurrences.get(`${row.userId}:${day.date}`), today) }));
    const eligible = days.filter(day => day.analyzable);
    const complete = eligible.filter(day => day.day.status === 'complete').length;
    const missing = eligible.filter(day => day.tone === 'missing' || day.tone === 'settled' && day.day.balanceMinutes < 0).length;
    const incomplete = eligible.filter(day => day.tone === 'incomplete').length;
    const pending = days.reduce((sum, day) => sum + day.pending, 0) + row.pendingApprovals;
    return { row, days, eligible: eligible.length, complete, missing, incomplete, pending, regularity: eligible.length ? Math.round(complete / eligible.length * 100) : null };
  });
}

export function buildAttendanceTrends(people: ReturnType<typeof analyzeRows>) {
  const comparable = people.flatMap(person => {
    const days = person.days.flatMap(({ day, analyzable }) => {
      // A settled absence keeps its original attendance deficit in this comparison.
      const balance = day.rawBalanceMinutes ?? day.balanceMinutes - (day.payrollSettledMinutes ?? 0);
      return analyzable && day.date && Number.isFinite(day.expectedMinutes) && Number.isFinite(balance) ? [{ date: day.date, balance }] : [];
    }).sort((a, b) => a.date.localeCompare(b.date));
    if (days.length < 4) return [];
    const middle = Math.ceil(days.length / 2);
    const summarize = (items: typeof days) => ({ count: items.length, start: items[0].date, end: items[items.length - 1].date, average: items.reduce((sum, item) => sum + item.balance, 0) / items.length });
    const first = summarize(days.slice(0, middle));
    const second = summarize(days.slice(middle));
    const change = second.average - first.average;
    return [{ person, first, second, change, direction: change >= 15 ? 'improving' as const : change <= -15 ? 'worsening' as const : 'stable' as const }];
  });
  const byName = (a: typeof comparable[number], b: typeof comparable[number]) => a.person.row.name.localeCompare(b.person.row.name, 'pt-BR') || a.person.row.userId - b.person.row.userId;
  return {
    comparable,
    insufficient: people.length - comparable.length,
    improving: comparable.filter(item => item.direction === 'improving').sort((a, b) => b.change - a.change || byName(a, b)),
    worsening: comparable.filter(item => item.direction === 'worsening').sort((a, b) => a.change - b.change || byName(a, b)),
  };
}

// A daily mean may contain fractions of a minute; keep them visible instead of
// rounding each half independently and making the displayed difference disagree.
export function formatTrendMinutes(minutes: number) {
  const absolute = Math.round(Math.abs(minutes) * 100) / 100;
  const sign = absolute === 0 ? '' : minutes > 0 ? '+' : '−';
  const hours = Math.floor(absolute / 60);
  const remainder = (absolute - hours * 60).toLocaleString('pt-BR', { minimumIntegerDigits: 2, maximumFractionDigits: 2 });
  return `${sign}${hours}h ${remainder}min`;
}

export function buildBalanceSeries(rows: AttendanceRow[], today: string) {
  const byDate = new Map<string, number>();
  for (const row of rows) for (const day of row.bankHours.dailyBalances) {
    if (day.date <= today) byDate.set(day.date, (byDate.get(day.date) ?? 0) + day.balanceMinutes);
  }
  let cumulative = 0;
  return [...byDate].sort(([first], [second]) => first.localeCompare(second)).map(([date, balance]) => {
    cumulative += balance;
    return { date, balance, cumulative };
  });
}

// CSV is opened by spreadsheet applications: names must remain plain text.
export const csvCell = (value: string | number) => {
  const safe = typeof value === 'string' && /^[\s]*[=+\-@\t\r]/.test(value) ? `'${value}` : String(value);
  return `"${safe.replace(/"/g, '""')}"`;
};
