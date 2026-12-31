import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { page, response, flush } from './helpers/save-fixture.mjs';

test('only eligible CDNs get video controls, and clearing the result removes retry',async()=>{
  const p = page(response());
  const c = p.context, code = readFileSync('public/app.mjs','utf8');
  const buttons = [];
  Object.assign(c,{t:0,r:{site:{id:'douyin'}},list:{append(){}},
    data:{items:['https://v5-hl-mly-ov.zjcdn.com/sign/time/video/tos/cn/clip/?sig=a%2Bb',
      'https://v5-hl-mly-ov.zjcdn.com.invalid/video/tos/cn/clip','https://v5-hl-mly-ov.zjcdn.com/other',
      'https://unrelated.zjcdn.com/video/tos/cn/clip','https://v.douyinvod.com/a','https://v.douyinvod.com.invalid/a',
      'https://v3-dy-a-x.ixigua.com/video/tos/cn/test','https://v3-chameleon.usergrowth.com.cn/video/tos/cn/test',
      'https://v3-dy-a-x.ixigua.com/other','https://v3-chameleon.usergrowth.com.cn.invalid/video/tos/cn/test',
      'https://other.ixigua.com/video/tos/cn/test','https://www.usergrowth.com.cn/video/tos/cn/test',
      'https://v.douyinvod.com:8000/a','http://v.douyinvod.com/a'].map(url=>({url,label:'视频'}))},
    el(tag){
      const node = c.document.createElement(tag);
      node.append = ()=>{};
      if (tag==='button') buttons.push(node);
      return node;
    }});
  runInNewContext(code.slice(code.indexOf('let pending;'),code.indexOf('async function run('))+
    code.slice(code.indexOf('data.items.forEach('),code.indexOf('const nodes = [head, el(')),c);
  assert.equal(buttons.length,4);
  const connect = readFileSync('public/_headers','utf8').match(/connect-src [^;]*/)[0].split(' ');
  for (const host of ['v3-dy-a-x.ixigua.com','v3-chameleon.usergrowth.com.cn']) {
    assert.ok(connect.includes('https://' + host));
  }
  assert.match(readFileSync('public/_headers','utf8'),/connect-src [^;]*https:\/\/\*\.zjcdn\.com /);
  buttons[0].click();
  await flush();
  p.click('close');
  buttons[0].next.click();
  assert.equal(p.requests.length,1);
  assert.equal(p.requests[0].url,c.data.items[0].url);
  c.cancelParse();
  assert.ok(buttons[0].next.removed);
  assert.ok(p.boxes.at(-1).removed);
});
