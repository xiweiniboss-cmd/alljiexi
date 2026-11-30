import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequest } from '../functions/api/redfox-balance.js';

const TOKEN = 'test-balance-token';
const KEY = 'test-only-redfox-key';
const READY = { BALANCE_TOKEN: TOKEN, REDFOX_API_KEY: KEY };

function headersOf(response) {
  return Object.fromEntries(response.headers);
}

async function call(env, init = {}) {
  const headers = new Headers(init.headers || {});
  if (init.bearer !== undefined && init.bearer !== null) {
    headers.set('Authorization', 'Bearer ' + init.bearer);
  }
  const request = new Request('https://example.com/api/redfox-balance', {
    method: init.method || 'GET',
    headers,
  });
  return onRequest({ request, env });
}

test('任一密钥未配置时返回 503，且不请求上游', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', () => { throw new Error(); });
  for (const env of [
    {},
    { BALANCE_TOKEN: TOKEN },
    { REDFOX_API_KEY: KEY },
    { BALANCE_TOKEN: '  ', REDFOX_API_KEY: KEY },
    { BALANCE_TOKEN: TOKEN, REDFOX_API_KEY: '  ' },
  ]) {
    const response = await call(env, { bearer: TOKEN });
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), null);
    const body = await response.json();
    assert.equal(body.error, '服务未就绪。');
    assert.equal(Object.keys(body).join(','), 'error');
  }
  assert.equal(mock.mock.callCount(), 0);
});

test('缺少或错误的令牌返回 401，且不请求上游', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', () => { throw new Error(); });
  for (const init of [{}, { bearer: 'wrong-token' }, { bearer: 'x' }, { headers: { Authorization: 'Basic ' + TOKEN } }]) {
    const response = await call(READY, init);
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), null);
    const body = await response.json();
    assert.equal(body.error, '未授权。');
    assert.doesNotMatch(JSON.stringify(body), /test-only-redfox-key|wrong-token|test-balance-token/);
  }
  assert.equal(mock.mock.callCount(), 0);
});

test('非 GET 请求返回 405，且不加 CORS 头、不请求上游', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', () => { throw new Error(); });
  for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
    const response = await call(READY, { method, bearer: TOKEN });
    assert.equal(response.status, 405);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(headersOf(response)['access-control-allow-origin'], undefined);
  }
  assert.equal(mock.mock.callCount(), 0);
});

test('查询成功时只返回三个积分数和 checkedAt', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', async (target, options) => {
    assert.equal(target, 'https://redfox.hk/story/web/points/api-key/balance');
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'manual');
    assert.equal(options.headers.REDFOX_API_KEY, KEY);
    assert.equal(options.headers['X-API-KEY'], undefined);
    return Response.json({
      code: 2000,
      data: {
        totalAvailablePoints: 12.5,
        freeAvailablePoints: 2,
        paidAvailablePoints: '10.5',
        extra: 'ignore-me',
        message: 'should-not-leak',
      },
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
    assert.equal(response.status, 502);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    const text = await response.text();
    const body = JSON.parse(text);
    assert.equal(body.error, '暂时无法查询余额。');
    assert.equal(Object.keys(body).join(','), 'error');
    assert.doesNotMatch(text, /积分不足|请充值|KEY-LEAK|secret boom|REDFOX_API_KEY leaked|example\.org/i);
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
