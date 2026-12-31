import { christmasUnlimited, quotaDate, readParseUsage } from '../../lib/admission.mjs';
import { DAILY_PARSE_LIMIT as limit } from '../../public/parse-quota.js';

export async function onRequestGet({ request, env }) {
  const headers = { 'Cache-Control': 'no-store' };
  let day = quotaDate(Date.now());
  let used = await readParseUsage(request, env, day);
  const current = quotaDate(Date.now());
  if (used !== null && day !== current) {
    day = current;
    used = await readParseUsage(request, env, day);
  }
  if (used === null) {
    return Response.json({ ok: false, error: '服务繁忙，请稍后再试' }, { status: 503, headers });
  }
  return Response.json(christmasUnlimited(day)
    ? { ok: true, unlimited: true, limit: null, used, remaining: null }
    : { ok: true, limit, used, remaining: Math.max(0, limit - used) }, { headers });
}
