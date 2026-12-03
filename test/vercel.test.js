import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import handler from '../api/index.js';

// Vercel calls the default export with Node-style (req, res). Mount it the same
// way and check the API answers exactly as it does under `npm start`.
test('the Vercel entry point serves the API', async () => {
  assert.equal(typeof handler, 'function');
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const sum = await (await fetch(`${base}/api/summary`)).json();
    assert.deepEqual(sum.kpis.attention.services, ['search']);
    assert.equal((await fetch(`${base}/api/summary?from=2026-02-30`)).status, 400);
  } finally {
    server.close();
  }
});

test('vercel.json sends /api/* to the function and serves public/ statically', () => {
  const cfg = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  assert.equal(cfg.outputDirectory, 'public');
  assert.deepEqual(cfg.rewrites, [{ source: '/api/(.*)', destination: '/api/index' }]);
  assert.match(cfg.functions['api/index.js'].includeFiles, /data/);
});
