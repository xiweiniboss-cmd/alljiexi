import { SITES } from './sites.mjs';
import { detect, targetHref } from './detect.mjs';

import { verifyVisitor } from './verification.mjs';

const $ = (id) => document.getElementById(id);
const input = $('input');
const result = $('result');
const quota = $('quotaCount');
let quotaRefresh = 0;

async function refreshQuota() {
  const current = ++quotaRefresh;
  let remaining = '-';
  try {
    const response = await fetch('/api/parse-quota');
    const data = await response.json();
    if (response.ok && data?.ok && Number.isInteger(data.remaining)) remaining = data.remaining;
  } catch {}
  if (current === quotaRefresh) quota.textContent = remaining;
}

refreshQuota();

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

/* ---------- 站点卡片 ---------- */
const grid = $('grid');
for (const s of SITES) {
  const li = el('li');
  const a = el(s.enabled ? 'a' : 'div', 'site' + (s.enabled ? '' : ' off'));
  a.style.setProperty('--c', s.color);
  if (s.enabled) { a.href = s.url; a.rel = 'noopener'; }
  a.appendChild(el('span', 'dot'));
  const body = el('span', 'site-body');
  body.appendChild(el('span', 'site-name', s.name));
  body.appendChild(el('span', 'site-desc', s.enabled ? s.desc : '即将上线'));
  a.appendChild(body);
  li.appendChild(a);
  grid.appendChild(li);
  if (s.enabled) {
    const report = el('a', '', s.name);
    const url = new URL(s.url);
    url.searchParams.set('feedback', 'copyright');
    report.href = url.href;
    $('rightsSites').append(report, '　');
  }
}

/* ---------- 识别 ---------- */
const MSG = {
  empty: '先粘贴分享文字或链接。',
  nourl: '没在这段文字里找到链接。请在 App 里点「分享」→「复制链接」，再整段粘进来。',
  unknown: '这个链接不是目前支持的平台。支持：' + SITES.filter((s) => s.enabled).map((s) => s.name).join('、') + '。',
};

function show(kind, nodes) {
  result.hidden = false;
  result.className = 'result ' + kind;
  result.replaceChildren(...nodes);
}

function shortUrl(u) {
  return u.length > 80 ? u.slice(0, 77) + '…' : u;
}

let pending;
function cancelParse() {
  clearTimeout(t);
  pending?.abort();
  pending = undefined;
}

async function run(navigate) {
  if (navigate && pending) return;
  cancelParse();
  const r = detect(input.value);
  if (r.ok) {
    const href = targetHref(r.site, r.url);
    const head = el('p', 'r-head');
    const chip = el('span', 'chip', r.site.name);
    chip.style.setProperty('--c', r.site.color);
    head.append('识别为 ', chip);
    const link = el('p', 'r-url', shortUrl(r.url));
    const go = el('a', 'btn primary', '前往' + r.site.name + '解析站');
    go.href = href; go.rel = 'noopener';
    if (r.site.redfox) {
      if (!navigate) {
        show('ok', [head, link, el('p', 'r-tip', '点击「开始解析」获取媒体链接。')]);
        return;
      }
      const controller = new AbortController();
      pending = controller;
      show('ok', [head, el('p', 'r-tip', '请先完成人机验证。')]);
      try {
        const token = await verifyVisitor($('verification'), controller.signal);
        controller.signal.throwIfAborted();
        show('ok', [head, el('p', 'r-tip', '正在解析…')]);
        const response = await fetch('/api/parse', {
          method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: r.url, turnstile: token }), signal: controller.signal,
        });
        const data = await response.json();
        if (pending !== controller) return;
        if (!response.ok) {
          show('warn', [head, el('p', 'r-tip', data.error || '解析失败，请稍后重试。'), go]);
          if (response.status === 429) refreshQuota();
          return;
        }
        const list = el('ul');
        data.items.forEach((item, index) => {
          const a = el('a', '', '打开' + item.label + ' ' + (index + 1));
          a.href = item.url;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          const li = el('li');
          li.append(a);
          list.append(li);
        });
        show('ok', [head, el('p', 'r-head', data.title || '解析完成'), list]);
        refreshQuota();
      } catch (error) {
        if (pending === controller) show('err', [el('p', 'r-head', error.name === 'VerificationError' ? '人机验证未完成，请重新点击「开始解析」。' : '未能取得解析结果，请重试或前往分站。'), go]);
      } finally {
        if (pending === controller) pending = undefined;
      }
      return;
    }
    const tip = el('p', 'r-tip', '到那边链接已经填好，点「解析」并完成人机验证即可。');
    show('ok', [head, link, go, tip]);
    if (navigate) location.assign(href);
    return;
  }
  if (r.reason === 'disabled') {
    show('warn', [el('p', 'r-head', '识别为' + r.site.name + '，但' + r.site.name + '解析站还没上线，敬请期待。')]);
    return;
  }
  const nodes = [el('p', 'r-head', MSG[r.reason] || MSG.unknown)];
  if (r.reason === 'unknown' && r.url) nodes.push(el('p', 'r-url', shortUrl(r.url)));
  show(r.reason === 'empty' ? 'warn' : 'err', nodes);
}

$('form').addEventListener('submit', (e) => { e.preventDefault(); run(true); });
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); run(true); }
});
let t = 0;
input.addEventListener('input', () => {
  cancelParse();
  result.hidden = true;
  t = setTimeout(() => { if (input.value.trim()) run(false); else result.hidden = true; }, 200);
});
$('clearBtn').addEventListener('click', () => { cancelParse(); input.value = ''; result.hidden = true; input.focus(); });

const pasteBtn = $('pasteBtn');
if (!navigator.clipboard || !navigator.clipboard.readText) pasteBtn.hidden = true;
pasteBtn.addEventListener('click', async () => {
  try {
    const txt = await navigator.clipboard.readText();
    if (txt) { input.value = txt.slice(0, 5000); run(false); }
  } catch {
    show('warn', [el('p', 'r-head', '浏览器没允许读取剪贴板，请长按输入框手动粘贴。')]);
  }
});

/* ---------- 主题 ---------- */
const root = document.documentElement;
$('themeBtn').addEventListener('click', () => {
  const cur = root.getAttribute('data-theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const next = cur === 'dark' ? 'light' : 'dark';
  root.setAttribute('data-theme', next);
  try { localStorage.setItem('alljiexi_theme', next); } catch {}
});
