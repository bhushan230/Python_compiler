// Live preview server for the workspace: publishes HTML/CSS/JS files to a
// dedicated service worker scope (./__live__/) so the iframe gets real URLs,
// relative assets and auto-reload. Falls back to inlined srcdoc when service
// workers are unavailable.

export const LIVE_CACHE = 'pyforge-live-v1';
export const LIVE_CHANNEL = 'pyforge-live';

const MIME_BY_EXT = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  svg: 'image/svg+xml',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  xml: 'application/xml; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};

export function liveScopeUrl(baseHref) {
  const base = new URL('./', baseHref || (typeof location !== 'undefined' ? location.href : 'http://localhost/'));
  return new URL('__live__/', base).href;
}

export function liveFileUrl(path, scope) {
  const encoded = String(path).split('/').filter(Boolean).map(encodeURIComponent).join('/');
  return new URL(encoded, scope).href;
}

export function contentTypeFor(path) {
  const lower = String(path || '').toLowerCase();
  const dot = lower.lastIndexOf('.');
  const ext = dot >= 0 ? lower.slice(dot + 1) : '';
  return MIME_BY_EXT[ext] || 'application/octet-stream';
}

function waitForActive(reg, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    if (reg.active) return resolve(reg.active);
    const sw = reg.installing || reg.waiting;
    if (!sw) return reject(new Error('Service worker is not installed.'));
    const timer = setTimeout(() => reject(new Error('Service worker did not activate in time.')), timeoutMs);
    const onState = () => {
      if (sw.state === 'activated' && reg.active) {
        clearTimeout(timer);
        sw.removeEventListener('statechange', onState);
        resolve(reg.active);
      } else if (sw.state === 'redundant') {
        clearTimeout(timer);
        sw.removeEventListener('statechange', onState);
        reject(new Error('Service worker install failed.'));
      }
    };
    sw.addEventListener('statechange', onState);
    onState();
  });
}

export async function ensureLiveWorker(baseHref) {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    throw new Error('Service workers are not available in this browser.');
  }
  const scope = liveScopeUrl(baseHref);
  const scriptUrl = new URL('sw.js', scope).href;
  const reg = await navigator.serviceWorker.register(scriptUrl, { scope });
  const active = await waitForActive(reg);
  return { reg, active, scope };
}

export async function publishLiveFiles(files, { scope } = {}) {
  if (!('caches' in window)) throw new Error('Cache storage is not available.');
  const cache = await caches.open(LIVE_CACHE);
  const prefix = scope || liveScopeUrl();
  const existing = await cache.keys();
  for (const req of existing) {
    if (req.url.startsWith(prefix)) await cache.delete(req);
  }
  let count = 0;
  for (const [path, content] of Object.entries(files || {})) {
    const url = liveFileUrl(path, prefix);
    await cache.put(url, new Response(String(content == null ? '' : content), {
      status: 200,
      headers: {
        'Content-Type': contentTypeFor(path),
        'Cache-Control': 'no-store',
      },
    }));
    count += 1;
  }
  return { count, scope: prefix };
}

export function notifyLiveReload() {
  let sent = false;
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const channel = new BroadcastChannel(LIVE_CHANNEL);
      channel.postMessage({ type: 'reload', at: Date.now() });
      channel.close();
      sent = true;
    }
  } catch (err) {
    sent = false;
  }
  return sent;
}

export function resolveRelative(basePath, rel) {
  const clean = String(rel || '').split('#')[0].split('?')[0].trim();
  if (!clean) return null;
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(clean)) return null;
  const baseParts = String(basePath || '').split('/').slice(0, -1);
  const parts = clean.startsWith('/') ? [] : baseParts.slice();
  for (const seg of clean.replace(/^\/+/, '').split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return parts.join('/');
}

function escapeInlineScript(code) {
  return String(code).replace(/<\/script/gi, '<\\/script');
}

// Inline local stylesheets and scripts into a single HTML document. Used when
// service workers cannot serve real URLs.
export function rewriteHtmlInline(html, files, entryPath) {
  const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
  for (const link of Array.from(doc.querySelectorAll('link[href]'))) {
    const rel = (link.getAttribute('rel') || '').toLowerCase();
    if (!rel.split(/\s+/).includes('stylesheet')) continue;
    const target = resolveRelative(entryPath, link.getAttribute('href'));
    if (!target || !(target in files)) continue;
    const style = doc.createElement('style');
    if (link.media) style.setAttribute('media', link.media);
    style.textContent = String(files[target]);
    link.replaceWith(style);
  }
  for (const script of Array.from(doc.querySelectorAll('script[src]'))) {
    const target = resolveRelative(entryPath, script.getAttribute('src'));
    if (!target || !(target in files)) continue;
    const inline = doc.createElement('script');
    for (const attr of Array.from(script.attributes)) {
      if (attr.name !== 'src') inline.setAttribute(attr.name, attr.value);
    }
    inline.textContent = escapeInlineScript(String(files[target]));
    script.replaceWith(inline);
  }
  for (const img of Array.from(doc.querySelectorAll('img[src]'))) {
    const target = resolveRelative(entryPath, img.getAttribute('src'));
    if (!target || !(target in files)) continue;
    const lower = target.toLowerCase();
    if (/\.(png|jpe?g|gif|webp|svg)$/.test(lower)) {
      const mime = contentTypeFor(target).split(';')[0];
      img.setAttribute('src', `data:${mime};base64,${btoa(unescape(encodeURIComponent(String(files[target]))))}`);
    }
  }
  return `<!doctype html>\n${doc.documentElement.outerHTML}`;
}

export function findDefaultEntry(files) {
  const names = Object.keys(files || {});
  const htmls = names.filter((n) => /\.html?$/i.test(n));
  if (htmls.includes('index.html')) return 'index.html';
  if (htmls.includes('index.htm')) return 'index.htm';
  const nestedIndex = htmls.find((n) => /(^|\/)index\.html?$/i.test(n));
  if (nestedIndex) return nestedIndex;
  return htmls[0] || null;
}
