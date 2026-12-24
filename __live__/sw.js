/* PyForge live preview service worker (scope: ./__live__/).
 * Serves workspace files from the 'pyforge-live-v1' cache on virtual URLs and
 * injects a reload listener into HTML documents.
 */

const LIVE_CACHE = 'pyforge-live-v1';
const CHANNEL = 'pyforge-live';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

const RELOAD_SNIPPET =
  '<script>(function(){try{var c=new BroadcastChannel("' + CHANNEL + '");' +
  'c.onmessage=function(e){if(e.data&&e.data.type==="reload"){location.reload();}};' +
  '}catch(e){}})();</' + 'script>';

function injectReload(html) {
  if (html.includes('BroadcastChannel("' + CHANNEL + '")') || html.includes("BroadcastChannel('" + CHANNEL + "')")) {
    return html;
  }
  const idx = html.toLowerCase().lastIndexOf('</body>');
  if (idx >= 0) return html.slice(0, idx) + RELOAD_SNIPPET + html.slice(idx);
  return html + RELOAD_SNIPPET;
}

function decodePath(url, scopeUrl) {
  const basePath = new URL(scopeUrl).pathname;
  let rel = url.pathname.startsWith(basePath) ? url.pathname.slice(basePath.length) : url.pathname.replace(/^\//, '');
  try {
    rel = rel.split('/').map((seg) => decodeURIComponent(seg)).join('/');
  } catch (err) {
    /* keep raw segments if decoding fails */
  }
  return rel;
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const scopeUrl = new URL('./', self.location.href).href;
  let url;
  try {
    url = new URL(request.url);
  } catch (err) {
    return;
  }
  if (url.origin !== self.location.origin) return;
  if (!url.href.startsWith(scopeUrl)) return;

  event.respondWith((async () => {
    const cache = await caches.open(LIVE_CACHE);
    let cacheKey = url.origin + url.pathname;
    let isDir = cacheKey.endsWith('/');
    let cached = await cache.match(cacheKey);
    if (!cached) {
      const rel = decodePath(url, scopeUrl);
      const candidate = !rel || rel.endsWith('/') ? `${rel || ''}index.html` : rel;
      const encoded = candidate.split('/').map((seg) => encodeURIComponent(seg)).join('/');
      cacheKey = `${scopeUrl}${encoded}`;
      cached = await cache.match(cacheKey);
      isDir = true;
    }
    // The parent app is cross-origin isolated; the preview document needs the
    // same isolation headers or the browser blocks the iframe navigation.
    const isolation = {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cross-Origin-Resource-Policy': 'same-origin',
    };
    if (!cached) {
      return new Response(`Not found in workspace: ${url.pathname}\n`, {
        status: 404,
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...isolation },
      });
    }
    const type = cached.headers.get('Content-Type') || 'application/octet-stream';
    const headers = {
      'Content-Type': type,
      'Cache-Control': 'no-store',
      'X-PyForge-Live': '1',
      ...isolation,
    };
    if (/text\/html/i.test(type)) {
      const html = injectReload(await cached.text());
      return new Response(html, { status: 200, headers });
    }
    return new Response(await cached.arrayBuffer(), { status: 200, headers });
  })());
});
