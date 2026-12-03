import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeReportDate, validateReportPeriod } from '../src/utils/reportPeriod.js';

const now = new Date(2026, 10, 26, 12, 0, 0);

test('normalizes invalid report URL dates to the safe fallback', () => {
  for (const value of ['0202-07-01', '1902-07-01', '1920-07-01', '2026-02-30']) {
    assert.equal(normalizeReportDate(value, '2026-11-26', now), '2026-11-26');
  }
});

test('validates ordering and maximum report range', () => {
  assert.match(validateReportPeriod('2026-11-27', '2026-11-26', now) ?? '', /inicial/);
  assert.match(validateReportPeriod('2025-11-25', '2026-11-26', now) ?? '', /366/);
  assert.equal(validateReportPeriod('2025-11-26', '2026-11-26', now), null);
});
