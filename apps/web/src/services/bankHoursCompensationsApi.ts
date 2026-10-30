import { http } from './http';

export type BankHoursLeave = {
  id: number; minutes: number; mode: 'full_day' | 'half_day' | 'hours';
  startTime: string | null; endTime: string | null; reason: string;
};
export type BankHoursCompensation = {
  id: number; user_id: number; leave_date: string; mode: BankHoursLeave['mode']; minutes: number;
  start_time: string | null; end_time: string | null; reason: string;
  available_before: number; available_after: number; created_by_name: string; created_at: string;
  reversed_at: string | null; reversed_by_name: string | null; reversal_reason: string | null;
};
export type BankHoursLeaveInput = {
  user_id: number; leave_date: string; mode: BankHoursLeave['mode']; start_time?: string; end_time?: string;
};
export type BankHoursLeavePreview = {
  scheduledMinutes: number; minutes: number; accruedMinutes: number; reservedMinutes: number;
  availableMinutes: number; remainingMinutes: number; balanceDate: string; canConfirm: boolean;
};
const route = '/reports/bank-hours-compensations';
export const bankHoursCompensationsApi = {
  list: async (userId: number, startDate: string, endDate: string) => (await http.get<{ success: boolean; data: BankHoursCompensation[]; canManage: boolean }>(route, { params: { userId, startDate, endDate } })).data,
  preview: async (payload: BankHoursLeaveInput) => (await http.get<{ success: boolean; data: BankHoursLeavePreview }>(`${route}/preview`, { params: payload })).data.data,
  create: async (payload: BankHoursLeaveInput & { reason: string; request_key: string }) => (await http.post<{ success: boolean; message: string }>(route, payload)).data,
  reverse: async (id: number, reason: string) => (await http.post<{ success: boolean; message: string }>(`${route}/${id}/reverse`, { reason })).data,
};

export const bankHoursCompensationError = (error: unknown) =>
  (error as { response?: { data?: { error?: string } } })?.response?.data?.error || 'Não foi possível processar a compensação. Tente novamente.';
