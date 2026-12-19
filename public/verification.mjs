let loading;
const verificationError = () => new DOMException('人机验证未完成', 'VerificationError');

function loadTurnstile() {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (!loading) {
    loading = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      const timer = setTimeout(fail, 15000);
      function fail() {
        clearTimeout(timer);
        script.remove();
        reject(verificationError());
      }
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.async = true;
      script.onload = () => {
        clearTimeout(timer);
        if (window.turnstile) resolve(window.turnstile);
        else fail();
      };
      script.onerror = fail;
      document.head.append(script);
    }).finally(() => { loading = undefined; });
  }
  return loading;
}

function warmVerification() { loadTurnstile().catch(() => {}); }
document.getElementById('input').addEventListener('focus', warmVerification, {once:true});
document.getElementById('pasteBtn').addEventListener('pointerdown', warmVerification, {once:true});

export async function verifyVisitor(container, signal, action = 'parse') {
  const api = await loadTurnstile();
  signal.throwIfAborted();
  let widget;
  let abort;
  let timer;
  try {
    return await new Promise((resolve, reject) => {
      const fail = () => reject(verificationError());
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      timer = setTimeout(fail, 300000);
      widget = api.render(container, {
        sitekey: container.dataset.sitekey, action, size: action === 'feedback' && container.clientWidth < 300 ? 'compact' : 'flexible',
        callback: resolve, 'error-callback': fail, 'expired-callback': fail, 'timeout-callback': fail,
      });
    });
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
    if (widget != null) api.remove(widget);
  }
}
