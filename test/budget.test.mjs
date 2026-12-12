import './helpers/offline.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redfoxClient, trustedNetwork } from '../budget/client.mjs';
import { budgetDB, day, path } from './helpers/budget-d1.mjs';

const origin = 'https://redfox.hk';
const ip = '2001:db8:1:2::1';
const request = (ip, id) => new Request('https://site.example/', {headers:{
  'cf-connecting-ip':ip, 'Idempotency-Key':id
}});
function fixture(t) {
  let now = Date.parse(day + 'T12:00:00+08:00');
  t.mock.method(Date,'now',() => now);
  const store = budgetDB();
  const env = {REDFOX_BUDGET_DB:store, REDFOX_SHARED_BUDGET:'1', REDFOX_NETWORK_SECRET:'simulation'};
  const client = (network=ip, id=crypto.randomUUID(), site='bilibili') =>
    redfoxClient(request(network,id),env,site);
  let respond = () => Response.json({code:2000});
  const upstream = t.mock.method(globalThis,'fetch',async url => {
    assert.equal(url,origin+path);
    return respond();
  });
  const send = (c=client(),body='one') => c(origin+path,{method:'POST',body});
  return {store,env,client,send,upstream, setTime:value => now=value, respond:fn => respond=fn};
}

test('trusted network normalizes equivalent forms and rejects malformed addresses', () => {
  for (const addr of ['::ffff:c000:201','::ffff:192.0.2.1','192.0.2.1'])
    assert.equal(trustedNetwork(request(addr,'x')), '192.0.2.1');
  assert.equal(trustedNetwork(request(ip,'x')),trustedNetwork(request('2001:0DB8:1:2:ffff::1','x')));
  for (const addr of ['::1%lo','1.2.3.999','bad','1.2.3.4,5.6.7.8']) assert.throws(() => trustedNetwork(request(addr,'x')));
});

test('network cap, independent account cap and reserve serialize parallel instances', async t => {
  const f=fixture(t);
  const first=await Promise.allSettled(Array.from({length:50},(_,i) =>
    f.send(f.client(i%2?ip:'2001:db8:1:2::abcd',crypto.randomUUID(),'site'+i%6))));
  assert.equal(first.filter(x=>x.status==='fulfilled').length,30);
  assert(first.filter(x=>x.status==='rejected').every(x=>x.reason.protectedStatus===429));
  const second=await Promise.allSettled(Array.from({length:20},(_,i)=>f.send(f.client('192.0.2.'+i))));
  assert.equal(second.filter(x=>x.status==='fulfilled').length,5);
  assert.equal(f.upstream.mock.callCount(),35);
  assert.deepEqual({...f.store.db.prepare('SELECT sum(estimated) AS cost,count(upstream_http) AS confirmed,count(actual) AS billed FROM rf_attempt').get()},
    {cost:70,confirmed:35,billed:0});
});

test('duplicate owner, duplicate candidate, ambiguous timeout and failed confirmation never resend', async t => {
  const f=fixture(t);
  const owner=f.client(ip,'operation');
  await f.send(owner);
  await assert.rejects(f.send(owner),/重复/);
  await assert.rejects(f.send(f.client(ip,'operation'),'different'),{protectedStatus:409});
  f.respond(()=>{throw new Error('timeout after dispatch')});
  await assert.rejects(f.send(owner,'two'),{protectedStatus:502});
  await assert.rejects(f.send(owner,'no further fallback'),{protectedStatus:502});
  const prepare=f.store.prepare;
  f.store.prepare=sql=>{if (sql.startsWith('UPDATE')) throw Error();return prepare(sql)};
  f.respond(()=>Response.json({}));
  await assert.rejects(f.send(f.client(),'three'),{protectedStatus:503});
  assert.equal(f.store.db.prepare('SELECT sum(estimated) n FROM rf_attempt').get().n,6);
  assert.equal(f.upstream.mock.callCount(),3);
});

test('migration starts closed, fuse survives midnight, unknown price and D1 faults deny dispatch', async t => {
  const f=fixture(t);
  f.store.db.exec('UPDATE rf_control SET enabled=0');
  await assert.rejects(f.send(),{protectedStatus:429});
  f.store.db.exec('UPDATE rf_control SET enabled=1');
  await f.send();
  f.setTime(Date.parse('2026-12-02T00:00:00+08:00'));
  await assert.rejects(f.send(),{protectedStatus:429,retry:86400});
  f.store.db.exec("INSERT INTO rf_day VALUES('2026-12-02',1,30,1,80,10)");
  await assert.rejects(f.send(),{protectedStatus:429});
  f.store.db.exec('UPDATE rf_day SET daily_points=10');
  await f.send();
  await assert.rejects(f.client()(origin+'/unknown',{}),{protectedStatus:429});
  for (const broken of [undefined,{prepare(){throw Error()}},{prepare(){return {bind(){return {first:()=>new Promise(()=>{})}}}}}]) {
    f.env.REDFOX_BUDGET_DB=broken;
    await assert.rejects(f.send(),{protectedStatus:503});
  }
  assert.equal(f.upstream.mock.callCount(),2);
});

test('verified receipt above reserved price trips the account fuse without refund', async t=>{
  const f=fixture(t);
  f.store.db.exec("UPDATE rf_price SET receipt_field='chargedPoints',receipt_scale=10");
  f.respond(()=>Response.json({chargedPoints:0.3}));
  await f.send();
  assert.equal(f.store.db.prepare('SELECT actual FROM rf_attempt').get().actual,3);
  await assert.rejects(f.send(),{protectedStatus:429});
  assert.equal(f.upstream.mock.callCount(),1);
});

for (const [wire, expected] of [
  ['0.29',29], ['0.57',57], ['0.58',58], ['2',200], ['0',0],
  ['2.9e-1',29], ['0.291',30], ['0.29000000000000000000000001',30],
  ['1e-9999',1], ['90071992547409.91',Number.MAX_SAFE_INTEGER],
  ['90071992547409.92',null], ['1e9999',null], ['-1',null],
  ['"not a charge"',null], ['null',null], ['false',null],
]) {
  test('receipt ' + wire + ' at scale 100 preserves cost and fuse state', async t => {
    const f = fixture(t);
    f.store.db.exec("UPDATE rf_price SET points=20,receipt_field='fee',receipt_scale=100");
    f.respond(() => new Response('{"fee":' + wire + ',"nested":{"fee":0}}'));
    await f.send();
    const row = f.store.db.prepare('SELECT estimated, actual, upstream_http FROM rf_attempt').get();
    assert.deepEqual({...row}, {estimated:20, actual:expected, upstream_http:200});
    const stopped = expected === null || expected > 20;
    assert.equal(f.store.db.prepare('SELECT enabled FROM rf_control').get().enabled, stopped ? 0 : 1);
    if (stopped) await assert.rejects(f.send(), {protectedStatus:429});
    assert.equal(f.upstream.mock.callCount(), 1);
  });
}
