import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_REPORT_PERIOD_DAYS, ReportPeriodValidationError, resolveReportPeriod } from '../utils/reportPeriod.js';

const now = new Date(2026, 10, 26, 12, 0, 0);

test('rejects malformed, normalized and out-of-range report dates', () => {
  for (const value of ['0202-07-01', '1902-07-01', '1920-07-01', '2026-02-30', 'invalid']) {
    assert.throws(() => resolveReportPeriod(value, '2026-11-26', now), ReportPeriodValidationError);
  }
});

test('rejects reversed periods and periods longer than the configured maximum', () => {
  assert.throws(() => resolveReportPeriod('2026-11-27', '2026-11-26', now), ReportPeriodValidationError);
  assert.throws(() => resolveReportPeriod('2025-11-25', '2026-11-26', now), ReportPeriodValidationError);
});

test('accepts an inclusive period at the configured limit', () => {
  const period = resolveReportPeriod('2025-11-26', '2026-11-26', now);
  assert.equal(MAX_REPORT_PERIOD_DAYS, 366);
  assert.equal(period.start.getFullYear(), 2025);
  assert.equal(period.end.getFullYear(), 2026);
});
