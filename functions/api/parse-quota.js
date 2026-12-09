import { readParseUsage } from '../../lib/admission.mjs';
import { DAILY_PARSE_LIMIT as limit } from '../../public/parse-quota.js';

export async function onRequestGet({ request, env }) {
  const headers = { 'Cache-Control': 'no-store' };
  const used = await readParseUsage(request, env);
  if (used === null) {
    return Response.json({ ok: false, error: '服务繁忙，请稍后再试' }, { status: 503, headers });
  }
  return Response.json({ ok: true, limit, used, remaining: Math.max(0, limit - used) }, { headers });
}
