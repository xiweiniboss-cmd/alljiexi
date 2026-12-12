import { redfoxClient, protectionResponse } from '../../budget/client.mjs';
function reply(body, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

function secret(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function bearerToken(request) {
  const raw = request.headers.get('Authorization') || '';
  const match = raw.match(/^Bearer\s+(\S+)\s*$/);
  return match ? match[1] : '';
}

async function tokenMatches(provided, expected) {
  const enc = new TextEncoder();
  const left = enc.encode(provided);
  const right = enc.encode(expected);
  const key = await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const [leftMac, rightMac] = await Promise.all([
    crypto.subtle.sign('HMAC', key, left),
    crypto.subtle.sign('HMAC', key, right),
  ]);
  const a = new Uint8Array(leftMac);
  const b = new Uint8Array(rightMac);
  let diff = left.byteLength === right.byteLength ? 0 : 1;
  for (let i = 0; i < a.byteLength; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function points(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export async function onRequest({ request, env }) {
  if (request.method !== 'GET') return reply({ error: '方法不允许。' }, 405);
  const balanceToken = secret(env.BALANCE_TOKEN);
  const apiKey = secret(env.REDFOX_API_KEY);
  const provided = bearerToken(request);
  if (!balanceToken) {
    await tokenMatches(provided, '\0');
    return reply({ error: '未授权。' }, 401);
  }
  if (!await tokenMatches(provided, balanceToken)) return reply({ error: '未授权。' }, 401);
  if (!apiKey) return reply({ error: '服务未就绪。' }, 503);
  try {
    const guardedFetch = redfoxClient(request, env, 'balance', request.headers.get('cf-ray') || crypto.randomUUID());
    const balanceUrl = new URL('https://redfox.hk/story/web/points/api-key/balance');
    balanceUrl.searchParams.set('apiKey', apiKey);
    const upstream = await guardedFetch(balanceUrl.href, {
      method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(15000),
      headers: { REDFOX_API_KEY: apiKey },
    });
    if (!upstream.ok) throw new Error();
    const payload = await upstream.json();
    if (payload.code !== 2000) throw new Error();
    const data = payload.data ?? payload;
    const totalAvailablePoints = points(data.totalAvailablePoints);
    const freeAvailablePoints = points(data.freeAvailablePoints);
    const paidAvailablePoints = points(data.paidAvailablePoints);
    if (totalAvailablePoints === null || freeAvailablePoints === null || paidAvailablePoints === null) {
      throw new Error();
    }
    return reply({
      totalAvailablePoints,
      freeAvailablePoints,
      paidAvailablePoints,
      checkedAt: new Date().toISOString(),
    });
  } catch (e) {
    if (e.protectedStatus && e.protectedStatus !== 502) return protectionResponse(e);
    return reply({ error: '暂时无法查询余额。' }, 502);
  }
}
