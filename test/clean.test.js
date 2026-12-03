import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanRecords } from '../src/clean.js';

const row = (over = {}) => ({
  date: '2026-10-01', service: 'auth-api', region: 'ap-south-1',
  requests: 1000, errors: 10, p95_ms: 90, cost_usd: 20, ...over,
});
const types = (issues) => issues.map((i) => i.type);

test('a clean row passes through unchanged with no notes', () => {
  const { records, issues } = cleanRecords([row()]);
  assert.deepEqual(records, [row()]);
  assert.deepEqual(issues, []);
});

test('exact duplicates are dropped and reported', () => {
  const { records, issues } = cleanRecords([row(), row()]);
  assert.equal(records.length, 1);
  assert.deepEqual(types(issues), ['duplicate_row']);
  assert.equal(issues[0].row, 2);
});

test('mis-cased name that collides with a real row is quarantined, real row kept', () => {
  // Mirrors the export: "Payments-API" on a day that already has payments-api.
  const real = row({ service: 'payments-api', requests: 95398 });
  const odd = row({ service: 'Payments-API', requests: 588035 });
  for (const input of [[real, odd], [odd, real]]) {
    const { records, issues } = cleanRecords(input);
    assert.equal(records.length, 1);
    assert.equal(records[0].requests, 95398, 'keeps the correctly named row regardless of order');
    assert.ok(types(issues).includes('conflicting_row'));
    assert.ok(!types(issues).includes('service_name_normalised'), 'no rename note for a row we threw away');
  }
});

test('mis-cased name with no collision is normalised and kept', () => {
  const { records, issues } = cleanRecords([row({ service: '  Auth-API ' })]);
  assert.equal(records[0].service, 'auth-api');
  assert.deepEqual(types(issues), ['service_name_normalised']);
});

test('negative cost is nulled, not sign-flipped; row still counts for traffic', () => {
  const { records, issues } = cleanRecords([row({ cost_usd: -130.28 })]);
  assert.equal(records[0].cost_usd, null);
  assert.equal(records[0].requests, 1000);
  assert.deepEqual(types(issues), ['negative_cost']);
});

test('missing p95 is kept as null and reported', () => {
  const { records, issues } = cleanRecords([row({ p95_ms: null })]);
  assert.equal(records[0].p95_ms, null);
  assert.deepEqual(types(issues), ['missing_p95']);
});

test('impossible rows are dropped with a reason', () => {
  const { records, issues } = cleanRecords([
    row({ date: '2026-02-30' }),
    row({ requests: -5 }),
    row({ errors: 2000 }),
    row({ service: '' }),
    null,
  ]);
  assert.equal(records.length, 0);
  assert.deepEqual(types(issues).sort(), ['errors_exceed_requests', 'invalid_counts', 'invalid_date', 'malformed_row', 'missing_service']);
});

test('rows are sorted and missing days are reported, not invented', () => {
  const { records, issues } = cleanRecords([
    row({ date: '2026-10-03' }),
    row({ date: '2026-10-01' }),
  ]);
  assert.deepEqual(records.map((r) => r.date), ['2026-10-01', '2026-10-03']);
  const gap = issues.find((i) => i.type === 'missing_day');
  assert.equal(gap.date, '2026-10-02');
  assert.ok(types(issues).includes('out_of_order'));
});

test('rejects input that is not an array', () => {
  assert.throws(() => cleanRecords({}), /array/);
});
