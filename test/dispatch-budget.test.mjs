import test from 'node:test';
import assert from 'node:assert/strict';
import { mediaDeadline, redfoxClient } from '../budget/client.mjs';
import { budgetDB, day, path } from './helpers/budget-d1.mjs';

function setup(t) {
  const now = Date.parse(day + 'T12:00:00+08:00');
  t.mock.timers.enable({ apis: ['Date'], now });
  const store = budgetDB(), db = store.db;
  db.exec("UPDATE rf_price SET receipt_field='fee', receipt_scale=100");
  db.exec('CREATE TABLE media_guard(k TEXT PRIMARY KEY, exp INTEGER NOT NULL);' +
    'CREATE TABLE media_quality(day INTEGER,site TEXT,kind TEXT,n INTEGER,ms INTEGER,PRIMARY KEY(day,site,kind));' +
    'CREATE TABLE media_window(slot INTEGER,site TEXT,route TEXT,n INTEGER,ok INTEGER,ms INTEGER,slow INTEGER,priced INTEGER,micros INTEGER,PRIMARY KEY(slot,site,route));');
  const local = { prepare(sql) { return { bind(...args) { return {
    first: async () => db.prepare(sql).get(...args), run: async () => db.prepare(sql).run(...args),
  }; } }; } };
  const request = new Request('https://alljiexi.pages.dev/api/parse', { headers: { 'cf-connecting-ip': '192.0.2.1' } });
  const env = { PARSE_DB: local, REDFOX_NETWORK_SECRET: 'fixture', REDFOX_SHARED_BUDGET: '1',
    REDFOX_BUDGET_DB: store, REDFOX_RECEIPT_FIELD: 'fee' };
  function send(id, clock) {
    return redfoxClient(request, env, 'bilibili', id, null, clock)('https://redfox.hk' + path, {
      method: 'POST', body: JSON.stringify({ url: id }),
    });
  }
  return { send, db, now };
}

test('a paid response is consumed once and still updates the ledger, quality and pricing metrics', async t => {
  const { db, send } = setup(t);
  const response = Response.json({ code: 2000, fee: 0.01, data: { ok: true } });
  const read = t.mock.method(response, 'text');
  const clone = t.mock.method(response, 'clone', () => { throw Error('unexpected clone'); });
  const mock = t.mock.method(globalThis, 'fetch', async () => response);
  const result = await send('one');
  const [url, init] = mock.mock.calls[0].arguments;
  assert.equal(url, 'https://redfox.hk' + path);
  assert.equal(init.redirect, 'manual');
  assert.ok(init.signal);
  assert.deepEqual((await result.json()).data, { ok: true });
  assert.equal(read.mock.callCount(), 1);
  assert.equal(clone.mock.callCount(), 0);
  assert.deepEqual({ ...db.prepare('SELECT estimated,actual,upstream_http FROM rf_attempt').get() },
    { estimated: 2, actual: 1, upstream_http: 200 });
  assert.deepEqual({ ...db.prepare('SELECT n,ok,priced,micros FROM media_window').get() },
    { n: 1, ok: 1, priced: 1, micros: 10000 });
  assert.equal(db.prepare("SELECT n FROM media_quality WHERE kind='redfox'").get().n, 1);
});

test('Retry-After survives the paid path and blocks new permits during the cooldown', async t => {
  const { db, send, now } = setup(t);
  const mock = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ fee: 0 }, { status: 429, headers: { 'Retry-After': '95' } }));
  await assert.rejects(send('first'), { protectedStatus: 429 });
  await assert.rejects(send('different'), { protectedStatus: 429, retryAt: now + 95000 });
  assert.equal(mock.mock.callCount(), 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM rf_attempt').get().n, 1);
  assert.equal(db.prepare("SELECT n FROM media_quality WHERE kind='backoff'").get().n, 1);
  t.mock.timers.tick(95000);
  mock.mock.mockImplementation(async () => Response.json({ code: 2000, fee: 0 }));
  assert.equal((await send('different')).status, 200);
  assert.equal(mock.mock.callCount(), 2);
});

test('expired clocks do not reserve permits and redirects cannot be treated as successful media', async t => {
  const { db, send } = setup(t);
  const mock = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ code: 2000, fee: 0 }, { status: 302, headers: { location: 'https://other.example/' } }));
  await assert.rejects(send('expired', mediaDeadline(0)), { protectedStatus: 502 });
  assert.equal(mock.mock.callCount(), 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM rf_attempt').get().n, 0);
  await assert.rejects(send('redirect'), { protectedStatus: 502 });
  assert.equal(mock.mock.callCount(), 1);
  assert.equal(db.prepare('SELECT upstream_http FROM rf_attempt').get().upstream_http, 302);
});
