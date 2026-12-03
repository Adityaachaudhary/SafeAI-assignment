import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';

let server;
let base;
before(async () => {
  server = createApp();
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const get = async (path) => {
  const res = await fetch(base + path);
  const type = res.headers.get('content-type');
  return { status: res.status, body: type.includes('json') ? await res.json() : await res.text() };
};

test('GET /api/services lists the 8 services and the data range', async () => {
  const { status, body } = await get('/api/services');
  assert.equal(status, 200);
  assert.equal(body.services.length, 8);
  assert.deepEqual(body.range, { from: '2026-10-01', to: '2026-10-30' });
});

test('GET /api/summary honours filters', async () => {
  const { status, body } = await get('/api/summary?service=SEARCH&from=2026-10-10&to=2026-10-30');
  assert.equal(status, 200);
  assert.equal(body.services.length, 1);
  assert.equal(body.services[0].service, 'search');
  assert.equal(body.range.from, '2026-10-10');
  assert.equal(body.kpis.attention.count, 1);
});

test('GET /api/records returns cleaned rows', async () => {
  const { body } = await get('/api/records?service=payments-api&from=2026-10-12&to=2026-10-12');
  assert.equal(body.count, 1, 'duplicate row is gone');
});

test('bad input gets a 400 with a reason', async () => {
  for (const q of ['service=nope', 'from=10/01/2026', 'from=2026-10-20&to=2026-10-01']) {
    const { status, body } = await get(`/api/summary?${q}`);
    assert.equal(status, 400, q);
    assert.ok(body.error);
  }
});

test('GET /api/quality explains every change', async () => {
  const { body } = await get('/api/quality');
  assert.equal(body.sourceRows, 241);
  assert.equal(body.usableRows, 239);
  assert.equal(body.counts.missing_p95, 2);
});

test('serves the page, and nothing outside public/', async () => {
  const page = await get('/');
  assert.equal(page.status, 200);
  assert.match(page.body, /Service health/);
  assert.equal((await get('/..%2Fpackage.json')).status, 404);
  assert.equal((await get('/api/unknown')).status, 404);
});
