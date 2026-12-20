import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

function page(t, api) {
  t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
  let calls = 0;
  const listeners = {}, reports = [];
  const window = {File,AbortController,addEventListener:(k,f)=>{ listeners[k]=f; },location:{protocol:'https:'}};
  const fetch = async (url,opts) => {
    if (url === 'https://allfeedback.pages.dev/api/media-event') { reports.push(opts); return new Response(null,{status:204}); }
    calls++;
    return api();
  };
  runInNewContext(readFileSync(new URL('../public/video-save.js',import.meta.url),'utf8'),{
    window,document:{createElement:()=>({}),head:{append(){}}},navigator:{},fetch,Response,DOMException,Date,TextDecoder,setTimeout,clearTimeout
  });
  return {run:window.JxParseFetch,requests:()=>calls,reports,listeners};
}
const path = '/api/parse?url=https%3A%2F%2Fexample.com%2Fone';
test('joins a simultaneous parse once and reuses only the successful result for 20 s', async t => {
  const p=page(t,()=>Response.json({ok:true,video_url:'https://cdn.test/clip'},{headers:{'X-Human-Token':'used'}}));
  const group=await Promise.all(Array.from({length:10},()=>p.run(path)));
  assert.equal(p.requests(),1);
  assert.equal(group.filter(r=>r.headers.get('X-Human-Token')).length,1);
  assert.equal(group.filter(r=>r.headers.get('X-Jx-Reuse')).length,9);
  for(const r of group) assert.equal((await r.json()).ok,true);
  await p.run(path);
  assert.equal(p.requests(),1);
  t.mock.timers.tick(20000);
  await p.run(path);
  assert.equal(p.requests(),2);
  await p.run(path+'2');
  assert.equal(p.requests(),3);
  p.listeners.pagehide();
  await p.run(path+'2');
  assert.equal(p.requests(),4);
  assert.equal(p.reports.length,10);
  assert.ok(p.reports.every(r => r.credentials==='omit' && r.referrerPolicy==='no-referrer' && /^(joined|reuse),0$/.test(r.body)));
});
test('failure, invalid data, settlement receipts and oversized responses are never replayed', async t => {
  const responses=[{ok:false},{code:-2,receipt:'one-use'},{ok:true,title:'x'.repeat(270000)},null];
  const p=page(t,()=>Response.json(responses.shift()));
  for(let i=0;i<4;i++) await (await p.run(path)).text();
  assert.equal(p.requests(),4);
  assert.equal(p.reports.length,0);
});
test('POST reuse is exact, ignores verification token changes and lets an aborted waiter leave',async t=>{
  const p=page(t,()=>Response.json({items:[{url:'https://example.test/file'}]}));
  const req=(url,token,signal)=>p.run('/api/parse',{method:'POST',signal,body:JSON.stringify({url,turnstile:token})});
  const first = req('one','token1');
  await assert.rejects(req('one','token2',AbortSignal.abort()),{name:'AbortError'});
  await first;
  await req('one','token3');
  assert.equal(p.requests(),1);
  await req('two','token3');
  p.run.invalidate();
  await req('two','token4');
  assert.equal(p.requests(),3);
});
