// Small HTTP API + static file server. No dependencies: Node's built-in http.
//
//   GET /api/health
//   GET /api/services                       -> service list (for the filter)
//   GET /api/records?service&from&to&q      -> cleaned daily rows
//   GET /api/summary?service&from&to&q      -> KPIs, alerts, per-service stats
//   GET /api/quality                        -> what we changed in the data and why
//   GET /                                   -> the dashboard page

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cleanRecords } from './clean.js';
import { filterRecords, summarize, RULES } from './analyze.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const DEFAULT_DATA = path.join(ROOT, 'data', 'service-usage.json');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function loadData(file = DEFAULT_DATA) {
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  return { rawCount: raw.length, ...cleanRecords(raw) };
}

class BadRequest extends Error {}

// "2026-02-30" matches the pattern but is not a day; JS would roll it to 2 Mar.
function isRealDate(v) {
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

function parseFilters(params, services) {
  const f = {};
  const service = params.get('service');
  if (service) {
    const s = service.trim().toLowerCase();
    if (!services.includes(s)) throw new BadRequest(`Unknown service "${service}"`);
    f.service = s;
  }
  for (const key of ['from', 'to']) {
    const v = params.get(key);
    if (v) {
      if (!DATE_RE.test(v)) throw new BadRequest(`"${key}" must be YYYY-MM-DD`);
      if (!isRealDate(v)) throw new BadRequest(`"${key}" is not a real date`);
      f[key] = v;
    }
  }
  if (f.from && f.to && f.from > f.to) throw new BadRequest('"from" is after "to"');
  const q = params.get('q');
  if (q && q.trim()) f.q = q.trim().slice(0, 100);
  return f;
}

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}

/**
 * The request handler on its own, so the same code runs under `npm start`
 * (wrapped in http.createServer below) and as a Vercel serverless function
 * (api/index.js), which passes in Node-style req/res objects.
 */
export function createHandler(data = loadData()) {
  const services = [...new Set(data.records.map((r) => r.service))].sort();
  const regionOf = Object.fromEntries(data.records.map((r) => [r.service, r.region]));
  const dates = data.records.map((r) => r.date);
  const dataRange = { from: dates[0] ?? null, to: dates.at(-1) ?? null };

  return async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });

      switch (url.pathname) {
        case '/api/health':
          return send(res, 200, { ok: true, records: data.records.length });
        case '/api/services':
          return send(res, 200, { services: services.map((s) => ({ service: s, region: regionOf[s] })), range: dataRange });
        case '/api/records': {
          const f = parseFilters(url.searchParams, services);
          const records = filterRecords(data.records, f);
          return send(res, 200, { filters: f, count: records.length, records });
        }
        case '/api/summary': {
          const f = parseFilters(url.searchParams, services);
          return send(res, 200, { ...summarize(data.records, f), rules: RULES, dataRange });
        }
        case '/api/quality': {
          const counts = {};
          for (const i of data.issues) counts[i.type] = (counts[i.type] ?? 0) + 1;
          return send(res, 200, { sourceRows: data.rawCount, usableRows: data.records.length, counts, issues: data.issues });
        }
      }

      if (url.pathname.startsWith('/api/')) return send(res, 404, { error: 'Not found' });

      // Static files. Resolve inside PUBLIC only.
      const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
      const file = path.resolve(PUBLIC, rel);
      if (!file.startsWith(PUBLIC + path.sep)) return send(res, 404, 'Not found', 'text/plain');
      try {
        const body = await readFile(file);
        return send(res, 200, body, TYPES[path.extname(file)] ?? 'application/octet-stream');
      } catch {
        return send(res, 404, 'Not found', 'text/plain');
      }
    } catch (err) {
      if (err instanceof BadRequest) return send(res, 400, { error: err.message });
      console.error(err);
      return send(res, 500, { error: 'Internal error' });
    }
  };
}

export function createApp(data = loadData()) {
  return http.createServer(createHandler(data));
}

// Run directly: `node src/server.js` (or `npm start`).
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const port = Number(process.env.PORT) || 3000;
  const data = loadData(process.env.DATA_FILE || DEFAULT_DATA);
  createApp(data).listen(port, () => {
    console.log(`Loaded ${data.records.length} usable rows from ${data.rawCount} (${data.issues.length} data notes).`);
    console.log(`Dashboard: http://localhost:${port}`);
  });
}
