/* Console AI Debugger — background service worker
 * content script 的 fetch 会受页面 CORS 约束，
 * 所以 AI 直连请求统一走 background 转发（host_permissions 生效）。
 */
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'cad-ask-ai') {
    (async () => {
      try {
        const res = await fetch(msg.url, {
          method: 'POST',
          headers: msg.headers,
          body: msg.body,
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || (data && data.error)) {
          const e = data && data.error;
          sendResponse({
            ok: false,
            status: res.status,
            error: e
              ? (e.code || e.type || 'api_error') + ': ' + (e.message || JSON.stringify(e))
              : 'HTTP ' + res.status,
          });
        } else {
          sendResponse({ ok: true, data });
        }
      } catch (e) {
        sendResponse({ ok: false, error: String(e && e.message ? e.message : e) });
      }
    })();
    return true; // 异步 sendResponse
  }
});
