import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { redfoxClient } from '../budget/client.mjs';

function make() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE media_guard(k TEXT PRIMARY KEY,exp INTEGER NOT NULL) WITHOUT ROWID;'+
    'CREATE TABLE media_quality(day INTEGER,site TEXT,kind TEXT,n INTEGER,ms INTEGER,PRIMARY KEY(day,site,kind)) WITHOUT ROWID;');
  const env = {REDFOX_NETWORK_SECRET:'fixture-only',PARSE_DB:{prepare: sql => ({bind: (...args) => ({
    first:async()=>db.prepare(sql).get(...args), run:async()=>db.prepare(sql).run(...args)
  })})}};
  const request = new Request('https://alljiexi.pages.dev/',{headers:{'cf-connecting-ip':'192.0.2.11'}});
  const send = (url='https://example.test/secret',path='xhs') => redfoxClient(request,env,'xhs',url)(
    'https://redfox.hk/story/api/'+path,{method:'POST',body:JSON.stringify({url})});
  const n = kind => db.prepare('SELECT sum(n) AS n FROM media_quality WHERE kind=?').get(kind).n;
  return {db,send,n};
}

test('100 simultaneous identical submissions use one upstream request, expiry permits another', async t => {
  const {db,send,n} = make();
  const mock = t.mock.method(globalThis,'fetch',async()=>Response.json({code:2000}));
  const results = await Promise.allSettled(Array.from({length:100},()=>send()));
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(results.filter(x=>x.reason?.protectedStatus===409).length,99);
  assert.equal(mock.mock.callCount(),1);
  assert.equal(n('duplicate'),99);
  assert.equal(n('redfox'),1);
  const keys = db.prepare('SELECT k FROM media_guard').all();
  assert.equal(keys.length,1);
  assert.doesNotMatch(JSON.stringify(keys),/secret|192\.0|example\.test|fixture/);
  db.exec('UPDATE media_guard SET exp=0');
  assert.ok((await send()).ok);
  assert.equal(n('redfox'),2);
});

test('provider cooldown spans different links but leaves independent routes available', async t => {
  const {send,n} = make();
  t.mock.method(globalThis,'fetch',async url => url.endsWith('/xhs') ?
    new Response('slow',{status:429,headers:{'Retry-After':'95'}}) : Response.json({code:2000}));
  await assert.rejects(send(), {reason:'rate_limit'});
  await assert.rejects(send('other'),e => e.reason==='backoff' && e.retry >= 90);
  assert.equal(n('backoff'),1);
  assert.equal(n('redfox'),1);
  assert.ok((await send('other','douyin')).ok);
  assert.equal(n('redfox'),2);
});

test('billing error inside HTTP 200 opens the circuit, ambiguous transport failures never replay', async t => {
  const {send,n} = make();
  t.mock.method(globalThis,'fetch',async url => {
    if(url.endsWith('/other')) throw new TypeError('connection lost');
    return Response.json({code:402});
  });
  await assert.rejects(send(), {reason:'balance'});
  await assert.rejects(send('new'), {reason:'backoff'});
  await assert.rejects(send('second','other'),{protectedStatus:502});
  await assert.rejects(send('second','other'),{protectedStatus:409});
  assert.equal(n('redfox'),2);
});
