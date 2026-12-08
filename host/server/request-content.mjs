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
