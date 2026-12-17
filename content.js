/* Console AI Debugger — content script（ISOLATED world）
 * 接收捕获结果，渲染悬浮徽章与诊断面板（Shadow DOM 隔离页面样式），
 * 负责：生成 AI 提问 / 复制 / 可选的 AI 直连诊断。
 *
 * v0.2 行为约定：
 * - 干净页面零视觉植入：UI 默认不挂载，首次捕获到报错才渲染徽章；
 * - 设置表单惰性创建，key 输入框 autocomplete=new-password，不触发浏览器记住密码；
 * - 拖拽徽章的瞬间立即收起面板；
 * - 列表消息两行截断带省略号，「展开」紧跟省略号同行（右侧预留位，不盖省略号），
 *   仅当真实溢出时才出现；
 * - 提示词 / 堆栈 / 草稿共用「代码块」样式：右上角复制按钮；提示词与草稿可编辑；
 * - uiState 按报错 key 缓存交互状态：收起面板再打开，编辑过的提示词、
 *   AI 诊断结果、堆栈展开等都不丢（路由切换 / 清空才重置）。
 * - 三个条目按钮交互一致：全部是 toggle，展开后文案变「收起 xx」；
 *   AI 诊断出结果后缓存，再点只收起/展开，不重新请求。
 * - 滚动条统一暗色细样式（列表 / 堆栈 / 诊断 / 编辑框）。
 * - Esc 收起面板；徽章 hover 预览最新报错；复制按钮就地显示「已复制」；
 *   头部「导出」把全部报错整理成 markdown 报告一键复制。
 * - 列表过滤框（/ 聚焦，匹配 message/stack/level，右侧显示 n/N），
 *   命中关键词在消息与堆栈里琥珀高亮；
 *   徽章计数增长时 bump 动画；时间显示相对值（30s 自动刷新）；
 *   堆栈逐行着色：亮行=本项目（含同主域 CDN 子域上的自家 bundle），
 *   暗行=第三方（node_modules/公共 CDN/扩展内部/跨主域）。
 * 视觉：暗色终端风（code dark + run green，等宽字体，SVG 图标，无 emoji）。
 */
(function () {
  const SOURCE = 'console-ai-debugger';
  const MAX_ITEMS = 50;
  const SEP = String.fromCharCode(1); // 去重 key 的分隔符
  const PH = String.fromCharCode(0); // markdown 代码块占位符

  let errors = [];
  let pending = []; // body 未就绪时先缓存捕获结果，mount 后回放
  let panelOpen = false;
  let root = null; // shadow root
  let badgeEl = null;
  let listEl = null;
  let mountPending = false;
  let filterText = ''; // 列表过滤关键字（面板级，不随条目缓存）
  let lastTotal = 0; // 徽章计数动画：只在总数增长时 bump
  const uiState = new Map(); // err._key -> 交互状态缓存
  const draft = { open: false, text: '' }; // 底部模板草稿编辑器

  function getState(err) {
    let s = uiState.get(err._key);
    if (!s) {
      s = {};
      uiState.set(err._key, s);
    }
    return s;
  }

  /* ---------------- 捕获接收 ---------------- */
  window.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || data.source !== SOURCE) return;
    if (data.type === 'captured') {
      if (root) {
        upsert(data.payload);
        persist();
        renderBadge();
        if (panelOpen) renderList();
      } else {
        pending.push(data.payload);
        ensureMounted();
      }
    } else if (data.type === 'route-changed') {
      // SPA 切路由 / 切 tab：旧报错不属于当前视图，直接清空重新计数
      if (!root) return;
      if (errors.length) toast('路由已切换，错误列表已清空');
      errors = [];
      uiState.clear();
      persist();
      renderBadge();
      if (panelOpen) renderList();
    }
  });

  function ensureMounted() {
    if (root || mountPending) return;
    if (document.body) {
      mount();
    } else {
      mountPending = true;
      document.addEventListener('DOMContentLoaded', () => {
        mountPending = false;
        mount();
      });
    }
  }

  /* 去重：level + message 相同的报错合并成一条，count 累加，
   * 时间和堆栈刷新为最近一次，并浮到列表最上面。
   * key 做归一化：URL / UUID / 数字串替换成占位符，
   * 同一条警告带不同动态参数（链接、id、时间戳）也能合并。 */
  function normKey(msg) {
    return String(msg)
      .replace(/https?:\/\/\S+/g, '<URL>')
      .replace(/["'`][^"'`]{8,}["'`]/g, '<STR>')
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<ID>')
      .replace(/\d+/g, '#')
      .replace(/[A-Za-z0-9_\-]{16,}/g, '<TOK>');
  }

  function upsert(payload) {
    const key = payload.level + SEP + normKey(payload.message);
    const found = errors.find((e) => e._key === key);
    if (found) {
      found.count += 1;
      found.ts = payload.ts;
      found.url = payload.url;
      found.stack = payload.stack || found.stack;
      errors.splice(errors.indexOf(found), 1);
      errors.push(found);
    } else {
      payload._key = key;
      payload.count = 1;
      errors.push(payload);
      if (errors.length > MAX_ITEMS) errors.shift();
    }
  }

  function persist() {
    try {
      chrome.storage.session.set({
        cadRecent: errors.slice(-20),
        cadUpdatedAt: Date.now(),
      });
    } catch (e) {}
  }

  /* ---------------- UI 骨架（Shadow DOM） ---------------- */
  const BADGE_SVG =
    '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
    '<path d="M2.5 3.5L7 8l-4.5 4.5" stroke="#3FB950" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' +
    '<path d="M9 12.5h4.5" stroke="#3FB950" stroke-width="2" stroke-linecap="round"/></svg>';

  function mount() {
    if (root) return;
    const host = document.createElement('div');
    host.id = 'console-ai-debugger-host';
    root = host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = CSS;
    root.appendChild(style);

    badgeEl = document.createElement('button');
    badgeEl.className = 'cad-badge';
    badgeEl.setAttribute('aria-label', 'Console AI Debugger');
    badgeEl.title = 'Console AI Debugger（可拖拽）';
    badgeEl.innerHTML = BADGE_SVG + '<span class="cad-count">0</span>';
    root.appendChild(badgeEl);
    initBadgeDrag();

    const panel = document.createElement('div');
    panel.className = 'cad-panel';
    panel.hidden = true;
    panel.innerHTML = `
      <div class="cad-head">
        <span class="cad-title"><span class="cad-ps1">❯</span> console-ai-debugger</span>
        <span class="cad-actions">
          <button class="cad-mini" data-act="settings">API 设置</button>
          <button class="cad-mini" data-act="export">导出</button>
          <button class="cad-mini" data-act="clear">清空</button>
          <button class="cad-mini" data-act="close">收起</button>
        </span>
      </div>
      <div class="cad-filterbar">
        <input class="cad-filter" placeholder="// 过滤 message / stack / level（按 / 聚焦）" spellcheck="false" autocomplete="off">
        <span class="cad-filter-cnt" hidden></span>
      </div>
      <div class="cad-list"></div>
      <div class="cad-block cad-draftblock" hidden>
        <div class="cad-block-bar">
          <span class="cad-block-lab">// 提问草稿 · 可编辑</span>
          <span class="cad-block-acts">
            <button class="cad-copy" data-act="draft-close">收起</button>
            <button class="cad-copy cad-copy-hi" data-act="draft-copy">复制</button>
          </span>
        </div>
        <textarea class="cad-edit" spellcheck="false"></textarea>
      </div>
      <div class="cad-foot">
        <span class="cad-tip">// 提问模板（点击预览编辑）</span>
        <button class="cad-chip" data-tpl="why">为什么报错</button>
        <button class="cad-chip" data-tpl="fix">给修复代码</button>
        <button class="cad-chip" data-tpl="prevent">如何在 CI 里提前拦截</button>
      </div>
    `;
    root.appendChild(panel);

    panel.addEventListener('click', onPanelClick);
    listEl = panel.querySelector('.cad-list');
    // 草稿编辑：内容实时进 draft，重渲染不丢
    const draftTa = panel.querySelector('.cad-draftblock .cad-edit');
    draftTa.addEventListener('input', () => (draft.text = draftTa.value));
    // 过滤框：输入即过滤；输入框在 list 外，renderList 重建不丢焦点
    const filterIn = panel.querySelector('.cad-filter');
    filterIn.addEventListener('input', () => {
      filterText = filterIn.value;
      renderList();
    });

    (document.body || document.documentElement).appendChild(host);
    // 键盘：Esc 收起面板；面板开着时 / 聚焦过滤框（仿 less/vim 的搜索键位）。
    // capture 阶段拦截并消费掉，避免页面自己的逻辑跟着触发。
    document.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape' && panelOpen) {
          e.preventDefault();
          e.stopPropagation();
          togglePanel();
        } else if (e.key === '/' && panelOpen && !e.metaKey && !e.ctrlKey && !e.altKey) {
          const t = e.target;
          if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
          const ae = root.activeElement;
          if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA')) return;
          e.preventDefault();
          e.stopPropagation();
          root.querySelector('.cad-filter').focus();
        }
      },
      true
    );
    // 相对时间每 30s 刷一次（面板开着才刷，省得空转）
    setInterval(() => {
      if (!root || !panelOpen) return;
      root.querySelectorAll('.cad-time').forEach((el) => {
        el.textContent = relTime(+el.dataset.ts);
      });
    }, 30000);
    // 回放 body 就绪前的捕获
    if (pending.length) {
      pending.forEach(upsert);
      pending = [];
    }
    renderBadge();
  }

  function renderBadge() {
    if (!badgeEl) return;
    const total = errors.reduce((sum, e) => sum + (e.count || 1), 0);
    const countEl = badgeEl.querySelector('.cad-count');
    countEl.textContent = String(total);
    // 计数增长时数字 bump 一下：新报错进来了，余光能扫到
    if (total > lastTotal) {
      countEl.classList.remove('cad-bump');
      void countEl.offsetWidth;
      countEl.classList.add('cad-bump');
    }
    lastTotal = total;
    // 干净页面不显示徽章；只有 warn 时计数用琥珀色，有 error/uncaught 用红色
    badgeEl.classList.toggle('cad-on', total > 0);
    const hard = errors.some((e) => e.level === 'error' || e.level === 'uncaught');
    badgeEl.classList.toggle('cad-sev-warn', total > 0 && !hard);
    // hover 预览最新一条报错，不开面板也能瞄一眼
    let title = 'Console AI Debugger（可拖拽，点击展开，Esc 收起）';
    if (errors.length) {
      const last = errors[errors.length - 1];
      const msg = String(last.message).replace(/\s+/g, ' ').trim();
      title += '\n最新: [' + (LEVEL_LABEL[last.level] || last.level) + '] ' +
        (msg.length > 72 ? msg.slice(0, 72) + '…' : msg);
    }
    badgeEl.title = title;
  }

  function togglePanel() {
    panelOpen = !panelOpen;
    const panel = root.querySelector('.cad-panel');
    panel.hidden = !panelOpen;
    if (panelOpen) {
      positionPanel();
      renderList();
      syncDraftUI();
    }
  }

  /* 面板永远锚在徽章上方：用 bottom 定位，内容展开时向上长，
   * 不会盖住徽章；maxHeight 夹进可用空间，放不下才改锚到下方。 */
  function positionPanel() {
    const panel = root.querySelector('.cad-panel');
    const r = badgeEl.getBoundingClientRect();
    const pw = Math.min(480, window.innerWidth - 16);
    const left = Math.max(8, Math.min(window.innerWidth - pw - 8, r.right - pw));
    panel.style.left = left + 'px';
    panel.style.right = 'auto';
    const above = r.top - 16;
    const below = window.innerHeight - r.bottom - 16;
    if (above >= 240 || above >= below) {
      panel.style.bottom = window.innerHeight - r.top + 8 + 'px';
      panel.style.top = 'auto';
      panel.style.maxHeight = Math.min(window.innerHeight * 0.6, above) + 'px';
    } else {
      panel.style.top = r.bottom + 8 + 'px';
      panel.style.bottom = 'auto';
      panel.style.maxHeight = Math.min(window.innerHeight * 0.6, below) + 'px';
    }
  }

  /* 徽章可拖拽：拖动改位置（记忆），点击开合面板。
   * 拖拽一旦开始（位移超过阈值）立即收起面板，而不是等拖拽结束。 */
  function initBadgeDrag() {
    let st = null;
    badgeEl.addEventListener('pointerdown', (e) => {
      const r = badgeEl.getBoundingClientRect();
      st = { x: e.clientX, y: e.clientY, ox: e.clientX - r.left, oy: e.clientY - r.top, moved: false };
      try {
        badgeEl.setPointerCapture(e.pointerId);
      } catch (err) {}
    });
    badgeEl.addEventListener('pointermove', (e) => {
      if (!st) return;
      if (!st.moved && Math.hypot(e.clientX - st.x, e.clientY - st.y) < 4) return;
      if (!st.moved && panelOpen) togglePanel(); // 拖拽开始立即隐藏面板
      st.moved = true;
      const w = badgeEl.offsetWidth;
      const h = badgeEl.offsetHeight;
      badgeEl.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, e.clientX - st.ox)) + 'px';
      badgeEl.style.top = Math.max(8, Math.min(window.innerHeight - h - 8, e.clientY - st.oy)) + 'px';
      badgeEl.style.right = 'auto';
      badgeEl.style.bottom = 'auto';
    });
    badgeEl.addEventListener('pointerup', () => {
      const moved = st && st.moved;
      st = null;
      if (moved) {
        // 记「距右下边缘」而不是 left/top：窗口尺寸变化（开关 F12 等）时位置不飘
        const r = badgeEl.getBoundingClientRect();
        const pos = {
          right: Math.max(8, window.innerWidth - r.right) + 'px',
          bottom: Math.max(8, window.innerHeight - r.bottom) + 'px',
        };
        badgeEl.style.right = pos.right;
        badgeEl.style.bottom = pos.bottom;
        badgeEl.style.left = 'auto';
        badgeEl.style.top = 'auto';
        try {
          chrome.storage.local.set({ cadBadgePos: pos });
        } catch (e) {}
      } else {
        togglePanel();
      }
    });
    try {
      chrome.storage.local.get('cadBadgePos', (res) => {
        const p = res && res.cadBadgePos;
        if (p && p.right) {
          badgeEl.style.right = p.right;
          badgeEl.style.bottom = p.bottom;
          badgeEl.style.left = 'auto';
          badgeEl.style.top = 'auto';
        }
      });
    } catch (e) {}
  }

  /* ---------------- 错误列表渲染 ---------------- */
  const LEVEL_LABEL = { error: 'ERROR', warn: 'WARN', uncaught: 'UNCAUGHT', promise: 'PROMISE' };

  /* 相对时间：<15s 刚刚 / Ns 前 / Nm 前 / Nh 前，超 24h 回落到绝对时间 */
  function relTime(ts) {
    const d = Date.now() - ts;
    if (d < 15e3) return '刚刚';
    if (d < 60e3) return Math.floor(d / 1e3) + 's 前';
    if (d < 3600e3) return Math.floor(d / 60e3) + 'm 前';
    if (d < 86400e3) return Math.floor(d / 3600e3) + 'h 前';
    return new Date(ts).toLocaleTimeString();
  }

  function syncFilterCnt(n, total, q) {
    if (!root) return;
    const el = root.querySelector('.cad-filter-cnt');
    if (!el) return;
    el.hidden = !q;
    if (q) el.textContent = n + '/' + total;
  }

  /* 主域近似（无 PSL 的轻量版）：com.cn / co.uk 这类两级后缀取末三段，
   * 其余取末两段。用于判断「CDN 子域上的自家 bundle」= 本项目代码。 */
  function regDomain(host) {
    if (!host || host === 'localhost' || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return host;
    const p = host.split('.');
    if (p.length > 2 && /\.(com|net|org|gov|edu|co)\.[a-z]{2}$/i.test(p.slice(-3).join('.')))
      return p.slice(-3).join('.');
    return p.slice(-2).join('.');
  }

  /* 堆栈逐行分类：node_modules / 扩展内部 / 已知公共 CDN = 第三方（暗）；
   * 相对路径、或与页面同主域（含 CDN 子域）= 本项目代码（亮）。 */
  function isExtFrame(line) {
    if (
      /node_modules|chrome-extension:|moz-extension:|node:internal|<anonymous>|webpack\/|\/@vite|vite\/client|alicdn\.com|unpkg\.com|jsdelivr\.net|googleapis\.com|gstatic\.com/i.test(
        line
      )
    )
      return true;
    const m = line.match(/https?:\/\/([^/:]+)/i);
    if (m) return regDomain(m[1]) !== regDomain(location.hostname);
    return false;
  }

  function escapeRegExp(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  /* 过滤关键词命中高亮：先分段转义再包 <mark>，防注入 */
  function highlightHtml(text, q) {
    const t = String(text);
    if (!q) return esc(t);
    const re = new RegExp(escapeRegExp(q), 'gi');
    let out = '';
    let last = 0;
    let m;
    while ((m = re.exec(t))) {
      out += esc(t.slice(last, m.index)) + '<mark class="cad-hl">' + esc(m[0]) + '</mark>';
      last = m.index + m[0].length;
      if (re.lastIndex === m.index) re.lastIndex++;
    }
    return out + esc(t.slice(last));
  }

  function stackHtml(stack, q) {
    return String(stack)
      .split('\n')
      .map(
        (l) =>
          '<span class="' +
          (isExtFrame(l) ? 'cad-stk-ext' : 'cad-stk-app') +
          '">' +
          highlightHtml(l, q) +
          '</span>'
      )
      .join('\n');
  }

  function renderList() {
    if (!listEl) return;
    listEl.innerHTML = '';
    if (!errors.length) {
      listEl.innerHTML = '<div class="cad-empty">// 本页还没有捕获到 console.error / warn</div>';
      syncFilterCnt(0, 0, '');
      return;
    }
    const q = filterText.trim().toLowerCase();
    const shown = errors
      .slice()
      .reverse()
      .filter(
        (e) =>
          !q ||
          String(e.message).toLowerCase().includes(q) ||
          String(e.stack || '').toLowerCase().includes(q) ||
          String(LEVEL_LABEL[e.level] || e.level).toLowerCase().includes(q)
      );
    syncFilterCnt(shown.length, errors.length, q);
    if (!shown.length) {
      listEl.innerHTML =
        '<div class="cad-empty">// 没有匹配「' + esc(filterText.trim()) + '」的报错</div>';
      return;
    }
    shown.forEach((err) => {
        const st = getState(err);
        const item = document.createElement('div');
        item.className = 'cad-item';
        item.innerHTML = `
          <div class="cad-line1">
            <span class="cad-level cad-lv-${err.level}">${LEVEL_LABEL[err.level] || err.level}</span>
            <span class="cad-msgwrap">
              <span class="cad-msg"></span>
              <button class="cad-more" data-act="msg" hidden>展开</button>
            </span>
            ${err.count > 1 ? `<span class="cad-cnt">x${err.count}</span>` : ''}
            <span class="cad-time" data-ts="${err.ts}" title="${new Date(err.ts).toLocaleString()}">${relTime(err.ts)}</span>
          </div>
          <div class="cad-btns">
            <button class="cad-btn" data-act="prompt">生成 AI 提问</button>
            <button class="cad-btn" data-act="ask">AI 直连诊断</button>
            ${err.stack ? '<button class="cad-btn cad-ghost" data-act="stack">堆栈</button>' : ''}
          </div>
          <div class="cad-block cad-promptblock" hidden>
            <div class="cad-block-bar">
              <span class="cad-block-lab">// 提问 · 可编辑</span>
              <button class="cad-copy cad-copy-hi" data-act="copy-prompt">复制</button>
            </div>
            <textarea class="cad-edit" spellcheck="false"></textarea>
          </div>
          <div class="cad-block cad-stackblock" hidden>
            <div class="cad-block-bar">
              <span class="cad-block-lab">// 堆栈 · 亮行=本项目 · 点击展开全文</span>
              <button class="cad-copy" data-act="copy-stack">复制</button>
            </div>
            <pre class="cad-stackbody"></pre>
          </div>
          <div class="cad-answer" hidden></div>
        `;
        const msgEl = item.querySelector('.cad-msg');
        const wrapEl = item.querySelector('.cad-msgwrap');
        const moreEl = item.querySelector('.cad-more');
        msgEl.innerHTML = highlightHtml(err.message, filterText.trim());
        msgEl.title = err.message;
        listEl.appendChild(item);
        // 先在 clamp 态实测溢出：没溢出（不足两行）不放「展开」；
        // 溢出时给 msgwrap 加 cad-clamped：右侧预留「展开」的位，
        // 省略号在预留位前正常打出，按钮绝对定位落在预留位里——同行且不盖省略号。
        const clamped = msgEl.scrollHeight > msgEl.clientHeight + 1;
        if (clamped) wrapEl.classList.add('cad-clamped');
        if (clamped || st.msgFull) moreEl.hidden = false;
        if (st.msgFull) {
          msgEl.classList.add('cad-full');
          moreEl.textContent = '收起';
        }

        // 提示词编辑块：缓存过就直接恢复
        const pBlock = item.querySelector('.cad-promptblock');
        const pTa = pBlock.querySelector('.cad-edit');
        if (st.promptOpen) {
          pBlock.hidden = false;
          pTa.value = st.promptText != null ? st.promptText : buildPrompt(err);
          item.querySelector('[data-act="prompt"]').textContent = '收起提问';
        }
        pTa.addEventListener('input', () => (st.promptText = pTa.value));

        // 堆栈块：缓存过展开状态就恢复（含按钮文案）
        if (err.stack) {
          const sBlock = item.querySelector('.cad-stackblock');
          const sBody = sBlock.querySelector('.cad-stackbody');
          sBody.innerHTML = stackHtml(err.stack, filterText.trim());
          if (st.stackFull) sBody.classList.add('cad-open');
          if (st.stackOpen) {
            sBlock.hidden = false;
            item.querySelector('[data-act="stack"]').textContent = '收起堆栈';
          }
          sBody.addEventListener('click', () => {
            st.stackFull = sBody.classList.toggle('cad-open');
          });
        }

        // AI 诊断结果缓存：连「已收起」状态一起恢复
        if (st.answerHtml) {
          const holder = item.querySelector('.cad-answer');
          holder.hidden = !!st.answerHidden;
          holder.innerHTML = st.answerHtml;
          item.querySelector('[data-act="ask"]').textContent = st.answerHidden
            ? 'AI 直连诊断'
            : '收起诊断';
        }

        item.querySelectorAll('button').forEach((btn) => {
          btn.addEventListener('click', () => onItemAction(btn.dataset.act, err, item));
        });
      });
  }

  /* ---------------- 交互动作 ---------------- */
  async function onItemAction(act, err, item) {
    const st = getState(err);
    if (act === 'prompt') {
      // 不再一键复制：打开可编辑的提问块，预览/调整后点右上角复制
      st.promptOpen = !st.promptOpen;
      if (st.promptOpen && st.promptText == null) st.promptText = buildPrompt(err);
      const pBlock = item.querySelector('.cad-promptblock');
      pBlock.hidden = !st.promptOpen;
      if (st.promptOpen) pBlock.querySelector('.cad-edit').value = st.promptText;
      item.querySelector('[data-act="prompt"]').textContent = st.promptOpen ? '收起提问' : '生成 AI 提问';
    } else if (act === 'copy-prompt') {
      await copyText(item.querySelector('.cad-promptblock .cad-edit').value);
      flashCopied(item.querySelector('[data-act="copy-prompt"]'));
      toast('提问已复制，粘贴给任意 AI 即可');
    } else if (act === 'copy-stack') {
      await copyText(err.stack || '');
      flashCopied(item.querySelector('[data-act="copy-stack"]'));
      toast('堆栈已复制');
    } else if (act === 'stack') {
      st.stackOpen = !st.stackOpen;
      item.querySelector('.cad-stackblock').hidden = !st.stackOpen;
      item.querySelector('[data-act="stack"]').textContent = st.stackOpen ? '收起堆栈' : '堆栈';
    } else if (act === 'msg') {
      const msgEl = item.querySelector('.cad-msg');
      st.msgFull = msgEl.classList.toggle('cad-full');
      item.querySelector('[data-act="msg"]').textContent = st.msgFull ? '收起' : '展开';
    } else if (act === 'ask') {
      if (st.answerHtml) {
        // 已有诊断结果：只收起/展开，不重新请求（与另外两个按钮交互一致）
        const holder = item.querySelector('.cad-answer');
        st.answerHidden = !holder.hidden;
        holder.hidden = st.answerHidden;
        item.querySelector('[data-act="ask"]').textContent = st.answerHidden ? 'AI 直连诊断' : '收起诊断';
      } else {
        await askAI(err, item);
      }
    }
  }

  async function onPanelClick(event) {
    const btn = event.target.closest('button');
    if (!btn) return;
    const act = btn.dataset.act;
    const panel = root.querySelector('.cad-panel');
    if (act === 'close') togglePanel();
    else if (act === 'clear') {
      errors = [];
      uiState.clear();
      persist();
      renderBadge();
      renderList();
    } else if (act === 'export') {
      if (!errors.length) {
        toast('还没有可导出的报错');
        return;
      }
      await copyText(buildReport());
      flashCopied(btn);
      toast('报告已复制，可直接贴进 issue');
    } else if (act === 'settings') {
      const s = ensureSettings(panel);
      s.hidden = !s.hidden;
      if (!s.hidden) loadSettingsIntoForm(s);
    } else if (act === 'save-api') {
      saveSettingsFromForm(panel.querySelector('.cad-settings'));
      panel.querySelector('.cad-settings').hidden = true;
      toast('API 设置已保存');
    } else if (act === 'cancel-api') {
      panel.querySelector('.cad-settings').hidden = true;
    } else if (act === 'draft-copy') {
      await copyText(panel.querySelector('.cad-draftblock .cad-edit').value);
      flashCopied(btn);
      toast('草稿已复制');
    } else if (act === 'draft-close') {
      draft.open = false;
      syncDraftUI();
    } else if (btn.dataset.tpl) {
      // 模板不再一键复制：先填进草稿编辑器预览/编辑，改满意再点复制
      draft.text = TEMPLATES[btn.dataset.tpl];
      draft.open = true;
      syncDraftUI();
    }
  }

  function syncDraftUI() {
    if (!root) return;
    const panel = root.querySelector('.cad-panel');
    const block = panel.querySelector('.cad-draftblock');
    block.hidden = !draft.open;
    if (draft.open) block.querySelector('.cad-edit').value = draft.text;
  }

  /* 设置表单惰性创建：页面 DOM 里平时不存在 password 输入框，
   * 只有用户主动点「API 设置」才生成，且 key 框标记 new-password，
   * 双保险避免 Chrome 密码管理器把 base+key 当成登录表单反复弹保存。 */
  function ensureSettings(panel) {
    let s = panel.querySelector('.cad-settings');
    if (s) return s;
    s = document.createElement('div');
    s.className = 'cad-settings';
    s.innerHTML = `
      <div class="cad-lab">// OpenAI 兼容接口，仅存本机 chrome.storage</div>
      <input class="cad-in" data-k="base" placeholder="API Base URL，如 https://api.openai.com/v1" autocomplete="off" spellcheck="false">
      <input class="cad-in" data-k="key" type="password" placeholder="API Key" autocomplete="new-password" spellcheck="false">
      <input class="cad-in" data-k="model" placeholder="模型（默认 gpt-4o-mini）" autocomplete="off" spellcheck="false">
      <div class="cad-setbtns">
        <button class="cad-btn" data-act="save-api">保存</button>
        <button class="cad-btn cad-ghost" data-act="cancel-api">取消</button>
      </div>
    `;
    panel.insertBefore(s, panel.querySelector('.cad-list'));
    return s;
  }

  /* ---------------- Prompt 构造 ---------------- */
  function buildPrompt(err) {
    return [
      '我在前端遇到一个报错，请帮我定位原因并给出修复方案。',
      '',
      '## 错误信息',
      err.message,
      err.stack ? '\n## 调用堆栈\n```\n' + err.stack + '\n```' : '',
      '\n## 页面上下文',
      '- URL: ' + err.url,
      '- 类型: ' + (LEVEL_LABEL[err.level] || err.level),
      err.count > 1 ? '- 触发次数: ' + err.count + ' 次（已自动合并重复报错）' : '',
      err.line ? '- 位置: 第 ' + err.line + ' 行' : '',
      '',
      '要求：先解释直接原因，再按可能性从高到低列出 3 个根因，最后给最小修复代码。',
    ]
      .filter(Boolean)
      .join('\n');
  }

  const TEMPLATES = {
    why: '这个前端报错的直接原因是什么？哪些写法最容易触发？',
    fix: '针对这个报错给出最小修复代码，并说明改动理由。',
    prevent: '这类错误如何在 ESLint / 单测 / CI 里提前拦截？给出具体配置。',
  };

  /* 把当前全部报错整理成 markdown 报告：贴 issue / 甩给同事 / 喂 AI 都够用 */
  function buildReport() {
    const total = errors.reduce((s, e) => s + (e.count || 1), 0);
    const lines = [
      '# 前端报错报告（Console AI Debugger）',
      '',
      '- 页面: ' + location.href,
      '- 导出时间: ' + new Date().toLocaleString(),
      '- 合计: ' + errors.length + ' 类报错，累计触发 ' + total + ' 次',
    ];
    errors.forEach((e, i) => {
      const tag = '[' + (LEVEL_LABEL[e.level] || e.level) + ']';
      lines.push(
        '',
        '## ' + (i + 1) + '. ' + tag + ' ' + e.message + (e.count > 1 ? '（触发 x' + e.count + '）' : '')
      );
      lines.push('- 最近触发: ' + new Date(e.ts).toLocaleTimeString());
      if (e.url) lines.push('- 触发页面: ' + e.url);
      if (e.line) lines.push('- 位置: 第 ' + e.line + ' 行');
      if (e.stack) lines.push('', '```', e.stack, '```');
    });
    return lines.join('\n');
  }

  /* ---------------- AI 直连（走 background 绕 CORS） ---------------- */
  async function askAI(err, item) {
    const { cadApi } = await chrome.storage.local.get('cadApi');
    if (!cadApi || !cadApi.key || !cadApi.base) {
      const panel = root.querySelector('.cad-panel');
      const s = ensureSettings(panel);
      s.hidden = false;
      loadSettingsIntoForm(s);
      toast('先配置 API（OpenAI 兼容接口）');
      return;
    }
    const st = getState(err);
    const btn = item.querySelector('[data-act="ask"]');
    const holder = item.querySelector('.cad-answer');
    holder.hidden = false;
    item.querySelector('.cad-stackblock').hidden = true;
    st.stackOpen = false;
    const stackBtn = item.querySelector('[data-act="stack"]');
    if (stackBtn) stackBtn.textContent = '堆栈';
    holder.textContent = '诊断中…';
    btn.disabled = true;
    try {
      const resp = await chrome.runtime.sendMessage({
        type: 'cad-ask-ai',
        url: cadApi.base.replace(/\/+$/, '') + '/chat/completions',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + cadApi.key,
        },
        body: JSON.stringify({
          model: cadApi.model || 'gpt-4o-mini',
          messages: [
            {
              role: 'system',
              content: '你是资深前端工程师，擅长定位浏览器端报错。用中文输出，简洁直接，先结论后分析。',
            },
            { role: 'user', content: buildPrompt(err) },
          ],
        }),
      });
      if (resp && resp.ok) {
        const text =
          resp.data && resp.data.choices && resp.data.choices[0]
            ? resp.data.choices[0].message.content
            : JSON.stringify(resp.data);
        const html = renderMarkdown(text);
        st.answerHtml = html; // 缓存：收起面板再打开不丢
        st.answerHidden = false;
        holder.innerHTML = html;
        btn.textContent = '收起诊断'; // 再点只收起，不重新请求
      } else {
        holder.textContent = '请求失败：' + (resp ? resp.error || resp.status : 'unknown') + hintFor(resp);
      }
    } finally {
      btn.disabled = false;
    }
  }

  function hintFor(resp) {
    const s = String((resp && resp.error) || '');
    if (/model_not_found|model not exist/i.test(s))
      return '\n模型名不对：DashScope 兼容模式用 qwen-plus / qwen-turbo / qwen-max，OpenAI 用 gpt-4o-mini。';
    if (/401|unauthorized|invalid_api_key/i.test(s)) return '\nAPI Key 校验不过，检查 key 是否复制完整。';
    if (/403|access denied|quota/i.test(s)) return '\n该 key 没有访问权限或额度不足。';
    return '';
  }

  /* 轻量 Markdown 渲染：AI 回答里的 **加粗**、`代码`、代码块、
   * 标题、列表、分隔线转成面板里的样式，先转义再替换，防注入。 */
  function esc(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function renderMarkdown(text) {
    const blocks = [];
    text = String(text).replace(/```[\w-]*\n?([\s\S]*?)```/g, (m, code) => {
      blocks.push('<pre class="cad-code">' + esc(code.replace(/\n+$/, '')) + '</pre>');
      return PH + (blocks.length - 1) + PH;
    });
    const phRe = new RegExp('^' + PH + '(\\d+)' + PH + '$');
    const out = [];
    text.split('\n').forEach((line) => {
      const t = line.trim();
      if (!t) return;
      const bm = t.match(phRe);
      if (bm) {
        out.push(blocks[+bm[1]]);
        return;
      }
      let h = esc(t)
        .replace(/`([^`]+)`/g, '<code class="cad-icode">$1</code>')
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
      if (/^#{1,4}\s+/.test(t)) out.push('<div class="cad-h">' + h.replace(/^#{1,4}\s+/, '') + '</div>');
      else if (/^[-*]\s+/.test(t)) out.push('<div class="cad-li">- ' + h.replace(/^[-*]\s+/, '') + '</div>');
      else if (/^\d+[.、)]\s*/.test(t)) out.push('<div class="cad-li">' + h.replace(/^\d+[.、)]\s*/, '') + '</div>');
      else if (/^-{3,}$/.test(t)) out.push('<hr class="cad-hr">');
      else out.push('<p class="cad-p">' + h + '</p>');
    });
    return out.join('');
  }

  /* ---------------- 设置与工具 ---------------- */
  function loadSettingsIntoForm(container) {
    if (!container) return;
    chrome.storage.local.get('cadApi', ({ cadApi }) => {
      if (!cadApi) return;
      container.querySelectorAll('.cad-in').forEach((input) => {
        input.value = cadApi[input.dataset.k] || '';
      });
    });
  }

  function saveSettingsFromForm(container) {
    if (!container) return;
    const cadApi = {};
    container.querySelectorAll('.cad-in').forEach((input) => {
      cadApi[input.dataset.k] = input.value.trim();
    });
    chrome.storage.local.set({ cadApi });
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
  }

  /* 复制按钮就地反馈：文案短暂变「已复制」1.2s 再还原，比只弹 toast 更直观 */
  function flashCopied(btn) {
    if (!btn || btn.dataset.flashing) return;
    const old = btn.textContent;
    btn.dataset.flashing = '1';
    btn.textContent = '已复制';
    setTimeout(() => {
      btn.textContent = old;
      delete btn.dataset.flashing;
    }, 1200);
  }

  /* toast 放在面板内底部居中：页面样式千奇百怪（body transform 等），
   * 视口级定位斗不过，干脆收进面板，保证永远看得见、位置对。
   * 面板没开时不出 toast（徽章数字变化本身就是反馈）。 */
  let toastTimer = null;
  function toast(msg) {
    const panel = root.querySelector('.cad-panel');
    if (!panel || panel.hidden) return;
    let el = panel.querySelector('.cad-toast');
    if (!el) {
      el = document.createElement('div');
      el.className = 'cad-toast';
      panel.appendChild(el);
    }
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (el.hidden = true), 2200);
  }

  /* ---------------- 样式（暗色终端风） ---------------- */
  const CSS = `
    [hidden]{display:none !important;}
    .cad-badge,.cad-panel{--mono:ui-monospace,"SF Mono","JetBrains Mono",Menlo,Consolas,"Liberation Mono",monospace;
      --bg:#0D1117;--card:#161B22;--line:#30363D;--line-soft:#21262D;
      --text:#C9D1D9;--muted:#8B949E;--green:#3FB950;--red:#F85149;
      --yellow:#D29922;--orange:#DB6D24;--blue:#58A6FF;}
    .cad-badge{position:fixed;right:18px;bottom:18px;z-index:2147483647;display:none;
      align-items:center;gap:7px;border:1px solid var(--line);border-radius:6px;padding:6px 10px;
      cursor:grab;touch-action:none;user-select:none;-webkit-user-select:none;
      background:rgba(13,17,23,.92);color:var(--text);font-family:var(--mono);font-size:12px;
      box-shadow:0 4px 16px rgba(0,0,0,.45);}
    .cad-badge.cad-on{display:flex;}
    .cad-badge:active{cursor:grabbing;}
    .cad-badge svg{display:block;}
    .cad-count{font-weight:700;color:var(--red);display:inline-block;}
    @keyframes cad-bump{0%{transform:scale(1)}35%{transform:scale(1.4)}100%{transform:scale(1)}}
    .cad-count.cad-bump{animation:cad-bump .35s ease;}
    .cad-badge.cad-sev-warn .cad-count{color:var(--yellow);}
    .cad-panel{position:fixed;z-index:2147483647;width:480px;max-width:calc(100vw - 16px);
      max-height:60vh;display:flex;flex-direction:column;border-radius:8px;overflow:hidden;
      background:var(--bg);border:1px solid var(--line);box-shadow:0 12px 40px rgba(0,0,0,.5);
      font-family:var(--mono);font-size:12px;line-height:1.5;color:var(--text);}
    .cad-head{display:flex;justify-content:space-between;align-items:center;gap:8px;
      padding:8px 12px;background:var(--card);border-bottom:1px solid var(--line);}
    .cad-title{color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .cad-ps1{color:var(--green);font-weight:700;margin-right:4px;}
    .cad-actions{flex:none;}
    .cad-mini{border:1px solid var(--line);border-radius:4px;background:transparent;color:var(--muted);
      padding:2px 8px;font-family:var(--mono);font-size:11px;cursor:pointer;margin-left:6px;
      transition:color .15s,border-color .15s,background-color .15s;}
    .cad-mini:hover{color:var(--text);border-color:var(--muted);background:var(--card);}
    .cad-mini:focus-visible,.cad-btn:focus-visible,.cad-chip:focus-visible,.cad-more:focus-visible,
    .cad-copy:focus-visible{outline:1px solid var(--blue);outline-offset:1px;}
    .cad-settings{padding:10px 12px;border-bottom:1px solid var(--line-soft);
      display:flex;flex-direction:column;gap:6px;background:var(--bg);}
    .cad-lab{color:var(--muted);font-size:11px;}
    .cad-in{border:1px solid var(--line);border-radius:4px;padding:6px 8px;font-family:var(--mono);
      font-size:11px;background:#010409;color:var(--text);}
    .cad-in:focus{outline:none;border-color:var(--blue);}
    .cad-setbtns{display:flex;gap:6px;justify-content:flex-end;}
    .cad-filterbar{display:flex;align-items:center;gap:8px;padding:6px 12px;
      border-bottom:1px solid var(--line-soft);background:var(--bg);}
    .cad-filter{flex:1;min-width:0;border:1px solid var(--line-soft);border-radius:4px;padding:4px 8px;
      font-family:var(--mono);font-size:11px;background:#010409;color:var(--text);}
    .cad-filter:focus{outline:none;border-color:var(--blue);}
    .cad-filter::placeholder{color:var(--muted);opacity:.7;}
    .cad-filter-cnt{flex:none;color:var(--muted);font-size:10px;}
    .cad-list{overflow-y:auto;padding:10px 12px;flex:1;}
    /* 所有滚动区域统一暗色细滚动条：透明轨道 + --line 色圆角滑块，hover 提亮 */
    .cad-list,.cad-stackbody,.cad-answer,.cad-edit{scrollbar-width:thin;scrollbar-color:var(--line) transparent;}
    .cad-list::-webkit-scrollbar,.cad-stackbody::-webkit-scrollbar,
    .cad-answer::-webkit-scrollbar,.cad-edit::-webkit-scrollbar{width:8px;height:8px;}
    .cad-list::-webkit-scrollbar-track,.cad-stackbody::-webkit-scrollbar-track,
    .cad-answer::-webkit-scrollbar-track,.cad-edit::-webkit-scrollbar-track{background:transparent;}
    .cad-list::-webkit-scrollbar-thumb,.cad-stackbody::-webkit-scrollbar-thumb,
    .cad-answer::-webkit-scrollbar-thumb,.cad-edit::-webkit-scrollbar-thumb{background:var(--line);border-radius:4px;}
    .cad-list::-webkit-scrollbar-thumb:hover,.cad-stackbody::-webkit-scrollbar-thumb:hover,
    .cad-answer::-webkit-scrollbar-thumb:hover,.cad-edit::-webkit-scrollbar-thumb:hover{background:var(--muted);}
    .cad-empty{color:var(--muted);text-align:center;padding:24px 0;}
    .cad-item{border:1px solid var(--line-soft);border-radius:6px;padding:8px 10px;margin-bottom:8px;
      background:var(--bg);transition:border-color .15s;}
    .cad-item:hover{border-color:var(--line);}
    .cad-line1{display:flex;align-items:flex-start;gap:8px;}
    .cad-level{font-size:10px;font-weight:700;letter-spacing:.5px;border-radius:3px;padding:1px 6px;
      flex:none;border:1px solid;margin-top:1px;}
    .cad-lv-error,.cad-lv-uncaught{color:var(--red);border-color:rgba(248,81,73,.45);background:rgba(248,81,73,.12);}
    .cad-lv-promise{color:var(--orange);border-color:rgba(219,109,36,.45);background:rgba(219,109,36,.12);}
    .cad-lv-warn{color:var(--yellow);border-color:rgba(210,153,34,.45);background:rgba(210,153,34,.12);}
    .cad-msgwrap{position:relative;flex:1;min-width:0;display:flex;flex-direction:column;align-items:stretch;}
    .cad-msg{overflow:hidden;text-overflow:ellipsis;display:-webkit-box;
      -webkit-line-clamp:2;-webkit-box-orient:vertical;word-break:break-all;color:var(--text);}
    .cad-msg.cad-full{display:block;-webkit-line-clamp:unset;}
    /* 预留位：clamp 文本右侧让出 30px，省略号在预留位前打出；
     * 「展开/收起」绝对定位落进预留位，与第二行同行且不盖省略号。 */
    .cad-msgwrap.cad-clamped .cad-msg{padding-right:30px;}
    .cad-more{position:absolute;right:0;bottom:0;border:none;background:none;color:var(--blue);
      cursor:pointer;font-family:var(--mono);font-size:11px;line-height:18px;padding:0;}
    .cad-more:hover{text-decoration:underline;}
    /* 过滤命中高亮：琥珀半透明底 + 黄字，暗色主题下的搜索色 */
    .cad-hl{background:rgba(210,153,34,.32);color:var(--yellow);border-radius:2px;}
    .cad-cnt{flex:none;background:var(--line-soft);color:var(--text);border-radius:3px;
      padding:0 6px;font-size:11px;line-height:16px;margin-top:1px;}
    .cad-time{color:var(--muted);font-size:11px;flex:none;margin-top:1px;}
    .cad-btns{margin-top:6px;display:flex;gap:6px;flex-wrap:wrap;}
    .cad-btn{border:1px solid var(--line);border-radius:4px;background:var(--card);color:var(--text);
      padding:3px 10px;font-family:var(--mono);font-size:11px;cursor:pointer;
      transition:background-color .15s,border-color .15s;}
    .cad-btn:hover{border-color:var(--muted);background:var(--line);}
    .cad-btn:disabled{opacity:.5;cursor:default;}
    .cad-ghost{background:transparent;color:var(--muted);}
    /* 共用代码块：堆栈（只读）/ 提问（可编辑）/ 草稿（可编辑），右上角复制 */
    .cad-block{margin-top:8px;border:1px solid var(--line-soft);border-radius:4px;
      background:#010409;overflow:hidden;}
    .cad-block-bar{display:flex;justify-content:space-between;align-items:center;gap:8px;
      padding:3px 8px;background:var(--card);border-bottom:1px solid var(--line-soft);}
    .cad-block-lab{color:var(--muted);font-size:10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .cad-block-acts{display:flex;gap:6px;flex:none;}
    .cad-copy{border:1px solid var(--line);background:transparent;color:var(--muted);border-radius:3px;
      padding:1px 8px;font-family:var(--mono);font-size:10px;cursor:pointer;
      transition:color .15s,border-color .15s;}
    .cad-copy:hover{color:var(--text);border-color:var(--muted);}
    .cad-copy-hi{color:var(--green);border-color:rgba(63,185,80,.4);}
    .cad-copy-hi:hover{color:var(--green);border-color:var(--green);}
    .cad-stackbody{margin:0;padding:8px;font-family:var(--mono);font-size:11px;color:var(--muted);
      white-space:pre-wrap;word-break:break-all;max-height:140px;overflow-y:auto;cursor:pointer;}
    .cad-stackbody.cad-open{max-height:none;}
    /* 堆栈逐行着色：亮行=本项目代码，暗行=第三方（CDN/node_modules/扩展内部） */
    .cad-stk-app{color:var(--text);}
    .cad-stk-ext{color:var(--muted);opacity:.7;}
    .cad-edit{display:block;width:100%;box-sizing:border-box;border:none;background:transparent;
      color:var(--text);font-family:var(--mono);font-size:11px;line-height:1.6;padding:8px;
      resize:vertical;min-height:88px;max-height:240px;outline:none;white-space:pre-wrap;}
    .cad-edit:focus{background:rgba(88,166,255,.04);}
    .cad-draftblock{margin:0;border-left:none;border-right:none;border-radius:0;
      border-top:1px solid var(--line-soft);}
    .cad-answer{margin-top:8px;background:var(--card);border:1px solid var(--line-soft);border-radius:4px;
      padding:8px;font-size:12px;white-space:pre-wrap;max-height:260px;overflow-y:auto;line-height:1.6;}
    .cad-answer .cad-p{margin:0 0 6px;}
    .cad-answer .cad-h{font-weight:700;margin:8px 0 4px;color:var(--text);}
    .cad-answer .cad-li{margin:0 0 4px 4px;}
    .cad-answer .cad-code{background:#010409;border:1px solid var(--line-soft);color:var(--text);
      border-radius:4px;padding:6px 8px;font-size:11px;white-space:pre-wrap;word-break:break-all;margin:6px 0;}
    .cad-answer .cad-icode{background:var(--line-soft);color:#79C0FF;border-radius:3px;padding:0 4px;font-size:11px;}
    .cad-answer .cad-hr{border:none;border-top:1px solid var(--line);margin:8px 0;}
    .cad-foot{border-top:1px solid var(--line-soft);padding:8px 12px;display:flex;gap:6px;
      align-items:center;flex-wrap:wrap;background:var(--bg);}
    .cad-tip{color:var(--muted);font-size:11px;}
    .cad-chip{border:1px solid var(--line);background:transparent;border-radius:4px;padding:2px 8px;
      font-family:var(--mono);font-size:11px;cursor:pointer;color:var(--muted);
      transition:color .15s,border-color .15s;}
    .cad-chip:hover{color:var(--text);border-color:var(--muted);}
    .cad-toast{position:absolute;left:50%;transform:translateX(-50%);bottom:46px;z-index:5;
      background:var(--card);border:1px solid var(--line);color:var(--text);border-radius:6px;
      padding:6px 12px;font-size:12px;max-width:calc(100% - 24px);
      white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    @media (prefers-reduced-motion: reduce){
      .cad-mini,.cad-btn,.cad-chip,.cad-item,.cad-copy{transition:none;}
      .cad-count.cad-bump{animation:none;}
    }
  `;
})();
