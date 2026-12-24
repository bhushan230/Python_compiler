// Workspace backup/restore helpers: convert the tree to/from ZIP entries.

import { notebookToJson, parseIpynb } from './ipynb.js';
import { CONFIG } from './config.js';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: false });

export function workspaceToZipEntries(root, { pythonVersion = CONFIG.pythonVersion } = {}) {
  const entries = [];
  const walk = (node, dir) => {
    if (!node) return;
    if (node.type === 'folder') {
      const name = node.name || '';
      const next = name ? [...dir, name] : dir;
      for (const child of node.children || []) walk(child, next);
      return;
    }
    if (node.type === 'notebook') {
      const fileName = /\.ipynb$/i.test(node.name) ? node.name : `${node.name}.ipynb`;
      entries.push({ path: [...dir, fileName].join('/'), data: notebookToJson(node, { pythonVersion }), compress: true });
      return;
    }
    if (node.type === 'file') {
      entries.push({ path: [...dir, node.name].join('/'), data: String(node.content == null ? '' : node.content), compress: true });
    }
  };
  walk(root, []);
  return entries;
}

export function workspaceToZipBlob(root, opts = {}) {
  return import('./zip.js').then(async ({ createZip }) => {
    const entries = workspaceToZipEntries(root, opts);
    const bytes = await createZip(entries, { compress: true });
    return new Blob([bytes], { type: 'application/zip' });
  });
}

// Parse decoded ZIP entries into importable items. Binary files are skipped.
export function workspaceFromZipEntries(entries) {
  const items = [];
  const skipped = [];
  for (const entry of entries || []) {
    const path = String(entry.path || '').replace(/^\/+/, '');
    if (!path) continue;
    let data = entry.data;
    if (!(data instanceof Uint8Array)) data = textEncoder.encode(String(data == null ? '' : data));
    if (data.includes(0)) {
      skipped.push({ path, reason: 'binary file' });
      continue;
    }
    const content = textDecoder.decode(data);
    if (/\.ipynb$/i.test(path)) {
      const base = path.split('/').pop();
      const parsed = parseIpynb(content, base);
      if (!parsed.ok) {
        skipped.push({ path, reason: parsed.error || 'invalid notebook' });
        continue;
      }
      items.push({ path, type: 'notebook', content, notebook: parsed.notebook });
    } else {
      items.push({ path, type: 'file', content });
    }
  }
  return { items, skipped };
}
