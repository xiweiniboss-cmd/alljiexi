// Run with seven sibling checkouts. Exercise each site's public parse handler.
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
test('six public handlers share one budget across isolated site quota databases', async t=>{
  let now=Date.parse(day+'T12:00:00+08:00');
  t.mock.method(Date,'now',()=>now);
  const store=budgetDB(), db=store.db;
  db.exec('UPDATE rf_day SET network_limit=6');
  const allowed=new Set();
  for (const [,,,suffix] of sites) {
    const path='/story/api/parseWork/videoDownload/'+suffix;
    db.prepare('INSERT OR IGNORE INTO rf_price(path,points) VALUES(?,2)').run(path);
    allowed.add('https://redfox.hk'+path);
  }
  const ks = sites.findIndex(([repo]) => repo === 'kuaishoujiexi');
  const media = 'https://v.kwaicdn.com/example.mp4';
  let freePageAvailable = false;
  let paid=0;
  t.mock.method(globalThis,'fetch',async url=>{
    if (String(url)==='https://challenges.cloudflare.com/turnstile/v0/siteverify')
      return Response.json({success:true,hostname:'alljiexi.pages.dev',action:'parse'});
    if (allowed.has(String(url))) { paid++; return Response.json({code:4001}); }
    if (freePageAvailable && String(url) === sites[ks][2]) return Response.json({srcNoMark:media});
    if (String(url) === media) return new Response('',{status:404});
    if (sites.some(([, ,link])=>String(url)===link)) return new Response('',{status:404});
    throw Error('Unregistered external fetch');
  });
  const common={REDFOX_BUDGET_DB:store, REDFOX_NETWORK_SECRET:'joint-test', REDFOX_API_KEY:'mock', TURNSTILE_DISABLED:'1'};
  const handlers=await Promise.all(sites.map(async ([repo,domain,input],i)=>{
    const origin='https://'+domain+'.pages.dev';
    const env={...common, PARSE_DB:sqliteD1()};
    const headers={'cf-connecting-ip':'2001:db8:1:2::'+(i+1),'Content-Type':'application/json', Origin:origin};
    if (repo==='alljiexi') return ()=>onRequestPost({env:{...env,TURNSTILE_SECRET_KEY:'mock'},
      request:new Request(origin+'/api/parse',{method:'POST',headers:{...headers,'Idempotency-Key':crypto.randomUUID()},body:JSON.stringify({url:input,turnstile:'mock'})})});
    const file=new URL('../../../'+repo+'/_worker.js',import.meta.url);
    const canonical=readFileSync(new URL('../client.mjs',import.meta.url),'utf8').split('\nexport {')[0];
    assert(readFileSync(file,'utf8').endsWith(canonical),'budget client drift in '+repo);
    const worker=(await import(file)).default;
    return ()=>worker.fetch(new Request(origin+'/api/parse?url='+encodeURIComponent(input),{headers:{...headers,'Idempotency-Key':crypto.randomUUID()}}),env,{waitUntil(){}});
  }));
  await Promise.all(handlers.map(run=>run()));
  assert.equal(paid,6);
  assert.equal(db.prepare('SELECT count(DISTINCT site) n FROM rf_attempt').get().n,6);
  now+=60000;
  const results=await Promise.all(handlers.map(run=>run()));
  assert.deepEqual(results.map(r=>r.status),[429,429,429,429,429,429]);
  assert(results.every(r=>Number(r.headers.get('Retry-After'))>0));
  assert.equal(paid,6);

  now += 60000;
  freePageAvailable = true;
  const free = await handlers[ks]();
  assert.equal(free.status,200);
  assert.equal((await free.json()).source,'scrape');
  assert.equal(paid,6);
  assert.equal(db.prepare('SELECT count(*) n FROM rf_attempt').get().n,6);
});
