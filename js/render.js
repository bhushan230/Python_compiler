// Markdown + notebook output rendering. Every piece of HTML that came from a
// notebook (ours or an imported file) goes through DOMPurify before insertion.

import { marked } from '../vendor/marked.esm.js';
import DOMPurify from '../vendor/purify.es.mjs';
import { enhanceTables } from './table.js';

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

// ---- Plotly -----------------------------------------------------------------

let plotlyPromise = null;

export function loadPlotly() {
  if (window.Plotly && typeof window.Plotly.newPlot === 'function') return Promise.resolve(window.Plotly);
  if (plotlyPromise) return plotlyPromise;
  plotlyPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = new URL('../vendor/plotly.min.js', import.meta.url).href;
    script.async = true;
    script.dataset.pyforge = 'plotly';
    // Monaco's AMD loader owns window.define; Plotly's UMD wrapper would call
    // that anonymous define and requirejs rejects a second one. Hide it while
    // Plotly evaluates so it takes the global `self.Plotly = ...` branch.
    const prevDefine = window.define;
    let restored = false;
    const restoreDefine = () => {
      if (restored) return;
      restored = true;
      if (prevDefine === undefined) {
        try { delete window.define; } catch (err) { window.define = undefined; }
      } else {
        window.define = prevDefine;
      }
    };
    try { window.define = undefined; } catch (err) { /* ignore */ }
    script.onload = () => {
      restoreDefine();
      if (window.Plotly && typeof window.Plotly.newPlot === 'function') resolve(window.Plotly);
      else reject(new Error('Plotly loaded but did not register.'));
    };
    script.onerror = () => {
      restoreDefine();
      reject(new Error('Could not load Plotly.'));
    };
    document.head.appendChild(script);
  });
  plotlyPromise.catch(() => { plotlyPromise = null; });
  return plotlyPromise;
}

function themePlotlyLayout(layout) {
  const base = layout && typeof layout === 'object' ? { ...layout } : {};
  const dark = (document.documentElement.dataset.theme || 'dark') !== 'light';
  if (!base.template) base.template = dark ? 'plotly_dark' : 'plotly_white';
  if (!base.paper_bgcolor) base.paper_bgcolor = 'rgba(0,0,0,0)';
  if (!base.plot_bgcolor) base.plot_bgcolor = 'rgba(0,0,0,0)';
  if (!base.font) base.font = { color: dark ? '#dfe5f2' : '#1c2333', size: 12 };
  base.autosize = true;
  if (!base.margin) base.margin = { l: 56, r: 24, t: 44, b: 48 };
  return base;
}

function makePlotlyOutput(figData, outputType) {
  const wrap = document.createElement('div');
  wrap.className = `output output-${outputType} output-plotly`;
  const plot = document.createElement('div');
  plot.className = 'pf-plotly-plot';
  plot.style.minHeight = '320px';
  wrap.appendChild(plot);
  if (!figData || typeof figData !== 'object') {
    plot.textContent = 'Invalid Plotly figure data.';
    return wrap;
  }
  const traces = Array.isArray(figData.data) ? figData.data : [];
  const layout = themePlotlyLayout(figData.layout || {});
  const config = { responsive: true, displaylogo: false, modeBarButtonsToRemove: ['lasso2d', 'select2d'] };
  loadPlotly().then((Plotly) => {
    try {
      Plotly.newPlot(plot, traces, layout, config);
      if (Array.isArray(figData.frames) && figData.frames.length && typeof Plotly.addFrames === 'function') {
        Plotly.addFrames(plot, figData.frames);
      }
      plot.dataset.plotlyReady = 'true';
      wrap.dataset.plotlyReady = 'true';
    } catch (err) {
      plot.textContent = `Could not render Plotly figure: ${(err && err.message) || err}`;
    }
  }).catch((err) => {
    plot.textContent = `Could not load Plotly: ${(err && err.message) || err}`;
  });
  return wrap;
}

export function refreshPlotlyTheme(container = document) {
  if (!window.Plotly || typeof window.Plotly.relayout !== 'function') return;
  const dark = (document.documentElement.dataset.theme || 'dark') !== 'light';
  container.querySelectorAll('.pf-plotly-plot').forEach((plot) => {
    if (!plot.dataset.plotlyReady) return;
    try {
      window.Plotly.relayout(plot, {
        template: dark ? 'plotly_dark' : 'plotly_white',
        'font.color': dark ? '#dfe5f2' : '#1c2333',
      });
    } catch (err) { /* ignore */ }
  });
}

function sanitizeSvg(svg) {
  try {
    return DOMPurify.sanitize(String(svg == null ? '' : svg), {
      USE_PROFILES: { svg: true, svgFilters: true },
      ADD_TAGS: ['style'],
      ADD_ATTR: ['style'],
    });
  } catch (err) {
    return '';
  }
}

// ---- Widgets ----------------------------------------------------------------

let widgetDispatcher = null;
const widgetRegistry = new Map();

export function setWidgetDispatcher(fn) {
  widgetDispatcher = typeof fn === 'function' ? fn : null;
}

async function dispatchWidgetEvent(payload) {
  if (typeof widgetDispatcher !== 'function') return null;
  try {
    return await widgetDispatcher(payload);
  } catch (err) {
    return null;
  }
}

function makeWidgetLabel(text) {
  const span = document.createElement('span');
  span.className = 'widget-label';
  span.textContent = text || '';
  return span;
}

function renderPlainWidgetOutputs(outEl, outputs) {
  if (!outEl) return;
  outEl.innerHTML = '';
  if (Array.isArray(outputs) && outputs.length) {
    renderOutputs(outEl, outputs);
    enhanceTables(outEl);
    outEl.classList.remove('hidden');
  } else {
    outEl.classList.add('hidden');
  }
}

function renderWidgetControl(model, { onChange = null, registerUpdater = null } = {}) {
  const kind = String(model.kind || 'text');
  const id = String(model.id || '');
  const row = document.createElement('div');
  row.className = `widget-control widget-control-${kind}`;
  row.dataset.widgetId = id;
  row.dataset.widgetKind = kind;
  const description = model.description || '';
  const emit = async (name, value) => {
    if (typeof onChange === 'function') {
      await onChange({ id, name, value });
    }
  };

  if (kind === 'html') {
    const html = document.createElement('div');
    html.className = 'widget-html';
    html.innerHTML = sanitizeHtml(String(model.value == null ? '' : model.value));
    row.appendChild(html);
    if (registerUpdater) registerUpdater((next) => { html.innerHTML = sanitizeHtml(String(next.value == null ? '' : next.value)); });
    return row;
  }
  if (kind === 'label') {
    row.classList.add('widget-label-row');
    row.textContent = String(model.value == null ? '' : model.value);
    if (registerUpdater) registerUpdater((next) => { row.textContent = String(next.value == null ? '' : next.value); });
    return row;
  }
  if (kind === 'int-slider' || kind === 'float-slider') {
    const isFloat = kind === 'float-slider';
    row.appendChild(makeWidgetLabel(description || id));
    const input = document.createElement('input');
    input.type = 'range';
    input.className = 'widget-slider';
    input.min = String(model.min != null ? model.min : 0);
    input.max = String(model.max != null ? model.max : 100);
    input.step = String(model.step != null ? model.step : (isFloat ? 0.1 : 1));
    input.value = String(model.value != null ? model.value : 0);
    input.disabled = !!model.disabled;
    input.setAttribute('aria-label', description || id || 'Slider');
    const readout = document.createElement('span');
    readout.className = 'widget-value-readout';
    readout.textContent = input.value;
    input.addEventListener('input', () => { readout.textContent = input.value; });
    input.addEventListener('change', () => { emit('value', isFloat ? Number(input.value) : parseInt(input.value, 10)); });
    row.append(input, readout);
    if (registerUpdater) {
      registerUpdater((next) => {
        if (next.value != null) {
          input.value = String(next.value);
          readout.textContent = input.value;
        }
        if (next.description != null) row.querySelector('.widget-label').textContent = next.description;
      });
    }
    return row;
  }
  if (kind === 'int-text' || kind === 'float-text' || kind === 'text') {
    row.appendChild(makeWidgetLabel(description || id));
    const input = document.createElement('input');
    input.type = kind === 'text' ? 'text' : 'number';
    input.className = 'widget-input';
    input.value = String(model.value == null ? '' : model.value);
    input.placeholder = String(model.placeholder || '');
    input.disabled = !!model.disabled;
    input.setAttribute('aria-label', description || id || 'Input');
    const commit = () => {
      const raw = input.value;
      if (kind === 'int-text') emit('value', parseInt(raw, 10) || 0);
      else if (kind === 'float-text') emit('value', Number(raw) || 0);
      else emit('value', raw);
    };
    input.addEventListener('change', commit);
    input.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); commit(); } });
    row.appendChild(input);
    if (registerUpdater) {
      registerUpdater((next) => {
        if (next.value != null && document.activeElement !== input) input.value = String(next.value);
        if (next.description != null) row.querySelector('.widget-label').textContent = next.description;
      });
    }
    return row;
  }
  if (kind === 'textarea') {
    row.appendChild(makeWidgetLabel(description || id));
    const area = document.createElement('textarea');
    area.className = 'widget-textarea';
    area.rows = Math.max(2, Number(model.rows) || 4);
    area.value = String(model.value == null ? '' : model.value);
    area.placeholder = String(model.placeholder || '');
    area.disabled = !!model.disabled;
    area.addEventListener('change', () => emit('value', area.value));
    row.appendChild(area);
    if (registerUpdater) registerUpdater((next) => { if (next.value != null) area.value = String(next.value); });
    return row;
  }
  if (kind === 'checkbox' || kind === 'toggle-button') {
    const label = document.createElement('label');
    label.className = 'widget-check-label';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.className = 'widget-checkbox';
    input.checked = !!model.value;
    input.disabled = !!model.disabled;
    input.addEventListener('change', () => emit('value', input.checked));
    label.append(input, makeWidgetLabel(description || id));
    row.appendChild(label);
    if (registerUpdater) registerUpdater((next) => { if (next.value != null) input.checked = !!next.value; });
    return row;
  }
  if (kind === 'dropdown') {
    row.appendChild(makeWidgetLabel(description || id));
    const select = document.createElement('select');
    select.className = 'widget-select';
    select.disabled = !!model.disabled;
    const options = Array.isArray(model.options) ? model.options : [];
    const values = [];
    options.forEach((opt) => {
      const optionEl = document.createElement('option');
      if (opt && typeof opt === 'object') {
        optionEl.textContent = String(opt.label != null ? opt.label : opt.value);
        values.push(opt.value);
      } else {
        optionEl.textContent = String(opt);
        values.push(opt);
      }
      if (String(values[values.length - 1]) === String(model.value)) optionEl.selected = true;
      select.appendChild(optionEl);
    });
    select.addEventListener('change', () => {
      const idx = select.selectedIndex;
      const value = idx >= 0 && idx < values.length ? values[idx] : select.value;
      emit('value', value);
    });
    row.appendChild(select);
    if (registerUpdater) {
      registerUpdater((next) => {
        if (next.options && Array.isArray(next.options)) {
          select.innerHTML = '';
          values.length = 0;
          next.options.forEach((opt) => {
            const optionEl = document.createElement('option');
            if (opt && typeof opt === 'object') {
              optionEl.textContent = String(opt.label != null ? opt.label : opt.value);
              values.push(opt.value);
            } else {
              optionEl.textContent = String(opt);
              values.push(opt);
            }
            if (String(values[values.length - 1]) === String(next.value)) optionEl.selected = true;
            select.appendChild(optionEl);
          });
        } else if (next.value != null) {
          const idx = values.findIndex((v) => String(v) === String(next.value));
          if (idx >= 0) select.selectedIndex = idx;
        }
      });
    }
    return row;
  }
  if (kind === 'button') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-primary btn-sm widget-button';
    btn.textContent = description || 'Run';
    btn.disabled = !!model.disabled;
    btn.addEventListener('click', () => emit('click', true));
    row.appendChild(btn);
    return row;
  }
  row.textContent = `Unsupported widget: ${kind}`;
  return row;
}

function handleWidgetResult(scopeEl, result, updaters) {
  if (!result) return;
  if (result.groupWidget && result.groupWidget.controls && updaters) {
    for (const control of result.groupWidget.controls) {
      const update = updaters.get(control.id);
      if (update) update(control);
    }
  } else if (result.widget && updaters && updaters.get(result.widget.id)) {
    updaters.get(result.widget.id)(result.widget);
  }
  const groupId = result.group || (result.widgetId && result.widgetId);
  if (groupId) {
    const outEl = scopeEl.querySelector(`.pf-widget-out[data-widget-id="${CSS.escape(String(groupId))}"]`);
    if (outEl && result.outputs) renderPlainWidgetOutputs(outEl, result.outputs);
  }
}

function makeWidgetOutput(widgetData, outputType) {
  const wrap = document.createElement('div');
  wrap.className = `output output-${outputType} output-widget`;
  if (!widgetData || typeof widgetData !== 'object') {
    wrap.textContent = 'Invalid widget data.';
    return wrap;
  }
  const kind = String(widgetData.kind || '');

  if (kind === 'interact') {
    wrap.classList.add('widget-group');
    wrap.dataset.widgetId = String(widgetData.id || '');
    wrap.dataset.widgetKind = 'interact';
    const controlsEl = document.createElement('div');
    controlsEl.className = 'widget-controls';
    const updaters = new Map();
    for (const control of Array.isArray(widgetData.controls) ? widgetData.controls : []) {
      const controlEl = renderWidgetControl(control, {
        onChange: async (payload) => {
          const result = await dispatchWidgetEvent(payload);
          handleWidgetResult(wrap, result, updaters);
        },
        registerUpdater: (fn) => updaters.set(String(control.id || ''), fn),
      });
      controlsEl.appendChild(controlEl);
    }
    const outEl = document.createElement('div');
    outEl.className = 'pf-widget-out';
    outEl.dataset.widgetId = String(widgetData.id || '');
    wrap.append(controlsEl, outEl);
    renderPlainWidgetOutputs(outEl, widgetData.outputs || []);
    return wrap;
  }

  if (kind === 'output') {
    const outEl = document.createElement('div');
    outEl.className = 'pf-widget-out';
    outEl.dataset.widgetId = String(widgetData.id || '');
    wrap.appendChild(outEl);
    renderPlainWidgetOutputs(outEl, widgetData.outputs || []);
    return wrap;
  }

  const updaters = new Map();
  const wrapper = document.createElement('div');
  wrapper.className = 'widget-standalone';
  const control = renderWidgetControl(widgetData, {
    onChange: async (payload) => {
      const result = await dispatchWidgetEvent(payload);
      handleWidgetResult(wrap, result, updaters);
    },
    registerUpdater: (fn) => updaters.set(String(widgetData.id || ''), fn),
  });
  const outEl = document.createElement('div');
  outEl.className = 'pf-widget-out hidden';
  outEl.dataset.widgetId = String(widgetData.id || '');
  wrapper.append(control, outEl);
  wrap.appendChild(wrapper);
  return wrap;
}

function pickBundleElement(data, outputType) {
  if (!data || typeof data !== 'object') return null;
  if (data['application/vnd.plotly.v1+json'] && typeof data['application/vnd.plotly.v1+json'] === 'object') {
    return makePlotlyOutput(data['application/vnd.plotly.v1+json'], outputType);
  }
  if (data['application/vnd.pyforge.widget+json'] && typeof data['application/vnd.pyforge.widget+json'] === 'object') {
    return makeWidgetOutput(data['application/vnd.pyforge.widget+json'], outputType);
  }
  if (typeof data['image/png'] === 'string' && data['image/png']) {
    return makeImageOutput(imageUrl(data['image/png']), 'Notebook output');
  }
  if (typeof data['image/svg+xml'] === 'string' && data['image/svg+xml'].trim()) {
    const clean = sanitizeSvg(data['image/svg+xml']);
    if (clean && /<svg\b/i.test(clean)) {
      const div = document.createElement('div');
      div.className = `output output-${outputType} output-svg`;
      div.innerHTML = clean;
      return div;
    }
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
