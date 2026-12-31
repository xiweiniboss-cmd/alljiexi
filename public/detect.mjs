// 从杂乱的分享文字里抽出链接，并识别是哪个平台。纯函数，浏览器和 Node 都能用。
import { SITES } from './sites.mjs';

// 路径、参数和片段中的分享文案到中文标点为止。保留完整域名给 URL 校验，
// 避免把 b23.tv。example.org 这类含全角句点的外站地址截成 b23.tv。
const URL_CHARS = "[A-Za-z0-9\\-._~:/?#\\[\\]@!$&'()*+,;=%]";
const SCHEME_RE = new RegExp("https?://[^\\s\"'<>/?#]+(?:[/?#]" + URL_CHARS + "*)?", 'gi');
// 没写 http 的裸域名，比如「v.douyin.com/iABC123/」
const BARE_RE = new RegExp('(?:^|[^A-Za-z0-9.@/-])((?:[A-Za-z0-9-]+\\.)+[A-Za-z]{2,}(?::\\d+)?/' + URL_CHARS + '*)', 'g');
const TRAIL_RE = /[.,;:!?'*\]，。；：？！）、】」』》〉”’…]+$/;

function tidy(u) {
  const s = u.replace(TRAIL_RE, '');
  // 保留参数内成对的括号，只去掉包在分享链接外的右括号。
  if (!s.endsWith(')')) return s;
  const extra = (s.match(/\)/g) || []).length - (s.match(/\(/g) || []).length;
  return extra > 0 ? s.replace(/\)+$/, tail => tail.slice(extra)) : s;
}

export function hostMatches(host, list) {
  host = String(host || '').toLowerCase().replace(/\.$/, '');
  return list.some((d) => host === d || host.endsWith('.' + d));
}

export function siteForHost(host) {
  return SITES.find((s) => hostMatches(host, s.hosts)) || null;
}

function parseUrl(u) {
  try {
    const x = new URL(u);
    if (x.protocol !== 'http:' && x.protocol !== 'https:') return null;
    if (x.port || x.username || x.password) return null;
    return x;
  } catch { return null; }
}

// 返回文字里出现的所有链接（按出现顺序，去重）
export function extractUrls(text) {
  const src = String(text == null ? '' : text).slice(0, 5000)
    .replace(/[\u200b-\u200f\u2028\u2029\ufeff]/g, '')
    .replace(/：\/\//g, '://').replace(/[ｈＨ][ｔＴ][ｔＴ][ｐＰ]/g, 'http');
  const found = [];
  const seen = new Set();
  const push = (raw, idx) => {
    const u = tidy(raw);
    const x = parseUrl(u);
    if (!x || seen.has(x.href)) return;
    seen.add(x.href);
    found.push({ url: x.href, idx });
  };
  const spans = [];
  for (const m of src.matchAll(SCHEME_RE)) { push(m[0], m.index); spans.push([m.index, m.index + m[0].length]); }
  for (const m of src.matchAll(BARE_RE)) {
    const start = m.index + m[0].indexOf(m[1]);
    if (spans.some(([a, b]) => start >= a && start < b)) continue;
    push('https://' + m[1], start);
  }
  return found.sort((a, b) => a.idx - b.idx).map((f) => f.url);
}

// B站只贴了 BV 号 / av 号时也能认
function bareBilibili(text) {
  if (/\/\/|\.[a-z]{2,}(?::\d+)?[/?#]/i.test(text)) return '';
  const bare = text.match(/(?:^|[^\w./@=])(BV1[0-9A-Za-z]{9}|av[1-9]\d{0,15})(?![\w/@=]|\.[a-z0-9])(\?[^\s"'<>，。；：？！）、】」』》〉”’…]*)?/i);
  if (!bare) return '';
  const id = bare[1].replace(/^bv/i, 'BV').replace(/^av/i, 'av');
  const p = new URLSearchParams((bare[2] || '').replace(/[).,;!?\]}]+$/, '')).get('p');
  const part = /^[1-9]\d{0,5}$/.test(p || '') ? '?p=' + p : '';
  return 'https://www.bilibili.com/video/' + id + part;
}

// 结果：{ ok, site, url, reason }
//   ok=true：认出平台，url 是要交给解析站的链接
//   reason: 'empty' | 'nourl' | 'unknown' | 'disabled'
export function detect(text) {
  const t = String(text == null ? '' : text).trim();
  if (!t) return { ok: false, reason: 'empty' };
  const urls = extractUrls(t);
  for (const u of urls) {
    const site = siteForHost(new URL(u).hostname);
    if (site) return site.enabled ? { ok: true, site, url: u } : { ok: false, reason: 'disabled', site, url: u };
  }
  const bv = urls.length ? '' : bareBilibili(t);
  if (bv) {
    const site = SITES.find((s) => s.id === 'bilibili');
    return { ok: true, site, url: bv };
  }
  if (!urls.length) return { ok: false, reason: 'nourl' };
  return { ok: false, reason: 'unknown', url: urls[0] };
}

// 跳转地址：解析站首页 + #url=<链接>（用 hash，不进服务器日志）
export function targetHref(site, url) {
  return site.url.replace(/#.*$/, '') + '#url=' + encodeURIComponent(url);
}
