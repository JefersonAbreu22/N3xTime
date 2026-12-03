import { http } from './http';

export type RemoteWorkDetailMode = 'inherit' | 'required' | 'exempt';
export type RemoteWorkPolicy = { enabled: boolean; enabled_since: string | null; default_details_required: boolean; desktop_notifications_enabled: boolean; reminder_minutes: number; interval_minutes: number; response_minutes: number; retention_days: number };
export type RemoteCheckIn = { id: number; ordinal: number; due_at: string | null; expires_at: string | null; responded_at: string | null; activity: string | null; explanation: string | null; on_time: boolean | null; state: 'scheduled' | 'paused' | 'due' | 'missed' | 'answered' | 'answered_late' | 'cancelled' };
export type RemoteWorkEvent = { id: number; kind: 'plan' | 'delivery' | 'clarification_request' | 'clarification_reply' | 'review'; body: string; actor_name: string; created_at: string };
export type RemoteWorkAttachment = { id: number; session_id: number; event_id: number | null; check_in_id: number | null; stage: 'plan' | 'check_in' | 'delivery' | 'reply'; filename: string; mime_type: string; byte_size: number; created_at: string };
export type RemoteWorkSession = {
  id: number; user_id: number; work_date: string; worker_name: string; department_id: number | null; started_at: string; ended_at: string | null;
  clock_state: 'working' | 'paused' | 'ended' | 'unavailable'; entry_status: string | null; interval_minutes: number; response_minutes: number; max_check_ins: number;
  plan: string | null; planned_at: string | null; deliveries: string | null; blockers: string | null; links: string[] | null; submitted_at: string | null;
  review_state: 'pending' | 'clarification_requested' | 'replied' | 'reviewed'; retention_until: string; can_review?: boolean;
  check_ins: RemoteCheckIn[]; events: RemoteWorkEvent[]; attachments: RemoteWorkAttachment[]; counts: { scheduled: number; answered: number; late: number; missing: number };
};
export type RemoteWorkMine = { policy: RemoteWorkPolicy; requirement: { required: boolean; mode: RemoteWorkDetailMode; reason: 'required' | 'disabled' | 'exempt' | 'not_eligible' }; next_record_type: 'entry' | 'lunch_start' | 'lunch_end' | 'exit' | null; available_record_types: Array<'entry' | 'lunch_start' | 'lunch_end' | 'exit'>; session: RemoteWorkSession | null; recent: Array<Pick<RemoteWorkSession, 'id' | 'work_date' | 'clock_state' | 'submitted_at' | 'review_state'>>; server_time: string };
export type RemoteWorkContent = { action: 'plan' | 'reply'; body: string } | { action: 'delivery'; body: string; blockers?: string; links?: string[] };
type Envelope<T> = { success: boolean; data: T; message?: string };
const withPrints = (payload: object, files: File[]) => {
  if (!files.length) return payload;
  const form = new FormData();
  for (const [key, value] of Object.entries(payload)) if (value !== undefined) form.append(key, Array.isArray(value) ? JSON.stringify(value) : String(value));
  for (const file of files) form.append('prints', file);
  return form;
};
export const remoteWorkApi = {
  policy: async () => (await http.get<Envelope<RemoteWorkPolicy>>('/remote-work/policy')).data.data,
  savePolicy: async (policy: Omit<RemoteWorkPolicy, 'enabled_since'>) => (await http.put<Envelope<RemoteWorkPolicy>>('/remote-work/policy', policy)).data,
  mine: async (date?: string) => (await http.get<Envelope<RemoteWorkMine>>('/remote-work/mine', { params: { date } })).data.data,
  team: async (startDate: string, endDate: string, userId?: number) => (await http.get<Envelope<RemoteWorkSession[]> & { truncated: boolean }>('/remote-work/team', { params: { startDate, endDate, userId } })).data,
  content: async (id: number, payload: RemoteWorkContent, files: File[] = []) => (await http.post<Envelope<RemoteWorkSession>>(`/remote-work/${id}/content`, withPrints(payload, files))).data,
  confirm: async (id: number, checkInId: number, payload: { activity: string; explanation?: string }, files: File[] = []) => (await http.post<Envelope<RemoteWorkSession>>(`/remote-work/${id}/check-ins/${checkInId}`, withPrints(payload, files))).data,
  attachment: async (id: number, attachmentId: number, signal?: AbortSignal) => (await http.get<Blob>(`/remote-work/${id}/attachments/${attachmentId}`, { responseType: 'blob', signal })).data,
  review: async (id: number, payload: { action: 'request_clarification' | 'review'; body: string }) => (await http.post<Envelope<RemoteWorkSession>>(`/remote-work/${id}/review`, payload)).data,
};
