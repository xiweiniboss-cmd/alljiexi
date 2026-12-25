// Run with both repos checked out side by side. All requests remain in-process.
import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequest } from '../functions/api/chat/[route].js';
import { onRequest as relay } from '../../allfeedback/functions/api/attachment.js';
import { makeChatEnv, login, call } from '../../allfeedback/test/helpers.mjs';
import { drainUploads } from '../../allfeedback/lib/chat-cleanup.js';

const origin = 'https://alljiexi.pages.dev';
const mp4 = Uint8Array.of(0,0,0,20,102,116,121,112,8,9,10,11);
const png = Uint8Array.of(137,80,78,71,13,10,26,10);

function setup(t, direct, lose = false) {
  const { env, db } = makeChatEnv();
  const bucket = env.FEEDBACK_BUCKET;
  const visitor = { PARSE_DB: db, TURNSTILE_SECRET_KEY: 'mock', FEEDBACK_BUCKET: direct ? bucket : undefined };
  t.after(() => db.db.close());
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === 'https://challenges.cloudflare.com/turnstile/v0/siteverify') {
      return Response.json({ success: true, hostname: 'alljiexi.pages.dev', action: 'feedback' });
    }
    assert.equal(url, 'https://allfeedback.pages.dev/api/attachment');
    const request = new Request(url, init);
    if (init.body) request.headers.set('Content-Length', init.body.size);
    const result = await relay({ request, env });
    if (lose && init.method === 'PUT' && result.status === 204) throw new Error('lost PUT response');
    return result;
  });
  const invoke = (path, headers, body) => onRequest({ env: visitor, request: new Request(origin + '/api/chat/' + path,
    { method: body ? 'POST' : 'GET', headers: { Origin: origin, 'CF-Connecting-IP': '192.0.2.1', ...headers }, body }) });
  const send = (bytes, type, sid = '', cookie = '', id = crypto.randomUUID()) => {
    const form = new FormData();
    form.set('turnstile','mock');
    form.set('sessionId',sid);
    form.set('image', new File([bytes], 'media', { type }));
    return invoke('send', { Cookie: cookie, 'Idempotency-Key': id }, form);
  };
  return { send, invoke, env, db, bucket };
}

for (const direct of [true, false]) {
  const mode = direct ? 'R2' : 'relay';
  for (const [type, bytes] of [
    ['image/png', png], ['image/pjpeg', Uint8Array.of(255,216,255,0)],
    ['image/webp', new TextEncoder().encode('RIFF0000WEBP')],
    ['VIDEO/MP4; codecs=avc1', mp4], ['video/quicktime',mp4],
    ['video/webm',Uint8Array.of(26,69,223,163)], ['video/ogg',new TextEncoder().encode('OggS')],
  ]) test(mode + ' ' + type, async t => {
    const { send, bucket } = setup(t, direct);
    const res = await send(bytes, type);
    assert.equal(res.status, 200);
    const { message } = await res.json();
    const obj = bucket.m.get(message.attKey);
    assert.equal(obj.type, type.toLowerCase().split(';')[0]);
    assert.deepEqual(obj.data, bytes);
  });

  for (const delta of [-1,0,1]) test(mode + ' size 20 MiB ' + delta, async t => {
    const { send, bucket } = setup(t, direct);
    const bytes = new Uint8Array(20 * 1024 * 1024 + delta);
    bytes.set(mp4);
    const res = await send(bytes, 'video/mp4');
    assert.equal(res.status, delta > 0 ? 400 : 200);
    if (res.ok) assert.equal(bucket.m.get((await res.json()).message.attKey).data.length, bytes.length);
  });

  test(mode + ' whole-object metadata does not turn a regular GET into a partial response', async t => {
    const { send, invoke } = setup(t, direct);
    const res = await send(mp4, 'video/mp4');
    const { sessionId, message } = await res.json();
    const file = await invoke('file?sid=' + sessionId + '&key=' + message.attKey, {
      Cookie: res.headers.get('Set-Cookie'),
    });
    assert.equal(file.status, 200);
    assert.equal(file.headers.get('Content-Range'), null);
    assert.equal(file.headers.get('Content-Length'), String(mp4.length));
    assert.deepEqual(new Uint8Array(await file.arrayBuffer()), mp4);
  });

  test(mode + ' range bytes and errors', async t => {
    const { send, invoke, bucket } = setup(t, direct);
    const res = await send(mp4, 'video/mp4');
    const { sessionId, message } = await res.json();
    const get = Range => invoke('file?sid=' + sessionId + '&key=' + message.attKey,
      { Cookie: res.headers.get('Set-Cookie'), Range: 'bytes=' + Range });
    const spy = t.mock.method(bucket, 'get');
    for (const [range, start, end] of [['2-5',2,5],['4-',4,11],['-3',9,11],['-999',0,11],['8-20',8,11]]) {
      const part = await get(range);
      assert.equal(part.status,206);
      assert.equal(part.headers.get('Content-Range'), 'bytes ' + start + '-' + end + '/12');
      assert.equal(Number(part.headers.get('Content-Length')), end - start + 1);
      assert.deepEqual(new Uint8Array(await part.arrayBuffer()), mp4.slice(start,end+1));
    }
    for (const bad of ['12-', '9-8', '-0', '-', '999999999999999999999-']) {
      const res = await get(bad);
      assert.equal(res.status,416);
      assert.equal(res.headers.get('Content-Range'),'bytes */12');
    }
    assert.equal(spy.mock.callCount(),5);
    spy.mock.mockImplementation(() => { throw new Error('R2 down'); });
    assert.equal((await get('1-')).status,503);
    assert.equal(spy.mock.callCount(),6);
    spy.mock.mockImplementation(() => ({ size:12, body:mp4, range:{ offset:1,length:11 } }));
    assert.equal((await get('1-')).status,503);
  });
}

test('lost PUT acknowledgement leaves a durable, fenced cleanup job', async t => {
  const { send, db, bucket } = setup(t, false, true);
  assert.equal((await send(png,'image/png')).status,500);
  const job = db.db.prepare('SELECT * FROM chat_uploads').get();
  assert.equal(job.state,'pending');
  assert.ok(bucket.m.has(job.att_key));
  assert.equal(db.db.prepare('SELECT count(*) n FROM chat_messages').get().n,0);
  await drainUploads(db,bucket,'',job.due-1);
  assert.ok(bucket.m.has(job.att_key));
  await drainUploads(db,bucket,'',job.due);
  assert.ok(!bucket.m.has(job.att_key));
  bucket.m.set(job.att_key,{ data:png });
  await drainUploads(db,bucket,'',job.due+86400000);
  assert.ok(!bucket.m.has(job.att_key));
});

test('delete wins during a PUT, including retries against the deleted sid', async t => {
  const { send, db, env, bucket } = setup(t, false);
  const first = await send(mp4,'video/mp4');
  const { sessionId } = await first.json();
  const cookie = await login(env);
  const put = bucket.put;
  bucket.put = async (...args) => {
    const result = await put(...args);
    const del = await call(env,'/api/chat/session',{ method:'DELETE',cookie,body:{sessionId} });
    assert.equal(del.status,200);
    return result;
  };
  db.db.exec("UPDATE rate_counter SET last=0 WHERE k LIKE 'chat:%'");
  const retry = () => send(png,'image/png',sessionId,first.headers.get('Set-Cookie'));
  assert.equal((await retry()).status,500);
  assert.equal((await retry()).status,403);
  assert.equal(db.db.prepare('SELECT count(*) n FROM chat_sessions').get().n,0);
  assert.equal(db.db.prepare('SELECT count(*) n FROM chat_messages').get().n,0);
  await drainUploads(db,bucket,'',Date.now()+3700000);
  assert.ok(![...bucket.m.keys()].some(k=>k.includes(sessionId)));
});

test('first send retry needs original credentials and never duplicates a session', async t => {
  const { send, db } = setup(t, false);
  const retry = cookie => {
    db.db.exec("UPDATE rate_counter SET last=0 WHERE k LIKE 'chat:%'");
    return send(png,'image/png','',cookie,'initial-retry');
  };
  const first = await retry('');
  const duplicate = await retry('');
  assert.equal(duplicate.status,409);
  assert.equal(duplicate.headers.get('Set-Cookie'),null);
  const replay = await retry(first.headers.get('Set-Cookie'));
  assert.deepEqual((await replay.json()).message,(await first.json()).message);
  assert.equal(db.db.prepare('SELECT count(*) n FROM chat_sessions').get().n,1);
  assert.equal(db.db.prepare('SELECT unread_admin FROM chat_sessions').get().unread_admin,1);
});

for (const direct of [true, false]) test((direct ? 'direct' : 'relay') + ' replay at cooldown and all daily limits', async t => {
  const { send, db, bucket } = setup(t, direct);
  const put = t.mock.method(bucket, 'put');
  const counters = () => db.db.prepare("SELECT k,n,last FROM rate_counter WHERE k LIKE 'chat%' ORDER BY k").all();
  const first = await send(png, 'image/png', '', '', 'initial');
  const { sessionId, message } = await first.json();
  const cookie = first.headers.get('Set-Cookie');
  const retry = (key, bytes = png) => send(bytes, 'image/png', sessionId, cookie, key);
  const before = counters();
  assert.deepEqual((await (await retry('initial')).json()).message, message);
  assert.deepEqual(counters(), before);
  assert.equal((await retry('new')).status, 429);
  // The next upload is the twentieth. Its receipt remains confirmable.
  db.db.exec("UPDATE rate_counter SET last=0 WHERE k LIKE 'chat:%'; UPDATE rate_counter SET n=19 WHERE k LIKE 'chat_up:%'");
  const twentieth = await retry('last-upload');
  assert.equal(twentieth.status, 200);
  const final = (await twentieth.json()).message;
  const atLimit = counters();
  assert.equal(atLimit.find(r=>r.k.startsWith('chat_up:')).n,20);
  assert.deepEqual((await (await retry('last-upload')).json()).message, final);
  assert.equal((await retry('last-upload', Uint8Array.of(...png,1))).status,409);
  assert.deepEqual(counters(),atLimit);
  db.db.exec("UPDATE rate_counter SET last=0 WHERE k LIKE 'chat:%'");
  const rejected = await retry('extra');
  assert.equal(rejected.status,429);
  assert.match((await rejected.json()).error,/图片\/视频/);
  db.db.exec("UPDATE rate_counter SET n=120 WHERE k LIKE 'chat:%'; UPDATE rate_counter SET n=10 WHERE k LIKE 'chat_sess:%'");
  const capped = counters();
  assert.deepEqual((await (await send(png,'image/png','',cookie,'initial')).json()).message,message);
  assert.deepEqual((await (await retry('last-upload')).json()).message,final);
  assert.deepEqual(counters(),capped);
  assert.equal((await retry('new-message')).status,429);
  assert.equal(put.mock.callCount(),2);
  assert.equal(db.db.prepare('SELECT count(*) n FROM chat_messages').get().n,2);
  assert.equal(db.db.prepare('SELECT unread_admin FROM chat_sessions').get().unread_admin,2);
});
