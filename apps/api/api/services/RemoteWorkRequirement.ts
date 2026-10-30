type Worker = { remote_work_detail_mode?: 'inherit' | 'required' | 'exempt'; requires_time_tracking: boolean; remote_clock_in_enabled: boolean };
type Policy = { enabled: boolean; default_details_required: boolean };
export function resolveRemoteWorkRequirement(user: Worker, policy: Policy | null) {
  const mode = user.remote_work_detail_mode ?? 'inherit';
  const reason = !user.requires_time_tracking || !user.remote_clock_in_enabled ? 'not_eligible'
    : !policy?.enabled ? 'disabled'
    : mode === 'exempt' || mode === 'inherit' && !policy.default_details_required ? 'exempt' : 'required';
  return { mode, required: reason === 'required', reason };
}
