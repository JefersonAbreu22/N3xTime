import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { mock } from 'node:test';
import dotenv from 'dotenv';
import jwt from 'jsonwebtoken';
import { remoteWorkDate } from '../services/RemoteWorkTimeline.js';

dotenv.config({ quiet: true });
process.env.NODE_ENV = 'test';
process.env.DISABLE_TIME_RECORD_EMAIL = 'true';
// Only this isolated process uses a fixed clock; HTTP, authentication and SQL
// remain real. Fixtures are never committed and never use real employees.
const today = remoteWorkDate();
mock.timers.enable({ apis: ['Date'], now: new Date(`${today}T12:00:00-03:00`).getTime() });
const { sequelize } = await import('../config/database.js');
const { Company, User, WorkSchedule, Account, CompanyMembership, TimeRecord, AttendanceSummary, RemoteWorkPolicy, RemoteWorkSession, RemoteWorkCheckIn, RemoteWorkEvent, RemoteWorkAttachment } = await import('../models/index.js');
const { runWithTenant } = await import('../tenancy/tenantContext.js');
const { AuditService } = await import('../services/AuditService.js');
const { getJwtSecret } = await import('../config/security.js');
const { purgeExpiredRemoteWorkSessions } = await import('../services/RemoteWorkRetentionService.js');
const { syncRemoteWorkSession } = await import('../services/RemoteWorkService.js');
const { AttendanceService } = await import('../services/AttendanceService.js');
const { RemotePhotoEvidence } = await import('../models/RemotePhotoEvidence.js');
const { default: app } = await import('../app.js');
const originalTransaction = sequelize.transaction.bind(sequelize);
const originalAudit = AuditService.log;
const root = await originalTransaction();
const hookName = `remote-work-${randomUUID()}`;
const hooks = ['beforeFind', 'beforeCount', 'beforeSave', 'beforeValidate', 'beforeUpsert', 'beforeBulkDestroy', 'beforeBulkUpdate'] as const;
const fixtureIds: number[] = [];
const fixtures: Array<{ companyId: number; employeeId: number; unmanagedId: number; punchUserId: number; entryId: number; adminToken: string; employeeToken: string; managerToken: string; punchToken: string; unmanagedToken: string; exempt: { id: number; token: string }; selected: { id: number; token: string }; inherited: { id: number; token: string } }> = [];
const server = app.listen(0, '127.0.0.1');
await new Promise<void>(resolve => server.once('listening', resolve));
const address = server.address(); assert(address && typeof address !== 'string');
const base = `http://127.0.0.1:${address.port}`;

try {
  for (const model of Object.values(sequelize.models)) for (const hook of hooks) model.addHook(hook as any, hookName, (...args: any[]) => { args[args.length - 1].transaction ??= root; });
  sequelize.transaction = ((callback: any) => originalTransaction({ transaction: root }, callback)) as any;
  AuditService.log = async () => {};
  const companies = await Company.findAll({ where: { status: 'active' }, transaction: root });
  assert(companies.length >= 2);
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);
  for (const company of companies) await runWithTenant(company.id, async () => {
    const suffix = randomUUID();
    const schedule = await WorkSchedule.create({ name: `TEST REMOTE ${suffix}`, type: 'fixed', entry_time: '08:00', exit_time: '17:00', lunch_duration: 60, work_days: [1, 2, 3, 4, 5] }, { transaction: root });
    const identity = async (role: string, label: string, managerId?: number) => {
      const email = `${label}-${suffix}@example.invalid`;
      const user = await User.create({ name: `TEST REMOTE ${label} ${suffix}`, cpf: String(Date.now() + fixtureIds.length).slice(-11), registration_number: `${label}-${suffix}`, email, password_hash: 'TEST-ONLY-NO-LOGIN', role, work_type: 'remote', status: 'active', requires_time_tracking: true, remote_clock_in_enabled: true, schedule_id: schedule.id, hire_date: '2000-01-01', must_change_password: false, manager_id: managerId ?? null }, { transaction: root });
      fixtureIds.push(user.id);
      const account = await Account.create({ name: user.name, email, password_hash: 'TEST-ONLY-NO-LOGIN' }, { transaction: root });
      const membership = await CompanyMembership.create({ account_id: account.id, company_id: company.id, user_id: user.id }, { transaction: root });
      return { id: user.id, token: jwt.sign({ id: user.id, role, companyId: company.id, accountId: account.id, membershipId: membership.id }, getJwtSecret(), { expiresIn: '1h', algorithm: 'HS256' }) };
    };
    const admin = await identity('admin', 'admin');
    const manager = await identity('manager', 'manager');
    const employee = await identity('employee', 'employee', manager.id);
    const unmanaged = await identity('employee', 'unmanaged');
    const punch = await identity('employee', 'punch');
    const exempt = await identity('employee', 'exempt');
    const selected = await identity('employee', 'selected');
    const inherited = await identity('employee', 'inherited');
    const existingPolicy = await RemoteWorkPolicy.findOne({ transaction: root });
    const testPolicy = { enabled: true, enabled_since: new Date(`${today}T00:00:00-03:00`), default_details_required: true, requirements_changed_at: null, interval_minutes: 60, response_minutes: 20, max_check_ins: 3, retention_days: 30 };
    if (existingPolicy) await existingPolicy.update(testPolicy, { transaction: root });
    else await RemoteWorkPolicy.create(testPolicy, { transaction: root });
    const entry = await TimeRecord.create({ user_id: employee.id, record_time: ago(190), record_type: 'entry', method: 'web', status: 'valid' }, { transaction: root });
    await TimeRecord.create({ user_id: employee.id, record_time: ago(130), record_type: 'lunch_start', method: 'web', status: 'valid' }, { transaction: root });
    await TimeRecord.create({ user_id: employee.id, record_time: ago(70), record_type: 'lunch_end', method: 'web', status: 'valid' }, { transaction: root });
    fixtures.push({ companyId: company.id, employeeId: employee.id, unmanagedId: unmanaged.id, punchUserId: punch.id, entryId: entry.id, adminToken: admin.token, employeeToken: employee.token, managerToken: manager.token, punchToken: punch.token, unmanagedToken: unmanaged.token, exempt, selected, inherited });
  });
  const api = async (token: string, route: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') => {
    const response = await fetch(`${base}/api/remote-work${route}`, { method, headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() as any };
  };
  const userApi = async (token: string, id: number, payload: unknown) => {
    const response = await fetch(`${base}/api/users/${id}`, { method: 'PUT', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    return { status: response.status, body: await response.json() as any };
  };
  const print = await fs.readFile(new URL('../../../web/public/favicon_n3_4.png', import.meta.url));
  const upload = async (token: string, route: string, payload: Record<string, unknown>, files = [{ data: print, type: 'image/png', name: 'print-atividade.png' }]) => {
    const form = new FormData();
    for (const [key, value] of Object.entries(payload)) form.set(key, Array.isArray(value) ? JSON.stringify(value) : String(value));
    for (const file of files) form.append('prints', new Blob([file.data], { type: file.type }), file.name);
    const response = await fetch(`${base}/api/remote-work${route}`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: form });
    return { status: response.status, body: await response.json() as any };
  };
  for (const fixture of fixtures) {
    const mine = await api(fixture.employeeToken, '/mine');
    assert.equal(mine.status, 200, JSON.stringify(mine.body));
    const session = mine.body.data.session;
    assert.equal(session.max_check_ins, 0, 'Novas jornadas não herdam o teto da política antiga.');
    assert.equal(mine.body.data.policy.max_check_ins, undefined, 'A política pública não oferece mais um teto de confirmações.');
    assert.equal(mine.body.data.requirement.required, true);
    assert.equal(mine.body.data.next_record_type, 'exit');
    assert.equal(session.company_id, fixture.companyId);
    assert.deepEqual(session.check_ins.map((item: any) => item.state), ['missed', 'due', 'scheduled']);
    assert.equal((await api(fixture.employeeToken, '/mine')).body.data.session.id, session.id);
    const snapshot = await runWithTenant(fixture.companyId, () => TimeRecord.findAll({ where: { user_id: fixture.employeeId }, order: [['id', 'ASC']], transaction: root }).then(rows => JSON.stringify(rows.map(row => row.toJSON()))));
    assert.equal((await api(fixture.employeeToken, `/${session.id}/content`, { action: 'plan', body: 'Atender os chamados e concluir a documentação da equipe.' })).status, 200);
    const planWithPrint = await upload(fixture.employeeToken, `/${session.id}/content`, { action: 'plan', body: 'Atender os chamados e concluir a documentação da equipe.' });
    assert.equal(planWithPrint.status, 200, JSON.stringify(planWithPrint.body));
    const file = planWithPrint.body.data.attachments[0];
    assert(file?.event_id);
    assert.equal(file.file_data, undefined);
    assert.equal(file.sha256, undefined);
    const retriedPrint = await upload(fixture.employeeToken, `/${session.id}/content`, { action: 'plan', body: 'Atender os chamados e concluir a documentação da equipe.' });
    assert.equal(retriedPrint.status, 200, JSON.stringify(retriedPrint.body));
    assert.equal(retriedPrint.body.data.attachments.length, 1, 'Retry não duplica o mesmo print.');
    assert.equal(retriedPrint.body.data.events.length, planWithPrint.body.data.events.length, 'Retry não cria histórico vazio.');
    for (const token of [fixture.employeeToken, fixture.adminToken, fixture.managerToken]) {
      const image = await fetch(`${base}/api/remote-work/${session.id}/attachments/${file.id}`, { headers: { authorization: `Bearer ${token}` } });
      assert.equal(image.status, 200);
      assert.match(image.headers.get('cache-control')!, /no-store/);
      assert.equal(image.headers.get('content-type'), 'image/png');
      assert.deepEqual(Buffer.from(await image.arrayBuffer()), print);
    }
    for (const token of [fixture.unmanagedToken, fixtures.find(item => item.companyId !== fixture.companyId)!.adminToken]) assert.equal((await fetch(`${base}/api/remote-work/${session.id}/attachments/${file.id}`, { headers: { authorization: `Bearer ${token}` } })).status, 404);
    assert.equal((await upload(fixture.adminToken, `/${session.id}/content`, { action: 'plan', body: 'Gestão não pode anexar em nome do colaborador.' })).status, 404);
    assert.equal((await upload(fixture.employeeToken, `/${session.id}/content`, { action: 'plan', body: 'Arquivo disfarçado deve ser rejeitado.' }, [{ data: Buffer.from('<html>invalid</html>'), type: 'image/png', name: 'fake.png' }])).status, 400);
    assert.equal((await upload(fixture.employeeToken, `/${session.id}/content`, { action: 'plan', body: 'Arquivo PDF deve ser rejeitado.' }, [{ data: print, type: 'application/pdf', name: 'fake.pdf' }])).status, 400);
    assert.equal((await upload(fixture.employeeToken, `/${session.id}/content`, { action: 'plan', body: 'Arquivo grande deve ser rejeitado.' }, [{ data: Buffer.alloc(5 * 1024 * 1024 + 1), type: 'image/png', name: 'large.png' }])).status, 413);
    assert.equal((await upload(fixture.employeeToken, `/${session.id}/content`, { action: 'plan', body: 'Excesso de arquivos deve ser rejeitado.' }, Array.from({ length: 6 }, (_, index) => ({ data: print, type: 'image/png', name: `${index}.png` })))).status, 400);
    assert.equal((await api(fixture.employeeToken, `/${session.id}/check-ins/${session.check_ins[2].id}`, { activity: 'Tentativa de confirmar antes da janela.' })).status, 409);
    const timely = await upload(fixture.employeeToken, `/${session.id}/check-ins/${session.check_ins[1].id}`, { activity: 'Concluindo a documentação do atendimento.', responded_at: '2000-01-01T00:00:00Z' });
    assert.equal(timely.status, 200, JSON.stringify(timely.body));
    const answered = timely.body.data.check_ins[1];
    assert.equal(answered.on_time, true);
    assert(timely.body.data.attachments.some((attachment: any) => attachment.check_in_id === answered.id));
    assert.equal(new Date(answered.responded_at).getTime(), Date.now());
    assert.equal((await api(fixture.employeeToken, `/${session.id}/check-ins/${answered.id}`, { activity: 'Concluindo a documentação do atendimento.' })).status, 200);
    assert.equal((await api(fixture.employeeToken, `/${session.id}/check-ins/${answered.id}`, { activity: 'Tentativa de reescrever a confirmação original.' })).status, 409);
    assert.equal((await api(fixture.employeeToken, `/${session.id}/check-ins/${session.check_ins[0].id}`, { activity: 'Participando de uma reunião com a equipe.' })).status, 409);
    assert.equal((await api(fixture.employeeToken, `/${session.id}/check-ins/${session.check_ins[0].id}`, { activity: 'Participando de uma reunião com a equipe.', explanation: 'Estava em reunião e não consegui responder a tempo.' })).status, 200);
    for (const url of ['javascript:alert(1)', 'não é um link']) assert.equal((await api(fixture.employeeToken, `/${session.id}/content`, { action: 'delivery', body: 'Documentação concluída e chamados respondidos.', links: [url] })).status, 400);
    const delivery = await upload(fixture.employeeToken, `/${session.id}/content`, { action: 'delivery', body: 'Documentação concluída e chamados respondidos.', blockers: 'Aguardando validação do responsável.', links: ['https://example.invalid/task/123'] });
    assert.equal(delivery.status, 200, JSON.stringify(delivery.body));
    const clarification = await api(fixture.adminToken, `/${session.id}/review`, { action: 'request_clarification', body: 'Informe o contexto da confirmação que foi respondida após a janela.' });
    assert.equal(clarification.status, 200, JSON.stringify(clarification.body));
    assert.equal(clarification.body.data.review_state, 'clarification_requested');
    for (const action of ['plan', 'delivery']) {
      const update = await api(fixture.employeeToken, `/${session.id}/content`, { action, body: `Atualização de ${action} enquanto o esclarecimento está pendente.` });
      assert.equal(update.status, 200, JSON.stringify(update.body));
      assert.equal(update.body.data.review_state, 'clarification_requested', 'Atualizar conteúdo não apaga o pedido de esclarecimento.');
    }
    const reply = await upload(fixture.employeeToken, `/${session.id}/content`, { action: 'reply', body: 'A reunião foi estendida e a documentação do atendimento confirma o contexto.' });
    assert.equal(reply.body.data.review_state, 'replied');
    assert.deepEqual(reply.body.data.attachments.map((attachment: any) => attachment.stage).sort(), ['check_in', 'delivery', 'plan', 'reply']);
    const reviewed = await api(fixture.managerToken, `/${session.id}/review`, { action: 'review', body: 'Contexto conferido com as entregas e com a reunião da equipe.' });
    assert.equal(reviewed.status, 200, JSON.stringify(reviewed.body));
    assert.equal(reviewed.body.data.review_state, 'reviewed');
    const changed = await api(fixture.employeeToken, `/${session.id}/content`, { action: 'plan', body: 'Planejamento atualizado com um atendimento adicional da equipe.' });
    assert.equal(changed.body.data.review_state, 'pending');
    assert(changed.body.data.events.some((item: any) => item.kind === 'review'));
    const after = await runWithTenant(fixture.companyId, () => TimeRecord.findAll({ where: { user_id: fixture.employeeId }, order: [['id', 'ASC']], transaction: root }).then(rows => JSON.stringify(rows.map(row => row.toJSON()))));
    assert.equal(after, snapshot, 'Confirmações, entregas e revisão não podem alterar o ponto.');
    assert.equal(await runWithTenant(fixture.companyId, () => AttendanceSummary.count({ where: { user_id: fixture.employeeId }, transaction: root })), 0);

    const other = fixtures.find(item => item.companyId !== fixture.companyId)!;
    assert.equal((await api(other.adminToken, `/${session.id}/review`, { action: 'review', body: 'Tentativa de acesso de outra empresa.' })).status, 404);
    assert.equal((await api(other.employeeToken, `/${session.id}/content`, { action: 'plan', body: 'Tentativa de escrita de outra empresa.' })).status, 404);
    assert.equal((await api(fixture.adminToken, `/${session.id}/content`, { action: 'plan', body: 'Tentativa de escrever pela colaboradora.' })).status, 404);
    assert.equal((await api(fixture.employeeToken, '/team')).status, 403);
    assert.equal((await api(fixture.employeeToken, '/policy', { enabled: true }, 'PUT')).status, 403);
    assert.equal((await api(fixture.managerToken, '/policy', { enabled: true }, 'PUT')).status, 403);
    const team = await api(fixture.managerToken, '/team');
    assert.equal(team.status, 200, JSON.stringify(team.body));
    assert(team.body.data.every((item: any) => item.user_id === fixture.employeeId));
    assert(team.body.data.every((item: any) => item.can_review === true));
    assert.equal((await api(fixture.managerToken, `/team?userId=${fixture.unmanagedId}`)).status, 404);

    await runWithTenant(fixture.companyId, async () => {
      await TimeRecord.update({ status: 'rejected' }, { where: { id: fixture.entryId }, transaction: root });
    });
    const rejected = await api(fixture.employeeToken, '/mine');
    assert.equal(rejected.body.data.session.clock_state, 'unavailable');
    assert.equal(rejected.body.data.session.check_ins[1].responded_at, answered.responded_at);
    await runWithTenant(fixture.companyId, () => TimeRecord.update({ status: 'valid' }, { where: { id: fixture.entryId }, transaction: root }));
    await runWithTenant(fixture.companyId, () => TimeRecord.update({ record_time: ago(200), method: 'manual' }, { where: { id: fixture.entryId }, transaction: root }));
    const adjusted = await api(fixture.employeeToken, '/mine');
    assert.equal(new Date(adjusted.body.data.session.started_at).getTime(), ago(200).getTime());
    assert.equal(adjusted.body.data.session.check_ins[1].responded_at, answered.responded_at);
    await runWithTenant(fixture.companyId, () => TimeRecord.create({ user_id: fixture.employeeId, record_time: ago(1), record_type: 'exit', method: 'web', status: 'valid' }, { transaction: root }));
    const ended = await api(fixture.employeeToken, '/mine');
    assert.equal(ended.body.data.session.clock_state, 'ended');
    assert.equal(ended.body.data.session.check_ins[2].state, 'cancelled');

    const policy = await api(fixture.adminToken, '/policy', { enabled: true, interval_minutes: 90, response_minutes: 20, retention_days: 60 }, 'PUT');
    assert.equal(policy.status, 200, JSON.stringify(policy.body));
    assert.equal(policy.body.data.max_check_ins, undefined);
    assert.equal((await api(fixture.employeeToken, '/mine')).body.data.session.interval_minutes, 60, 'Jornadas existentes preservam regras.');
    const form = new FormData(); form.set('latitude', '-22.90'); form.set('longitude', '-43.20'); form.set('record_type', 'auto'); form.set('foto', new Blob(['TEST-REMOTE-PHOTO'], { type: 'image/jpeg' }), 'test.jpg');
    form.set('remote_work_plan', 'Concluir os chamados e revisar os acessos do projeto.');
    const closedPunch = await fetch(`${base}/api/records/remote`, { method: 'POST', headers: { authorization: `Bearer ${fixture.employeeToken}` }, body: form });
    assert.equal(closedPunch.status, 409, 'Jornada já encerrada é conflito de marcação, não erro 500.');
    const invalidPoint = new FormData();
    for (const [key, value] of form.entries()) invalidPoint.set(key, value);
    invalidPoint.set('record_type', 'invalid');
    assert.equal((await fetch(`${base}/api/records/remote`, { method: 'POST', headers: { authorization: `Bearer ${fixture.punchToken}` }, body: invalidPoint })).status, 400);
    invalidPoint.set('record_type', 'auto'); invalidPoint.set('latitude', '91');
    assert.equal((await fetch(`${base}/api/records/remote`, { method: 'POST', headers: { authorization: `Bearer ${fixture.punchToken}` }, body: invalidPoint })).status, 400);
    const punchResponse = await fetch(`${base}/api/records/remote`, { method: 'POST', headers: { authorization: `Bearer ${fixture.punchToken}` }, body: form });
    const punchBody = await punchResponse.json() as any;
    assert.equal(punchResponse.status, 201, JSON.stringify(punchBody));
    assert(punchBody.remoteWorkSessionId);
    assert.equal(punchBody.remoteWorkPlanSaved, true);
    assert.equal((await fetch(`${base}/api/records/remote`, { method: 'POST', headers: { authorization: `Bearer ${fixture.punchToken}` }, body: form })).status, 409, 'Reenviar o ponto não duplica a marcação.');
    assert.equal(await runWithTenant(fixture.companyId, () => TimeRecord.count({ where: { user_id: fixture.punchUserId }, transaction: root })), 1);
    const plannedEntry = (await api(fixture.punchToken, '/mine')).body.data;
    assert.equal(plannedEntry.session.interval_minutes, 90);
    assert.equal(plannedEntry.session.max_check_ins, 0);
    assert.equal(plannedEntry.session.check_ins.length, 1, 'Só a próxima confirmação é criada ao abrir a jornada.');
    await runWithTenant(fixture.companyId, async () => {
      const later = new Date(Date.now() + 7 * 90 * 60_000);
      const continuous = await syncRemoteWorkSession(fixture.punchUserId, today, later, root);
      const confirmations = await RemoteWorkCheckIn.findAll({ where: { session_id: continuous!.id }, order: [['ordinal', 'ASC']], transaction: root });
      assert.equal(confirmations.length, 8, 'As confirmações continuam além da quarta sem teto por jornada.');
      await syncRemoteWorkSession(fixture.punchUserId, today, later, root);
      assert.equal(await RemoteWorkCheckIn.count({ where: { session_id: continuous!.id }, transaction: root }), 8, 'Reconciliar não duplica confirmações.');
      await continuous!.update({ max_check_ins: 3 }, { transaction: root });
      await syncRemoteWorkSession(fixture.punchUserId, today, new Date(later.getTime() + 90 * 60_000), root);
      assert.equal(await RemoteWorkCheckIn.count({ where: { session_id: continuous!.id }, transaction: root }), 8, 'Jornadas legadas preservam seu limite e o histórico já existente.');
      await continuous!.update({ max_check_ins: 0 }, { transaction: root });
      const oldDay = await syncRemoteWorkSession(fixture.punchUserId, today, new Date(Date.now() + 3 * 86_400_000), root);
      assert.equal(oldDay!.clock_state, 'unavailable', 'Dia antigo sem saída fica identificado como incompleto.');
      assert.equal(oldDay!.ended_at, null, 'A revisão não cria uma saída fictícia.');
      const historicalCount = await RemoteWorkCheckIn.count({ where: { session_id: continuous!.id }, transaction: root });
      await syncRemoteWorkSession(fixture.punchUserId, today, new Date(Date.now() + 4 * 86_400_000), root);
      assert.equal(await RemoteWorkCheckIn.count({ where: { session_id: continuous!.id }, transaction: root }), historicalCount, 'Jornada histórica incompleta não acumula novas cobranças nos dias seguintes.');
    });
    assert.equal(plannedEntry.session.plan, form.get('remote_work_plan'));
    assert.equal(plannedEntry.session.events.filter((event: any) => event.kind === 'plan').length, 1);
    assert.equal(plannedEntry.next_record_type, 'lunch_start');
    const punchPrint = await upload(fixture.punchToken, `/${plannedEntry.session.id}/content`, { action: 'plan', body: String(form.get('remote_work_plan')) });
    assert.equal(punchPrint.status, 200, JSON.stringify(punchPrint.body));
    const privateFile = punchPrint.body.data.attachments[0];
    assert.equal((await fetch(`${base}/api/remote-work/${plannedEntry.session.id}/attachments/${privateFile.id}`, { headers: { authorization: `Bearer ${fixture.managerToken}` } })).status, 404, 'Gestor não lê prints de colaborador fora da hierarquia.');
    const originalAttachmentJournal = RemoteWorkEvent.create;
    try {
      RemoteWorkEvent.create = (async () => { throw new Error('TEST: print journal unavailable'); }) as any;
      const rejectedUpload = await upload(fixture.punchToken, `/${plannedEntry.session.id}/content`, { action: 'delivery', body: 'Envio que precisa ser revertido junto com o print.' });
      assert.equal(rejectedUpload.status, 500);
    } finally { RemoteWorkEvent.create = originalAttachmentJournal; }
    const rolledBackUpload = (await api(fixture.punchToken, '/mine')).body.data.session;
    assert.equal(rolledBackUpload.deliveries, null, 'Falha do histórico reverte a declaração.');
    assert.equal(rolledBackUpload.attachments.length, 1, 'Falha do histórico não deixa print órfão.');

    assert.equal((await userApi(fixture.adminToken, fixture.exempt.id, { remote_work_detail_mode: 'exempt' })).status, 200);
    assert.equal((await api(fixture.exempt.token, '/mine')).body.data.requirement.reason, 'exempt');
    const originalPhotoCreate = RemotePhotoEvidence.create;
    try {
      RemotePhotoEvidence.create = (async () => { throw new Error('TEST: photo persistence unavailable'); }) as any;
      const failedPhoto = await fetch(`${base}/api/records/remote`, { method: 'POST', headers: { authorization: `Bearer ${fixture.exempt.token}` }, body: form });
      assert.equal(failedPhoto.status, 500);
      assert.equal(await runWithTenant(fixture.companyId, () => TimeRecord.count({ where: { user_id: fixture.exempt.id }, transaction: root })), 0, 'Falha na foto reverte a batida na mesma transação.');
    } finally { RemotePhotoEvidence.create = originalPhotoCreate; }
    const exemptPunch = await fetch(`${base}/api/records/remote`, { method: 'POST', headers: { authorization: `Bearer ${fixture.exempt.token}` }, body: form });
    const exemptBody = await exemptPunch.json() as any;
    assert.equal(exemptPunch.status, 201, JSON.stringify(exemptBody));
    assert.equal(exemptBody.remoteWorkSessionId, null);
    assert.equal(exemptBody.remoteWorkPlanSaved, false);
    assert.equal((await api(fixture.exempt.token, '/mine')).body.data.session, null);
    assert.equal((await userApi(fixture.exempt.token, fixture.exempt.id, { remote_work_detail_mode: 'required' })).status, 403);
    assert.equal((await userApi(other.adminToken, fixture.exempt.id, { remote_work_detail_mode: 'required' })).status, 404);
    assert.equal((await userApi(fixture.managerToken, fixture.exempt.id, { remote_work_detail_mode: 'required' })).status, 403);
    assert.equal((await userApi(fixture.adminToken, fixture.exempt.id, { remote_work_detail_mode: 'invalid' })).status, 400);

    const settings = { enabled: true, interval_minutes: 90, response_minutes: 20, max_check_ins: 2, retention_days: 60, default_details_required: false, desktop_notifications_enabled: false, reminder_minutes: 15 };
    assert.equal((await api(fixture.adminToken, '/policy', settings, 'PUT')).status, 200);
    assert.equal((await api(fixture.inherited.token, '/mine')).body.data.requirement.required, false);
    assert.equal((await userApi(fixture.adminToken, fixture.selected.id, { remote_work_detail_mode: 'required' })).status, 200);
    assert.equal((await api(fixture.selected.token, '/mine')).body.data.requirement.required, true);
    assert.equal((await api(fixture.employeeToken, '/mine')).body.data.session.id, session.id, 'Jornada aberta continua acompanhada após mudança do padrão.');
    const policyRead = (await api(fixture.employeeToken, '/policy')).body.data;
    assert.equal(policyRead.desktop_notifications_enabled, false);
    assert.equal(policyRead.reminder_minutes, 15);
    assert.equal((await api(fixture.adminToken, '/policy', { ...settings, reminder_minutes: 0 }, 'PUT')).status, 400);
    await runWithTenant(fixture.companyId, () => TimeRecord.create({ user_id: fixture.inherited.id, record_time: ago(30), record_type: 'entry', method: 'web', status: 'valid' }, { transaction: root }));
    assert.equal((await userApi(fixture.adminToken, fixture.inherited.id, { remote_work_detail_mode: 'required' })).status, 200);
    assert.equal((await api(fixture.inherited.token, '/mine')).body.data.session, null, 'Alterar exigência não cria cobrança retroativa para entrada anterior.');
    const createResponse = await fetch(`${base}/api/users`, { method: 'POST', headers: { authorization: `Bearer ${fixture.adminToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'TEST REMOTE API CREATED', cpf: String(Date.now() + fixtureIds.length).slice(-11), registration_number: `api-${randomUUID()}`, email: `api-${randomUUID()}@example.invalid`, password: 'TestOnly12345!', work_type: 'remote', remote_clock_in_enabled: true, remote_clock_in_justification: 'Home office de teste com dispensa de detalhamento.', remote_work_detail_mode: 'exempt' }) });
    const createdBody = await createResponse.json() as any;
    assert.equal(createResponse.status, 200, JSON.stringify(createdBody));
    fixtureIds.push(createdBody.data.id);
    assert.equal(createdBody.data.remote_clock_in_enabled, true);
    assert.equal(createdBody.data.remote_work_detail_mode, 'exempt');
    const teamUsers = await fetch(`${base}/api/users/team`, { headers: { authorization: `Bearer ${fixture.adminToken}` } });
    const teamUsersBody = await teamUsers.json() as any;
    assert.equal(teamUsersBody.data.find((user: any) => user.id === createdBody.data.id)?.remote_work_detail_mode, 'exempt');

    // The plan can fail independently after a point is durably recorded.
    const originalEventCreate = RemoteWorkEvent.create;
    try {
      RemoteWorkEvent.create = (async () => { throw new Error('TEST: plan journal unavailable'); }) as any;
      const selectedPunch = await fetch(`${base}/api/records/remote`, { method: 'POST', headers: { authorization: `Bearer ${fixture.selected.token}` }, body: form });
      const selectedBody = await selectedPunch.json() as any;
      assert.equal(selectedPunch.status, 201, JSON.stringify(selectedBody));
      assert(selectedBody.remoteWorkSessionId);
      assert.equal(selectedBody.remoteWorkPlanSaved, false);
    } finally { RemoteWorkEvent.create = originalEventCreate; }
    const selectedSession = (await api(fixture.selected.token, '/mine')).body.data.session;
    assert.equal(selectedSession.plan, null, 'Falha do histórico reverte apenas o planejamento.');
    assert.equal((await api(fixture.selected.token, `/${selectedSession.id}/content`, { action: 'plan', body: String(form.get('remote_work_plan')) })).status, 200);
    assert.equal((await api(fixture.adminToken, '/policy', { ...settings, enabled: false }, 'PUT')).status, 200);
    assert.equal((await api(fixture.selected.token, '/mine')).body.data.requirement.required, false);
    assert.equal((await api(fixture.selected.token, '/mine')).body.data.session.id, selectedSession.id);
    // Restore the company fixture without treating its preexisting test punches as retrospective.
    await runWithTenant(fixture.companyId, () => RemoteWorkPolicy.update({ enabled: true, enabled_since: new Date(`${today}T00:00:00-03:00`), default_details_required: true, requirements_changed_at: null }, { where: {}, transaction: root }));

    const originalPolicyFind = RemoteWorkPolicy.findOne;
    const originalSummarySync = AttendanceService.syncDailySummary;
    try {
      RemoteWorkPolicy.findOne = (async () => { throw new Error('TEST: evidence service unavailable'); }) as any;
      AttendanceService.syncDailySummary = async () => { throw new Error('TEST: summary temporarily unavailable'); };
      const deferred = await fetch(`${base}/api/records/remote`, { method: 'POST', headers: { authorization: `Bearer ${fixture.unmanagedToken}` }, body: form });
      const deferredBody = await deferred.json() as any;
      assert.equal(deferred.status, 201, JSON.stringify(deferredBody));
      assert.equal(deferredBody.remoteWorkSessionId, null);
      assert.equal(deferredBody.remoteWorkPlanSaved, false);
      assert.equal(deferredBody.summaryPending, true, 'Falha posterior no resumo não mascara o ponto salvo como erro 500.');
    } finally { RemoteWorkPolicy.findOne = originalPolicyFind; AttendanceService.syncDailySummary = originalSummarySync; }
    const recovered = await api(fixture.unmanagedToken, '/mine');
    assert(recovered.body.data.session, 'A consulta deve recuperar a jornada após falha temporária das evidências.');
    assert.equal((await api(fixture.unmanagedToken, `/${recovered.body.data.session.id}/content`, { action: 'plan', body: String(form.get('remote_work_plan')) })).status, 200);
    assert.equal(await runWithTenant(fixture.companyId, () => TimeRecord.count({ where: { user_id: fixture.unmanagedId }, transaction: root })), 1, 'Recuperar o planejamento não registra outra batida.');
    assert.equal((await api(fixture.managerToken, `/${recovered.body.data.session.id}/review`, { action: 'review', body: 'Tentativa de revisar pessoa fora da liderança.' })).status, 403);

    await runWithTenant(fixture.companyId, async () => {
      const existingPrints = await RemoteWorkAttachment.count({ where: { session_id: session.id }, transaction: root });
      for (let index = existingPrints; index < 30; index++) await RemoteWorkAttachment.create({ session_id: session.id, event_id: null, check_in_id: null, context_key: `fixture:${index}`, stage: 'plan', filename: `fixture-${index}.png`, mime_type: 'image/png', byte_size: print.length, sha256: 'f'.repeat(64), file_data: print }, { transaction: root });
    });
    const capped = await upload(fixture.employeeToken, `/${session.id}/check-ins/${session.check_ins[0].id}`, { activity: 'Participando de uma reunião com a equipe.', explanation: 'Estava em reunião e não consegui responder a tempo.' });
    assert.equal(capped.status, 409, JSON.stringify(capped.body));
    assert.match(capped.body.error, /30 prints/);
    await runWithTenant(fixture.companyId, async () => {
      await RemoteWorkSession.update({ retention_until: ago(1) }, { where: { id: session.id }, transaction: root });
      assert.equal(await purgeExpiredRemoteWorkSessions(new Date(), root), 1);
      assert.equal(await RemoteWorkCheckIn.count({ where: { session_id: session.id }, transaction: root }), 0);
      assert.equal(await RemoteWorkEvent.count({ where: { session_id: session.id }, transaction: root }), 0);
      assert.equal(await RemoteWorkAttachment.count({ where: { session_id: session.id }, transaction: root }), 0);
      assert.equal(await TimeRecord.count({ where: { user_id: fixture.employeeId }, transaction: root }), 4);
    });
    assert.equal((await fetch(`${base}/api/remote-work/${session.id}/attachments/${file.id}`, { headers: { authorization: `Bearer ${fixture.adminToken}` } })).status, 404);
    console.log(JSON.stringify({ companyId: fixture.companyId, checks: ['planejamento e entregas', 'resposta pontual e tardia com contexto', 'horário do servidor e imutabilidade', 'revisão e esclarecimento', 'isolamento de empresas e liderança', 'ponto preservado', 'regras por jornada', 'ponto remoto multipart integrado', 'retenção sem apagar ponto'], fixturesRolledBack: true }));
  }
} finally {
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  sequelize.transaction = originalTransaction as any;
  AuditService.log = originalAudit;
  for (const model of Object.values(sequelize.models)) for (const hook of hooks) model.removeHook(hook as any, hookName);
  await root.rollback();
  const dir = path.resolve('api/uploads/remote_photos');
  for (const filename of await fs.readdir(dir)) if (fixtureIds.some(id => filename.startsWith(`colaborador_${id}_`))) await fs.rm(path.join(dir, filename));
  const remaining = await sequelize.query('SELECT COUNT(*) AS total FROM users WHERE id IN (:ids)', { replacements: { ids: fixtureIds.length ? fixtureIds : [0] }, type: 'SELECT' as any }) as any;
  assert.equal(Number(remaining[0].total), 0);
  await sequelize.close();
  mock.timers.reset();
}
