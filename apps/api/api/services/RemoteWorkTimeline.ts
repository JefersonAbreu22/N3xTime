export type ClockEvent = { id: number; record_time: Date | string; record_type: string; method: string; status?: string | null };
export const remoteWorkDate = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

export function buildRemoteWorkTimeline(records: ClockEvent[], now: Date, entryId?: number | null, until?: Date) {
  if (until && now > until) now = until;
  const ordered = records.filter(record => record.status !== 'rejected' && new Date(record.record_time) <= now).sort((a, b) => new Date(a.record_time).getTime() - new Date(b.record_time).getTime() || a.id - b.id);
  const entry = entryId ? ordered.find(record => record.id === entryId && record.record_type === 'entry') : ordered.find(record => record.record_type === 'entry' && record.method === 'web');
  if (!entry) return null;
  const startedAt = new Date(entry.record_time);
  let open: Date | null = startedAt;
  let endedAt: Date | null = null;
  const segments: Array<{ start: Date; end: Date }> = [];
  for (const record of ordered) {
    if (record.id === entry.id || new Date(record.record_time) < startedAt) continue;
    const time = new Date(record.record_time);
    if (record.record_type === 'lunch_start' || record.record_type === 'exit') {
      if (open) segments.push({ start: open, end: time });
      open = null;
      if (record.record_type === 'exit') { endedAt = time; break; }
    } else if (record.record_type === 'lunch_end' && !open) open = time;
  }
  if (open) segments.push({ start: open, end: now });
  const activeMs = segments.reduce((sum, segment) => sum + segment.end.getTime() - segment.start.getTime(), 0);
  const timeAtActiveMinute = (minute: number) => {
    let remaining = minute * 60_000;
    for (const segment of segments) {
      const duration = segment.end.getTime() - segment.start.getTime();
      if (remaining <= duration) return new Date(segment.start.getTime() + remaining);
      remaining -= duration;
    }
    return open ? new Date(now.getTime() + remaining) : null;
  };
  return { entry, startedAt, endedAt, activeMs, phase: endedAt ? 'ended' as const : open ? 'working' as const : 'paused' as const, timeAtActiveMinute };
}

export function checkpointSchedule(timeline: NonNullable<ReturnType<typeof buildRemoteWorkTimeline>>, ordinal: number, interval: number, response: number) {
  const target = ordinal * interval;
  return {
    due_at: timeline.timeAtActiveMinute(target),
    expires_at: timeline.timeAtActiveMinute(target + response),
    cancelled: timeline.phase === 'ended' && timeline.activeMs < target * 60_000,
    elapsed: timeline.activeMs >= target * 60_000,
    late: timeline.activeMs > (target + response) * 60_000,
  };
}

// Materialize elapsed checkpoints and only the next one. Positive limits preserve legacy snapshots.
export function remoteWorkCheckpointCount(timeline: NonNullable<ReturnType<typeof buildRemoteWorkTimeline>>, interval: number, maximum: number) {
  const elapsed = Math.floor(timeline.activeMs / (interval * 60_000));
  const count = elapsed + (timeline.phase === 'ended' ? 0 : 1);
  return maximum > 0 ? Math.min(maximum, count) : count;
}
