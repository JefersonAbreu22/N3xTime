import { http } from './http';

export type PayrollAbsenceSettlement = {
  id: number;
  user_id: number;
  absence_date: string;
  minutes: number;
  payroll_month: string;
  reason: string;
  created_by_name?: string;
  created_at: string;
  reversed_at: string | null;
  reversed_by_name?: string;
  reversal_reason: string | null;
};

export const payrollAbsencesApi = {
  list: async (userId: number, startDate: string, endDate: string) =>
    (await http.get<{ success: boolean; data: PayrollAbsenceSettlement[] }>('/reports/payroll-absence-settlements', {
      params: { userId, startDate, endDate },
    })).data,
  create: async (payload: {
    user_id: number; absence_date: string; minutes: number; payroll_month: string; reason: string; request_key: string;
  }) => (await http.post('/reports/payroll-absence-settlements', payload)).data,
  reverse: async (id: number, reason: string) =>
    (await http.post(`/reports/payroll-absence-settlements/${id}/reverse`, { reason })).data,
};
