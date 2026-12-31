import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { detect, extractUrls, targetHref, hostMatches } from '../public/detect.mjs';

test('preload, app and feedback share a single versioned detector URL', () => {
  const page = new URL('../public/index.html', import.meta.url);
  const html = readFileSync(page, 'utf8');
  const preload = html.match(/rel="modulepreload" href="([^"]*\/detect\.mjs[^"]*)"/);
  assert.ok(preload);
  const origin = new URL('https://example.invalid/');
  for (const path of ['app.mjs', 'pet/feedback.mjs']) {
    const script = readFileSync(new URL(path, page), 'utf8');
    const ref = script.match(/from ['"]([^'"]*\/detect\.mjs[^'"]*)['"]/);
    assert.ok(ref, path);
    assert.equal(new URL(ref[1], new URL(path, origin)).href, new URL(preload[1], origin).href, path);
  }
});

const cases = [
  ['bilibili', '分享 BV1qW4y1a7fU?p=2，第二讲', 'https://www.bilibili.com/video/BV1qW4y1a7fU?p=2'],
  ['bilibili', 'av170001?t=20&p=3', 'https://www.bilibili.com/video/av170001?p=3'],
  ['douyin', '7.43 复制打开抖音，看看【小明的作品】今天天气真好 # 日常 # vlog  https://v.douyin.com/iRNBho6u/ s@E.uf 09/24 cAa:/ ', 'https://v.douyin.com/iRNBho6u/'],
  ['douyin', '6.66 yTL:/ 01/17 L@J.Vy 这也太好看了吧！%旅行  v.douyin.com/iABCdEf/ 复制此链接，打开Dou音搜索，直接观看视频！', 'https://v.douyin.com/iABCdEf/'],
  ['douyin', 'https://www.douyin.com/video/7301234567890123456?modeFrom=userPost', 'https://www.douyin.com/video/7301234567890123456?modeFrom=userPost'],
  ['douyin', 'https://www.iesdouyin.com/share/video/7301234567890123456/?region=CN', 'https://www.iesdouyin.com/share/video/7301234567890123456/?region=CN'],
  ['kuaishou', 'https://v.kuaishou.com/2xYzAbC 看看这个作品\u201c标题\u201d复制此消息，打开【快手】直接观看！', 'https://v.kuaishou.com/2xYzAbC'],
  ['kuaishou', '“快手用户的作品” https://v.kuaishou.com/JmP3kq 复制此链接，打开【快手极速版】直接观看！', 'https://v.kuaishou.com/JmP3kq'],
  ['kuaishou', 'https://www.kuaishou.com/short-video/3xabc123def?authorId=3x', 'https://www.kuaishou.com/short-video/3xabc123def?authorId=3x'],
  ['kuaishou', 'https://v.m.chenzhongtech.com/fw/photo/3xabc?cc=share_copylink', 'https://v.m.chenzhongtech.com/fw/photo/3xabc?cc=share_copylink'],
  ['xiaohongshu', '62 【秋天的第一杯奶茶 - 小红薯的笔记 | 小红书 - 你的生活指南】 😆 Ab1Cd2Ef3Gh 😆 http://xhslink.com/a/AbCdEfGh123，复制本条信息，打开【小红书】App查看精彩内容！', 'http://xhslink.com/a/AbCdEfGh123'],
  ['xiaohongshu', 'http://xhslink.com/o/8xYzAb 复制后打开【小红书】查看笔记！', 'http://xhslink.com/o/8xYzAb'],
  ['xiaohongshu', 'https://www.xiaohongshu.com/explore/6540a1b2000000001e03c4d5?xsec_token=ABc_123&xsec_source=pc_share', 'https://www.xiaohongshu.com/explore/6540a1b2000000001e03c4d5?xsec_token=ABc_123&xsec_source=pc_share'],
  ['bilibili', '【【4K】这就是秋天-哔哩哔哩】 https://b23.tv/AbCdE12', 'https://b23.tv/AbCdE12'],
  ['bilibili', 'https://www.bilibili.com/video/BV1GJ411x7h7/?spm_id_from=333.1007&vd_source=abc', 'https://www.bilibili.com/video/BV1GJ411x7h7/?spm_id_from=333.1007&vd_source=abc'],
  ['bilibili', 'https://m.bilibili.com/video/BV1GJ411x7h7', 'https://m.bilibili.com/video/BV1GJ411x7h7'],
  ['bilibili', '这个视频 BV1GJ411x7h7 好看', 'https://www.bilibili.com/video/BV1GJ411x7h7'],
  ['bilibili', '看这个bv1GJ411x7h7吧', 'https://www.bilibili.com/video/BV1GJ411x7h7'],
  ['bilibili', '（https://b23.tv/xyz?p=3&v=a%2Bb%EF%BC%89#reply）。', 'https://b23.tv/xyz?p=3&v=a%2Bb%EF%BC%89#reply'],
  ['bilibili', '看这个 (https://b23.tv/xy?q=(a+b)).', 'https://b23.tv/xy?q=(a+b)'],
  ['bilibili', '【标题】 https://bili2233.cn/xYz9876', 'https://bili2233.cn/xYz9876'],
  ['bilibili', '【标题】 https://bili22.cn/aB12cD3', 'https://bili22.cn/aB12cD3'],
  ['bilibili', '【标题】 https://bili23.cn/aB12cD3', 'https://bili23.cn/aB12cD3'],
  ['bilibili', '【标题】 https://bili33.cn/aB12cD3', 'https://bili33.cn/aB12cD3'],
  ['xiaohongshu', '93 【周末去哪儿 - 小红薯的笔记 | 小红书 - 你的生活兴趣社区】 😆 Xy9Zw8Vu7Ts 😆 https://xhslink.cn/o/AxnRePgIokn 复制本条信息，打开【小红书】App查看精彩内容！', 'https://xhslink.cn/o/AxnRePgIokn'],
  ['xiaohongshu', 'https://www.rednote.com/explore/66aaaaaaaaaaaaaaaaaaaaaa?xsec_token=x', 'https://www.rednote.com/explore/66aaaaaaaaaaaaaaaaaaaaaa?xsec_token=x'],
  ['kuaishou', 'https://v.kuaishou.cn/2xYzAbC 复制此链接，打开【快手】直接观看！', 'https://v.kuaishou.cn/2xYzAbC'],
  ['youtube', 'https://youtu.be/dQw4w9WgXcQ?si=AbCdEfGhIjKlMn', 'https://youtu.be/dQw4w9WgXcQ?si=AbCdEfGhIjKlMn'],
  ['youtube', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s'],
  ['youtube', 'https://youtube.com/shorts/AbCdEfGhIjK?si=xyz', 'https://youtube.com/shorts/AbCdEfGhIjK?si=xyz'],
  ['youtube', 'https://m.youtube.com/watch?v=dQw4w9WgXcQ。', 'https://m.youtube.com/watch?v=dQw4w9WgXcQ'],
  ['tiktok', 'https://vm.tiktok.com/ZMabc123/ ', 'https://vm.tiktok.com/ZMabc123/'],
  ['tiktok', 'Check out this video! #fyp https://www.tiktok.com/@user.name/video/7301234567890123456?is_from_webapp=1&sender_device=pc', 'https://www.tiktok.com/@user.name/video/7301234567890123456?is_from_webapp=1&sender_device=pc'],
  ['tiktok', 'https://vt.tiktok.com/ZSabc123/', 'https://vt.tiktok.com/ZSabc123/'],
  ['tiktok', 'https://www.tiktok.com/@a/photo/7301234567890123456', 'https://www.tiktok.com/@a/photo/7301234567890123456'],
];

for (const [site, text, url] of cases) {
  test(site + ': ' + text.slice(0, 40), () => {
    const r = detect(text);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.site.id, site);
    assert.equal(r.url, new URL(url).href);
  });
}

test('微博已上线：常见链接都能识别并跳到解析站', () => {
  const cases = [
    ['https://weibo.com/1234567890/NabCdEfGh', 'https://weibo.com/1234567890/NabCdEfGh'],
    ['https://m.weibo.cn/status/4950000000000000', 'https://m.weibo.cn/status/4950000000000000'],
    ['分享自微博 http://t.cn/A6abcDEF', 'http://t.cn/A6abcDEF'],
    ['https://video.weibo.com/show?fid=1034:4950000000000000', 'https://video.weibo.com/show?fid=1034:4950000000000000'],
  ];
  for (const [text, url] of cases) {
    const r = detect(text);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.site.id, 'weibo');
    assert.equal(r.url, new URL(url).href);
  }
});

test('微博 targetHref 用 #url= 预填到解析站（解析站会读 hash，不自动解析）', () => {
  const r = detect('https://weibo.com/6105713761/5365557513950545');
  assert.equal(r.ok, true);
  assert.equal(
    targetHref(r.site, r.url),
    'https://weibojiexiceshi.xiweiniboss.workers.dev/#url=' + encodeURIComponent(r.url),
  );
});

test('不认识的平台、没有链接、空输入', () => {
  assert.equal(detect('https://example.com/video/1').reason, 'unknown');
  assert.equal(detect('今天天气真好').reason, 'nourl');
  assert.equal(detect('   ').reason, 'empty');
  assert.equal(detect(null).reason, 'empty');
});

test('子串冒充的域名不算', () => {
  assert.equal(detect('https://douyin.com.evil.example/x').reason, 'unknown');
  assert.equal(detect('https://notyoutube.com/watch?v=1').reason, 'unknown');
  assert.equal(detect('https://evil.com/?u=https%3A%2F%2Fv.douyin.com%2Fabc').reason, 'unknown');
  assert.equal(hostMatches('fakeb23.tv', ['b23.tv']), false);
  assert.equal(hostMatches('m.b23.tv', ['b23.tv']), true);
});

test('非 http 协议和带账号密码的链接丢掉', () => {
  assert.equal(detect('javascript:alert(1)').reason, 'nourl');
  assert.equal(detect('javascript:alert(1)//v.douyin.com/x').ok, false);
  assert.equal(detect('ftp://v.douyin.com/x').ok, false);
  assert.equal(detect('https://user:pw@v.douyin.com/abc').ok, false);
});

test('文字里有多条链接时取第一条能认出的', () => {
  const r = detect('先看这个 https://example.com/a 再看 https://b23.tv/xyz 还有 https://v.douyin.com/abc/');
  assert.equal(r.site.id, 'bilibili');
  assert.equal(r.url, 'https://b23.tv/xyz');
});

test('全角冒号和中文标点结尾', () => {
  assert.equal(detect('链接：https：//v.douyin.com/abc/，快看！').url, 'https://v.douyin.com/abc/');
  assert.equal(detect('看这个（https://b23.tv/abc）').url, 'https://b23.tv/abc');
  assert.equal(detect('see https://youtu.be/abc).').url, 'https://youtu.be/abc');
});

test('extractUrls 去重并按顺序', () => {
  assert.deepEqual(extractUrls('https://b23.tv/a https://b23.tv/a v.douyin.com/b/'), ['https://b23.tv/a', 'https://v.douyin.com/b/']);
});

test('targetHref 用 hash 传参并编码', () => {
  const site = detect('https://b23.tv/a?x=1&y=2').site;
  assert.equal(targetHref(site, 'https://b23.tv/a?x=1&y=2'), 'https://bilibilishipinjiexi.pages.dev/#url=https%3A%2F%2Fb23.tv%2Fa%3Fx%3D1%26y%3D2');
});

test('新加的 .cn 短链域名：冒充的仍然不认', () => {
  for (const u of [
    'https://xhslink.cn.evil.example/o/x', 'https://evilxhslink.cn/o/x', 'https://xhslink.cn-evil.com/o/x',
    'https://v.kuaishou.cn.evil.example/x', 'https://fakekuaishou.cn/x',
    'https://bili22.cn.evil.example/x', 'https://notbili33.cn/x', 'https://acg.tv/x',
  ]) assert.equal(detect(u).reason, 'unknown', u);
});

test('抖音：amemv.com 老域名认，douyinvod.com（下载 CDN，不是分享链接）不认', () => {
  assert.equal(detect('https://www.amemv.com/share/video/7300000000000000000/').site.id, 'douyin');
  for (const u of ['https://v26-web.douyinvod.com/abc/video.mp4', 'https://amemv.com.evil.example/x', 'https://fakeamemv.com/x'])
    assert.equal(detect(u).reason, 'unknown', u);
});

test('微博：sina.com.cn 认（和微博站白名单一致），冒充的不认', () => {
  const r = detect('https://video.sina.com.cn/p/news/2026-11-15/detail-abc.d.html');
  assert.equal(r.ok, true);
  assert.equal(r.site.id, 'weibo');
  for (const u of ['https://sina.com.cn.evil.example/x', 'https://fakesina.com.cn/x', 'https://sina.com.cn-evil.com/x'])
    assert.equal(detect(u).reason, 'unknown', u);
});

test('Instagram、X 和 Twitter 识别后只通过 hash 交给分站', () => {
  for (const [id, domain, input] of [
    ['ins','insjiexi.xiweiniboss.workers.dev','https://www.instagram.com/reel/AbCdef/'],
    ['ins','insjiexi.xiweiniboss.workers.dev','https://instagr.am/p/Abcde/'],
    ['x','xxiazaibykele.pages.dev','https://x.com/name/status/1234'],
    ['x','xxiazaibykele.pages.dev','https://twitter.com/name/status/1234'],
  ]) {
    const result = detect(input);
    assert.equal(result.site.id,id);
    assert.equal(result.site.redfox,undefined);
    assert.equal(targetHref(result.site,input),'https://' + domain + '/#url=' + encodeURIComponent(input));
  }
  for (const bad of ['https://x.com.example.org/name', 'https://fakeinstagram.com/a','https://x.com:8080/name']) {
    assert.equal(detect(bad).ok,false);
  }
});
test('B站 av 号按完整正整数识别', () => {
  assert.equal(detect('视频 AV170001').url,'https://www.bilibili.com/video/av170001');
  for (const text of ['av0','av1bad','Nav123','av12345678901234567','https://example.org/av12','https://me@www.bilibili.com/video/av12']) assert.equal(detect(text).ok,false);
});

test('不把外站链接或其他标识符中的片段当作独立的 B 站编号', () => {
  for (const text of [
    'clip_BV1GJ411x7h7', 'BV1GJ411x7h7z', 'BV1GJ411x7h',
    'example.org?v=BV1GJ411x7h7', '//example.org/av170001',
    'https://x@b23.tv/BV1GJ411x7h7', 'https://b23.tv。example.org/BV1GJ411x7h7',
  ]) assert.equal(detect(text).ok, false, text);
});

test('Threads 识别后只通过 hash 交给 threadsjiexi（帖子、/t/ 短链、/share/ 分享链、/media、/embed）', () => {
  for (const input of [
    'https://www.threads.com/@mosseri/post/DAWYTr_yBtq',
    'https://www.threads.net/@mosseri/post/DDupwppSjcp',
    'https://www.threads.com/t/DAWYTr_yBtq',
    'https://www.threads.net/t/DDupwppSjcp',
    'https://www.threads.com/share/BABxYz12345/',
    'https://www.threads.com/@mosseri/post/DAWYTr_yBtq/media',
    'https://www.threads.com/@mosseri/post/DAWYTr_yBtq/embed/',
    '看看这个 https://www.threads.com/@zuck/post/C4yMa0Gxxph 复制链接',
    'threads.net/t/DAWYTr_yBtq',
  ]) {
    const result = detect(input);
    assert.equal(result.ok, true, input);
    assert.equal(result.site.id, 'threads', input);
    assert.equal(result.site.redfox, undefined, input);
    assert.equal(targetHref(result.site, result.url), 'https://threadsjiexi.pages.dev/#url=' + encodeURIComponent(result.url), input);
  }
  for (const bad of ['https://threads.com.example.org/@a/post/DAWYTr_yBtq', 'https://fakethreads.com/t/DAWYTr_yBtq', 'https://www.threads.com:8080/t/DAWYTr_yBtq']) {
    assert.equal(detect(bad).ok, false, bad);
  }
});
