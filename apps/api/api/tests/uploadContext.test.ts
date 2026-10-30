import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { request } from 'node:http';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import express, { type ErrorRequestHandler } from 'express';
import { requestAttachmentUpload } from '../middlewares/requestAttachmentUpload.js';
import { remotePhotoUpload } from '../middlewares/remotePhotoUpload.js';
import { tenantDumpUpload } from '../middlewares/tenantDumpUpload.js';
import { getTenantContext, runWithTenant } from '../tenancy/tenantContext.js';

const uploads = [
  { name: 'solicitações e ausências', middleware: requestAttachmentUpload, field: 'attachment', mime: 'application/pdf', extension: 'pdf' },
  { name: 'foto do ponto remoto', middleware: remotePhotoUpload, field: 'foto', mime: 'image/jpeg', extension: 'jpg' },
  { name: 'importação SQL', middleware: tenantDumpUpload, field: 'dump', mime: 'application/sql', extension: 'sql' },
];

for (const config of uploads) test(`${config.name}: multipart preserva contexto em sucesso e erro`, { timeout: 10_000 }, async () => {
  const app = express();
  app.use(express.json());
  const files: string[] = [];
  const ready = new Map<number, () => void>();
  app.use(async (req, _res, next) => {
    // A autenticação consulta o banco antes de iniciar o contexto da empresa.
    await setImmediate();
    const companyId = Number(req.headers['x-test-company']);
    const continueRequest = () => {
      next();
      ready.get(companyId)?.();
    };
    if (companyId === 0) continueRequest();
    else runWithTenant(companyId, continueRequest);
  });
  app.post('/upload', config.middleware, (req, res) => {
    if (req.file?.path) files.push(req.file.path);
    res.json({ tenant: getTenantContext(), reason: req.body.reason, file: req.file?.originalname, bytes: req.file?.size });
  });
  const handleError: ErrorRequestHandler = (error, _req, res, _next) => {
    res.status(error.statusCode ?? 500).json({ tenant: getTenantContext() });
  };
  app.use(handleError);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');

  const upload = async (companyId: number, withFile = false, field = config.field, mime = config.mime, extension = config.extension) => {
    const form = new FormData();
    form.set('reason', `Ausência da empresa ${companyId}`);
    if (withFile) form.set(field, new Blob(['teste'], { type: mime }), `anexo-${companyId}.${extension}`);
    const encoded = new Response(form);
    const body = Buffer.from(await encoded.arrayBuffer());
    const middlewareReady = new Promise<void>((resolve) => ready.set(companyId, resolve));
    const response = new Promise<{ status: number; body: any }>((resolve, reject) => {
      const outgoing = request(`http://127.0.0.1:${address.port}/upload`, {
        method: 'POST', headers: {
          'x-test-company': String(companyId),
          'content-type': encoded.headers.get('content-type')!,
          'content-length': body.length,
        },
      }, (incoming) => {
        const chunks: Buffer[] = [];
        incoming.on('data', (chunk) => chunks.push(chunk));
        incoming.on('end', () => resolve({ status: incoming.statusCode!, body: JSON.parse(Buffer.concat(chunks).toString()) }));
        incoming.on('error', reject);
      });
      outgoing.on('error', reject);
      outgoing.flushHeaders();
      // Entrega o corpo depois que o middleware começou a ler o stream.
      void middlewareReady.then(() => outgoing.end(body));
    });
    return response;
  };

  try {
    const responses = await Promise.all([
      upload(1), upload(2), upload(3, true), upload(4, true), upload(5, true, 'campo_incorreto'), upload(0, true),
    ]);
    for (const [index, response] of responses.entries()) {
      assert.equal(response.status, index === 4 ? 400 : 200);
      assert.deepEqual(response.body.tenant, index === 5 ? undefined : { companyId: index + 1, bypass: false });
      if (index < 4) assert.equal(response.body.reason, `Ausência da empresa ${index + 1}`);
      if (index === 2 || index === 3 || index === 5) {
        assert.equal(response.body.file, `anexo-${index === 5 ? 0 : index + 1}.${config.extension}`);
        assert.equal(response.body.bytes, 5);
      }
    }
    const invalid = await upload(6, true, config.field, 'text/plain', 'txt');
    assert.equal(invalid.status, config.field === 'dump' ? 200 : 400);
    assert.deepEqual(invalid.body.tenant, { companyId: 6, bypass: false });
    assert.equal(invalid.body.file, undefined);

    const json = await fetch(`http://127.0.0.1:${address.port}/upload`, {
      method: 'POST',
      headers: { 'x-test-company': '7', 'content-type': 'application/json' },
      body: JSON.stringify({ reason: 'Ajuste sem anexo' }),
    });
    assert.equal(json.status, 200);
    const jsonBody = await json.json();
    assert.deepEqual(jsonBody.tenant, { companyId: 7, bypass: false });
    assert.equal(jsonBody.reason, 'Ajuste sem anexo');
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await Promise.all(files.map((file) => fs.rm(file, { force: true })));
  }
});
