import './helpers/offline.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { redfoxClient } from '../budget/client.mjs';
import { budgetDB,day,path } from './helpers/budget-d1.mjs';

const migration=readFileSync(new URL('../budget/production.sql',import.meta.url),'utf8');
function setup(t) {
  const store=budgetDB(), db=store.db;
  t.after(()=>db.close());
  let now=Date.parse(day+'T23:59:59+08:00');
  t.mock.method(Date,'now',()=>now);
  db.exec("UPDATE rf_control SET enabled=0");
  db.exec(migration);
  db.exec(migration);
  db.exec(`UPDATE rf_price SET points=20, receipt_field='fee',receipt_scale=100;
    INSERT INTO rf_day VALUES('2026-12-02',1,30,100,100,0);
    UPDATE rf_control SET enabled=1`);
  let calls=0;
  const s={store,db,respond:()=>new Response('{"fee":0.1}'),
    calls:()=>calls, tomorrow:()=>now+=2000,
    send:(id=crypto.randomUUID(),site='site',endpoint=path)=>{
      const headers={'cf-connecting-ip':'192.0.2.1','Idempotency-Key':id};
      return redfoxClient(new Request('https://mock.invalid',{headers}),
        {REDFOX_NETWORK_SECRET:'mock',REDFOX_BUDGET_DB:store},site)('https://redfox.hk'+endpoint,{});
    }};
  t.mock.method(globalThis,'fetch',async()=>{calls++;return s.respond()});
  return s;
}
for (const fault of ['bad bill','valid bill','lost response']) {
  test('production gate survives total outage, recovery and midnight: '+fault,async t=>{
    const s=setup(t),prepare=s.store.prepare;
    const logs=t.mock.method(console,'error',()=>{});
    s.respond=()=>{
      s.store.prepare=()=>{throw Error('D1 offline')};
      if(fault==='lost response') throw Error('no response');
      return new Response(fault==='valid bill'?'{"fee":0.1}':'{"fee":0,"fee":0.29}');
    };
    await assert.rejects(s.send('first'),{protectedStatus:503});
    assert.ok(logs.mock.callCount() >= 1, 'uncertain settlement must be logged');
    await assert.rejects(s.send('during'),{protectedStatus:503});
    s.store.prepare=prepare;
    await assert.rejects(s.send('first'),{protectedStatus:409});
    await assert.rejects(s.send('recovery','other'),{protectedStatus:429,retry:60});
    s.tomorrow();
    s.db.exec('UPDATE rf_control SET enabled=1');
    await assert.rejects(s.send('tomorrow','other'),{protectedStatus:429});
    assert.equal(s.calls(),1);
    assert.deepEqual({...s.db.prepare('SELECT estimated,actual,upstream_http FROM rf_attempt').get()},
      {estimated:20,actual:null,upstream_http:null});
    // Simulate verified reconciliation while paused. Never delete the original.
    s.db.exec('UPDATE rf_control SET enabled=0; UPDATE rf_attempt SET actual=10 WHERE actual IS NULL');
    await assert.rejects(s.send(),{protectedStatus:429});
    s.db.exec('UPDATE rf_control SET enabled=1');
    s.respond=()=>new Response('{"fee":0.2}');
    await s.send('next','other');
    assert.equal(s.calls(),2);
    assert.equal(s.db.prepare('SELECT sum(actual) paid FROM rf_attempt').get().paid,30);
  });
}
test('production gate rejects unconfigured paid path but permits explicit free balance',async t=>{
  const s=setup(t);
  const balance='/story/web/points/api-key/balance';
  s.db.exec("UPDATE rf_price SET receipt_field=NULL; INSERT INTO rf_price VALUES('"+balance+"',0,NULL,1)");
  await assert.rejects(s.send(),{protectedStatus:429});
  assert.equal(s.calls(),0);
  await s.send('admin','balance',balance);
  assert.equal(s.calls(),1);
  assert.equal(s.db.prepare('SELECT enabled FROM rf_control').get().enabled,1);
});
test('production gate keeps confirmed unknown cost closed even for a legacy update',async t=>{
  const s=setup(t);
  s.db.exec(`INSERT INTO rf_attempt VALUES('r','o',0,'c','${day}','n','s','${path}',20,NULL,NULL);
    UPDATE rf_attempt SET upstream_http=200 WHERE request_id='r'`);
  assert.equal(s.db.prepare('SELECT enabled FROM rf_control').get().enabled,0);
  await assert.rejects(s.send(),{protectedStatus:429});
  assert.equal(s.calls(),0);
});
