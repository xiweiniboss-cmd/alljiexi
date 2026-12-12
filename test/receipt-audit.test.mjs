import './helpers/offline.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { budgetDB, day, path } from './helpers/budget-d1.mjs';
import { redfoxClient } from '../budget/client.mjs';
import { cases } from '../budget/test/raw-cases.mjs';

function setup(t) {
  let clock=Date.parse(day+'T23:59:59+08:00');
  t.mock.method(Date,'now',()=>clock);
  const store=budgetDB(), db=store.db;
  t.after(()=>db.close());
  db.exec(`UPDATE rf_price SET points=100,receipt_field='fee',receipt_scale=100;
           UPDATE rf_day SET network_limit=1000,daily_points=50000,opening_points=60000`);
  const env={REDFOX_SHARED_BUDGET:'1', REDFOX_NETWORK_SECRET:'mock',REDFOX_BUDGET_DB:store};
  const f={
    store, db, wire:'{"fee":0.29}', calls:0,
    advance:()=>clock+=2000,
    send(id=crypto.randomUUID(),signal) {
      const headers={'cf-connecting-ip':'192.0.2.1','Idempotency-Key':id};
      return redfoxClient(new Request('https://local.test',{headers}),env,'test')(
        'https://redfox.hk'+path,{signal});
    },
    totals:()=>({...db.prepare(`SELECT count(*) n, sum(estimated) held, sum(actual) paid,
      count(upstream_http) confirmed,(SELECT enabled FROM rf_control) enabled FROM rf_attempt`).get()})
  };
  t.mock.method(globalThis,'fetch',async()=>{
    f.calls++;
    return typeof f.wire==='function'?f.wire():new Response(f.wire);
  });
  return f;
}

for (const [name,wire,expected] of cases) test('raw bill '+name, async t=>{
  const f=setup(t);
  f.wire=wire;
  const response=await f.send();
  assert.equal(await response.text(),wire);
  const enabled=expected===null||expected>100?0:1;
  assert.deepEqual(f.totals(),{n:1,held:100,paid:expected,confirmed:1,enabled});
  if (!enabled) await assert.rejects(f.send(),{protectedStatus:429});
  assert.equal(f.calls,1);
});

test('existing ledger units survive price changes; exact sums and no automatic credit',async t=>{
  const f=setup(t);
  f.db.exec('UPDATE rf_price SET receipt_scale=1');
  f.wire='{"fee":29}';
  await f.send();
  f.db.exec('UPDATE rf_price SET receipt_scale=100');
  for (const v of ['0.1','0.2']) {
    f.wire='{"fee":'+v+'}';
    await f.send();
  }
  assert.equal(f.totals().paid,59);
  f.wire='{"fee":0.01}';
  for (let i=0;i<200;i++) await f.send();
  assert.deepEqual(f.totals(),{n:203,paid:259,held:20300,confirmed:203,enabled:1});
  f.db.exec('UPDATE rf_day SET daily_points=20300');
  await assert.rejects(f.send(),{protectedStatus:429});
  assert.equal(f.calls,203);
  assert.equal(f.db.prepare("SELECT count(*) n FROM rf_attempt WHERE typeof(actual)!='integer'").get().n,0);
});

test('no receipt configured remains estimate-only; explicit numerical zero is known',async t=>{
  const f=setup(t);
  f.db.exec('UPDATE rf_price SET receipt_field=NULL');
  f.wire='{"fee":0}';
  await f.send();
  assert.equal(f.totals().paid,null);
  f.db.exec("UPDATE rf_price SET receipt_field='fee'");
  await f.send();
  assert.deepEqual(f.totals(),{n:2,paid:0,held:200,confirmed:2,enabled:1});
});

test('reject zero paid price, blank receipt key and unsafe scale before dispatch',async t=>{
  const f=setup(t);
  for (const change of ["points=0","points=1,receipt_field=''","receipt_field='fee',receipt_scale=9007199254740992"]) {
    f.db.exec('UPDATE rf_price SET '+change);
    await assert.rejects(f.send(),{protectedStatus:429});
  }
  assert.equal(f.calls,0);
  assert.equal(f.totals().n,0);
});

test('pre-dispatch cancellation or midnight during reservation releases only unsent permit',async t=>{
  const f=setup(t);
  await assert.rejects(f.send('pre',AbortSignal.abort()),{protectedStatus:502});
  const ctrl=new AbortController();
  const prepare=f.store.prepare;
  let after=()=>ctrl.abort();
  f.store.prepare=sql=>{
    if (!sql.includes('INSERT INTO rf_attempt')) return prepare(sql);
    return {bind:(...args)=>({first:async()=>{
      const row=await prepare(sql).bind(...args).first();
      assert.equal(f.totals().n,1);
      after();
      return row;
    }})};
  };
  await assert.rejects(f.send('abort',ctrl.signal),{protectedStatus:502});
  after=f.advance;
  await assert.rejects(f.send('expire'),{protectedStatus:429,retry:1});
  assert.equal(f.calls,0);
  assert.equal(f.totals().n,0);
});

for (const fail of ['stream','send','batch','confirm','late commit','lost acknowledgement']) {
  test('shared stop with full reservation on '+fail,async t=>{
    const f=setup(t);
    let late;
    if (fail==='stream') f.wire=()=>new Response(new ReadableStream({start(c){c.error(Error('lost'))}}));
    if (fail==='send') f.wire=()=>{throw Error('timeout')};
    if (fail==='batch') {
      f.wire='{"fee":';
      f.store.batch=async()=>{throw Error('transaction failed')};
    }
    if (['confirm','late commit','lost acknowledgement'].includes(fail)) {
      const prepare=f.store.prepare;
      f.store.prepare=sql=>{
        if (!sql.startsWith('UPDATE rf_attempt')) return prepare(sql);
        return {bind:(...args)=>({first:async()=>{
          late=()=>prepare(sql).bind(...args).first();
          if (fail==='late commit') return new Promise(()=>{});
          if (fail==='lost acknowledgement') await late();
          throw Error('D1 unavailable');
        }})};
      };
    }
    await assert.rejects(f.send(),{protectedStatus:['stream','send'].includes(fail)?502:503});
    if (fail==='late commit') await late();
    const committed=['late commit','lost acknowledgement'].includes(fail);
    if (committed) assert.equal(await late(),undefined); // repeat UPDATE is a no-op
    assert.deepEqual(f.totals(),{n:1,paid:committed?29:null,held:100,confirmed:+committed,enabled:0});
    await assert.rejects(f.send(),{protectedStatus:429});
    assert.equal(f.calls,1);
  });
}

test('timed-out permit later committed blocks replay without dispatch',async t=>{
  const f=setup(t), prepare=f.store.prepare;
  let late;
  f.store.prepare=sql=>({bind:(...args)=>({first:()=>{
    late=()=>prepare(sql).bind(...args).first();
    return new Promise(()=>{});
  }})});
  await assert.rejects(f.send('same'),{protectedStatus:503});
  f.store.prepare=prepare;
  await late();
  await assert.rejects(f.send('same'),{protectedStatus:409});
  assert.equal(f.calls,0);
  assert.deepEqual(f.totals(),{n:1,paid:null,held:100,confirmed:0,enabled:1});
});

test('fuse survives date switch; authorized old day receipt settles exactly once',async t=>{
  const f=setup(t);
  f.db.exec("INSERT INTO rf_day VALUES('2026-12-02',1,30,100,110,10)");
  const started=Promise.withResolvers(),finish=Promise.withResolvers();
  f.wire=()=>{started.resolve();return finish.promise};
  const pending=f.send();
  await started.promise;
  f.advance();
  f.wire='{"fee":0,"fee":1}';
  await f.send();
  finish.resolve(new Response('{"fee":0.58}'));
  await pending;
  assert.deepEqual(f.totals(),{n:2,held:200,paid:58,confirmed:2,enabled:0});
  assert.equal(f.db.prepare('SELECT actual FROM rf_attempt WHERE day=?').get(day).actual,58);
  f.db.exec("INSERT INTO rf_day VALUES('2026-12-03',1,30,100,110,10)");
  t.mock.method(Date,'now',()=>Date.parse('2026-12-03T00:00:00+08:00'));
  await assert.rejects(f.send(),{protectedStatus:429});
  assert.equal(f.calls,2);
});

test('permit linearizes at INSERT, including a grant delivered after the fuse closes',async t=>{
  const f=setup(t),prepare=f.store.prepare;
  const inserted=Promise.withResolvers(),deliver=Promise.withResolvers();
  let first=true;
  f.store.prepare=sql=>{
    if (!first || !sql.includes('INSERT INTO rf_attempt')) return prepare(sql);
    first=false;
    return {bind:(...args)=>({first:async()=>{
      const row=await prepare(sql).bind(...args).first();
      inserted.resolve();
      await deliver.promise;
      return row;
    }})};
  };
  const delayed=f.send();
  await inserted.promise;
  f.wire='{"fee":0.29';
  await f.send();
  assert.deepEqual(f.totals(),{n:2,held:200,paid:null,confirmed:1,enabled:0});
  await assert.rejects(f.send(),{protectedStatus:429});
  assert.equal(f.calls,1);
  f.wire='{"fee":0.29}';
  deliver.resolve();
  await delayed;
  assert.equal(f.calls,2);
  assert.deepEqual(f.totals(),{n:2,held:200,paid:29,confirmed:2,enabled:0});
});

test('full D1 outage fails locally, logs unconfirmed stop and never retries the same grant',async t=>{
  const f=setup(t), prepare=f.store.prepare;
  const log=t.mock.method(console,'error',()=>{});
  f.wire=()=>{
    f.store.prepare=()=>{throw Error('D1 offline')};
    return new Response('{"fee":0,"fee":1}');
  };
  await assert.rejects(f.send('lost'),{protectedStatus:503});
  assert.equal(log.mock.callCount(),1);
  await assert.rejects(f.send(),{protectedStatus:503});
  f.store.prepare=prepare;
  await assert.rejects(f.send('lost'),{protectedStatus:409});
  assert.equal(f.calls,1);
  assert.equal(f.totals().held,100);
  assert.equal(f.totals().paid,null);
});
