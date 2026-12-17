// allfeedback owns the R2 binding. A short-lived, single-use grant in the
// shared D1 authorizes only the exact operation requested by live-chat.
export function attachmentBucket(db) {
  async function transfer(method, key, { file, range, metadata, httpMetadata } = {}) {
    const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('');
    const type = (httpMetadata?.contentType || file?.type || '').toLowerCase().split(';')[0].trim();
    const grant = ['alljiexi-file', token, method, key, type].join(':');
    const now = Date.now();
    await db.prepare('INSERT INTO rate_counter(k,n,last,exp) VALUES (?,1,?,?)')
      .bind(grant, now, now + 60000).run();
    const headers = new Headers({ Authorization: 'Bearer ' + token, 'X-Chat-Key': key });
    if (type) headers.set('Content-Type', type);
    if (metadata) headers.set('X-Chat-Metadata', '1');
    if (range) headers.set('X-Chat-Range', JSON.stringify(range));
    const response = await fetch('https://allfeedback.pages.dev/api/attachment', {
      method, headers, body: file, redirect: 'error', cache: 'no-store',
    });
    if (method === 'GET' && response.status === 404) return null;
    if (method === 'PUT' && response.status === 409) return null;
    if (method !== 'GET' && response.status !== 204) throw new Error('Unconfirmed operation');
    if (!response.ok) throw new Error('Attachment storage unavailable');
    if (method !== 'GET') return true;
    if (!response.headers.has('X-Object-Size')) throw new Error('Invalid attachment response');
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
