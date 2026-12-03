import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleanRecords } from '../src/clean.js';
import { summarize, splitWindows, median, filterRecords } from '../src/analyze.js';

const raw = JSON.parse(readFileSync(new URL('../data/service-usage.json', import.meta.url), 'utf8'));
const { records, issues } = cleanRecords(raw);

test('the real export: what the cleaner finds', () => {
  const t = issues.map((i) => i.type).sort();
  assert.deepEqual(t, [
    'conflicting_row', // "Payments-API" carrying web-gateway-sized numbers on 10-19
    'duplicate_row', // payments-api 10-12 twice
    'missing_day', // web-gateway 10-19 (its row is the mislabelled one)
    'missing_p95', 'missing_p95', // media-resize 10-05, auth-api 10-15
    'negative_cost', // search 10-09
    'out_of_order', // ledger 10-25 listed after 10-26 rows
  ]);
  assert.equal(raw.length, 241);
  assert.equal(records.length, 239); // 30 days x 8 services, minus the one gap
});

test('search is flagged as getting worse, and nothing else is', () => {
  const s = summarize(records);
  assert.deepEqual(s.windows.current, { from: '2026-10-24', to: '2026-10-30', days: 7 });
  assert.deepEqual(s.windows.previous, { from: '2026-10-17', to: '2026-10-23', days: 7 });
  assert.deepEqual(s.kpis.attention.services, ['search']);
  assert.deepEqual(s.alerts.map((a) => `${a.service}:${a.metric}:${a.severity}`), ['search:error_rate:high', 'search:p95:high']);
  // reports is always slow (~1 s p95) but steady: slow is not the same as worse.
  assert.equal(s.services.find((x) => x.service === 'reports').status, 'ok');
});

test('KPI numbers match a hand calculation', () => {
  const s = summarize(records);
  const cur = records.filter((r) => r.date >= '2026-10-24');
  const errors = cur.reduce((a, r) => a + r.errors, 0);
  const requests = cur.reduce((a, r) => a + r.requests, 0);
  assert.equal(s.kpis.errorRate.failed, errors);
  assert.equal(s.kpis.errorRate.current, errors / requests);
  // No gaps in the current window, so spend is the plain sum.
  assert.equal(s.kpis.cost.current, Math.round(cur.reduce((a, r) => a + r.cost_usd, 0) * 100) / 100);
});

test('a missing day does not shift windows or look like a saving', () => {
  const s = summarize(records, { service: 'web-gateway' });
  assert.deepEqual(s.windows.previous, { from: '2026-10-17', to: '2026-10-23', days: 7 });
  const prevRows = records.filter((r) => r.service === 'web-gateway' && r.date >= '2026-10-17' && r.date <= '2026-10-23');
  assert.equal(prevRows.length, 6);
  const avg = prevRows.reduce((a, r) => a + r.cost_usd, 0) / 6;
  assert.equal(s.kpis.cost.previous, Math.round(avg * 7 * 100) / 100);
  assert.equal(s.kpis.cost.estimatedRows, 1);
  assert.equal(s.services[0].status, 'ok');
  // Raw sums would show +23% for web-gateway; like-for-like it is about +5%.
  assert.ok(s.services[0].change.cost.pct < 0.1, `got ${s.services[0].change.cost.pct}`);
});

test('filters: service, date range and search', () => {
  assert.equal(filterRecords(records, { service: 'ledger' }).length, 30);
  assert.equal(filterRecords(records, { from: '2026-10-01', to: '2026-10-07' }).length, 56);
  assert.deepEqual([...new Set(filterRecords(records, { q: 'EU-' }).map((r) => r.service))], ['reports']);
  assert.deepEqual([...new Set(filterRecords(records, { q: 'pay' }).map((r) => r.service))], ['payments-api']);
});

test('short ranges split in half; one day has nothing to compare', () => {
  assert.deepEqual(splitWindows(['a', 'b', 'c', 'd', 'e']), { current: ['d', 'e'], previous: ['b', 'c'] });
  const one = summarize(records, { from: '2026-10-05', to: '2026-10-05' });
  assert.equal(one.windows.previous, null);
  assert.deepEqual(one.alerts, []);
});

test('median ignores nulls', () => {
  assert.equal(median([3, null, 1, 2]), 2);
  assert.equal(median([null]), null);
});
