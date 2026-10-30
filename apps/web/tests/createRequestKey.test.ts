import assert from 'node:assert/strict';
import { test } from 'node:test';
import { z } from 'zod';
import { createRequestKey } from '../src/utils/createRequestKey';

test('chave de operação usa UUID nativo quando disponível', () => {
  const expected = crypto.randomUUID();
  assert.equal(createRequestKey({ randomUUID: () => expected, getRandomValues: crypto.getRandomValues.bind(crypto) }), expected);
});

test('acesso HTTP sem randomUUID continua produzindo chaves aceitas pela API', () => {
  const source = { getRandomValues: crypto.getRandomValues.bind(crypto) };
  const keys = Array.from({ length: 20 }, () => createRequestKey(source));
  assert.equal(new Set(keys).size, keys.length);
  for (const key of keys) assert(z.string().uuid().safeParse(key).success);
});
