import { productionHost } from '../../../lib/hosts.mjs';
import { attachmentBucket } from '../../../lib/attachment-bucket.js';
import { createLiveChat } from '../../../lib/live-chat.js';

const chat = createLiveChat('alljiexi');

export async function onRequest({ request, env }) {
  const unavailable = () => Response.json({ ok: false, error: '在线反馈暂不可用，请稍后再试' },
    { status: 503, headers: { 'Cache-Control': 'no-store' } });
  if (!env.TURNSTILE_SECRET_KEY || !productionHost(request)) return unavailable();
  try {
    return await chat.handle(request, {
      PARSE_DB: env.PARSE_DB,
      TURNSTILE_SECRET_KEY: env.TURNSTILE_SECRET_KEY,
      FEEDBACK_BUCKET: env.FEEDBACK_BUCKET ?? attachmentBucket(env.PARSE_DB),
    }) ?? new Response(null, { status: 404 });
  } catch {
    return unavailable();
  }
}
