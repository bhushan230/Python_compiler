// PyForge application glue: workspace UI, notebook cells, file views,
// runtime wiring, packages panel, autosave, theme and dialogs.

import {
  CONFIG,
  BLOCKED_LIBRARIES,
  QUICK_PACKAGES,
  blockedMessageFor,
} from './config.js';
import { icon, logoMarkup, fileIcon } from './icons.js';
import {
  createCell,
  createFolderNode,
  createFileNode,
  createNotebookNode,
  findNode,
  findParent,
  getNodePath,
  collectFilesMap,
  findNodeByPath,
  sanitizeName,
  validateName,
  uniqueChildName,
  ensureExtension,
  fileLanguage,
  fileKind,
  loadWorkspace,
  saveWorkspace,
  seedWorkspace,
} from './storage.js';
import { parseIpynb, notebookToJson, notebookToPython } from './ipynb.js';
import {
  loadMonaco,
  createCellEditor,
  createFileEditor,
  setMonacoTheme,
  autoSizeCellEditor,
} from './monaco.js';
import {
  renderMarkdown,
  renderOutputs,
  stripAnsi,
  outputIsError,
} from './render.js';
import { RuntimeClient } from './runtime.js';

const $ = (id) => document.getElementById(id);
const SCRIPT_PREFIX = '__script__:';

const state = {
  workspace: null,
  runtime: null,
  monacoReady: false,
  cellViews: new Map(),
  fileView: null,
  activeCellId: null,
  mdEditing: new Set(),
  runningCells: new Set(),
  runAllToken: 0,
  dirty: false,
  saveTimer: null,
  saveSeq: 0,
  stdin: null,
  fileRun: { active: false, token: 0, cellId: null, liveEl: null },
  fileRunSeq: 0,
  packagesOpen: false,
  lastPackages: null,
  readyToastShown: false,
  syncingEditor: false,
  booted: false,
};

let dialogResolve = null;
let dialogContext = null;

// ---- small helpers ---------------------------------------------------------

function hydrateIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach((el) => {
    if (el.dataset.iconDone === '1') return;
    const size = Number(el.dataset.iconSize || 16);
    el.innerHTML = icon(el.dataset.icon, size);
    el.dataset.iconDone = '1';
  });
}

function toast(message, type = 'info', ms = 3600) {
  const container = $('toasts');
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  const ic = type === 'success' ? 'check' : type === 'error' ? 'alert' : 'info';
  el.innerHTML = `<span class="toast-icon">${icon(ic, 16)}</span><span class="toast-msg"></span>`;
  el.querySelector('.toast-msg').textContent = String(message);
  container.appendChild(el);
  let removed = false;
  const remove = () => {
    if (removed) return;
    removed = true;
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 200);
  };
  const timer = setTimeout(remove, ms);
  el.addEventListener('click', () => {
    clearTimeout(timer);
    remove();
  });
  return el;
}

function activeNode() {
  const id = state.workspace && state.workspace.activeFileId;
  if (!id) return null;
  const found = findNode(state.workspace.root, id);
  return found ? found.node : null;
}

function activeNotebook() {
  const node = activeNode();
  return node && node.type === 'notebook' ? node : null;
}

function sortChildren(children) {
  return [...(children || [])].sort((a, b) => {
    const af = a.type === 'folder' ? 0 : 1;
    const bf = b.type === 'folder' ? 0 : 1;
    if (af !== bf) return af - bf;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });
}

function walkNotebooks(node, fn) {
  if (!node) return;
  if (node.type === 'notebook') fn(node);
  if (node.type === 'folder' && Array.isArray(node.children)) {
    for (const child of node.children) walkNotebooks(child, fn);
  }
}

function findCellAnywhere(cellId) {
  let found = null;
  walkNotebooks(state.workspace.root, (notebook) => {
    if (found) return;
    const cell = (notebook.cells || []).find((c) => c.id === cellId);
    if (cell) found = { notebook, cell };
  });
  return found;
}

function firstOpenableNode() {
  const notebooks = [];
  const files = [];
  (function walk(node) {
    if (!node) return;
    if (node.type === 'notebook') notebooks.push(node);
    else if (node.type === 'file') files.push(node);
    else if (node.type === 'folder' && Array.isArray(node.children)) {
      for (const child of sortChildren(node.children)) walk(child);
    }
  })(state.workspace.root);
  return notebooks[0] || files[0] || null;
}

function collectSubtreeIds(node, out = []) {
  out.push(node.id);
  if (Array.isArray(node.children)) for (const child of node.children) collectSubtreeIds(child, out);
  return out;
}

function fileKindLabel(name) {
  const kind = fileKind(name);
  const labels = {
    notebook: 'Notebook',
    python: 'Python',
    csv: 'CSV',
    json: 'JSON',
    markdown: 'Markdown',
  };
  return labels[kind] || (fileLanguage(name) === 'plaintext' ? 'Text' : fileLanguage(name));
}

// ---- theme ----------------------------------------------------------------

function prefersLight() {
  return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches);
}

function effectiveTheme() {
  const pref = state.workspace && state.workspace.settings ? state.workspace.settings.theme : 'auto';
  if (pref === 'light' || pref === 'dark') return pref;
  return prefersLight() ? 'light' : 'dark';
}

function applyTheme() {
  const theme = effectiveTheme();
  document.documentElement.dataset.theme = theme;
  const btn = $('btn-theme');
  if (btn) {
    btn.innerHTML = icon(theme === 'dark' ? 'sun' : 'moon', 17);
    btn.title = theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
  }
  if (state.monacoReady) setMonacoTheme(theme);
}

function toggleTheme() {
  const next = effectiveTheme() === 'dark' ? 'light' : 'dark';
  state.workspace.settings.theme = next;
  applyTheme();
  markDirty();
}

// ---- save / autosave --------------------------------------------------------

function setSaveStatus(text, cls = '') {
  const el = $('save-status');
  if (!el) return;
  el.textContent = text;
  el.className = `save-status ${cls}`.trim();
}

function markDirty() {
  if (!state.workspace) return;
  state.dirty = true;
  setSaveStatus('Unsaved changes', '');
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(() => {
    flushSave();
  }, CONFIG.limits.autosaveDelayMs);
}

async function flushSave() {
  clearTimeout(state.saveTimer);
  state.saveTimer = null;
  if (!state.workspace) return { ok: false };
  const seq = ++state.saveSeq;
  setSaveStatus('Saving…', 'saving');
  const result = await saveWorkspace(state.workspace);
  if (seq !== state.saveSeq) return result;
  if (result.ok) {
    state.dirty = false;
    const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    setSaveStatus(`Saved ${time}`, '');
  } else {
    setSaveStatus('Save failed', '');
    toast('Could not save the workspace — browser storage may be full.', 'error', 5000);
  }
  return result;
}

async function saveNow() {
  const result = await flushSave();
  if (result && result.ok) toast('Workspace saved', 'success', 1600);
}

// ---- dialogs ----------------------------------------------------------------

function openDialog(opts) {
  return new Promise((resolve) => {
    if (dialogResolve) closeDialog(null);
    dialogResolve = resolve;
    dialogContext = { mode: opts.mode || 'prompt', validate: opts.validate || null };
    $('dialog-title').textContent = opts.title || '';
    const msg = $('dialog-message');
    msg.textContent = opts.message || '';
    msg.classList.toggle('hidden', !opts.message);
    const labelEl = $('dialog-label');
    const input = $('dialog-input');
    if (dialogContext.mode === 'prompt') {
      labelEl.classList.remove('hidden');
      $('dialog-label-text').textContent = opts.label || 'Name';
      input.value = opts.value || '';
      input.disabled = false;
    } else {
      labelEl.classList.add('hidden');
      input.value = '';
    }
    const err = $('dialog-error');
    err.textContent = '';
    err.classList.add('hidden');
    const confirm = $('dialog-confirm');
    confirm.textContent = opts.confirmText || 'OK';
    confirm.classList.toggle('btn-danger', !!opts.danger);
    confirm.classList.toggle('btn-primary', !opts.danger);
    $('dialog-cancel').textContent = opts.cancelText || 'Cancel';
    $('modal-dialog').classList.remove('hidden');
    setTimeout(() => {
      if (dialogContext && dialogContext.mode === 'prompt') {
        input.focus();
        input.select();
      } else {
        confirm.focus();
      }
    }, 30);
  });
}

function closeDialog(value) {
  $('modal-dialog').classList.add('hidden');
  const resolve = dialogResolve;
  dialogResolve = null;
  dialogContext = null;
  if (resolve) resolve(value);
}

function confirmDialog() {
  if (!dialogResolve || !dialogContext) return;
  const input = $('dialog-input');
  if (dialogContext.mode === 'prompt') {
    const raw = input.value;
    const error = dialogContext.validate ? dialogContext.validate(raw) : null;
    if (error) {
      const errEl = $('dialog-error');
      errEl.textContent = error;
      errEl.classList.remove('hidden');
      input.classList.add('shake');
      setTimeout(() => input.classList.remove('shake'), 300);
      input.focus();
      return;
    }
    closeDialog(raw);
  } else {
    closeDialog(true);
  }
}

// ---- tree -------------------------------------------------------------------

function buildTreeRow(node, depth, expanded, activeId) {
  const row = document.createElement('div');
  row.className = `tree-row${node.id === activeId ? ' active' : ''}`;
  row.dataset.id = node.id;
  row.setAttribute('role', 'treeitem');
  row.tabIndex = -1;
  row.style.paddingLeft = `${5 + depth * 14}px`;
  const isFolder = node.type === 'folder';
  if (isFolder) row.setAttribute('aria-expanded', expanded ? 'true' : 'false');

  const chev = document.createElement('span');
  chev.className = `tree-chevron${isFolder ? '' : ' leaf'}`;
  if (isFolder) chev.innerHTML = icon(expanded ? 'chevronDown' : 'chevronRight', 13);

  const ic = document.createElement('span');
  ic.className = 'tree-icon';
  ic.innerHTML = fileIcon(node, expanded);

  const name = document.createElement('span');
  name.className = 'tree-name';
  name.textContent = node.name;
  name.title = node.name;

  const actions = document.createElement('div');
  actions.className = 'tree-actions';
  const mkAction = (act, label, cls, iconName) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `icon-btn${cls ? ` ${cls}` : ''}`;
    btn.dataset.treeAction = act;
    btn.title = label;
    btn.setAttribute('aria-label', `${label} ${node.name}`);
    btn.innerHTML = icon(iconName, 13);
    return btn;
  };
  actions.append(
    mkAction('rename', 'Rename', '', 'pencil'),
    mkAction('delete', 'Delete', 'tree-delete', 'trash'),
  );

  row.append(chev, ic, name, actions);
  return row;
}

function renderTree() {
  const tree = $('file-tree');
  if (!tree || !state.workspace) return;
  tree.innerHTML = '';
  const ws = state.workspace;
  const activeId = ws.activeFileId;
  const expanded = new Set(ws.expandedFolders || []);

  if (!ws.root.children.length) {
    const empty = document.createElement('div');
    empty.className = 'tree-empty';
    empty.textContent = 'No files yet. Create a notebook with the buttons above, or upload a .ipynb / .py file.';
    tree.appendChild(empty);
    return;
  }

  const frag = document.createDocumentFragment();
  const addFolderChildren = (folder, depth) => {
    for (const child of sortChildren(folder.children)) {
      if (child.type === 'folder') {
        const isOpen = expanded.has(child.id);
        frag.appendChild(buildTreeRow(child, depth, isOpen, activeId));
        if (isOpen) addFolderChildren(child, depth + 1);
      } else {
        frag.appendChild(buildTreeRow(child, depth, false, activeId));
      }
    }
  };
  addFolderChildren(ws.root, 0);
  tree.appendChild(frag);
}

function toggleFolder(id) {
  const list = state.workspace.expandedFolders || (state.workspace.expandedFolders = []);
  const idx = list.indexOf(id);
  if (idx >= 0) list.splice(idx, 1);
  else list.push(id);
  renderTree();
  markDirty();
}

// ---- name validation / rename ----------------------------------------------

function validateNodeName(raw, node, parent) {
  const err = validateName(raw);
  if (err) return { error: err };
  let name = sanitizeName(String(raw), 'Untitled');
  if (node && node.type === 'notebook') name = ensureExtension(name, '.ipynb');
  const nameErr = validateName(name);
  if (nameErr) return { error: nameErr };
  const clash = (parent.children || []).some(
    (c) => c.id !== (node && node.id) && c.name.toLowerCase() === name.toLowerCase(),
  );
  if (clash) return { error: 'A file or folder with that name already exists here.' };
  return { name };
}

function updateActiveDocHeader(node) {
  $('doc-title').value = node.name;
  $('doc-kind').textContent = node.type === 'notebook' ? 'Notebook' : fileKindLabel(node.name);
  if (state.fileView && state.fileView.nodeId === node.id) {
    $('file-view-name').textContent = getNodePath(state.workspace.root, node.id) || node.name;
    $('file-view-meta').textContent = fileLanguage(node.name);
    const isPython = node.name.toLowerCase().endsWith('.py');
    const runBtn = $('btn-run-script');
    if (runBtn) runBtn.classList.toggle('hidden', !isPython);
    const editor = state.fileView.editor;
    if (editor && editor.getModel && window.monaco && window.monaco.editor) {
      window.monaco.editor.setModelLanguage(editor.getModel(), fileLanguage(node.name));
    }
  }
}

async function renameNode(node) {
  const parent = findParent(state.workspace.root, node.id);
  if (!parent) return;
  const raw = await openDialog({
    mode: 'prompt',
    title: node.type === 'folder' ? 'Rename folder' : 'Rename file',
    label: 'Name',
    value: node.name,
    confirmText: 'Rename',
    validate: (value) => {
      const res = validateNodeName(value, node, parent);
      return res.error || null;
    },
  });
  if (raw == null) return;
  const res = validateNodeName(raw, node, parent);
  if (res.error || !res.name) return;
  node.name = res.name;
  if (state.workspace.activeFileId === node.id) updateActiveDocHeader(node);
  renderTree();
  markDirty();
}

async function commitTitleRename() {
  const node = activeNode();
  const input = $('doc-title');
  if (!node) return;
  if (input.value === node.name) return;
  const parent = findParent(state.workspace.root, node.id);
  if (!parent) return;
  const res = validateNodeName(input.value, node, parent);
  if (res.error || !res.name) {
    toast(res.error || 'That name is not valid.', 'error', 3200);
    input.value = node.name;
    return;
  }
  node.name = res.name;
  updateActiveDocHeader(node);
  renderTree();
  markDirty();
}

async function deleteNode(node) {
  const parent = findParent(state.workspace.root, node.id);
  if (!parent) return;
  const what = node.type === 'folder'
    ? `the folder "${node.name}" and everything inside it`
    : `"${node.name}"`;
  const ok = await openDialog({
    mode: 'confirm',
    title: `Delete ${node.type === 'folder' ? 'folder' : 'file'}?`,
    message: `Delete ${what}? This cannot be undone.`,
    confirmText: 'Delete',
    danger: true,
  });
  if (!ok) return;
  const removedIds = new Set(collectSubtreeIds(node));
  parent.children = parent.children.filter((c) => c.id !== node.id);
  if (state.workspace.activeFileId && removedIds.has(state.workspace.activeFileId)) {
    state.workspace.activeFileId = null;
    const next = firstOpenableNode();
    if (next) {
      state.workspace.activeFileId = next.id;
      showNode(next);
    } else {
      showEmpty();
    }
  } else if (state.fileView && removedIds.has(state.fileView.nodeId)) {
    disposeFileView();
  }
  if (state.stdin && removedIds.has(state.stdin.cellId)) removeStdinRow();
  renderTree();
  markDirty();
  toast(`Deleted ${node.name}`, 'info', 2000);
}

// ---- file operations --------------------------------------------------------

function createNewNotebook() {
  const ws = state.workspace;
  const name = uniqueChildName(ws.root, 'Untitled.ipynb');
  const node = createNotebookNode(name);
  ws.root.children.push(node);
  renderTree();
  openNode(node.id);
  markDirty();
  toast(`Created ${name}`, 'success', 2000);
}

function createNewFile() {
  const ws = state.workspace;
  const name = uniqueChildName(ws.root, 'untitled.txt');
  const node = createFileNode(name, '');
  ws.root.children.push(node);
  renderTree();
  openNode(node.id);
  markDirty();
  toast(`Created ${name}`, 'success', 2000);
}

function createNewFolder() {
  const ws = state.workspace;
  const name = uniqueChildName(ws.root, 'New Folder');
  const folder = createFolderNode(name);
  ws.root.children.push(folder);
  if (!ws.expandedFolders.includes(folder.id)) ws.expandedFolders.push(folder.id);
  renderTree();
  markDirty();
  renameNode(folder);
}

function downloadText(filename, text, mime = 'text/plain') {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
    a.remove();
  }, 1500);
}

function pythonVersionForExport() {
  return (state.runtime && state.runtime.info && state.runtime.info.pythonVersion) || CONFIG.pythonVersion;
}

function downloadActive() {
  const node = activeNode();
  if (!node) {
    toast('Nothing to download — open a notebook or file first.', 'info', 2400);
    return;
  }
  if (node.type === 'notebook') {
    const json = notebookToJson(node, { pythonVersion: pythonVersionForExport() });
    downloadText(node.name.toLowerCase().endsWith('.ipynb') ? node.name : `${node.name}.ipynb`, json, 'application/x-ipynb+json');
    toast(`Downloaded ${node.name}`, 'success', 2200);
  } else {
    downloadText(node.name, node.content || '', 'text/plain');
    toast(`Downloaded ${node.name}`, 'success', 2200);
  }
}

function exportNotebookPython() {
  const node = activeNotebook();
  if (!node) return;
  const base = node.name.replace(/\.ipynb$/i, '') || 'notebook';
  downloadText(`${base}.py`, notebookToPython(node), 'text/x-python');
  toast(`Exported ${base}.py`, 'success', 2200);
}

async function handleUpload(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  let added = 0;
  let lastNode = null;
  for (const file of files) {
    if (file.size > CONFIG.limits.maxUploadBytes) {
      toast(`${file.name} is larger than 2 MB — skipped.`, 'error');
      continue;
    }
    let text;
    try {
      text = await file.text();
    } catch (err) {
      toast(`Could not read ${file.name}.`, 'error');
      continue;
    }
    if (text.includes('\u0000')) {
      toast(`${file.name} looks like a binary file — only text files are supported.`, 'error');
      continue;
    }
    const base = sanitizeName(file.name, 'uploaded.txt');
    if (base.toLowerCase().endsWith('.ipynb')) {
      const parsed = parseIpynb(text, base);
      if (!parsed.ok) {
        toast(`${file.name}: ${parsed.error}`, 'error', 5000);
        continue;
      }
      const name = uniqueChildName(state.workspace.root, base);
      parsed.notebook.name = name;
      state.workspace.root.children.push(parsed.notebook);
      lastNode = parsed.notebook;
      added += 1;
    } else {
      const name = uniqueChildName(state.workspace.root, base);
      const node = createFileNode(name, text);
      state.workspace.root.children.push(node);
      lastNode = node;
      added += 1;
    }
  }
  $('file-upload').value = '';
  if (added) {
    renderTree();
    markDirty();
    if (lastNode) openNode(lastNode.id);
    toast(`Added ${added} file${added === 1 ? '' : 's'}.`, 'success', 2400);
  }
}

// Apply files written or changed inside Python back into the workspace tree.
function applyFsFiles(fsFiles) {
  if (!fsFiles || typeof fsFiles !== 'object') return;
  let changed = false;
  const ws = state.workspace;
  for (const [rawPath, content] of Object.entries(fsFiles)) {
    if (typeof content !== 'string') continue;
    const parts = String(rawPath).split('/').filter(Boolean);
    if (!parts.length || parts.some((p) => p === '.' || p === '..')) continue;
    const path = parts.join('/');
    const existing = findNodeByPath(ws.root, path);
    if (existing && existing.type === 'file') {
      if (existing.content !== content) {
        existing.content = content;
        changed = true;
        if (state.fileView && state.fileView.nodeId === existing.id && state.fileView.editor) {
          if (state.fileView.editor.getValue() !== content) {
            state.syncingEditor = true;
            state.fileView.editor.setValue(content);
            state.syncingEditor = false;
          }
        }
      }
    } else if (!existing) {
      let parent = ws.root;
      let ok = true;
      for (let i = 0; i < parts.length - 1; i += 1) {
        let next = parent.children.find((c) => c.type === 'folder' && c.name === parts[i]);
        if (!next) {
          next = createFolderNode(parts[i]);
          parent.children.push(next);
        }
        parent = next;
      }
      if (!ok) continue;
      const fileName = sanitizeName(parts[parts.length - 1], 'file.txt');
      const name = uniqueChildName(parent, fileName);
      parent.children.push(createFileNode(name, content));
      changed = true;
    }
  }
  if (changed) {
    renderTree();
    markDirty();
  }
}

// ---- notebook rendering -----------------------------------------------------

function refreshNotebookMeta() {
  const node = activeNotebook();
  const meta = $('nb-meta');
  if (!node) {
    meta.textContent = '';
    return;
  }
  const code = node.cells.filter((c) => c.cell_type === 'code').length;
  const md = node.cells.length - code;
  meta.textContent = `${code} code cell${code === 1 ? '' : 's'} · ${md} markdown`;
}

function disposeCellViews() {
  for (const view of state.cellViews.values()) {
    try {
      if (view.editor) view.editor.dispose();
      if (view.mdEditor) view.mdEditor.dispose();
    } catch (err) {
      /* editor already disposed */
    }
  }
  state.cellViews.clear();
  state.mdEditing.clear();
  state.activeCellId = null;
  $('cells').innerHTML = '';
}

function setActiveCell(cellId) {
  if (!cellId) return;
  state.activeCellId = cellId;
  for (const [id, view] of state.cellViews) {
    view.el.classList.toggle('active', id === cellId);
  }
}

function renderCellOutputs(view) {
  const outputs = Array.isArray(view.cell.outputs) ? view.cell.outputs : [];
  view.outputsEl.innerHTML = '';
  view.liveEl = null;
  if (!outputs.length) {
    view.outputsEl.classList.add('hidden');
    view.el.classList.remove('has-error');
    return;
  }
  renderOutputs(view.outputsEl, outputs);
  view.outputsEl.classList.toggle('hidden', view.outputsEl.childElementCount === 0);
  view.el.classList.toggle('has-error', outputIsError(outputs));
}

function setExecLabel(view) {
  if (state.runningCells.has(view.cell.id)) {
    view.execEl.textContent = '[*]';
  } else {
    view.execEl.textContent = view.cell.execution_count != null ? `[${view.cell.execution_count}]` : '[ ]';
  }
}

function startCellRunUi(view) {
  view.el.classList.remove('has-error');
  view.el.classList.add('running');
  view.runBtn.disabled = true;
  view.runBtn.innerHTML = '<span class="spinner"></span>';
  view.execEl.textContent = '[*]';
  view.outputsEl.classList.remove('hidden');
  view.outputsEl.innerHTML = '';
  const wrap = document.createElement('div');
  wrap.className = 'outputs-live';
  const pre = document.createElement('pre');
  pre.className = 'live-stream';
  wrap.appendChild(pre);
  view.outputsEl.appendChild(wrap);
  view.liveEl = pre;
}

function buildCellView(node, cell, afterEl = null) {
  const isCode = cell.cell_type === 'code';
  const el = document.createElement('div');
  el.className = `cell ${isCode ? 'cell-code' : 'cell-markdown'}`;
  el.dataset.cellId = cell.id;
  el.dataset.cellType = cell.cell_type;

  if (isCode) {
    el.innerHTML = `
      <div class="cell-gutter">
        <button class="run-btn" type="button" title="Run cell (Shift+Enter)" aria-label="Run cell"></button>
        <span class="exec-count"></span>
      </div>
      <div class="cell-main">
        <div class="cell-editor"></div>
        <div class="cell-outputs hidden"></div>
        <div class="cell-footer">
          <button class="icon-btn" type="button" data-act="add-code" title="Add code cell below" aria-label="Add code cell below">${icon('plus', 15)}</button>
          <button class="icon-btn" type="button" data-act="move-up" title="Move cell up" aria-label="Move cell up">${icon('arrowUp', 15)}</button>
          <button class="icon-btn" type="button" data-act="move-down" title="Move cell down" aria-label="Move cell down">${icon('arrowDown', 15)}</button>
          <span class="cell-footer-sep"></span>
          <button class="icon-btn cell-delete" type="button" data-act="delete" title="Delete cell" aria-label="Delete cell">${icon('trash', 15)}</button>
        </div>
      </div>`;
  } else {
    el.innerHTML = `
      <div class="cell-gutter">
        <span class="md-badge">MD</span>
      </div>
      <div class="cell-main">
        <div class="md-rendered markdown-body"></div>
        <div class="cell-editor md-editor hidden"></div>
        <div class="cell-footer">
          <button class="icon-btn" type="button" data-act="edit-md" title="Edit Markdown (or double-click)" aria-label="Edit Markdown">${icon('pencil', 15)}</button>
          <button class="icon-btn" type="button" data-act="add-code" title="Add code cell below" aria-label="Add code cell below">${icon('plus', 15)}</button>
          <button class="icon-btn" type="button" data-act="move-up" title="Move cell up" aria-label="Move cell up">${icon('arrowUp', 15)}</button>
          <button class="icon-btn" type="button" data-act="move-down" title="Move cell down" aria-label="Move cell down">${icon('arrowDown', 15)}</button>
          <span class="cell-footer-sep"></span>
          <button class="icon-btn cell-delete" type="button" data-act="delete" title="Delete cell" aria-label="Delete cell">${icon('trash', 15)}</button>
        </div>
      </div>`;
  }

  const view = {
    node,
    cell,
    el,
    gutterEl: el.querySelector('.cell-gutter'),
    mainEl: el.querySelector('.cell-main'),
    footerEl: el.querySelector('.cell-footer'),
    editorEl: el.querySelector('.cell-editor'),
    renderedEl: el.querySelector('.md-rendered'),
    outputsEl: el.querySelector('.cell-outputs'),
    runBtn: el.querySelector('.run-btn'),
    execEl: el.querySelector('.exec-count'),
    editor: null,
    mdEditor: null,
    liveEl: null,
  };

  state.cellViews.set(cell.id, view);

  el.addEventListener('click', (event) => {
    const actBtn = event.target.closest('[data-act]');
    if (actBtn) {
      event.stopPropagation();
      handleCellAction(view, actBtn.dataset.act);
      return;
    }
    if (event.target.closest('.run-btn')) {
      event.stopPropagation();
      setActiveCell(cell.id);
      runCell(cell.id, { advance: false });
      return;
    }
    setActiveCell(cell.id);
  });

  if (afterEl && afterEl.parentNode) afterEl.after(el);
  else $('cells').appendChild(el);

  if (isCode) {
    setExecLabel(view);
    view.editor = createCellEditor(view.editorEl, {
      value: cell.source || '',
      language: 'python',
      ariaLabel: 'Python code cell',
      onRun: (mode) => {
        if (mode === 'advance') runCell(cell.id, { advance: true });
        else if (mode === 'insert') runCell(cell.id, { advance: false, insert: true });
        else runCell(cell.id, { advance: false });
      },
      onSave: () => saveNow(),
      onFocus: () => setActiveCell(cell.id),
    });
    view.editor.onDidChangeModelContent(() => {
      cell.source = view.editor.getValue();
      markDirty();
    });
    renderCellOutputs(view);
    if (state.runningCells.has(cell.id)) startCellRunUi(view);
  } else {
    view.renderedEl.addEventListener('dblclick', () => beginMarkdownEdit(view));
    renderMarkdownCell(view);
  }
  return view;
}

function renderNotebook(node) {
  $('cells').innerHTML = '';
  state.cellViews.clear();
  state.mdEditing.clear();
  state.activeCellId = null;
  for (const cell of node.cells) buildCellView(node, cell, null);
  refreshNotebookMeta();
}

function renderMarkdownCell(view) {
  const cell = view.cell;
  const editing = state.mdEditing.has(cell.id);
  if (editing) {
    view.el.classList.add('editing');
    view.renderedEl.classList.add('hidden');
    view.editorEl.classList.remove('hidden');
    if (!view.mdEditor) {
      view.mdEditor = createCellEditor(view.editorEl, {
        value: cell.source || '',
        language: 'markdown',
        ariaLabel: 'Markdown cell',
        onRun: (mode) => {
          commitMarkdown(view);
          if (mode === 'advance') advanceFromCell(view);
          else if (mode === 'insert') addCellAfter(view, 'code');
          else focusCellView(view);
        },
        onSave: () => saveNow(),
        onFocus: () => setActiveCell(cell.id),
      });
      view.mdEditor.onDidChangeModelContent(() => {
        cell.source = view.mdEditor.getValue();
        markDirty();
      });
    }
    autoSizeCellEditor(view.mdEditor, view.editorEl);
    view.mdEditor.focus();
    view.mdEditor.layout();
  } else {
    view.el.classList.remove('editing');
    view.editorEl.classList.add('hidden');
    view.renderedEl.classList.remove('hidden');
    const html = renderMarkdown(cell.source || '');
    if (html.trim()) {
      view.renderedEl.innerHTML = html;
      view.renderedEl.classList.remove('md-empty');
    } else {
      view.renderedEl.textContent = 'Empty Markdown cell — double-click to edit.';
      view.renderedEl.classList.add('md-empty');
    }
  }
}

function beginMarkdownEdit(view) {
  if (state.mdEditing.has(view.cell.id)) return;
  state.mdEditing.add(view.cell.id);
  setActiveCell(view.cell.id);
  renderMarkdownCell(view);
}

function commitMarkdown(view) {
  if (!state.mdEditing.has(view.cell.id)) return;
  if (view.mdEditor) view.cell.source = view.mdEditor.getValue();
  state.mdEditing.delete(view.cell.id);
  renderMarkdownCell(view);
  markDirty();
}

function focusCellView(view) {
  if (!view) return;
  if (view.cell.cell_type === 'code') {
    if (view.editor) view.editor.focus();
  } else if (state.mdEditing.has(view.cell.id)) {
    if (view.mdEditor) view.mdEditor.focus();
  } else {
    setActiveCell(view.cell.id);
  }
}

function advanceFromCell(view) {
  if (!view) return;
  const nextEl = view.el.nextElementSibling;
  if (nextEl) {
    const nextView = state.cellViews.get(nextEl.dataset.cellId);
    if (nextView) {
      setActiveCell(nextView.cell.id);
      focusCellView(nextView);
      nextEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      return;
    }
  }
  addCellAfter(view, 'code');
}

function addCellAfter(view, type) {
  const node = activeNotebook();
  if (!node) return null;
  const cell = createCell(type, '');
  let idx = node.cells.length;
  if (view && view.cell) {
    const i = node.cells.indexOf(view.cell);
    if (i >= 0) idx = i + 1;
  }
  node.cells.splice(idx, 0, cell);
  const newView = buildCellView(node, cell, view ? view.el : null);
  refreshNotebookMeta();
  markDirty();
  setActiveCell(cell.id);
  setTimeout(() => {
    if (cell.cell_type === 'code') {
      if (newView.editor) newView.editor.focus();
    } else {
      beginMarkdownEdit(newView);
    }
    newView.el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, 30);
  return newView;
}

function addCellAtEnd(type) {
  const node = activeNotebook();
  if (!node) return null;
  const cellsEl = $('cells');
  const cell = createCell(type, '');
  node.cells.push(cell);
  const newView = buildCellView(node, cell, cellsEl.lastElementChild);
  refreshNotebookMeta();
  markDirty();
  setActiveCell(cell.id);
  setTimeout(() => {
    if (type === 'code') {
      if (newView.editor) newView.editor.focus();
    } else {
      beginMarkdownEdit(newView);
    }
    newView.el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, 30);
  return newView;
}

function handleCellAction(view, act) {
  switch (act) {
    case 'add-code':
      addCellAfter(view, 'code');
      break;
    case 'edit-md':
      beginMarkdownEdit(view);
      break;
    case 'move-up':
      moveCell(view, -1);
      break;
    case 'move-down':
      moveCell(view, 1);
      break;
    case 'delete':
      deleteCell(view.cell.id);
      break;
    default:
      break;
  }
}

function moveCell(view, dir) {
  const node = activeNotebook();
  if (!node) return;
  const idx = node.cells.indexOf(view.cell);
  const swapIdx = idx + dir;
  if (idx < 0 || swapIdx < 0 || swapIdx >= node.cells.length) return;
  const [moved] = node.cells.splice(idx, 1);
  node.cells.splice(swapIdx, 0, moved);
  if (dir < 0) {
    const prev = view.el.previousElementSibling;
    if (prev) prev.before(view.el);
  } else {
    const next = view.el.nextElementSibling;
    if (next) next.after(view.el);
  }
  markDirty();
}

function deleteCell(cellId) {
  const node = activeNotebook();
  if (!node) return;
  const idx = node.cells.findIndex((c) => c.id === cellId);
  if (idx < 0) return;
  const view = state.cellViews.get(cellId);
  node.cells.splice(idx, 1);
  state.mdEditing.delete(cellId);
  if (view) {
    try {
      if (view.editor) view.editor.dispose();
      if (view.mdEditor) view.mdEditor.dispose();
    } catch (err) {
      /* disposed */
    }
    view.el.remove();
    state.cellViews.delete(cellId);
  }
  if (state.activeCellId === cellId) state.activeCellId = null;
  if (state.stdin && state.stdin.cellId === cellId) removeStdinRow();
  refreshNotebookMeta();
  markDirty();
}

function resetExecutionCounts() {
  if (!state.workspace) return;
  walkNotebooks(state.workspace.root, (notebook) => {
    for (const cell of notebook.cells || []) {
      if (cell.cell_type === 'code') cell.execution_count = null;
    }
  });
  for (const view of state.cellViews.values()) {
    setExecLabel(view);
  }
  markDirty();
}

function clearOutputs() {
  const node = activeNotebook();
  if (!node) return;
  for (const cell of node.cells) {
    if (cell.cell_type !== 'code') continue;
    if (state.runningCells.has(cell.id)) continue;
    cell.outputs = [];
    cell.execution_count = null;
    const view = state.cellViews.get(cell.id);
    if (view) {
      view.execEl.textContent = '[ ]';
      renderCellOutputs(view);
    }
  }
  markDirty();
  toast('Outputs cleared.', 'info', 1800);
}

// ---- stdin ------------------------------------------------------------------

function removeStdinRow() {
  if (state.stdin && state.stdin.row) state.stdin.row.remove();
  state.stdin = null;
}

function showStdinRow(container, cellId) {
  removeStdinRow();
  const row = document.createElement('div');
  row.className = 'stdin-row';
  row.innerHTML =
    `<label><span class="spinner" aria-hidden="true"></span>input() waiting</label>` +
    `<input type="text" autocomplete="off" spellcheck="false" aria-label="Input for input()">` +
    `<button class="btn btn-primary btn-sm" type="button">Send</button>`;
  container.appendChild(row);
  container.classList.remove('hidden');
  const input = row.querySelector('input');
  const submit = () => {
    const value = input.value;
    removeStdinRow();
    if (state.runtime) state.runtime.answerStdin(value, false);
  };
  row.querySelector('button').addEventListener('click', submit);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      submit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      removeStdinRow();
      if (state.runtime) state.runtime.answerStdin('', true);
    }
  });
  state.stdin = { cellId, row };
  try {
    container.scrollIntoView({ block: 'nearest' });
  } catch (err) {
    /* ignore */
  }
  setTimeout(() => input.focus(), 25);
}

function handleStdinRequest(cellId) {
  if (cellId && cellId.startsWith(SCRIPT_PREFIX)) {
    if (state.fileRun.active && state.fileRun.cellId === cellId) {
      showStdinRow($('script-output-body'), cellId);
    }
    return;
  }
  let view = state.cellViews.get(cellId);
  if (!view) {
    const loc = findCellAnywhere(cellId);
    if (loc && state.workspace.activeFileId !== loc.notebook.id) {
      openNode(loc.notebook.id);
      view = state.cellViews.get(cellId);
    }
  }
  if (view) showStdinRow(view.outputsEl, cellId);
}

// ---- running cells ----------------------------------------------------------

function handleStream(cellId, text) {
  if (typeof cellId === 'string' && cellId.startsWith(SCRIPT_PREFIX)) {
    if (state.fileRun.active && state.fileRun.cellId === cellId && state.fileRun.liveEl) {
      state.fileRun.liveEl.textContent += stripAnsi(text);
    }
    return;
  }
  const view = state.cellViews.get(cellId);
  if (view && view.liveEl) {
    view.liveEl.textContent += stripAnsi(text);
  }
}

function handleRunFinished(result) {
  const cellId = result.cellId;
  if (typeof cellId === 'string' && cellId.startsWith(SCRIPT_PREFIX)) return;
  state.runningCells.delete(cellId);
  if (state.stdin && state.stdin.cellId === cellId) removeStdinRow();

  const loc = findCellAnywhere(cellId);
  if (loc) {
    const cell = loc.cell;
    const hasOutputs = Array.isArray(result.outputs) && result.outputs.length > 0;
    if (!result.cancelled || result.hardRestart || result.ok || hasOutputs) {
      cell.outputs = result.outputs || [];
      if (result.executionCount && (!result.cancelled || result.ok)) {
        cell.execution_count = result.executionCount;
      }
    }
    markDirty();
  }

  const view = state.cellViews.get(cellId);
  if (view) {
    view.liveEl = null;
    view.el.classList.remove('running');
    view.runBtn.disabled = false;
    view.runBtn.innerHTML = icon('play', 15);
    view.execEl.textContent = view.cell.execution_count != null ? `[${view.cell.execution_count}]` : '[ ]';
    renderCellOutputs(view);
  }
  if (result.fsFiles) applyFsFiles(result.fsFiles);
}

async function runCell(cellId, opts = {}) {
  const loc = findCellAnywhere(cellId);
  if (!loc || loc.cell.cell_type !== 'code') return null;
  if (state.runningCells.has(cellId)) return null;
  const cell = loc.cell;
  const view = state.cellViews.get(cellId);
  state.runningCells.add(cellId);
  if (!view || state.mdEditing.has(cellId)) {
    /* nothing */
  }
  if (view) {
    setActiveCell(cellId);
    startCellRunUi(view);
    view.el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  if (!String(cell.source || '').trim()) {
    state.runningCells.delete(cellId);
    cell.outputs = [];
    cell.execution_count = null;
    if (view) {
      view.el.classList.remove('running');
      view.runBtn.disabled = false;
      view.runBtn.innerHTML = icon('play', 15);
      view.execEl.textContent = '[ ]';
      renderCellOutputs(view);
    }
    if (opts.insert) addCellAfter(view, 'code');
    else if (opts.advance) advanceFromCell(view);
    return { cellId, ok: true, outputs: [], executionCount: 0, cancelled: false, fsFiles: {} };
  }

  const files = collectFilesMap(state.workspace.root);
  let result;
  try {
    result = await state.runtime.run({ cellId, code: cell.source, files });
  } catch (err) {
    result = {
      cellId,
      ok: false,
      cancelled: false,
      outputs: [{
        output_type: 'error',
        ename: 'RuntimeError',
        evalue: String((err && err.message) || err),
        traceback: [String((err && err.message) || err)],
      }],
      executionCount: 0,
      fsFiles: {},
    };
  }
  handleRunFinished(result);
  if (result.hardRestart) {
    resetExecutionCounts();
    toast('Stop took too long — the Python runtime was restarted and variables were cleared.', 'info', 4200);
  } else if (result.cancelled && result.outputs && result.outputs.some((o) => o.output_type === 'error')) {
    toast('Execution stopped.', 'info', 1800);
  }

  if (!result.cancelled) {
    const currentView = state.cellViews.get(cellId) || view;
    if (opts.insert) addCellAfter(currentView, 'code');
    else if (opts.advance) advanceFromCell(currentView);
  }
  return result;
}

async function runAll() {
  const node = activeNotebook();
  if (!node) {
    toast('Open a notebook to run cells.', 'info', 2400);
    return;
  }
  const codeCells = node.cells.filter((c) => c.cell_type === 'code');
  if (!codeCells.length) {
    toast('This notebook has no code cells.', 'info', 2400);
    return;
  }
  const token = ++state.runAllToken;
  for (const cell of codeCells) {
    if (token !== state.runAllToken) break;
    if (!findCellAnywhere(cell.id)) continue;
    if (state.runningCells.has(cell.id)) continue;
    const result = await runCell(cell.id, { advance: false });
    if (!result || result.cancelled) break;
    if (token !== state.runAllToken) break;
  }
}

function stopRuntime() {
  state.runAllToken += 1;
  if (!state.runtime) return;
  const did = state.runtime.stop();
  if (!did) toast('Nothing is running.', 'info', 1600);
}

function restartRuntime() {
  state.runAllToken += 1;
  removeStdinRow();
  if (state.runtime) state.runtime.restart();
  resetExecutionCounts();
  toast('Python runtime restarted — variables cleared.', 'info', 2600);
}

// ---- node / view switching --------------------------------------------------

function showEmpty() {
  disposeCellViews();
  disposeFileView();
  state.activeCellId = null;
  $('notebook-view').classList.add('hidden');
  $('file-view').classList.add('hidden');
  $('empty-view').classList.remove('hidden');
  const title = $('doc-title');
  title.value = '';
  title.disabled = true;
  title.placeholder = 'No file open';
  $('doc-kind').textContent = '';
  if (state.workspace) state.workspace.activeFileId = null;
}

function showNode(node) {
  disposeCellViews();
  disposeFileView();
  state.activeCellId = null;
  $('notebook-view').classList.add('hidden');
  $('file-view').classList.add('hidden');
  $('empty-view').classList.add('hidden');

  const title = $('doc-title');
  title.disabled = false;
  title.value = node.name;
  title.placeholder = 'File name';
  $('doc-kind').textContent = node.type === 'notebook' ? 'Notebook' : fileKindLabel(node.name);

  if (node.type === 'notebook') {
    $('notebook-view').classList.remove('hidden');
    renderNotebook(node);
  } else {
    $('file-view').classList.remove('hidden');
    openFileView(node);
  }
}

function openNode(id) {
  const found = findNode(state.workspace.root, id);
  if (!found) return;
  const node = found.node;
  if (node.type === 'folder') return;
  state.workspace.activeFileId = node.id;
  showNode(node);
  renderTree();
  closeMobileSidebar();
  if (state.booted) markDirty();
}

function disposeFileView() {
  if (state.fileView) {
    try {
      state.fileView.editor.dispose();
    } catch (err) {
      /* disposed */
    }
    state.fileView = null;
  }
  const host = $('file-editor');
  if (host) host.innerHTML = '';
  const drawer = $('script-output');
  if (drawer) drawer.classList.add('hidden');
  const body = $('script-output-body');
  if (body) body.innerHTML = '';
  const closeBtn = $('btn-script-output-close');
  if (closeBtn) closeBtn.disabled = false;
  state.fileRun = { active: false, token: state.fileRunSeq, cellId: null, liveEl: null };
}

function openFileView(node) {
  const path = getNodePath(state.workspace.root, node.id) || node.name;
  $('file-view-name').textContent = path;
  $('file-view-meta').textContent = fileLanguage(node.name);
  const isPython = node.name.toLowerCase().endsWith('.py');
  const runBtn = $('btn-run-script');
  runBtn.classList.toggle('hidden', !isPython);
  runBtn.disabled = false;
  runBtn.innerHTML = `${icon('play', 15)}<span class="btn-label">Run script</span>`;
  $('script-output').classList.add('hidden');
  $('script-output-body').innerHTML = '';
  $('btn-script-output-close').disabled = false;
  state.fileRun = { active: false, token: state.fileRunSeq, cellId: null, liveEl: null };

  const editor = createFileEditor($('file-editor'), {
    value: node.content || '',
    language: fileLanguage(node.name),
    ariaLabel: `${node.name} editor`,
    onSave: () => saveNow(),
    onRun: () => {
      if (state.fileView && state.fileView.node && state.fileView.node.name.toLowerCase().endsWith('.py')) {
        runFileScript();
      }
    },
  });
  editor.onDidChangeModelContent(() => {
    if (state.syncingEditor) return;
    node.content = editor.getValue();
    markDirty();
  });
  state.fileView = { nodeId: node.id, editor, node };
}

async function runFileScript() {
  if (!state.fileView) return;
  const { node, editor } = state.fileView;
  if (state.fileRun.active) {
    toast('A script is already running.', 'info', 1800);
    return;
  }
  node.content = editor.getValue();
  const path = getNodePath(state.workspace.root, node.id) || node.name;
  const token = ++state.fileRunSeq;
  const cellId = `${SCRIPT_PREFIX}${token}`;
  const btn = $('btn-run-script');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner spinner-on-primary"></span><span class="btn-label">Running…</span>';
  const drawer = $('script-output');
  drawer.classList.remove('hidden');
  $('btn-script-output-close').disabled = true;
  const body = $('script-output-body');
  body.innerHTML = '';
  const live = document.createElement('pre');
  live.className = 'live-stream';
  body.appendChild(live);
  state.fileRun = { active: true, token, cellId, liveEl: live };

  const files = collectFilesMap(state.workspace.root);
  files[path] = node.content;
  let result;
  try {
    result = await state.runtime.run({ cellId, code: node.content, filename: path, files, freshNamespace: true });
  } catch (err) {
    result = {
      cellId,
      ok: false,
      cancelled: false,
      outputs: [{
        output_type: 'error',
        ename: 'RuntimeError',
        evalue: String((err && err.message) || err),
        traceback: [String((err && err.message) || err)],
      }],
      fsFiles: {},
    };
  }
  if (result.fsFiles) applyFsFiles(result.fsFiles);
  if (!state.fileRun.active || state.fileRun.token !== token) return;
  state.fileRun.active = false;
  state.fileRun.liveEl = null;
  btn.disabled = false;
  btn.innerHTML = `${icon('play', 15)}<span class="btn-label">Run script</span>`;
  $('btn-script-output-close').disabled = false;
  body.innerHTML = '';
  const outputs = result.outputs || [];
  if (result.cancelled && !outputs.length) {
    const msg = document.createElement('div');
    msg.className = 'pkg-empty';
    msg.textContent = 'Run cancelled.';
    body.appendChild(msg);
  } else {
    renderOutputs(body, outputs);
    if (!body.childElementCount) {
      const msg = document.createElement('div');
      msg.className = 'pkg-empty';
      msg.textContent = 'Finished with no output.';
      body.appendChild(msg);
    }
  }
  if (state.stdin && state.stdin.cellId === cellId) removeStdinRow();
  if (result.hardRestart) {
    resetExecutionCounts();
    toast('Stop took too long — the Python runtime was restarted and variables were cleared.', 'info', 4200);
  }
}

// ---- runtime wiring ---------------------------------------------------------

function handleRuntimeStatus(status) {
  const st = status.state;
  const detail = status.detail || '';
  const dot = $('status-dot');
  dot.className = `status-dot dot-${st}`;
  let text = detail;
  if (st === 'ready') text = 'Ready';
  else if (st === 'busy') text = 'Running…';
  else if (st === 'stopping') text = 'Stopping…';
  else if (st === 'error') text = `Runtime error — ${detail || 'restart the runtime to try again'}`;
  else if (!text) text = 'Starting Python runtime…';
  $('status-text').textContent = text;
  $('btn-stop').disabled = !['preparing', 'installing', 'busy'].includes(st);
  $('btn-restart').disabled = st === 'booting';
  if (st === 'error') $('runtime-info').textContent = 'Runtime unavailable';
}

function handleRuntimeReady(info) {
  $('runtime-info').textContent = `Python ${info.pythonVersion} · Pyodide ${info.pyodideVersion}${info.localRuntime ? ' · local' : ''}`;
  $('btn-restart').disabled = false;
  if (!state.readyToastShown) {
    state.readyToastShown = true;
    toast(`Python ${info.pythonVersion} is ready.`, 'success', 2400);
  }
  if (state.packagesOpen) loadInstalledPackages();
}

function handleRuntimeFatal(message) {
  $('runtime-info').textContent = 'Runtime unavailable';
  toast(`Python runtime failed: ${String(message).split('\n')[0]}`, 'error', 8000);
}

function createRuntime() {
  state.runtime = new RuntimeClient({
    onStatus: handleRuntimeStatus,
    onReady: handleRuntimeReady,
    onFatal: handleRuntimeFatal,
    onRunStart: ({ cellId }) => {
      if (typeof cellId === 'string' && cellId.startsWith(SCRIPT_PREFIX)) return;
      const view = state.cellViews.get(cellId);
      if (view) {
        setActiveCell(cellId);
        view.el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    },
    onStream: ({ cellId, text }) => handleStream(cellId, text),
    onStdinRequest: ({ cellId }) => handleStdinRequest(cellId),
    onPackagesChanged: () => {
      if (state.packagesOpen) loadInstalledPackages();
    },
  });
}

// ---- packages panel ---------------------------------------------------------

function renderBlockedList() {
  const container = $('pkg-blocked');
  if (!container) return;
  const seen = new Map();
  for (const info of Object.values(BLOCKED_LIBRARIES)) {
    if (!seen.has(info.label)) seen.set(info.label, info);
  }
  container.innerHTML = '';
  for (const info of seen.values()) {
    const card = document.createElement('div');
    card.className = 'pkg-blocked-card';
    const name = document.createElement('div');
    name.className = 'pkg-blocked-name';
    name.textContent = info.label;
    const why = document.createElement('div');
    why.className = 'pkg-blocked-why';
    why.textContent = info.why;
    card.append(name, why);
    container.appendChild(card);
  }
}

function renderQuickPackages() {
  const grid = $('pkg-quick');
  if (!grid) return;
  grid.innerHTML = '';
  for (const pkg of QUICK_PACKAGES) {
    const card = document.createElement('div');
    card.className = 'pkg-card';
    const ic = document.createElement('div');
    ic.className = 'pkg-card-icon';
    ic.textContent = pkg.icon;
    const body = document.createElement('div');
    body.className = 'pkg-card-body';
    const nameRow = document.createElement('div');
    nameRow.className = 'pkg-card-name';
    const name = document.createElement('span');
    name.textContent = pkg.label;
    const badge = document.createElement('span');
    badge.className = 'pkg-badge';
    badge.textContent = 'Bundled';
    nameRow.append(name, badge);
    const desc = document.createElement('div');
    desc.className = 'pkg-card-desc';
    desc.textContent = pkg.desc;
    body.append(nameRow, desc);
    card.append(ic, body);
    grid.appendChild(card);
  }
}

function renderInstalledPackages(packages) {
  const box = $('pkg-installed');
  box.innerHTML = '';
  if (!Array.isArray(packages) || !packages.length) {
    const empty = document.createElement('div');
    empty.className = 'pkg-empty';
    empty.textContent = 'No package information yet. Run a cell or install a package above.';
    box.appendChild(empty);
    return;
  }
  const frag = document.createDocumentFragment();
  for (const pkg of packages) {
    const row = document.createElement('div');
    row.className = 'pkg-row';
    const name = document.createElement('span');
    name.className = 'pkg-row-name';
    name.textContent = pkg.name;
    const ver = document.createElement('span');
    ver.className = 'pkg-row-ver';
    ver.textContent = pkg.version || '';
    row.append(name, ver);
    frag.appendChild(row);
  }
  box.appendChild(frag);
}

async function loadInstalledPackages() {
  const box = $('pkg-installed');
  if (!state.runtime || state.runtime.state === 'error') {
    box.innerHTML = '';
    const msg = document.createElement('div');
    msg.className = 'pkg-empty';
    msg.textContent = 'The Python runtime is not running. Use Restart in the toolbar, then refresh.';
    box.appendChild(msg);
    return;
  }
  box.innerHTML = '<div class="pkg-empty">Loading package list…</div>';
  const packages = await state.runtime.listPackages();
  state.lastPackages = packages;
  renderInstalledPackages(packages);
}

function showPkgResult(text, type = '') {
  const el = $('pkg-install-result');
  el.textContent = text;
  el.className = `pkg-result${type ? ` ${type}` : ''}`;
  el.classList.remove('hidden');
}

function openPackagesModal() {
  $('modal-packages').classList.remove('hidden');
  state.packagesOpen = true;
  $('pkg-install-result').classList.add('hidden');
  if (state.lastPackages) renderInstalledPackages(state.lastPackages);
  if (state.runtime && state.runtime.state === 'idle') state.runtime.start();
  loadInstalledPackages();
  setTimeout(() => $('pkg-input').focus(), 50);
}

function closePackagesModal() {
  $('modal-packages').classList.add('hidden');
  state.packagesOpen = false;
}

async function installFromModal() {
  const input = $('pkg-input');
  const raw = input.value.trim();
  if (!raw) {
    input.focus();
    input.classList.add('shake');
    setTimeout(() => input.classList.remove('shake'), 300);
    return;
  }
  const specs = raw.split(/[\s,]+/).filter(Boolean);
  const blocked = [];
  for (const spec of specs) {
    const msg = blockedMessageFor(spec);
    if (msg) blocked.push(msg);
  }
  if (blocked.length) {
    showPkgResult(blocked.join('\n\n'), 'err');
    return;
  }
  if (!state.runtime || state.runtime.state === 'error') {
    showPkgResult('The Python runtime is not running. Use Restart in the toolbar, then try again.', 'err');
    return;
  }
  const btn = $('btn-pkg-install');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span><span>Installing…</span>';
  showPkgResult(`Installing ${specs.join(', ')} from PyPI with micropip…`, '');
  const result = await state.runtime.install(specs);
  btn.disabled = false;
  btn.textContent = 'Install';
  if (result.ok) {
    showPkgResult(`Installed ${result.installed.join(', ')}. Import it in any cell.`, 'ok');
    input.value = '';
    toast('Package installed.', 'success', 2200);
    loadInstalledPackages();
  } else if (result.blocked && result.blocked.length) {
    showPkgResult(result.blocked.map((b) => b.message).join('\n\n'), 'err');
  } else {
    showPkgResult(`Install failed: ${result.error || 'unknown error'}`, 'err');
  }
}

// ---- sidebar ----------------------------------------------------------------

function closeMobileSidebar() {
  $('app').classList.remove('mobile-sidebar-open');
}

function toggleSidebar() {
  const app = $('app');
  if (window.innerWidth <= 900) {
    app.classList.toggle('mobile-sidebar-open');
    return;
  }
  app.classList.remove('mobile-sidebar-open');
  const collapsed = !app.classList.contains('sidebar-collapsed');
  app.classList.toggle('sidebar-collapsed', collapsed);
  if (state.workspace && state.workspace.settings) {
    state.workspace.settings.sidebarCollapsed = collapsed;
    markDirty();
  }
}

function onWindowResize() {
  if (window.innerWidth > 900) closeMobileSidebar();
}

function onTreeActivate(id) {
  const found = findNode(state.workspace.root, id);
  if (!found) return;
  if (found.node.type === 'folder') toggleFolder(id);
  else openNode(id);
}

function onTreeClick(event) {
  const row = event.target.closest('.tree-row');
  if (!row) return;
  const id = row.dataset.id;
  const actionBtn = event.target.closest('[data-tree-action]');
  if (actionBtn) {
    event.stopPropagation();
    const found = findNode(state.workspace.root, id);
    if (!found) return;
    if (actionBtn.dataset.treeAction === 'rename') renameNode(found.node);
    else if (actionBtn.dataset.treeAction === 'delete') deleteNode(found.node);
    return;
  }
  onTreeActivate(id);
}

function handleEditorFailure(err) {
  console.error(err);
  $('notebook-view').classList.add('hidden');
  $('file-view').classList.add('hidden');
  const ev = $('empty-view');
  ev.classList.remove('hidden');
  ev.querySelector('h2').textContent = 'The code editor could not load';
  ev.querySelector('p').textContent = `Monaco did not start: ${(err && err.message) || err}. Reload the page to try again.`;
  $('btn-empty-new').classList.add('hidden');
  $('status-text').textContent = 'Editor failed to load';
  $('status-dot').className = 'status-dot dot-error';
  toast('The code editor failed to load. Reload the page.', 'error', 8000);
}

// ---- events -----------------------------------------------------------------

function bindEvents() {
  $('btn-sidebar').addEventListener('click', toggleSidebar);
  $('sidebar-backdrop').addEventListener('click', closeMobileSidebar);
  $('btn-run-all').addEventListener('click', runAll);
  $('btn-restart').addEventListener('click', restartRuntime);
  $('btn-stop').addEventListener('click', stopRuntime);
  $('btn-packages').addEventListener('click', openPackagesModal);
  $('btn-save').addEventListener('click', saveNow);
  $('btn-download').addEventListener('click', downloadActive);
  $('btn-theme').addEventListener('click', toggleTheme);

  const title = $('doc-title');
  title.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      title.blur();
    } else if (event.key === 'Escape') {
      const node = activeNode();
      if (node) title.value = node.name;
      title.blur();
    }
  });
  title.addEventListener('blur', () => {
    commitTitleRename();
  });

  $('btn-new-notebook').addEventListener('click', createNewNotebook);
  $('btn-new-file').addEventListener('click', createNewFile);
  $('btn-new-folder').addEventListener('click', createNewFolder);
  $('btn-upload').addEventListener('click', () => $('file-upload').click());
  $('file-upload').addEventListener('change', (event) => handleUpload(event.target.files));

  const tree = $('file-tree');
  tree.addEventListener('click', onTreeClick);
  tree.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const row = event.target.closest('.tree-row');
    if (!row) return;
    event.preventDefault();
    onTreeActivate(row.dataset.id);
  });

  $('btn-add-code').addEventListener('click', () => addCellAtEnd('code'));
  $('btn-add-markdown').addEventListener('click', () => addCellAtEnd('markdown'));
  $('btn-clear-outputs').addEventListener('click', clearOutputs);
  $('btn-export-py').addEventListener('click', exportNotebookPython);

  $('btn-run-script').addEventListener('click', runFileScript);
  $('btn-script-output-close').addEventListener('click', () => $('script-output').classList.add('hidden'));
  $('empty-view').addEventListener('click', (event) => {
    if (event.target.closest('#btn-empty-new')) createNewNotebook();
  });

  $('dialog-confirm').addEventListener('click', confirmDialog);
  $('dialog-cancel').addEventListener('click', () => closeDialog(null));
  $('modal-dialog').addEventListener('mousedown', (event) => {
    if (event.target === $('modal-dialog')) closeDialog(null);
  });
  $('dialog-input').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      confirmDialog();
    }
  });

  $('modal-packages').addEventListener('mousedown', (event) => {
    if (event.target === $('modal-packages')) closePackagesModal();
  });
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', closePackagesModal);
  });
  $('btn-pkg-install').addEventListener('click', installFromModal);
  $('pkg-input').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      installFromModal();
    }
  });
  $('btn-pkg-refresh').addEventListener('click', loadInstalledPackages);

  document.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 's') {
      event.preventDefault();
      event.stopPropagation();
      saveNow();
      return;
    }
    if (event.key === 'Escape') {
      if (document.querySelector('.lightbox')) return;
      if (!$('modal-dialog').classList.contains('hidden')) {
        event.preventDefault();
        closeDialog(null);
        return;
      }
      if (!$('modal-packages').classList.contains('hidden')) {
        event.preventDefault();
        closePackagesModal();
        return;
      }
      if ($('app').classList.contains('mobile-sidebar-open')) closeMobileSidebar();
    }
  }, true);

  window.addEventListener('pagehide', () => {
    if (state.dirty) flushSave();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && state.dirty) flushSave();
  });
  window.addEventListener('resize', onWindowResize);

  if (window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const handler = () => {
      if (state.workspace && state.workspace.settings.theme === 'auto') applyTheme();
    };
    if (mq.addEventListener) mq.addEventListener('change', handler);
  }
}

// ---- boot -------------------------------------------------------------------

function hydrateWorkspace() {
  const ws = state.workspace;
  const found = ws.activeFileId ? findNode(ws.root, ws.activeFileId) : null;
  const node = found && found.node.type !== 'folder' ? found.node : firstOpenableNode();
  if (node) {
    ws.activeFileId = node.id;
    showNode(node);
  } else {
    showEmpty();
  }
  renderTree();
}

async function boot() {
  hydrateIcons();
  $('brand-logo').innerHTML = logoMarkup(30);
  renderBlockedList();
  renderQuickPackages();
  bindEvents();

  const saved = await loadWorkspace();
  state.workspace = saved || seedWorkspace();
  $('app').classList.toggle('sidebar-collapsed', !!state.workspace.settings.sidebarCollapsed);
  applyTheme();
  renderTree();

  try {
    await loadMonaco();
    state.monacoReady = true;
    setMonacoTheme(effectiveTheme());
  } catch (err) {
    handleEditorFailure(err);
    return;
  }

  hydrateWorkspace();
  createRuntime();
  state.booted = true;
  if (!saved) markDirty();
  state.runtime.start();
  if (state.dirty) setTimeout(() => flushSave(), 80);
}

boot().catch((err) => {
  console.error(err);
  $('status-text').textContent = 'PyForge failed to start';
  $('status-dot').className = 'status-dot dot-error';
  toast(`PyForge failed to start: ${(err && err.message) || err}`, 'error', 8000);
});


