// Turns clean rows into the few numbers an operations lead needs each morning,
// plus the things the page should point out on its own.

import { addDays } from './clean.js';

// Thresholds for "this service is getting worse". Comparing the latest 7 days
// with the 7 before means weekends line up with weekends, so the weekly traffic
// dip does not look like a change.
export const RULES = {
  window: 7,
  errorRate: { ratio: 1.5, minPoints: 0.2 }, // +50% relative AND +0.2 percentage points
  p95: { ratio: 1.25, minMs: 20 }, // +25% AND +20 ms on the median daily p95
  cost: { ratio: 1.2, minUsd: 20 }, // +20% AND +$20 over the window
};

const sum = (xs) => xs.reduce((a, b) => a + b, 0);

export function median(xs) {
  const v = xs.filter((x) => typeof x === 'number').sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

const round = (n, dp = 2) => (n === null || !Number.isFinite(n) ? null : Math.round(n * 10 ** dp) / 10 ** dp);

export function filterRecords(records, { service, from, to, q } = {}) {
  const needle = q ? q.trim().toLowerCase() : '';
  return records.filter(
    (r) =>
      (!service || r.service === service) &&
      (!from || r.date >= from) &&
      (!to || r.date <= to) &&
      (!needle || r.service.includes(needle) || (r.region || '').toLowerCase().includes(needle)),
  );
}

/** Aggregate a set of rows (any services, any days). */
function stats(rows) {
  const requests = sum(rows.map((r) => r.requests));
  const errors = sum(rows.map((r) => r.errors));
  const costRows = rows.filter((r) => r.cost_usd !== null);
  const cost = sum(costRows.map((r) => r.cost_usd));
  const costRequests = sum(costRows.map((r) => r.requests));
  return {
    days: new Set(rows.map((r) => r.date)).size,
    requests,
    errors,
    errorRate: requests ? errors / requests : null,
    cost: round(cost),
    costPer1k: costRequests ? round((cost / costRequests) * 1000, 4) : null,
    // p95s cannot be averaged into a true p95; the median of daily p95s is the
    // honest "typical day" figure.
    p95Median: median(rows.map((r) => r.p95_ms)),
    missingCostDays: rows.length - costRows.length,
    // Average spend per row (per service-day) that has a usable cost.
    costPerRow: costRows.length ? cost / costRows.length : null,
    rowsCount: rows.length,
  };
}

/**
 * Split the selected dates into the "current" window (latest N days) and the
 * "previous" window (the N days before). If fewer than 2N days are selected,
 * split what we have in half.
 */
export function splitWindows(dates, size = RULES.window) {
  const sorted = [...dates].sort();
  if (sorted.length < 2) return { current: sorted, previous: [] };
  const n = sorted.length >= size * 2 ? size : Math.floor(sorted.length / 2);
  return { current: sorted.slice(-n), previous: sorted.slice(-2 * n, -n) };
}

export function calendarDays(records, { from, to } = {}) {
  if (!records.length) return [];
  const first = records.reduce((m, r) => (r.date < m ? r.date : m), records[0].date);
  const last = records.reduce((m, r) => (r.date > m ? r.date : m), records[0].date);
  const start = from && from > first ? from : first;
  const end = to && to < last ? to : last;
  const days = [];
  for (let d = start; d <= end; d = addDays(d, 1)) days.push(d);
  return days;
}

function change(cur, prev) {
  if (cur === null || prev === null) return null;
  return { from: prev, to: cur, abs: cur - prev, pct: prev ? (cur - prev) / prev : null };
}

function detect(service, cur, prev) {
  const alerts = [];
  const { errorRate, p95, cost } = RULES;
  const pct = (x) => `${(x * 100).toFixed(2)}%`;

  if (cur.errorRate !== null && prev.errorRate) {
    const ratio = cur.errorRate / prev.errorRate;
    const pts = (cur.errorRate - prev.errorRate) * 100;
    if (ratio >= errorRate.ratio && pts >= errorRate.minPoints) {
      alerts.push({
        service,
        metric: 'error_rate',
        severity: ratio >= 2.5 ? 'high' : 'medium',
        message: `Error rate ${pct(cur.errorRate)}, up from ${pct(prev.errorRate)} (${ratio.toFixed(1)}×)`,
        from: prev.errorRate,
        to: cur.errorRate,
      });
    }
  }
  if (cur.p95Median !== null && prev.p95Median) {
    const ratio = cur.p95Median / prev.p95Median;
    if (ratio >= p95.ratio && cur.p95Median - prev.p95Median >= p95.minMs) {
      alerts.push({
        service,
        metric: 'p95',
        severity: ratio >= 2 ? 'high' : 'medium',
        message: `Typical p95 ${Math.round(cur.p95Median)} ms, up from ${Math.round(prev.p95Median)} ms (${ratio.toFixed(1)}×)`,
        from: prev.p95Median,
        to: cur.p95Median,
      });
    }
  }
  // Compare cost per day so a missing/invalid cost day does not look like a saving.
  const costDays = (s) => s.days - s.missingCostDays;
  if (costDays(cur) && costDays(prev)) {
    const c = cur.cost / costDays(cur);
    const p = prev.cost / costDays(prev);
    if (p && c / p >= cost.ratio && (c - p) * cur.days >= cost.minUsd) {
      alerts.push({
        service,
        metric: 'cost',
        severity: 'medium',
        message: `Spend $${c.toFixed(2)}/day, up from $${p.toFixed(2)}/day (+${(((c - p) / p) * 100).toFixed(0)}%)`,
        from: p,
        to: c,
      });
    }
  }
  return alerts;
}

/**
 * @param {object[]} records clean rows
 * @param {{service?:string, from?:string, to?:string, q?:string}} filters
 */
export function summarize(records, filters = {}) {
  const rows = filterRecords(records, filters);
  // Windows are built from calendar days, not from days that happen to have
  // rows, so a missing day stays a gap instead of shifting the window.
  const dates = calendarDays(records, filters);
  const { current, previous } = splitWindows(dates);
  const inCur = new Set(current);
  const inPrev = new Set(previous);

  const services = [...new Set(rows.map((r) => r.service))].sort();
  const perService = services.map((service) => {
    const mine = rows.filter((r) => r.service === service);
    const cur = stats(mine.filter((r) => inCur.has(r.date)));
    const prev = stats(mine.filter((r) => inPrev.has(r.date)));
    // Like-for-like spend: average daily cost x window length, so a missing or
    // invalid day is filled with that service's own average for the window.
    cur.costLike = cur.costPerRow === null ? null : round(cur.costPerRow * current.length);
    prev.costLike = prev.costPerRow === null ? null : round(prev.costPerRow * previous.length);
    const alerts = previous.length ? detect(service, cur, prev) : [];
    return {
      service,
      region: mine[0]?.region ?? null,
      total: stats(mine),
      current: cur,
      previous: prev,
      change: {
        errorRate: change(cur.errorRate, prev.errorRate),
        p95Median: change(cur.p95Median, prev.p95Median),
        cost: change(cur.costLike, prev.costLike),
      },
      status: alerts.some((a) => a.severity === 'high') ? 'critical' : alerts.length ? 'watch' : 'ok',
      alerts,
      daily: mine.map((r) => ({
        date: r.date,
        requests: r.requests,
        errors: r.errors,
        errorRate: r.requests ? r.errors / r.requests : null,
        p95_ms: r.p95_ms,
        cost_usd: r.cost_usd,
      })),
    };
  });

  const order = { critical: 0, watch: 1, ok: 2 };
  perService.sort((a, b) => order[a.status] - order[b.status] || (b.current.errors ?? 0) - (a.current.errors ?? 0));

  const cur = stats(rows.filter((r) => inCur.has(r.date)));
  const prev = stats(rows.filter((r) => inPrev.has(r.date)));
  const alerts = perService.flatMap((s) => s.alerts).sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'high' ? -1 : 1));

  // Spend compared like-for-like: each service's average daily cost times the
  // window length. With no gaps this equals the plain sum; with a missing or
  // invalid day it stops the gap from looking like a saving (or a spike).
  const likeForLike = (side, windowDays) => (windowDays ? round(sum(perService.map((s) => s[side].costLike ?? 0))) : null);
  const costCur = likeForLike('current', current.length);
  const costPrev = likeForLike('previous', previous.length);
  const gapRows = cur.missingCostDays + prev.missingCostDays +
    (current.length + previous.length) * perService.length - (cur.rowsCount + prev.rowsCount);
  const avgDailyCost = current.length ? costCur / current.length : null;

  return {
    filters,
    range: { from: dates[0] ?? null, to: dates.at(-1) ?? null, days: dates.length },
    windows: {
      current: current.length ? { from: current[0], to: current.at(-1), days: current.length } : null,
      previous: previous.length ? { from: previous[0], to: previous.at(-1), days: previous.length } : null,
    },
    kpis: {
      attention: {
        count: perService.filter((s) => s.status !== 'ok').length,
        services: perService.filter((s) => s.status !== 'ok').map((s) => s.service),
        of: perService.length,
      },
      errorRate: { current: cur.errorRate, previous: prev.errorRate, failed: cur.errors, change: change(cur.errorRate, prev.errorRate) },
      cost: {
        current: costCur,
        previous: costPrev,
        change: previous.length ? change(costCur, costPrev) : null,
        monthlyRunRate: avgDailyCost === null ? null : round(avgDailyCost * 30),
        // Service-days in the two windows with no usable cost (missing row or bad value).
        estimatedRows: gapRows,
        // Which service moved spend the most, so the number is actionable.
        biggestMover: (() => {
          const movers = perService
            .map((s) => ({
              service: s.service,
              delta: round(((s.current.costPerRow ?? 0) - (s.previous.costPerRow ?? 0)) * current.length),
            }))
            .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
          return previous.length && movers[0] ? movers[0] : null;
        })(),
      },
    },
    alerts,
    services: perService,
  };
}

export { addDays };
