import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { validateRemoteWorkPrint } from '../services/RemoteWorkAttachmentService.js';
const png = fs.readFileSync(new URL('../../../web/public/favicon_n3_4.png', import.meta.url));
const file = (buffer = png, mimetype = 'image/png', originalname = 'print.png') => ({ buffer, size: buffer.length, mimetype, originalname });
test('prints conferem assinatura real, tamanho, hash e nome seguro', () => {
  const result = validateRemoteWorkPrint(file(png, 'image/png', '../../atividade.exe'));
  assert.equal(result.filename, 'atividade.png');
  assert.equal(result.byte_size, png.length);
  assert.equal(result.sha256.length, 64);
  assert.deepEqual(result.buffer, png);
});
test('conteúdo disfarçado e tipo divergente são rejeitados', () => {
  for (const fake of [Buffer.from('<svg onload="alert(1)"></svg>'), Buffer.from('<html>not an image</html>'), png.subarray(0, 20)]) assert.throws(() => validateRemoteWorkPrint(file(fake)), /conteúdo/);
  assert.throws(() => validateRemoteWorkPrint(file(png, 'image/jpeg')), /conteúdo/);
});
test('prints vazios e maiores que cinco megabytes são rejeitados', () => {
  assert.throws(() => validateRemoteWorkPrint(file(Buffer.alloc(0))), /5 MB/);
  assert.throws(() => validateRemoteWorkPrint(file(Buffer.alloc(5 * 1024 * 1024 + 1))), /5 MB/);
});
