// Jupyter notebook (.ipynb, nbformat 4.5) import/export helpers.

import { CONFIG } from './config.js';
import { createCell, createNotebookNode, uid } from './storage.js';

export function splitSource(source) {
  const text = String(source == null ? '' : source);
  if (!text) return [];
  const parts = text.match(/[^\n]*\n|[^\n]+$/g);
  return parts || [];
}

function joinText(value) {
  if (Array.isArray(value)) return value.map((line) => String(line)).join('');
  return value == null ? '' : String(value);
}

function normalizeMimeData(data) {
  const out = {};
  if (!data || typeof data !== 'object') return out;
  for (const [mime, value] of Object.entries(data)) {
    if (Array.isArray(value)) out[mime] = value.join('');
    else if (value == null) continue;
    else out[mime] = value;
  }
  return out;
}

function normalizeOutput(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const type = raw.output_type;
  if (type === 'stream') {
    const name = raw.name === 'stderr' ? 'stderr' : 'stdout';
    return { output_type: 'stream', name, text: joinText(raw.text) };
  }
  if (type === 'execute_result' || type === 'pyout') {
    const data = normalizeMimeData(raw.data);
    if (!data['text/plain'] && raw.text != null) data['text/plain'] = joinText(raw.text);
    if (!data['text/html'] && raw.html != null) data['text/html'] = joinText(raw.html);
    if (!data['image/png'] && raw.png != null) data['image/png'] = stripDataUrl(joinText(raw.png), 'image/png');
    if (!data['image/svg+xml'] && raw.svg != null) data['image/svg+xml'] = joinText(raw.svg);
    if (!data['text/latex'] && raw.latex != null) data['text/latex'] = joinText(raw.latex);
    return {
      output_type: 'execute_result',
      execution_count: Number.isFinite(raw.execution_count) ? raw.execution_count : (Number.isFinite(raw.prompt_number) ? raw.prompt_number : null),
      data,
      metadata: raw.metadata && typeof raw.metadata === 'object' ? raw.metadata : {},
    };
  }
  if (type === 'display_data' || type === 'update_display_data') {
    const data = normalizeMimeData(raw.data);
    return {
      output_type: 'display_data',
      data,
      metadata: raw.metadata && typeof raw.metadata === 'object' ? raw.metadata : {},
    };
  }
  if (type === 'error' || type === 'pyerr') {
    return {
      output_type: 'error',
      ename: String(raw.ename || 'Error'),
      evalue: String(raw.evalue || ''),
      traceback: Array.isArray(raw.traceback) ? raw.traceback.map(String) : [String(raw.traceback || '')],
    };
  }
  return null;
}

function stripDataUrl(value, mime) {
  const prefix = `data:${mime};base64,`;
  return typeof value === 'string' && value.startsWith(prefix) ? value.slice(prefix.length) : value;
}

function normalizeCell(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const rawType = raw.cell_type;
  const type = rawType === 'code' ? 'code' : 'markdown';
  const source = joinText(raw.source != null ? raw.source : (raw.input != null ? raw.input : raw.text));
  const cell = {
    id: raw.id ? String(raw.id) : uid('cell'),
    cell_type: type,
    source,
    metadata: raw.metadata && typeof raw.metadata === 'object' ? raw.metadata : {},
  };
  if (type === 'code') {
    cell.outputs = Array.isArray(raw.outputs) ? raw.outputs.map(normalizeOutput).filter(Boolean) : [];
    cell.execution_count = Number.isFinite(raw.execution_count) ? raw.execution_count
      : (Number.isFinite(raw.prompt_number) ? raw.prompt_number : null);
    const metaLang = cell.metadata && cell.metadata.pyforge ? cell.metadata.pyforge.language : '';
    const lang = String(raw.language || metaLang || 'python').toLowerCase();
    cell.language = lang === 'javascript' || lang === 'js' ? 'javascript' : (lang === 'sql' ? 'sql' : 'python');
  }
  return cell;
}

export function parseIpynb(text, filename = 'Untitled.ipynb') {
  if (!String(text || '').trim()) {
    return { ok: true, notebook: createNotebookNode(filename, [createCell('code', '')]), nbformat: 4 };
  }
  let raw;
  try {
    raw = JSON.parse(String(text));
  } catch (err) {
    return { ok: false, error: `That file is not valid JSON: ${err.message}` };
  }
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'That file does not look like a notebook.' };
  }
  let rawCells = null;
  if (Array.isArray(raw.cells)) {
    rawCells = raw.cells;
  } else if (Array.isArray(raw.worksheets) && Array.isArray(raw.worksheets[0]?.cells)) {
    rawCells = raw.worksheets[0].cells;
  }
  if (!rawCells) {
    return { ok: false, error: 'That file has no notebook cells — is it an .ipynb file?' };
  }
  const cells = rawCells.map(normalizeCell).filter(Boolean);
  if (!cells.length) cells.push(createCell('code', ''));
  const node = createNotebookNode(filename, cells);
  if (raw.metadata && typeof raw.metadata === 'object') {
    node.metadata = { ...raw.metadata };
    if (raw.metadata.pyforge && typeof raw.metadata.pyforge === 'object' && raw.metadata.pyforge.kernel_id) {
      node.kernelId = String(raw.metadata.pyforge.kernel_id);
    }
  }
  return { ok: true, notebook: node, nbformat: raw.nbformat || null };
}

function exportOutput(output) {
  if (!output || typeof output !== 'object') return null;
  if (output.output_type === 'stream') {
    return { output_type: 'stream', name: output.name === 'stderr' ? 'stderr' : 'stdout', text: joinText(output.text) };
  }
  if (output.output_type === 'execute_result' || output.output_type === 'display_data') {
    const data = {};
    for (const [mime, value] of Object.entries(output.data || {})) {
      if (value == null) continue;
      data[mime] = value;
    }
    const result = {
      output_type: output.output_type,
      data,
      metadata: output.metadata && typeof output.metadata === 'object' ? output.metadata : {},
    };
    if (output.output_type === 'execute_result') {
      result.execution_count = Number.isFinite(output.execution_count) ? output.execution_count : null;
    }
    return result;
  }
  if (output.output_type === 'error') {
    return {
      output_type: 'error',
      ename: String(output.ename || 'Error'),
      evalue: String(output.evalue || ''),
      traceback: Array.isArray(output.traceback) ? output.traceback.map(String) : [String(output.traceback || '')],
    };
  }
  return null;
}

export function notebookToIpynb(node, info = {}) {
  const cells = (node.cells || []).map((cell) => {
    const type = cell.cell_type === 'markdown' ? 'markdown' : 'code';
    const baseMeta = cell.metadata && typeof cell.metadata === 'object' ? { ...cell.metadata } : {};
    const out = {
      cell_type: type,
      metadata: baseMeta,
      source: splitSource(cell.source),
    };
    if (type === 'code') {
      out.execution_count = Number.isFinite(cell.execution_count) ? cell.execution_count : null;
      out.outputs = (cell.outputs || []).map(exportOutput).filter(Boolean);
      const language = String(cell.language || 'python').toLowerCase();
      if (language === 'javascript' || language === 'sql') {
        out.metadata = {
          ...baseMeta,
          pyforge: { ...(baseMeta.pyforge && typeof baseMeta.pyforge === 'object' ? baseMeta.pyforge : {}), language },
        };
      }
    }
    return out;
  });

  const existing = node.metadata && typeof node.metadata === 'object' ? node.metadata : {};
  const metadata = {
    ...existing,
    kernelspec: {
      display_name: 'Python 3 (Pyodide)',
      language: 'python',
      name: 'python3',
    },
    language_info: {
      name: 'python',
      version: info.pythonVersion || CONFIG.pythonVersion,
      mimetype: 'text/x-python',
      file_extension: '.py',
    },
    pyforge: {
      ...(existing.pyforge && typeof existing.pyforge === 'object' ? existing.pyforge : {}),
      version: CONFIG.appVersion,
      exported_at: new Date().toISOString(),
      ...(node.kernelId ? { kernel_id: String(node.kernelId) } : {}),
    },
  };

  return {
    cells,
    metadata,
    nbformat: 4,
    nbformat_minor: 5,
  };
}

export function notebookToJson(node, info = {}) {
  return `${JSON.stringify(notebookToIpynb(node, info), null, 1)}\n`;
}

export function notebookToPython(node) {
  const lines = [];
  for (const cell of node.cells || []) {
    const source = String(cell.source || '').replace(/\s+$/, '');
    if (!source.trim()) continue;
    if (cell.cell_type === 'markdown') {
      lines.push('# %% [markdown]');
      for (const line of source.split('\n')) lines.push(`# ${line}`.trimEnd());
    } else {
      lines.push('# %%');
      lines.push(source);
    }
    lines.push('');
  }
  return `${lines.join('\n').replace(/\n+$/, '')}\n`;
}
