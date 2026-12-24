import { SITES } from './sites.mjs';
import { detect, targetHref } from './detect.mjs';

import { verifyVisitor } from './verification.mjs?v=2';

const $ = (id) => document.getElementById(id);
const input = $('input');
const result = $('result');
const quotaSync = (() => {
  const count = document.getElementById('quotaCount');
  const note = document.getElementById('quotaNote');
  const dayMs = 86400000, offset = 8 * 3600000;
  const day = (now = Date.now()) => Math.floor((now + offset) / dayMs);
  let quotaRefresh = 0, active, snapshot, lastAttempt, midnight;
  let failed = false, settlementUnknown = false;

  function render() {
    const today = snapshot?.day === day();
    count.textContent = today ? String(snapshot.remaining) : '-';
    note.textContent = (today ? '' : '今日额度未知。') + (failed ? '额度可能未同步。' : '') +
      (settlementUnknown ? '此前解析结算未确认，次数仅为快照。' : '');
  }

  function valid(data) {
    if (data?.ok === true && data.unlimited === true) {
      return data.limit === null && data.remaining === null && Number.isSafeInteger(data.used) && data.used >= 0;
    }
    if (data?.ok !== true) return false;
    const { limit, used, remaining } = data;
    return Number.isSafeInteger(limit) && limit > 0 &&
      Number.isSafeInteger(used) && used >= 0 && used <= limit &&
      Number.isSafeInteger(remaining) && remaining === limit - used;
  }

  async function refresh(afterParse = false) {
    const now = Date.now(), today = day(now);
    // 恢复事件可合并。解析结束或跨日必须越过之前发出的查询。
    if (!afterParse && lastAttempt !== undefined && day(lastAttempt) === today) {
      const age = now - lastAttempt;
      // BFCache 可能暂停超时计时器，恢复时不再等待已过期的在途请求。
      const windowMs = active || failed || settlementUnknown ? 30000 : 60000;
      if (age >= 0 && age < windowMs) return;
    }
    const current = ++quotaRefresh;
    lastAttempt = now;
    active?.abort();
    const controller = new AbortController();
    active = controller;
    const timer = setTimeout(() => controller.abort(), 12000);
    render();
    try {
      const response = await fetch('/api/parse-quota', {
        method: 'GET', cache: 'no-store', signal: controller.signal
      });
      const data = response.ok && await response.json();
      if (current !== quotaRefresh || today !== day()) return;
      failed = controller.signal.aborted || !valid(data);
      if (!failed) snapshot = { day: today, remaining: data.unlimited === true ? '∞' : data.remaining };
    } catch {
      if (current === quotaRefresh && today === day()) failed = true;
    } finally {
      clearTimeout(timer);
      if (current === quotaRefresh) {
        active = undefined;
        render();
        if (today !== day()) resume();
      }
    }
  }

  function resume() {
    clearTimeout(midnight);
    if (document.hidden) return;
    midnight = setTimeout(resume, dayMs - (Date.now() + offset) % dayMs);
    refresh();
  }

  // 服务端验证 10 秒，单次 RedFox 25 秒，另留额度结算与网络余量。
  const parseTimeoutMs = 55000;

  // 仅在本地校验和人机验证通过后创建。读完响应体之前，结算结果仍未知。
  function begin(controller = new AbortController()) {
    const timer = setTimeout(() => controller.abort(), parseTimeoutMs);
    let unknown = true;
    return {
      signal: controller.signal,
      received(response, recognized) {
        // 409 表示相同幂等键的请求已受理，无法推断其最终扣次。
        unknown = !recognized || response.status === 408 || response.status === 409 || response.status >= 500;
      },
      finish() {
        clearTimeout(timer);
        // GET 只能确认当时的余额，不能追认较早请求的最终结算。
        if (unknown || controller.signal.aborted) settlementUnknown = true;
        refresh(true);
      }
    };
  }

  document.addEventListener('visibilitychange', resume);
  window.addEventListener('pageshow', resume);
  resume();
  return { begin };
})();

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
  window.JxVideoSave?.reset?.();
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
      const op = globalThis.JxParseFetch?.begin?.(r.url);
      if (op === null) return;
      const controller = new AbortController();
      pending = controller;
      show('ok', [head, el('p', 'r-tip', '请先完成人机验证。')]);
      let attempt;
      try {
        const token = await verifyVisitor($('verification'), controller.signal);
        controller.signal.throwIfAborted();
        if (op && !op.current()) return;
        show('ok', [head, el('p', 'r-tip', '正在解析…')]);
        attempt = quotaSync.begin(controller);
        const response = await (op ? op.fetch : fetch)('/api/parse', {
          method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: r.url, turnstile: token }), signal: controller.signal,
        });
        const data = await response.json();
        attempt.received(response, response.ok ? Array.isArray(data?.items) : typeof data?.error === 'string');
        if (pending !== controller || (op && !op.current())) return;
        if (!response.ok) {
          show('warn', [head, el('p', 'r-tip', data.error || '解析失败，请稍后重试。'), go]);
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
          if (item.label === '视频' && window.JxVideoSave) {
            const source = new URL(item.url);
            const cdns = ['douyinvod.com', 'douyinpic.com', 'kwaicdn.com', 'kwaivod.com', 'kwai.net', 'xhscdn.com', 'bilivideo.com', 'bilivideo.cn', 'googlevideo.com'];
            const douyinVideo = r.site.id === 'douyin' && /^v\d+(?:-[a-z0-9]+)*\.zjcdn\.com$/.test(source.hostname) &&
              source.pathname.includes('/video/tos/');
            if (source.protocol === 'https:' && !source.port && !source.username && !source.password &&
                (douyinVideo || cdns.some(host => source.hostname.endsWith('.' + host)))) {
              const save = el('button', 'btn', '下载视频');
              save.type = 'button';
              save.onclick = () => window.JxVideoSave.start(item.url, r.site.id + '-' + (index + 1) + '.mp4', {trigger:save});
              li.append(' ', save);
            }
          }
          list.append(li);
        });
        const nodes = [head, el('p', 'r-head', data.title || '解析完成'), list];
        if (data.items.some(item => item.label === '视频' || item.label === '媒体')) {
          nodes.push(el('p', 'r-tip', '原站限制下载时，可前往分站重新解析，查看下载进度并保存视频。'), go);
        }
        show('ok', nodes);
      } catch (error) {
        if (pending === controller) show('err', [el('p', 'r-head', error.name === 'VerificationError' ? '人机验证未完成，请重新点击「开始解析」。' : '未能取得解析结果，请重试或前往分站。'), go]);
      } finally {
        op?.finish();
        attempt?.finish();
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
$('clearBtn').addEventListener('click', () => { cancelParse(); input.value = ''; globalThis.JxParseFetch?.edited?.(); result.hidden = true; input.focus(); });

const pasteBtn = $('pasteBtn');
if (!navigator.clipboard || !navigator.clipboard.readText) pasteBtn.hidden = true;
pasteBtn.addEventListener('click', async () => {
  try {
    const txt = await navigator.clipboard.readText();
    if (txt) { input.value = txt.slice(0, 5000); globalThis.JxParseFetch?.edited?.(); run(false); }
  } catch {
    show('warn', [el('p', 'r-head', '浏览器没允许读取剪贴板，请长按输入框手动粘贴。')]);
  }
});
