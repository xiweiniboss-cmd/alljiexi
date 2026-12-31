import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequest } from '../functions/api/chat/[route].js';

function setup(t, origin = 'https://alljiexi.pages.dev') {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(readFileSync(new URL('helpers/chat.sql', import.meta.url), 'utf8'));
  db.exec('CREATE TABLE rate_counter(k TEXT PRIMARY KEY,n INTEGER,last INTEGER,exp INTEGER); CREATE TABLE blocklist(type TEXT,value TEXT)');
  const env = { TURNSTILE_SECRET_KEY: 'test', PARSE_DB: { prepare(query) {
    const stmt = db.prepare(query);
    const wrap = (...args) => ({
      bind: wrap, first: () => stmt.get(...args), run: () => stmt.run(...args),
      all: () => ({ results: stmt.all(...args) }),
    });
    return wrap();
  } } };
  const call = (path, cookie = '', data, source = origin) => onRequest({ env,
    request: new Request(origin + '/api/chat/' + path, {
      method: data ? 'POST' : 'GET', body: data instanceof FormData ? data : JSON.stringify(data),
      headers: { Cookie: cookie, Origin: source, 'CF-Connecting-IP': '203.0.113.42', ...(data instanceof FormData ? {} : { 'Content-Type': 'application/json' }) },
    }),
  });
  return { db, call, env };
}

test('在线反馈验证用途、同源、会话隔离、站长回复与已读状态', async t => {
  const { db, call } = setup(t);
  const verify = { success: true, hostname: 'alljiexi.pages.dev', action: 'parse' };
  t.mock.method(globalThis, 'fetch', () => Response.json(verify));
  const data = { body: '解析问题', turnstile: 'test' };
  assert.equal((await call('status')).status, 200);
  assert.equal((await call('send', '', data, 'https://example.org')).status, 403);
  assert.equal((await call('send', '', data)).status, 403);
  verify.action = 'feedback';
  const sent = await call('send', '', data);
  assert.equal(sent.status, 200);
  const cookie = sent.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly; Secure; SameSite=Strict/);
  const session = await sent.json();
  assert.equal(session.token, undefined);
  const sid = session.sessionId;
  const path = 'messages?sessionId=' + sid;
  assert.equal((await call(path)).status, 403);
  const row = db.prepare('SELECT * FROM chat_sessions').get();
  assert.equal(row.site, 'alljiexi');
  assert.equal(row.unread_admin, 1);
  db.prepare("INSERT INTO chat_messages(session_id,sender,body,created_at) VALUES (?, 'admin','收到',?)").run(sid,Date.now());
  db.exec('UPDATE chat_sessions SET unread_user=1');
  const status = await (await call('status?sessionId=' + sid, cookie)).json();
  assert.equal(status.unreadUser, 1);
  assert.equal(status.humanVerified, true);
  const list = await (await call(path, cookie)).json();
  assert.deepEqual(list.messages.map(m => m.body), ['解析问题','收到']);
  assert.equal(db.prepare('SELECT unread_user FROM chat_sessions').get().unread_user, 0);
  db.exec("UPDATE chat_sessions SET site='other'");
  assert.equal((await (await call(path, cookie)).json()).exists, false);
});

test('附件只允许真实媒体、有效会话和限定文件的一次性授权', async t => {
  const { db, call } = setup(t);
  const png = new Uint8Array([137,80,78,71,13,10,26,10,0,0]);
  const form = new FormData();
  form.set('turnstile', 'test');
  form.set('image', new File(['<svg>'], 'bad.png', { type: 'image/png' }));
  assert.equal((await call('send', '', form)).status, 400);
  form.set('image', new File([png], 'test.png', { type: 'image/png' }));
  const grants = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === 'https://challenges.cloudflare.com/turnstile/v0/siteverify') {
      return Response.json({ success: true, hostname: 'alljiexi.pages.dev', action: 'feedback' });
    }
    assert.equal(url, 'https://allfeedback.pages.dev/api/attachment');
    assert.ok(options.signal instanceof AbortSignal);
    const { headers, method, body } = options;
    const token = headers.get('Authorization').slice(7);
    const key = headers.get('X-Chat-Key');
    const grant = ['alljiexi-file', token, method, key, headers.get('Content-Type') || ''].join(':');
    assert.ok(db.prepare('DELETE FROM rate_counter WHERE k=? AND exp>? RETURNING n').get(grant, Date.now()));
    grants.push(token);
    if (method === 'PUT') {
      assert.deepEqual(new Uint8Array(await body.arrayBuffer()), png);
      return new Response(null, { status: 204 });
    }
    return new Response(png, { headers: { 'X-Object-Size': String(png.length), 'X-Object-Type': 'image/png' } });
  });
  const sent = await call('send', '', form);
  assert.equal(sent.status, 200);
  const { sessionId, message } = await sent.json();
  assert.equal(message.attName, 'test.png');
  const path = 'file?' + new URLSearchParams({ sid: sessionId, key: message.attKey });
  assert.equal((await call(path)).status, 403);
  const file = await call(path, sent.headers.get('set-cookie'));
  assert.equal(file.headers.get('Content-Type'), 'image/png');
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()), png);
  assert.equal(new Set(grants).size, 2);
});

test('保存已提交但确认丢失，已认证重试复用原消息及未读数', async t => {
  const { db, env, call } = setup(t);
  t.mock.method(globalThis, 'fetch', () => Response.json({
    success:true, hostname:'alljiexi.pages.dev', action:'feedback',
  }));
  const first = await call('send','',{ body:'initial', turnstile:'mock' });
  const { sessionId } = await first.json();
  const prepare = env.PARSE_DB.prepare;
  env.PARSE_DB.prepare = sql => {
    const stmt = prepare(sql);
    if (sql.includes('INSERT INTO chat_submit')) {
      const bind = stmt.bind;
      stmt.bind = (...args) => ({ run() {
        bind(...args).run();
        throw new Error('lost acknowledgement');
      } });
    }
    return stmt;
  };
  const send = body => {
    db.exec("UPDATE rate_counter SET last=0 WHERE k LIKE 'chat:%'");
    const origin = 'https://alljiexi.pages.dev';
    return onRequest({ env, request:new Request(origin+'/api/chat/send',{
      method:'POST',body:JSON.stringify({sessionId,body}),headers:{
        Origin:origin, Cookie:first.headers.get('set-cookie'), 'Content-Type':'application/json',
        'CF-Connecting-IP':'203.0.113.42', 'Idempotency-Key':'retry-user',
      },
    }) });
  };
  const result = await (await send('next')).json();
  assert.equal(result.ok,true);
  assert.deepEqual((await (await send('next')).json()).message,result.message);
  assert.equal((await send('different')).ok,false);
  assert.equal(db.prepare('SELECT count(*) n FROM chat_messages').get().n,2);
  assert.equal(db.prepare('SELECT unread_admin FROM chat_sessions').get().unread_admin,2);
});

test('首条消息完整响应丢失后凭预先签发的 Cookie 和重新验证恢复，拒绝冒用、改文及过期凭据', async t => {
  const { env, db, call } = setup(t);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const origin = 'https://alljiexi.pages.dev';
  const prepare = () => call('prepare', '', {});
  assert.equal((await call('prepare', '', {}, 'https://example.org')).status, 403);
  const initial = await prepare();
  assert.deepEqual(await initial.json(), { ok: true });
  const cookie = initial.headers.get('Set-Cookie');
  assert.match(cookie, /^__Host-chat_start=.*; Path=\/; Max-Age=900; HttpOnly; Secure; SameSite=Strict$/);
  assert.equal(db.prepare('SELECT count(*) n FROM chat_sessions').get().n, 0);
  const other = (await prepare()).headers.get('Set-Cookie');
  const verify = { success: true, hostname: 'alljiexi.pages.dev', action: 'feedback' };
  t.mock.method(globalThis, 'fetch', () => Response.json(verify));
  const send = (Cookie, body = 'first', turnstile = 'mock') => onRequest({ env,
    request: new Request(origin + '/api/chat/send', {
      method: 'POST', headers: { Origin: origin, Cookie, 'Idempotency-Key': 'first-attempt',
        'X-Chat-First': '1', 'Content-Type':'application/json', 'CF-Connecting-IP':'203.0.113.42' },
      body: JSON.stringify({ body, turnstile }),
    }),
  });
  assert.equal((await send('')).status, 409);
  assert.equal(db.prepare('SELECT count(*) n FROM chat_messages').get().n, 0);
  // Discard the entire first response including its Set-Cookie.
  assert.equal((await send(cookie)).status, 200);
  const counts = () => db.prepare("SELECT k,n,last FROM rate_counter WHERE k LIKE 'chat%' ORDER BY k").all();
  const before = counts();
  for (const r of [await send(''), await send(other), await send(cookie,'changed'), await send(cookie,'first','')]) {
    assert.equal(r.ok, false);
    assert.equal(r.headers.get('Set-Cookie'), null);
    const data = await r.json();
    assert.equal(data.sessionId, undefined);
    assert.equal(data.message, undefined);
  }
  verify.action = 'parse';
  assert.equal((await send(cookie)).status, 403);
  verify.action = 'feedback';
  const replay = await send(cookie);
  assert.equal(replay.status, 200);
  const data = await replay.json();
  assert.equal(data.token, undefined);
  assert.equal(data.message.body, 'first');
  assert.equal(data.sessionId, db.prepare('SELECT id FROM chat_sessions').get().id);
  assert.equal((await call('messages?sessionId='+data.sessionId,cookie)).status,403);
  assert.equal((await call('messages?sessionId='+data.sessionId,replay.headers.get('Set-Cookie'))).status,200);
  now += 900001;
  assert.equal((await send(cookie)).status,409);
  assert.deepEqual(counts(),before);
  assert.equal(db.prepare('SELECT count(*) n FROM chat_messages').get().n,1);
  assert.equal(db.prepare('SELECT unread_admin FROM chat_sessions').get().unread_admin,1);
});

test('主域反馈核对本域回执，避免跨域通用', async t => {
  const { call } = setup(t, 'https://mifan.loc.cc');
  const verify = { success:true, hostname:'alljiexi.pages.dev', action:'feedback' };
  t.mock.method(globalThis, 'fetch', () => Response.json(verify));
  const data = {body:'反馈',turnstile:'ok'};
  assert.equal((await call('status')).status,200);
  assert.equal((await call('send','',data)).status,403);
  verify.hostname = 'mifan.loc.cc';
  assert.equal((await call('send','',data)).status,200);
  assert.equal((await setup(t,'https://preview.alljiexi.pages.dev').call('status')).status,503);
});

test('附件 Range 以流返回，拒绝错误长度且不提前缓存整个正文', async () => {
  const { readChatFile, fileResponse } = await import('../lib/chat-range.js');
  let writer;
  const stream = new ReadableStream({start(controller){writer=controller;}});
  const bucket = {
    head:async()=>({size:100}),
    get:async()=>({size:100,body:stream,range:{offset:4,length:3}}),
  };
  const obj = await readChatFile(bucket,'key','bytes=4-6');
  const res = fileResponse(obj,new Headers());
  assert.equal(res.status,206);
  assert.equal(res.headers.get('Content-Range'),'bytes 4-6/100');
  writer.enqueue(Uint8Array.of(1,2,3));
  writer.close();
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()),Uint8Array.of(1,2,3));
  bucket.get=async()=>({size:100,body:Uint8Array.of(1,2),range:{offset:4,length:3}});
  assert.equal((await readChatFile(bucket,'key','bytes=4-6')).status,503);
  let cancelled = false;
  bucket.get=async()=>({size:100,body:new ReadableStream({cancel(){cancelled=true;}}),range:{offset:0,length:100}});
  assert.equal((await readChatFile(bucket,'key','bytes=4-6')).status,503);
  assert.equal(cancelled,true);
});
