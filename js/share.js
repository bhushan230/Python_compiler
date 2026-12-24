// Share links: notebook or file content is compressed and base64url-encoded into
// the URL fragment (#share=...). The fragment never leaves the browser.

const SHARE_VERSION = 1;
export const SHARE_MAX_BYTES = 1024 * 1024;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function toBase64Url(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function fromBase64Url(token) {
  const clean = String(token || '').replace(/-/g, '+').replace(/_/g, '/');
  const padded = clean + '='.repeat((4 - (clean.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

async function deflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function inflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export function buildSharePayload({ kind, name, content }) {
  const payload = {
    v: SHARE_VERSION,
    kind: kind === 'notebook' ? 'notebook' : 'file',
    name: String(name || 'shared.txt'),
    content: String(content == null ? '' : content),
  };
  const size = encoder.encode(payload.content).length;
  if (size > SHARE_MAX_BYTES) {
    throw new Error(`This item is ${(size / (1024 * 1024)).toFixed(1)} MB — share links are limited to 1 MB. Use Backup or GitHub push instead.`);
  }
  return payload;
}

export async function encodeSharePayload(payload) {
  const json = JSON.stringify({
    v: SHARE_VERSION,
    kind: payload.kind === 'notebook' ? 'notebook' : 'file',
    name: String(payload.name || 'shared.txt'),
    content: String(payload.content == null ? '' : payload.content),
  });
  const raw = encoder.encode(json);
  try {
    if (typeof CompressionStream !== 'undefined') {
      const packed = await deflate(raw);
      if (packed.length < raw.length) return `z${toBase64Url(packed)}`;
    }
  } catch (err) {
    /* fall through to raw */
  }
  return `r${toBase64Url(raw)}`;
}

export async function decodeSharePayload(token) {
  const text = String(token || '').trim();
  if (!text) throw new Error('Empty share link.');
  const mode = text[0];
  if (mode !== 'z' && mode !== 'r') throw new Error('Unrecognized share link.');
  let bytes = fromBase64Url(text.slice(1));
  if (mode === 'z') {
    try {
      bytes = await inflate(bytes);
    } catch (err) {
      throw new Error('The share link is corrupted or truncated.');
    }
  }
  let parsed;
  try {
    parsed = JSON.parse(decoder.decode(bytes));
  } catch (err) {
    throw new Error('The share link is corrupted.');
  }
  if (!parsed || typeof parsed !== 'object' || (parsed.kind !== 'notebook' && parsed.kind !== 'file')) {
    throw new Error('The share link has an unsupported payload.');
  }
  if (typeof parsed.content !== 'string' || encoder.encode(parsed.content).length > SHARE_MAX_BYTES) {
    throw new Error('The shared content is too large or malformed.');
  }
  return {
    v: SHARE_VERSION,
    kind: parsed.kind,
    name: String(parsed.name || (parsed.kind === 'notebook' ? 'Shared.ipynb' : 'shared.txt')),
    content: parsed.content,
  };
}

export function parseShareHash(hash) {
  const raw = String(hash || '').replace(/^#/, '');
  if (!raw) return null;
  const params = new URLSearchParams(raw);
  const token = params.get('share');
  return token && /^[zr][A-Za-z0-9_-]+$/.test(token) ? token : null;
}

export function shareUrlFor(token, baseHref) {
  const url = new URL(baseHref || (typeof location !== 'undefined' ? location.href : 'http://localhost/'));
  url.hash = `share=${token}`;
  url.search = '';
  return url.href;
}
