// Package install history + offline wheel cache helpers. The service worker
// caches wheel downloads; these helpers read stats and keep the local history.

export const PKG_HISTORY_KEY = 'pyforge.pkgHistory.v1';
export const PKG_CACHE_NAME = 'pyforge-wheels-1';
export const PKG_HISTORY_MAX = 80;

const CACHEABLE_HOSTS = [
  'pypi.org',
  'files.pythonhosted.org',
  'cdn.jsdelivr.net',
  'micropip',
];

export function isCacheableUrl(url) {
  try {
    const parsed = new URL(String(url), 'https://example.invalid');
    return CACHEABLE_HOSTS.some((host) => parsed.hostname === host || parsed.hostname.endsWith(`.${host}`));
  } catch (err) {
    return false;
  }
}

export function parseInstalledSpecs(installed) {
  const out = [];
  for (const raw of Array.isArray(installed) ? installed : []) {
    const text = String(raw == null ? '' : raw).trim();
    if (!text) continue;
    const match = text.match(/^([A-Za-z0-9_.-]+)(?:\[[^\]]*\])?\s*(?:==|>=|<=|~=|!=|>|<)?\s*([A-Za-z0-9_.+-]*)/);
    out.push({ name: match ? match[1] : text, version: match ? (match[2] || '') : '', spec: text });
  }
  return out;
}

export function loadPkgHistory(storage = globalThis.localStorage) {
  try {
    const raw = storage && storage.getItem(PKG_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item) => item && item.name) : [];
  } catch (err) {
    return [];
  }
}

export function recordPkgInstall(history, installed, { ok = true, source = 'run', ts = Date.now() } = {}) {
  const list = Array.isArray(history) ? history.slice() : [];
  const parsed = parseInstalledSpecs(installed);
  for (const item of parsed) {
    const existing = list.findIndex((h) => h && h.name.toLowerCase() === item.name.toLowerCase());
    if (existing >= 0) list.splice(existing, 1);
    list.unshift({ name: item.name, version: item.version || '', spec: item.spec, ok: !!ok, source, ts });
  }
  return list.slice(0, PKG_HISTORY_MAX);
}

export function savePkgHistory(history, storage = globalThis.localStorage) {
  try {
    storage && storage.setItem(PKG_HISTORY_KEY, JSON.stringify((history || []).slice(0, PKG_HISTORY_MAX)));
  } catch (err) { /* storage unavailable */ }
  return history || [];
}

export async function readWheelCacheStats(cacheName = PKG_CACHE_NAME, cachesImpl = globalThis.caches) {
  if (!cachesImpl || typeof cachesImpl.open !== 'function') return { available: false, count: 0, bytes: 0, entries: [] };
  try {
    const cache = await cachesImpl.open(cacheName);
    const requests = await cache.keys();
    let bytes = 0;
    const entries = [];
    for (const request of requests.slice(0, 200)) {
      let size = 0;
      try {
        const response = await cache.match(request);
        if (response) {
          const clone = response.clone();
          const buffer = await clone.arrayBuffer();
          size = buffer.byteLength;
        }
      } catch (err) { /* skip unreadable entry */ }
      bytes += size;
      entries.push({ url: request.url, size });
    }
    return { available: true, count: requests.length, bytes, entries };
  } catch (err) {
    return { available: false, count: 0, bytes: 0, entries: [], error: String((err && err.message) || err) };
  }
}

export function formatCacheBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}
