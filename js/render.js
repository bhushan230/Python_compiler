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

const lightboxState = { scale: 1, x: 0, y: 0 };

function applyLightboxTransform() {
  if (!lightbox) return;
  const img = lightbox.querySelector('.lightbox-img');
  const label = lightbox.querySelector('.lightbox-zoom-label');
  if (img) img.style.transform = `translate(${lightboxState.x}px, ${lightboxState.y}px) scale(${lightboxState.scale})`;
  if (label) label.textContent = `${Math.round(lightboxState.scale * 100)}%`;
}

function resetLightboxView() {
  lightboxState.scale = 1;
  lightboxState.x = 0;
  lightboxState.y = 0;
  applyLightboxTransform();
}

function zoomLightbox(factor) {
  lightboxState.scale = Math.min(8, Math.max(0.2, lightboxState.scale * factor));
  if (lightboxState.scale <= 1) {
    if (lightboxState.scale === 1) {
      lightboxState.x = 0;
      lightboxState.y = 0;
    }
  }
  applyLightboxTransform();
}

function onLightboxKey(event) {
  if (event.key === 'Escape') {
    closeLightbox();
  } else if (event.key === '+' || event.key === '=') {
    event.preventDefault();
    zoomLightbox(1.25);
  } else if (event.key === '-' || event.key === '_') {
    event.preventDefault();
    zoomLightbox(0.8);
  } else if (event.key === '0') {
    event.preventDefault();
    resetLightboxView();
  }
}

export function openLightbox(src, alt = '') {
  closeLightbox();
  lightboxState.scale = 1;
  lightboxState.x = 0;
  lightboxState.y = 0;
  const wrap = document.createElement('div');
  wrap.className = 'lightbox';
  wrap.setAttribute('role', 'dialog');
  wrap.setAttribute('aria-modal', 'true');
  wrap.setAttribute('aria-label', alt || 'Image preview');
  const stage = document.createElement('div');
  stage.className = 'lightbox-stage';
  const img = document.createElement('img');
  img.className = 'lightbox-img';
  img.src = src;
  img.alt = alt;
  img.draggable = false;
  stage.appendChild(img);

  const toolbar = document.createElement('div');
  toolbar.className = 'lightbox-toolbar';
  const mkBtn = (cls, label, text) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `lightbox-tool ${cls}`;
    btn.setAttribute('aria-label', label);
    btn.title = label;
    btn.textContent = text;
    return btn;
  };
  const zoomOut = mkBtn('lightbox-zoom-out', 'Zoom out', '−');
  const zoomLabel = document.createElement('span');
  zoomLabel.className = 'lightbox-zoom-label';
  zoomLabel.textContent = '100%';
  const zoomIn = mkBtn('lightbox-zoom-in', 'Zoom in', '+');
  const reset = mkBtn('lightbox-reset', 'Reset zoom', '1:1');
  const download = document.createElement('a');
  download.className = 'lightbox-tool lightbox-download';
  download.href = src;
  download.download = (alt || 'plot').replace(/[^\w.-]+/g, '_').slice(0, 40) + '.png';
  download.title = 'Download image';
  download.setAttribute('aria-label', 'Download image');
  download.textContent = '↓';
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'lightbox-close';
  close.setAttribute('aria-label', 'Close image preview');
  close.textContent = '×';
  toolbar.append(zoomOut, zoomLabel, zoomIn, reset, download, close);
  wrap.append(stage, toolbar);

  zoomOut.addEventListener('click', (e) => { e.stopPropagation(); zoomLightbox(0.8); });
  zoomIn.addEventListener('click', (e) => { e.stopPropagation(); zoomLightbox(1.25); });
  reset.addEventListener('click', (e) => { e.stopPropagation(); resetLightboxView(); });

  let dragging = false;
  let startX = 0;
  let startY = 0;
  stage.addEventListener('pointerdown', (event) => {
    dragging = true;
    startX = event.clientX - lightboxState.x;
    startY = event.clientY - lightboxState.y;
    stage.classList.add('dragging');
    try { stage.setPointerCapture(event.pointerId); } catch (err) { /* ignore */ }
  });
  stage.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    lightboxState.x = event.clientX - startX;
    lightboxState.y = event.clientY - startY;
    applyLightboxTransform();
  });
  const endDrag = () => {
    dragging = false;
    stage.classList.remove('dragging');
  };
  stage.addEventListener('pointerup', endDrag);
  stage.addEventListener('pointercancel', endDrag);
  stage.addEventListener('wheel', (event) => {
    event.preventDefault();
    zoomLightbox(event.deltaY < 0 ? 1.15 : 0.87);
  }, { passive: false });
  stage.addEventListener('dblclick', (event) => {
    event.preventDefault();
    resetLightboxView();
  });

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
    pre.innerHTML = linkifyTraceback(text);
    div.appendChild(pre);
    return div;
  }

  return null;
}

// Wraps `File "name", line N` fragments in clickable spans while keeping the
// exact text content intact.
function linkifyTraceback(text) {
  const lines = String(text).split('\n');
  const pattern = /File "([^"]+)", line (\d+)/;
  return lines.map((line) => {
    const match = line.match(pattern);
    if (!match) return escapeHtml(line);
    const before = line.slice(0, match.index);
    const after = line.slice(match.index + match[0].length);
    const file = match[1];
    const lineno = match[2];
    return `${escapeHtml(before)}<span class="traceback-jump" role="link" tabindex="0" data-file="${escapeHtml(file)}" data-line="${escapeHtml(lineno)}" title="Jump to source">${escapeHtml(match[0])}</span>${escapeHtml(after)}`;
  }).join('\n');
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
