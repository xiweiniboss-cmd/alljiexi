// Keep in sync with alljiexi/lib/chat-delivery.js.
const hex = hash => Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
async function digestFile(file) {
  // Workers provides a streaming SHA-256 implementation. Node's test runtime lacks it.
  if (typeof crypto.DigestStream !== 'function') return digest(await file.bytes());
  const stream = new crypto.DigestStream('SHA-256');
  const [, hash] = await Promise.all([file.stream().pipeTo(stream), stream.digest]);
  return hex(hash);
}
async function digest(value) {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value;
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return hex(hash);
}

export async function deliveryOperation(request, site, sender, sid) {
  const key = request.headers.get('Idempotency-Key') ?? crypto.randomUUID();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(key)) throw new Error('Invalid operation');
  return digest(JSON.stringify([site, sender, sid, key]));
}

export async function deliveryId(request, site, sender, sid, body, file, type) {
  const operation = await deliveryOperation(request, site, sender, sid);
  return identifyPayload(operation, body, file, type);
}

export async function identifyPayload(operation, body, file, type) {
  const fingerprint = await digest(JSON.stringify([body, type, file?.name,
    file ? await digestFile(file) : '']));
  return { operation, fingerprint };
}

async function storeUpload(db, bucket, sid, site, key, file, type) {
  const row = await db.prepare(`INSERT INTO chat_uploads(att_key,session_id,state,due)
    SELECT ?,id,'pending',? FROM chat_sessions WHERE id=? AND site=? RETURNING att_key`)
    .bind(key, Date.now() + 3600000, sid, site).first();
  if (!row) throw new Error('Inactive session');
  const result = await bucket.put(key, file, {
    httpMetadata: { contentType: type }, onlyIf: { etagDoesNotMatch: '*' },
  });
  if (result === null) {
    // A conditional conflict does not grant ownership of the existing object.
    await db.prepare("UPDATE chat_uploads SET state='done' WHERE att_key=? AND state='pending'").bind(key).run();
    throw new Error('Object already exists');
  }
  if (!result) throw new Error('Upload unconfirmed');
}

export async function deliver(db, bucket, {
  id, sid, site, sender, body, preview, attKey, attType, attName, attSize, time, file,
}) {
  const prior = await receipt(db, id, sid, site, sender);
  if (prior) return prior;
  if (file) await storeUpload(db, bucket, sid, site, attKey, file, attType);
  // Never compensate a failed acknowledgement with R2.delete. A committed
  // statement owns a live key; a rolled-back statement leaves a pending one.
  try {
    await db.prepare(`INSERT INTO chat_submit(operation,fingerprint,session_id,site,sender,
      body,preview,att_key,att_type,att_name,att_size,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(id.operation, id.fingerprint, sid, site, sender, body, preview, attKey, attType, attName, attSize, time).run();
  } catch { /* Lost acknowledgement or concurrent replay. Check the receipt below. */ }
  const message = await receipt(db, id, sid, site, sender);
  if (!message) throw new Error('Unconfirmed delivery');
  return message;
}

export async function receipt(db, id, sid, site, sender) {
  const row = await db.prepare(`SELECT r.fingerprint,m.id,m.sender,m.body,m.att_key AS attKey,
    m.att_type AS attType,m.att_name AS attName,m.att_size AS attSize,m.created_at AS createdAt
    FROM chat_receipts r JOIN chat_messages m ON m.id=r.message_id AND m.session_id=r.session_id
    JOIN chat_sessions s ON s.id=r.session_id
    WHERE r.operation=? AND s.id=? AND s.site=? AND m.sender=?`)
    .bind(id.operation, sid, site, sender).first();
  if (!row) return null;
  const { fingerprint, ...message } = row;
  if (id.fingerprint !== fingerprint) {
    throw Object.assign(new Error('Conflicting request'), { code: 'CHAT_CONFLICT' });
  }
  return message;
}
