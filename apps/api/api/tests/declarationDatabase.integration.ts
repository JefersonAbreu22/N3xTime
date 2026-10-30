import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { request } from 'node:http';
import { setImmediate } from 'node:timers/promises';
import dotenv from 'dotenv';
import jwt from 'jsonwebtoken';

dotenv.config({ quiet: true });
process.env.NODE_ENV = 'test';
process.env.DISABLE_TIME_RECORD_EMAIL = 'true';
const { sequelize } = await import('../config/database.js');
const { Company, User, WorkSchedule, Account, CompanyMembership, EmployeeRequest, AttendanceSummary, MonthlyClosing } = await import('../models/index.js');
const { getDateKey } = await import('../services/AttendanceCalculator.js');
const { runWithTenant } = await import('../tenancy/tenantContext.js');
const { AuditService } = await import('../services/AuditService.js');
const { AttendanceService } = await import('../services/AttendanceService.js');
const { getJwtSecret } = await import('../config/security.js');
const { default: app } = await import('../app.js');

// Exercise real authentication, streamed multipart, database writes and file
// downloads. Every database write is rolled back; only fictitious users are used.
const originalTransaction = sequelize.transaction.bind(sequelize);
const originalAudit = AuditService.log;
const root = await originalTransaction();
const hookName = `declaration-test-${randomUUID()}`;
const fixtureIds: number[] = [];
const files = new Set<string>();
const uploadedNames = new Set<string>();
const fixtures: Array<{ companyId: number; employeeId: number; adminToken: string; managerToken: string; employeeToken: string; dates: string[] }> = [];
const server = app.listen(0, '127.0.0.1');
await new Promise<void>(resolve => server.once('listening', resolve));
const address = server.address();
assert(address && typeof address !== 'string');
const base = `http://127.0.0.1:${address.port}`;
const hooks = ['beforeFind', 'beforeCount', 'beforeSave', 'beforeValidate', 'beforeUpsert', 'beforeBulkDestroy', 'beforeBulkUpdate'] as const;

try {
  for (const model of Object.values(sequelize.models)) for (const hook of hooks) {
    model.addHook(hook as any, hookName, (...args: any[]) => {
      const options = args[args.length - 1];
      options.transaction ??= root;
    });
  }
  sequelize.transaction = ((callback: any) => originalTransaction({ transaction: root }, callback)) as any;
  AuditService.log = async () => {};
  const companies = await Company.findAll({ where: { status: 'active' }, transaction: root, order: [['id', 'ASC']] });
  assert(companies.length >= 2);
  for (const company of companies) await runWithTenant(company.id, async () => {
    const suffix = randomUUID();
    const closedMonths = new Set((await MonthlyClosing.findAll({ where: { status: 'closed' }, attributes: ['period_month'], transaction: root })).map(row => row.period_month));
    let dates: string[] = [];
    for (let offset = 0; offset < 120 && !dates.length; offset++) {
      const now = new Date();
      const first = new Date(now.getFullYear(), now.getMonth() - offset, 1, 12);
      first.setDate(1 + ((8 - first.getDay()) % 7)); // First Monday.
      const candidates = [0, 1, 2].map(day => new Date(first.getFullYear(), first.getMonth(), first.getDate() + day, 12));
      if (candidates[2] < now && !closedMonths.has(getDateKey(first).slice(0, 7))) dates = candidates.map(getDateKey);
    }
    assert.equal(dates.length, 3, 'O teste requer uma competência aberta.');
    const schedule = await WorkSchedule.create({ name: `TEST DECLARATION ${suffix}`, type: 'fixed', entry_time: '08:00', exit_time: '17:00', lunch_duration: 60, work_days: [1, 2, 3, 4, 5] }, { transaction: root });
    const createIdentity = async (role: string, managerId?: number) => {
      const email = `${role}-${suffix}@example.invalid`;
      const user = await User.create({ name: `TEST DECLARATION ${role} ${suffix}`, cpf: String(Date.now()).slice(-11), registration_number: `${role}-${suffix}`, email,
        password_hash: 'TEST-ONLY-NO-LOGIN', role, work_type: 'presential', status: 'active', requires_time_tracking: true,
        schedule_id: schedule.id, hire_date: '2000-01-01', must_change_password: false, manager_id: managerId ?? null,
      }, { transaction: root });
      fixtureIds.push(user.id);
      const account = await Account.create({ name: user.name, email, password_hash: 'TEST-ONLY-NO-LOGIN' }, { transaction: root });
      const membership = await CompanyMembership.create({ account_id: account.id, company_id: company.id, user_id: user.id }, { transaction: root });
      return { user, token: jwt.sign({ id: user.id, role, companyId: company.id, accountId: account.id, membershipId: membership.id }, getJwtSecret(), { expiresIn: '10m', algorithm: 'HS256' }) };
    };
    const admin = await createIdentity('admin');
    const manager = await createIdentity('manager');
    const employee = await createIdentity('employee', manager.user.id);
    fixtures.push({ companyId: company.id, employeeId: employee.user.id, adminToken: admin.token, managerToken: manager.token, employeeToken: employee.token, dates });
  });

  const upload = async (token: string, endpoint: string, fields: Record<string, string>, withFile = true) => {
    const form = new FormData();
    let filename: string | undefined;
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    if (withFile) {
      filename = `declaration-${randomUUID()}.pdf`;
      uploadedNames.add(filename);
      form.set('attachment', new Blob(['%PDF-1.4\nTEST DECLARATION\n%%EOF'], { type: 'application/pdf' }), filename);
    }
    const encoded = new Response(form);
    const body = Buffer.from(await encoded.arrayBuffer());
    // Send in chunks on separate event-loop turns, like a real browser upload.
    const response = await new Promise<{ status: number; body: any }>((resolve, reject) => {
      const outgoing = request(`${base}${endpoint}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': encoded.headers.get('content-type')!, 'content-length': body.length } }, incoming => {
        const chunks: Buffer[] = [];
        incoming.on('data', chunk => chunks.push(chunk));
        incoming.on('end', () => resolve({ status: incoming.statusCode!, body: JSON.parse(Buffer.concat(chunks).toString()) }));
        incoming.on('error', reject);
      });
      outgoing.on('error', reject);
      outgoing.flushHeaders();
      void (async () => { for (let offset = 0; offset < body.length; offset += 64) { await setImmediate(); outgoing.write(body.subarray(offset, offset + 64)); } outgoing.end(); })().catch(reject);
    });
    if (response.status >= 400 && filename) {
      const stored = await fs.readdir(path.resolve('api/uploads/requests'));
      assert(!stored.some(name => name.endsWith(`-${filename}`)), 'Um envio rejeitado não deve deixar anexo órfão.');
    }
    return response;
  };
  const remember = (body: any) => {
    for (const item of Array.isArray(body.data) ? body.data : [body.data]) if (item?.attachment_url) files.add(path.resolve('api', item.attachment_url.slice(1)));
  };
  for (const fixture of fixtures) {
    const fields = { request_type: 'declaration', target_date: fixture.dates[0], absence_start_time: '08:00', absence_end_time: '10:00', reason: 'TESTE TRANSACIONAL - declaração' };
    const admin = await upload(fixture.adminToken, '/api/requests/assign-absence', { ...fields, user_id: String(fixture.employeeId) });
    remember(admin.body);
    assert.equal(admin.status, 201, JSON.stringify(admin.body));
    const assigned = admin.body.data[0];
    assert.equal(assigned.company_id, fixture.companyId);
    const employee = await upload(fixture.employeeToken, '/api/requests', { ...fields, target_date: fixture.dates[1] });
    remember(employee.body);
    assert.equal(employee.status, 201, JSON.stringify(employee.body));
    assert.equal(employee.body.data.status, 'pending');
    assert.equal(employee.body.data.company_id, fixture.companyId);
    const review = await fetch(`${base}/api/requests/${employee.body.data.id}/review`, { method: 'PATCH', headers: { authorization: `Bearer ${fixture.adminToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ status: 'approved' }) });
    assert.equal(review.status, 200, await review.text());
    for (const id of [assigned.id, employee.body.data.id]) for (const token of [fixture.adminToken, fixture.employeeToken]) {
      const download = await fetch(`${base}/api/files/requests/${id}/attachment`, { headers: { authorization: `Bearer ${token}` } });
      const content = await download.text();
      assert.equal(download.status, 200, content);
      assert.equal(content, '%PDF-1.4\nTEST DECLARATION\n%%EOF');
      assert.equal(download.headers.get('content-type'), 'application/pdf');
    }
    const summary = await runWithTenant(fixture.companyId, () => AttendanceSummary.findOne({ where: { user_id: fixture.employeeId, date: fields.target_date } }));
    assert.equal(summary?.required_minutes, 360);
    const other = fixtures.find(item => item.companyId !== fixture.companyId)!;
    const cross = await upload(other.adminToken, '/api/requests/assign-absence', { ...fields, user_id: String(fixture.employeeId) });
    assert.equal(cross.status, 404, JSON.stringify(cross.body));
    const crossDownload = await fetch(`${base}/api/files/requests/${assigned.id}/attachment`, { headers: { authorization: `Bearer ${other.adminToken}` } });
    assert.equal(crossDownload.status, 404);
    const duplicate = await upload(fixture.adminToken, '/api/requests/assign-absence', { ...fields, user_id: String(fixture.employeeId) });
    assert.equal(duplicate.status, 409);
    const missingFile = await upload(fixture.employeeToken, '/api/requests', fields, false);
    assert.equal(missingFile.status, 400);
    const invalidPeriod = await upload(fixture.adminToken, '/api/requests/assign-absence', { ...fields, user_id: String(fixture.employeeId), absence_end_time: '07:00' });
    assert.equal(invalidPeriod.status, 400);
    const sync = AttendanceService.syncDailySummary;
    try {
      AttendanceService.syncDailySummary = async () => { throw new Error('TEST: summary unavailable'); };
      const failed = await upload(fixture.adminToken, '/api/requests/assign-absence', { ...fields, target_date: fixture.dates[2], user_id: String(fixture.employeeId) });
      assert.equal(failed.status, 500);
    } finally { AttendanceService.syncDailySummary = sync; }
    const leftovers = await runWithTenant(fixture.companyId, () => EmployeeRequest.count({ where: { user_id: fixture.employeeId, target_date: fixture.dates[2] } }));
    assert.equal(leftovers, 0, 'Falha ao recalcular deve reverter a declaração, sem registro apontando para anexo removido.');
    const retry = await upload(fixture.managerToken, '/api/requests/assign-absence', { ...fields, target_date: fixture.dates[2], user_id: String(fixture.employeeId) });
    remember(retry.body);
    assert.equal(retry.status, 201, JSON.stringify(retry.body));
    console.log(JSON.stringify({ companyId: fixture.companyId, admin: admin.status, employee: employee.status, review: review.status, managerRetry: retry.status, downloads: 'admin + employee OK', crossCompany: 'blocked', rollbackOnError: 'OK' }));
  }
} finally {
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  // Include orphaned fixture attachments from failed or duplicate submissions.
  const requests = await sequelize.query('SELECT attachment_url FROM employee_requests WHERE user_id IN (:ids)', { replacements: { ids: fixtureIds.length ? fixtureIds : [0] }, transaction: root, type: 'SELECT' as any }) as any[];
  for (const item of requests) if (item.attachment_url) files.add(path.resolve('api', item.attachment_url.slice(1)));
  sequelize.transaction = originalTransaction as any;
  AuditService.log = originalAudit;
  for (const model of Object.values(sequelize.models)) for (const hook of hooks) model.removeHook(hook as any, hookName);
  await root.rollback();
  for (const filename of await fs.readdir(path.resolve('api/uploads/requests'))) {
    if ([...uploadedNames].some(name => filename.endsWith(`-${name}`))) files.add(path.resolve('api/uploads/requests', filename));
  }
  await Promise.all([...files].map(file => fs.rm(file, { force: true })));
  const remaining = await sequelize.query('SELECT COUNT(*) AS total FROM users WHERE id IN (:ids)', { replacements: { ids: fixtureIds.length ? fixtureIds : [0] }, type: 'SELECT' as any }) as any;
  assert.equal(Number(remaining[0].total), 0);
  await sequelize.close();
}
