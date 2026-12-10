import { http } from './http';

export type SmtpStatus = {
  configured: boolean;
  missing: string[];
  host: string | null;
  port: number | null;
  secure: boolean;
  from: string | null;
  timeRecordEmailEnabled: boolean;
};

export type DailyAttendanceEmailLog = {
  id: number; leader_id: number; report_date: string; recipient: string | null;
  status: 'pending' | 'sending' | 'sent' | 'failed' | 'uncertain' | 'skipped';
  attempt_count: number; employee_count: number; no_marks_count: number;
  attempted_at: string | null; next_attempt_at: string | null; sent_at: string | null;
  message_id: string | null; smtp_response: string | null; smtp_code: string | null; error_message: string | null;
  leader?: { id: number; name: string } | null;
};
export type DailyAttendanceEmailHistory = {
  enabled: boolean; time: string; timezone: string; smtpConfigured: boolean; from: string | null;
  maxAutomaticAttempts: number; retryMinutes: number; logs: DailyAttendanceEmailLog[];
};

export type SmtpTestResult = {
  recipient: string;
  messageId: string | null;
  smtpResponse: string | null;
  accepted: string[];
  rejected: string[];
  durationMs: number;
};

export type SmtpTestFailure = {
  success: false;
  error: string;
  data?: {
    stage?: 'configuration' | 'connection' | 'sending';
    smtpCode?: string | null;
    durationMs?: number;
  };
};

export const emailApi = {
  dailyAttendance: async (date?: string) => {
    const response = await http.get<{ success: true; data: DailyAttendanceEmailHistory }>('/email/daily-attendance', { params: date ? { date } : undefined });
    return response.data.data;
  },
  retryDailyAttendance: async (id: number, acknowledgeDuplicateRisk: boolean) => {
    const response = await http.post<{ success: true; message: string; data: { id: number; status: DailyAttendanceEmailLog['status'] } }>(`/email/daily-attendance/${id}/retry`, { acknowledgeDuplicateRisk });
    return response.data;
  },
  smtpStatus: async () => {
    const response = await http.get<{ success: true; data: SmtpStatus }>('/email/smtp/status');
    return response.data;
  },
  sendSmtpTest: async (recipient: string) => {
    const response = await http.post<{ success: true; message: string; data: SmtpTestResult }>('/email/smtp/test', { recipient });
    return response.data;
  },
};
