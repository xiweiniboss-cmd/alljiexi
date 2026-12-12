// Shared by all six independently published Pages projects.
function remainingSeconds(deadline) {
  return Math.max(1, Math.ceil((deadline - Date.now()) / 1000));
}

function protection(status = 503, retryAt) {
  const text = status === 429 ? '共享上游额度已达保护上限，请稍后重试'
    : status === 409 ? '这次解析已受理，请勿重复提交'
    : '共享上游保护暂不可用，请稍后重试';
  const error = Object.assign(new Error(text), { protectedStatus: status });
  // Only daily denials use Beijing midnight. Storage failures have a short backoff.
  if (status === 503) retryAt = Date.now() + 60000;
  if (retryAt === undefined) return Object.assign(error, { retry: 60 });
  error.retryAt = retryAt;
  // Keep the existing seconds accessor for callers inspecting a caught error.
  return Object.defineProperty(error, 'retry', { get: () => remainingSeconds(retryAt) });
}

function protectionResponse(error, cooldownUntil = 0) {
  const retry = error.protectedStatus === 429 && error.retryAt !== undefined
    ? remainingSeconds(Math.max(error.retryAt, cooldownUntil)) : error.retry;
  return Response.json({ ok: false, error: error.message }, { status: error.protectedStatus,
    headers: { 'Retry-After': String(retry), 'Cache-Control': 'no-store' } });
}

function trustedNetwork(request) {
  const ip = request.headers.get('cf-connecting-ip') || '';
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(ip) && ip.split('.').every(x => String(+x) === x && +x < 256)) return ip;
  if (!ip.includes(':') || !/^[a-f\d:.]+$/i.test(ip)) throw protection();
  const canonical = new URL('http://[' + ip + ']').hostname.slice(1,-1);
  const [left,right] = canonical.split('::');
  const head = left ? left.split(':') : [], tail = right ? right.split(':') : [];
  const words = [...head, ...Array(8-head.length-tail.length).fill('0'), ...tail];
  if (words.slice(0,6).join(':') === '0:0:0:0:0:ffff') {
    const a = parseInt(words[6],16), b = parseInt(words[7],16);
    return [a >> 8,a & 255,b >> 8,b & 255].join('.');
  }
  return words.slice(0,4).join(':') + '::/64';
}

async function budgetDeadline(operation) {
  let timer;
  try {
    return await Promise.race([operation, new Promise((_, reject) => {
      timer = setTimeout(() => reject(protection()), 2000);
    })]);
  } finally { clearTimeout(timer); }
}

// Convert the original JSON number token before binary floating-point rounding.
// A fractional smallest unit is charged as one whole unit. Bound parsing work;
// unrepresentable or malformed receipts require reconciliation with the fuse off.
function receiptUnits(source, scale) {
  if (!source || source.length > 256 || !Number.isSafeInteger(scale) || scale <= 0) return null;
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(source);
  if (!match) return null;
  const [, sign, integer, fraction = '', exponent = '0'] = match;
  const coefficient = BigInt(integer + fraction) * BigInt(scale);
  if (coefficient === 0n) return 0;
  if (sign) return null;
  const digits = coefficient.toString();
  const decimalPoint = digits.length + Number(exponent) - fraction.length;
  if (decimalPoint <= 0) return 1;
  if (decimalPoint > 16) return null;
  const whole = digits.slice(0,decimalPoint).padEnd(decimalPoint,'0');
  const units = Number(whole) + Number(/[1-9]/.test(digits.slice(decimalPoint)));
  return Number.isSafeInteger(units) ? units : null;
}

function redfoxClient(request, env, site, input) {
  const owner = crypto.randomUUID();
  const seen = new Set();
  let ordinal = 0;
  let stopped;
  return async function guardedFetch(url, init) {
    if (stopped) throw stopped;
    try {
      return await attemptFetch(url, init);
    } catch (e) {
      if (e.protectedStatus) stopped = e;
      throw e;
    }
  };

  async function attemptFetch(url, init) {
    const path = new URL(url).pathname;
    if (new URL(url).origin !== 'https://redfox.hk') throw protection();
    let day, requestId, attempt, receipt;
    try {
      const secret = env.REDFOX_NETWORK_SECRET;
      if (!secret || !env.REDFOX_BUDGET_DB) throw protection();
      const enc = new TextEncoder();
      const key = await crypto.subtle.importKey('raw', enc.encode(secret), {name:'HMAC',hash:'SHA-256'}, false, ['sign']);
      async function digest(value) {
        const bytes = await crypto.subtle.sign('HMAC',key,enc.encode(value));
        return Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2,'0')).join('');
      }
      const network = await digest(trustedNetwork(request));
      // Legacy callers without an explicit identity share one operation per input/day.
      const identity = request.headers.get('Idempotency-Key') ||
        'legacy:' + new Date(Date.now()+28800000).toISOString().slice(0,10) + ':' + input;
      requestId = await digest(JSON.stringify([site,network,identity]));
      const candidate = await digest(path + '\n' + (init.body || ''));
      if (seen.has(candidate)) throw new Error('重复候选链接');
      seen.add(candidate);
      const now = Date.now(), local = now + 28800000;
      day = new Date(local).toISOString().slice(0,10);
      const resetAt = now + 86400000 - (local % 86400000);
      const db = env.REDFOX_BUDGET_DB;
      // One SQLite write arbitrates both caps, request ownership and candidate uniqueness.
      const row = await budgetDeadline(db.prepare(`
        INSERT INTO rf_attempt(request_id,owner,ordinal,candidate,day,network,site,path,estimated)
        SELECT ?,?,?,?,?,?,?,p.path,p.points FROM rf_day d JOIN rf_price p ON p.path=?
        WHERE d.day=? AND d.enabled=1 AND EXISTS (SELECT 1 FROM rf_control WHERE id=1 AND enabled=1)
          AND (SELECT COUNT(*) FROM rf_attempt WHERE day=d.day AND network=?) < d.network_limit
          AND (SELECT COALESCE(SUM(MAX(estimated,COALESCE(actual,0))),0) FROM rf_attempt WHERE day=d.day)
              + p.points <= MIN(d.daily_points,d.opening_points-d.reserve)
          AND (?=0 OR EXISTS(SELECT 1 FROM rf_attempt WHERE request_id=? AND owner=? AND ordinal=0))
        ON CONFLICT DO NOTHING RETURNING ordinal,
          (SELECT receipt_field FROM rf_price WHERE path=rf_attempt.path) AS field,
          (SELECT receipt_scale FROM rf_price WHERE path=rf_attempt.path) AS scale
      `).bind(requestId,owner,ordinal,candidate,day,network,site,path,day,network,ordinal,requestId,owner).first());
      if (!row) {
        const previous = await budgetDeadline(db.prepare('SELECT owner FROM rf_attempt WHERE request_id=? AND ordinal=0').bind(requestId).first());
        throw previous && previous.owner !== owner ? protection(409) : protection(429, resetAt);
      }
      receipt = row;
      attempt = ordinal++;
      if (new Date(Date.now()+28800000).toISOString().slice(0,10) !== day) throw protection(429, resetAt);
    } catch (error) {
      if (error.protectedStatus || error.message === '重复候选链接') throw error;
      throw protection();
    }
    // Ambiguous sends are never refunded or dispatched again by this owner.
    try {
      const response = await fetch(url, { ...init, redirect:'manual' });
      const receivedAt = Date.now();
      const http = response.status;
      const body = await response.clone().text();
      let payload;
      const numberTokens = new WeakMap();
      try {
        payload = receipt.field ? JSON.parse(body, function(key, value, context) {
          if (key === receipt.field && typeof value === 'number') numberTokens.set(this, context?.source);
          return value;
        }) : JSON.parse(body);
      } catch { /* Some terminal HTTP responses are HTML. */ }
      const hasReceipt = receipt.field && payload != null && Object.hasOwn(payload, receipt.field);
      const actual = hasReceipt ? receiptUnits(numberTokens.get(payload),receipt.scale) : null;
      // Confirm only observed responses. A lost response keeps its full estimate.
      try {
        const db = env.REDFOX_BUDGET_DB;
        const confirmation = db.prepare(
          'UPDATE rf_attempt SET upstream_http=?, actual=? WHERE request_id=? AND ordinal=? AND owner=? RETURNING ordinal'
        ).bind(http,actual,requestId,attempt,owner);
        if (hasReceipt && actual === null) {
          // No honest numeric actual can be stored. Preserve the estimate and stop
          // all sites in the same transaction as the observed response is recorded.
          const [recorded] = await budgetDeadline(db.batch([
            confirmation, db.prepare('UPDATE rf_control SET enabled=0 WHERE id=1')
          ]));
          if (!recorded.results?.length) throw protection();
        } else if (!await budgetDeadline(confirmation.first())) {
          throw protection();
        }
      } catch { throw protection(); }
      const code = /^\d{1,6}$/.test(String(payload?.code)) ? Number(payload.code) : null;
      const message = String(payload?.msg || payload?.message || '');
      let reason;
      if (http === 429 || code === 429 || /限流|too many requests/i.test(message)) reason = 'rate_limit';
      else if ([401,403].includes(http) || [401,403,4001,3106,3107].includes(code)) reason = 'auth';
      else if (http === 402 || code === 402 || /余额不足|欠费|insufficient|balance/i.test(message)) reason = 'balance';
      if (reason) {
        const error = reason === 'rate_limit' ? protection(429, receivedAt + 60000) : protection(502);
        error.message = {rate_limit:'上游解析服务暂时限流，请稍后重试',auth:'上游凭证验证失败，请联系站长',balance:'上游账户暂不可用，请联系站长'}[reason];
        throw Object.assign(error, { reason, http, code });
      }
      return response;
    } catch (e) { throw e.protectedStatus ? e : protection(502); }
  }
}

// Use a separate daily counter for outstanding local success slots. A crashed
// invocation conservatively occupies a slot for this quota day only.
async function holdSuccess(db, key, limit) {
  const hold = 'rf_hold:' + key;
  try {
    const row = await budgetDeadline(db.prepare(`
      INSERT INTO rate_counter(k,n,last,exp)
      SELECT ?,1,0,exp FROM rate_counter WHERE k=? AND n < ?
      ON CONFLICT(k) DO UPDATE SET n=n+1
      WHERE n+(SELECT n FROM rate_counter WHERE k=?) < ? RETURNING n
    `).bind(hold,key,limit,key,limit).first());
    if (!row) return protectionResponse(Object.assign(protection(429), {message:'本站今日成功次数已用完或已预留，请稍后重试'}));
    return null;
  } catch { return protectionResponse(protection()); }
}

async function releaseSuccess(db,key) {
  try {
    await budgetDeadline(db.prepare('UPDATE rate_counter SET n=n-1 WHERE k=? AND n>0 RETURNING n')
      .bind('rf_hold:' + key).first());
  } catch { /* Keep the slot on uncertain completion. */ }
}

async function withSuccessSlot(db,key,limit,parse,cooldownUntil = 0) {
  const denied = await holdSuccess(db,key,limit);
  if (denied) return denied;
  let failure;
  let uncertain = false;
  try {
    const result = await parse();
    uncertain = result instanceof Response && result.status === 503;
    return result;
  } catch (error) {
    if (!error.protectedStatus) throw error;
    failure = error;
  } finally {
    if (!uncertain) await releaseSuccess(db,key);
  }
  // The release itself can take time. Only form Retry-After once it has settled.
  return protectionResponse(failure, cooldownUntil);
}

export { redfoxClient, trustedNetwork, withSuccessSlot, protectionResponse };
