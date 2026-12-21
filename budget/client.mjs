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
  const match = /^(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(source);
  if (!match) return null;
  const [, integer, fraction = '', exponent = '0'] = match;
  const coefficient = BigInt(integer + fraction) * BigInt(scale);
  if (coefficient === 0n) return 0;
  const digits = coefficient.toString();
  const decimalPoint = digits.length + Number(exponent) - fraction.length;
  if (decimalPoint <= 0) return 1;
  if (decimalPoint > 16) return null;
  const whole = digits.slice(0,decimalPoint).padEnd(decimalPoint,'0');
  const units = Number(whole) + Number(/[1-9]/.test(digits.slice(decimalPoint)));
  return Number.isSafeInteger(units) ? units : null;
}

// JSON.parse has validated the document but discarded duplicate members and
// rounded numbers. Walk the original text for exactly one top-level billing key.
// Skip entire strings (including escaped quotes) at every depth.
function readCharge(body, payload, field, scale) {
  if (!payload || Array.isArray(payload) || !Object.hasOwn(payload, field) ||
      typeof payload[field] !== 'number') return null;
  let depth = 0, source;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') depth--;
    else if (ch === '"') {
      const start = i;
      while (++i < body.length && body[i] !== '"') {
        if (body[i] === '\\') i++;
      }
      if (depth !== 1) continue;
      let j = i + 1;
      while (/\s/.test(body[j])) j++;
      if (body[j] !== ':' || JSON.parse(body.slice(start, i + 1)) !== field) continue;
      if (source !== undefined) return null;
      j++;
      while (/\s/.test(body[j])) j++;
      const begin = j;
      while (j < body.length && /[0-9.eE+-]/.test(body[j])) j++;
      source = body.slice(begin, j);
    }
  }
  return receiptUnits(source, scale);
}

async function stopOnUncertainty(db) {
  try {
    const row = await budgetDeadline(db.prepare(
      'UPDATE rf_control SET enabled=0 WHERE id=1 RETURNING enabled'
    ).first());
    if (row?.enabled !== 0) throw protection();
  } catch {
    console.error('RedFox: shared fuse write unconfirmed, reconcile outstanding permits');
    throw protection();
  }
}

// BEGIN shared media reliability
function mediaSample(env, ctx, site, route, success, started, micros = null) {
  const time = Date.now();
  if (!env.PARSE_DB?.prepare) return;
  const ms = Math.max(0,Math.min(time-started,3600000));
  try {
    const priced = Number.isSafeInteger(micros) && micros>=0 && micros<=1000000000000;
    const job = env.PARSE_DB.prepare('INSERT INTO media_window(slot,site,route,n,ok,ms,slow,priced,micros) VALUES(?,?,?,1,?,?,?,?,?) '+
      'ON CONFLICT(slot,site,route) DO UPDATE SET n=n+1,ok=ok+excluded.ok,ms=ms+excluded.ms,slow=slow+excluded.slow,priced=priced+excluded.priced,micros=micros+excluded.micros')
      .bind(Math.floor(time/300000),site,route,+!!success,ms,+(ms>8000),+priced,priced?micros:0).run().catch(()=>{});
    ctx?.waitUntil?.(job);
  } catch { /* No retries or changes to quota on metric failure. */ }
}

async function mediaRanking(env,site,routes) {
  const original = routes.slice();
  let timer;
  try {
    const query=env.PARSE_DB.prepare('SELECT route,sum(n) n,sum(ok) ok,sum(ms) ms,sum(priced) priced,sum(micros) micros FROM media_window '+
      'WHERE slot BETWEEN ? AND ? AND site=? GROUP BY route');
    const slot=Math.floor(Date.now()/300000);
    const rows=await Promise.race([query.bind(slot-11,slot,site).all(),new Promise(resolve=>{
      timer=setTimeout(()=>resolve(null),350);
    })]);
    const scores=new Map();
    const usage=new Map((rows?.results||[]).map(r=>[r.route,r]));
    const chargeRoute={xhs_media:'rf_media',xhs_detail:'rf_detail'};
    for(const r of rows?.results || []) {
      if(r.n<5 || !routes.includes(r.route)) continue;
      // Give new routes a neutral prior. A reduced priority never removes a fallback.
      const c=usage.get(chargeRoute[r.route]) || r;
      const cost=c.priced===c.n ? Math.min(0.12, c.micros/1e6/c.n*0.015) : 0;
      scores.set(r.route,(r.ok+2)/(r.n+4)-Math.min(.2,r.ms/r.n/60000)-cost);
    }
    const score = k=>scores.get(k) ?? .5;
    const best=original.slice().sort((a,b)=>score(b)-score(a));
    return score(best[0])-score(original[0])>.12 ? best : original;
  } catch {return original;}
  finally {clearTimeout(timer);}
}

// Only call on a verification rejection BEFORE mediaTask. Never infer this
// from the HTTP status of an admission, storage or upstream failure.
function mediaUnconsumed(request, response) {
  if (request.headers.has('X-Jx-Renew')) {
    response.headers.set('X-Jx-Renew-State','unconsumed');
    response.headers.set('Cache-Control','private, no-store');
  }
  return response;
}

// Single-use recovery after a successful, fully authenticated parse. Only opaque
// digests are stored. No renewal creates a successor ticket or retries on its own.
async function mediaTask(request,env,ctx,site,input) {
  const start=Date.now(), db=env.PARSE_DB;
  const raw=request.headers.get('X-Jx-Renew');
  const renew=raw!==null;
  const ip=request.headers.get('CF-Connecting-IP');
  const enabled=db?.prepare && ip && request.headers.get('X-Jx-Task')==='1';
  const bad=()=>Response.json({ok:false,code:-1,msg:'刷新凭据已失效，请重新解析',error:'刷新凭据已失效，请重新解析'},
    {status:409,headers:{'Cache-Control':'no-store'}});
  const day=Math.floor((start+28800000)/86400000);
  async function digest(token) {
    const msg=JSON.stringify(['renew-v1',day,site,ip,new URL(request.url).origin,input,token]);
    const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(msg));
    return 'renew:'+btoa(String.fromCharCode(...new Uint8Array(bytes)));
  }
  if(renew) {
    if(!enabled || !/^[a-f0-9-]{36}$/.test(raw))return {error:bad()};
    try {
      const used=await db.prepare('DELETE FROM media_guard WHERE k=? AND exp>? RETURNING k').bind(await digest(raw),Date.now()).first();
      if(!used?.k) return {error:bad()};
    } catch {return {error:bad()};}
  }
  return {renew, async finish(response) {
    mediaSample(env,ctx,site,renew?'refreshed':'parsed',true,start);
    if (renew) {
      response.headers.set('X-Jx-Refreshed','1');
      response.headers.set('X-Jx-Server-Time',String(Date.now()));
    }
    if(!enabled || renew || !response.ok) return response;
    try {
      const id=crypto.randomUUID();
      const expiration=Math.min(Date.now()+60*60000,(day+1)*86400000-28800000);
      const key=await digest(id);
      const ticket=await db.prepare('INSERT INTO media_guard(k,exp) VALUES(?,?) RETURNING k').bind(key,expiration).first();
      const now=Date.now();
      if(ticket?.k===key && now<expiration) {
        response.headers.set('X-Jx-Server-Time',String(now));
        response.headers.set('X-Jx-Renew',id);
        response.headers.set('X-Jx-Valid-For',String(expiration-now));
        response.headers.set('Cache-Control','private, no-store');
      }
    } catch { /* Keep the completed result even if optional renewal is unavailable. */ }
    return response;
  }};
}

function mediaDeadline(ms) {
  const until=Date.now()+ms;
  return {
    get left(){return Math.max(0,until-Date.now());},
    limit(max){return Math.max(1,Math.min(max,this.left));},
    signal(prior) {
      if(!this.left)throw new DOMException('解析已超时','TimeoutError');
      const hard=AbortSignal.timeout(this.limit(30000));
      if(!prior)return hard;
      if(AbortSignal.any)return AbortSignal.any([prior,hard]);
      const control=new AbortController();
      const done=()=>{
        prior.removeEventListener('abort',done);
        hard.removeEventListener('abort',done);
        control.abort(prior.aborted?prior.reason:hard.reason);
      };
      if(prior.aborted || hard.aborted)done();
      else for(const input of [prior,hard])input.addEventListener('abort',done,{once:true});
      return control.signal;
    }
  };
}
// END shared media reliability

// Supplementary cost controls for sites without a daily upstream ledger.
// No URLs, tokens, network addresses or account keys are stored in D1.
function mediaDispatch(request, env, site, provider, ctx) {
  const db = env.PARSE_DB;
  const secret = env.REDFOX_NETWORK_SECRET || env.RAPIDAPI_KEY || env.REDFOX_API_KEY;
  async function count(kind) {
    try {
      const task = db.prepare('INSERT INTO media_quality(day,site,kind,n,ms) VALUES(?,?,?,1,0) ' +
        'ON CONFLICT(day,site,kind) DO UPDATE SET n=n+1')
        .bind(Math.floor((Date.now()+28800000)/86400000),site,kind).run().catch(() => {});
      if (ctx?.waitUntil) ctx.waitUntil(task);
      else await task;
    } catch { /* An observability failure must not replay an upstream call. */ }
  }
  async function lease(route, candidate) {
    const now = Date.now();
    let key = '';
    if (secret && provider !== 'tikwm') {
      const enc = new TextEncoder();
      const hmac = await crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
      const input = ['media-v1',provider,route,request.headers.get('cf-connecting-ip'),candidate,request.headers.get('X-Jx-Renew') || ''];
      const digest = await crypto.subtle.sign('HMAC',hmac,enc.encode(JSON.stringify(input)));
      key = 'op:' + btoa(String.fromCharCode(...new Uint8Array(digest)));
      const row = await db.prepare('INSERT INTO media_guard(k,exp) SELECT ?,? WHERE NOT EXISTS ' +
        '(SELECT 1 FROM media_guard WHERE k=? AND exp>?) ON CONFLICT(k) DO UPDATE SET exp=excluded.exp ' +
        'WHERE media_guard.exp<=? RETURNING k').bind(key,now+30000,route,now,now).first();
      if (row?.k === key) return;
    }
    const cool = await db.prepare('SELECT exp FROM media_guard WHERE k=? AND exp>?').bind(route,now).first();
    if (cool) return { protectedStatus:429, retryAt:cool.exp, reason:'backoff' };
    if (key) return { protectedStatus:409, retryAt:now+30000, reason:'duplicate' };
  }
  return async function dispatch(url, init = {}, inspect) {
    if (site==='balance' || !db?.prepare) {
      const response = await fetch(url,init);
      if (inspect) await inspect(response,await response.clone().json().catch(()=>null));
      return response;
    }
    const path = new URL(url).pathname;
    const route = 'cool:' + site + ':' + provider + ':' + path;
    let body = init.body || new URL(url).search;
    // Ignore only our own site tag, preserving signatures and distinct fallback inputs.
    if (provider === 'redfox' && typeof init.body === 'string') {
      try { const item = JSON.parse(body); delete item.source; body = JSON.stringify(item); } catch {}
    }
    let blocked;
    try { blocked = await lease(route,body); }
    catch {
      // Older schema or unavailable extra table. Existing admission, reservation,
      // mandatory ledger and rate-limit checks are never bypassed here.
      await count('guard_error');
    }
    if (blocked) {
      await count(blocked.reason);
      const duplicate = blocked.protectedStatus === 409;
      throw Object.assign(new Error(duplicate ? '这次解析已受理，请勿重复提交' : '上游暂时限流，请稍后重试'),
        blocked,{ retry:Math.max(1,Math.ceil((blocked.retryAt-Date.now())/1000)) });
    }
    init.signal?.throwIfAborted?.();
    const began=Date.now();
    let response, cost=null, ok=false;
    const metric = provider==='redfox' ? (path.endsWith('/queryWorkDetail')?'rf_detail':'rf_media') : provider;
    try {
      [response] = await Promise.all([fetch(url,init),count(provider)]);
    } catch(e) {
      mediaSample(env,ctx,site,metric,false,began);
      throw e;
    }
    let pause = [401,402,429].includes(response.status);
    try {
      if (provider === 'redfox') {
        const text=await response.clone().text().catch(()=>null);
        let payload;
        try {payload=JSON.parse(text);} catch {}
        const field=env.REDFOX_RECEIPT_FIELD;
        if(typeof field==='string' && field && text && payload) {
          try { cost=readCharge(text,payload,field,1000000); } catch {}
        }
        if (inspect) await inspect(response,payload);
        const code=Number(payload?.code ?? 0);
        pause ||= [401,402,429,4001,3106,3107].includes(code);
        ok=response.ok && !!payload && [0,2000].includes(code);
      } else {
        if (inspect) await inspect(response);
        ok=response.ok;
      }
      return response;
    } catch (e) {
      pause ||= ['auth','balance','rate_limit'].includes(e.reason);
      throw e;
    } finally {
      mediaSample(env,ctx,site,metric,ok,began,cost);
      if (pause) {
        const seconds = Math.min(300,Math.max(60,Number(response.headers.get('retry-after')) || 0));
        try {
          await db.prepare('INSERT INTO media_guard(k,exp) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET exp=max(exp,excluded.exp)')
            .bind(route,Date.now()+seconds*1000).run();
        } catch { await count('guard_error'); }
      }
    }
  };
}

function redfoxClient(request, env, site, input, ctx, clock = mediaDeadline(32000)) {
  const dispatch = mediaDispatch(request, env, site === 'xhs' ? 'xiaohongshu' : site, 'redfox', ctx);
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

  function checkUpstream(http, payload, receivedAt) {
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
  }

  async function attemptFetch(url, init = {}) {
    const path = new URL(url).pathname;
    if (new URL(url).origin !== 'https://redfox.hk') throw protection();
    if (init.signal?.aborted) throw Object.assign(protection(502), { message: '上游解析请求已超时，请重试' });
    // Shared spending limits are opt-in. Existing bindings alone must never
    // block a site when the ledger is closed or lacks a daily allocation.
    if (env.REDFOX_SHARED_BUDGET !== '1') {
      const candidate = path + '\n' + (init.body || '');
      if (seen.has(candidate)) throw new Error('重复候选链接');
      seen.add(candidate);
      try {
        return await dispatch(url, { ...init, signal:clock.signal(init.signal), redirect: 'manual' }, async (response,payload) => {
          const receivedAt = Date.now();
          checkUpstream(response.status, payload, receivedAt);
        });
      } catch (error) {
        if (error.protectedStatus) throw error;
        throw Object.assign(protection(502), { message: '上游解析服务暂不可用，请稍后重试' });
      }
    }
    let day, requestId, attempt, receipt;
    const db = env.REDFOX_BUDGET_DB;
    try {
      const secret = env.REDFOX_NETWORK_SECRET;
      if (!secret || !db) throw protection();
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
      // One SQLite write arbitrates both caps, request ownership and candidate uniqueness.
      const row = await budgetDeadline(db.prepare(`
        INSERT INTO rf_attempt(request_id,owner,ordinal,candidate,day,network,site,path,estimated)
        SELECT ?,?,?,?,?,?,?,p.path,p.points FROM rf_day d JOIN rf_price p ON p.path=?
        WHERE d.day=? AND d.enabled=1 AND EXISTS (SELECT 1 FROM rf_control WHERE id=1 AND enabled=1)
          AND (p.points > 0 OR p.path='/story/web/points/api-key/balance')
          AND (p.receipt_field IS NULL OR (length(trim(p.receipt_field)) > 0
               AND p.receipt_scale <= 9007199254740991))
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
        if (previous && previous.owner !== owner) throw protection(409);
        // The production partial unique index rejects overlapping permits at
        // INSERT. This read only selects Retry-After and never authorizes a send.
        const busy = await budgetDeadline(db.prepare(
          'SELECT 1 AS pending FROM rf_attempt WHERE upstream_http IS NULL AND actual IS NULL LIMIT 1'
        ).first());
        throw protection(429, busy ? Date.now() + 60000 : resetAt);
      }
      receipt = row;
      attempt = ordinal++;
      const expired = new Date(Date.now()+28800000).toISOString().slice(0,10) !== day;
      if (expired || init.signal?.aborted) {
        // This owner knows fetch never started. Preserve legacy estimate-only
        // accounting across midnight, without leaving a pending dispatch lock.
        const cancel = expired && receipt.field == null
          ? 'UPDATE rf_attempt SET actual=0'
          : 'DELETE FROM rf_attempt';
        await budgetDeadline(db.prepare(
          cancel + ' WHERE request_id=? AND ordinal=? AND owner=? ' +
          'AND upstream_http IS NULL AND actual IS NULL RETURNING ordinal'
        ).bind(requestId,attempt,owner).first());
        throw expired ? protection(429, resetAt) : protection(502);
      }
    } catch (error) {
      if (error.protectedStatus || error.message === '重复候选链接') throw error;
      throw protection();
    }
    // Ambiguous sends are never refunded or dispatched again by this owner.
    try {
      let response, body, receivedAt;
      const required = receipt.field != null;
      try {
        response = await fetch(url, { ...init, redirect:'manual' });
        receivedAt = Date.now();
        body = await response.clone().text();
      } catch {
        if (required) await stopOnUncertainty(db);
        throw protection(502);
      }
      const http = response.status;
      let payload, actual = null;
      try {
        payload = JSON.parse(body);
        if (required) actual = readCharge(body, payload, receipt.field, receipt.scale);
      } catch { /* A required receipt remains unknown, including HTML and truncated JSON. */ }
      try {
        const confirmation = db.prepare(
          'UPDATE rf_attempt SET upstream_http=?, actual=? WHERE request_id=? AND ordinal=? AND owner=? ' +
          'AND upstream_http IS NULL AND actual IS NULL RETURNING ordinal'
        ).bind(http,actual,requestId,attempt,owner);
        if (required && actual === null) {
          const [recorded, stopped] = await budgetDeadline(db.batch([
            confirmation, db.prepare('UPDATE rf_control SET enabled=0 WHERE id=1 RETURNING enabled')
          ]));
          if (!recorded.results?.length || stopped.results?.[0]?.enabled !== 0) throw protection();
        } else if (!await budgetDeadline(confirmation.first())) {
          throw protection();
        }
      } catch {
        // Confirmation may have committed. Never replay it or refund the permit.
        if (required) await stopOnUncertainty(db);
        throw protection();
      }
      checkUpstream(http, payload, receivedAt);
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
  } catch { return protectionResponse(Object.assign(protection(), {message:'本站次数查询暂不可用，请稍后重试'})); }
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

export { mediaUnconsumed, mediaTask, mediaDeadline, redfoxClient, trustedNetwork, withSuccessSlot, protectionResponse };
