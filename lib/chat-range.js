// Keep in sync with alljiexi/lib/chat-range.js. Resolve a single range
// against metadata before get(), including suffixes larger than the file.
function resolveRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header);
  if (!match || !size || !(match[1] || match[2])) return null;
  const offset = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return offset <= end ? { offset, length: end - offset + 1 } : null;
}

export async function readChatFile(bucket, key, header) {
  try {
    let range, size;
    if (header !== null) {
      const meta = await bucket.head(key);
      if (!meta) return new Response('文件不存在', { status: 404 });
      size = meta.size;
      if (!Number.isSafeInteger(size) || size < 0) throw new Error('Invalid size');
      range = resolveRange(header, size);
      if (!range) return new Response(null, { status: 416, headers: {
        'Content-Range': 'bytes */' + size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-store',
      } });
    }
    const obj = await bucket.get(key, range ? { range } : undefined);
    if (!obj) return new Response('文件不存在', { status: 404 });
    if (!obj.body || !Number.isSafeInteger(obj.size) || obj.size < 0) throw new Error('Invalid object');
    if (!range) return obj;
    if (size !== obj.size || obj.range?.offset !== range.offset || obj.range?.length !== range.length ||
        range.length > 20 * 1024 * 1024) throw new Error('Unexpected range');
    const body = await new Response(obj.body).arrayBuffer();
    if (body.byteLength !== range.length) throw new Error('Incomplete range');
    return { body, range, size, httpMetadata: obj.httpMetadata };
  } catch {
    return new Response('附件读取失败', { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}

export function fileResponse(obj, headers) {
  const { range, size } = obj;
  if (range) {
    const { offset, length } = range;
    headers.set('Content-Range', 'bytes ' + offset + '-' + (offset + length - 1) + '/' + size);
  }
  headers.set('Content-Length', String(range ? range.length : size));
  return new Response(obj.body, { status: range ? 206 : 200, headers });
}
