import type { BankHoursLeave } from '../services/bankHoursCompensationsApi';
import { formatMinutes } from '../components/dashboard/dashboardUtils';

export type BankHoursLeaveDay = { compensations?: BankHoursLeave[]; scheduledCompensationMinutes?: number; compensatedMinutes?: number };
export const bankHoursToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
export const bankHoursLeaveMode = (mode: BankHoursLeave['mode']) => ({ full_day: 'Dia inteiro', half_day: 'Meio expediente', hours: 'Por horas' })[mode];
export const bankHoursLeaveObservation = (day: BankHoursLeaveDay) => (day.compensations ?? []).map(row =>
  `Folga compensatória pelo banco de horas: ${bankHoursLeaveMode(row.mode).toLowerCase()}, ${formatMinutes(row.minutes)}${row.startTime && row.endTime ? ` (${row.startTime} às ${row.endTime})` : ''}. Motivo: ${row.reason}`,
).join(' ');
