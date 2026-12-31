// Keep in sync with alljiexi/lib/chat-range.js. Resolve a single range
// against metadata before get(), including suffixes larger than the file.
function resolveRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header);
  if (!match || !size || !(match[1] || match[2])) return null;
  const offset = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return offset <= end ? { offset, length: end - offset + 1 } : null;
}

// Keep Content-Length available to R2 and HTTP without buffering the payload.
export function exactLength(body, length) {
  if (typeof FixedLengthStream !== 'undefined') return body.pipeThrough(new FixedLengthStream(length));
  let remaining = length;
  return body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      remaining -= chunk.byteLength;
      if (remaining < 0) throw new RangeError('Oversized body');
      controller.enqueue(chunk);
    },
    flush() { if (remaining) throw new RangeError('Incomplete body'); },
  }));
}

export async function readChatFile(bucket, key, header) {
  let obj;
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
    obj = await bucket.get(key, range ? { range } : undefined);
    if (!obj) return new Response('文件不存在', { status: 404 });
    if (!obj.body || !Number.isSafeInteger(obj.size) || obj.size < 0) throw new Error('Invalid object');
    // R2 can populate obj.range on an ordinary full GET. Only a client Range
    // request should select the partial-response path in fileResponse().
    if (!range) return { body: obj.body, size: obj.size, httpMetadata: obj.httpMetadata };
    if (size !== obj.size || obj.range?.offset !== range.offset || obj.range?.length !== range.length ||
        range.length > 20 * 1024 * 1024) throw new Error('Unexpected range');
    // Reject bad in-memory objects up front. Stream R2/gateway bodies with
    // backpressure, enforcing the range length without a second 20 MiB copy.
    let body = obj.body;
    if (typeof body.pipeTo === 'function') {
      body = exactLength(body, range.length);
    } else if ((body.byteLength ?? body.size) !== range.length) throw new Error('Incomplete range');
    return { body, range, size, httpMetadata: obj.httpMetadata };
  } catch {
    if (obj?.body?.cancel && !obj.body.locked) obj.body.cancel().catch(() => {});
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
