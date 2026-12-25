// allfeedback owns the R2 binding. A short-lived, single-use grant in the
// shared D1 authorizes only the exact operation requested by live-chat.
export function attachmentBucket(db) {
  async function transfer(method, key, { file, range, metadata, httpMetadata } = {}) {
    const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('');
    const type = (httpMetadata?.contentType || file?.type || '').toLowerCase().split(';')[0].trim();
    const grant = ['alljiexi-file', token, method, key, type].join(':');
    const now = Date.now();
    const headers = new Headers({ Authorization: 'Bearer ' + token, 'X-Chat-Key': key });
    try {
      await db.prepare('INSERT INTO chat_attachment_grants(k,issued,exp) VALUES(?,?,?)')
        .bind(grant, now, now + 60000).run();
      headers.set('X-Chat-Grant', '2');
    } catch (error) {
      // Before the additive shared migration only. Never retry ambiguous writes.
      if (!/no such table: (?:main\.)?chat_attachment_grants/i.test(String(error?.message))) throw error;
      await db.prepare('INSERT INTO rate_counter(k,n,last,exp) VALUES (?,1,?,?)')
        .bind(grant, now, now + 60000).run();
    }
    if (type) headers.set('Content-Type', type);
    if (metadata) headers.set('X-Chat-Metadata', '1');
    if (range) headers.set('X-Chat-Range', JSON.stringify(range));
    const response = await fetch('https://allfeedback.pages.dev/api/attachment', {
      method, headers, body: file, redirect: 'manual', cache: 'no-store',
      signal: AbortSignal.timeout(30000),
    });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => {});
      throw new Error('Unexpected attachment redirect');
    }
    if (method === 'GET' && response.status === 404) return null;
    if (method === 'PUT' && response.status === 409) return null;
    if (method !== 'GET' && response.status !== 204) throw new Error('Unconfirmed operation');
    if (!response.ok) throw new Error('Attachment storage unavailable');
    if (method !== 'GET') return true;
    if (!response.headers.has('X-Object-Size')) throw new Error('Invalid attachment response');
    const length = response.headers.get('Content-Length');
    if (range && length !== null && Number(length) !== range.length) {
      await response.body?.cancel().catch(() => {});
      throw new Error('Invalid attachment length');
    }
    return {
      body: response.body,
      size: Number(response.headers.get('X-Object-Size')),
      range: JSON.parse(response.headers.get('X-Object-Range') || 'null'),
      httpMetadata: { contentType: response.headers.get('X-Object-Type') },
    };
  }
  return {
    put: (key, file, options) => transfer('PUT', key, { file, httpMetadata: options?.httpMetadata }),
    head: key => transfer('GET', key, { metadata: true }),
    get: (key, options) => transfer('GET', key, options),
    delete: key => transfer('DELETE', key),
  };
}
