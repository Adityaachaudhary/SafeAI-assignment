// Dashboard front end. Plain JS, no build step. Talks only to our own /api.

const $ = (sel) => document.querySelector(sel);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k !== null && k !== undefined) n.append(k.nodeType ? k : String(k));
  return n;
};
// replaceChildren, but skipping null/false so optional parts don't print "null".
const fill = (node, ...kids) => node.replaceChildren(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false && k !== ''));
const SVGNS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}) => {
  const n = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
};

// ---------- formatting ----------
const fmtInt = (n) => (n === null || n === undefined ? '—' : Math.round(n).toLocaleString('en-US'));
const fmtCompact = (n) => (n === null ? '—' : Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n));
const fmtPct = (r, dp = 2) => (r === null || r === undefined ? '—' : `${(r * 100).toFixed(dp)}%`);
const fmtMs = (n) => (n === null || n === undefined ? '—' : `${Math.round(n)} ms`);
const fmtUsd = (n, dp = 0) =>
  n === null || n === undefined ? '—' : n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: dp, minimumFractionDigits: dp });
const fmtDate = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const fmtDay = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

/** Change badge. For every metric on this page, "up" is bad. */
function delta(change, kind) {
  if (!change || change.from === null || change.to === null) return el('span', { class: 'delta flat' }, 'no prior period');
  let text;
  if (kind === 'pp') {
    const pts = (change.abs * 100).toFixed(2);
    text = pts === '0.00' || pts === '-0.00' ? '0.00 pts' : `${change.abs > 0 ? '+' : ''}${pts} pts`;
  }
  else if (change.pct === null) text = 'n/a';
  else text = `${change.pct >= 0 ? '+' : ''}${(change.pct * 100).toFixed(0)}%`;
  const rel = change.from ? Math.abs(change.abs / change.from) : 0;
  const cls = rel < 0.05 ? 'flat' : change.abs > 0 ? 'bad' : 'good';
  const arrow = cls === 'flat' ? '→' : change.abs > 0 ? '▲' : '▼';
  return el('span', { class: `delta ${cls}`, title: 'vs previous period' }, `${arrow} ${text}`);
}

// ---------- state <-> URL ----------
const state = { service: '', from: '', to: '', q: '' };
function readUrl() {
  const p = new URLSearchParams(location.search);
  for (const k of Object.keys(state)) state[k] = p.get(k) ?? '';
}
function writeUrl() {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(state)) if (v) p.set(k, v);
  history.replaceState(null, '', p.toString() ? `?${p}` : location.pathname);
}
function syncInputs() {
  $('#f-service').value = state.service;
  $('#f-from').value = state.from;
  $('#f-to').value = state.to;
  $('#f-q').value = state.q;
}

async function api(path) {
  const res = await fetch(path);
  const body = await res.json();
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body;
}

// ---------- rendering ----------
function renderAlerts(sum) {
  const box = $('#attention');
  const ul = $('#alerts');
  ul.replaceChildren();
  box.classList.toggle('clear', sum.alerts.length === 0 && sum.services.length > 0);
  box.classList.toggle('empty', sum.services.length === 0);
  if (!sum.services.length) {
    ul.append(el('li', {}, 'No data matches these filters — nothing to assess. Try Reset.'));
    return;
  }
  if (!sum.windows.previous) {
    ul.append(el('li', {}, 'Pick at least two days to compare periods.'));
    return;
  }
  if (!sum.alerts.length) {
    ul.append(el('li', {}, el('span', { class: 'status ok' }, 'All clear'), ' — nothing got meaningfully worse in this view.'));
    return;
  }
  // One line per service, worst first (the API already sorts by status).
  for (const s of sum.services.filter((x) => x.alerts.length)) {
    const critical = s.status === 'critical';
    ul.append(
      el('li', {},
        el('button', { type: 'button', onclick: () => setFilter({ service: s.service }), title: `Show ${s.service} only` },
          el('span', { class: `status ${critical ? 'critical' : 'watch'}` }, critical ? 'Critical' : 'Watch'),
          el('span', { class: 'svc' }, s.service),
          el('span', {}, s.alerts.map((a) => a.message).join(' · ')),
        ),
      ),
    );
  }
}

function windowPhrase(sum) {
  const w = sum.windows;
  if (!w.current) return '';
  const cur = `${fmtDate(w.current.from)}–${fmtDate(w.current.to)}`;
  return w.previous ? `${cur} vs ${fmtDate(w.previous.from)}–${fmtDate(w.previous.to)}` : cur;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function renderKpis(sum) {
  const k = sum.kpis;
  const days = sum.windows.current?.days ?? 0;

  if (!sum.services.length) {
    // Nothing matches: say so instead of showing zeros that look like real readings.
    const empty = (title) => [el('h3', {}, title), el('div', { class: 'big' }, '—'), el('p', {}, 'No data matches these filters.')];
    fill($('#kpi-attention'), ...empty('Services needing attention'));
    fill($('#kpi-errors'), ...empty('Error rate'));
    fill($('#kpi-cost'), ...empty('Spend'));
    return;
  }

  fill($('#kpi-attention'),
    el('h3', {}, 'Services needing attention'),
    el('div', { class: 'big' }, `${k.attention.count}`, el('span', { style: 'font-size:1rem;font-weight:400;color:var(--text-secondary)' }, ` of ${k.attention.of}`)),
    el('p', {}, k.attention.count ? k.attention.services.join(', ') : 'Nothing got meaningfully worse.'),
  );

  fill($('#kpi-errors'),
    el('h3', {}, `Error rate, last ${plural(days, 'day')}`),
    el('div', { class: 'big' }, fmtPct(k.errorRate.current)),
    k.errorRate.previous === null
      ? el('p', {}, 'No earlier period to compare with')
      : el('p', {}, delta(k.errorRate.change, 'pp'), ` (was ${fmtPct(k.errorRate.previous)})`),
    el('p', {}, `${fmtInt(k.errorRate.failed)} failed requests`),
  );

  const mover = k.cost.biggestMover;
  fill($('#kpi-cost'),
    el('h3', {}, `Spend, last ${plural(days, 'day')}`),
    el('div', { class: 'big' }, fmtUsd(k.cost.current)),
    k.cost.previous === null
      ? el('p', {}, 'No earlier period to compare with')
      : el('p', {}, delta(k.cost.change), ` (was ${fmtUsd(k.cost.previous)})`),
    el('p', {}, `30-day run-rate ${fmtUsd(k.cost.monthlyRunRate)}`,
      mover && sum.services.length > 1 && Math.abs(mover.delta) >= 1 ? ` · biggest change: ${mover.service} ${mover.delta > 0 ? '+' : '−'}${fmtUsd(Math.abs(mover.delta))}` : ''),
    k.cost.estimatedRows
      ? el('p', { title: 'Missing or invalid cost rows are filled with that service’s average daily cost in the same window' },
          `Includes ${k.cost.estimatedRows} estimated service-day${k.cost.estimatedRows > 1 ? 's' : ''} (see Data notes)`)
      : null,
  );
}

function sparkline(daily, from, to) {
  const W = 120, H = 28, P = 3;
  const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: 'spark', 'aria-hidden': 'true' });
  const days = dayList(from, to);
  const byDate = new Map(daily.map((d) => [d.date, d.errorRate]));
  const vals = days.map((d) => byDate.get(d) ?? null);
  const max = Math.max(...vals.filter((v) => v !== null), 0.0001);
  const x = (i) => P + (i / Math.max(days.length - 1, 1)) * (W - 2 * P);
  const y = (v) => H - P - (v / max) * (H - 2 * P);
  s.append(svg('path', { d: pathFor(vals, x, y), class: 'line', 'stroke-width': 1.5 }));
  return s;
}

function renderTable(sum) {
  const tbody = $('#services tbody');
  tbody.replaceChildren();
  $('#table-hint').textContent = sum.windows.current
    ? `Last ${plural(sum.windows.current.days, 'day')} (${windowPhrase(sum)}). Click a row to focus it.`
    : '';
  if (!sum.services.length) {
    tbody.append(el('tr', {}, el('td', { colspan: 7 }, 'No services match these filters.')));
    return;
  }
  for (const s of sum.services) {
    const label = { critical: 'Critical', watch: 'Watch', ok: 'OK' }[s.status];
    const tr = el('tr', {
      class: s.service === state.service ? 'selected' : '',
      tabindex: 0,
      onclick: () => setFilter({ service: s.service === state.service ? '' : s.service }),
      onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); tr.click(); } },
    },
      el('td', {}, el('span', { class: `status ${s.status}` }, label)),
      el('td', {}, el('span', { class: 'svc-name' }, s.service), el('span', { class: 'sub2' }, s.region ?? '')),
      el('td', { class: 'num' }, fmtCompact(s.current.requests)),
      el('td', { class: 'num' }, fmtPct(s.current.errorRate), el('span', { class: 'sub2' }, delta(s.change.errorRate, 'pp'))),
      el('td', { class: 'num' }, fmtMs(s.current.p95Median), el('span', { class: 'sub2' }, delta(s.change.p95Median))),
      el('td', { class: 'num', title: s.current.missingCostDays ? 'Includes an estimated day (see Data notes)' : '' },
        fmtUsd(s.current.costLike), el('span', { class: 'sub2' }, delta(s.change.cost))),
      el('td', { title: 'Daily error rate across the selected range' }, sparkline(s.daily, sum.range.from, sum.range.to)),
    );
    tbody.append(tr);
  }
}

// ---------- line chart (one series, one axis, crosshair tooltip) ----------
function dayList(from, to) {
  const out = [];
  if (!from || !to) return out;
  for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

function pathFor(vals, x, y) {
  let d = '';
  let pen = false;
  vals.forEach((v, i) => {
    if (v === null) { pen = false; return; }
    d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
    pen = true;
  });
  return d;
}

function niceMax(v) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((m) => m >= v);
}

/**
 * points: [{date, value, note?}] for every calendar day (value null = no data)
 */
function lineChart(fig, { title, unit, points, format, window: win, emptyText }) {
  fill(fig, el('figcaption', {}, title, ' ', el('span', {}, unit)));
  if (emptyText || !points.some((p) => p.value !== null)) {
    fig.append(el('div', { class: 'empty' }, emptyText || 'No data for this selection.'));
    return;
  }
  const W = 360, H = 170, L = 46, R = 8, T = 14, B = 22;
  const vals = points.map((p) => p.value);
  const max = niceMax(Math.max(...vals.filter((v) => v !== null)));
  const x = (i) => L + (i / Math.max(points.length - 1, 1)) * (W - L - R);
  const y = (v) => T + (1 - v / max) * (H - T - B);
  const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${title} by day` });

  // Shade the "current" comparison window so the KPI period is visible.
  if (win) {
    const i0 = points.findIndex((p) => p.date === win.from);
    const i1 = points.findIndex((p) => p.date === win.to);
    if (i0 >= 0 && i1 >= 0) {
      const half = (W - L - R) / Math.max(points.length - 1, 1) / 2;
      s.append(svg('rect', { class: 'window-band', x: Math.max(L, x(i0) - half), y: T, width: Math.min(x(i1) + half, W - R) - Math.max(L, x(i0) - half), height: H - T - B }));
      const t = svg('text', { class: 'window-label', x: Math.min(x(i1) + half, W - R) - 2, y: T - 3, 'text-anchor': 'end' });
      t.textContent = `last ${plural(win.days, 'day')}`;
      s.append(t);
    }
  }

  const axis = svg('g', { class: 'axis' });
  for (let k = 0; k <= 4; k++) {
    const v = (max / 4) * k;
    axis.append(svg('line', { class: k ? 'gridline' : 'baseline', x1: L, x2: W - R, y1: y(v), y2: y(v) }));
    const t = svg('text', { x: L - 6, y: y(v) + 3, 'text-anchor': 'end' });
    t.textContent = format(v, true);
    axis.append(t);
  }
  // Date ticks anchored on the latest day (the one people care about), stepping back.
  const step = Math.max(1, Math.ceil(points.length / 6));
  const last = points.length - 1;
  points.forEach((p, i) => {
    if ((last - i) % step) return;
    const t = svg('text', { x: x(i), y: H - 6, 'text-anchor': i === 0 ? 'start' : i === points.length - 1 ? 'end' : 'middle' });
    t.textContent = fmtDate(p.date);
    axis.append(t);
  });
  s.append(axis);
  s.append(svg('path', { class: 'line', d: pathFor(vals, x, y) }));

  // Mark gaps so a missing day is visible, not silently bridged.
  points.forEach((p, i) => {
    if (p.value === null) {
      const t = svg('text', { class: 'gap-mark', x: x(i), y: H - B - 4, 'text-anchor': 'middle' });
      t.textContent = '×';
      s.append(t);
    }
  });

  const cross = svg('line', { class: 'cross', y1: T, y2: H - B, visibility: 'hidden' });
  const dot = svg('circle', { class: 'dot', r: 4.5, visibility: 'hidden' });
  const hit = svg('rect', { x: L, y: 0, width: W - L - R, height: H, fill: 'transparent' });
  s.append(cross, dot, hit);

  const tip = $('#tooltip');
  hit.addEventListener('mousemove', (e) => {
    const box = s.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    const i = Math.max(0, Math.min(points.length - 1, Math.round(((px - L) / (W - L - R)) * (points.length - 1))));
    const p = points[i];
    cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i)); cross.setAttribute('visibility', 'visible');
    if (p.value !== null) {
      dot.setAttribute('cx', x(i)); dot.setAttribute('cy', y(p.value)); dot.setAttribute('visibility', 'visible');
    } else dot.setAttribute('visibility', 'hidden');
    fill(tip, el('strong', {}, fmtDay(p.date)), p.value === null ? 'No data' : format(p.value), p.note ? el('div', {}, p.note) : null);
    tip.hidden = false;
    const tx = Math.min(e.clientX + 14, window.innerWidth - tip.offsetWidth - 8);
    tip.style.left = `${tx}px`;
    tip.style.top = `${e.clientY - tip.offsetHeight - 10}px`;
  });
  hit.addEventListener('mouseleave', () => {
    tip.hidden = true; cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden');
  });
  fig.append(s);
}

function renderCharts(sum) {
  const days = dayList(sum.range.from, sum.range.to);
  const single = sum.services.length === 1 ? sum.services[0] : null;
  const scope = single ? single.service : sum.services.length === 0 ? 'no services' : `all ${sum.services.length} services in view`;
  $('#trend-hint').textContent = `Showing ${scope}. Shaded = the period the numbers above use. × = no usable data.`;

  // Aggregate per day across the services in view.
  const agg = new Map(days.map((d) => [d, { requests: 0, errors: 0, cost: 0, costRows: 0, rows: 0, p95: null }]));
  for (const s of sum.services) {
    for (const r of s.daily) {
      const a = agg.get(r.date);
      if (!a) continue;
      a.requests += r.requests; a.errors += r.errors; a.rows += 1;
      if (r.cost_usd !== null) { a.cost += r.cost_usd; a.costRows += 1; }
      if (single) a.p95 = r.p95_ms;
    }
  }
  const n = sum.services.length;
  const noteFor = (a, costOnly) => {
    const missing = n - (costOnly ? a.costRows : a.rows);
    return missing > 0 && a.rows > 0 ? `${missing} service${missing > 1 ? 's' : ''} missing this day` : '';
  };
  const win = sum.windows.current;

  lineChart($('#chart-errors'), {
    title: 'Error rate', unit: '(errors ÷ requests)', window: win,
    points: days.map((d) => { const a = agg.get(d); return { date: d, value: a.requests ? a.errors / a.requests : null, note: a.requests ? `${fmtInt(a.errors)} errors / ${fmtInt(a.requests)} requests. ${noteFor(a)}` : '' }; }),
    format: (v, axis) => (axis ? `${+(v * 100).toFixed(2)}%` : fmtPct(v)),
  });
  lineChart($('#chart-p95'), {
    title: 'p95 latency', unit: '(ms)', window: win,
    emptyText: single ? null : 'Pick one service to see its p95 — percentiles from different services cannot be averaged together.',
    points: days.map((d) => ({ date: d, value: agg.get(d).p95 })),
    format: (v) => fmtMs(v),
  });
  lineChart($('#chart-cost'), {
    title: 'Spend', unit: '(USD per day)', window: win,
    points: days.map((d) => { const a = agg.get(d); return { date: d, value: a.costRows ? a.cost : null, note: noteFor(a, true) }; }),
    format: (v, axis) => fmtUsd(v, axis ? 0 : 2),
  });
}

const SEV_LABEL = { error: 'Excluded', warning: 'Adjusted', info: 'Note' };
function renderQuality(q) {
  $('#quality-summary').textContent =
    `${q.sourceRows} rows in the file → ${q.usableRows} used. Every change we made to the data is listed here; nothing is dropped silently.`;
  const ul = $('#quality');
  ul.replaceChildren();
  const order = { error: 0, warning: 1, info: 2 };
  for (const i of [...q.issues].sort((a, b) => order[a.severity] - order[b.severity])) {
    const where = [i.row ? `entry #${i.row} in the file` : null, i.date, i.service].filter(Boolean).join(' · ');
    ul.append(
      el('li', {},
        el('span', { class: 'sev' }, SEV_LABEL[i.severity] ?? i.severity),
        el('span', {}, where ? el('strong', {}, `${where}: `) : null, i.message, ' ', el('span', { class: 'act' }, `→ ${i.action}`)),
      ),
    );
  }
}

function renderMethod(rules) {
  $('#method').textContent =
    `How "needs attention" is decided: the latest ${rules.window} days are compared with the ${rules.window} before ` +
    `(same weekdays, so weekend dips cancel out). A service is flagged when its error rate rises ≥${rules.errorRate.ratio}× and by ≥${rules.errorRate.minPoints} points, ` +
    `its typical (median daily) p95 rises ≥${Math.round((rules.p95.ratio - 1) * 100)}% and by ≥${rules.p95.minMs} ms, ` +
    `or its spend per day rises ≥${Math.round((rules.cost.ratio - 1) * 100)}%. 2.5× (errors) or 2× (latency) makes it critical.`;
}

// ---------- load ----------
let loadSeq = 0;
async function load() {
  const seq = ++loadSeq;
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(state)) if (v) p.set(k, v);
  try {
    const sum = await api(`/api/summary?${p}`);
    if (seq !== loadSeq) return; // a newer request already won
    $('#error').hidden = true;
    $('#subtitle').textContent = sum.range.from
      ? `${fmtDate(sum.range.from)} – ${fmtDate(sum.range.to)} ${sum.range.to.slice(0, 4)} · comparing ${windowPhrase(sum)}`
      : 'No data in this range';
    renderAlerts(sum);
    renderKpis(sum);
    renderTable(sum);
    renderCharts(sum);
    renderMethod(sum.rules);
  } catch (err) {
    if (seq !== loadSeq) return;
    $('#error').textContent = `${err.message}. Adjust the filters or press Reset.`;
    $('#error').hidden = false;
  }
}

/**
 * Clean filters that came from the URL or the date pickers before asking the
 * API, so a bad link or an inverted range never leaves the page blank.
 * Returns a note for anything we had to change.
 */
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// "2026-02-30" fits the pattern but is not a day.
function isRealDate(v) {
  if (!DATE_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}
function sanitize(services) {
  const notes = [];
  if (state.service && !services.includes(state.service.toLowerCase())) {
    notes.push(`Unknown service "${state.service}" ignored`);
    state.service = '';
  } else state.service = state.service.toLowerCase();
  for (const k of ['from', 'to']) {
    if (state[k] && !isRealDate(state[k])) { notes.push(`Invalid ${k} date "${state[k]}" ignored`); state[k] = ''; }
  }
  if (state.from && state.to && state.from > state.to) {
    [state.from, state.to] = [state.to, state.from];
    notes.push('From was after To, so the dates were swapped');
  }
  return notes;
}

// Keep the two date pickers from crossing each other.
function linkDatePickers(range) {
  $('#f-from').max = state.to || range.to;
  $('#f-to').min = state.from || range.from;
}

function setFilter(patch) {
  Object.assign(state, patch);
  syncInputs();
  writeUrl();
  load();
}

function showNote(text) {
  const n = $('#notice');
  n.textContent = text;
  n.hidden = false;
  clearTimeout(showNote.t);
  showNote.t = setTimeout(() => { n.hidden = true; }, 8000);
}

async function init() {
  readUrl();
  const [svc, quality] = await Promise.all([api('/api/services'), api('/api/quality')]);
  const sel = $('#f-service');
  for (const s of svc.services) sel.append(el('option', { value: s.service }, s.service));
  for (const id of ['#f-from', '#f-to']) { $(id).min = svc.range.from; $(id).max = svc.range.to; }
  const known = svc.services.map((s) => s.service);
  const notes = sanitize(known);
  syncInputs();
  writeUrl();
  linkDatePickers(svc.range);
  renderQuality(quality);

  const onDates = (patch) => {
    Object.assign(state, patch);
    const swapped = sanitize(known);
    linkDatePickers(svc.range);
    setFilter({});
    if (swapped.length) showNote(swapped.join('. '));
  };
  sel.addEventListener('change', () => setFilter({ service: sel.value }));
  $('#f-from').addEventListener('change', (e) => onDates({ from: e.target.value }));
  $('#f-to').addEventListener('change', (e) => onDates({ to: e.target.value }));
  let t;
  $('#f-q').addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => setFilter({ q: e.target.value.trim() }), 200); });
  $('#f-reset').addEventListener('click', () => { setFilter({ service: '', from: '', to: '', q: '' }); linkDatePickers(svc.range); });
  await load();
  if (notes.length) showNote(`${notes.join('. ')}.`);
}

init().catch((err) => {
  $('#error').textContent = `Could not load the dashboard: ${err.message}`;
  $('#error').hidden = false;
});
