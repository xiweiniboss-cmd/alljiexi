import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequest } from '../functions/api/chat/[route].js';

test('在线反馈验证用途、同源、会话隔离、站长回复与已读状态', async t => {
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
  const origin = 'https://alljiexi.pages.dev';
  const call = (path, cookie = '', data, source = origin) => onRequest({ env,
    request: new Request(origin + '/api/chat/' + path, {
      method: data ? 'POST' : 'GET', body: JSON.stringify(data),
      headers: { Cookie: cookie, Origin: source, 'CF-Connecting-IP': '203.0.113.42', 'Content-Type': 'application/json' },
    }),
  });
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
