// Run with six sibling checkouts. Exercise each site's public parse handler.
import '../../test/helpers/offline.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { onRequestPost } from '../../functions/api/parse.js';
import { budgetDB, day } from '../../test/helpers/budget-d1.mjs';
import { sqliteD1 } from '../../../douyinqushuiyintest/test/helpers/d1.mjs';

const sites = [
  ['douyinqushuiyintest','douyinqushuiyin','https://www.douyin.com/video/7300000000000000001','douyin'],
  ['bilibilishipinjiexitest','bilibilishipinjiexi','https://www.bilibili.com/video/BV1xx411c7mD','bilibili'],
  ['kuaishoujiexi','kuaishoujiexi','https://www.kuaishou.com/short-video/3xabcdefghijk','kuaishou'],
  ['xiaohongshuqushuiyintest','xiaohongshuqushuiyin','https://www.xiaohongshu.com/explore/0123456789abcdef01234567','xhs'],
  ['youtubejiexisite','youtubejiexisite','https://youtu.be/dQw4w9WgXcQ','youtube'],
  ['alljiexi','alljiexi','https://b23.tv/abc','bilibili'],
];
const ks = sites.findIndex(([repo]) => repo === 'kuaishoujiexi');
const yt = sites.findIndex(([repo]) => repo === 'youtubejiexisite');
const media = 'https://v.kwaicdn.com/example.mp4';
const samples = {
  douyin: {video_url:'https://v26.douyinvod.com/a.mp4'},
  bilibili: {resources:[{url:'https://upos-sz.bilivideo.com/a.mp4',type:'video'}]},
  kuaishou: {srcNoMark:media},
  xhs: {video_url:'https://sns-video-qc.xhscdn.com/a.mp4'},
  youtube: {resources:[{url:'https://rr1.googlevideo.com/videoplayback?id=1',type:'video'}]},
};
const missing = () => new Response('', {status:404});

async function fixture(t, time = '12:00:00', shared = true) {
  const start = Date.parse(day+'T'+time+'+08:00');
  t.mock.timers.enable({apis:['Date','setTimeout'], now:start});
  const advance = ms => t.mock.timers.tick(ms);
  const store = budgetDB(), db = store.db;
  const locals = sites.map(() => sqliteD1());
  const allowed=new Set();
  for (const [,,,suffix] of sites) {
    const path='/story/api/parseWork/videoDownload/'+suffix;
    db.prepare('INSERT OR IGNORE INTO rf_price(path,points) VALUES(?,2)').run(path);
    allowed.add('https://redfox.hk'+path);
  }
  const calls = {paid:0, page:0, links:0, media:0, verify:0};
  const mock = {paid:() => Response.json({code:4001}), page:missing, link:missing};
  const unexpected = [];
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    const link = String(url);
    if (link === 'https://challenges.cloudflare.com/turnstile/v0/siteverify') {
      calls.verify++;
      return Response.json({success:!mock.reject,hostname:'alljiexi.pages.dev',action:'parse'});
    }
    if (allowed.has(link)) { calls.paid++; return mock.paid(); }
    if (link === sites[ks][2] && init.headers?.Accept === 'text/html') {
      calls.page++;
      return mock.page(init.signal);
    }
    if (link === media || ((!shared || mock.probe) && link === samples.douyin.video_url)) { calls.media++; return missing(); }
    if (sites.some(([, ,input])=>link===input)) { calls.links++; return mock.link(calls.links); }
    unexpected.push(link);
    throw Error('Unregistered external fetch');
  });
  t.after(() => {
    const ledger = db.prepare('SELECT count(*) AS attempts, total(estimated) AS reserved, count(upstream_http) AS confirmed FROM rf_attempt').get();
    t.diagnostic(JSON.stringify({...calls,...ledger}));
    assert.deepEqual(unexpected, []);
  });
  const common={REDFOX_BUDGET_DB:store, REDFOX_SHARED_BUDGET:'1', REDFOX_NETWORK_SECRET:'joint-test', REDFOX_API_KEY:'mock', TURNSTILE_DISABLED:'1'};
  if (!shared) delete common.REDFOX_SHARED_BUDGET;
  const handlers=await Promise.all(sites.map(async ([repo,domain,input],i)=>{
    const origin='https://'+domain+'.pages.dev';
    const env={...common, PARSE_DB:locals[i]};
    const headers={'cf-connecting-ip':'2001:db8:1:2::'+(i+1),'Content-Type':'application/json', Origin:origin};
    if (repo==='alljiexi') return (id=crypto.randomUUID(),extra={})=>onRequestPost({env:{...env,TURNSTILE_SECRET_KEY:'mock'},
      request:new Request(origin+'/api/parse',{method:'POST',headers:{...headers,...extra,'Idempotency-Key':id},body:JSON.stringify({url:input,turnstile:'mock'})})});
    const file=new URL('../../../'+repo+'/_worker.js',import.meta.url);
    const canonical=readFileSync(new URL('../client.mjs',import.meta.url),'utf8').split('\nexport {')[0];
    assert(readFileSync(file,'utf8').endsWith(canonical),'budget client drift in '+repo);
    const worker=(await import(file)).default;
    return (id=crypto.randomUUID(),extra={})=>worker.fetch(new Request(origin+'/api/parse?url='+encodeURIComponent(input),{headers:{...headers,...extra,'Idempotency-Key':id}}),mock.reject ? {...env,TURNSTILE_SITE_KEY:'mock',TURNSTILE_SECRET_KEY:'mock'} : env,{waitUntil(){}});
  }));
  return {handlers, db, store, locals, mock, calls, advance, start};
}

test('six public handlers share one budget across isolated site quota databases', async t=>{
  const {handlers, db, calls, advance, mock} = await fixture(t);
  db.exec('UPDATE rf_day SET network_limit=6');
  await Promise.all(handlers.map(run=>run()));
  assert.equal(calls.paid,6);
  assert.equal(db.prepare('SELECT count(DISTINCT site) n FROM rf_attempt').get().n,6);
  advance(60000);
  const results=await Promise.all(handlers.map(run=>run()));
  assert.deepEqual(results.map(r=>r.status),[429,429,429,429,429,429]);
  assert(results.every(r=>Number(r.headers.get('Retry-After'))>0));
  assert(results.every(r=>r.headers.get('Retry-After') === '43140'));
  assert.equal(calls.paid,6);

  advance(60000);
  mock.page = () => Response.json({srcNoMark:media});
  const free = await handlers[ks]();
  assert.equal(free.status,200);
  assert.equal((await free.json()).source,'scrape');
  assert.equal(calls.paid,6);
  assert.equal(db.prepare('SELECT count(*) n FROM rf_attempt').get().n,6);
});

async function exhausted(t, time) {
  const f = await fixture(t, time);
  f.db.exec('UPDATE rf_day SET daily_points=0');
  t.after(() => {
    assert.equal(f.calls.paid, 0);
    assert.equal(f.db.prepare('SELECT count(*) n FROM rf_attempt').get().n, 0);
  });
  return f;
}

async function checkError(response, status, message, seconds) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  const body = await response.json();
  assert.equal(body.ok, false);
  assert.match(body.error, message);
  assert.equal(response.headers.get('Retry-After'), String(seconds));
}

function checkSlot(local, start, used = 0) {
  const rows = local.db.prepare('SELECT k,n,last FROM rate_counter ORDER BY k').all();
  const counter = rows.find(r => !r.k.startsWith('rf_hold:'));
  assert.equal(counter.last, start);
  assert.equal(counter.n, used);
  assert.equal(rows.find(r => r.k === 'rf_hold:'+counter.k).n, 0);
}

// Advance at completion of a real SQLite statement, before its result reaches the handler.
function delayQuery(store, pattern, tick) {
  const prepare = store.prepare;
  store.prepare = sql => {
    const statement = prepare(sql);
    if (!pattern.test(sql)) return statement;
    return {bind(...args) {
      const bound = statement.bind(...args);
      return {async first() {
        const result = await bound.first();
        tick();
        return result;
      }};
    }};
  };
}

for (const [i,[repo]] of sites.entries()) {
  test(repo+' returns the remaining budget wait at noon', async t => {
    const f = await exhausted(t);
    await checkError(await f.handlers[i](), 429, /共享上游额度/, 43200);
    checkSlot(f.locals[i], f.start);
  });

  test(repo+' respects its own cooldown across midnight', async t => {
    const f = await exhausted(t, '23:59:50');
    const run = f.handlers[i];
    await checkError(await run(), 429, /共享上游额度/, i === yt ? 10 : 60);
    if (i === yt) {
      f.advance(1000);
      await checkError(await run(), 429, /共享上游额度/, 9);
      return;
    }
    const {page,links} = f.calls;
    f.advance(59999);
    const blocked = await run();
    assert.equal(blocked.status, 429);
    assert.match((await blocked.json()).error, /太频繁/);
    assert.equal(blocked.headers.get('Retry-After'), '1');
    assert.deepEqual([f.calls.page,f.calls.links], [page,links]);
    checkSlot(f.locals[i], f.start);
    f.advance(1);
    // No budget row for the new day. Expiry cannot authorize dispatch.
    await checkError(await run(), 429, /共享上游额度/, 86350);
  });
}

test('D1 denial, owner lookup and local release all count before rounding', async t => {
  const f = await exhausted(t, '12:00:00.750');
  delayQuery(f.store, /INSERT INTO rf_attempt|SELECT owner/, () => f.advance(900));
  delayQuery(f.locals.at(-1), /SET n=n-1/, () => f.advance(1100));
  await checkError(await f.handlers.at(-1)(), 429, /共享上游额度/, 43197);
  assert.equal(Date.now()-f.start, 2900);
});

test('YouTube D1 denial spans midnight without starting a new day of waiting', async t => {
  const f = await exhausted(t, '23:59:58.500');
  delayQuery(f.store, /INSERT INTO rf_attempt|SELECT owner/, () => f.advance(900));
  await checkError(await f.handlers[yt](), 429, /共享上游额度/, 1);
  checkSlot(f.locals[yt], f.start);
  // No local cooldown. The next request must pass a new budget check.
  await checkError(await f.handlers[yt](), 429, /共享上游额度/, 86398);
});

test('a reservation that crosses midnight is retained without dispatch', async t => {
  const f = await fixture(t, '23:59:59.500');
  delayQuery(f.store, /INSERT INTO rf_attempt/, () => f.advance(1250));
  const r = await f.handlers.at(-1)();
  assert.equal(f.calls.paid, 0);
  assert.deepEqual({...f.db.prepare('SELECT day,estimated,upstream_http FROM rf_attempt').get()},
    {day,estimated:2,upstream_http:null});
  await checkError(r, 429, /共享上游额度/, 59);
});

for (const [time, failure, wait] of [
  ['12:00:00','404',43180], ['23:59:50','404',40],
  ['23:59:50','empty',40], ['23:59:50','network',40], ['23:59:50','timeout',40],
]) {
  test('Kuaishou '+failure+' after 20s starting at '+time, async t => {
    const f = await exhausted(t, time);
    // A canonical work URL needs no link resolution. Keep the same total
    // elapsed time by simulating a delayed shared budget decision.
    const decisionMs = failure === 'timeout' ? 0 : 1000;
    if (decisionMs) delayQuery(f.store, /INSERT INTO rf_attempt/, () => f.advance(decisionMs));
    let aborted = false;
    f.mock.page = signal => {
      f.advance(20000 - decisionMs);
      aborted = signal.aborted;
      if (failure === 'timeout') {
        signal.throwIfAborted();
      }
      if (failure === 'network') throw new TypeError('offline');
      return failure === 'empty' ? new Response('<html></html>') : missing();
    };
    const response = await f.handlers[ks]();
    assert.equal(f.calls.page, 1);
    assert.equal(Date.now()-f.start, 20000);
    assert.equal(aborted, failure === 'timeout');
    checkSlot(f.locals[ks], f.start);
    await checkError(response, 429, /共享上游额度/, wait);
  });
}

test('old budget and cooldown both expired, no roll forward to another midnight', async t => {
  const f = await exhausted(t, '23:59:50');
  // Model a late completion even after the abort signal.
  f.mock.page = () => { f.advance(61000); return missing(); };
  await checkError(await f.handlers[ks](), 429, /共享上游额度/, 1);
});

test('Kuaishou uses admission time even when the local SQL result arrives late', async t => {
  const f = await exhausted(t, '23:59:50');
  delayQuery(f.locals[ks], /INSERT INTO rate_counter \(k, n, last/, () => f.advance(1500));
  f.mock.page = () => { f.advance(20000); return missing(); };
  const response = await f.handlers[ks]();
  checkSlot(f.locals[ks], f.start);
  assert.equal(Date.now()-f.start, 21500);
  await checkError(response, 429, /共享上游额度/, 39);
});

test('upstream HTTP 429 uses the short rate limit, never the daily reset', async t => {
  const f = await fixture(t);
  f.mock.paid = () => new Response('slow down', {status:429});
  await checkError(await f.handlers[yt](), 429, /上游解析服务暂时限流/, 60);
  f.mock.page = () => { f.advance(20000); return missing(); };
  const response = await f.handlers[ks]();
  assert.equal(f.calls.paid, 2);
  assert.equal(f.db.prepare('SELECT count(*) n FROM rf_attempt WHERE upstream_http=429').get().n, 2);
  checkSlot(f.locals[ks], f.start);
  await checkError(response, 429, /上游解析服务暂时限流/, 40);
});

test('Kuaishou replay after cooldown returns 409 before free fallback', async t => {
  const f = await fixture(t);
  const run = f.handlers[ks];
  f.mock.paid = () => Response.json({code:2000,data:{srcNoMark:media}});
  assert.equal((await run('same')).status, 200);
  f.advance(60000);
  f.mock.page = () => Response.json({srcNoMark:media});
  await checkError(await run('same'), 409, /请勿重复提交/, 60);
  assert.deepEqual([f.calls.paid,f.calls.page,f.calls.links], [1,0,0]);
  checkSlot(f.locals[ks], Date.now(), 1);
});

for (const success of [false,true]) {
  test('Kuaishou storage error with free success='+success, async t => {
    const f = await fixture(t);
    f.store.prepare = () => { throw Error('shared D1 unavailable'); };
    f.mock.page = () => {
      f.advance(20000);
      return success ? Response.json({srcNoMark:media}) : missing();
    };
    const response = await f.handlers[ks]();
    assert.deepEqual([f.calls.paid,f.calls.page], [0,1]);
    checkSlot(f.locals[ks], f.start, Number(success));
    if (success) {
      assert.equal(response.status, 200);
      assert.equal((await response.json()).source, 'scrape');
    } else {
      await checkError(response, 503, /共享上游保护暂不可用/, 40);
    }
  });
}

test('Kuaishou parallel requests at 29 successes keep the last slot until a free success', async t => {
  const f = await exhausted(t);
  const run = f.handlers[ks], local = f.locals[ks];
  await checkError(await run(), 429, /共享上游额度/, 43200);
  local.db.exec("UPDATE rate_counter SET n=29 WHERE k LIKE 'kuaishou:%'");
  f.advance(60000);
  const responses = await Promise.all(Array.from({length:8}, () => run()));
  const waits = responses.map(r => r.headers.get('Retry-After'));
  assert.ok(responses.every(r => r.status === 429));
  assert.equal(waits.filter(w => w === '60').length, 7);
  assert.equal(waits.filter(w => w === '43140').length, 1);
  assert.deepEqual([f.calls.page,f.calls.links], [2,0]);
  checkSlot(local, Date.now(), 29);
  f.advance(60000);
  f.mock.page = () => Response.json({srcNoMark:media});
  const free = await run();
  assert.equal(free.status, 200);
  assert.equal((await free.json()).source, 'scrape');
  checkSlot(local, Date.now(), 30);
  f.advance(60000);
  const denied = await run();
  assert.equal(denied.status, 429);
  assert.match((await denied.json()).error, /今日解析次数已用完/);
  assert.equal(denied.headers.get('Retry-After'), '43020');
  assert.deepEqual([f.calls.page,f.calls.links], [3,0]);
});

test('默认模式下六站均可直连上游，无需开通共享预算或写入预占', async t => {
  const {handlers, db, calls, mock} = await fixture(t, '12:00:00', false);
  db.exec('UPDATE rf_control SET enabled=0; DELETE FROM rf_day');
  for (const [i,run] of handlers.entries()) {
    const data = samples[sites[i][3]];
    const url = data.resources?.[0].url || data.video_url || data.srcNoMark;
    mock.paid = () => Response.json({code:2000,data});
    const response = await run();
    const body = await response.text();
    assert.equal(response.status, 200, sites[i][0]+': '+body);
    assert.ok(body.includes(url), body);
  }
  assert.equal(calls.paid, sites.length);
  assert.equal(db.prepare('SELECT count(*) n FROM rf_attempt').get().n,0);
});

async function renewal(t, i) {
  const f = await fixture(t);
  const local = f.locals[i].db;
  f.mock.probe = true;
  local.exec('CREATE TABLE media_guard(k TEXT PRIMARY KEY, exp INTEGER NOT NULL)');
  f.db.exec("UPDATE rf_price SET receipt_field='fee',receipt_scale=100");
  f.mock.paid = () => Response.json({code:2000,fee:0.01,data:samples[sites[i][3]]});
  const send = ticket => f.handlers[i](crypto.randomUUID(),{'X-Jx-Task':'1','X-Turnstile-Token':'mock',...ticket && {'X-Jx-Renew':ticket}});
  const first = await send();
  assert.equal(first.status,200,await first.text());
  const id = first.headers.get('X-Jx-Renew');
  assert.ok(id);
  assert.equal(Number(first.headers.get('X-Jx-Server-Time')),f.start);
  assert.equal(Number(first.headers.get('X-Jx-Valid-For')),3600000);
  const retry = () => send(id);
  const totals = () => ({...f.db.prepare('SELECT count(*) n,sum(estimated) held,sum(actual) paid,count(upstream_http) confirmed FROM rf_attempt').get()});
  const usage = () => local.prepare("SELECT sum(n) n FROM rate_counter WHERE k NOT LIKE 'rf_hold:%'").get().n;
  return {...f,retry,totals,usage};
}

for (const [i,[repo]] of sites.entries()) test(repo+' normal + concurrent renewal: one site debit, two billed calls', async t=>{
  const f = await renewal(t,i);
  f.mock.reject = true;
  const denied = await f.retry();
  assert.equal(denied.status,403);
  assert.equal(denied.headers.get('X-Jx-Renew-State'),'unconsumed');
  assert.equal(f.calls.paid,1);
  f.mock.reject = false;
  const pair = await Promise.all([f.retry(),f.retry()]);
  assert.deepEqual(pair.map(r=>r.status).sort(),[200,409]);
  const accepted = pair.find(r=>r.ok);
  assert.equal(accepted.headers.get('X-Jx-Refreshed'),'1');
  assert.equal(accepted.headers.get('X-Jx-Renew'),null);
  assert.equal((await f.retry()).status,409);
  assert.equal(f.usage(),1);
  assert.equal(f.calls.paid,2);
  assert.deepEqual(f.totals(),{n:2,held:4,paid:2,confirmed:2});
});

for (const mode of ['budget','delete acknowledgement lost','upstream 429','unknown receipt','transport loss']) {
  test('renewal remains closed after '+mode, async t=>{
    const i = sites.length - 1;
    const f = await renewal(t,i);
    if (mode==='budget') f.db.exec('UPDATE rf_day SET daily_points=2');
    if (mode==='delete acknowledgement lost') delayQuery(f.locals[i],/DELETE FROM media_guard/,()=>{throw Error('ack lost');});
    if (mode==='upstream 429') f.mock.paid = () => Response.json({fee:0},{status:429});
    if (mode==='unknown receipt') f.mock.paid = () => Response.json({code:4001});
    if (mode==='transport loss') f.mock.paid = () => {throw Error('lost');};
    const response = await f.retry();
    assert.ok(!response.ok);
    if (['budget','upstream 429'].includes(mode)) assert.equal(response.status,429);
    assert.equal(response.headers.get('X-Jx-Renew-State'),null);
    assert.equal(response.headers.get('X-Jx-Renew'),null);
    assert.equal((await f.retry()).status,409);
    const n = ['budget','delete acknowledgement lost'].includes(mode) ? 1 : 2;
    assert.equal(f.calls.paid,n);
    assert.equal(f.usage(),1);
    assert.deepEqual(f.totals(),{n,held:n*2,paid:1,confirmed:mode==='transport loss'?1:n});
    if (['unknown receipt','transport loss'].includes(mode))
      assert.equal(f.db.prepare('SELECT enabled FROM rf_control').get().enabled,0);
  });
}


for (const [i, [repo]] of sites.entries()) test(repo+' verified renewal works at the daily quota limit', async t => {
  const f = await renewal(t, i);
  const local = f.locals[i].db;
  const full = local.prepare("UPDATE rate_counter SET n=30 WHERE n=1 AND k NOT LIKE 'rf_hold:%'").run();
  assert.equal(full.changes, 1);
  assert.equal(f.usage(), 30);
  const accepted = await f.retry();
  assert.equal(accepted.status, 200, await accepted.text());
  assert.equal(accepted.headers.get('X-Jx-Refreshed'), '1');
  assert.equal(f.usage(), 30);
  assert.equal((await f.retry()).status, 409);
  f.advance(61000);
  const normal = await f.handlers[i]();
  assert.equal(normal.status, 429);
  assert.equal(f.calls.paid, 2);
  assert.deepEqual(f.totals(), { n:2, held:4, paid:2, confirmed:2 });
});
