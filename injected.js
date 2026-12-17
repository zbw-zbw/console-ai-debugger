/* Console AI Debugger — 注入页面 MAIN world
 * 劫持 console.error / console.warn 与全局错误事件，
 * 通过 postMessage 转发给 ISOLATED world 的 content.js。
 * 第一原则：绝不影响页面原有行为，所有捕获逻辑包在 try/catch 里。
 */
(function () {
  const SOURCE = 'console-ai-debugger';
  const MAX_STACK = 6000;
  const MAX_MSG = 500;

  function send(payload) {
    window.postMessage({ source: SOURCE, type: 'captured', payload }, '*');
  }

  function fmtArgs(args) {
    return args
      .map((a) => {
        if (a instanceof Error) return a.stack || a.message;
        if (typeof a === 'object') {
          try {
            return JSON.stringify(a);
          } catch (e) {
            return String(a);
          }
        }
        return String(a);
      })
      .join(' ');
  }

  function patchConsole(level) {
    const original = console[level];
    console[level] = function (...args) {
      try {
        const err = args.find((a) => a instanceof Error);
        send({
          level,
          message: fmtArgs(args).slice(0, MAX_MSG),
          stack: err
            ? String(err.stack).slice(0, MAX_STACK)
            : new Error().stack.split('\n').slice(2, 6).join('\n'),
          url: location.href,
          ts: Date.now(),
        });
      } catch (e) {
        /* 捕获失败就静默，不能影响页面 */
      }
      return original.apply(console, args);
    };
  }

  ['error', 'warn'].forEach(patchConsole);

  window.addEventListener('error', (event) => {
    try {
      send({
        level: 'uncaught',
        message: String(event.message || 'Unknown error').slice(0, MAX_MSG),
        stack: String((event.error && event.error.stack) || '').slice(0, MAX_STACK),
        url: location.href,
        line: event.lineno,
        col: event.colno,
        ts: Date.now(),
      });
    } catch (e) {}
  });

  window.addEventListener('unhandledrejection', (event) => {
    try {
      const reason = event.reason;
      send({
        level: 'promise',
        message: (reason instanceof Error ? reason.message : String(reason)).slice(0, MAX_MSG),
        stack: reason instanceof Error ? String(reason.stack).slice(0, MAX_STACK) : '',
        url: location.href,
        ts: Date.now(),
      });
    } catch (e) {}
  });

  /* ---- 路由变化检测（SPA）----
   * 同一个页面切 tab / 切路由时，旧报错不该一直堆着。
   * content script 在 ISOLATED world，钩不到页面框架自己调的 pushState，
   * 所以必须在 MAIN world 这里包一层 history，再广播给 content.js 清列表。
   */
  function notifyRouteChange(reason) {
    try {
      window.postMessage(
        {
          source: SOURCE,
          type: 'route-changed',
          payload: { url: location.href, reason, ts: Date.now() },
        },
        '*'
      );
    } catch (e) {}
  }

  ['pushState', 'replaceState'].forEach((name) => {
    const original = history[name];
    history[name] = function (...args) {
      const before = location.href;
      const ret = original.apply(this, args);
      try {
        if (location.href !== before) notifyRouteChange(name);
      } catch (e) {}
      return ret;
    };
  });
  window.addEventListener('popstate', () => notifyRouteChange('popstate'));
  window.addEventListener('hashchange', () => notifyRouteChange('hashchange'));
})();
