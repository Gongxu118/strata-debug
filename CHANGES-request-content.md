# API 请求详情 · 新增「请求内容」展示 —— 改动说明

> 版本：Strata v0.2.28 · Engine 0.1.73
> 日期：2026-12-07
> 范围：在「API 服务 → 请求详情」弹窗的表单里，新增一行 **请求内容（Request content）**，把每条请求的实际正文（系统提示词、各条消息、工具名、采样参数）展示出来。图片等二进制内容以占位符显示，不落入内存。

---

## 目录

1. [需求与目标](#1-需求与目标)
2. [改动总览](#2-改动总览)
3. [数据流](#3-数据流)
4. [逐文件改动详解](#4-逐文件改动详解)
   - [4.1 新增 `host/server/request-content.mjs`](#41-新增-hostserverrequest-contentmjs)
   - [4.2 `host/server/serving.mjs`](#42-hostserverservingmjs)
   - [4.3 `host/server/native-gateway.mjs`](#43-hostservernative-gatewaymjs)
   - [4.4 `host/server/index.mjs`](#44-hostserverindexmjs)
   - [4.5 前端 `host/dist/assets/Serving-BQdcVq-H.js`](#45-前端-hostdistassetsserving-bqdcvi-hjs)
   - [4.6 前端样式 `host/dist/assets/index-j1CNws3I.css`](#46-前端样式-hostdistassetsindex-j1cnwsi8css)
   - [4.7 文案 `catalog-en` / `catalog-zh`](#47-文案-catalog-en--catalog-zh)
5. [安全与隐私考量](#5-安全与隐私考量)
6. [长度与截断策略](#6-长度与截断策略)
7. [验证记录](#7-验证记录)
8. [生效方式与注意事项](#8-生效方式与注意事项)
9. [回滚方法](#9-回滚方法)

---

## 1. 需求与目标

用户提供两张截图：

- **图 1**：`API 服务` 页面 —— 请求列表（时间 / 客户端·端点 / 状态 / 输入·输出词元数 / 时长）。
- **图 2**：点击某条请求后弹出的 **请求详情** 表单，原有字段为：
  - ID、状态、模型、输入/输出词元数、用量来源、记录的时长。
  - 底部原有一行提示：*「不保留提示词内容和历史排队位置。请求运行时，此视图会持续更新。」*

**需求**：在图 2 的表单里**再加一行**，把**请求的具体内容**展示出来。

**目标拆解**：

1. 后端要在请求进入时**捕获**其正文（系统提示词 + 各条消息 + 工具 + 采样参数）。
2. 正文要能**按需取回**（不能塞进每次状态广播，否则日志事件会膨胀）。
3. 前端详情弹窗要**多渲染一行**，把正文以可读、可滚动的等宽文本块呈现。
4. 中英文界面都要有对应文案。
5. 图片 / base64 等二进制**不落内存、不进窗口**，只留占位符。
6. 内容可能含隐私，**只允许本机回环**读取该详情接口。

---

## 2. 改动总览

| # | 文件 | 类型 | 作用 |
|---|------|------|------|
| 1 | `host/server/request-content.mjs` | **新增** | 把请求体 / 聊天回合格式化成一段纯文本（含截断、图片占位、丢弃最旧消息策略）。 |
| 2 | `host/server/serving.mjs` | 修改 | 请求日志条目新增 `content` 字段；`state()` 广播**剔除** content；新增 `detail(id)` 与 `keptContent()` 上限保护。 |
| 3 | `host/server/native-gateway.mjs` | 修改 | `/v1/*` 网关在 `serving.open(...)` 时传入 `content: requestContent(body)`。 |
| 4 | `host/server/index.mjs` | 修改 | 5 处聊天/代理回合捕获内容；新增 `GET /api/serving/requests/:id`（仅回环）；静态脚本/样式改为 `no-store`。 |
| 5 | `host/dist/assets/Serving-BQdcVq-H.js` | 修改 | 详情弹窗新增「请求内容」行 + 打开时拉取内容的 `useEffect`；更新底部提示文案。 |
| 6 | `host/dist/assets/index-j1CNws3I.css` | 修改 | 新增 `.request-content-row` / `.request-content` 样式（纵向布局、等宽、可滚动）。 |
| 7 | `host/dist/assets/catalog-en-D0y9xok5.js` | 修改 | 新增 `tr39 / tr40 / tr41` 英文文案。 |
| 8 | `host/dist/assets/catalog-zh-C64Q2Xpe.js` | 修改 | 新增 `tr39 / tr40 / tr41` 中文文案。 |

> 说明：本工作区是**打包好的安装目录**（`host/dist` 为已构建产物，无前端源码工程）。因此前端改动直接落在已构建的 chunk 上，采用**最小插入**方式，不破坏原有打包结构（变量名 `Qc/Zc` 为新增、未与现有标识符冲突）。

---

## 3. 数据流

```
客户端 / Strata 聊天
        │
        ▼
┌─────────────────────────────────────────────┐
│ 请求入口                                      │
│  • /v1/chat/completions · /v1/messages ·      │
│    /v1/responses  → nativeGateway()           │
│  • 聊天 / 代理 / 视觉浏览器回合 → index.mjs     │
└───────────────┬─────────────────────────────┘
                │  requestContent(body) / chatRequestContent({...})
                ▼
        serving.open({ ..., content })
                │  keptContent() 上限保护（≤30000 字符）
                ▼
        内存请求日志 requests[]（每条带 content）
                │
   ┌────────────┴─────────────┐
   │ state() 广播               │  detail(id) 按需读取
   │  → 剔除 content（瘦身）     │  → 返回 { id, content }
   └────────────┬─────────────┘
                ▼
   前端「请求详情」弹窗打开时
   fetch GET /api/serving/requests/:id
                ▼
        渲染「请求内容」行（<pre class="request-content">）
```

**关键点**：内容**不进**实时状态广播（`/api/events` 的 `serving` 事件、`/api/serving` 轮询），只在用户**点开某条详情**时按 id 单独取一次。这样日志再大，广播体积也不变。

---

## 4. 逐文件改动详解

### 4.1 新增 `host/server/request-content.mjs`

**职责**：把「请求体」或「聊天回合」转成一段适合在详情面板里展示的纯文本。两个导出函数：

- `requestContent(body, note)` —— 处理 **API 请求体**（Chat Completions / Responses / Anthropic Messages）。
- `chatRequestContent({ systemPrompt, message, history, images })` —— 处理 **Strata 自身发起的聊天/代理/视觉回合**。

两者输出同一种「按角色分段」的格式，使详情面板对两类请求读起来一致。

**完整源码（当前版本）**：

```js
/**
 * The plain text the Serving request details show for a request.
 *
 * The request log keeps only what a person needs to see and keeps it small: the system prompt, every message by role,
 * the names of the tools on offer, the sampling values, and a note when there is more. Base64 pictures and other
 * binary payloads are never copied into memory or sent to the window, so an image request costs a placeholder, not
 * megabytes.
 */

/** Longest text the details panel keeps for one request. Enough for a long conversation, small enough for the log. */
export const MAX_REQUEST_CONTENT = 24000;
/** Longest single block (a system prompt, one message) before it is clipped; the messages after it stay readable. */
const MAX_BLOCK = 6000;

function clip(text, max = MAX_REQUEST_CONTENT) {
  const value = typeof text === 'string' ? text : String(text ?? '');
  return value.length > max ? `${value.slice(0, max)}\n… (${value.length - max} more characters)` : value;
}

function json(value) {
  try { return JSON.stringify(value, null, 2); } catch { return String(value ?? ''); }
}

function partText(part) {
  if (typeof part === 'string') return part;
  if (part == null) return '';
  if (typeof part !== 'object') return String(part);
  switch (part.type) {
    case 'text':
    case 'input_text':
    case 'output_text':
      return typeof part.text === 'string' ? part.text : '';
    case 'image':
    case 'input_image':
    case 'image_url': {
      const type = part.source?.media_type ?? part.media_type ?? part.image_url?.media_type;
      return type ? `[image ${type}]` : '[image]';
    }
    case 'tool_use':
      return `[tool_use ${part.name ?? ''}]\n${json(part.input)}`;
    case 'tool_result':
      return `[tool_result${part.is_error ? ' error' : ''}]\n${contentText(part.content)}`;
    case 'thinking':
    case 'redacted_thinking':
      return `[thinking]\n${typeof part.thinking === 'string' ? part.thinking : ''}`;
    default:
      return typeof part.text === 'string' ? part.text : `[${part.type ?? 'content'}]`;
  }
}

function contentText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(partText).filter(Boolean).join('\n');
  if (content && typeof content === 'object') return partText(content);
  return content == null ? '' : String(content);
}

function messageBlock(message) {
  if (!message || typeof message !== 'object') return '';
  const role = typeof message.role === 'string' && message.role ? message.role : 'message';
  const lines = [role, contentText(message.content ?? message.text ?? '')];
  if (Array.isArray(message.tool_calls)) {
    for (const call of message.tool_calls) {
      const fn = call?.function ?? {};
      if (fn.name || fn.arguments) lines.push(`[tool_call ${fn.name ?? ''}]\n${clip(fn.arguments ?? '', MAX_BLOCK)}`);
    }
  }
  if (message.function_call) {
    const fn = message.function_call;
    lines.push(`[function_call ${fn.name ?? ''}]\n${clip(fn.arguments ?? '', MAX_BLOCK)}`);
  }
  return lines.filter((line, index) => index === 0 || line).join('\n');
}

function toolNames(tools) {
  if (!Array.isArray(tools) || !tools.length) return '';
  const names = [];
  for (const tool of tools) {
    const name = tool?.function?.name ?? tool?.name ?? tool?.type;
    if (typeof name === 'string' && name && !names.includes(name)) names.push(name);
    if (names.length >= 60) break;
  }
  return names.join(', ');
}

function parameterLine(body) {
  const keys = ['temperature', 'top_p', 'max_tokens', 'max_output_tokens', 'tool_choice', 'reasoning_effort', 'stream'];
  const shown = [];
  for (const key of keys) {
    const value = body[key];
    if (value === undefined || value === null) continue;
    if (typeof value === 'object') continue;
    shown.push(`${key}=${String(value)}`);
  }
  return shown.join(' · ');
}

/**
 * Content of an API request body (Chat Completions, Responses or Anthropic Messages): the messages by role, the system
 * prompt, the tool names and the sampling values. Returns an empty string when there is nothing worth showing.
 */
export function requestContent(body, note = null) {
  if (!body || typeof body !== 'object') return '';
  const head = [];
  if (body.system != null) head.push(`system\n${clip(contentText(body.system), MAX_BLOCK)}`);
  if (body.instructions != null) head.push(`instructions\n${clip(contentText(body.instructions), MAX_BLOCK)}`);

  // Messages stay in order, but when the whole log is too long the OLDEST are dropped first: the newest turn is what a
  // person opens the panel to read.
  const messages = [];
  if (Array.isArray(body.messages)) {
    for (const message of body.messages) {
      const block = messageBlock(message);
      if (block) messages.push(clip(block, MAX_BLOCK));
    }
  } else if (Array.isArray(body.input)) {
    for (const item of body.input) {
      if (typeof item === 'string') messages.push(`user\n${clip(item, MAX_BLOCK)}`);
      else {
        const block = messageBlock(item);
        if (block) messages.push(clip(block, MAX_BLOCK));
      }
    }
  } else if (typeof body.input === 'string') {
    messages.push(`user\n${clip(body.input, MAX_BLOCK)}`);
  }
  if (typeof body.prompt === 'string' && body.prompt.trim()) messages.push(`prompt\n${clip(body.prompt, MAX_BLOCK)}`);

  const tail = [];
  const tools = toolNames(body.tools);
  if (tools) tail.push(`tools\n${tools}`);
  const parameters = parameterLine(body);
  if (parameters) tail.push(parameters);
  if (typeof note === 'string' && note) tail.push(note);

  let omitted = 0;
  const assemble = () => {
    const parts = [...head];
    if (omitted) parts.push(`[${omitted} earlier message${omitted === 1 ? '' : 's'} omitted]`);
    parts.push(...messages, ...tail);
    return parts.filter(Boolean).join('\n\n');
  };
  let text = assemble();
  while (text.length > MAX_REQUEST_CONTENT && messages.length > 1) {
    messages.shift();
    omitted += 1;
    text = assemble();
  }
  return clip(text);
}

/**
 * Content of a chat turn the app itself made (Strata chat, the visual browser, an agent turn): the system prompt the
 * turn sent, the history and the new message. The same shape the request body formatter produces, so the details panel
 * reads the same for both kinds of request.
 */
export function chatRequestContent({ systemPrompt = null, message = null, history = [], images = null } = {}) {
  const head = [];
  if (typeof systemPrompt === 'string' && systemPrompt.trim()) head.push(`system\n${clip(systemPrompt, MAX_BLOCK)}`);
  const messages = [];
  if (Array.isArray(history)) {
    for (const item of history) {
      const block = messageBlock(item);
      if (block) messages.push(clip(block, MAX_BLOCK));
    }
  }
  if (typeof message === 'string' && message) messages.push(`user\n${clip(message, MAX_BLOCK)}`);

  const tail = [];
  if (Array.isArray(images) && images.length) tail.push(`[${images.length} image${images.length === 1 ? '' : 's'} attached]`);

  let omitted = 0;
  const assemble = () => {
    const parts = [...head];
    if (omitted) parts.push(`[${omitted} earlier message${omitted === 1 ? '' : 's'} omitted]`);
    parts.push(...messages, ...tail);
    return parts.filter(Boolean).join('\n\n');
  };
  let text = assemble();
  while (text.length > MAX_REQUEST_CONTENT && messages.length > 1) {
    messages.shift();
    omitted += 1;
    text = assemble();
  }
  return clip(text);
}
```

**输出示例**（Anthropic `/v1/messages` 请求）：

```
system
You are Strata.

user
What is in this picture?
[image image/png]

[tool_use read_file]
{
  "path": "a.txt"
}

[tool_result]
file body

tools
read_file, write_file
max_tokens=256 · stream=true
```

---

### 4.2 `host/server/serving.mjs`

请求日志的存放处。改动 4 处：

**(a) 新增 `keptContent()` 上限保护**（第 12–16 行）

```js
/** Request content is display text from request-content.mjs; never keep anything else, and keep it small. */
function keptContent(value) {
  if (typeof value !== 'string' || !value) return null;
  return value.length > 30000 ? `${value.slice(0, 30000)}\n… (truncated)` : value;
}
```

> 这是**第二道**防线：`request-content.mjs` 已把内容压到 ≤24000，这里再兜底到 ≤30000，防止任何调用方传入超长字符串把内存日志撑爆。

**(b) `state()` 广播剔除 content**（第 67–69 行）

```js
    // Content is fetched per request when the details panel opens: repeating it in every state broadcast would make
    // each event as large as the whole log.
    requests: [...requests].reverse().map(({ content, ...entry }) => entry),
```

> 用解构 `({ content, ...entry })` 把 `content` 摘掉，**实时事件 / 轮询拿不到内容**，只有详情接口给。

**(c) `open()` 接收并保存 content**（第 164–180 行）

```js
export function open({ client, endpoint, tokensIn = null, model, instanceId, gpuIds, cancel, content = null }) {
  const entry = {
    id: uid('req'),
    at: nowIso(),
    client,
    endpoint,
    state: 'queued',
    tokensIn,
    tokensOut: null,
    durationMs: 0,
    model: model ?? 'local',
    instanceId, gpuIds,
    cancellable: typeof cancel === 'function',
    cancelRequested: false,
    usageSource: 'unavailable',
    content: keptContent(content),
  };
  // ... 其余不变
}
```

**(d) `mark()` 对 content 做上限保护 + 新增 `detail()`**（第 191–205 行）

```js
export function mark(id, patchObj) {
  const entry = requests.find((r) => r.id === id);
  if (!entry) return;
  Object.assign(entry, patchObj && Object.prototype.hasOwnProperty.call(patchObj, 'content')
    ? { ...patchObj, content: keptContent(patchObj.content) }
    : patchObj);
  emit();
  return entry;
}

/** What the details panel asks for when it opens: the request's captured content, or null when there is none. */
export function detail(id) {
  const entry = requests.find((r) => r.id === id);
  return entry ? { id: entry.id, content: entry.content ?? null } : null;
}
```

> `mark()` 之所以 special-case `content`：聊天/视觉回合是在「进入生成」时才补上内容（见 4.4），此时请求已 `open`，需要走 `mark` 写入，同样要过 `keptContent`。

---

### 4.3 `host/server/native-gateway.mjs`

`/v1/chat/completions`、`/v1/messages`、`/v1/responses` 的统一入口。改动 2 处：

**(a) 引入格式化函数**（第 5 行）

```js
import { requestContent } from './request-content.mjs';
```

**(b) `serving.open(...)` 传入 content**（第 29 行）

```js
const entry=serving.open({client:req.headers['user-agent']?.slice(0,100)??'API client',endpoint:path.slice(3),model:instance.apiModelId,instanceId:instance.id,gpuIds:instance.gpus.map(String),cancel:()=>abort.abort(),content:requestContent(body)});
```

> 这一条覆盖**所有外部 API 客户端**（curl、SDK、编辑器、其他应用）发来的请求 —— 也就是图 1 列表里那些 `deepseek-harness` 之类的客户端。

---

### 4.4 `host/server/index.mjs`

Strata **自身**发起的请求（聊天、代理、视觉浏览器）也走同一份请求日志。改动 7 处：

**(a) 引入格式化函数**（第 60 行）

```js
import { chatRequestContent } from './request-content.mjs';
```

**(b) 远程模型回合 `runRemoteTurn`**（第 728–733 行）
把原来内联拼出的 `systemPrompt / message / history` 提为局部变量，既给 `serving.open` 用，也给 `modelProviders.stream` 用，避免重复计算：

```js
const remoteSystem = ['You are Strata, a helpful assistant. ...', userRules.promptBlock()].filter(Boolean).join('\n\n');
const remoteMessage = withSkills(skillState, message, workspaceId);
const remoteHistory = historyWithSkills(skillState, history, workspaceId);
entry = serving.open({ client: 'Strata chat', endpoint: ..., model: `${connection.name} · ${model.name}`, cancel: ..., content: chatRequestContent({ systemPrompt: remoteSystem, message: remoteMessage, history: remoteHistory, images }) });
serving.mark(entry.id, { state: 'generating' });
const result = await modelProviders.stream({ selection, message: remoteMessage, history: remoteHistory, images, thinking, signal: requestSignal, systemPrompt: remoteSystem, onFrame: ... });
```

**(c) 代理回合 `runAgentTurn`**（第 781 行）

```js
const entry = instance ? serving.open({ client: 'Strata chat', endpoint: '/agent', model: instance.apiModelId, instanceId: instance.id, gpuIds: instance.gpus.map(String), cancel: () => { void agent.stop(chatId); }, content: chatRequestContent({ message, history: Array.isArray(body.history) ? body.history : [] }) }) : null;
```

**(d) 本地模型回合 `runTurn`（native 分支）**（第 839 行）

```js
const entry=serving.open({client:client??'Strata chat',endpoint:'/chat/completions',model:instance.apiModelId,instanceId:instance.id,gpuIds:instance.gpus.map(String),cancel:()=>cancel.abort(),content:chatRequestContent({systemPrompt:[SYSTEM_PROMPT,userRules.promptBlock()].filter(Boolean).join('\n\n'),message:withSkills(skillState,message,workspaceId),history:historyWithSkills(skillState,history,workspaceId),images})});
```

**(e) 本地模型回合 `runTurn`（runtime 分支）**（第 871 行）
此分支在「进入生成」时才确定最终 systemPrompt，故用 `mark` 补写 content：

```js
serving.mark(entry.id, { state: 'generating', content: chatRequestContent({ systemPrompt, message: withSkills(skillState, message, workspaceId), history: historyWithSkills(skillState, history, workspaceId), images }) });
```

**(f) 视觉浏览器回合**（第 2800 行）

```js
if (servingEntry) serving.mark(servingEntry.id, { state: 'generating', content: chatRequestContent({ systemPrompt: [SYSTEM_PROMPT, userRules.promptBlock()].filter(Boolean).join('\n\n'), message: withSkills(skillState, message, workspaceId), history: historyWithSkills(skillState, Array.isArray(body.history) ? body.history : [], workspaceId), images }) });
```

**(g) 新增详情接口 + 静态资源缓存策略**

详情接口（第 2030–2039 行，紧跟在 `cancel` 路由后）：

```js
  const cancelMatch = /^\/api\/serving\/requests\/([^/]+)\/cancel$/.exec(path);
  if (cancelMatch && method === 'POST') return json(res, 200, serving.cancel(cancelMatch[1]));
  // The request details panel asks for the content only when it opens; state broadcasts leave it out.
  const requestMatch = /^\/api\/serving\/requests\/([^/]+)$/.exec(path);
  if (requestMatch && method === 'GET') {
    // Prompts can hold private text, so the content is only for this computer's own window, even when the host also
    // listens on the local network for the inference API.
    const remote = String(req.socket?.remoteAddress ?? '');
    if (!/^(?:127\.\d{1,3}\.\d{1,3}\.\d{1,3}|::1|::ffff:127\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.test(remote)) return error(res, 403, 'Open the local Strata app to use host controls.');
    const entry = serving.detail(requestMatch[1]);
    if (!entry) return error(res, 404, 'This request is no longer retained.');
    return json(res, 200, entry);
  }
```

静态资源缓存（第 3085 行附近，`staticFile`）：

```js
  // Scripts and styles are re-read at every launch: an in-place UI fix (or an update that keeps the built file names)
  // must not be masked by a stale WebView cache.
  const headers={'content-type':type,'cache-control':file.endsWith('index.html')||/\.(?:js|css)$/i.test(file)?'no-store':'public, max-age=3600','accept-ranges':'bytes'};
```

> 原逻辑只有 `index.html` 是 `no-store`，js/css 是 `max-age=3600`。因为本次是**就地修改已构建 chunk**（文件名不变），若 WebView 缓存了旧 js/css，改动不会生效。故把 `.js/.css` 也改为 `no-store`，确保每次启动都读到新文件。

---

### 4.5 前端 `host/dist/assets/Serving-BQdcVq-H.js`

「API 服务」页面的已构建 chunk。改动 3 处（均为最小插入）：

**(a) 新增状态** —— 在现有 `useState` 声明末尾追加一个 `Qc`（内容字符串 / `undefined` 加载中 / `null` 无内容）：

```js
// 改动前
[R,a]=l.useState(""),[i,he]=l.useState(!1),[v,f]=l.useState("");
// 改动后
[R,a]=l.useState(""),[i,he]=l.useState(!1),[v,f]=l.useState(""),[Qc,Zc]=l.useState(void 0);
```

**(b) 新增拉取副作用** —— 详情弹窗打开（`B` 变为某请求 id）时，按 id 取内容；关闭时复位：

```js
const d=t?.requests.find(n=>n.id===B),ie=l.useRef(null),re=l.useRef(null);
l.useEffect(()=>{
  if(B===null){Zc(void 0);return}
  let n=!0;Zc(void 0);
  we.get(`/api/serving/requests/${encodeURIComponent(B)}`)
    .then(y=>{if(!n)return;const de=typeof y?.content==="string"?y.content:"";Zc(de||null)})
    .catch(()=>{n&&Zc(null)});
  return()=>{n=!1}
},[B]);
if(l.useEffect(()=>{d?.id===ie.current&&d?.cancellable===!1&&re.current&&(re.current.focus(),ie.current=null)},[d?.id,d?.cancellable]),!t)return ...
```

> `we` 是该 chunk 里已有的 HTTP GET 封装（与 `Serving` 页其它请求同一客户端）。`encodeURIComponent(B)` 防止 id 里的特殊字符破坏路径。

**(c) 详情表单新增「请求内容」行** —— 插在「记录的时长」之后、错误提示之前：

```js
e.jsxs("div",{className:"request-content-row",children:[
  e.jsx("dt",{children:s("Request content")}),
  e.jsx("dd",{children:
    Qc===void 0
      ? e.jsx("span",{className:"muted",children:s("Loading…")})
      : typeof Qc==="string"&&Qc
        ? e.jsx("pre",{className:"request-content",children:Qc})
        : e.jsx("span",{className:"muted",children:s("No request content was recorded for this request.")})
  })
]})
```

**(d) 更新底部提示文案**（原来那句「不保留提示词内容…」已不再准确）：

```js
// 改动前
e.jsx("p",{className:"small muted",children:s("Prompt content and historical queue position are not retained. This view updates while the request runs.")}),
// 改动后
e.jsx("p",{className:"small muted",children:s("Request content is kept as text in this request log; images and other binary data appear as placeholders. This view updates while the request runs.")}),
```

---

### 4.6 前端样式 `host/dist/assets/index-j1CNws3I.css`

在文件末尾追加 3 条规则：

```css
.summary-list>div.request-content-row{flex-direction:column;align-items:stretch;gap:8px}
.summary-list>div.request-content-row dd{text-align:left;font-weight:400;min-width:0}
.request-content{margin:0;padding:12px 14px;border:1px solid var(--st-line);border-radius:12px;background:var(--st-surface-2);color:var(--st-ink-soft);font-family:var(--st-font-mono);font-size:12px;line-height:1.55;white-space:pre-wrap;overflow-wrap:anywhere;max-height:280px;overflow:auto;overscroll-behavior:contain}
```

> - 第一行：让这一行**纵向**排（标签在上、内容块在下），不再像其它行那样左右分栏 —— 因为正文可能很长。
> - 第二行：内容左对齐、取消加粗、`min-width:0` 防止 flex 子项撑破容器。
> - 第三行：等宽字体、保留换行（`pre-wrap`）、长词换行、**最高 280px 可滚动**，避免超长正文把弹窗撑得无限高。`overscroll-behavior:contain` 防止滚动到底时带动整个弹窗滚动。

---

### 4.7 文案 `catalog-en` / `catalog-zh`

Strata 的 i18n 用「英文原文当 key、各语言 catalog 把英文映射到译文」的机制（见 `index-4TWchkAf.js` 里的 `Ph` 反向表与 `d()` 函数）。本次新增 3 个键，挂在 `tr`（serving/请求相关）分组下：

| 键 | 英文（`catalog-en`） | 中文（`catalog-zh`） |
|----|----------------------|----------------------|
| `tr39` | `Request content` | `请求内容` |
| `tr40` | `Request content is kept as text in this request log; images and other binary data appear as placeholders. This view updates while the request runs.` | `请求内容以文本形式保留在此请求日志中，图片等二进制内容以占位符显示。请求运行时，此视图会持续更新。` |
| `tr41` | `No request content was recorded for this request.` | `未记录此请求的内容。` |

**插入位置**（紧跟 `tr38` 之后、`hg01` 之前）：

```js
// catalog-en-D0y9xok5.js
...,tr37:Kus,tr38:Vus,tr39:"Request content",tr40:"Request content is kept as text in this request log; images and other binary data appear as placeholders. This view updates while the request runs.",tr41:"No request content was recorded for this request.",hg01:Hus,...

// catalog-zh-C64Q2Xpe.js
...,tr37:d0s,tr38:f0s,tr39:"请求内容",tr40:"请求内容以文本形式保留在此请求日志中，图片等二进制内容以占位符显示。请求运行时，此视图会持续更新。",tr41:"未记录此请求的内容。",hg01:U0s,...
```

> 其余 8 种语言（ja/de/fr/es/ru/pt/ko/he）**未**新增这 3 个键。i18n 的 `d()` 在找不到译文时会**回退到英文原文**，所以这些界面会显示英文，不会报错或显示空白。如需补全，可后续按同样方式在各 catalog 的 `tr38` 后插入对应键值。

---

## 5. 安全与隐私考量

1. **详情接口仅回环可读**：`GET /api/serving/requests/:id` 校验 `req.socket.remoteAddress` 必须是 `127.*` / `::1`。即使宿主同时通过局域网共享（`local-share`）或 Cloudflare 隧道对外服务，**其它设备也读不到提示词内容**，只有本机 Strata 窗口能读。
2. **二进制不落内存**：`partText()` 对 `image / input_image / image_url` 只输出 `[image <media_type>]` 占位符，**绝不**把 base64 数据拷进字符串、也不发给窗口。一次带图请求的代价是一个占位符，而非几 MB。
3. **内容只存内存、随日志淘汰**：`content` 存在 `serving.mjs` 的内存数组 `requests[]` 里，**不写盘**。日志上限 `MAX_REQUESTS = 60`，超出会淘汰最旧的已完成请求，内容随之释放。
4. **双重长度上限**：`request-content.mjs` 压到 ≤24000，`keptContent()` 再兜底 ≤30000，防止任何路径把超长文本塞进日志。
5. **不改变鉴权模型**：详情接口走的是宿主自身的 `/api` 守卫（`request-guard.mjs`）之外的**额外回环检查**；它不暴露 API key，也不触发任何模型操作。

---

## 6. 长度与截断策略

| 层级 | 常量 | 值 | 作用 |
|------|------|----|------|
| 单块（系统提示词 / 单条消息） | `MAX_BLOCK` | 6000 字符 | 单条过长即裁剪，保证后续消息仍可读。 |
| 整条请求正文 | `MAX_REQUEST_CONTENT` | 24000 字符 | 超出时**优先丢弃最旧的消息**，并标注 `[N earlier messages omitted]`。 |
| 日志存储兜底 | `keptContent` | 30000 字符 | 任何调用方传入超长内容时的最后防线，截断并加 `… (truncated)`。 |

**丢弃策略**：当正文超过 `MAX_REQUEST_CONTENT` 时，从**最旧**的消息开始丢弃（`messages.shift()`），直到装得下或只剩 1 条。理由：用户点开详情通常是想看**最新一轮**请求发了什么，最旧的上下文相对次要。被丢弃的数量会以 `[N earlier message(s) omitted]` 明示，不静默吞掉。

---

## 7. 验证记录

> 工作区无 git、无前端源码工程，故验证以「语法检查 + 隔离沙箱端到端」为主。所有临时测试文件已在验证后删除，未污染安装目录。

**(1) 语法检查** —— 全部通过（`node --check`）：

```
ok host/server/request-content.mjs
ok host/server/serving.mjs
ok host/server/native-gateway.mjs
ok host/server/index.mjs
ok host/dist/assets/Serving-BQdcVq-H.js
ok host/dist/assets/catalog-en-D0y9xok5.js
ok host/dist/assets/catalog-zh-C64Q2Xpe.js
```

**(2) 格式化函数单测**（`requestContent` / `chatRequestContent`）：

- Anthropic `/v1/messages`：system、文本、`[image image/png]` 占位、`tool_use`、`tool_result`、tools 列表、`max_tokens`/`stream` 参数 —— 全部正确，且 base64 `aGVsbG8=` **未**出现在输出中。
- OpenAI Chat Completions：`tool_calls`、`tool` 回复、`image_url` 占位、`temperature` 参数 —— 正确，`AAAA` 未出现。
- Responses：`instructions` + 字符串/数组 `input` —— 正确。
- 聊天回合：system / history / message / `[N images attached]` —— 正确。
- 截断：20 万字符 system 被裁剪且保留后续消息；40 条长消息的会话**丢弃最旧、保留最新**，并出现 `earlier messages omitted`。
- 边界：`requestContent(null)`、`chatRequestContent({})` 返回空串。

**(3) `serving` 日志单测**（隔离 `STRATA_HOME` 沙箱）：

- `open({content})` 后 `detail(id).content` 正确。
- `state().requests` 里**不含** `content` 键（广播瘦身生效）。
- `mark({content: 35000 字符})` 被 `keptContent` 截到 ≤30014 且以 `(truncated)` 结尾。
- `mark({content: null})` 后 `detail` 返回 `null`。
- `detail('req_missing')` 返回 `null`。

**(4) 网关单测**（`nativeGateway` + mock serving/fetcher）：

- `/v1/messages` 请求经网关后，`serving.open` 收到的 `content` 含 `system\nYou are Strata.`、`user\nHello`、`max_tokens=64`。

**(5) 端到端（隔离沙箱 + 模拟引擎）**：

```
STRATA_SANDBOX=1  STRATA_HOME=…\.dsh-test\app\home  STRATA_PORT=18791 …
node server/index.mjs --dist dist
```

- 安装并加载模拟模型 `qwen38-q2_k`（CPU only）。
- `POST /v1/chat/completions`（带 system + user 消息）→ 200，正常返回。
- `GET /api/serving` → 列表里**无** `content` 键。
- `GET /api/serving/requests/<id>` → 返回：

  ```
  system
  You are Strata, a local inference assistant running entirely on this computer.
  ...
  system
  You are a test assistant.

  user
  Latest-code request-detail test.
  ```

- `GET /api/serving/requests/req_missing` → **404**。
- 验证后已 `kill` 沙箱进程并删除 `.dsh-test` 临时目录；确认 `data\.strata\data\state.json` 与运行日志**未被改动**（时间戳保持 2026-12-07 00:54 / 13:53）。

**(6) 未能完成**：浏览器 UI 截图。本会话沙箱下无头 Edge `spawn EPERM`（具名管道/进程派生受限），无法起 Playwright 截图。前端改动已通过「语法检查 + 与现有 chunk 结构一致性 + CSS 规则」静态验证；建议用户在真机上按第 8 节生效方式目视确认。

---

## 8. 生效方式与注意事项

1. **必须完全退出 Strata 再重新启动**（包括系统托盘里的后台进程）。
   - 仅刷新页面**不够**：宿主服务端（`index.mjs` / `serving.mjs` / `native-gateway.mjs`）的路由与缓存策略也改了，需要进程重载。
   - 本次已把 `.js/.css` 改为 `no-store`，重启后 WebView 会读到新文件，无需手动清缓存。
2. **只有重启后新产生的请求才会带内容**。请求日志本就在内存中，重启即清空，旧请求（改动前产生的）没有内容，点开会显示「未记录此请求的内容。」。
3. **中文界面**：详情弹窗会显示「请求内容」及中文说明；**其它语言**界面该字段显示英文（i18n 回退），功能不受影响。
4. **隐私**：内容只在本机内存，详情接口仅回环可读；不写盘、不随事件广播外发。

---

## 9. 回滚方法

本工作区无 git，回滚即**逆向还原**上述 8 个文件。最稳妥的做法是用改动前的备份覆盖；若无备份，可按以下顺序手动还原：

1. **前端 chunk**（`Serving-BQdcVq-H.js`）：
   - 删除 `[Qc,Zc]=l.useState(void 0)` 中的 `,Qc,Zc]=l.useState(void 0)` 部分，恢复为 `[v,f]=l.useState("");`。
   - 删除新增的 `l.useEffect(()=>{if(B===null){...}},[B]);` 整段。
   - 删除详情表单里 `e.jsxs("div",{className:"request-content-row",...})` 整段。
   - 把底部提示文案改回 `s("Prompt content and historical queue position are not retained. This view updates while the request runs.")`。
2. **CSS**（`index-j1CNws3I.css`）：删除末尾追加的 3 行 `.request-content*` 规则。
3. **catalog**：删除 `tr39 / tr40 / tr41` 三对键值（en 与 zh 各一处）。
4. **`serving.mjs`**：删除 `keptContent()`；`state()` 的 `requests` 改回 `requests: [...requests].reverse()`；`open()` 去掉 `content` 参数与字段；`mark()` 改回 `Object.assign(entry, patchObj)`；删除 `detail()`。
5. **`native-gateway.mjs`**：删除 `import { requestContent } ...` 与 `open(...)` 里的 `content:requestContent(body)`。
6. **`index.mjs`**：删除 `import { chatRequestContent } ...`；5 处 `content:` / `mark(..., {content})` 还原；删除 `GET /api/serving/requests/:id` 路由；`staticFile` 的 `cache-control` 改回 `file.endsWith('index.html')?'no-store':'public, max-age=3600'`。
7. **删除** `host/server/request-content.mjs`。

> 建议：若后续要长期维护，最好把前端改动同步回**前端源码工程**（本工作区只有构建产物），否则下次 `vite build` 会覆盖掉对 chunk 的直接修改。

---

*文档生成于 2026-12-07，对应 Strata v0.2.28 / Engine 0.1.73 的本次 UI 改动。*