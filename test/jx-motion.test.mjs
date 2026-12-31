import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const motionSource = readFileSync(new URL('../public/jx-motion.js', import.meta.url), 'utf8');
const motionCss = readFileSync(new URL('../public/jx-motion.css', import.meta.url), 'utf8');

function loadMotionApi(globals = {}) {
  const sandbox = { globalThis: {}, console, ...globals };
  sandbox.globalThis = sandbox;
  runInNewContext(motionSource, sandbox);
  return sandbox.JxMotion;
}

const clone = value => JSON.parse(JSON.stringify(value));

test('Bézier Easing solver handles endpoints, monotonicity, overshoot and invalid control points', () => {
  const { bezier, CURVES } = loadMotionApi();
  assert.equal(CURVES.fluidOut(0), 0);
  assert.equal(CURVES.fluidOut(1), 1);
  assert.equal(CURVES.snappyOut(0), 0);
  assert.equal(CURVES.snappyOut(1), 1);
  assert.ok(CURVES.fluidOut(0.25) > 0.5, 'fluidOut should reach >0.5 by t=0.25');
  assert.ok(CURVES.fluidOut(0.5) > CURVES.fluidOut(0.25));
  assert.ok(CURVES.fluidOut(0.8) > CURVES.fluidOut(0.5));
  const peak = Math.max(...Array.from({ length: 19 }, (_, i) => CURVES.springSettle((i + 1) / 20)));
  assert.ok(peak > 1.02 && peak < 1.2, `expected restrained spring overshoot, got ${peak}`);
  assert.equal(CURVES.springSettle(1), 1);
  const linear = bezier(0.2, 0.2, 0.8, 0.8);
  assert.equal(linear(0.37), 0.37);
  assert.throws(() => bezier(-0.1, 0, 0.5, 1), { name: 'RangeError' });
  assert.throws(() => bezier(0.2, 0, 1.2, 1), { name: 'RangeError' });
});

test('NumberFlow parser splits digits cleanly while locking prefix/suffix units', () => {
  const { parseNumberParts } = loadMotionApi();
  assert.deepEqual(clone(parseNumberParts('100%')), {
    empty: false,
    prefix: '',
    digits: [{ type: 'digit', value: 1 }, { type: 'digit', value: 0 }, { type: 'digit', value: 0 }],
    suffix: '%',
    symbol: '',
    numeric: 100,
  });
  assert.deepEqual(clone(parseNumberParts('42 ms')), {
    empty: false,
    prefix: '',
    digits: [{ type: 'digit', value: 4 }, { type: 'digit', value: 2 }],
    suffix: ' ms',
    symbol: '',
    numeric: 42,
  });
  assert.deepEqual(clone(parseNumberParts('29')), {
    empty: false,
    prefix: '',
    digits: [{ type: 'digit', value: 2 }, { type: 'digit', value: 9 }],
    suffix: '',
    symbol: '',
    numeric: 29,
  });
  assert.equal(parseNumberParts('-').symbol, '-');
  assert.equal(parseNumberParts('∞').symbol, '∞');
  assert.equal(parseNumberParts('').empty, true);
});

test('Sortable reorderListByIds restores saved order and appends unseen items stably', () => {
  const { reorderListByIds } = loadMotionApi();
  const sites = [
    { id: 'douyin' },
    { id: 'kuaishou' },
    { id: 'xiaohongshu' },
    { id: 'bilibili' },
    { id: 'youtube' },
  ];
  const reordered = clone(reorderListByIds(sites, ['bilibili', 'youtube', 'douyin'], x => x.id));
  assert.deepEqual(reordered.map(x => x.id), ['bilibili', 'youtube', 'douyin', 'kuaishou', 'xiaohongshu']);
});

test('jx-motion assets comply with strict CSP and performance budgets', () => {
  const codeOnly = motionSource.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const cssOnly = motionCss.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(codeOnly, /<style\b/i);
  assert.doesNotMatch(codeOnly, /setAttribute\(\s*['"]style['"]/i);
  // Only the W3C SVG XML namespace constant may contain http://.
  const withoutSvgNs = codeOnly.replace(/http:\/\/www\.w3\.org\/2000\/svg/g, '');
  assert.doesNotMatch(withoutSvgNs, /https?:\/\//i);
  assert.doesNotMatch(cssOnly, /https?:\/\//i);
  assert.doesNotMatch(cssOnly, /url\(\s*['"]?#/i);
  // Performance regression guards: no SVG feDisplacementMap backdrop filters or infinite orb animations.
  assert.doesNotMatch(codeOnly, /feDisplacementMap/i);
  assert.doesNotMatch(cssOnly, /jxm-drift-/i);
  const backdropCount = (cssOnly.match(/(?<!-)\bbackdrop-filter\s*:\s*blur\(/g) || []).length;
  assert.ok(backdropCount <= 5, `expected <= 5 backdrop-filter blur rules to prevent frame drops, got ${backdropCount}`);
  assert.match(cssOnly, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
});

test('Bilingual i18n engine translates static UI, dynamic patterns, and preserves whitespace', () => {
  const { version, i18n } = loadMotionApi();
  assert.equal(version, '4.0.0');
  assert.equal(i18n.getLang(), 'zh');
  assert.equal(i18n.translateText('开始解析'), 'Parse Link');
  assert.equal(i18n.translateText('  本站今日剩余成功解析 '), '  Daily quota left: ');
  assert.equal(i18n.translateText(' 次'), '');
  assert.equal(i18n.translateText('粘贴抖音链接或分享文字…'), 'Paste a Douyin link or share text…');
  assert.equal(i18n.translateText('第 2 段，共 4 段'), 'Slide 2 of 4');
  assert.equal(i18n.translateText('当前处理中 1/2 · 排队 3'), 'Active 1/2 · Queued 3');
  assert.equal(i18n.translateText('前往微博解析站'), 'Open Weibo Parser');
  assert.equal(i18n.translateText('识别为 '), 'Detected: ');
  assert.equal(i18n.translateText('识别为抖音，但抖音解析站还没上线，敬请期待。'), 'Detected Douyin, but its parser is coming soon.');
  assert.equal(i18n.translateText('下载完成，点这里保存（12.4 MB）'), 'Ready — Tap to Save (12.4 MB)');
  assert.equal(i18n.translateText('公告'), 'Notice');
  assert.equal(i18n.translateText('今日可解析次数：'), 'Daily parses left:\u00A0');
  assert.equal(i18n.translateText('洛茜，在线反馈'), 'Rossi — Online feedback');
  assert.equal(i18n.translateText('Paste a link'), 'Paste a link');
  assert.equal(i18n.translateText('123 ms'), '123 ms');
});

test('result, history and quota labels keep their numbers and units in English', () => {
  const { translateText } = loadMotionApi().i18n;
  for (const [source, expected] of [
    ['查看大小', 'Check size'],
    ['下载 1080P 无声 · 12:34', 'Download 1080P (no audio) · 12:34'],
    ['下载 720P（含声音） · 3:45', 'Download 720P (with audio) · 3:45'],
    ['纯音频 · 1:01', 'Audio only · 1:01'],
    ['图文 · 12 张无水印', 'Gallery · 12 watermark-free photos'],
    ['保存全部 12 张', 'Save all photos (12)'],
    ['MP4 · 1920 × 1080 · 37 秒', 'MP4 · 1920 × 1080 · 37 s'],
    ['10 分钟前', '10 min ago'],
    ['今天 09:12', 'Today 09:12'],
    ['站长 10 分钟前在线', 'Active 10m ago'],
    ['今日额度未知。额度可能未同步。', 'Daily quota unknown. Quota may be out of date.'],
  ]) assert.equal(translateText(source), expected);
});

test('switching languages preserves history titles and chat messages that match UI labels', () => {
  const text = (nodeValue, selector) => ({
    nodeType: 3, nodeValue,
    parentElement: { closest: selectors => selector && selectors.includes(selector) },
  });
  const nodes = [text('下载'), text('下载', '.jxh-title'), text('解析完成', '.cl-msg.is-user .cl-bub')];
  const document = {
    readyState: 'loading', addEventListener() {}, querySelectorAll: () => [],
    documentElement: { dataset: {} }, body: { nodeType: 11, childNodes: nodes },
  };
  const { i18n } = loadMotionApi({ document });
  for (const lang of ['en', 'zh', 'en']) {
    i18n.setLang(lang, { animate: false, persist: false });
    assert.deepEqual(nodes.map(n => n.nodeValue), [lang === 'en' ? 'Download' : '下载', '下载', '解析完成']);
  }
});

test('floating feedback control clears adjacent actions on either dock without moving the saved position', () => {
  const rect = (top, bottom) => ({ top, bottom, left: 150, right: 305 });
  const buttons = [rect(500, 540), rect(550, 590)].map(box => ({ getBoundingClientRect: () => box }));
  const panel = { getBoundingClientRect: () => rect(480, 600), querySelectorAll: () => buttons };
  const document = {
    readyState: 'loading', addEventListener() {},
    querySelectorAll: selector => selector.includes('#result') ? [panel] : [],
  };
  const { petDockTop } = loadMotionApi({ document, innerHeight: 680 });
  const pet = { offsetLeft: 230, offsetWidth: 74, offsetHeight: 64 };
  assert.equal(petDockTop(pet, 535, 60, rect(100, 200)), 596);
  assert.equal(petDockTop(pet, 498, 60, rect(100, 200)), 430);
  assert.equal(petDockTop({ ...pet, offsetLeft: 12 }, 535, 60, rect(100, 200)), 535);
  assert.equal(pet.offsetLeft, 230);
});

test('floating feedback control respects visible lines, inputs and the available screen height', () => {
  const pet = { offsetLeft: 222, offsetWidth: 86, offsetHeight: 86 };
  const rect = (top, bottom, right = 304) => ({ top, bottom, left: 16, right });
  const input = { getBoundingClientRect: () => rect(300, 410) };
  const note = { getBoundingClientRect: () => rect(490, 670) };
  let lines = [rect(590, 610, 190)];
  const document = {
    readyState: 'loading', addEventListener() {},
    querySelectorAll(selector) {
      if (selector.includes('textarea')) return [input];
      if (selector.includes('.hint')) return [note];
      return [];
    },
    createRange: () => ({
      selectNodeContents(node) { assert.equal(node, note); },
      getClientRects: () => lines,
    }),
  };
  const { petDockTop } = loadMotionApi({ document, innerHeight: 740 });
  const row = rect(430, 480);
  assert.equal(petDockTop(pet, 320, 60, row), 208, 'input sits above the action row');
  assert.equal(petDockTop(pet, 560, 60, row), 560, 'short text leaves room beside it');
  lines = [rect(590, 610)];
  assert.equal(petDockTop(pet, 560, 60, row), 616, 'move below a long line');
  lines = [rect(60, 740)];
  assert.equal(petDockTop(pet, 440, 60, row), 486, 'controls take priority if text fills the screen');
});

