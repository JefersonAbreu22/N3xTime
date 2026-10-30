import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveRemoteWorkRequirement } from '../services/RemoteWorkRequirement.js';
const user = { requires_time_tracking: true, remote_clock_in_enabled: true, remote_work_detail_mode: 'inherit' as const };
test('herança acompanha o padrão; exigência e dispensa individuais prevalecem', () => {
  for (const default_details_required of [true, false]) {
    const policy = { enabled: true, default_details_required };
    assert.equal(resolveRemoteWorkRequirement(user, policy).required, default_details_required);
    assert.equal(resolveRemoteWorkRequirement({ ...user, remote_work_detail_mode: 'required' }, policy).required, true);
    assert.equal(resolveRemoteWorkRequirement({ ...user, remote_work_detail_mode: 'exempt' }, policy).required, false);
  }
});
test('configuração individual não ativa empresa desabilitada nem controle de ponto dispensado', () => {
  const selected = { ...user, remote_work_detail_mode: 'required' as const };
  assert.equal(resolveRemoteWorkRequirement(selected, null).reason, 'disabled');
  assert.equal(resolveRemoteWorkRequirement(selected, { enabled: false, default_details_required: true }).required, false);
  for (const excluded of [{ ...selected, requires_time_tracking: false }, { ...selected, remote_clock_in_enabled: false }]) assert.equal(resolveRemoteWorkRequirement(excluded, { enabled: true, default_details_required: true }).reason, 'not_eligible');
});
