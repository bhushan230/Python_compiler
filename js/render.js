// Markdown + notebook output rendering. Every piece of HTML that came from a
// notebook (ours or an imported file) goes through DOMPurify before insertion.

import { marked } from '../vendor/marked.esm.js';
import DOMPurify from '../vendor/purify.es.mjs';

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer');
  }
});

const FORBIDDEN_TAGS = [
  'script', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'textarea',
  'select', 'option', 'meta', 'base', 'link', 'noscript', 'template',
];

export function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function stripAnsi(text) {
  return String(text == null ? '' : text).replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');
}

export function sanitizeHtml(html, { allowStyle = true } = {}) {
  const config = {
    USE_PROFILES: { html: true },
    ADD_TAGS: ['details', 'summary'],
    ADD_ATTR: ['colspan', 'rowspan', 'align', 'valign', 'width', 'height', 'scope', 'start'],
    FORBID_TAGS: FORBIDDEN_TAGS.slice(),
    ALLOW_UNKNOWN_PROTOCOLS: false,
  };
  if (allowStyle) {
    config.ADD_TAGS.push('style');
    config.ADD_ATTR.push('style');
  } else {
    config.FORBID_TAGS.push('style');
    config.FORBID_ATTR = ['style'];
  }
  return DOMPurify.sanitize(String(html == null ? '' : html), config);
}

export function renderMarkdown(text) {
  const source = String(text == null ? '' : text);
  if (!source.trim()) return '';
  let html;
  try {
    html = marked.parse(source, { gfm: true, breaks: false, async: false });
  } catch (err) {
    return `<pre>${escapeHtml(source)}</pre>`;
  }
  return sanitizeHtml(html, { allowStyle: false });
}

// ---- output rendering -----------------------------------------------------

let lightbox = null;

function closeLightbox() {
  if (lightbox) {
    lightbox.remove();
    lightbox = null;
    document.removeEventListener('keydown', onLightboxKey);
  }
}

function onLightboxKey(event) {
  if (event.key === 'Escape') closeLightbox();
}

export function openLightbox(src, alt = '') {
  closeLightbox();
  const wrap = document.createElement('div');
  wrap.className = 'lightbox';
  wrap.setAttribute('role', 'dialog');
  wrap.setAttribute('aria-modal', 'true');
  wrap.setAttribute('aria-label', alt || 'Image preview');
  const img = document.createElement('img');
  img.src = src;
  img.alt = alt;
  wrap.appendChild(img);
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'lightbox-close';
  close.setAttribute('aria-label', 'Close image preview');
  close.textContent = '×';
  wrap.appendChild(close);
  wrap.addEventListener('click', (event) => {
    if (event.target === wrap || event.target === close) closeLightbox();
  });
  document.addEventListener('keydown', onLightboxKey);
  document.body.appendChild(wrap);
  lightbox = wrap;
  close.focus();
}

function imageUrl(value) {
  const raw = String(value || '');
  if (!raw) return '';
  if (raw.startsWith('data:')) return raw;
  return `data:image/png;base64,${raw.replace(/\s+/g, '')}`;
}

function makeImageOutput(src, alt) {
  const wrap = document.createElement('div');
  wrap.className = 'output output-display output-image-wrap';
  const img = document.createElement('img');
  img.className = 'output-image';
  img.src = src;
  img.alt = alt;
  img.loading = 'lazy';
  img.tabIndex = 0;
  img.setAttribute('role', 'button');
  img.title = 'Click to enlarge';
  img.addEventListener('click', () => openLightbox(src, alt));
  img.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      openLightbox(src, alt);
    }
  });
  wrap.appendChild(img);
  return wrap;
}

function pickBundleElement(data, outputType) {
  if (!data || typeof data !== 'object') return null;
  if (typeof data['image/png'] === 'string' && data['image/png']) {
    return makeImageOutput(imageUrl(data['image/png']), 'Notebook output');
  }
  if (typeof data['text/html'] === 'string' && data['text/html'].trim()) {
    const clean = sanitizeHtml(data['text/html']);
    if (clean && clean.replace(/<[^>]*>/g, '').trim()) {
      const div = document.createElement('div');
      div.className = `output output-${outputType} output-html`;
      div.innerHTML = clean;
      return div;
    }
    if (clean && /<(table|svg|img|canvas|video|details)\b/i.test(clean)) {
      const div = document.createElement('div');
      div.className = `output output-${outputType} output-html`;
      div.innerHTML = clean;
      return div;
    }
  }
  if (typeof data['text/markdown'] === 'string' && data['text/markdown'].trim()) {
    const div = document.createElement('div');
    div.className = `output output-${outputType} output-markdown markdown-body`;
    div.innerHTML = renderMarkdown(data['text/markdown']);
    return div;
  }
  if (data['text/plain'] != null && String(data['text/plain']).length) {
    const wrap = document.createElement('div');
    wrap.className = `output output-${outputType}`;
    const pre = document.createElement('pre');
    pre.className = 'output-plain';
    pre.textContent = stripAnsi(String(data['text/plain']));
    wrap.appendChild(pre);
    return wrap;
  }
  if (typeof data['text/latex'] === 'string' && data['text/latex'].trim()) {
    const wrap = document.createElement('div');
    wrap.className = `output output-${outputType}`;
    const pre = document.createElement('pre');
    pre.className = 'output-plain';
    pre.textContent = String(data['text/latex']);
    wrap.appendChild(pre);
    return wrap;
  }
  return null;
}

export function createOutputElement(output) {
  if (!output || typeof output !== 'object') return null;
  const type = output.output_type;

  if (type === 'stream') {
    const name = output.name === 'stderr' ? 'stderr' : 'stdout';
    const div = document.createElement('div');
    div.className = `output output-stream output-${name}`;
    const pre = document.createElement('pre');
    pre.textContent = stripAnsi(Array.isArray(output.text) ? output.text.join('') : String(output.text == null ? '' : output.text));
    div.appendChild(pre);
    return div;
  }

  if (type === 'execute_result' || type === 'display_data') {
    return pickBundleElement(output.data || {}, type === 'execute_result' ? 'result' : 'display');
  }

  if (type === 'error') {
    const div = document.createElement('div');
    div.className = 'output output-error';
    const pre = document.createElement('pre');
    const lines = Array.isArray(output.traceback) ? output.traceback : [];
    const text = lines.length
      ? lines.map((line) => stripAnsi(String(line))).join('\n')
      : `${output.ename || 'Error'}: ${output.evalue || ''}`;
    pre.textContent = text;
    div.appendChild(pre);
    return div;
  }

  return null;
}

export function renderOutputs(container, outputs) {
  container.innerHTML = '';
  if (!Array.isArray(outputs) || outputs.length === 0) return false;
  const frag = document.createDocumentFragment();
  let count = 0;
  for (const output of outputs) {
    const el = createOutputElement(output);
    if (el) {
      frag.appendChild(el);
      count += 1;
    }
  }
  container.appendChild(frag);
  return count > 0;
}

export function outputIsError(outputs) {
  return Array.isArray(outputs) && outputs.some((output) => output && output.output_type === 'error');
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatDuration(ms) {
  const n = Number(ms) || 0;
  if (n < 1000) return `${Math.max(1, Math.round(n))} ms`;
  if (n < 60000) return `${(n / 1000).toFixed(1)} s`;
  return `${Math.floor(n / 60000)}m ${Math.round((n % 60000) / 1000)}s`;
}
