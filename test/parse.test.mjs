import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestPost } from '../functions/api/parse.js';

const origin = 'https://alljiexi.pages.dev';
const verifyUrl = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const valid = { success: true, hostname: 'alljiexi.pages.dev', action: 'parse' };

function storage() {
  const sql = new DatabaseSync(':memory:');
  sql.exec('CREATE TABLE rate_counter(k TEXT PRIMARY KEY,n INTEGER,last INTEGER,exp INTEGER)');
  return { sql, prepare(query) {
    const statement = sql.prepare(query);
    return { bind(...args) { return { async first() { return statement.get(...args); } }; } };
  } };
}

function submit(url, key = 'test-only', db = storage(), token = 'token', ip = '203.0.113.10') {
  const request = new Request(origin + '/api/parse', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
    body: JSON.stringify({ url, turnstile: token }),
  });
  return onRequestPost({ request, env: { REDFOX_API_KEY: key, TURNSTILE_SECRET_KEY: 'server-test', PARSE_DB: db } });
}

function mockUpstream(t, upstream) {
  return t.mock.method(globalThis, 'fetch', (target, options) =>
    target === verifyUrl ? Response.json(valid) : upstream(target, options));
}

test('五个平台采用对应接口，只返回有效且去重的媒体链接', async (t) => {
  for (const [host, endpoint] of Object.entries({
    'v.douyin.com': 'douyin', 'kuaishou.com': 'kuaishou', 'xhslink.com': 'xhs',
    'b23.tv': 'bilibili', 'youtu.be': 'youtube',
  })) {
    const url = 'https://' + host + '/abc';
    const media = 'https://cdn.example/a';
    const mock = mockUpstream(t, async (target, options) => {
      assert.equal(target, 'https://redfox.hk/story/api/parseWork/videoDownload/' + endpoint);
      assert.equal(options.headers.REDFOX_API_KEY, 'test-only');
      assert.equal(JSON.parse(options.body).url, url);
      return Response.json({ code: 2000, data: { resources: [
        { type: 'audio', downloadUrl: media }, { url: media }, { url: 'javascript:void(0)' },
      ] } });
    });
    const response = await submit(url);
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).items, [{ label: '音频', url: media }]);
    assert.equal(mock.mock.callCount(), 2);
    mock.mock.restore();
  }
});

test('跳转站、未知域名或缺少密钥时不调用上游', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', () => { throw new Error(); });
  for (const host of ['tiktok.com', 'weibo.com', 'douyin.com.example.org']) {
    assert.equal((await submit('https://' + host)).status, 400);
  }
  assert.equal((await submit('https://b23.tv/example', '')).status, 503);
  assert.equal(mock.mock.callCount(), 0);
});

test('上游返回空结果、鉴权失败或限流时给出失败状态', async (t) => {
  for (const [status, expected] of [[200, 422], [401, 502], [429, 429]]) {
    const mock = mockUpstream(t, () => Response.json({ data: {} }, { status }));
    assert.equal((await submit('https://b23.tv/example')).status, expected);
    mock.mock.restore();
  }
});

test('使用 Pages 支持的手动重定向模式，不携带密钥跟随上游跳转', async (t) => {
  const mock = mockUpstream(t, async (_target, options) => {
    assert.equal(options.redirect, 'manual');
    return Response.redirect('https://example.org/elsewhere', 307);
  });
  const response = await submit('https://b23.tv/example');
  assert.equal(response.status, 502);
  assert.equal(mock.mock.callCount(), 2);
  assert.equal(mock.mock.calls[1].arguments[1].redirect, 'manual');
});

test('缺少验证、域名或用途不符、验证过期时均不扣额', async (t) => {
  const db = storage();
  let verdict;
  const mock = t.mock.method(globalThis, 'fetch', (target) => {
    assert.equal(target, verifyUrl);
    return Response.json(verdict);
  });
  assert.equal((await submit('https://b23.tv/a', 'key', db, '')).status, 403);
  assert.equal(mock.mock.callCount(), 0);
  for (verdict of [{ ...valid, hostname: 'other.example' }, { ...valid, action: 'feedback' }, { success: false }]) {
    assert.equal((await submit('https://b23.tv/a', 'key', db)).status, 403);
  }
  assert.equal(db.sql.prepare('SELECT count(*) AS n FROM rate_counter').get().n, 0);
});

test('同一网络跨平台并发共用额度，达到日限额后等到北京时间零点', async (t) => {
  const now = Date.parse('2026-12-01T23:00:00+08:00');
  t.mock.method(Date, 'now', () => now);
  const db = storage();
  let calls = 0;
  mockUpstream(t, () => { calls++; return Response.json({ data: { url: 'https://cdn.example/a' } }); });
  const parse = (url, ip) => submit(url, 'key', db, 'token', ip);
  const responses = await Promise.all([parse('https://b23.tv/a', '2001:db8::1'), parse('https://xhslink.com/b', '2001:db8::200')]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 429]);
  assert.equal(responses.find(r => r.status === 429).headers.get('Retry-After'), '60');
  db.sql.exec('UPDATE rate_counter SET n=20');
  const limited = await parse('https://youtu.be/c', '2001:db8::3');
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('Retry-After'), '3600');
  assert.equal(calls, 1);
});

test('配额存储异常或缺少可信 IP 会拒绝付费请求', async (t) => {
  const mock = mockUpstream(t, () => assert.fail('unexpected paid call'));
  assert.equal((await submit('https://b23.tv/a', 'key', null)).status, 503);
  assert.equal((await submit('https://b23.tv/a', 'key', storage(), 'token', '')).status, 503);
  assert.equal(mock.mock.callCount(), 0);
  assert.equal((await submit('https://b23.tv/a', 'key', { prepare() { throw Error('offline'); } })).status, 503);
});

test('总入口新一天的首次解析仍遵守前一天最后一次解析的冷却', async (t) => {
  let now = Date.parse('2026-12-01T23:59:50+08:00');
  t.mock.method(Date, 'now', () => now);
  const db = storage();
  let calls = 0;
  mockUpstream(t, () => { calls++; return Response.json({ data: { url: 'https://cdn.example/media' } }); });
  const parse = () => submit('https://b23.tv/example', 'key', db);
  assert.equal((await parse()).status, 200);
  now += 10000;
  const limited = await parse();
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('Retry-After'), '50');
  now += 50000;
  assert.equal((await parse()).status, 200);
  assert.equal(calls, 2);
});
