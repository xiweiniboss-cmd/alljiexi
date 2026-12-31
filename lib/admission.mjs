import { productionHost } from './hosts.mjs';
import { mediaUnconsumed, mediaTask } from '../budget/client.mjs';
import { DAILY_PARSE_LIMIT } from '../public/parse-quota.js';

const DAY = 86400000;
const SHANGHAI_OFFSET = 8 * 3600000;
const COOLDOWN = 60000;
const busy = () => Response.json({ error: '解析服务暂不可用，请稍后再试。' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
const denied = () => Response.json({ error: '人机验证未通过，请重新验证。' }, { status: 403, headers: { 'Cache-Control': 'no-store' } });

function rateLimited(daily, retryAt, now) {
  const wait = Math.max(1, Math.ceil((retryAt - now) / 1000));
  const error = daily ? `今日解析次数已用完（${DAILY_PARSE_LIMIT} 次），明天再来吧` : '解析太频繁，请 ' + wait + ' 秒后再试。';
  return Response.json({ error }, { status: 429, headers: { 'Cache-Control': 'no-store', 'Retry-After': String(wait) } });
}

function networkKey(ip) {
  if (!ip.includes(':')) return ip;
  // URL 解析器规范化 IPv6，再把 /64 之后的地址段置零。
  const canonical = new URL('http://[' + ip + ']').hostname.slice(1, -1);
  const [left, right] = canonical.split('::');
  const head = left ? left.split(':') : [];
  const tail = right ? right.split(':') : [];
  const parts = [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail];
  if (parts.slice(0, 6).join(':') === '0:0:0:0:0:ffff') {
    const high = parseInt(parts[6], 16), low = parseInt(parts[7], 16);
    return [high >> 8, high & 255, low >> 8, low & 255].join('.');
  }
  return parts.slice(0, 4).join(':') + '::/64';
}

function quotaPrefix(ip) {
  return 'alljiexi:' + networkKey(ip) + ':';
}


// Use the Beijing admission day even if settlement crosses midnight.
// SQLite comparisons require a finite bound. Keep counters and cooldowns intact.
export function christmasUnlimited(day) {
  return day >= '2026-12-25' && day <= '2027-01-01';
}
export function parseLimit(day) {
  return christmasUnlimited(day) ? Number.MAX_SAFE_INTEGER : DAILY_PARSE_LIMIT;
}

export function quotaDate(now) {
  return new Date(now + SHANGHAI_OFFSET).toISOString().slice(0, 10);
}

export async function readParseUsage(request, env, day = quotaDate(Date.now())) {
  const ip = request.headers.get('CF-Connecting-IP');
  if (!ip || !env.PARSE_DB) return null;
  try {
    const row = await env.PARSE_DB.prepare('SELECT n FROM rate_counter WHERE k=?')
      .bind(quotaPrefix(ip) + day).first();
    return row?.n ?? 0;
  } catch {
    return null;
  }
}

export async function checkAdmission(request, env, token, input, ctx) {
  const ip = request.headers.get('CF-Connecting-IP');
  if (!ip || !env.PARSE_DB || !env.TURNSTILE_SECRET_KEY) return busy();
  const host = productionHost(request);
  if (!host ||
      typeof token !== 'string' || !token || token.length > 2048) return mediaUnconsumed(request, denied());
  try {
    const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10000),
      body: new URLSearchParams({ secret: env.TURNSTILE_SECRET_KEY, response: token, remoteip: ip }),
    });
    if (!response.ok) return busy();
    const check = await response.json();
    if (check?.success !== true || check.hostname !== host || check.action !== 'parse') return mediaUnconsumed(request, denied());
    const task=await mediaTask(request,env,ctx,'alljiexi',input);
    if(task.error) return task.error;
    const now = Date.now();
    const localTime = now + SHANGHAI_OFFSET;
    const resetAt = now + DAY - (localTime % DAY);
    const prefix = quotaPrefix(ip);
    const key = prefix + quotaDate(now);
    // mediaTask already consumed the single-use, day/client/origin/input-bound ticket.
    if (task.renew) return { task, key, resetAt, cooldownUntil: 0 };
    const lower = prefix + quotaDate(now - COOLDOWN);
    const upper = prefix + '~';
    const db = env.PARSE_DB;
    // 先原子占用冷却时间，成功返回媒体前再计入日额度。
    const row = await db.prepare(
      'INSERT INTO rate_counter (k,n,last,exp) SELECT ?,0,?,? WHERE NOT EXISTS ' +
      '(SELECT 1 FROM rate_counter WHERE k >= ? AND k < ? AND last > ?) ' +
      'ON CONFLICT(k) DO UPDATE SET last=excluded.last WHERE rate_counter.n < ? RETURNING n'
    ).bind(key, now, now + 2 * DAY, lower, upper, now - COOLDOWN, parseLimit(quotaDate(now))).first();
    if (row) return { task, key, resetAt, cooldownUntil: now + COOLDOWN };
    const counter = await db.prepare(
      'SELECT (SELECT n FROM rate_counter WHERE k=?) AS n, MAX(last) AS last FROM rate_counter WHERE k >= ? AND k < ?'
    ).bind(key, lower, upper).first();
    if (!counter) return busy();
    const daily = counter.n >= parseLimit(quotaDate(now));
    return rateLimited(daily, Math.max(daily ? resetAt : 0, counter.last + COOLDOWN), now);
  } catch {
    return busy();
  }
}

export async function recordParseSuccess(db, { key, resetAt }) {
  try {
    const row = await db.prepare(
      'UPDATE rate_counter SET n=n+1 WHERE k=? AND n < ? RETURNING n'
    ).bind(key, parseLimit(key.slice(-10))).first();
    return row ? null : rateLimited(true, resetAt, Date.now());
  } catch {
    return busy();
  }
}
