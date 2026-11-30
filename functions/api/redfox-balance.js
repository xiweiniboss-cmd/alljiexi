function reply(body, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

function secret(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function bearerToken(request) {
  const raw = request.headers.get('Authorization') || '';
  const match = raw.match(/^Bearer\s+(\S+)/i);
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
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

export async function onRequest({ request, env }) {
  if (request.method !== 'GET') return reply({ error: '方法不允许。' }, 405);
  const balanceToken = secret(env.BALANCE_TOKEN);
  const apiKey = secret(env.REDFOX_API_KEY);
  if (!balanceToken || !apiKey) return reply({ error: '服务未就绪。' }, 503);
  if (!await tokenMatches(bearerToken(request), balanceToken)) return reply({ error: '未授权。' }, 401);
  try {
    const upstream = await fetch('https://redfox.hk/story/web/points/api-key/balance', {
      method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(15000),
      headers: { REDFOX_API_KEY: apiKey },
    });
    if (!upstream.ok) throw new Error();
    const payload = await upstream.json();
    if (payload.code && Number(payload.code) !== 2000) throw new Error();
    const data = payload.data ?? payload;
    return reply({
      totalAvailablePoints: points(data.totalAvailablePoints),
      freeAvailablePoints: points(data.freeAvailablePoints),
      paidAvailablePoints: points(data.paidAvailablePoints),
      checkedAt: new Date().toISOString(),
    });
  } catch {
    return reply({ error: '暂时无法查询余额。' }, 502);
  }
}
