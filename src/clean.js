// Turns the raw usage export into rows we can trust, and records every change
// we made so the page can show it. Nothing is silently dropped: every row we
// drop or alter produces an entry in `issues`.

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidDate(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function isCount(n) {
  return Number.isInteger(n) && n >= 0;
}

function sameRow(a, b) {
  return (
    a.date === b.date &&
    a.service === b.service &&
    a.region === b.region &&
    a.requests === b.requests &&
    a.errors === b.errors &&
    a.p95_ms === b.p95_ms &&
    a.cost_usd === b.cost_usd
  );
}

export function addDays(dateStr, n) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * @param {unknown} raw parsed JSON from the export
 * @returns {{ records: object[], issues: object[] }}
 */
export function cleanRecords(raw) {
  if (!Array.isArray(raw)) throw new Error('Usage data must be a JSON array');

  const issues = [];
  const note = (severity, type, row, src, message, action) =>
    issues.push({
      severity, // 'error' = row dropped, 'warning' = value changed/ignored, 'info' = cosmetic
      type,
      row, // 1-based position in the source file's array
      date: src?.date ?? null,
      service: typeof src?.service === 'string' ? src.service : null,
      message,
      action,
    });

  // Pass 1: validate and normalise each row on its own.
  const candidates = [];
  raw.forEach((src, i) => {
    const row = i + 1;
    if (!src || typeof src !== 'object') {
      note('error', 'malformed_row', row, null, 'Row is not an object', 'dropped');
      return;
    }
    if (typeof src.service !== 'string' || !src.service.trim()) {
      note('error', 'missing_service', row, src, 'Row has no service name', 'dropped');
      return;
    }
    if (!isValidDate(src.date)) {
      note('error', 'invalid_date', row, src, `Invalid date "${src.date}"`, 'dropped');
      return;
    }
    if (!isCount(src.requests) || !isCount(src.errors)) {
      note('error', 'invalid_counts', row, src, 'requests/errors are not non-negative integers', 'dropped');
      return;
    }
    if (src.errors > src.requests) {
      note('error', 'errors_exceed_requests', row, src, `errors (${src.errors}) > requests (${src.requests})`, 'dropped');
      return;
    }

    const service = src.service.trim().toLowerCase();
    const renamed = service !== src.service;

    let p95 = src.p95_ms;
    if (p95 === null || p95 === undefined) {
      note('warning', 'missing_p95', row, src, 'p95_ms is missing', 'excluded from latency figures; requests/errors/cost still counted');
      p95 = null;
    } else if (typeof p95 !== 'number' || !Number.isFinite(p95) || p95 <= 0) {
      note('warning', 'invalid_p95', row, src, `p95_ms is ${JSON.stringify(p95)}`, 'excluded from latency figures');
      p95 = null;
    }

    let cost = src.cost_usd;
    if (typeof cost !== 'number' || !Number.isFinite(cost)) {
      note('warning', 'invalid_cost', row, src, `cost_usd is ${JSON.stringify(cost)}`, 'excluded from cost figures');
      cost = null;
    } else if (cost < 0) {
      note('warning', 'negative_cost', row, src, `cost_usd is negative (${cost}); a daily cost cannot be below zero`, 'excluded from cost figures (not sign-flipped: we would be guessing)');
      cost = null;
    }

    candidates.push({
      row,
      renamed,
      src,
      rec: {
        date: src.date,
        service,
        region: typeof src.region === 'string' ? src.region.trim() : null,
        requests: src.requests,
        errors: src.errors,
        p95_ms: p95,
        cost_usd: cost,
      },
    });
  });

  // Pass 2: one row per (date, service).
  const byKey = new Map();
  for (const c of candidates) {
    const key = `${c.rec.date}|${c.rec.service}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, c);
      continue;
    }
    if (sameRow(existing.rec, c.rec)) {
      note('warning', 'duplicate_row', c.row, c.src, `Exact duplicate of row ${existing.row}`, 'dropped duplicate');
      continue;
    }
    // Two different rows claim the same service and day. If one of them only
    // matched after we normalised its name, it is the suspicious one: keep the
    // row whose name was already correct. Otherwise keep the first.
    const [keep, drop] = existing.renamed && !c.renamed ? [c, existing] : [existing, c];
    byKey.set(key, keep);
    note(
      'error',
      'conflicting_row',
      drop.row,
      drop.src,
      `Conflicts with row ${keep.row} for ${keep.rec.service} on ${keep.rec.date} ` +
        `(${drop.rec.requests.toLocaleString('en-US')} vs ${keep.rec.requests.toLocaleString('en-US')} requests). ` +
        'Likely mislabelled.',
      `quarantined; kept row ${keep.row}`,
    );
  }

  for (const c of byKey.values()) {
    if (c.renamed) {
      note('info', 'service_name_normalised', c.row, c.src, `Service name "${c.src.service}" normalised to "${c.rec.service}"`, 'renamed');
    }
  }

  const records = [...byKey.values()]
    .map((c) => c.rec)
    .sort((a, b) => (a.date === b.date ? a.service.localeCompare(b.service) : a.date < b.date ? -1 : 1));

  // Pass 3: gaps. Every service should report every day in the file's range.
  if (records.length) {
    const first = records[0].date;
    const last = records[records.length - 1].date;
    const have = new Set(records.map((r) => `${r.date}|${r.service}`));
    const services = [...new Set(records.map((r) => r.service))].sort();
    for (let d = first; d <= last; d = addDays(d, 1)) {
      for (const s of services) {
        if (!have.has(`${d}|${s}`)) {
          note('warning', 'missing_day', null, { date: d, service: s }, `No usable row for ${s} on ${d}`, 'day left empty (not interpolated)');
        }
      }
    }
  }

  // Out-of-order rows are harmless once sorted, but worth saying once.
  let outOfOrder = 0;
  for (let i = 1; i < raw.length; i++) {
    if (raw[i]?.date && raw[i - 1]?.date && raw[i].date < raw[i - 1].date) outOfOrder++;
  }
  if (outOfOrder) {
    note('info', 'out_of_order', null, null, `${outOfOrder} row(s) appear out of date order in the file`, 'sorted by date');
  }

  return { records, issues };
}
