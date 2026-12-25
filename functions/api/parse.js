import { redfoxClient, withSuccessSlot } from '../../budget/client.mjs';
import { parseLimit, checkAdmission, recordParseSuccess } from '../../lib/admission.mjs';
import { siteForHost } from '../../public/detect.mjs';

function reply(body, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

function resources(data) {
  const found = new Map();
  function add(item, label) {
    const raw = typeof item === 'string' ? item : item?.downloadUrl || item?.download_url ||
      item?.url || item?.playUrl || item?.play_url || item?.url_default || item?.image_url ||
      item?.origin_url || item?.src || item?.url_list?.[0] || item?.urls?.[0] || item?.link;
    if (typeof raw !== 'string') return;
    let url;
    try { url = new URL(raw.startsWith('//') ? 'https:' + raw : raw); } catch { return; }
    if (url.protocol !== 'https:' || url.port || url.username || url.password) return;
    if (!found.has(url.href)) found.set(url.href, { url: url.href, label });
  }
  for (const key of ['resources', 'resource', 'medias', 'media_list']) {
    if (!Array.isArray(data[key])) continue;
    for (const item of data[key]) {
      const labels = { video: '视频', audio: '音频', image: '图片', photo: '图片', pic: '图片' };
      const type = String(item?.type || '').toLowerCase();
      add(item, Object.hasOwn(labels, type) ? labels[type] : '媒体');
    }
  }
  for (const key of ['srcNoMark', 'noWatermarkUrl', 'videoUrl', 'video_url', 'downloadUrl',
    'download_url', 'playUrl', 'play_url', 'url']) add(data[key], '视频');
  add(data.video, '视频');
  add(data.video_info, '视频');
  add(data.media?.video_url, '视频');
  if (Array.isArray(data.mainMvUrls)) for (const item of data.mainMvUrls) add(item, '视频');
  for (const key of ['images', 'images_list', 'imageList', 'image_list', 'pic_list', 'photos']) {
    if (Array.isArray(data[key])) for (const item of data[key]) add(item, '图片');
  }
  return [...found.values()];
}

async function readSubmission(request) {
  const maxBytes = 16 * 1024;
  if (!request.body || Number(request.headers.get('Content-Length')) > maxBytes) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0, text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } catch { return null; }
  finally { reader.releaseLock(); }
}

export async function onRequestPost(context) {
  const { request, env } = context;
  if (request.headers.get('Origin') !== new URL(request.url).origin) return reply({}, 403);
  if (request.headers.get('Content-Type')?.split(';')[0] !== 'application/json') return reply({}, 415);
  const body = await readSubmission(request);
  let url;
  try { url = new URL(body?.url); } catch { return reply({ error: '链接无效。' }, 400); }
  const site = siteForHost(url.hostname);
  if (!site?.enabled || !site.redfox || url.protocol !== 'https:' ||
      url.username || url.password || url.port || url.href.length > 5000) {
    return reply({ error: '这个链接不支持在本站解析。' }, 400);
  }
  const key = env.REDFOX_API_KEY?.trim();
  if (!key) return reply({ error: '解析服务暂不可用，请稍后重试。' }, 503);
  const admission = await checkAdmission(request, env, body.turnstile, url.href, context);
  if (admission instanceof Response) return admission;
  return withSuccessSlot(env.PARSE_DB, admission.key, parseLimit(admission.key.slice(-10)), async () => {
    try {
      const guardedFetch = redfoxClient(request, env, 'alljiexi', url.href, context);
      const upstream = await guardedFetch('https://redfox.hk/story/api/parseWork/videoDownload/' + site.redfox, {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(25000),
        headers: { 'Content-Type': 'application/json', REDFOX_API_KEY: key, 'X-API-KEY': key },
        body: JSON.stringify({ url: url.href, source: 'alljiexi' }),
      });
      if (upstream.status === 429) {
        const limited = reply({ error: '解析请求过多，请稍后再试。' }, 429);
        limited.headers.set('Retry-After', upstream.headers.get('Retry-After') || '60');
        return limited;
      }
      if (!upstream.ok) throw new Error();
      const payload = await upstream.json();
      if (payload.code && Number(payload.code) !== 2000) throw new Error();
      const data = payload.data ?? payload;
      const items = resources(data);
      if (!items.length) return reply({ error: '没有找到可打开的媒体。' }, 422);
      const result = reply({ title: String(data.title || data.desc || '').slice(0, 200), items });
      const rejected = admission.task.renew ? null : await recordParseSuccess(env.PARSE_DB, admission);
      return rejected ?? admission.task.finish(result);
    } catch (e) {
      if (e.protectedStatus) throw e;
      return reply({ error: '暂时无法解析这个链接，请稍后重试。' }, 502);
    }
  }, admission.cooldownUntil, admission.task.renew);
}
