// Run with Node 24 + miniflare@5.20261208.1 and six sibling checkouts.
// Every outbound service is replaced. Synthetic inputs, ephemeral D1 only.
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { cases } from './raw-cases.mjs';

const read = path => readFileSync(new URL(path, import.meta.url),'utf8');
const canonical = read('../client.mjs').split('\nexport {')[0];
const sites = ['alljiexi','douyinqushuiyintest','bilibilishipinjiexitest','kuaishoujiexi',
  'xiaohongshuqushuiyintest','youtubejiexisite','alljiexi'];
const path = '/story/api/parseWork/videoDownload/bilibili';
const day = '2026-12-01';
const ddl = read('../schema.sql').replace(/--.*/g,'').trim().split(/;\s*(?=CREATE|INSERT)/);
const output = row => console.log(JSON.stringify(row));

async function run(compatibilityDate) {
  const dir = mkdtempSync(join(tmpdir(),'rf-local-'));
  let mf, db, clients, calls, active, peak, reply, unexpected = 0;
  const outboundService = async req => {
    if (req.url !== 'https://redfox.hk'+path) {
      unexpected++;
      return new Response(null,{status:503});
    }
    peak = Math.max(peak, ++active);
    try { return new Response(await reply(++calls)); }
    finally { active--; }
  };
  const workers = sites.map((site,i) => {
    let source = canonical;
    if (site !== 'alljiexi') {
      const file = read('../../../'+site+'/_worker.js');
      assert(file.endsWith(canonical),site);
      source = file.slice(-canonical.length);
    }
    return {
      name:'site'+i, modules:true, compatibilityDate, compatibilityFlags:[],
      d1Databases:{REDFOX_BUDGET_DB:'offline-only'},outboundService,
      bindings:{REDFOX_SHARED_BUDGET:'1', REDFOX_NETWORK_SECRET:'test-only'},
      script:source+`
        let instance;
        Date.now = () => Date.parse('${day}T03:00:00Z');
        export default {async fetch(req,env) {
          if (req.url.endsWith('/instance')) return new Response(instance ??= crypto.randomUUID());
          const headers = {'CF-Connecting-IP':req.headers.get('network'),
            'Idempotency-Key':req.headers.get('operation')};
          const client = redfoxClient(new Request(req.url,{headers}),env,'${site}');
          try {
            const res = await client('https://redfox.hk${path}',{method:'POST',body:'mock'});
            return new Response(await res.text(),{status:res.status});
          } catch(e) {
            return new Response(null,{status:e.protectedStatus || 500});
          }
        }}`
    };
  });
  async function start() {
    mf = new Miniflare({...convertV4MiniflareOptions({workers,cf:{}}),resourcePersistencePath:dir});
    db = await mf.getD1Database('REDFOX_BUDGET_DB','site0');
    clients = await Promise.all(workers.map(w=>mf.getWorker(w.name)));
    const ids = await Promise.all(clients.map(async c=>(await c.fetch('https://local.test/instance')).text()));
    assert.equal(new Set(ids).size,workers.length);
    return ids;
  }
  async function send(site=0,operation=crypto.randomUUID(),network='192.0.2.1') {
    const res = await clients[site].fetch('https://local.test/',{headers:{operation,network}});
    return {status:res.status,body:await res.text()};
  }
  const exec = (...sql) => db.batch(sql.map(q=>db.prepare(q)));
  async function reset(points=100,daily=2000,network=200) {
    assert(!active);
    calls=active=peak=0;
    reply=()=> '{"fee":0.29}';
    await exec('DELETE FROM rf_attempt','UPDATE rf_control SET enabled=1',
      'UPDATE rf_price SET points='+points,
      'UPDATE rf_day SET daily_points='+daily+',network_limit='+network);
  }
  const totals = () => db.prepare(`SELECT COUNT(*) grants, SUM(estimated) held, SUM(actual) actual,
    COUNT(actual) known, COUNT(upstream_http) responses, COUNT(DISTINCT site) sites,
    (SELECT enabled FROM rf_control) enabled FROM rf_attempt`).first();
  async function stats(label,n) {
    const t=await totals();
    output({compatibilityDate,label,n,calls,peak,...t});
    assert.equal(t.grants,calls);
    assert.equal(t.responses,calls);
    return t;
  }
  async function waitFor(n) {
    for (let i=0;i<500 && calls<n;i++) await sleep(10);
    assert.equal(calls,n);
  }
  try {
    const ids = await start();
    for (const stmt of ddl) await db.prepare(stmt).run();
    await exec("INSERT INTO rf_price VALUES('"+path+"',100,'fee',100)",
      "INSERT INTO rf_day VALUES('"+day+"',1,30,2000,10500,500)");
    for (const [name,wire,expected] of cases) {
      await reset();
      reply=()=>wire;
      const r=await send();
      assert.equal(r.status,200,name);
      assert.equal(r.body,wire,name);
      const t=await totals();
      assert.equal(t.actual,expected,name);
      assert.equal(t.held,100,name);
      assert.equal(t.responses,1,name);
      assert.equal(t.enabled,expected===null||expected>100 ? 0 : 1,name);
      if (!t.enabled) assert.equal((await send(1)).status,429,name);
      assert.equal(calls,1,name);
    }
    output({compatibilityDate,rawPassed:cases.length,instances:ids.length});
    for (const [label,n,max] of [['single',2,2],['single',10,10],['single',50,20],['single',100,20],
      ['multi',100,20],['network',100,6],['reserve',120,100],['replay',50,1]]) {
      await reset(100,label==='reserve'?20000:2000,label==='network'?6:200);
      const gate=Promise.withResolvers();
      reply=async()=>{await gate.promise;return '{"fee":0.29}'};
      const batch=Promise.all(Array.from({length:n},(_,i)=>label==='replay'?
        send(i%2?6:0,'one-operation'):send(label==='single'?0:i%6)));
      try {await waitFor(max)} finally {gate.resolve()}
      const results=await batch;
      assert.equal(results.filter(r=>r.status===200).length,max);
      assert(results.every(r=>r.status===200||r.status===(label==='replay'?409:429)));
      const t=await stats(label,n);
      assert.equal(peak,max);
      assert.equal(t.actual,29*max);
      assert.equal(t.held,100*max);
      assert.equal(t.enabled,1);
    }
    await reset();
    const gate=Promise.withResolvers(), bad=Promise.withResolvers();
    reply=async k=>k===1?bad.promise:gate.promise;
    const first=send(0);
    await waitFor(1);
    const pending=Promise.all([1,2,3,4,5].map(i=>send(i)));
    try {
      await waitFor(6);
      bad.resolve('{"fee":0.29,"fee":0}');
      assert.equal((await first).status,200);
      assert.equal((await totals()).enabled,0);
      const more=await Promise.all(Array.from({length:100},(_,i)=>send(i%7)));
      assert(more.every(r=>r.status===429));
      assert.equal(calls,6);
      assert.equal(active,5);
    } finally {gate.resolve('{"fee":0.29}')}
    assert((await pending).every(r=>r.status===200));
    const t=await stats('fuse+100',106);
    assert.deepEqual(t,{grants:6,held:600,actual:145,known:5,responses:6,sites:6,enabled:0});
    await mf.dispose();
    const nextIds=await start();
    assert(nextIds.every(id=>!ids.includes(id)));
    assert.equal((await send(2)).status,429);
    assert.deepEqual(await totals(),t);
    await exec('UPDATE rf_control SET enabled=1');
    reply=()=>'{"fee":0.10}';
    assert.equal((await send(2)).status,200);
    assert.equal((await stats('restart+manual-reopen',108)).actual,155);
    await reset();
    await exec(`CREATE TRIGGER reject_confirmation BEFORE UPDATE ON rf_attempt
      BEGIN SELECT RAISE(ABORT,'injected confirmation fault'); END`);
    reply=()=>'{"fee":';
    assert.equal((await send()).status,503);
    assert.equal((await send(1)).status,429);
    assert.equal(calls,1);
    const failed=await totals();
    assert.deepEqual(failed,{grants:1,held:100,actual:null,known:0,responses:0,sites:1,enabled:0});
    output({compatibilityDate,label:'D1 confirmation fault',calls,peak,...failed});
    await exec('DROP TRIGGER reject_confirmation');
    // Run the production overlay after the original unconstrained parallel tests.
    await reset();
    await exec('UPDATE rf_control SET enabled=0');
    for (const q of read('../production.sql').replace(/--.*/g,'').trim().split(/;\s*(?=CREATE)/))
      await db.prepare(q).run();
    for (const n of [2,10,50,100]) {
      await reset();
      const held=Promise.withResolvers();
      reply=()=>held.promise;
      const first=send(0);
      try {
        await waitFor(1);
        const contenders=await Promise.all(Array.from({length:n-1},(_,i)=>send((i+1)%7)));
        assert(contenders.every(r=>r.status===429));
        assert.equal(calls,1);
      } finally { held.resolve('{"fee":0.29}') }
      assert.equal((await first).status,200);
      const t=await stats('production-overlap',n);
      assert.deepEqual(t,{grants:1,held:100,actual:29,known:1,responses:1,sites:1,enabled:1});
    }
    await reset();
    // Reject BOTH updates, then restore write access. No compensating write
    // can succeed. The pre-existing unresolved row has to stop all six sites.
    await exec(`CREATE TRIGGER outage_bill BEFORE UPDATE ON rf_attempt
      BEGIN SELECT RAISE(ABORT,'offline'); END`,
      `CREATE TRIGGER outage_control BEFORE UPDATE ON rf_control
      BEGIN SELECT RAISE(ABORT,'offline'); END`);
    reply=()=>'{"fee":0,"fee":0.29}';
    assert.equal((await send(1,'stale')).status,503);
    await exec('DROP TRIGGER outage_bill','DROP TRIGGER outage_control');
    const fault=await totals();
    assert.deepEqual(fault,{grants:1,held:100,actual:null,known:0,responses:0,sites:1,enabled:1});
    await mf.dispose();
    const restarted=await start();
    assert(restarted.every(id=>!nextIds.includes(id)));
    assert.equal((await send(1,'stale')).status,409);
    const after=await Promise.all(Array.from({length:100},(_,i)=>send(i%7)));
    assert(after.every(r=>r.status===429));
    assert.equal(calls,1);
    assert.deepEqual(await totals(),fault);
    output({compatibilityDate,label:'production-outage-restart',calls,peak,blocked:after.length,...fault});
    // Explicit offline reconciliation before opening the global switch.
    await exec('UPDATE rf_control SET enabled=0',
      'UPDATE rf_attempt SET actual=29 WHERE upstream_http IS NULL AND actual IS NULL');
    assert.equal((await send(4)).status,429);
    await exec('UPDATE rf_control SET enabled=1');
    reply=()=>'{"fee":0.29}';
    assert.equal((await send(4)).status,200);
    assert.equal(calls,2);
    assert.equal((await totals()).actual,58);
    assert.equal(unexpected,0);
  } finally {
    await mf?.dispose();
    rmSync(dir,{recursive:true,force:true});
  }
}
for (const date of ['2024-01-01','2026-12-08']) await run(date);
