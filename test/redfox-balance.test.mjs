import { permitted } from './helpers/permit.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequest } from '../functions/api/redfox-balance.js';

const TOKEN = 'test-balance-token';
const KEY = 'test-only-redfox-key';
const READY = { BALANCE_TOKEN: TOKEN, ...permitted, REDFOX_API_KEY: KEY };
const POINTS = { totalAvailablePoints: 12.5, freeAvailablePoints: 2, paidAvailablePoints: 10.5 };

function headersOf(response) {
  return Object.fromEntries(response.headers);
}

async function call(env, init = {}) {
  const headers = new Headers(init.headers || {});
  headers.set('CF-Connecting-IP','192.0.2.1');
  if (init.bearer !== undefined && init.bearer !== null) {
    headers.set('Authorization', 'Bearer ' + init.bearer);
  }
  const request = new Request('https://example.com/api/redfox-balance', {
    method: init.method || 'GET',
    headers,
  });
  return onRequest({ request, env });
}

async function assertError(response, status, message) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), null);
  const body = await response.json();
  assert.equal(body.error, message);
  assert.equal(Object.keys(body).join(','), 'error');
}

test('未通过鉴权时一律 401，不暴露配置状态，也不请求上游', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', () => { throw new Error(); });
  const cases = [
    [{}, {}],
    [{}, { bearer: TOKEN }],
    [{ ...permitted, REDFOX_API_KEY: KEY }, { bearer: TOKEN }],
    [{ BALANCE_TOKEN: '  ', ...permitted, REDFOX_API_KEY: KEY }, { bearer: TOKEN }],
    [{ BALANCE_TOKEN: TOKEN }, {}],
    [{ BALANCE_TOKEN: TOKEN }, { bearer: 'wrong-token' }],
    [{ BALANCE_TOKEN: TOKEN, ...permitted, REDFOX_API_KEY: '  ' }, { bearer: 'wrong-token' }],
    [READY, {}],
    [READY, { bearer: 'wrong-token' }],
    [READY, { bearer: 'x' }],
    [READY, { headers: { Authorization: 'Basic ' + TOKEN } }],
    [READY, { headers: { Authorization: 'Bearer ' + TOKEN + ' extra' } }],
  ];
  for (const [env, init] of cases) {
    const response = await call(env, init);
    const text = await response.clone().text();
    await assertError(response, 401, '未授权。');
    assert.doesNotMatch(text, /test-only-redfox-key|wrong-token|test-balance-token|服务未就绪/);
  }
  assert.equal(mock.mock.callCount(), 0);
});

test('鉴权通过但缺少 REDFOX_API_KEY 时返回 503，且不请求上游', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', () => { throw new Error(); });
  for (const env of [
    { BALANCE_TOKEN: TOKEN },
    { BALANCE_TOKEN: TOKEN, ...permitted, REDFOX_API_KEY: '  ' },
  ]) {
    const response = await call(env, { bearer: TOKEN });
    await assertError(response, 503, '服务未就绪。');
  }
  assert.equal(mock.mock.callCount(), 0);
});

test('非 GET 请求返回 405，且不加 CORS 头、不请求上游', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', () => { throw new Error(); });
  for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
    const response = await call({}, { method });
    assert.equal(response.status, 405);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(headersOf(response)['access-control-allow-origin'], undefined);
  }
  assert.equal(mock.mock.callCount(), 0);
});

test('查询成功时只返回三个积分数和 checkedAt', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', async (target, options) => {
    const upstreamUrl = new URL(target);
    assert.equal(upstreamUrl.origin, 'https://redfox.hk');
    assert.equal(upstreamUrl.pathname, '/story/web/points/api-key/balance');
    assert.deepEqual([...upstreamUrl.searchParams.entries()], [['apiKey', KEY]]);
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'manual');
    assert.equal(options.headers.REDFOX_API_KEY, KEY);
    assert.equal(options.headers['X-API-KEY'], undefined);
    return Response.json({
      code: 2000,
      data: { ...POINTS, extra: 'ignore-me', message: 'should-not-leak' },
    });
  });
  const before = Date.now();
  const response = await call(READY, { bearer: TOKEN });
  const after = Date.now();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), null);
  const body = await response.json();
  assert.deepEqual(Object.keys(body).sort(), [
    'checkedAt', 'freeAvailablePoints', 'paidAvailablePoints', 'totalAvailablePoints',
  ]);
  assert.equal(body.totalAvailablePoints, 12.5);
  assert.equal(body.freeAvailablePoints, 2);
  assert.equal(body.paidAvailablePoints, 10.5);
  assert.match(body.checkedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  const checked = Date.parse(body.checkedAt);
  assert.ok(checked >= before - 1000 && checked <= after + 1000);
  assert.equal(mock.mock.callCount(), 1);
});

test('上游失败、业务码异常或重定向时返回 502，且不回显上游内容', async (t) => {
  const cases = [
    () => Response.json({ code: 3201, msg: '积分不足，请充值 KEY-LEAK' }, { status: 200 }),
    () => Response.json({ error: 'secret boom' }, { status: 500 }),
    () => new Response('REDFOX_API_KEY leaked', { status: 401 }),
    () => Response.redirect('https://example.org/elsewhere', 307),
  ];
  for (const factory of cases) {
    const mock = t.mock.method(globalThis, 'fetch', factory);
    const response = await call(READY, { bearer: TOKEN });
    const text = await response.text();
    const body = JSON.parse(text);
    assert.equal(response.status, 502);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(body.error, '暂时无法查询余额。');
    assert.equal(Object.keys(body).join(','), 'error');
    assert.doesNotMatch(text, /积分不足|请充值|KEY-LEAK|secret boom|REDFOX_API_KEY leaked|example\.org/i);
    mock.mock.restore();
  }
});

test('code 为 0、缺少 code、缺少字段或非数字时返回 502', async (t) => {
  const payloads = [
    { code: 0, data: POINTS },
    { data: POINTS },
    { code: 2000, data: { totalAvailablePoints: 12.5, freeAvailablePoints: 2 } },
    { code: 2000, data: { ...POINTS, paidAvailablePoints: '10.5' } },
    { code: 2000, data: { ...POINTS, freeAvailablePoints: null } },
    { code: 2000 },
  ];
  for (const payload of payloads) {
    const mock = t.mock.method(globalThis, 'fetch', () => Response.json(payload));
    const response = await call(READY, { bearer: TOKEN });
    await assertError(response, 502, '暂时无法查询余额。');
    mock.mock.restore();
  }
});

test('不跟随上游跳转，避免把密钥带到其他地址', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', async (_target, options) => {
    assert.equal(options.redirect, 'manual');
    return Response.redirect('https://example.org/elsewhere', 307);
  });
  const response = await call(READY, { bearer: TOKEN });
  assert.equal(response.status, 502);
  assert.equal(mock.mock.callCount(), 1);
  assert.equal(mock.mock.calls[0].arguments[1].redirect, 'manual');
});
