// BYOK assistant helpers. The API key lives only in localStorage/sessionStorage
// on this browser and is sent directly to the OpenAI-compatible endpoint the
// user names. Nothing is called until the user presses Ask.

export const ASSISTANT_KEY = 'pyforge.assistant.v1';
export const ASSISTANT_SESSION_KEY = 'pyforge.assistant.session.v1';
export const ASSISTANT_DEFAULT_BASE = 'https://api.openai.com/v1';
export const ASSISTANT_DEFAULT_MODEL = 'gpt-4o-mini';

export function normalizeBaseUrl(url) {
  const raw = String(url == null ? '' : url).trim();
  if (!raw) return ASSISTANT_DEFAULT_BASE;
  return raw.replace(/\/+$/, '');
}

export function chatCompletionsUrl(baseUrl) {
  const base = normalizeBaseUrl(baseUrl);
  if (/\/chat\/completions$/i.test(base)) return base;
  return `${base}/chat/completions`;
}

export function buildAssistantMessages({ prompt, context = '', history = [], system = '' } = {}) {
  const messages = [];
  const sys = String(system || '').trim() || [
    'You are a concise Python notebook assistant inside PyForge.',
    'Given the user request and any notebook context, reply with a short explanation and complete runnable code in a fenced block when code is requested.',
  ].join(' ');
  messages.push({ role: 'system', content: sys });
  for (const item of Array.isArray(history) ? history.slice(-10) : []) {
    if (!item || typeof item !== 'object') continue;
    const role = item.role === 'assistant' ? 'assistant' : 'user';
    const content = String(item.content == null ? '' : item.content);
    if (content.trim()) messages.push({ role, content });
  }
  const ctx = String(context || '').trim();
  const ask = String(prompt == null ? '' : prompt).trim();
  const content = ctx ? `Notebook context:\n${ctx}\n\nRequest:\n${ask}` : ask;
  messages.push({ role: 'user', content });
  return messages;
}

export function loadAssistantConfig(storage = globalThis.sessionStorage) {
  const fallback = { baseUrl: ASSISTANT_DEFAULT_BASE, model: ASSISTANT_DEFAULT_MODEL, apiKey: '' };
  try {
    const raw = storage && storage.getItem(ASSISTANT_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return fallback;
    return {
      baseUrl: normalizeBaseUrl(parsed.baseUrl || ASSISTANT_DEFAULT_BASE),
      model: String(parsed.model || ASSISTANT_DEFAULT_MODEL),
      apiKey: String(parsed.apiKey || ''),
    };
  } catch (err) {
    return fallback;
  }
}

export function saveAssistantConfig(config, { storage = globalThis.localStorage, remember = false } = {}) {
  const clean = {
    baseUrl: normalizeBaseUrl(config && config.baseUrl),
    model: String((config && config.model) || ASSISTANT_DEFAULT_MODEL),
    apiKey: String((config && config.apiKey) || ''),
  };
  const target = remember ? globalThis.localStorage : storage;
  try {
    target.setItem(ASSISTANT_KEY, JSON.stringify(clean));
  } catch (err) {
    /* storage unavailable */
  }
  return clean;
}

export function clearAssistantConfig() {
  try { localStorage.removeItem(ASSISTANT_KEY); } catch (err) { /* ignore */ }
  try { sessionStorage.removeItem(ASSISTANT_KEY); } catch (err) { /* ignore */ }
}

export function extractCodeBlocks(text) {
  const blocks = [];
  const re = /```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```/g;
  let m;
  while ((m = re.exec(String(text == null ? '' : text))) !== null) {
    blocks.push({ language: (m[1] || 'python').toLowerCase(), code: m[2].replace(/\n$/, '') });
  }
  return blocks;
}

export async function askAssistant({
  baseUrl = ASSISTANT_DEFAULT_BASE,
  apiKey = '',
  model = ASSISTANT_DEFAULT_MODEL,
  messages = [],
  fetchImpl = globalThis.fetch,
  signal = undefined,
} = {}) {
  const key = String(apiKey || '').trim();
  if (!key) return { ok: false, error: 'Enter an API key first. It stays in this browser.' };
  if (typeof fetchImpl !== 'function') return { ok: false, error: 'Fetch is not available in this browser.' };
  let response;
  try {
    response = await fetchImpl(chatCompletionsUrl(baseUrl), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        model: String(model || ASSISTANT_DEFAULT_MODEL),
        messages: Array.isArray(messages) ? messages : [],
        temperature: 0.2,
      }),
      signal,
    });
  } catch (err) {
    return { ok: false, error: `Request failed: ${(err && err.message) || err}` };
  }
  let data = null;
  try {
    data = await response.json();
  } catch (err) {
    data = null;
  }
  if (!response.ok) {
    const message = data && data.error && data.error.message ? data.error.message : `HTTP ${response.status}`;
    return { ok: false, error: message, status: response.status };
  }
  const content = data && data.choices && data.choices[0] && data.choices[0].message
    ? String(data.choices[0].message.content || '')
    : '';
  if (!content) return { ok: false, error: 'The assistant returned an empty reply.' };
  return { ok: true, content, usage: (data && data.usage) || null };
}
