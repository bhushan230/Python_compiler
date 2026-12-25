/* PyForge app-shell + wheel-cache service worker.
 * - Caches the shell for offline use (network-first for app files/navigation,
 *   cache-first for vendor assets).
 * - Caches PyPI / jsDelivr downloads in a persistent wheel cache so installed
 *   pure-Python packages re-install offline.
 * - Re-wraps every same-origin response with COOP/COEP/CORP headers so GitHub
 *   Pages becomes cross-origin isolated (SharedArrayBuffer + input() + Stop).
 * - Never touches /__live__/ (the live preview worker owns that scope).
 */

const VERSION = '1.2.0';
const SHELL_CACHE = `pyforge-shell-${VERSION}`;
const WHEEL_CACHE = 'pyforge-wheels-1';
const SHELL_FILES = [
  './',
  'index.html',
  'runtime-config.js',
  'manifest.webmanifest',
  'css/style.css',
  'js/app.js',
  'js/config.js',
  'js/icons.js',
  'js/storage.js',
  'js/ipynb.js',
  'js/monaco.js',
  'js/render.js',
  'js/runtime.js',
  'js/worker.js',
  'js/py-prelude.js',
  'js/zip.js',
  'js/csv.js',
  'js/share.js',
  'js/github.js',
  'js/backup.js',
  'js/snippets.js',
  'js/table.js',
  'js/export-html.js',
  'js/live-server.js',
  'js/templates.js',
  'js/outline.js',
  'js/findreplace.js',
  'js/diff.js',
  'js/localfolder.js',
  'js/grid.js',
  'js/assistant.js',
  'js/collab.js',
  'js/jscell.js',
  'js/pkgcache.js',
  'js/changelog.js',
  'vendor/marked.esm.js',
  'vendor/purify.es.mjs',
  'vendor/sql/sql-wasm.js',
  'vendor/sql/sql-wasm.wasm',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
];

const WHEEL_HOSTS = ['pypi.org', 'files.pythonhosted.org', 'cdn.jsdelivr.net'];

const ISOLATION_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

function withIsolationHeaders(response) {
  if (!response || response.status === 0 || response.type === 'opaque' || response.type === 'opaqueredirect') {
    return response;
  }
  try {
    const headers = new Headers(response.headers);
    for (const [key, value] of Object.entries(ISOLATION_HEADERS)) headers.set(key, value);
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  } catch (err) {
    return response;
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    await Promise.allSettled(SHELL_FILES.map(async (file) => {
      const url = new URL(file, self.registration.scope).href;
      try {
        const response = await fetch(url, { cache: 'reload' });
        if (response && response.ok) await cache.put(url, response);
      } catch (err) {
        /* best effort: one missing file must not block install */
      }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith('pyforge-shell-') && key !== SHELL_CACHE).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

function isCacheable(response) {
  return response && response.ok && response.status === 200;
}

function isWheelUrl(url) {
  return WHEEL_HOSTS.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`));
}

async function wheelCacheFirst(request) {
  let cache;
  try {
    cache = await caches.open(WHEEL_CACHE);
  } catch (err) {
    return fetch(request);
  }
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response && response.ok && response.status === 200 && response.type !== 'opaque') {
    cache.put(request, response.clone()).catch(() => {});
  }
  return response;
}

async function networkFirst(request, cache) {
  try {
    const response = await fetch(request);
    if (isCacheable(response)) {
      cache.put(request, response.clone()).catch(() => {});
    }
    return withIsolationHeaders(response);
  } catch (err) {
    const cached = await cache.match(request, { ignoreSearch: request.mode === 'navigate' });
    if (cached) return withIsolationHeaders(cached);
    if (request.mode === 'navigate') {
      const shell = await cache.match(new URL('index.html', self.registration.scope).href);
      if (shell) return withIsolationHeaders(shell);
    }
    return new Response('PyForge is offline and this file is not cached yet.', {
      status: 503,
      statusText: 'Offline',
      headers: { 'Content-Type': 'text/plain; charset=utf-8', ...ISOLATION_HEADERS },
    });
  }
}

async function cacheFirst(request, cache) {
  const cached = await cache.match(request);
  if (cached) return withIsolationHeaders(cached);
  try {
    const response = await fetch(request);
    if (isCacheable(response)) cache.put(request, response.clone()).catch(() => {});
    return withIsolationHeaders(response);
  } catch (err) {
    return new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8', ...ISOLATION_HEADERS } });
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  if (request.headers.has('range')) return;
  let url;
  try {
    url = new URL(request.url);
  } catch (err) {
    return;
  }
  if (url.origin !== self.location.origin) {
    if (isWheelUrl(url)) {
      event.respondWith(wheelCacheFirst(request).catch(() => new Response('Offline', { status: 503 })));
    }
    return;
  }
  if (url.pathname.includes('/__live__/')) return;

  const scopePath = new URL(self.registration.scope).pathname;
  const relative = url.pathname.startsWith(scopePath) ? url.pathname.slice(scopePath.length) : url.pathname.replace(/^\//, '');
  const isVendor = relative.startsWith('vendor/') || relative.startsWith('icons/');

  event.respondWith((async () => {
    const cache = await caches.open(SHELL_CACHE);
    if (isVendor) return cacheFirst(request, cache);
    return networkFirst(request, cache);
  })());
});

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'wheel-cache-stats') {
    const respond = (stats) => {
      try {
        if (event.ports && event.ports[0]) event.ports[0].postMessage(stats);
        else if (event.source && event.source.postMessage) event.source.postMessage({ type: 'wheel-cache-stats', id: data.id, ...stats });
      } catch (err) { /* ignore */ }
    };
    (async () => {
      try {
        const cache = await caches.open(WHEEL_CACHE);
        const requests = await cache.keys();
        let bytes = 0;
        for (const req of requests.slice(0, 200)) {
          try {
            const res = await cache.match(req);
            if (res) bytes += (await res.clone().arrayBuffer()).byteLength;
          } catch (err) { /* skip */ }
        }
        respond({ id: data.id, count: requests.length, bytes });
      } catch (err) {
        respond({ id: data.id, count: 0, bytes: 0 });
      }
    })();
    return;
  }
  if (data.type === 'clear-wheel-cache') {
    event.waitUntil(caches.delete(WHEEL_CACHE));
  }
  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});
