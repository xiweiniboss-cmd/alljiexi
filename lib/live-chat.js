import { productionHost } from './hosts.mjs';
import { readChatFile, fileResponse } from './chat-range.js';
import { deliveryOperation, identifyPayload, receipt, deliver } from './chat-delivery.js';
// Adapted from allfeedback/shared/live-chat.js for the alljiexi Pages origin.
// 在线对话 + 桌宠素材服务模块（原件，各解析站内嵌同一份）
// 依赖绑定：PARSE_DB（D1 parse_log，含 chat_sessions / chat_messages / chat_presence / blocklist / rate_counter）
//          FEEDBACK_BUCKET（R2 xhs-feedback-files，用于 chat/ 聊天截图与 pet/ 桌宠动图）
// 人机验证：TURNSTILE_SECRET_KEY（与各站解析共用，fail-closed；仅显式设置 TURNSTILE_DISABLED=1 时跳过）

// ==== live-chat v1 BEGIN ====
function createLiveChat(site, opts = {}) {
  const SAFE_SITE = /^[a-z0-9_-]{1,32}$/.test(String(site || '')) ? String(site) : 'other';
  const TYPE_TO_EXT = {
    'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/pjpeg': 'jpg',
    'image/gif': 'gif', 'image/webp': 'webp', 'image/heic': 'heic', 'image/heif': 'heif',
    'image/avif': 'avif', 'image/bmp': 'bmp',
    'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm', 'video/ogg': 'ogv',
    'video/x-matroska': 'mkv', 'video/x-m4v': 'm4v', 'video/3gpp': '3gp', 'video/3gpp2': '3g2',
  };
  const SID_RE = /^ch_[a-z0-9_]{6,64}$/;
  const TOKEN_RE = /^[a-f0-9]{32,96}$/;
  const CHAT_COOKIE = 'cl_chat_auth';
  const FILE_MAX = 20 * 1024 * 1024;
  const JSON_BODY_MAX = 16 * 1024;
  const FORM_BODY_MAX = FILE_MAX + 512 * 1024;
  const BODY_MAX = 2000;
  const ONLINE_WINDOW_MS = 35000;
  const DAILY_MSG_LIMIT = 120;
  const DAILY_SESSION_LIMIT = 10;
  const DAILY_UPLOAD_LIMIT = 20;
  const MSG_COOLDOWN_MS = 1200;
  const HUMAN_PASS_TTL_MS = 15 * 60 * 1000;
  const now = opts.now || (() => Date.now());

  const lcJson = (data, status = 200, extraHeaders) => {
    const h = new Headers({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    if (extraHeaders) {
      for (const [k, v] of Object.entries(extraHeaders)) h.append(k, v);
    }
    return new Response(JSON.stringify(data), { status, headers: h });
  };

  const lcStr = (v, n) => String(v == null ? '' : v).slice(0, n);
  const lcCleanPreview = (v) =>
    Array.from(String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim())
      .slice(0, 120)
      .join('');

  const lcCleanName = (v, fallback) => {
    let s = String(v == null ? '' : v).split(/[\/\\]/).pop() || '';
    s = s.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff"<>|:*?]/g, '').replace(/\s+/g, ' ').trim();
    return (s || fallback || 'file').slice(0, 120);
  };

  const lcFlag = (v) => /^(1|true|yes|on)$/i.test(String(v == null ? '' : v).trim());
  const lcNormType = (t) => String(t || '').toLowerCase().split(';')[0].trim();
  const lcSafeType = (t) => Object.prototype.hasOwnProperty.call(TYPE_TO_EXT, lcNormType(t));

  function lcMatchMagic(type, bytes) {
    if (!bytes || bytes.length < 4) return false;
    const t = lcNormType(type);
    const hasFtyp = () => bytes.length >= 8 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70;
    if (t === 'image/png') return bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47 && bytes[4] === 0x0D && bytes[5] === 0x0A && bytes[6] === 0x1A && bytes[7] === 0x0A;
    if (t === 'image/jpeg' || t === 'image/jpg' || t === 'image/pjpeg') return bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF;
    if (t === 'image/gif') return bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38;
    if (t === 'image/webp') return bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
    if (t === 'image/bmp') return bytes[0] === 0x42 && bytes[1] === 0x4D;
    if (t === 'image/heic' || t === 'image/heif' || t === 'image/avif') return hasFtyp();
    if (t === 'video/mp4' || t === 'video/quicktime' || t === 'video/x-m4v' || t === 'video/3gpp' || t === 'video/3gpp2') return hasFtyp();
    if (t === 'video/webm' || t === 'video/x-matroska') return bytes[0] === 0x1A && bytes[1] === 0x45 && bytes[2] === 0xDF && bytes[3] === 0xA3;
    if (t === 'video/ogg') return bytes[0] === 0x4F && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53;
    return false;
  }

  function lcSafePage(p, ownOrigin) {
    p = lcStr(p, 300).trim();
    try {
      const u = new URL(p);
      if ((u.protocol === 'https:' || u.protocol === 'http:') && u.origin === ownOrigin) {
        return (u.origin + u.pathname).slice(0, 300);
      }
    } catch {}
    return (ownOrigin + '/').slice(0, 300);
  }

  function lcIpKey(ip) {
    ip = String(ip || '').trim().toLowerCase();
    if (!ip.includes(':')) return ip;
    let s = ip.split('%')[0];
    const v4 = s.match(/(\d{1,3}(?:\.\d{1,3}){3})$/);
    if (v4 && /^::(ffff:)?[\d.]+$/.test(s)) return v4[1];
    if (v4) s = s.slice(0, -v4[1].length) + '0:0';
    const halves = s.split('::');
    const head = halves[0] ? halves[0].split(':') : [];
    let parts = head;
    if (halves.length > 1) {
      const tail = halves[1] ? halves[1].split(':') : [];
      parts = head.concat(Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), tail);
    }
    parts = parts.slice(0, 4).map((x) => (parseInt(x || '0', 16) || 0).toString(16));
    while (parts.length < 4) parts.push('0');
    return parts.join(':') + '::/64';
  }

  function lcSafeEqual(a, b) {
    a = String(a || '');
    b = String(b || '');
    if (a.length !== b.length) return false;
    let x = 0;
    for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return x === 0;
  }

  function lcRandHex(bytes) {
    const buf = new Uint8Array(bytes);
    crypto.getRandomValues(buf);
    let out = '';
    for (const b of buf) out += b.toString(16).padStart(2, '0');
    return out;
  }

  async function lcSha256(str) {
    const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(str)));
    let out = '';
    for (const b of new Uint8Array(d)) out += b.toString(16).padStart(2, '0');
    return out;
  }

  function lcSameOrigin(request, requireProof) {
    const sfs = request.headers.get('Sec-Fetch-Site');
    if (sfs && sfs !== 'same-origin') return false;
    const o = request.headers.get('Origin');
    const own = new URL(request.url).origin;
    if (o && o !== own) return false;
    if (requireProof && !o && sfs !== 'same-origin') return false;
    return true;
  }

  function lcReadAuthCookie(request) {
    const raw = request.headers.get('Cookie') || '';
    for (const part of raw.split(';')) {
      const idx = part.indexOf('=');
      if (idx > 0 && part.slice(0, idx).trim() === CHAT_COOKIE) {
        const val = part.slice(idx + 1).trim();
        const dot = val.indexOf('.');
        if (dot > 0) return { sid: val.slice(0, dot), token: val.slice(dot + 1) };
      }
    }
    return { sid: '', token: '' };
  }

  function lcMakeAuthCookie(sid, token) {
    return CHAT_COOKIE + '=' + sid + '.' + token + '; Path=/api/chat; Max-Age=2592000; HttpOnly; Secure; SameSite=Strict';
  }

  function lcTokenFor(request, sid) {
    const hdr = request.headers.get('X-Chat-Token') || '';
    if (hdr) return hdr;
    const ck = lcReadAuthCookie(request);
    if (ck.sid && ck.token && (!sid || ck.sid === sid)) return ck.token;
    return '';
  }

  async function getAdminPresence(db) {
    try {
      const r = await db.prepare("SELECT last_seen FROM chat_presence WHERE k = 'admin'").first();
      // A negative timestamp preserves the last heartbeat after explicit logout.
      const ts = Number(r && r.last_seen);
      if (Number.isFinite(ts) && ts !== 0) {
        const age = Math.max(0, now() - Math.abs(ts));
        return {
          adminOnline: ts > 0 && age < ONLINE_WINDOW_MS,
          adminLastSeenMinutesAgo: Math.floor(age / 60000),
        };
      }
    } catch {}
    return { adminOnline: false, adminLastSeenMinutesAgo: null };
  }

  async function authSession(db, sid, token) {
    if (!SID_RE.test(sid) || !TOKEN_RE.test(token)) return { ok: false, exists: false, row: null };
    const row = await db.prepare('SELECT id, token_hash, status, unread_user FROM chat_sessions WHERE id = ? AND site = ?').bind(sid, SAFE_SITE).first();
    if (!row) return { ok: true, exists: false, row: null };
    const hash = await lcSha256(token);
    if (!lcSafeEqual(hash, row.token_hash)) return { ok: false, exists: true, row: null };
    return { ok: true, exists: true, row };
  }

  // Cache only completed lookups, scoped to the binding. Never share request
  // promises between Workers events or cache a failed database read.
  const blockCaches = new WeakMap();
  async function isBlocked(db, rawIp, deviceId, fp, sending = false) {
    const ip = String(rawIp || '').trim().toLowerCase();
    const dev = String(deviceId || '').trim().toLowerCase();
    const f = String(fp || '').trim().toLowerCase();
    if (!sending && opts.isBlocked) return opts.isBlocked({PARSE_DB:db}, ip, dev, f);
    const conditions = [], values = [];
    for (const value of new Set([ip, lcIpKey(ip)])) {
      if (value) { conditions.push("(type = 'ip' AND value = ?)"); values.push(value); }
    }
    if (dev) { conditions.push("(type = 'device' AND value = ?)"); values.push(dev); }
    if (/^[0-9a-f]{32}$/.test(f)) { conditions.push("(type = 'fp' AND value = ?)"); values.push(f); }
    if (!conditions.length) return false;
    let cache = blockCaches.get(db);
    if (!cache) blockCaches.set(db, cache = new Map());
    const key = JSON.stringify([ip,dev,f]);
    const hit = cache.get(key);
    if (!sending && hit && hit.until > now()) return hit.blocked;
    let timer;
    try {
      const query = db.prepare('SELECT 1 AS hit FROM blocklist WHERE ' + conditions.join(' OR ') + ' LIMIT 1').bind(...values).first();
      const row = await Promise.race([query, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('blocklist timeout')), 1500);
      })]);
      const blocked = !!row?.hit;
      if (cache.size >= 1024) cache.delete(cache.keys().next().value);
      cache.set(key, {blocked,until:now()+60000});
      return blocked;
    } catch {
      return hit?.blocked || false;
    } finally { clearTimeout(timer); }
  }

  function lcTurnstileRequired(env) {
    return !(env && lcFlag(env.TURNSTILE_DISABLED));
  }

  async function hasHumanPass(db, sid, rawIp) {
    const ip = lcIpKey(rawIp);
    if (!sid || !ip) return false;
    try {
      const r = await db.prepare('SELECT exp FROM rate_counter WHERE k = ?').bind('chat_hp:' + sid + ':' + ip).first();
      return !!(r && Number(r.exp) > now());
    } catch {
      return false;
    }
  }

  async function grantHumanPass(db, sid, rawIp) {
    const ip = lcIpKey(rawIp);
    if (!sid || !ip) return;
    const t = now();
    try {
      await db.prepare(
        'INSERT INTO rate_counter (k, n, last, exp) VALUES (?, 1, ?, ?) ' +
        'ON CONFLICT(k) DO UPDATE SET n = n + 1, last = excluded.last, exp = excluded.exp'
      ).bind('chat_hp:' + sid + ':' + ip, t, t + HUMAN_PASS_TTL_MS).run();
    } catch {}
  }

  async function verifyTurnstile(token, env, request) {
    const secret = String((env && env.TURNSTILE_SECRET_KEY) || '').trim();
    if (!secret) return { ok: false, status: 503, code: 'HUMAN_UNAVAILABLE', error: '人机验证未就绪，请稍后再试' };
    token = String(token || '').trim();
    if (!token || token.length > 2048) return { ok: false, status: 400, code: 'HUMAN_REQUIRED', error: '请先完成人机验证后再发送' };
    try {
      const fd = new URLSearchParams();
      fd.set('secret', secret);
      fd.set('response', token);
      const ip = request.headers.get('cf-connecting-ip') || '';
      if (ip) fd.set('remoteip', ip);
      const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
        method: 'POST', redirect: 'manual',
        body: fd,
        signal: AbortSignal.timeout(10000),
      });
      if (!r.ok) return { ok: false, status: 503, code: 'HUMAN_UNAVAILABLE', error: '人机验证服务繁忙，请稍后重试' };
      const j = await r.json().catch(() => null);
      if (!j || j.success !== true) return { ok: false, status: 403, code: 'HUMAN_FAILED', error: '人机验证未通过，请重新验证后再发送' };
      const reqHost = productionHost(request);
      if (!reqHost || j.hostname !== reqHost || j.action !== 'feedback') {
        return { ok: false, status: 403, code: 'HUMAN_FAILED', error: '人机验证域名不匹配，请刷新页面重试' };
      }
      return { ok: true };
    } catch {
      return { ok: false, status: 503, code: 'HUMAN_UNAVAILABLE', error: '人机验证服务繁忙，请稍后重试' };
    }
  }

  async function takeDailyCounter(db, key, limit, cooldownMs, limitMsg, coolMsg) {
    const t = now();
    const cutoff = cooldownMs > 0 ? t - cooldownMs : t + 1;
    try {
      const got = await db.prepare(
        'INSERT INTO rate_counter (k, n, last, exp) VALUES (?, 1, ?, ?) ' +
        'ON CONFLICT(k) DO UPDATE SET n = n + 1, last = excluded.last ' +
        'WHERE rate_counter.n < ? AND rate_counter.last <= ? RETURNING n'
      ).bind(key, t, t + 2 * 86400000, limit, cutoff).first();
      if (got) return { ok: true };
      const cur = await db.prepare('SELECT n, last FROM rate_counter WHERE k = ?').bind(key).first();
      if (cur && Number(cur.n) >= limit) return { ok: false, status: 429, error: limitMsg };
      return { ok: false, status: 429, error: coolMsg };
    } catch {
      return { ok: false, status: 503, error: '服务繁忙，请稍后重试' };
    }
  }

  async function takeMsgQuota(db, rawIp) {
    const ip = lcIpKey(rawIp);
    if (!ip) return { ok: false, status: 503, error: '无法识别客户端，请稍后重试' };
    const day = new Date(now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
    return takeDailyCounter(db, 'chat:' + ip + ':' + day, DAILY_MSG_LIMIT, MSG_COOLDOWN_MS, '今日发送消息过多，请明天再试', '发送太快了，请稍等一下');
  }

  async function takeSessionQuota(db, rawIp) {
    const ip = lcIpKey(rawIp);
    if (!ip) return { ok: false, status: 503, error: '无法识别客户端，请稍后重试' };
    const day = new Date(now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
    return takeDailyCounter(db, 'chat_sess:' + ip + ':' + day, DAILY_SESSION_LIMIT, 0, '今日新建对话过多，请明天再试', '操作太频繁，请稍后重试');
  }

  async function takeUploadQuota(db, rawIp) {
    const ip = lcIpKey(rawIp);
    if (!ip) return { ok: false, status: 503, error: '无法识别客户端，请稍后重试' };
    const day = new Date(now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
    return takeDailyCounter(db, 'chat_up:' + ip + ':' + day, DAILY_UPLOAD_LIMIT, 0, '今日发送图片/视频次数已达上限，请明天再试', '上传太快了，请稍后重试');
  }

  async function handleStatus(request, env) {
    const db = env && env.PARSE_DB;
    if (!db || typeof db.prepare !== 'function') return lcJson({ ok: false, error: '对话服务暂不可用' }, 503);
    const sp = new URL(request.url).searchParams;
    const sid = sp.get('sessionId') || '';
    const token = lcTokenFor(request, sid);
    if (!sid) {
      // A quota-only D1 binding cannot deliver feedback to the support inbox.
      await db.prepare('SELECT s.id, m.id, p.k FROM chat_sessions s, chat_messages m, chat_presence p LIMIT 0').all();
    }
    const presence = getAdminPresence(db);
    const humanRequired = lcTurnstileRequired(env);
    let unreadUser = 0, sessionStatus = '', exists = false, humanVerified = !humanRequired;
    if (sid && token) {
      const auth = await authSession(db, sid, token);
      if (auth.ok && auth.exists && auth.row) {
        exists = true;
        unreadUser = Number(auth.row.unread_user) || 0;
        sessionStatus = auth.row.status || 'open';
        if (humanRequired) {
          humanVerified = await hasHumanPass(db, sid, request.headers.get('cf-connecting-ip') || '');
        }
      }
    }
    return lcJson({ ok: true, attachments: !!env.FEEDBACK_BUCKET, ...await presence, unreadUser, sessionStatus, exists, humanRequired, humanVerified });
  }

  async function handleMessages(request, env) {
    const db = env && env.PARSE_DB;
    if (!db || typeof db.prepare !== 'function') return lcJson({ ok: false, error: '对话服务暂不可用' }, 503);
    const clientIp = request.headers.get('cf-connecting-ip') || '';
    const fp = request.headers.get('X-Device-Fp') || '';
    if (await isBlocked(db, clientIp, '', fp)) return lcJson({ ok: false, error: '访问受限' }, 403);
    const sp = new URL(request.url).searchParams;
    const sid = sp.get('sessionId') || '';
    const token = lcTokenFor(request, sid);
    const afterId = Math.max(0, parseInt(sp.get('afterId') || '0', 10) || 0);
    const [adminPresence, auth] = await Promise.all([getAdminPresence(db), authSession(db, sid, token)]);
    if (!auth.ok) return lcJson({ ok: false, error: '会话校验失败' }, 403);
    if (!auth.exists) return lcJson({ ok: true, exists: false, ...adminPresence, status: '', messages: [] });
    const rows = await db.prepare(
      'SELECT id, sender, body, att_key, att_type, att_name, att_size, created_at FROM chat_messages WHERE session_id = ? AND id > ? ORDER BY id ASC LIMIT 100'
    ).bind(sid, afterId).all();
    const list = ((rows && rows.results) || []).map((m) => ({
      id: Number(m.id),
      sender: m.sender,
      body: m.body || '',
      attKey: m.att_key || '',
      attType: m.att_type || '',
      attName: m.att_name || '',
      attSize: Number(m.att_size) || 0,
      createdAt: Number(m.created_at) || 0,
    }));
    if (Number(auth.row.unread_user) > 0) {
      try {
        await db.prepare(`UPDATE chat_sessions SET unread_user=MIN(unread_user,
          (SELECT count(*) FROM chat_messages WHERE session_id=? AND sender='admin' AND id>?))
          WHERE id=? AND site=?`).bind(sid, list.at(-1)?.id ?? afterId, sid, SAFE_SITE).run();
      } catch {}
    }
    return lcJson(
      { ok: true, exists: true, status: auth.row.status || 'open', ...adminPresence, messages: list },
      200,
      { 'Set-Cookie': lcMakeAuthCookie(sid, token) }
    );
  }

  // Establish a browser secret before the first response can be lost. It is
  // never returned in JSON, stored in D1, or accepted as a session token.
  function firstSecret(request) {
    const match = /(?:^|;\s*)__Host-chat_start=(\d{13})\.([a-f0-9]{64})(?:;|$)/.exec(request.headers.get('Cookie') || '');
    const age = match ? now() - Number(match[1]) : Infinity;
    return age >= -5000 && age < 900000 ? match[1] + '.' + match[2] : '';
  }

  function prepareFirst(request) {
    if (request.method !== 'POST') return lcJson({ ok: false }, 405);
    if (!lcSameOrigin(request, true)) return lcJson({ ok: false }, 403);
    // No session or quota is allocated until the verified send.
    // Another tab may already be waiting for acknowledgement.
    if (firstSecret(request)) return lcJson({ ok: true });
    const secret = now() + '.' + lcRandHex(32);
    return lcJson({ ok: true }, 200, {
      'Set-Cookie': '__Host-chat_start=' + secret + '; Path=/; Max-Age=900; HttpOnly; Secure; SameSite=Strict',
    });
  }

  function firstToken(secret, operation, sid) {
    return lcSha256(JSON.stringify(['chat-start-v1', secret, operation, sid]));
  }

  async function handleSend(request, env) {
    if (request.method !== 'POST') return lcJson({ ok: false, error: '方法不支持' }, 405);
    if (!lcSameOrigin(request, true)) return lcJson({ ok: false, error: '禁止跨站请求' }, 403);
    const db = env && env.PARSE_DB;
    if (!db || typeof db.prepare !== 'function') return lcJson({ ok: false, error: '对话服务暂不可用' }, 503);

    const ct = (request.headers.get('content-type') || '').toLowerCase();
    const isMultipart = ct.includes('multipart/form-data');
    const isJsonReq = ct.includes('application/json');
    if (!isMultipart && !isJsonReq) return lcJson({ ok: false, error: '请求格式错误' }, 415);

    const declaredLen = Number(request.headers.get('content-length') || 0);
    if (Number.isFinite(declaredLen) && declaredLen > (isMultipart ? FORM_BODY_MAX : JSON_BODY_MAX)) {
      return lcJson({ ok: false, error: '请求内容过大' }, 413);
    }

    const ownOrigin = new URL(request.url).origin;
    let sid = '', token = request.headers.get('X-Chat-Token') || '', body = '', page = '', deviceId = '', file = null;
    let tsToken = request.headers.get('X-Turnstile-Token') || '';
    if (isMultipart) {
      let form;
      try { form = await request.formData(); } catch { return lcJson({ ok: false, error: '请求格式错误' }, 400); }
      sid = lcStr(form.get('sessionId'), 80).trim();
      if (!token) token = lcStr(form.get('token'), 120).trim();
      body = lcStr(form.get('body'), BODY_MAX + 1).trim();
      page = lcSafePage(form.get('page'), ownOrigin);
      deviceId = lcStr(form.get('deviceId'), 64).trim();
      if (!tsToken) tsToken = lcStr(form.get('cf-turnstile-response') || form.get('turnstile'), 2048).trim();
      const f = form.get('image');
      if (f && typeof f !== 'string' && f.size > 0) file = f;
    } else {
      let jsonBody;
      try { jsonBody = await request.json(); } catch { return lcJson({ ok: false, error: '请求格式错误' }, 400); }
      if (!jsonBody || typeof jsonBody !== 'object') return lcJson({ ok: false, error: '请求格式错误' }, 400);
      sid = lcStr(jsonBody.sessionId, 80).trim();
      if (!token) token = lcStr(jsonBody.token, 120).trim();
      body = lcStr(jsonBody.body, BODY_MAX + 1).trim();
      page = lcSafePage(jsonBody.page, ownOrigin);
      deviceId = lcStr(jsonBody.deviceId, 64).trim();
      if (!tsToken) tsToken = lcStr(jsonBody.turnstile || jsonBody['cf-turnstile-response'], 2048).trim();
    }
    if (!token && sid) token = lcTokenFor(request, sid);

    if (!body && !file) return lcJson({ ok: false, error: '请先输入消息或选择图片/视频' }, 400);
    if (body.length > BODY_MAX) return lcJson({ ok: false, error: '消息太长，请精简到 2000 字以内' }, 400);

    let attType = '';
    if (file) {
      attType = lcNormType(file.type);
      if (!lcSafeType(attType)) return lcJson({ ok: false, error: '目前只支持发送常见格式的图片和视频' }, 400);
      if (file.size > FILE_MAX) return lcJson({ ok: false, error: '单个文件不能超过 20MB' }, 400);
      let headBytes;
      try { headBytes = new Uint8Array(await file.slice(0, 16).arrayBuffer()); } catch { headBytes = null; }
      if (!lcMatchMagic(attType, headBytes)) {
        return lcJson({ ok: false, error: '文件内容与所选图片/视频格式不符，已拒绝上传' }, 400);
      }
    }

    const clientIp = request.headers.get('cf-connecting-ip') || '';
    const fp = request.headers.get('X-Device-Fp') || '';
    const [blocked, session, pass] = await Promise.all([
      isBlocked(db, clientIp, deviceId, fp, true),
      sid ? authSession(db, sid, token) : null,
      sid && lcTurnstileRequired(env) ? hasHumanPass(db, sid, clientIp) : false,
    ]);
    if (blocked) return lcJson({ ok: false, error: '访问受限' }, 403);

    let activeSid = '';
    if (sid) {
      const auth = session;
      if (!auth.ok || !auth.exists) return lcJson({ ok: false, error: '会话校验失败，请重新打开对话' }, 403);
      activeSid = sid;
    }

    // 发信息前人机验证：新会话必验；已有会话若 15 分钟内同 IP 已通过则免重复点，否则必须重新验证
    let verifiedNow = false;
    if (lcTurnstileRequired(env)) {
      const hasPass = activeSid && pass;
      if (!hasPass) {
        const vr = await verifyTurnstile(tsToken, env, request);
        if (!vr.ok) return lcJson({ ok: false, code: vr.code, error: vr.error }, vr.status);
        verifiedNow = true;
      }
    }

    if (!lcIpKey(clientIp)) return lcJson({ ok: false, error: '无法识别客户端，请稍后重试' }, 503);
    const prepared = !sid && request.headers.get('X-Chat-First') === '1';
    const secret = prepared ? firstSecret(request) : '';
    if (prepared && !request.headers.has('Idempotency-Key')) return lcJson({ ok: false, error: '缺少发送标识' }, 400);
    let operation = await deliveryOperation(request, SAFE_SITE, 'user', sid);
    const conflict = () => lcJson({ ok: false, code: 'CHAT_CONFLICT',
      error: '无法确认原消息，请在原浏览器检查对话。请勿重复发送，必要时另开对话说明情况。' }, 409);
    let prior = await db.prepare('SELECT session_id FROM chat_receipts WHERE operation=?').bind(operation).first();
    // The first operation was keyed before the browser knew its sid.
    // Accept a retry that now includes that same authenticated sid.
    if (!prior && sid && request.headers.has('Idempotency-Key')) {
      const first = await deliveryOperation(request, SAFE_SITE, 'user', '');
      prior = await db.prepare('SELECT session_id FROM chat_receipts WHERE operation=? AND session_id=?')
        .bind(first, sid).first();
      if (prior) operation = first;
    }
    if (prior) {
      if (!sid) {
        token = lcTokenFor(request, prior.session_id);
        if (!token && secret) token = await firstToken(secret, operation, prior.session_id);
        const auth = await authSession(db, prior.session_id, token);
        if (!auth.ok || !auth.exists) return conflict();
        activeSid = prior.session_id;
      }
      if (activeSid !== prior.session_id) return conflict();
      // Fail closed on missing readback or changed payload. Never fall
      // through to quota deduction or PUT for an existing operation.
      try {
        const id = await identifyPayload(operation, body, file, attType);
        const message = await receipt(db, id, activeSid, SAFE_SITE, 'user');
        if (!message) return conflict();
        return lcJson({ ok: true, sessionId: activeSid, ...await getAdminPresence(db),
          humanVerified: true, message }, 200, { 'Set-Cookie': lcMakeAuthCookie(activeSid, token) });
      } catch (error) {
        if (error.code === 'CHAT_CONFLICT') return conflict();
        return lcJson({ ok: false, error: '暂时无法确认，请保留原消息稍后重试' }, 503);
      }
    }
    if (prepared && !secret) return lcJson({ ok: false, code: 'CHAT_START_EXPIRED',
      error: '发送凭据已失效，请启用 Cookie 后重新验证发送' }, 409);

    if (file && !env.FEEDBACK_BUCKET) return lcJson({ ok: false, error: '附件功能暂未启用' }, 500);
    const quota = await takeMsgQuota(db, clientIp);
    if (!quota.ok) return lcJson({ ok: false, error: quota.error }, quota.status || 429);

    if (!activeSid) {
      const sq = await takeSessionQuota(db, clientIp);
      if (!sq.ok) return lcJson({ ok: false, error: sq.error }, sq.status || 429);
    }
    if (file) {
      const uq = await takeUploadQuota(db, clientIp);
      if (!uq.ok) return lcJson({ ok: false, error: uq.error }, uq.status || 429);
    }

    const t = now();
    const id = await identifyPayload(operation, body, file, attType);
    let newToken = '';
    let created = false;
    if (!activeSid) {
      activeSid = 'ch_' + t.toString(36) + '_' + lcRandHex(8);
      newToken = secret ? await firstToken(secret, operation, activeSid) : lcRandHex(24);
      const tokenHash = await lcSha256(newToken);
      const cf = request.cf || {};
      const country = lcStr(cf.country, 8).toUpperCase().replace(/[^A-Z]/g, '');
      const region = lcStr(cf.region, 60);
      const city = lcStr(cf.city, 60);
      const ua = lcStr(request.headers.get('user-agent'), 200);
      await db.prepare(
        'INSERT INTO chat_sessions (id, token_hash, site, page, ip, country, region, city, device_id, ua, status, unread_admin, unread_user, last_msg, last_sender, last_msg_at, created_at, updated_at) ' +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', 0, 0, '', '', 0, ?, ?)"
      ).bind(activeSid, tokenHash, SAFE_SITE, page, lcStr(clientIp, 64), country, region, city, deviceId, ua, t, t).run();
      created = true;
    }

    if (verifiedNow) await grantHumanPass(db, activeSid, clientIp);

    let attKey = '', attName = '', attSize = 0;
    if (file) {
      const ext = TYPE_TO_EXT[attType] || 'bin';
      attKey = 'chat/' + activeSid + '/' + t + '_' + lcRandHex(4) + '.' + ext;
      attName = lcCleanName(file.name, 'file.' + ext);
      attSize = Number(file.size) || 0;
    }

    let message;
    try {
      const preview = lcCleanPreview(body || (attType.startsWith('video/') ? '[视频]' : '[图片]'));
      message = await deliver(db, env.FEEDBACK_BUCKET, {
        id, sid: activeSid, site: SAFE_SITE, sender: 'user', body, preview,
        attKey, attType, attName, attSize, time: t, file,
      });
    } catch {
      if (created) {
        try {
          await db.prepare(`DELETE FROM chat_sessions WHERE id=? AND site=?
            AND NOT EXISTS(SELECT 1 FROM chat_messages WHERE session_id=?)`)
            .bind(activeSid, SAFE_SITE, activeSid).run();
        } catch {}
      }
      return lcJson({ ok: false, error: '消息保存未确认，请检查对话后重试' }, 500);
    }

    const adminPresence = await getAdminPresence(db);
    const cookieToken = newToken || token;
    return lcJson(
      {
        ok: true,
        sessionId: activeSid,
        ...adminPresence,
        humanVerified: true,
        message,
      },
      200,
      cookieToken ? { 'Set-Cookie': lcMakeAuthCookie(activeSid, cookieToken) } : undefined
    );
  }

  async function handleFile(request, env) {
    if (request.method !== 'GET') return new Response('方法不支持', { status: 405 });
    const db = env && env.PARSE_DB;
    if (!db || !env.FEEDBACK_BUCKET) return new Response('未绑定存储', { status: 500 });
    const clientIp = request.headers.get('cf-connecting-ip') || '';
    if (await isBlocked(db, clientIp, '', request.headers.get('X-Device-Fp') || '')) {
      return new Response('访问受限', { status: 403 });
    }
    const sp = new URL(request.url).searchParams;
    const key = sp.get('key') || '';
    const sid = sp.get('sid') || '';
    const token = lcTokenFor(request, sid);
    const m = key.match(/^chat\/(ch_[a-z0-9_]{6,64})\/[A-Za-z0-9._-]{1,120}$/);
    if (!m || m[1] !== sid || key.includes('..')) return new Response('参数错误', { status: 400 });
    const auth = await authSession(db, sid, token);
    if (!auth.ok || !auth.exists) return new Response('无权访问', { status: 403 });
    const obj = await readChatFile(env.FEEDBACK_BUCKET, key, request.headers.get('Range'));
    if (obj instanceof Response) return obj;
    const type = lcNormType(obj.httpMetadata && obj.httpMetadata.contentType);
    const h = new Headers({
      'Accept-Ranges': 'bytes',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'private, no-store',
    });
    if (lcSafeType(type)) {
      h.set('Content-Type', type);
    } else {
      h.set('Content-Type', 'application/octet-stream');
      h.set('Content-Disposition', 'attachment; filename="file.bin"');
    }
    return fileResponse(obj, h);
  }

  async function handle(request, env) {
    const url = new URL(request.url);
    const p = url.pathname;
    if (p === '/api/chat/status' && request.method === 'GET') return handleStatus(request, env);
    if (p === '/api/chat/messages' && request.method === 'GET') return handleMessages(request, env);
    if (p === '/api/chat/prepare') return prepareFirst(request);
    if (p === '/api/chat/send') return handleSend(request, env);
    if (p === '/api/chat/file') return handleFile(request, env);
    return null;
  }

  return { handle };
}
// ==== live-chat v1 END ====

export { createLiveChat };
