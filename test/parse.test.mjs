import { permitted } from './helpers/permit.mjs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestPost } from '../functions/api/parse.js';
import { onRequestGet } from '../functions/api/parse-quota.js';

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
  return onRequestPost({ request, env: { ...permitted, REDFOX_API_KEY: key, TURNSTILE_SECRET_KEY: 'server-test', PARSE_DB: db } });
}

function mockUpstream(t, upstream) {
  return t.mock.method(globalThis, 'fetch', (target, options) =>
    target === verifyUrl ? Response.json(valid) : upstream(target, options));
}

function readQuota(db, ip = '203.0.113.10') {
  const request = new Request(origin + '/api/parse-quota', { headers: { 'CF-Connecting-IP': ip } });
  return onRequestGet({ request, env: { PARSE_DB: db } });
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

test('上游失败或没有媒体时保留冷却，但不扣日额度', async (t) => {
  let now = Date.parse('2026-12-01T12:00:00+08:00');
  t.mock.method(Date, 'now', () => now);
  const db = storage();
  const parse = () => submit('https://b23.tv/example', 'key', db);
  let response;
  const mock = mockUpstream(t, () => response);
  response = Response.json({ data: { url: 'https://cdn.example/a' } });
  assert.equal((await parse()).status, 200);
  for (const [status, expected] of [[200, 422], [401, 502], [429, 429]]) {
    now += 60000;
    response = Response.json({ data: {} }, { status });
    assert.equal((await parse()).status, expected);
    assert.deepEqual(await (await readQuota(db)).json(), { ok: true, limit: 30, used: 1, remaining: 29 });
  }
  const limited = await parse();
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).error, '解析太频繁，请 60 秒后再试。');
  assert.equal(mock.mock.calls.filter(call => call.arguments[0] !== verifyUrl).length, 4);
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

test('同一网络跨平台共用 30 次日额度，第 31 次被拒，次日零点重新计数', async (t) => {
  let now = Date.parse('2026-12-01T23:00:00+08:00');
  t.mock.method(Date, 'now', () => now);
  const db = storage();
  let calls = 0;
  mockUpstream(t, () => { calls++; return Response.json({ data: { url: 'https://cdn.example/a' } }); });
  const parse = (url, ip) => submit(url, 'key', db, 'token', ip);
  const quota = () => readQuota(db, '2001:db8::300');
  const fresh = await quota();
  assert.equal(fresh.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await fresh.json(), { ok: true, limit: 30, used: 0, remaining: 30 });
  assert.equal(db.sql.prepare('SELECT COUNT(*) AS rows FROM rate_counter').get().rows, 0);
  const responses = await Promise.all([parse('https://b23.tv/a', '2001:db8::1'), parse('https://xhslink.com/b', '2001:db8::200')]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 429]);
  assert.equal(responses.find(r => r.status === 429).headers.get('Retry-After'), '60');
  assert.deepEqual(await (await quota()).json(), { ok: true, limit: 30, used: 1, remaining: 29 });
  for (let attempt = 2; attempt <= 30; attempt++) {
    now += 60000;
    assert.equal((await parse('https://youtu.be/c', '2001:db8::3')).status, 200, `第 ${attempt} 次`);
  }
  now += 60000;
  const limited = await parse('https://youtu.be/c', '2001:db8::3');
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('Retry-After'), '1800');
  assert.equal((await limited.json()).error, '今日解析次数已用完（30 次），明天再来吧');
  assert.equal(calls, 30);
  assert.deepEqual(await (await quota()).json(), { ok: true, limit: 30, used: 30, remaining: 0 });
  assert.deepEqual(await (await readQuota(db, '2001:db8:0:1::1')).json(), { ok: true, limit: 30, used: 0, remaining: 30 });

  now = Date.parse('2026-12-02T00:00:00+08:00');
  assert.deepEqual(await (await quota()).json(), { ok: true, limit: 30, used: 0, remaining: 30 });
  assert.equal((await parse('https://youtu.be/c', '2001:db8::3')).status, 200);
  assert.equal(calls, 31);
  const counters = db.sql.prepare("SELECT k,n FROM rate_counter WHERE k LIKE 'alljiexi:%' ORDER BY k").all();
  assert.deepEqual(counters.map(({ k, n }) => [k, n]), [
    ['alljiexi:2001:db8:0:0::/64:2026-12-01', 30],
    ['alljiexi:2001:db8:0:0::/64:2026-12-02', 1],
  ]);
});

test('额度查询缺少可信 IP 或 D1 不可用时返回未知状态', async () => {
  for (const result of [await readQuota(null), await readQuota(storage(), ''), await readQuota({ prepare() { throw Error('offline'); } })]) {
    assert.equal(result.status, 503);
    assert.equal(result.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(await result.json(), { ok: false, error: '服务繁忙，请稍后再试' });
  }
});

test('同日两次已通过冷却的请求先后完成时只会交付第 30 次成功', async (t) => {
  let now = Date.parse('2026-12-01T12:00:00+08:00');
  t.mock.method(Date, 'now', () => now);
  const db = storage();
  db.sql.prepare('INSERT INTO rate_counter VALUES (?,29,?,?)')
    .run('alljiexi:203.0.113.10:2026-12-01', now - 60000, now + 86400000);
  const started = Promise.withResolvers();
  const pending = Promise.withResolvers();
  const success = () => Response.json({ data: { url: 'https://cdn.example/a' } });
  mockUpstream(t, (_target, options) => {
    if (JSON.parse(options.body).url.endsWith('/slow')) {
      started.resolve();
      return pending.promise;
    }
    return success();
  });
  const slow = submit('https://b23.tv/slow', 'key', db);
  await started.promise;
  now += 60000;
  const fast = await submit('https://b23.tv/fast', 'key', db);
  pending.resolve(success());
  assert.equal(fast.status, 429);
  assert.equal((await slow).status, 200);
  assert.equal(db.sql.prepare('SELECT n FROM rate_counter').get().n, 30);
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

test('Christmas permits 31 successes and restores quota at Beijing midnight', async t => {
  let now = Date.parse('2027-01-01T22:00:00+08:00');
  t.mock.method(Date, 'now', () => now);
  const db = storage();
  mockUpstream(t, () => Response.json({ data: { url: 'https://cdn.example/a' } }));
  for (let i=0; i<31; i++) {
    assert.equal((await submit('https://youtu.be/c', 'key', db, 'token', '2001:db8::3')).status, 200);
    now += 60000;
  }
  const quota = async () => (await readQuota(db, '2001:db8::3')).json();
  assert.equal((await quota()).unlimited, true);
  assert.equal((await quota()).used, 31);
  now = Date.parse('2027-01-02T00:00:00+08:00');
  assert.deepEqual(await quota(), {ok:true,limit:30,used:0,remaining:30});
});

test('主域名接受本域 parse 验证，拒绝跨域复用、预览域和非默认端口', async t => {
  const db = storage();
  t.after(() => db.sql.close());
  let verdict = valid;
  const mock = t.mock.method(globalThis, 'fetch', target =>
    target === verifyUrl ? Response.json(verdict) : Response.json({data:{url:'https://cdn.example/video'}}));
  const at = host => onRequestPost({
    request: new Request(host + '/api/parse', {
      method:'POST', headers:{Origin:host, 'Content-Type':'application/json', 'CF-Connecting-IP':'192.0.2.7'},
      body:JSON.stringify({url:'https://b23.tv/test',turnstile:'ok'}),
    }),
    env: { ...permitted, REDFOX_API_KEY:'mock', TURNSTILE_SECRET_KEY:'test', PARSE_DB:db },
  });
  assert.equal((await at('https://mifan.loc.cc.evil.invalid')).status,403);
  assert.equal((await at('https://branch.alljiexi.pages.dev')).status,403);
  assert.equal((await at('https://mifan.loc.cc:8443')).status,403);
  assert.equal(mock.mock.callCount(),0);
  assert.equal((await at('https://mifan.loc.cc')).status,403);
  verdict = {...valid, hostname:'mifan.loc.cc'};
  assert.equal((await at(origin)).status,403);
  assert.equal((await at('https://mifan.loc.cc')).status,200);
  assert.equal(mock.mock.callCount(),4);
});

test('不将非 HTTPS、含凭据、带端口或过长的请求转给上游', async t => {
  const mock = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected fetch'); });
  for (const url of ['http://b23.tv/a', 'https://x@b23.tv/a', 'https://b23.tv:8443/a']) {
    assert.equal((await submit(url)).status, 400);
  }
  assert.equal((await submit('https://b23.tv/a','key',storage(),'x'.repeat(20000))).status,400);
  assert.equal(mock.mock.callCount(),0);
});

test('最后一次成功解析的刷新凭据仍可用一次，不扣额也不延长冷却', async t => {
  const now = Date.parse('2026-12-01T12:00:00+08:00');
  t.mock.method(Date, 'now', () => now);
  const db = storage();
  t.after(() => db.sql.close());
  db.sql.exec("CREATE TABLE media_guard(k TEXT PRIMARY KEY,exp INTEGER); INSERT INTO rate_counter VALUES('alljiexi:203.0.113.10:2026-12-01',29,0,0)");
  let calls = 0;
  mockUpstream(t, () => { calls++; return Response.json({data:{url:'https://cdn.example/media'}}); });
  const send = ticket => onRequestPost({
    request: new Request(origin + '/api/parse', {
      method:'POST', headers:{Origin:origin,'Content-Type':'application/json','CF-Connecting-IP':'203.0.113.10',
        'X-Jx-Task':'1',...(ticket ? {'X-Jx-Renew':ticket} : {})},
      body:JSON.stringify({url:'https://b23.tv/test',turnstile:'ok'}),
    }),
    env:{...permitted, REDFOX_API_KEY:'mock', TURNSTILE_SECRET_KEY:'test', PARSE_DB:db},
  });
  const initial = await send();
  assert.equal(initial.status,200);
  const ticket = initial.headers.get('X-Jx-Renew');
  assert.ok(ticket);
  assert.equal((await send()).status,429);
  const refreshed = await send(ticket);
  assert.equal(refreshed.status,200);
  assert.equal(refreshed.headers.get('X-Jx-Refreshed'),'1');
  assert.equal((await send(ticket)).status,409);
  assert.equal(calls,2);
  assert.equal((await (await readQuota(db)).json()).used,30);
});
