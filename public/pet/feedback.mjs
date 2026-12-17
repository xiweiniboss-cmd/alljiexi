import { verifyVisitor } from '../verification.mjs?v=2';

const $ = id => document.getElementById(id);
const dialog = $('feedback');
const log = $('conversation');
const input = $('chatText');
const send = $('chatSend');
const error = $('chatError');
const presence = $('presence');
const badge = $('unread');
const verification = $('chatVerification');
verification.dataset.sitekey = $('verification').dataset.sitekey;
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

function showPresence(data) {
  presence.textContent = data.adminOnline ? '站长在线' : '站长暂离，可以留言';
  presence.classList.toggle('online', data.adminOnline);
}

function unread(count) {
  badge.hidden = !count;
  badge.textContent = count > 99 ? '99+' : String(count);
  $('petButton').setAttribute('aria-label', '可露希尔，在线反馈' + (count ? '，有新回复' : ''));
}

function append(message) {
  if (message.id <= after) return;
  const row = document.createElement('div');
  const mine = message.sender === 'user';
  row.className = 'chat-message' + (mine ? ' mine' : '');
  row.textContent = message.body + (message.attKey ? ' [当前站点暂不支持查看附件]' : '');
  row.setAttribute('aria-label', (mine ? '我：' : '站长：') + row.textContent);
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
  if (document.hidden || send.disabled || (!sid && !dialog.open)) return;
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
      presence.classList.remove('online');
      presence.textContent = '连接中断，正在重试…';
    }
  } finally {
    if (!signal.aborted) pollTimer = setTimeout(poll, dialog.open ? (sid ? 4500 : 20000) : 30000);
  }
}

export function openFeedback() {
  dialog.showModal();
  unread(0);
  log.scrollTop = log.scrollHeight;
  poll();
}

$('openFeedback').onclick = openFeedback;
$('closeFeedback').onclick = () => dialog.close();
dialog.onclose = () => {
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

$('chatForm').onsubmit = async e => {
  e.preventDefault();
  const body = input.value.trim();
  if (!body || send.disabled) return;
  stopPolling();
  send.disabled = true;
  input.readOnly = true;
  error.textContent = '';
  try {
    let turnstile = '';
    if (Date.now() >= verifiedUntil) {
      checking = new AbortController();
      send.textContent = '验证中…';
      turnstile = await verifyVisitor(verification, checking.signal, 'feedback');
      checking.signal.throwIfAborted();
      checking = null;
    }
    send.textContent = '发送中…';
    const data = await request('send', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: sid, body, turnstile }),
    });
    input.value = '';
    if (sid !== data.sessionId) setSession(data.sessionId);
    verifiedUntil = Date.now() + 30000;
    showPresence(data);
    // Read from the previous cursor so a concurrent reply is never skipped.
    if (!after) append(data.message);
  } catch (err) {
    verifiedUntil = 0;
    if (err.name !== 'AbortError') {
      error.textContent = err.public ? err.message : err.name === 'VerificationError'
        ? '人机验证未完成，请重试' : '未确认发送结果，请检查对话记录后再试';
    }
  } finally {
    checking = null;
    input.readOnly = false;
    send.disabled = false;
    send.textContent = '发送';
    poll();
  }
};

poll();
