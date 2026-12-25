// Full public routes, with shared site quota D1 and one common budget D1.
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const read = path=>readFileSync(new URL(path,import.meta.url),'utf8');
const sites = [
  ['alljiexi','alljiexi','https://b23.tv/abc','bilibili'],
  ['douyinqushuiyintest','douyinqushuiyin','https://www.douyin.com/video/7300000000000000001','douyin'],
  ['bilibilishipinjiexitest','bilibilishipinjiexi','https://www.bilibili.com/video/BV1xx411c7mD','bilibili'],
  ['kuaishoujiexi','kuaishoujiexi','https://www.kuaishou.com/short-video/3xabcdefghijk','kuaishou'],
  ['xiaohongshuqushuiyintest','xiaohongshuqushuiyin','https://www.xiaohongshu.com/explore/0123456789abcdef01234567','xhs'],
  ['youtubejiexisite','youtubejiexisite','https://youtu.be/dQw4w9WgXcQ','youtube']
];
const path='/story/api/parseWork/videoDownload/';
const bindings={REDFOX_SHARED_BUDGET:'1', REDFOX_NETWORK_SECRET:'mock',REDFOX_API_KEY:'mock',TURNSTILE_SECRET_KEY:'mock',TURNSTILE_SITE_KEY:'mock'};
const module=(path,contents)=>({path,contents,type:'ESModule'});
const rootModules=[
  module('mock.mjs',`import {onRequestPost} from './functions/api/parse.js';
    export default {fetch(request,env){ // Miniflare's local RPC proxy rejects external Origin headers.
      const headers = new Headers(request.headers);
      headers.set('Origin',new URL(request.url).origin);
      return onRequestPost({request:new Request(request,{headers}),env}); }}`),
  ...['functions/api/parse.js','budget/client.mjs','lib/admission.mjs','lib/hosts.mjs','public/parse-quota.js',
    'public/detect.mjs','public/sites.mjs'].map(p=>module(p,read('../../'+p)))
];
const clock="Date.now=()=>Date.parse('2026-12-01T04:00:00Z');\n";
rootModules[0].contents=clock+rootModules[0].contents;
let paid=0, verified=0, mode='normal';
const dates=['2026-11-15','2026-10-06','2026-10-07','2026-10-23','2026-10-06','2026-10-26'];
const workers=sites.map(([repo,domain,input,suffix],i)=>({
  name:repo,compatibilityDate:dates[i],compatibilityFlags:[],bindings,
  d1Databases:{REDFOX_BUDGET_DB:'shared',PARSE_DB:'quota'},
  modules:i?[module('worker.mjs',clock+read('../../../'+repo+(repo==='youtubejiexisite'?'/dist':'')+'/_worker.js'))]:rootModules,
  outboundService:async req=>{
    if (req.url==='https://challenges.cloudflare.com/turnstile/v0/siteverify') {
      verified++;
      return Response.json({success:true,hostname:domain+'.pages.dev',action:'parse'});
    }
    if (req.url==='https://redfox.hk'+path+suffix) {
      paid++;
      if (mode==='bad') return new Response('{"fee":0.29,"fee":0,"code":4001}');
      if (mode==='normal') return new Response('{"fee":0.29,"code":2000,"data":{"videoUrl":"https://media.test/test.mp4"}}');
      return new Response('{"fee":0.01,"code":4001}');
    }
    return new Response(null,{status:404});
  }
}));
const mf=new Miniflare(convertV4MiniflareOptions({workers,cf:{}}));
try {
  const db=await mf.getD1Database('REDFOX_BUDGET_DB','alljiexi');
  for(const q of read('../schema.sql').replace(/--.*/g,'').trim().split(/;\s*(?=CREATE|INSERT)/))
    await db.prepare(q).run();
  await db.prepare('UPDATE rf_control SET enabled=1').run();
  await db.prepare("INSERT INTO rf_day VALUES('2026-12-01',1,30,2000,2050,50)").run();
  const send=await Promise.all(sites.map(async ([repo,domain,input,suffix],i)=>{
    await db.prepare("INSERT OR IGNORE INTO rf_price VALUES(?,100,'fee',100)").bind(path+suffix).run();
    const local=await mf.getD1Database('PARSE_DB',repo);
    if (!i) await local.exec(`CREATE TABLE rate_counter(k TEXT PRIMARY KEY,n INTEGER NOT NULL DEFAULT 0,last INTEGER NOT NULL DEFAULT 0,exp INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE blocklist(type TEXT,value TEXT,note TEXT DEFAULT '',created_at INTEGER DEFAULT 0,PRIMARY KEY(type,value));
CREATE TABLE parse_log(id INTEGER PRIMARY KEY,ts INTEGER,site TEXT,url TEXT,ok INTEGER,status INTEGER,reason TEXT,ip TEXT,country TEXT,region TEXT,city TEXT,device_id TEXT,ua TEXT,fp TEXT);`);
    const client=await mf.getWorker(repo);
    return async(ip,token='mock')=>{
      const origin='https://'+domain+'.pages.dev';
      const headers={'CF-Connecting-IP':'192.0.2.'+ip,'Content-Type':'application/json',
        'Idempotency-Key':crypto.randomUUID(),'X-Turnstile-Token':token};
      const r=await client.fetch(origin+'/api/parse'+(i?'?url='+encodeURIComponent(input):''),
        i?{headers}:{method:'POST',headers,body:JSON.stringify({url:input,turnstile:token})});
      return {status:r.status,body:await r.text()};
    };
  }));
  assert.equal((await send[0](1,'')).status,403);
  assert.equal(paid,0);
  const normal=await send[0](1);
  assert.equal(normal.status,200,normal.body);
  assert.equal(JSON.parse(normal.body).items[0].url,'https://media.test/test.mp4');
  assert.equal((await send[0](1)).status,429);
  assert.equal(paid,1);
  mode='auth';
  const auth=await Promise.all(send.map(run=>run(2)));
  assert.equal(paid,7,JSON.stringify(auth));
  mode='bad';
  await send[1](3);
  assert.equal(paid,8);
  const blocked=await Promise.all(send.map(run=>run(4)));
  assert.deepEqual(blocked.map(r=>r.status),[429,429,429,429,429,429]);
  assert.equal(paid,8);
  assert.equal(verified,15);
  const totals=await db.prepare(`SELECT COUNT(DISTINCT site) sites, COUNT(actual) known,
    sum(estimated) held,sum(actual) actual,(SELECT enabled FROM rf_control) enabled FROM rf_attempt`).first();
  assert.deepEqual(totals,{sites:6,known:7,held:800,actual:35,enabled:0});
  console.log(JSON.stringify({paid,verified,blocked:blocked.map(r=>r.status),...totals}));
  // Apply the mandatory production interlock and simulate a reconciled restart.
  for (const sql of read('../production.sql').replace(/--.*/g,'').trim().split(/;\s*(?=CREATE)/))
    await db.prepare(sql).run();
  await db.prepare("UPDATE rf_attempt SET actual=29 WHERE actual IS NULL").run();
  await db.prepare('UPDATE rf_control SET enabled=1').run();
  mode='auth';
  for(const run of send) await run(5);
  assert.equal(paid,14);
  mode='bad';
  await send[2](6);
  assert.equal(paid,15);
  const stopped=await Promise.all(send.map(run=>run(7)));
  assert.deepEqual(stopped.map(r=>r.status),[429,429,429,429,429,429]);
  assert.equal(paid,15);
  assert.equal((await db.prepare('SELECT enabled FROM rf_control').first()).enabled,0);
  console.log(JSON.stringify({dates,flags:[],quota:'shared',verified,paid,strictBlocked:stopped.map(r=>r.status)}));
} finally { await mf.dispose(); }
