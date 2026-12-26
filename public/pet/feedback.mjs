import { detect } from '../detect.mjs?v=2';
import { verifyVisitor } from '../verification.mjs?v=2';

const $ = id => document.getElementById(id);
const dialog = $('feedback');
const log = $('conversation');
const input = $('chatText');
const send = $('chatSend');
const error = $('chatError');
const prompt = $('petPrompt');
const petButton = $('petButton');
const quick = $('quick');
const source = $('input');
const lines = [
  '博士，遇到什么问题了吗？',
  '解析卡壳还是保存不了？跟我说说，我帮你接通站长！',
  'Hello~ 博士，需要在线联系站长排查问题吗？',
  '设备出故障了？点下面直接连线，工程部随时待命！',
];
let line = 0;
const badge = $('unread');
const verification = $('chatVerification');
verification.dataset.sitekey = $('verification').dataset.sitekey;
const picker = $('chatFile');
const attach = $('attachFile');
const remove = $('removeFile');
const preview = $('chatPreview');
let previewUrl;
let attachment;

function clearFile() {
  attachment = null;
  picker.value = '';
  preview.hidden = true;
  $('chatThumb').replaceChildren();
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = null;
}

function mediaElement(type, url, name) {
  const video = type.startsWith('video/');
  const media = document.createElement(video ? 'video' : 'img');
  if (video) {
    media.controls = true;
    media.playsInline = true;
    media.preload = 'metadata';
    media.setAttribute('aria-label', name);
  } else {
    media.alt = name;
    media.loading = 'lazy';
  }
  media.src = url;
  return media;
}

attach.onclick = () => picker.click();
remove.onclick = () => {
  clearFile();
  error.textContent = '';
  attach.focus();
};
picker.onchange = () => selectFile(picker.files[0]);
input.addEventListener('paste', event => {
  if (send.disabled) return;
  const file = Array.from(event.clipboardData?.files || []).find(f => f.type.startsWith('image/'));
  if (file) {
    event.preventDefault();
    selectFile(file);
  }
});
input.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && innerWidth >= 720) {
    event.preventDefault();
    $('chatForm').requestSubmit();
  }
});
function selectFile(file) {
  error.textContent = '';
  if (!file) return clearFile();
  if (!file.size || file.size > 20 * 1024 * 1024 || !picker.accept.split(',').includes(file.type)) {
    clearFile();
    error.textContent = '请选择不超过 20 MB 的非空图片或视频，建议使用 JPG、PNG、MP4 或 WebM。';
    return;
  }
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  attachment = file;
  previewUrl = URL.createObjectURL(file);
  $('chatThumb').replaceChildren(mediaElement(file.type, previewUrl, file.name));
  $('chatFilename').textContent = file.name + ' · ' + Math.ceil(file.size / 1024) + ' KB';
  preview.hidden = false;
}

const key = 'alljiexi_chat_id';
let sid = '';
try { sid = localStorage.getItem(key) || ''; } catch {}
let after = 0;
let verifiedUntil = 0;
let pollTimer;
let reading;
let checking;

function setSession(id) {
  sid = id;
  try {
    if (id) localStorage.setItem(key, id);
    else localStorage.removeItem(key);
  } catch {}
  after = 0;
  verifiedUntil = 0;
  log.replaceChildren($('welcome'));
}

async function request(path, options) {
  const response = await fetch('/api/chat/' + path, { cache: 'no-store', ...options });
  const data = await response.json();
  if (!response.ok || !data.ok) {
    const failure = new Error(data.error || '连接失败，请稍后再试');
    failure.code = data.code;
    failure.public = true;
    throw failure;
  }
  return data;
}

function updateStatus(label, online = false) {
  for (const tag of document.querySelectorAll('.cl-online-tag')) {
    tag.classList.toggle('on', online);
    tag.querySelector('span').textContent = label;
  }
}

function showPresence(data) {
  const minutes = data.adminLastSeenMinutesAgo;
  let label = '站长暂离，可以留言';
  if (data.adminOnline) label = '站长在线 · 可实时回复';
  else if (Number.isFinite(minutes) && minutes >= 0) {
    if (minutes < 1) label = '站长刚刚在线';
    else if (minutes < 60) label = '站长 ' + minutes + ' 分钟前在线';
    else if (minutes < 1440) label = '站长 ' + Math.floor(minutes / 60) + ' 小时前在线';
    else label = '站长 ' + Math.floor(minutes / 1440) + ' 天前在线';
  }
  updateStatus(label, data.adminOnline);
}

function unread(count) {
  badge.hidden = !count;
  badge.textContent = count > 99 ? '99+' : String(count);
  updatePetLabel();
}

function updatePetLabel() {
  const name = document.documentElement.dataset.skin === 'rossi' ? '洛茜' : '可露希尔';
  petButton.setAttribute('aria-label', name + '，在线反馈' + (badge.hidden ? '' : '，有新回复'));
}

function append(message) {
  if (message.id <= after) return;
  const row = document.createElement('div');
  const mine = message.sender === 'user';
  row.className = 'chat-message' + (mine ? ' mine' : '');
  row.textContent = message.body;
  row.setAttribute('aria-label', (mine ? '我：' : '站长：') + message.body + (message.attName || ''));
  if (message.attKey) {
    const url = '/api/chat/file?' + new URLSearchParams({ sid, key: message.attKey });
    const name = message.attName || '附件';
    const media = mediaElement(message.attType, url, name);
    const download = document.createElement('a');
    download.href = url;
    download.download = name;
    download.textContent = '下载 · ' + name;
    media.onerror = () => { media.hidden = true; };
    if (media.tagName === 'IMG') {
      const view = document.createElement('a');
      view.href = url;
      view.target = '_blank';
      view.rel = 'noopener noreferrer';
      view.title = '查看原图';
      view.append(media);
      row.append(view);
    } else {
      row.append(media);
    }
    row.append(download);
  }
  const follow = mine || !after || log.scrollHeight - log.scrollTop - log.clientHeight < 48;
  log.append(row);
  after = message.id;
  if (follow) log.scrollTop = log.scrollHeight;
}

function stopPolling() {
  clearTimeout(pollTimer);
  reading?.abort();
}

async function poll() {
  stopPolling();
  if (document.hidden || send.disabled || (!sid && !dialog.open && prompt.hidden)) return;
  const controller = reading = new AbortController();
  const signal = controller.signal;
  try {
    const query = new URLSearchParams({ sessionId: sid, afterId: after });
    if (!dialog.open || !after) {
      const data = await request('status?' + query, { signal });
      if (signal.aborted) return;
      if (sid && !data.exists) setSession('');
      showPresence(data);
      unread(dialog.open ? 0 : data.unreadUser);
      verifiedUntil = data.humanVerified ? Date.now() + 30000 : 0;
    }
    if (sid && dialog.open) {
      const data = await request('messages?' + query, { signal });
      if (signal.aborted) return;
      showPresence(data);
      if (!data.exists) setSession('');
      else data.messages.forEach(append);
    }
  } catch {
    if (!signal.aborted) {
      updateStatus('连接中断，正在重试…');
    }
  } finally {
    if (!signal.aborted) pollTimer = setTimeout(poll, dialog.open ? (sid ? 4500 : 20000) : 30000);
  }
}

export function measurePrompt(delta = 0) {
  if (prompt.hidden) return null;
  const rect = petButton.getBoundingClientRect();
  const height = prompt.offsetHeight;
  const below = rect.top + delta < height + 18 && innerHeight - rect.bottom - delta > rect.top + delta;
  const top = (below ? rect.bottom + 8 : rect.top - height - 8) + delta;
  return { below, offset: Math.max(10 - top, Math.min(0, innerHeight - top - height - 10)) };
}

export function positionPrompt(placement) {
  if (!placement || prompt.hidden) return;
  prompt.classList.toggle('below', placement.below);
  prompt.style.translate = '0 ' + placement.offset + 'px';
}

let promptFrame = 0;
function schedulePrompt() {
  if (prompt.hidden || promptFrame) return;
  promptFrame = requestAnimationFrame(() => {
    promptFrame = 0;
    positionPrompt(measurePrompt());
  });
}

export function closePrompt() {
  if (prompt.hidden) return;
  prompt.hidden = true;
  petButton.setAttribute('aria-expanded', 'false');
  if (!sid) stopPolling();
}

export function syncPetPrompt(rossi) {
  closePrompt();
  updatePetLabel();
  prompt.setAttribute('aria-label', rossi ? '洛茜提示' : '可露希尔提示');
  prompt.querySelector('.cl-prompt-name').textContent = rossi ? '洛茜' : '可露希尔 · 工程部';
  $('startFeedback').textContent = rossi ? '在线反馈' : '我需要反馈';
}

export function togglePrompt() {
  if (!prompt.hidden) return closePrompt();
  const rossi = document.documentElement.dataset.skin === 'rossi';
  $('promptText').textContent = rossi ? '需要帮忙吗？我可以帮你联系站长。' : lines[line++ % lines.length];
  prompt.hidden = false;
  petButton.setAttribute('aria-expanded', 'true');
  schedulePrompt();
  if (rossi) $('startFeedback').focus({ preventScroll: true });
  poll();
}

new ResizeObserver(schedulePrompt).observe(prompt);
$('closePrompt').onclick = () => { closePrompt(); petButton.focus(); };
function dismissOutside(event) {
  if (!prompt.hidden && !$('pet').contains(event.target)) closePrompt();
}
// Touching a non-interactive part of a page may not produce a click in WebKit.
document.addEventListener('pointerdown', dismissOutside);
document.addEventListener('click', dismissOutside);
document.addEventListener('keydown', event => {
  if (!prompt.hidden && event.key === 'Escape') {
    closePrompt();
    petButton.focus();
  }
});

$('attachLink').onclick = () => {
  if (send.disabled) return;
  const raw = detect(source.value).url;
  if (!raw) return;
  const draft = input.value.trim();
  const combined = draft ? draft + '\n' + raw : '这条链接有问题：' + raw + '\n';
  if (combined.length > input.maxLength) {
    error.textContent = '附带链接后内容超过 2000 字，请先精简反馈。';
    return;
  }
  error.textContent = '';
  input.value = combined;
  quick.hidden = true;
  input.focus();
};

function openFeedback() {
  if (!prompt.hidden) petButton.focus({ preventScroll: true });
  closePrompt();
  const url = detect(source.value).url;
  quick.hidden = !url || input.value.includes(url);
  dialog.showModal();
  input.focus({ preventScroll: true });
  unread(0);
  log.scrollTop = log.scrollHeight;
  poll();
}

$('startFeedback').onclick = $('openFeedback').onclick = openFeedback;
dialog.onclick = event => {
  if (event.target !== dialog) return;
  const r = dialog.getBoundingClientRect();
  if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) dialog.close();
};
$('closeFeedback').onclick = () => dialog.close();
dialog.onclose = () => {
  dialog.querySelectorAll('video').forEach(video => video.pause());
  checking?.abort();
  poll();
};
document.addEventListener('visibilitychange', poll);
window.addEventListener('storage', e => {
  if (e.key === key && e.newValue !== sid) {
    setSession(e.newValue || '');
    poll();
  }
});

let pendingSend;
$('chatForm').onsubmit = async e => {
  e.preventDefault();
  const body = input.value.trim();
  const file = attachment;
  if (send.disabled) return;
  if (!body && !file) {
    error.textContent = '请填写反馈内容或选择图片、视频。';
    return;
  }
  stopPolling();
  send.disabled = attach.disabled = remove.disabled = picker.disabled = true;
  input.readOnly = true;
  error.textContent = '';
  try {
    if (!pendingSend || pendingSend.sid !== sid || pendingSend.body !== body || pendingSend.file !== file) {
      pendingSend = { sid, body, file, key: crypto.randomUUID() };
    }
    const attempt = pendingSend;
    if (!attempt.sid && !attempt.prepared) {
      await request('prepare', { method: 'POST' });
      attempt.prepared = true;
    }
    let turnstile = '';
    if (Date.now() >= verifiedUntil) {
      checking = new AbortController();
      send.textContent = '验证中…';
      turnstile = await verifyVisitor(verification, checking.signal, 'feedback');
      checking.signal.throwIfAborted();
      checking = null;
    }
    send.textContent = file ? '上传中…' : '发送中…';
    if (attempt.sid !== sid) throw new Error('Session changed');
    const fields = { sessionId: sid, body, turnstile };
    let options;
    if (file) {
      const form = new FormData();
      for (const [key, value] of Object.entries(fields)) form.set(key, value);
      form.set('image', file);
      options = { method: 'POST', body: form };
    } else {
      options = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(fields) };
    }
    options.headers = { ...options.headers, 'Idempotency-Key': attempt.key };
    if (!attempt.sid) options.headers['X-Chat-First'] = '1';
    const data = await request('send', options);
    pendingSend = null;
    clearFile();
    input.value = '';
    if (sid !== data.sessionId) setSession(data.sessionId);
    verifiedUntil = Date.now() + 30000;
    showPresence(data);
    // Read from the previous cursor so a concurrent reply is never skipped.
    if (!after) append(data.message);
  } catch (err) {
    verifiedUntil = 0;
    if (err.code === 'CHAT_START_EXPIRED' && pendingSend) pendingSend.prepared = false;
    if (err.name !== 'AbortError') {
      error.textContent = err.public ? err.message : err.name === 'VerificationError'
        ? '人机验证未完成，请重试' : '发送结果未确认。请保留当前页面和原内容，重新点击发送以确认。';
    }
  } finally {
    checking = null;
    input.readOnly = false;
    send.disabled = attach.disabled = remove.disabled = picker.disabled = false;
    send.textContent = '发送';
    poll();
  }
};

poll();
