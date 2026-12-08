# Strata 修复记录：新聊天选择 Swift 1.5 IQ2_XS 时提示「没有输入」(400 No user query found in messages)

日期：2026-12-07（Asia/Shanghai）
工作区：`D:\Program\Strata-windows`
修改的文件（唯一）：[control/serve/server.py](<D:\Program\Strata-windows\control\serve\server.py>)
安装版本 commit：`e654c31512de7dce66cd767c210ffb28d8e26fb9`（见 [control/COMMIT](<D:\Program\Strata-windows\control\COMMIT>)）

---

## 1. 症状

- 在「新聊天」开始时，输入了文字，发送后立刻报错，说没有输入。
- 只在加载 **Swift 1.5 IQ2_XS**（模型 id `swift-1.5-iq2_xs`，别名 `swift-iq2_xs`）时出现；其它模型正常。
- 只在**新聊天的第一轮**出现；同一聊天里后续轮次正常。
- 服务日志里的原文：

```
[strata] 400 invalid request: No user query found in messages.
```

在 `data\Local-Strata\runtime\app-1.server.log` 中共出现 **23 次**（例如第 89833、89874–89878、91218、91324–91327、91521、91664、91920、92343、92428 行）。

---

## 2. 根因（完整思路）

### 2.1 新聊天第一轮会带上「共享前缀固定」字段

带工具的 agent 首轮请求由 `host/server/agent/llm-shape.mjs` 的 `shapeBody()` 塑形（第 176–185 行）：

```js
// Pin the shared system + tool-schema prefix on Turn 1 of an agent session so every new chat and subagent reuses the ~10.8K root checkpoint.
if (nativeAgent && !isHy4 && !isInkling && !isLing && out.strata_prefix === undefined
    && Array.isArray(out.tools) && out.tools.length > 0
    && Array.isArray(out.messages) && out.messages.length >= 2
    && !out.messages.some(m => m?.role === 'assistant' || m?.role === 'tool')
    && !hasImagePart(out.messages)) {
  const lead = leadingInstructionCount(out.messages);   // 开头的 system / developer 条数
  if (lead > 0 && lead < out.messages.length) out.strata_prefix = { messages: lead };
}
```

- `nativeAgent` 的判定：`/^strata-local(?:-|~|$)/.test(key)`（`llm-shape.mjs:291`）——本机模型（`strata-local` 路由）才塑形。
- 首轮消息通常是 `[system(系统提示), user(你的话)]`，`lead = 1`，于是请求里带上 `strata_prefix: { messages: 1 }`。
- 这个字段是**纯优化**：告诉引擎「前 N 个 token 是共享只读前缀，把检查点钉在那里」，让每个新聊天/子代理复用同一份系统提示+工具定义。

### 2.2 服务端为了算前缀长度，会「单独渲染前 K 条消息」

`control/serve/server.py` 的 `Service.prepare()`（第 6227–6228 行）把该字段交给 `resolve_prefix()`，`resolve_prefix()` 里的 `head_ids()`（第 6281 行起）会渲染 `messages[:k]`：

```python
def head_ids(msgs):
    """The ids the rendered `msgs` start with (a message's trailing marker cut at PREFIX_END when it is there)."""
    ...
    text = self.template.render(marked, tools=marked_tools, **kw)
    ...
```

`resolve_prefix()` 的文档字符串明确承诺：**前缀标记不了就跳过，请求绝不因前缀被拒绝**（`server.py:6256-6259`）：

> Returns {"tokens": N} ... **or {} when the prefix cannot be marked (said in the log: the request is never refused for it).**

### 2.3 Swift 1.5 IQ2_XS 的模板拒绝「没有 user 消息」的对话

`E:\Model\Strata-models\packs\swift-iq2_xs\tokenizer\chat_template.jinja`（第 88–101 行，Qwen3.8 系模板）：

```jinja
{%- set ns = namespace(multi_step_tool=true, last_query_index=messages|length - 1) %}
{%- for message in messages[::-1] %}
    {%- if ns.multi_step_tool and message.role == "user" %}
        {%- set content = render_content(message.content, false)|trim %}
        {%- if not(content.startswith('<tool_response>') and content.endswith('</tool_response>')) %}
            {%- set ns.multi_step_tool = false %}
            {%- set ns.last_query_index = index %}
        {%- endif %}
    {%- endif %}
{%- endfor %}
{%- if ns.multi_step_tool %}
    {{- raise_exception('No user query found in messages.') }}
{%- endif %}
```

只渲染 `messages[:1]`（只有 system）时，循环里找不到任何 user 消息，`multi_step_tool` 保持 true → `raise_exception('No user query found in messages.')`。

`raise_exception` 在 `control/serve/frontend.py`（第 46–48、55–56 行）抛出的是：

```python
class TemplateRequestError(jinja2.exceptions.TemplateError, ValueError):
    """The template refused the request's messages (e.g. "No user query found in messages.") ..."""
```

它是 `ValueError` 的子类。

### 2.4 异常被当成非法请求，请求在真正发送前就死了

`head_ids()` 没有捕获异常，`TemplateRequestError` 一路从 `resolve_prefix()` 抛到 HTTP 处理循环的通用捕获（`server.py:8484-8489`）：

```python
except ValueError as e:
    print(f"[strata] 400 invalid request: {e}", flush=True)
    ...
    self._json(400, {"error": {"type": "invalid_request_error", "message": str(e)}})
```

于是模型**从未开始读取 prompt**（日志里连「reading the prompt」都没有），前端拿到 400 并显示为「没有输入」。你的文字其实是发出去的，只是被前缀估算的副产物拒绝掉了。

### 2.5 为什么「只有这个模型、只有新聊天」

- 只有 **Swift（Qwen3.8 Flash Next）系模板**会对「只有 system 的对话」抛错。Qwen4-35B-A3B、Hy4-Flash、Inkling-2-Mini、Ling-3.2-Air 的模板能渲染 system-only 前缀，所以它们的 `strata_prefix` 计算正常，不出问题。
- 前缀固定只在 **Turn 1** 设置（`llm-shape.mjs` 要求消息里不能有 assistant/tool），第二轮起条件不成立，因此只在**新聊天开始**时出现。
- 只有走 `strata-local*` 路由（本机模型）才塑形，所以云端模型连接不受影响。

### 2.6 修复原则

前缀 token 数只是**一次估算**。估算失败必须退化为「不固定前缀」（返回 `{}`、日志说明），绝不能拒绝请求——这正是 `resolve_prefix` 既有文档承诺的行为。因此把异常挡在 `head_ids()` 内部，并在两个使用点显式跳过。

代价：Swift 模型首轮的「前缀 pin」优化失效（少一个 `pin=` 引擎键），但 prompt 缓存/命中照常工作（日志中的 `expert cache …% hit` 不受影响）。这是正确性优先的选择。

---

## 3. 实际改动（全部改动，含逐字原文）

### 3.1 `control/serve/server.py` — `resolve_prefix()` 内的 `head_ids()`

**改前（原文，供回滚）：**

```python
        def head_ids(msgs):
            """The ids the rendered `msgs` start with (a message's trailing marker cut at PREFIX_END when it is there)."""
            marked, marked_tools, changed = mark_think_literals(msgs, tools, self.literals)
            effort = kwargs.get("reasoning_effort")
            off = not thinking_enabled(kwargs)                # render_prompt's rule for #458's effort_end
            kw = ({k: v for k, v in kwargs.items() if k not in ("reasoning_effort", "enable_thinking")}
                  if self.effort_end and (self.inkling or off or effort not in (None, "", "xhigh", "high")) else dict(kwargs))   # #7241: Inkling's history is always at the constant level
            kw["add_generation_prompt"] = False
            if self.inkling:
                marked = inkling_dialect.prepare_messages(marked)
                kw = inkling_dialect.template_kwargs(kw)
            elif self.family == "qwen4":                      # (the template itself raises on medium / max and on a conflicting pair: render_prompt's rule)
                kw = qwen4_dialect.template_kwargs(kw)
            text = self.template.render(marked, tools=marked_tools, **kw)
            cut = text.find(self.PREFIX_END)
            if cut >= 0:
                text = text[:cut]
            if changed:
                text, plain = unmark_think_literals(text, self.literals)
                return self.tok.encode(text, parse_special=True, plain=plain)
            return self.tok.encode(text, parse_special=True)
```

**改后（当前文件第 6281–6309 行）：**

```python
        def head_ids(msgs):
            """The ids the rendered `msgs` start with (a message's trailing marker cut at PREFIX_END when it is there).

            None when the template refuses these messages on their own: a head of leading system turns is not a
            conversation some templates render (Qwen3.8's raises "No user query found in messages." for a prompt
            without a user turn), and this call is only a guess at where the prefix ends - the request itself is
            rendered whole below and stays valid.  The prefix is then skipped; it never refuses the request."""
            try:
                marked, marked_tools, changed = mark_think_literals(msgs, tools, self.literals)
                effort = kwargs.get("reasoning_effort")
                off = not thinking_enabled(kwargs)            # render_prompt's rule for #458's effort_end
                kw = ({k: v for k, v in kwargs.items() if k not in ("reasoning_effort", "enable_thinking")}
                      if self.effort_end and (self.inkling or off or effort not in (None, "", "xhigh", "high")) else dict(kwargs))   # #7241: Inkling's history is always at the constant level
                kw["add_generation_prompt"] = False
                if self.inkling:
                    marked = inkling_dialect.prepare_messages(marked)
                    kw = inkling_dialect.template_kwargs(kw)
                elif self.family == "qwen4":                  # (the template itself raises on medium / max and on a conflicting pair: render_prompt's rule)
                    kw = qwen4_dialect.template_kwargs(kw)
                text = self.template.render(marked, tools=marked_tools, **kw)
            except Exception:      # noqa: BLE001 - the template declined this head (TemplateRequestError: "No user query
                return None        # found in messages." for a system-only head; any template error on a truncated head).
            cut = text.find(self.PREFIX_END)
            if cut >= 0:
                text = text[:cut]
            if changed:
                text, plain = unmark_think_literals(text, self.literals)
                return self.tok.encode(text, parse_special=True, plain=plain)
            return self.tok.encode(text, parse_special=True)
```

要点：
- 渲染与前置准备整体包进 `try`，异常时返回 `None`；
- 用 `except Exception`（含 `noqa: BLE001`），因为模板在**被截断的 head** 上可能以任意方式失败（`TemplateRequestError` 是 `ValueError` 子类，其它模板/自定义模板可能抛其它异常）；这样不会把「前缀估算」变成请求校验。

### 3.2 `control/serve/server.py` — `resolve_prefix()` 两个调用点

**改前（原文，供回滚）：**

```python
            head = head_ids(messages[:k])
            n = lcp(head, ids)
        else:
            i, chars = spec["message"], spec["chars"]
            text = messages[i].get("content") if 0 <= i < len(messages) else None
            if not isinstance(text, str) or chars > len(text):
                print(f"[strata] strata_prefix ignored: message {i} has no text of {chars} characters", flush=True)
                return {}
            cut = messages[:i] + [{**messages[i], "content": text[:chars] + self.PREFIX_END}]
            head = head_ids(cut)
            n = lcp(head, ids)
```

**改后（当前文件第 6311–6342 行）：**

```python
        if "tokens" in spec:
            n = spec["tokens"]
        elif "messages" in spec:
            k = spec["messages"]
            if k >= len(messages):
                print(f"[strata] strata_prefix.messages={k} ignored: the request has {len(messages)} message(s) and the "
                      "prefix must leave at least the last one", flush=True)
                return {}
            head = head_ids(messages[:k])
            if head is None:
                print(f"[strata] strata_prefix {what} ignored: the model's chat template does not render the first "
                      f"{k} message(s) on their own (it wants a user query there)", flush=True)
                return {}
            n = lcp(head, ids)
        else:
            i, chars = spec["message"], spec["chars"]
            text = messages[i].get("content") if 0 <= i < len(messages) else None
            if not isinstance(text, str) or chars > len(text):
                print(f"[strata] strata_prefix ignored: message {i} has no text of {chars} characters", flush=True)
                return {}
            cut = messages[:i] + [{**messages[i], "content": text[:chars] + self.PREFIX_END}]
            head = head_ids(cut)
            if head is None:
                print(f"[strata] strata_prefix {what} ignored: the model's chat template does not render that head "
                      "on its own (it wants a user query there)", flush=True)
                return {}
            n = lcp(head, ids)
        if n < 1 or n >= len(ids) - 1:
            print(f"[strata] strata_prefix {what} ignored: it leaves no usable prefix of the {len(ids)}-token prompt "
                  f"(common start {n})", flush=True)
            return {}
        return {"tokens": n}
```

要点：
- `{"messages": K}` 与 `{"message": I, "chars": N}` 两种写法都覆盖了（后者是「一条消息前 N 个字符」形式，同样会渲染被截断的 head，同样会抛错）；
- 沿用文件既有风格：说明写在 `print(...)` 日志里、返回 `{}`（跳过前缀），与「prefix must leave at least the last one」「it leaves no usable prefix」两条既有分支一致；
- `{"tokens": N}` 分支不需要渲染，保持不变。

### 3.3 unified diff（便于在其它安装上重放）

```diff
--- a/control/serve/server.py
+++ b/control/serve/server.py
@@ def head_ids(msgs):
-            """The ids the rendered `msgs` start with (a message's trailing marker cut at PREFIX_END when it is there)."""
-            marked, marked_tools, changed = mark_think_literals(msgs, tools, self.literals)
-            effort = kwargs.get("reasoning_effort")
-            off = not thinking_enabled(kwargs)                # render_prompt's rule for #458's effort_end
-            kw = ({k: v for k, v in kwargs.items() if k not in ("reasoning_effort", "enable_thinking")}
-                  if self.effort_end and (self.inkling or off or effort not in (None, "", "xhigh", "high")) else dict(kwargs))   # #7241
-            kw["add_generation_prompt"] = False
-            if self.inkling:
-                marked = inkling_dialect.prepare_messages(marked)
-                kw = inkling_dialect.template_kwargs(kw)
-            elif self.family == "qwen4":                      # (the template itself raises on medium / max and on a conflicting pair)
-                kw = qwen4_dialect.template_kwargs(kw)
-            text = self.template.render(marked, tools=marked_tools, **kw)
+            """The ids the rendered `msgs` start with (a message's trailing marker cut at PREFIX_END when it is there).
+
+            None when the template refuses these messages on their own: a head of leading system turns is not a
+            conversation some templates render (Qwen3.8's raises "No user query found in messages." for a prompt
+            without a user turn), and this call is only a guess at where the prefix ends - the request itself is
+            rendered whole below and stays valid.  The prefix is then skipped; it never refuses the request."""
+            try:
+                marked, marked_tools, changed = mark_think_literals(msgs, tools, self.literals)
+                effort = kwargs.get("reasoning_effort")
+                off = not thinking_enabled(kwargs)            # render_prompt's rule for #458's effort_end
+                kw = ({k: v for k, v in kwargs.items() if k not in ("reasoning_effort", "enable_thinking")}
+                      if self.effort_end and (self.inkling or off or effort not in (None, "", "xhigh", "high")) else dict(kwargs))   # #7241
+                kw["add_generation_prompt"] = False
+                if self.inkling:
+                    marked = inkling_dialect.prepare_messages(marked)
+                    kw = inkling_dialect.template_kwargs(kw)
+                elif self.family == "qwen4":                  # (the template itself raises on medium / max and on a conflicting pair)
+                    kw = qwen4_dialect.template_kwargs(kw)
+                text = self.template.render(marked, tools=marked_tools, **kw)
+            except Exception:      # noqa: BLE001 - the template declined this head
+                return None
             cut = text.find(self.PREFIX_END)
             if cut >= 0:
                 text = text[:cut]
             if changed:
                 text, plain = unmark_think_literals(text, self.literals)
                 return self.tok.encode(text, parse_special=True, plain=plain)
             return self.tok.encode(text, parse_special=True)
@@ resolve_prefix, messages=K 与 message/chars 分支
             head = head_ids(messages[:k])
+            if head is None:
+                print(f"[strata] strata_prefix {what} ignored: the model's chat template does not render the first "
+                      f"{k} message(s) on their own (it wants a user query there)", flush=True)
+                return {}
             n = lcp(head, ids)
@@
             head = head_ids(cut)
+            if head is None:
+                print(f"[strata] strata_prefix {what} ignored: the model's chat template does not render that head "
+                      "on its own (it wants a user query there)", flush=True)
+                return {}
             n = lcp(head, ids)
```

### 3.4 其它文件

没有改动任何其它源码文件。过程中创建的临时验证脚本 `D:\Program\Strata-windows\_tmp_check_prefix.py` 已在验证结束后删除（脚本内容记录在 §5，可随时重建）。

---

## 4. 相关文件与关键位置（定位地图）

| 作用 | 文件 | 行 |
|---|---|---|
| 首轮设置 `strata_prefix` | [host/server/agent/llm-shape.mjs](<D:\Program\Strata-windows\host\server\agent\llm-shape.mjs>) | 176–185（`shapeBody`）、119–126（`leadingInstructionCount`）、291（`nativeAgent` 判定） |
| 本机路由名 `strata-local` | [host/server/agent/profile.mjs](<D:\Program\Strata-windows\host\server\agent\profile.mjs>) | 301、368、372 |
| 聊天/代理转发前缀 | [host/server/agent/plugins/strata-context.mjs](<D:\Program\Strata-windows\host\server\agent\plugins\strata-context.mjs>) | 25–26 |
| 请求→模板消息、`chat_template_kwargs` | [control/serve/frontend.py](<D:\Program\Strata-windows\control\serve\frontend.py>) | 46–48（`TemplateRequestError`）、51–94（`ChatTemplate.render`）、742–793（`openai_to_messages`） |
| 前缀解析与调用 | [control/serve/server.py](<D:\Program\Strata-windows\control\serve\server.py>) | 6227–6241（prepare 调用）、6251–6342（`resolve_prefix` + `head_ids`）、1667–1673（引擎 `pin=` 键） |
| 400 输出 | [control/serve/server.py](<D:\Program\Strata-windows\control\serve\server.py>) | 8484–8489（`except ValueError` → 400） |
| 出问题的模板 | `E:\Model\Strata-models\packs\swift-iq2_xs\tokenizer\chat_template.jinja` | 88–101 |
| 该模型的运行配置 | `D:\Program\Strata-windows\data\.strata\data\native-instances\49246560-a6a5-43ea-be7a-c0f279aeb64c.json` | `model_name: swift-1.5-iq2_xs`、`port: 18500`、`aliases: ["swift-iq2_xs"]` |

显示名对照：`swift-` 前缀 → “Swift”（`host/dist/assets/EngineWarning-*.js` 的前缀表），故 UI 里的 “Swift 1.5 IQ2_XS” 就是 `swift-1.5-iq2_xs`。

---

## 5. 验证（可重放的回归脚本）

保存为 `D:\Program\Strata-windows\_check_prefix.py`，用随附 Python 运行：
`& 'D:\Program\Strata-windows\control\python\python.exe' 'D:\Program\Strata-windows\_check_prefix.py'`

```python
import sys
from types import SimpleNamespace

sys.path.insert(0, r"D:\Program\Strata-windows\control")
from serve import frontend
from serve.frontend import ChatTemplate
from serve import server as srv

Service = srv.Service


class FakeTok:
    def encode(self, text, parse_special=True, plain=None):
        return [ord(c) for c in text]


def make_service(template_path):
    return SimpleNamespace(
        template=ChatTemplate(template_path),
        literals=dict(frontend.LITERAL_TAGS),
        effort_end=False,
        inkling=False,
        family=None,
        tok=FakeTok(),
        PREFIX_END=Service.PREFIX_END,
    )


messages = [
    {"role": "system", "content": "You are Strata."},
    {"role": "user", "content": "你好"},
]
tools = [{"name": "read_file", "description": "Read", "parameters": {"type": "object", "properties": {}}}]
kwargs = {"enable_thinking": False}

swift = make_service(r"E:\Model\Strata-models\packs\swift-iq2_xs\tokenizer\chat_template.jinja")
full = swift.template.render(messages, tools=tools, add_generation_prompt=True)
ids = swift.tok.encode(full)
out = Service.resolve_prefix(swift, {"messages": 1}, messages, tools, kwargs, ids)
print("swift messages=1 ->", out)
assert out == {}, out

# "message": 0, "chars": N on the system message is the same head: it must be skipped too.
out = Service.resolve_prefix(swift, {"message": 0, "chars": 5}, messages, tools, kwargs, ids)
print("swift message=0 chars=5 ->", out)
assert out == {}, out

# The whole request still renders (what the 400 used to prevent).
print("full render ok:", len(full), "chars")

# A template that does render a system-only head must still pin a prefix.
q4 = make_service(r"E:\Model\Strata-models\packs\qwen4-35b-a3b-ud-q4_k_xl\tokenizer\chat_template.jinja")
q4full = q4.template.render(messages, tools=tools, add_generation_prompt=True)
q4ids = q4.tok.encode(q4full)
print("qwen4 messages=1 ->", Service.resolve_prefix(q4, {"messages": 1}, messages, tools, kwargs, q4ids))
print("ALL OK")
```

实测输出（修复后）：

```
[strata] strata_prefix messages=1 ignored: the model's chat template does not render the first 1 message(s) on their own (it wants a user query there)
swift messages=1 -> {}
[strata] strata_prefix message=0,chars=5 ignored: the model's chat template does not render that head on its own (it wants a user query there)
swift message=0 chars=5 -> {}
full render ok: 1300 chars
qwen4 messages=1 -> {'tokens': 46}
ALL OK
```

修复前对同一模板做的最小探针（证明是模板主动拒绝「只有 system」）：

```
system only: RAISED TemplateRequestError: No user query found in messages.
system+user: OK (1270 chars)
```

补充说明：`python -m py_compile` 因 `__pycache__` 目录写入权限被拒（`[Errno 13] Permission denied`）而没有产出 `.pyc`；源码可导入并执行已由上面的运行直接证明。

---

## 6. 生效方式与注意事项

1. **重启 Strata 才生效**：`server.py` 由 Python 推理服务进程加载，必须完全退出并重新启动（不是刷新网页）。
2. **如何确认在生效**：新聊天第一轮的服务日志会出现
   `[strata] strata_prefix messages=1 ignored: the model's chat template does not render the first 1 message(s) on their own ...`
   这表示前缀固定被跳过、请求正常发送。
3. **升级会覆盖本补丁**：本文件在安装目录里，Strata 升级（`control` 目录、`control/COMMIT`）可能重新写入 `server.py`。若症状复现，重放 §3.3 的 diff 即可。
4. **性能影响很小**：Swift 模型首轮失去一次「前缀 pin」优化；后续轮次与常规 prompt 缓存（日志里的 `expert cache …% hit`）不受影响。
5. **未改动的行为**：`{"tokens": N}` 形式、Inkling 的 `STRATA_INKLING_SHARED_PREFIX` 自动前缀与 chunk 对齐、Qwen4/Ling/Hy4 的跳过列表，全部保持原样。
6. **本会话对文件系统的副作用（需要记录）**：为写入该目录，用官方诊断脚本对 `D:\Program\Strata-windows` 做了一次 Windows 文件权限修复——给当前用户补加「完全控制」权限项，未改动文件内容与所有者。回滚命令（按顺序，只此一条）：
   ```
   pwsh -NoProfile -File 'C:\Users\gongx\AppData\Local\Temp\dsh-acl-recovery-strata\acl-backup-c7c88a09f26b4a23ace9396f070fce1f.json.ps1' -Path 'D:\Program\Strata-windows' -AllowRoot 'D:\Program\Strata-windows' -Restore 'C:\Users\gongx\AppData\Local\Temp\dsh-acl-recovery-strata\acl-backup-c7c88a09f26b4a23ace9396f070fce1f.json'
   ```
   完整诊断报告：`C:\Users\gongx\AppData\Local\Temp\dsh-acl-recovery-strata\acl-report-7b9fd49f10624f679e8b11b45b56cd19.jsonl`

---

## 7. 后续可改进项（尚未做）

- 在控制仓库加一条单元测试：「`resolve_prefix` 面对拒绝 system-only head 的模板返回 `{}`，对允许它的模板返回 `{"tokens": N}`」（§5 的脚本可直接改写）。
- 更根本的做法：让 `llm-shape.mjs` 只对**已知支持 system-only 前缀渲染**的模板设置 `strata_prefix`（需要模板能力探测，例如把 `supports_system_role` 从 `/v1/models` 暴露给宿主），这样连“跳过”的日志都不必产生。
- 若上游仓库有 issue 跟踪，值得把这条链路（`shapeBody` → `resolve_prefix` → `TemplateRequestError` → 400）作为「前缀估算不得拒绝请求」的用例提交，并附上 §1 的 23 次 400 日志。
