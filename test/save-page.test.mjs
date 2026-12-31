import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { page, response, flush } from './helpers/save-fixture.mjs';

function renderItems(site, items) {
  const p = page(response());
  const c = p.context, code = readFileSync('public/app.mjs','utf8');
  const buttons = [];
  Object.assign(c,{t:0,r:{site:{id:site}},list:{append(){}},
    data:{items},
    el(tag){
      const node = c.document.createElement(tag);
      node.append = ()=>{};
      if (tag==='button') buttons.push(node);
      return node;
    }});
  runInNewContext(code.slice(code.indexOf('let pending;'),code.indexOf('async function run('))+
    code.slice(code.indexOf('data.items.forEach('),code.indexOf('const nodes = [head, el(')),c);
  return {p, c, buttons};
}

test('only eligible CDNs get video controls, and clearing the result removes retry',async()=>{
  const {p, c, buttons} = renderItems('douyin', ['https://v5-hl-mly-ov.zjcdn.com/sign/time/video/tos/cn/clip/?sig=a%2Bb',
      'https://v5-hl-mly-ov.zjcdn.com.invalid/video/tos/cn/clip','https://v5-hl-mly-ov.zjcdn.com/other',
      'https://unrelated.zjcdn.com/video/tos/cn/clip','https://v.douyinvod.com/a','https://v.douyinvod.com.invalid/a',
      'https://v3-dy-a-x.ixigua.com/video/tos/cn/test','https://v3-chameleon.usergrowth.com.cn/video/tos/cn/test',
      'https://v3-dy-a-x.ixigua.com/other','https://v3-chameleon.usergrowth.com.cn.invalid/video/tos/cn/test',
      'https://other.ixigua.com/video/tos/cn/test','https://www.usergrowth.com.cn/video/tos/cn/test',
      'https://v.douyinvod.com:8000/a','http://v.douyinvod.com/a'].map(url=>({url,label:'视频'})));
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

test('Kuaishou upic videos on the two verified hosts can be saved with the original query',async()=>{
  const hosts = ['txmov2.a.kwimgs.com', 'tymov2.a.kwimgs.com'];
  const videos = hosts.map(host => ({url:'https://' + host + '/upic/2026/01/clip.mp4?sig=unit%2Btest&n=1', label:'视频'}));
  const rejected = [
    'https://txmov2.a.kwimgs.com.invalid/upic/clip.mp4', 'https://other.a.kwimgs.com/upic/clip.mp4',
    'https://txmov2.a.kwimgs.com/picture/clip.mp4', 'https://tymov2.a.kwimgs.com/upic/cover.jpg',
    'https://name@txmov2.a.kwimgs.com/upic/clip.mp4', 'http://txmov2.a.kwimgs.com/upic/clip.mp4',
    'https://txmov2.a.kwimgs.com:8443/upic/clip.mp4', 'https://tymov2.a.kwimgs.com/upic/../clip.mp4'
  ].map(url=>({url,label:'视频'}));
  const {p,buttons} = renderItems('kuaishou',[...videos,...rejected,{...videos[0],label:'图片'}]);
  assert.equal(buttons.length,2);
  assert.equal(renderItems('douyin',videos).buttons.length,0);
  const connect = readFileSync('public/_headers','utf8').match(/connect-src [^;]*/)[0].split(' ');
  assert.deepEqual(connect.filter(h=>h.endsWith('.kwimgs.com')).sort(), hosts.map(h=>'https://'+h));
  buttons[1].click();
  await flush();
  assert.equal(p.requests[0].url,videos[1].url);
});
