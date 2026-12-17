# Console AI Debugger

一个 Chrome MV3 扩展：在任何页面上捕获 `console.error` / `console.warn` / 未捕获异常 / Promise rejection，一键生成结构化 AI 提问，或直连 OpenAI 兼容接口现场诊断。

暗色终端风 UI（Shadow DOM 隔离，不污染页面样式），等宽字体，零依赖、零构建，加载即用。

## 它解决什么

报错发生后，大多数人要做三件事：复制报错 → 整理上下文 → 去问 AI。这个插件把三步合成一步：捕获到的报错自带堆栈、页面 URL、时间戳，点一下就是一份完整的诊断提问。

## 功能

**捕获**

- 四类信号：`console.error`、`console.warn`、`window.onerror`、`unhandledrejection`
- 去重合并：消息归一化（URL / UUID / 数字串等动态参数替换为占位符）后相同的报错合并为一条，`xN` 累计次数并浮到顶部
- SPA 路由切换（`pushState` / `replaceState` / `popstate` / `hashchange`）自动清空旧路由的报错

**徽章**

- 右下角悬浮徽章：只在有捕获时出现，干净页面零植入；可拖拽并记忆位置
- 计数增长时数字弹跳一下（`prefers-reduced-motion` 下自动关闭）
- hover 预览最新一条报错摘要

**面板**

- 错误列表：两行截断 + 原生省略号；真实溢出时「展开」紧跟省略号同行（右侧预留位，不遮挡省略号）
- 相对时间（刚刚 / Ns 前 / Nm 前 / Nh 前），hover 看绝对时间，30 秒自动刷新
- 列表过滤：输入即过滤 message / stack / level，右侧显示 `n/N` 命中数；命中关键词在消息和堆栈里高亮；按 `/` 聚焦过滤框
- 每条报错三个动作，交互一致（展开后文案都变「收起 xx」）：
  - **生成 AI 提问**：打开可编辑的 prompt 代码块（错误信息 + 堆栈 + 页面上下文，Markdown 结构），右上角一键复制
  - **AI 直连诊断**：调 OpenAI 兼容接口在面板内直接出结论（Markdown 渲染）；结果缓存，再点只收起/展开，不重复请求
  - **堆栈**：代码块展示 + 一键复制，点击内容区展开全文；逐行着色——本项目代码（同主域，含 CDN 子域上的自家 bundle）亮色，第三方（node_modules / 公共 CDN / 扩展内部 / 跨主域）暗色
- 底部三个提问模板（为什么报错 / 给修复代码 / 如何在 CI 里提前拦截）：点击填进可编辑的「提问草稿」编辑器，改完再复制
- 头部动作：API 设置（惰性表单，key 输入框 `autocomplete=new-password`，不触发 Chrome 记住密码弹窗）、导出（把全部报错整理成 Markdown 报告一键复制）、清空、收起
- `Esc` 收起面板；所有复制按钮就地显示「已复制」反馈
- 交互状态按报错缓存：收起面板再打开，编辑过的提示词、AI 诊断结果、堆栈展开/收起等都不丢（路由切换或清空才重置）

**Popup**

- 显示最近捕获条数与最后更新时间

## 安装

1. Clone 或下载本仓库
2. 打开 `chrome://extensions` → 打开右上角「开发者模式」
3. 点击「加载已解压的扩展程序」→ 选择仓库根目录（含 `manifest.json` 的目录）
4. 打开任意会报错的页面，右下角会出现悬浮徽章（没有报错的页面不显示）

## 使用

- 点徽章展开/收起面板；拖拽徽章可移动位置（位置会被记住）
- 「AI 直接诊断」需要先在「API 设置」里配置任意 OpenAI 兼容接口：base URL、API key、模型名
- 面板内按 `/` 聚焦过滤框，`Esc` 收起面板

## 架构

| 文件 | World | 职责 |
|------|-------|------|
| `injected.js` | MAIN | 劫持 `console` 与全局错误事件，钩 `history` 广播路由切换（只有 MAIN world 能看到页面自己的调用） |
| `content.js` | ISOLATED | 接收捕获（`postMessage` 桥接）、渲染 Shadow DOM UI、prompt 构造、过滤/导出/诊断展示 |
| `background.js` | service worker | 转发 AI 请求（content script 直接 fetch 会受页面 CORS 约束） |
| `popup.html` / `popup.js` | - | 概况面板 |
| `icons/` | - | 16/32/48/128 图标，由 `tools/make_icons.py`（纯 Python 标准库）生成 |
| `tools/make_icons.py` | - | 程序化画图标，改样式重跑即可 |

## 隐私

- 捕获的报错只保存在当前浏览器的 `chrome.storage.session` / 面板内存中，不会上传到任何第三方
- 「AI 直连诊断」是唯一的外发请求：仅在你主动点击时，把当前报错内容发往你自己在「API 设置」里配置的接口地址
- API key 只保存在本机 `chrome.storage.local`，不随代码分发

## 已知限制

- `storage.session` 里的最近捕获是全 tab 混合的，按 tab 隔离需要走 background + tabId
- 列表最多保留 50 条去重后的条目
- 捕获开关还没有做进设置

## License

[MIT](LICENSE)
