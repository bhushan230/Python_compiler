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
  tryExpandTemplate,
} from './monaco.js';
import {
  renderMarkdown,
  renderOutputs,
  stripAnsi,
  outputIsError,
} from './render.js';
import { RuntimeClient } from './runtime.js';
import { createZip, readZip } from './zip.js';
import { parseDelimited } from './csv.js';
import {
  buildSharePayload,
  encodeSharePayload,
  decodeSharePayload,
  parseShareHash,
  shareUrlFor,
} from './share.js';
import {
  GitHubClient,
  buildPushPlan,
  parseRepoSpec,
  normalizeRepoPrefix,
} from './github.js';
import { workspaceToZipEntries, workspaceFromZipEntries } from './backup.js';
import {
  ensureLiveWorker,
  publishLiveFiles,
  notifyLiveReload,
  liveScopeUrl,
  liveFileUrl,
  rewriteHtmlInline,
  findDefaultEntry,
} from './live-server.js';
import { SNIPPETS } from './snippets.js';
import { enhanceTables, buildDataTable } from './table.js';
import { notebookToHtml } from './export-html.js';

const $ = (id) => document.getElementById(id);
const SCRIPT_PREFIX = '__script__:';
const REPL_PREFIX = '__repl__:';
const GH_SESSION_KEY = 'pyforge.github.session';
const GH_TOKEN_KEY = 'pyforge.github.token';
const GH_CONFIG_KEY = 'pyforge.github.config';
const SYNC_CHANNEL = 'pyforge-sync';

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
  tabId: `tab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
  syncChannel: null,
  repl: { open: false, busy: false, history: [], histIndex: -1, draft: '', seq: 0, liveEl: null },
  live: { running: false, mode: null, scope: null, entry: null, inlineHtml: '', blobUrl: null, syncSeq: 0 },
  gh: { client: null, info: null, config: null, plan: null, pending: null },
  palette: { open: false, items: [], index: 0 },
  search: { items: [], timer: null },
  installPrompt: null,
  bootProgressTimer: null,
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

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function isEditableTarget(target) {
  if (!target || !(target instanceof Element)) return false;
  if (target.closest('.modal-backdrop')) return true;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return false;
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
    afterWorkspaceSaved();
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

  if (node.type === 'notebook') {
    const run = document.createElement('button');
    run.type = 'button';
    run.className = 'tree-run';
    run.dataset.treeRun = '1';
    run.title = `Run notebook ${node.name}`;
    run.setAttribute('aria-label', `Run notebook ${node.name}`);
    run.innerHTML = icon('play', 11);
    row.append(chev, ic, name, run, actions);
  } else {
    row.append(chev, ic, name, actions);
  }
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
  enhanceTables(view.outputsEl);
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
          <button class="icon-btn cell-opt" type="button" data-act="run-above" title="Run all code cells above" aria-label="Run all code cells above">${icon('playUp', 15)}</button>
          <button class="icon-btn cell-opt" type="button" data-act="run-below" title="Run all code cells below" aria-label="Run all code cells below">${icon('playDown', 15)}</button>
          <button class="icon-btn cell-opt" type="button" data-act="duplicate" title="Duplicate cell" aria-label="Duplicate cell">${icon('duplicate', 15)}</button>
          <button class="icon-btn cell-opt" type="button" data-act="split" title="Split cell at cursor" aria-label="Split cell at cursor">${icon('split', 15)}</button>
          <button class="icon-btn cell-opt" type="button" data-act="merge-next" title="Merge with cell below" aria-label="Merge with cell below">${icon('merge', 15)}</button>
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
          <button class="icon-btn cell-opt" type="button" data-act="duplicate" title="Duplicate cell" aria-label="Duplicate cell">${icon('duplicate', 15)}</button>
          <button class="icon-btn cell-opt" type="button" data-act="split" title="Split cell at cursor" aria-label="Split cell at cursor">${icon('split', 15)}</button>
          <button class="icon-btn cell-opt" type="button" data-act="merge-next" title="Merge with cell below" aria-label="Merge with cell below">${icon('merge', 15)}</button>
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
      enhanceTables(view.renderedEl);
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
    case 'run-above':
      runCodeAround(view, -1);
      break;
    case 'run-below':
      runCodeAround(view, 1);
      break;
    case 'duplicate':
      duplicateCell(view);
      break;
    case 'split':
      splitCell(view);
      break;
    case 'merge-next':
      mergeCellWithNext(view);
      break;
    default:
      break;
  }
}

async function runCodeAround(view, dir) {
  const node = activeNotebook();
  if (!node) return;
  const idx = node.cells.indexOf(view.cell);
  if (idx < 0) return;
  const targets = [];
  if (dir < 0) {
    for (let i = 0; i < idx; i += 1) {
      if (node.cells[i].cell_type === 'code') targets.push(node.cells[i]);
    }
  } else {
    for (let i = idx + 1; i < node.cells.length; i += 1) {
      if (node.cells[i].cell_type === 'code') targets.push(node.cells[i]);
    }
  }
  if (!targets.length) {
    toast(dir < 0 ? 'No code cells above.' : 'No code cells below.', 'info', 1800);
    return;
  }
  for (const cell of targets) {
    if (!findCellAnywhere(cell.id)) continue;
    if (state.runningCells.has(cell.id)) continue;
    const result = await runCell(cell.id, { advance: false });
    if (!result || result.cancelled) break;
  }
}

function cellSourceValue(view) {
  const cell = view.cell;
  if (cell.cell_type === 'code' && view.editor) return view.editor.getValue();
  if (cell.cell_type !== 'code') {
    if (state.mdEditing.has(cell.id) && view.mdEditor) return view.mdEditor.getValue();
  }
  return String(cell.source || '');
}

function duplicateCell(view) {
  const node = activeNotebook();
  if (!node) return;
  const idx = node.cells.indexOf(view.cell);
  if (idx < 0) return;
  const source = cellSourceValue(view);
  const copy = createCell(view.cell.cell_type, source);
  node.cells.splice(idx + 1, 0, copy);
  const newView = buildCellView(node, copy, view.el);
  refreshNotebookMeta();
  markDirty();
  setActiveCell(copy.id);
  newView.el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function splitCell(view) {
  const node = activeNotebook();
  if (!node) return;
  const cell = view.cell;
  const idx = node.cells.indexOf(cell);
  if (idx < 0) return;
  const isCode = cell.cell_type === 'code';
  const editor = isCode ? view.editor : (state.mdEditing.has(cell.id) ? view.mdEditor : null);
  if (!editor) {
    toast('Double-click the Markdown cell to edit before splitting.', 'info', 2600);
    return;
  }
  const text = editor.getValue();
  const lines = text.split('\n');
  if (lines.length < 2) {
    toast('Add another line before splitting this cell.', 'info', 2200);
    return;
  }
  const pos = editor.getPosition ? editor.getPosition() : null;
  const cursorLine = pos && pos.lineNumber ? pos.lineNumber : 1;
  let splitIndex = cursorLine <= 1 ? 1 : cursorLine - 1;
  if (splitIndex >= lines.length) splitIndex = lines.length - 1;
  if (splitIndex <= 0) splitIndex = 1;
  const first = lines.slice(0, splitIndex).join('\n');
  const second = lines.slice(splitIndex).join('\n');
  const nextCell = createCell(cell.cell_type, second);
  node.cells.splice(idx + 1, 0, nextCell);
  if (isCode) {
    view.editor.setValue(first);
  } else {
    cell.source = first;
    state.mdEditing.delete(cell.id);
    if (view.mdEditor) {
      try { view.mdEditor.dispose(); } catch (err) { /* disposed */ }
      view.mdEditor = null;
    }
    renderMarkdownCell(view);
  }
  const newView = buildCellView(node, nextCell, view.el);
  refreshNotebookMeta();
  markDirty();
  setActiveCell(nextCell.id);
  newView.el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function mergeCellWithNext(view) {
  const node = activeNotebook();
  if (!node) return;
  const cell = view.cell;
  const idx = node.cells.indexOf(cell);
  if (idx < 0 || idx + 1 >= node.cells.length) {
    toast('No cell below to merge with.', 'info', 1800);
    return;
  }
  const nextCell = node.cells[idx + 1];
  if (state.runningCells.has(nextCell.id)) {
    toast('Wait for the next cell to finish running before merging.', 'info', 2600);
    return;
  }
  const nextView = state.cellViews.get(nextCell.id);
  const a = cellSourceValue(view);
  let b = String(nextCell.source || '');
  if (nextView) {
    if (nextCell.cell_type === 'code' && nextView.editor) b = nextView.editor.getValue();
    else if (nextCell.cell_type !== 'code' && state.mdEditing.has(nextCell.id) && nextView.mdEditor) b = nextView.mdEditor.getValue();
  }
  let merged;
  const curType = cell.cell_type;
  const nextType = nextCell.cell_type;
  if (curType === 'code' && nextType === 'code') {
    merged = `${a}\n${b}`;
  } else if (curType !== 'code' && nextType !== 'code') {
    merged = `${a}${a.endsWith('\n') || !a ? '' : '\n'}\n${b}`;
  } else if (curType === 'code' && nextType !== 'code') {
    const commented = b.split('\n').map((line) => `# ${line}`).join('\n');
    merged = `${a}\n${commented}`;
  } else {
    merged = `${a}\n\n\`\`\`python\n${b}\n\`\`\``;
  }
  if (curType === 'code') {
    if (view.editor) view.editor.setValue(merged);
    cell.source = merged;
  } else {
    cell.source = merged;
    state.mdEditing.delete(cell.id);
    if (view.mdEditor) {
      try { view.mdEditor.dispose(); } catch (err) { /* disposed */ }
      view.mdEditor = null;
    }
    renderMarkdownCell(view);
  }
  node.cells.splice(idx + 1, 1);
  state.mdEditing.delete(nextCell.id);
  if (nextView) {
    try {
      if (nextView.editor) nextView.editor.dispose();
      if (nextView.mdEditor) nextView.mdEditor.dispose();
    } catch (err) { /* disposed */ }
    nextView.el.remove();
    state.cellViews.delete(nextCell.id);
  }
  refreshNotebookMeta();
  markDirty();
  setActiveCell(cell.id);
  view.el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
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
  const prev = state.stdin;
  if (prev && prev.row) prev.row.remove();
  const host = $('repl-stdin-host');
  if (host && ((prev && prev.host === host) || host.childElementCount)) {
    host.classList.add('hidden');
    host.innerHTML = '';
  }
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
  state.stdin = { cellId, row, host: container };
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
  if (cellId && cellId.startsWith(REPL_PREFIX)) {
    if (!state.repl.open) openRepl();
    showStdinRow($('repl-stdin-host'), cellId);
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
  if (typeof cellId === 'string' && cellId.startsWith(REPL_PREFIX)) {
    if (state.repl.liveEl) state.repl.liveEl.textContent += stripAnsi(text);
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

async function runNotebook(node) {
  if (!node || node.type !== 'notebook' || !state.workspace) return;
  if (state.workspace.activeFileId !== node.id) openNode(node.id);
  const first = (node.cells || []).find((c) => c.cell_type === 'code');
  if (first) {
    const view = state.cellViews.get(first.id);
    if (view) view.el.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }
  await runAll();
}

function waitForRuntimeReady(timeoutMs = 30000) {
  if (state.runtime && state.runtime.state === 'ready' && state.runtime.workerReady) return Promise.resolve(true);
  return new Promise((resolve) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (state.runtime && state.runtime.state === 'ready' && state.runtime.workerReady) {
        clearInterval(timer);
        resolve(true);
      } else if (!state.runtime || state.runtime.state === 'error' || Date.now() - started > timeoutMs) {
        clearInterval(timer);
        resolve(false);
      }
    }, 100);
  });
}

async function restartAndRun() {
  const node = activeNotebook();
  if (!node) {
    toast('Open a notebook to run.', 'info', 2400);
    return;
  }
  restartRuntime();
  const ready = await waitForRuntimeReady(30000);
  if (!ready) {
    toast('Python runtime did not become ready in time.', 'error', 4200);
    return;
  }
  await runAll();
}

function restartRuntime() {
  state.runAllToken += 1;
  removeStdinRow();
  if (state.runtime) state.runtime.restart();
  state.repl.busy = false;
  state.repl.liveEl = null;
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
  if (host) {
    host.innerHTML = '';
    host.classList.remove('hidden');
  }
  const csvView = $('csv-view');
  if (csvView) {
    csvView.classList.add('hidden');
    csvView.innerHTML = '';
  }
  const csvBtn = $('btn-csv-toggle');
  if (csvBtn) {
    csvBtn.classList.add('hidden');
    csvBtn.textContent = 'Table view';
  }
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
  const csvView = $('csv-view');
  csvView.classList.add('hidden');
  csvView.innerHTML = '';
  $('file-editor').classList.remove('hidden');
  const csvBtn = $('btn-csv-toggle');
  csvBtn.classList.toggle('hidden', !/\.(csv|tsv)$/i.test(node.name));
  csvBtn.textContent = 'Table view';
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
  state.fileView = { nodeId: node.id, editor, node, csvMode: false };
}

function toggleCsvView() {
  const fv = state.fileView;
  if (!fv || !fv.node) return;
  const csvBtn = $('btn-csv-toggle');
  const csvView = $('csv-view');
  const editorHost = $('file-editor');
  if (!fv.csvMode) {
    const text = fv.editor ? fv.editor.getValue() : String(fv.node.content || '');
    fv.node.content = text;
    let parsed;
    try {
      parsed = parseDelimited(text, { filename: fv.node.name });
    } catch (err) {
      toast(`Could not parse ${fv.node.name}: ${(err && err.message) || err}`, 'error', 3600);
      return;
    }
    csvView.innerHTML = '';
    const note = document.createElement('div');
    note.className = 'csv-note';
    const delimLabel = parsed.delimiter === '\t' ? 'tab' : `"${parsed.delimiter}"`;
    const total = Number.isFinite(parsed.totalRows) ? parsed.totalRows : parsed.rows.length;
    note.textContent = `${parsed.rows.length} row${parsed.rows.length === 1 ? '' : 's'}${parsed.truncated && total > parsed.rows.length ? ` of ${total}` : ''} × ${parsed.headers.length} column${parsed.headers.length === 1 ? '' : 's'} · delimiter ${delimLabel}${parsed.truncated ? ' · truncated' : ''}`;
    const tableHost = document.createElement('div');
    csvView.append(note, tableHost);
    buildDataTable(tableHost, parsed.headers, parsed.rows);
    fv.csvMode = true;
    editorHost.classList.add('hidden');
    csvView.classList.remove('hidden');
    csvBtn.textContent = 'Editor view';
  } else {
    fv.csvMode = false;
    csvView.classList.add('hidden');
    editorHost.classList.remove('hidden');
    csvBtn.textContent = 'Table view';
    if (fv.editor) {
      setTimeout(() => {
        try { fv.editor.layout(); } catch (err) { /* ignore */ }
      }, 0);
    }
  }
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
    enhanceTables(body);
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

// ---- traceback jump ---------------------------------------------------------

function revealEditorLine(editor, line) {
  if (!editor) return;
  const target = Math.max(1, Number(line) || 1);
  try {
    editor.revealLineInCenter(target);
    editor.setPosition({ lineNumber: target, column: 1 });
    editor.focus();
  } catch (err) {
    /* ignore */
  }
}

async function jumpToTraceback(file, line) {
  const targetLine = Math.max(1, Number.parseInt(line, 10) || 1);
  const raw = String(file || '');
  const cellMatch = raw.match(/^<cell (\d+)>$/);
  if (cellMatch) {
    const count = Number(cellMatch[1]);
    let node = activeNotebook();
    let cell = node ? node.cells.find((c) => c.cell_type === 'code' && c.execution_count === count) : null;
    if (!cell) {
      walkNotebooks(state.workspace.root, (nb) => {
        if (cell) return;
        const found = (nb.cells || []).find((c) => c.cell_type === 'code' && c.execution_count === count);
        if (found) { cell = found; node = nb; }
      });
    }
    if (!cell) {
      toast(`No code cell with execution count [${count}].`, 'info', 3000);
      return;
    }
    if (state.workspace.activeFileId !== node.id) openNode(node.id);
    const view = state.cellViews.get(cell.id);
    if (!view || !view.editor) {
      toast('That cell is not visible in the current view.', 'info', 2600);
      return;
    }
    setActiveCell(cell.id);
    revealEditorLine(view.editor, targetLine);
    view.el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    return;
  }
  if (raw === '<repl>' || raw === '<stdin>') {
    if (!state.repl.open) openRepl();
    else $('repl-input').focus();
    return;
  }
  let node = findNodeByPath(state.workspace.root, raw);
  if (!node) {
    const base = raw.split('/').pop();
    (function walk(n) {
      if (node || !n) return;
      if ((n.type === 'file' || n.type === 'notebook') && n.name === base) { node = n; return; }
      if (n.type === 'folder') for (const child of n.children || []) walk(child);
    })(state.workspace.root);
  }
  if (!node || node.type === 'folder') {
    toast(`Source "${raw}" was not found in the workspace.`, 'info', 3400);
    return;
  }
  if (state.workspace.activeFileId !== node.id) openNode(node.id);
  if (node.type === 'notebook') {
    const cell = (node.cells || []).find((c) => c.cell_type === 'code' && c.execution_count === 1);
    toast(`Opened ${node.name}.`, 'info', 1800);
    if (!cell) return;
    return;
  }
  const fv = state.fileView;
  if (fv && fv.nodeId === node.id && fv.editor) {
    if (fv.csvMode) toggleCsvView();
    revealEditorLine(fv.editor, targetLine);
  }
}

function handleTracebackActivate(target) {
  const jump = target && target.closest ? target.closest('.traceback-jump') : null;
  if (!jump) return false;
  jumpToTraceback(jump.dataset.file, jump.dataset.line);
  return true;
}

// ---- export HTML / share links ----------------------------------------------

function exportActiveHtml() {
  const node = activeNotebook();
  if (!node) {
    toast('Open a notebook to export it as HTML.', 'info', 2600);
    return;
  }
  const base = node.name.replace(/\.ipynb$/i, '') || 'notebook';
  const html = notebookToHtml(node, { theme: effectiveTheme(), title: base });
  downloadText(`${base}.html`, html, 'text/html');
  toast(`Exported ${base}.html`, 'success', 2400);
}

async function copyToClipboard(text) {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(String(text));
      return true;
    }
  } catch (err) {
    /* clipboard may be blocked */
  }
  return false;
}

async function shareActive() {
  const node = activeNode();
  if (!node) {
    toast('Open a notebook or file to share.', 'info', 2600);
    return;
  }
  let payloadInput;
  if (node.type === 'notebook') {
    const name = /\.ipynb$/i.test(node.name) ? node.name : `${node.name}.ipynb`;
    payloadInput = { kind: 'notebook', name, content: notebookToJson(node, { pythonVersion: pythonVersionForExport() }) };
  } else {
    payloadInput = { kind: 'file', name: node.name, content: String(node.content || '') };
  }
  let url;
  try {
    const payload = buildSharePayload(payloadInput);
    const token = await encodeSharePayload(payload);
    url = shareUrlFor(token, location.href.split('#')[0]);
  } catch (err) {
    toast(`Could not build a share link: ${(err && err.message) || err}`, 'error', 5200);
    return;
  }
  await copyToClipboard(url);
  const again = await openDialog({
    mode: 'confirm',
    title: 'Share link',
    message: url,
    confirmText: 'Copy link',
    cancelText: 'Close',
  });
  if (again) {
    const ok = await copyToClipboard(url);
    toast(ok ? 'Share link copied to clipboard.' : 'Copy failed — select the link and copy it manually.', ok ? 'success' : 'info', 2400);
  }
}

async function absorbShareHash() {
  const token = parseShareHash(location.hash);
  if (!token) return false;
  try {
    history.replaceState(null, '', location.pathname + location.search);
  } catch (err) {
    /* ignore */
  }
  try {
    const payload = await decodeSharePayload(token);
    let node;
    if (payload.kind === 'notebook') {
      const base = sanitizeName(payload.name || 'Shared.ipynb', 'Shared.ipynb');
      const withExt = /\.ipynb$/i.test(base) ? base : `${base}.ipynb`;
      const parsed = parseIpynb(payload.content, withExt);
      if (!parsed.ok) throw new Error(parsed.error || 'The notebook payload is invalid.');
      parsed.notebook.name = uniqueChildName(state.workspace.root, withExt);
      node = parsed.notebook;
    } else {
      const base = sanitizeName(payload.name || 'shared.txt', 'shared.txt');
      node = createFileNode(uniqueChildName(state.workspace.root, base), payload.content);
    }
    state.workspace.root.children.push(node);
    state.workspace.activeFileId = node.id;
    markDirty();
    toast(`Imported shared ${payload.kind === 'notebook' ? 'notebook' : 'file'} as ${node.name}.`, 'success', 3400);
    return true;
  } catch (err) {
    toast(`Could not open the share link: ${(err && err.message) || err}`, 'error', 5400);
    return false;
  }
}

// ---- backup / restore -------------------------------------------------------

function backupTimestamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

async function backupWorkspaceZip() {
  if (!state.workspace) return;
  try {
    const entries = workspaceToZipEntries(state.workspace.root, { pythonVersion: pythonVersionForExport() });
    const bytes = await createZip(entries, { compress: true });
    const blob = new Blob([bytes], { type: 'application/zip' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pyforge-workspace-${backupTimestamp()}.zip`;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(url);
      a.remove();
    }, 1500);
    toast(`Backed up ${entries.length} file${entries.length === 1 ? '' : 's'} as a ZIP.`, 'success', 2800);
  } catch (err) {
    toast(`Backup failed: ${(err && err.message) || err}`, 'error', 5200);
  }
}

async function restoreWorkspaceFromZip(file) {
  if (!file || !state.workspace) return;
  const input = $('restore-upload');
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const entries = await readZip(bytes, { maxEntries: 2000, maxFileBytes: 8 * 1024 * 1024, maxTotalBytes: 64 * 1024 * 1024 });
    const { items, skipped } = workspaceFromZipEntries(entries);
    let added = 0;
    let updated = 0;
    for (const item of items) {
      const parts = String(item.path || '').split('/').filter(Boolean);
      if (!parts.length) continue;
      let parent = state.workspace.root;
      for (let i = 0; i < parts.length - 1; i += 1) {
        const seg = sanitizeName(parts[i], 'Folder');
        let next = parent.children.find((c) => c.type === 'folder' && c.name === seg);
        if (!next) {
          next = createFolderNode(seg);
          parent.children.push(next);
          if (!state.workspace.expandedFolders.includes(next.id)) state.workspace.expandedFolders.push(next.id);
        }
        parent = next;
      }
      const leafRaw = sanitizeName(parts[parts.length - 1], 'file.txt');
      const existing = parent.children.find((c) => c.name === leafRaw);
      if (existing && existing.type !== 'folder' && existing.type === item.type) {
        if (item.type === 'notebook') existing.cells = item.notebook.cells;
        else existing.content = item.content;
        updated += 1;
      } else {
        const name = uniqueChildName(parent, leafRaw);
        if (item.type === 'notebook') {
          item.notebook.name = name;
          parent.children.push(item.notebook);
        } else {
          parent.children.push(createFileNode(name, item.content));
        }
        added += 1;
      }
    }
    renderTree();
    const activeId = state.workspace.activeFileId;
    const active = activeId ? findNode(state.workspace.root, activeId) : null;
    if (active && active.node.type !== 'folder') {
      showNode(active.node);
    } else {
      const first = firstOpenableNode();
      if (first) {
        state.workspace.activeFileId = first.id;
        showNode(first);
      } else {
        showEmpty();
      }
    }
    if (items.length) markDirty();
    const skipNote = skipped.length ? ` Skipped ${skipped.length} (${skipped[0].path}: ${skipped[0].reason}).` : '';
    if (items.length) {
      toast(`Restored ${added} new and updated ${updated} file${updated === 1 ? '' : 's'}.${skipNote}`, 'success', 3600);
    } else {
      toast(`Nothing restored from that ZIP.${skipNote}`, 'info', 3200);
    }
  } catch (err) {
    toast(`Restore failed: ${(err && err.message) || err}`, 'error', 5400);
  } finally {
    if (input) input.value = '';
  }
}

// ---- local folder open / drag-and-drop --------------------------------------

async function readUploadFileSafe(file) {
  if (!file) return null;
  if (file.size > CONFIG.limits.maxUploadBytes) return { skipped: 'too large' };
  let text;
  try {
    text = await file.text();
  } catch (err) {
    return { skipped: 'unreadable' };
  }
  if (text.includes('\u0000')) return { skipped: 'binary' };
  return { text };
}

async function walkDirectoryHandle(dirHandle, prefix, acc, depth) {
  if (depth > 8 || acc.files.length >= 500) return;
  for await (const [name, handle] of dirHandle.entries()) {
    if (acc.files.length >= 500) break;
    if (!name || name.startsWith('.')) continue;
    const path = prefix ? `${prefix}/${name}` : name;
    if (handle.kind === 'directory') {
      if (name === 'node_modules' || name === '__pycache__') continue;
      await walkDirectoryHandle(handle, path, acc, depth + 1);
    } else {
      let file = null;
      try { file = await handle.getFile(); } catch (err) { acc.skipped += 1; continue; }
      const res = await readUploadFileSafe(file);
      if (!res || res.skipped) { acc.skipped += 1; continue; }
      acc.files.push({ path, text: res.text });
    }
  }
}

async function readFsEntry(entry, prefix, acc, depth = 0) {
  if (!entry || acc.files.length >= 500) return;
  const name = entry.name;
  if (!name || name.startsWith('.')) return;
  const path = prefix ? `${prefix}/${name}` : name;
  if (entry.isDirectory) {
    if (depth > 8 || name === 'node_modules' || name === '__pycache__') return;
    const reader = entry.createReader();
    const readBatch = () => new Promise((resolve) => reader.readEntries(resolve, () => resolve([])));
    let batch;
    do {
      batch = await readBatch();
      for (const child of batch) await readFsEntry(child, path, acc, depth + 1);
    } while (batch.length);
    return;
  }
  if (entry.isFile) {
    const file = await new Promise((resolve) => entry.file(resolve, () => resolve(null)));
    if (!file) { acc.skipped += 1; return; }
    const res = await readUploadFileSafe(file);
    if (!res || res.skipped) { acc.skipped += 1; return; }
    acc.files.push({ path, text: res.text });
  }
}

function partitionByTopFolder(entries) {
  const groups = new Map();
  for (const entry of entries) {
    const parts = String(entry.path || '').split('/').filter(Boolean);
    if (parts.length < 2) continue;
    const top = parts[0];
    if (!groups.has(top)) groups.set(top, []);
    groups.get(top).push({ relPath: parts.slice(1).join('/'), text: entry.text });
  }
  return groups;
}

function importTextEntriesToParent(parent, entries) {
  let added = 0;
  let skipped = 0;
  let firstNode = null;
  let last = null;
  for (const entry of entries) {
    const parts = String(entry.relPath || entry.path || '').split('/').filter(Boolean);
    if (!parts.length) { skipped += 1; continue; }
    let cur = parent;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const seg = sanitizeName(parts[i], 'Folder');
      let next = cur.children.find((c) => c.type === 'folder' && c.name === seg);
      if (!next) {
        next = createFolderNode(seg);
        cur.children.push(next);
        if (state.workspace && !state.workspace.expandedFolders.includes(next.id)) state.workspace.expandedFolders.push(next.id);
      }
      cur = next;
    }
    const base = sanitizeName(parts[parts.length - 1], 'file.txt');
    let node;
    if (/\.ipynb$/i.test(base)) {
      const parsed = parseIpynb(entry.text, base);
      if (!parsed.ok) { skipped += 1; continue; }
      parsed.notebook.name = uniqueChildName(cur, base);
      node = parsed.notebook;
    } else {
      node = createFileNode(uniqueChildName(cur, base), entry.text);
    }
    cur.children.push(node);
    if (!firstNode) firstNode = node;
    last = node;
    added += 1;
  }
  return { added, skipped, firstNode, last };
}

async function importFolderGroups(groups) {
  let total = 0;
  let skipped = 0;
  let firstNode = null;
  let lastNode = null;
  let lastName = '';
  for (const [folderName, entries] of groups) {
    if (!entries || !entries.length) continue;
    const rootName = uniqueChildName(state.workspace.root, sanitizeName(folderName, 'folder'));
    const folder = createFolderNode(rootName);
    state.workspace.root.children.push(folder);
    if (!state.workspace.expandedFolders.includes(folder.id)) state.workspace.expandedFolders.push(folder.id);
    const res = importTextEntriesToParent(folder, entries);
    total += res.added;
    skipped += res.skipped;
    if (!firstNode && res.firstNode) firstNode = res.firstNode;
    if (res.last) lastNode = res.last;
    lastName = rootName;
  }
  if (!total) {
    toast(skipped ? 'No readable text files found in that folder.' : 'That folder is empty.', 'info', 2800);
    return;
  }
  renderTree();
  markDirty();
  const target = firstNode || lastNode;
  if (target) openNode(target.id);
  toast(`Imported ${total} file${total === 1 ? '' : 's'} into ${lastName}${skipped ? ` (${skipped} skipped)` : ''}.`, 'success', 3200);
}

async function openFolderPick() {
  if (typeof window.showDirectoryPicker === 'function') {
    let handle = null;
    try {
      handle = await window.showDirectoryPicker({ mode: 'read' });
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      handle = null;
    }
    if (handle) {
      const acc = { files: [], skipped: 0 };
      try {
        await walkDirectoryHandle(handle, sanitizeName(handle.name || 'folder', 'folder'), acc, 0);
      } catch (err) {
        toast(`Could not read that folder: ${(err && err.message) || err}`, 'error', 4600);
        return;
      }
      const groups = partitionByTopFolder(acc.files);
      if (!groups.size) {
        toast(acc.skipped ? 'No readable text files found in that folder.' : 'That folder is empty.', 'info', 2800);
        return;
      }
      await importFolderGroups(groups);
      return;
    }
  }
  const input = $('folder-upload');
  if (input) input.click();
}

async function handleFolderUpload(fileList) {
  const files = Array.from(fileList || []);
  const input = $('folder-upload');
  if (input) input.value = '';
  if (!files.length) return;
  const entries = [];
  for (const file of files) {
    const rel = file.webkitRelativePath || file.name;
    const res = await readUploadFileSafe(file);
    if (!res || res.skipped) continue;
    entries.push({ path: rel, text: res.text });
  }
  const groups = partitionByTopFolder(entries);
  if (!groups.size) {
    toast('No readable text files found in that folder.', 'info', 2800);
    return;
  }
  await importFolderGroups(groups);
}

let dropOverlayDepth = 0;

function dragHasFiles(event) {
  const dt = event.dataTransfer;
  if (!dt) return false;
  const types = Array.from(dt.types || []);
  return types.includes('Files');
}

function showDropOverlay() {
  const ov = $('drop-overlay');
  if (!ov) return;
  ov.classList.remove('hidden');
  ov.setAttribute('aria-hidden', 'false');
}

function hideDropOverlay() {
  dropOverlayDepth = 0;
  const ov = $('drop-overlay');
  if (!ov) return;
  ov.classList.add('hidden');
  ov.setAttribute('aria-hidden', 'true');
}

function onWindowDragEnter(event) {
  if (!dragHasFiles(event)) return;
  event.preventDefault();
  dropOverlayDepth += 1;
  showDropOverlay();
}

function onWindowDragOver(event) {
  if (!dragHasFiles(event)) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
}

function onWindowDragLeave(event) {
  if (!dragHasFiles(event)) return;
  dropOverlayDepth = Math.max(0, dropOverlayDepth - 1);
  if (dropOverlayDepth === 0) hideDropOverlay();
}

async function handleWindowDrop(event) {
  if (!dragHasFiles(event) && !(event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files.length)) return;
  event.preventDefault();
  hideDropOverlay();
  const dt = event.dataTransfer;
  if (!dt) return;
  const items = [];
  if (dt.items && dt.items.length) {
    for (let i = 0; i < dt.items.length; i += 1) {
      const item = dt.items[i];
      if (item.kind !== 'file') continue;
      let entry = null;
      if (typeof item.webkitGetAsEntry === 'function') {
        try { entry = item.webkitGetAsEntry(); } catch (err) { entry = null; }
      }
      items.push({ item, entry });
    }
  }
  const hasEntryDirs = items.some(({ entry }) => entry && entry.isDirectory);
  if (!hasEntryDirs) {
    const files = [];
    for (const { item } of items) {
      if (typeof item.getAsFile === 'function') {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (!files.length && dt.files && dt.files.length) {
      await handleUpload(dt.files);
      return;
    }
    if (files.length) await handleUpload(files);
    return;
  }
  const acc = { files: [], skipped: 0 };
  for (const { entry } of items) {
    if (!entry) continue;
    try { await readFsEntry(entry, '', acc, 0); } catch (err) { acc.skipped += 1; }
  }
  const rootEntries = acc.files.filter((e) => !e.path.includes('/'));
  const dirEntries = acc.files.filter((e) => e.path.includes('/'));
  if (rootEntries.length) {
    const res = importTextEntriesToParent(state.workspace.root, rootEntries.map((e) => ({ relPath: e.path, text: e.text })));
    if (res.added) {
      renderTree();
      markDirty();
      if (res.last) openNode(res.last.id);
      toast(`Added ${res.added} file${res.added === 1 ? '' : 's'}.`, 'success', 2600);
    }
  }
  if (dirEntries.length) {
    const groups = partitionByTopFolder(dirEntries);
    if (groups.size) await importFolderGroups(groups);
  }
  if (!rootEntries.length && !dirEntries.length) {
    toast(acc.skipped ? 'No readable text files were dropped.' : 'Nothing to import.', 'info', 2800);
  }
}

// ---- Python REPL ------------------------------------------------------------

function openRepl() {
  const dock = $('repl-dock');
  if (!dock) return;
  dock.classList.remove('hidden');
  state.repl.open = true;
  setTimeout(() => {
    const input = $('repl-input');
    if (input) input.focus();
  }, 30);
}

function closeRepl() {
  const dock = $('repl-dock');
  if (dock) dock.classList.add('hidden');
  state.repl.open = false;
}

function toggleRepl() {
  if (state.repl.open) closeRepl();
  else openRepl();
}

function clearReplOutput() {
  const out = $('repl-output');
  if (out) out.innerHTML = '';
  if (state.stdin && typeof state.stdin.cellId === 'string' && state.stdin.cellId.startsWith(REPL_PREFIX)) {
    removeStdinRow();
  }
  const input = $('repl-input');
  if (input) input.focus();
}

function scrollReplToBottom() {
  const out = $('repl-output');
  if (out) out.scrollTop = out.scrollHeight;
}

function replEcho(prompt, code) {
  const out = $('repl-output');
  if (!out) return;
  const lines = String(code == null ? '' : code).split('\n');
  lines.forEach((line, index) => {
    const pre = document.createElement('pre');
    pre.className = 'repl-echo';
    pre.textContent = `${index === 0 ? prompt : '...'} ${line}`;
    out.appendChild(pre);
  });
}

function autoSizeReplInput() {
  const input = $('repl-input');
  if (!input) return;
  input.style.height = 'auto';
  input.style.height = `${Math.min(120, Math.max(32, input.scrollHeight))}px`;
}

function onReplInputKeydown(event) {
  if (event.isComposing) return;
  const input = event.currentTarget;
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    submitRepl();
    return;
  }
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
  if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
  if (input.value.includes('\n')) return;
  const history = state.repl.history;
  if (!history.length) return;
  if (event.key === 'ArrowUp') {
    event.preventDefault();
    if (state.repl.histIndex < 0) {
      state.repl.draft = input.value;
      state.repl.histIndex = history.length - 1;
    } else if (state.repl.histIndex > 0) {
      state.repl.histIndex -= 1;
    }
    input.value = history[state.repl.histIndex] || '';
  } else {
    if (state.repl.histIndex < 0) return;
    event.preventDefault();
    if (state.repl.histIndex < history.length - 1) {
      state.repl.histIndex += 1;
      input.value = history[state.repl.histIndex] || '';
    } else {
      state.repl.histIndex = -1;
      input.value = state.repl.draft || '';
    }
  }
  autoSizeReplInput();
  const end = input.value.length;
  try { input.setSelectionRange(end, end); } catch (err) { /* ignore */ }
}

async function submitRepl() {
  if (state.repl.busy) return;
  const input = $('repl-input');
  const raw = input.value;
  const code = raw.replace(/\r\n/g, '\n');
  if (!code.trim()) return;
  if (!state.workspace) return;
  state.repl.busy = true;
  const btn = $('btn-repl-run');
  if (btn) btn.disabled = true;
  const seq = ++state.repl.seq;
  const cellId = `${REPL_PREFIX}${seq}`;

  const out = $('repl-output');
  replEcho(code.includes('\n') ? '>>>' : '>>>', code);
  const resultWrap = document.createElement('div');
  resultWrap.className = 'repl-result';
  const live = document.createElement('pre');
  live.className = 'live-stream repl-line';
  resultWrap.appendChild(live);
  out.appendChild(resultWrap);
  state.repl.liveEl = live;

  state.repl.history.push(code);
  if (state.repl.history.length > 100) state.repl.history.shift();
  state.repl.histIndex = -1;
  state.repl.draft = '';
  input.value = '';
  autoSizeReplInput();
  scrollReplToBottom();

  const files = collectFilesMap(state.workspace.root);
  let result;
  try {
    result = await state.runtime.run({
      cellId,
      code,
      filename: '<repl>',
      files,
      freshNamespace: false,
    });
  } catch (err) {
    const message = String((err && err.message) || err);
    result = {
      cellId,
      ok: false,
      cancelled: false,
      outputs: [{
        output_type: 'error',
        ename: 'RuntimeError',
        evalue: message,
        traceback: [message],
      }],
      executionCount: 0,
      fsFiles: {},
    };
  }
  if (result && result.fsFiles) applyFsFiles(result.fsFiles);
  if (state.stdin && state.stdin.cellId === cellId) removeStdinRow();
  state.repl.busy = false;
  state.repl.liveEl = null;
  if (btn) btn.disabled = false;

  resultWrap.innerHTML = '';
  const outputs = Array.isArray(result && result.outputs) ? result.outputs : [];
  if (result && result.hardRestart) {
    resetExecutionCounts();
    toast('Stop took too long — the Python runtime was restarted and variables were cleared.', 'info', 4200);
  }
  if (result && result.cancelled && !outputs.length) {
    const note = document.createElement('div');
    note.className = 'repl-line';
    note.textContent = 'Run cancelled.';
    resultWrap.appendChild(note);
  } else if (outputs.length) {
    renderOutputs(resultWrap, outputs);
    enhanceTables(resultWrap);
  }
  scrollReplToBottom();
  if (state.repl.open) input.focus();
}

// ---- snippets ---------------------------------------------------------------

function openSnippetsModal() {
  $('modal-snippets').classList.remove('hidden');
  const search = $('snippet-search');
  if (search) {
    search.value = '';
    setTimeout(() => search.focus(), 30);
  }
  renderSnippets('');
}

function renderSnippets(filter = '') {
  const list = $('snippet-list');
  if (!list) return;
  const q = String(filter || '').trim().toLowerCase();
  const items = SNIPPETS.filter((s) => {
    if (!q) return true;
    return `${s.title} ${s.category} ${s.description} ${s.code}`.toLowerCase().includes(q);
  });
  list.innerHTML = '';
  if (!items.length) {
    const empty = document.createElement('div');
    empty.className = 'inspector-empty';
    empty.textContent = 'No snippets match that filter.';
    list.appendChild(empty);
    return;
  }
  const frag = document.createDocumentFragment();
  for (const snippet of items) {
    const card = document.createElement('div');
    card.className = 'snippet-card';
    card.dataset.snippet = snippet.id;
    const head = document.createElement('div');
    head.className = 'snippet-head';
    const title = document.createElement('div');
    title.className = 'snippet-title';
    title.textContent = snippet.title;
    const cat = document.createElement('span');
    cat.className = 'snippet-cat';
    cat.textContent = snippet.category;
    head.append(title, cat);
    const desc = document.createElement('div');
    desc.className = 'snippet-desc';
    desc.textContent = snippet.description;
    const code = document.createElement('pre');
    code.className = 'snippet-code';
    code.textContent = snippet.code;
    const actions = document.createElement('div');
    actions.className = 'snippet-actions';
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'btn btn-ghost btn-sm snippet-copy';
    copy.textContent = 'Copy';
    const insert = document.createElement('button');
    insert.type = 'button';
    insert.className = 'btn btn-primary btn-sm snippet-insert';
    insert.textContent = 'Insert cell';
    actions.append(copy, insert);
    card.append(head, desc, code, actions);
    frag.appendChild(card);
  }
  list.appendChild(frag);
}

function insertCodeCell(code) {
  const node = activeNotebook();
  if (!node) {
    toast('Open a notebook first to insert a snippet.', 'info', 2600);
    return null;
  }
  const cell = createCell('code', code);
  let idx = node.cells.length;
  let afterEl = null;
  if (state.activeCellId) {
    const active = state.cellViews.get(state.activeCellId);
    if (active) {
      const i = node.cells.indexOf(active.cell);
      if (i >= 0) {
        idx = i + 1;
        afterEl = active.el;
      }
    }
  }
  node.cells.splice(idx, 0, cell);
  const newView = buildCellView(node, cell, afterEl);
  refreshNotebookMeta();
  markDirty();
  setActiveCell(cell.id);
  setTimeout(() => {
    if (newView.editor) newView.editor.focus();
    newView.el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, 30);
  return newView;
}

async function handleSnippetClick(event) {
  const card = event.target.closest('.snippet-card');
  if (!card) return;
  const snippet = SNIPPETS.find((s) => s.id === card.dataset.snippet);
  if (!snippet) return;
  if (event.target.closest('.snippet-insert')) {
    const view = insertCodeCell(snippet.code);
    if (view) {
      closeModal('modal-snippets');
      toast('Snippet inserted as a new code cell.', 'success', 2200);
    }
    return;
  }
  if (event.target.closest('.snippet-copy')) {
    const ok = await copyToClipboard(snippet.code);
    toast(ok ? 'Snippet copied to clipboard.' : 'Copy failed — clipboard access was blocked.', ok ? 'success' : 'info', 2400);
  }
}

// ---- workspace search -------------------------------------------------------

function openSearchModal() {
  $('modal-search').classList.remove('hidden');
  const input = $('search-input');
  if (input) {
    setTimeout(() => {
      input.focus();
      input.select();
    }, 30);
    if (input.value.trim()) runSearch(input.value);
  }
}

function scheduleSearch(value) {
  clearTimeout(state.search.timer);
  const query = String(value || '');
  if (!query.trim()) {
    state.search.items = [];
    const results = $('search-results');
    if (results) results.innerHTML = '';
    return;
  }
  state.search.timer = setTimeout(() => runSearch(query), 140);
}

function buildSnippetNode(line, query) {
  const wrap = document.createElement('div');
  wrap.className = 'search-snippet';
  const text = String(line == null ? '' : line);
  const needle = String(query || '').toLowerCase();
  if (!needle) {
    wrap.textContent = text;
    return wrap;
  }
  const lower = text.toLowerCase();
  let cursor = 0;
  let found = lower.indexOf(needle, 0);
  if (found < 0) {
    wrap.textContent = text;
    return wrap;
  }
  // Keep the highlighted match visible inside very long lines.
  let start = 0;
  if (found > 120) {
    start = found - 60;
    while (start > 0 && start < text.length && /\S/.test(text[start - 1]) && /\S/.test(text[start])) start -= 1;
    cursor = start;
  }
  let scannedFrom = 0;
  while ((found = lower.indexOf(needle, Math.max(scannedFrom, cursor))) >= 0) {
    if (found > cursor) wrap.appendChild(document.createTextNode(text.slice(cursor, found)));
    const mark = document.createElement('mark');
    mark.textContent = text.slice(found, found + needle.length);
    wrap.appendChild(mark);
    cursor = found + needle.length;
    scannedFrom = cursor;
    if (cursor - start > 260) break;
  }
  if (cursor < text.length) {
    let tail = text.slice(cursor);
    if (tail.length > 140) tail = `${tail.slice(0, 140)}…`;
    wrap.appendChild(document.createTextNode(tail));
  }
  return wrap;
}

function walkAllNodes(node, fn) {
  if (!node) return;
  fn(node);
  if (node.type === 'folder' && Array.isArray(node.children)) {
    for (const child of node.children) walkAllNodes(child, fn);
  }
}

function runSearch(rawQuery) {
  clearTimeout(state.search.timer);
  state.search.timer = null;
  const query = String(rawQuery || '').trim();
  const container = $('search-results');
  if (!container) return;
  container.innerHTML = '';
  state.search.items = [];
  if (!query) return;
  const needle = query.toLowerCase();
  const root = state.workspace.root;
  const items = [];
  let total = 0;
  const LIMIT = 100;

  walkAllNodes(root, (node) => {
    if (total >= LIMIT) return;
    if (node.type === 'notebook') {
      const nbPath = getNodePath(root, node.id) || node.name;
      const cells = Array.isArray(node.cells) ? node.cells : [];
      for (let ci = 0; ci < cells.length && total < LIMIT; ci += 1) {
        const cell = cells[ci];
        const lines = String(cell.source || '').split('\n');
        for (let li = 0; li < lines.length && total < LIMIT; li += 1) {
          if (!lines[li].toLowerCase().includes(needle)) continue;
          total += 1;
          items.push({
            nodeId: node.id,
            notebookId: node.id,
            cellId: cell.id,
            kind: 'notebook',
            file: nbPath,
            location: `cell ${ci + 1} (${cell.cell_type}) · line ${li + 1}`,
            lineNumber: li + 1,
            text: lines[li],
          });
        }
      }
      return;
    }
    if (node.type === 'file') {
      const filePath = getNodePath(root, node.id) || node.name;
      const lines = String(node.content || '').split('\n');
      for (let li = 0; li < lines.length && total < LIMIT; li += 1) {
        if (!lines[li].toLowerCase().includes(needle)) continue;
        total += 1;
        items.push({
          nodeId: node.id,
          kind: 'file',
          file: filePath,
          location: `line ${li + 1}`,
          lineNumber: li + 1,
          text: lines[li],
        });
      }
    }
  });

  state.search.items = items;
  if (!items.length) {
    const empty = document.createElement('div');
    empty.className = 'search-summary';
    empty.textContent = 'No matches.';
    container.appendChild(empty);
    return;
  }
  const summary = document.createElement('div');
  summary.className = 'search-summary';
  summary.textContent = total >= LIMIT
    ? `Showing the first ${items.length} matches — refine the search to narrow it down.`
    : `${total} match${total === 1 ? '' : 'es'}`;
  container.appendChild(summary);
  const frag = document.createDocumentFragment();
  items.forEach((item, index) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'search-item';
    btn.dataset.index = String(index);
    const head = document.createElement('div');
    head.className = 'search-item-head';
    const file = document.createElement('span');
    file.className = 'search-item-file';
    file.textContent = item.file;
    const loc = document.createElement('span');
    loc.className = 'search-item-loc';
    loc.textContent = item.location;
    head.append(file, loc);
    btn.append(head, buildSnippetNode(item.text, query));
    frag.appendChild(btn);
  });
  container.appendChild(frag);
}

function openSearchResult(item) {
  if (!item) return;
  closeModal('modal-search');
  const targetId = item.notebookId || item.nodeId;
  if (!targetId) return;
  if (state.workspace.activeFileId !== targetId) openNode(targetId);
  const node = findNode(state.workspace.root, targetId);
  if (!node) return;
  if (item.kind === 'notebook') {
    const cell = (node.node.cells || []).find((c) => c.id === item.cellId);
    if (!cell) return;
    const view = state.cellViews.get(cell.id);
    if (!view) return;
    setActiveCell(cell.id);
    if (cell.cell_type === 'code') {
      revealEditorLine(view.editor, item.lineNumber);
    } else {
      if (!state.mdEditing.has(cell.id)) beginMarkdownEdit(view);
      revealEditorLine(view.mdEditor, item.lineNumber);
    }
    view.el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  } else {
    const fv = state.fileView;
    if (fv && fv.nodeId === targetId && fv.editor) {
      if (fv.csvMode) toggleCsvView();
      revealEditorLine(fv.editor, item.lineNumber);
    }
  }
}

// ---- variable inspector -----------------------------------------------------

function openInspectorModal() {
  $('modal-inspector').classList.remove('hidden');
  refreshInspector();
}

async function refreshInspector() {
  const status = $('inspector-status');
  const body = $('inspector-body');
  const btn = $('btn-inspector-refresh');
  if (!status || !body) return;
  if (!state.runtime || state.runtime.state === 'error') {
    status.textContent = 'The Python runtime is not available. Restart it from the toolbar and refresh.';
    body.innerHTML = '';
    return;
  }
  status.textContent = 'Loading variables…';
  body.innerHTML = '';
  if (btn) btn.disabled = true;
  let items = [];
  try {
    items = await state.runtime.inspect();
  } catch (err) {
    items = [];
  }
  if (btn) btn.disabled = false;
  const el = $('modal-inspector');
  if (el && el.classList.contains('hidden')) return;
  if (!Array.isArray(items) || !items.length) {
    status.textContent = 'No variables defined yet. Run a code cell and refresh.';
    body.innerHTML = '';
    return;
  }
  status.textContent = `${items.length} variable${items.length === 1 ? '' : 's'}`;
  const table = document.createElement('table');
  table.className = 'inspector-table';
  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  for (const label of ['Name', 'Type', 'Size', 'Value']) {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = label;
    headRow.appendChild(th);
  }
  thead.appendChild(headRow);
  const tbody = document.createElement('tbody');
  for (const item of items) {
    const tr = document.createElement('tr');
    const nameTd = document.createElement('td');
    nameTd.className = 'inspector-name';
    nameTd.textContent = item.name || '';
    const typeTd = document.createElement('td');
    typeTd.className = 'inspector-type';
    const typeName = item.type || 'object';
    typeTd.textContent = item.module && item.module !== 'builtins' ? `${item.module}.${typeName}` : typeName;
    const sizeTd = document.createElement('td');
    sizeTd.className = 'inspector-size';
    sizeTd.textContent = item.size || '—';
    const reprTd = document.createElement('td');
    reprTd.className = 'inspector-repr';
    reprTd.textContent = item.repr || '';
    tr.append(nameTd, typeTd, sizeTd, reprTd);
    tbody.appendChild(tr);
  }
  table.append(thead, tbody);
  body.appendChild(table);
}

// ---- command palette --------------------------------------------------------

function paletteCommands() {
  return [
    { group: 'Run', label: 'Run all cells', hint: 'Ctrl+Shift+Enter', icon: 'runAll', run: () => runNotebook(activeNotebook()) },
    { group: 'Run', label: 'Restart runtime', hint: '', icon: 'restart', run: restartRuntime },
    { group: 'Run', label: 'Restart & run notebook', hint: '', icon: 'restart', run: restartAndRun },
    { group: 'Run', label: 'Stop execution', hint: '', icon: 'stop', run: stopRuntime },
    { group: 'Run', label: 'Clear notebook outputs', hint: '', icon: 'clear', run: clearOutputs },
    { group: 'Workspace', label: 'New notebook', hint: '', icon: 'notebookPlus', run: createNewNotebook },
    { group: 'Workspace', label: 'New text file', hint: '', icon: 'filePlus', run: createNewFile },
    { group: 'Workspace', label: 'New folder', hint: '', icon: 'folderPlus', run: createNewFolder },
    { group: 'Workspace', label: 'Open local folder…', hint: '', icon: 'folderOpen', run: openFolderPick },
    { group: 'Workspace', label: 'Upload files…', hint: '', icon: 'upload', run: () => $('file-upload').click() },
    { group: 'Workspace', label: 'Save workspace', hint: 'Ctrl+S', icon: 'save', run: saveNow },
    { group: 'Workspace', label: 'Backup workspace (.zip)', hint: '', icon: 'archive', run: backupWorkspaceZip },
    { group: 'Workspace', label: 'Restore from backup…', hint: '', icon: 'upload', run: () => $('restore-upload').click() },
    { group: 'Tools', label: 'Search workspace', hint: 'Ctrl+Shift+F', icon: 'search', run: openSearchModal },
    { group: 'Tools', label: 'Code snippets', hint: '', icon: 'snippet', run: openSnippetsModal },
    { group: 'Tools', label: 'Variable inspector', hint: 'Ctrl+Shift+E', icon: 'variable', run: openInspectorModal },
    { group: 'Tools', label: 'Python REPL', hint: '', icon: 'terminal', run: openRepl },
    { group: 'Tools', label: 'Live preview server', hint: 'Ctrl+Shift+L', icon: 'live', run: openLiveModal },
    { group: 'Tools', label: 'Push to GitHub', hint: 'Ctrl+Shift+G', icon: 'github', run: openGithubModal },
    { group: 'Tools', label: 'Packages & libraries', hint: '', icon: 'packages', run: openPackagesModal },
    { group: 'Tools', label: 'Keyboard shortcuts', hint: 'Ctrl+Shift+H', icon: 'keyboard', run: openShortcutsModal },
    { group: 'Tools', label: 'Install PyForge app', hint: '', icon: 'install', run: installApp },
    { group: 'Export', label: 'Export notebook as HTML', hint: '', icon: 'html', run: exportActiveHtml },
    { group: 'Export', label: 'Export notebook as .py', hint: '', icon: 'python', run: exportNotebookPython },
    { group: 'Export', label: 'Share link for current item', hint: '', icon: 'share', run: shareActive },
    { group: 'View', label: 'Toggle sidebar', hint: 'Ctrl+B', icon: 'sidebar', run: toggleSidebar },
    { group: 'View', label: 'Toggle light / dark theme', hint: '', icon: 'sun', run: toggleTheme },
    {
      group: 'View',
      label: 'Toggle CSV table view',
      hint: '',
      icon: 'table',
      run: () => {
        const fv = state.fileView;
        if (fv && fv.node && /\.(csv|tsv)$/i.test(fv.node.name)) toggleCsvView();
        else toast('Open a CSV or TSV file to use the table view.', 'info', 2400);
      },
    },
  ];
}

function paletteAllItems() {
  const items = paletteCommands().map((cmd) => ({ ...cmd }));
  if (state.workspace && state.workspace.root) {
    walkAllNodes(state.workspace.root, (node) => {
      if (node.type === 'folder') return;
      const path = getNodePath(state.workspace.root, node.id) || node.name;
      items.push({
        group: 'Files',
        label: path,
        hint: node.type === 'notebook' ? 'Notebook' : 'File',
        icon: node.type === 'notebook' ? 'notebook' : 'fileText',
        run: () => openNode(node.id),
      });
    });
  }
  return items;
}

function filterPalette(query) {
  const q = String(query || '').trim().toLowerCase();
  const all = paletteAllItems();
  const matched = all.filter((item) => {
    if (!q) return true;
    return `${item.label} ${item.hint || ''} ${item.group || ''}`.toLowerCase().includes(q);
  });
  state.palette.items = matched.slice(0, 80);
  state.palette.index = 0;
  renderPalette();
}

function openPalette() {
  const modal = $('modal-palette');
  if (!modal) return;
  modal.classList.remove('hidden');
  state.palette.open = true;
  const input = $('palette-input');
  input.value = '';
  filterPalette('');
  setTimeout(() => {
    input.focus();
  }, 20);
}

function closePalette() {
  const modal = $('modal-palette');
  if (modal) modal.classList.add('hidden');
  state.palette.open = false;
}

function renderPalette() {
  const list = $('palette-list');
  if (!list) return;
  list.innerHTML = '';
  const items = state.palette.items;
  if (!items.length) {
    const empty = document.createElement('div');
    empty.className = 'palette-empty';
    empty.textContent = 'No matching commands or files.';
    list.appendChild(empty);
    return;
  }
  const frag = document.createDocumentFragment();
  let lastGroup = null;
  items.forEach((item, index) => {
    if (item.group !== lastGroup) {
      const head = document.createElement('div');
      head.className = 'palette-group';
      head.textContent = item.group || 'Commands';
      frag.appendChild(head);
      lastGroup = item.group;
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'palette-item';
    btn.dataset.index = String(index);
    btn.setAttribute('role', 'option');
    btn.setAttribute('aria-selected', index === state.palette.index ? 'true' : 'false');
    const ic = document.createElement('span');
    ic.className = 'palette-icon';
    ic.innerHTML = icon(item.icon || 'command', 15);
    const label = document.createElement('span');
    label.className = 'palette-label';
    label.textContent = item.label;
    const hint = document.createElement('span');
    hint.className = 'palette-hint';
    hint.textContent = item.hint || '';
    btn.append(ic, label, hint);
    frag.appendChild(btn);
  });
  list.appendChild(frag);
  updatePaletteActive();
}

function updatePaletteActive() {
  const list = $('palette-list');
  if (!list) return;
  const nodes = list.querySelectorAll('.palette-item');
  nodes.forEach((node) => {
    const active = Number(node.dataset.index) === state.palette.index;
    node.classList.toggle('active', active);
    node.setAttribute('aria-selected', active ? 'true' : 'false');
    if (active && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ block: 'nearest' });
    }
  });
}

function onPaletteInput(event) {
  filterPalette(event.target.value);
}

function onPaletteKeydown(event) {
  if (event.key === 'Escape') {
    event.preventDefault();
    closePalette();
    return;
  }
  const count = state.palette.items.length;
  if (!count) return;
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    state.palette.index = (state.palette.index + 1) % count;
    updatePaletteActive();
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    state.palette.index = (state.palette.index - 1 + count) % count;
    updatePaletteActive();
  } else if (event.key === 'Enter') {
    event.preventDefault();
    runPaletteIndex(state.palette.index);
  }
}

function runPaletteIndex(index) {
  const item = state.palette.items[index];
  if (!item) return;
  closePalette();
  Promise.resolve()
    .then(() => item.run())
    .catch((err) => toast(`Command failed: ${(err && err.message) || err}`, 'error', 4600));
}

// ---- live preview server ----------------------------------------------------

function collectLiveFiles() {
  const files = {};
  if (!state.workspace) return files;
  const walk = (node, dir) => {
    if (!node) return;
    if (node.type === 'folder') {
      const next = node.name ? [...dir, node.name] : dir;
      for (const child of node.children || []) walk(child, next);
      return;
    }
    if (node.type === 'file') {
      const path = [...dir, node.name].join('/');
      files[path] = String(node.content == null ? '' : node.content);
    }
  };
  walk(state.workspace.root, []);
  return files;
}

function populateLiveEntries() {
  const select = $('live-entry');
  if (!select) return;
  const files = collectLiveFiles();
  const htmls = Object.keys(files).filter((name) => /\.html?$/i.test(name)).sort((a, b) => a.localeCompare(b));
  const previous = select.value || state.live.entry || '';
  select.innerHTML = '';
  if (!htmls.length) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'No HTML files in workspace';
    select.appendChild(opt);
    select.value = '';
    state.live.entry = null;
    select.disabled = true;
    return;
  }
  for (const name of htmls) {
    const opt = document.createElement('option');
    opt.value = name;
    opt.textContent = name;
    select.appendChild(opt);
  }
  const preferred = htmls.includes(previous) ? previous : (findDefaultEntry(files) || htmls[0]);
  select.value = preferred;
  state.live.entry = preferred;
  select.disabled = state.live.running;
}

function updateLiveButtons() {
  const running = !!state.live.running;
  const hasEntry = !!state.live.entry && /\.html?$/i.test(state.live.entry);
  const start = $('btn-live-start');
  const stop = $('btn-live-stop');
  const open = $('btn-live-open');
  const entry = $('live-entry');
  const top = $('btn-live');
  if (start) start.disabled = running || !hasEntry;
  if (stop) stop.disabled = !running;
  if (open) open.disabled = !running;
  if (entry) entry.disabled = running || !hasEntry;
  if (top) top.classList.toggle('active', running);
}

function setLiveStatus(text, cls = '') {
  const el = $('live-status');
  if (!el) return;
  el.textContent = text;
  el.className = `modal-status${cls ? ` ${cls}` : ''}`;
}

function openLiveModal() {
  $('modal-live').classList.remove('hidden');
  populateLiveEntries();
  if (!state.live.running) {
    if (state.live.entry) setLiveStatus('Choose an HTML file and press Start server.');
    else setLiveStatus('Add an .html file to the workspace to start the live preview server.');
  }
  updateLiveButtons();
}

async function startLiveServer() {
  if (state.live.running) return true;
  if (!state.workspace) return false;
  const files = collectLiveFiles();
  const select = $('live-entry');
  const entry = (select && select.value) || findDefaultEntry(files) || '';
  if (!entry || !(entry in files)) {
    setLiveStatus('Choose an HTML file in the workspace first.', 'err');
    updateLiveButtons();
    return false;
  }
  state.live.entry = entry;
  const frame = $('live-preview');
  const startBtn = $('btn-live-start');
  if (startBtn) startBtn.disabled = true;
  setLiveStatus('Starting preview server…');
  let started = false;
  try {
    const { scope } = await ensureLiveWorker(location.href);
    await publishLiveFiles(files, { scope });
    if (state.live.blobUrl) {
      try { URL.revokeObjectURL(state.live.blobUrl); } catch (err) { /* ignore */ }
    }
    state.live = {
      running: true,
      mode: 'sw',
      scope,
      entry,
      inlineHtml: '',
      blobUrl: null,
      syncSeq: state.live.syncSeq + 1,
    };
    if (frame) {
      frame.removeAttribute('srcdoc');
      frame.src = liveFileUrl(entry, scope);
    }
    started = true;
    setLiveStatus(`Serving ${entry} at ${scope} — saving a file refreshes the preview.`, 'ok');
  } catch (err) {
    try {
      const html = rewriteHtmlInline(files[entry], files, entry);
      if (state.live.blobUrl) {
        try { URL.revokeObjectURL(state.live.blobUrl); } catch (e) { /* ignore */ }
      }
      const blobUrl = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
      state.live = {
        running: true,
        mode: 'inline',
        scope: null,
        entry,
        inlineHtml: html,
        blobUrl,
        syncSeq: state.live.syncSeq + 1,
      };
      if (frame) {
        frame.removeAttribute('src');
        frame.srcdoc = html;
      }
      started = true;
      setLiveStatus(`Preview running in inline mode (${(err && err.message) || 'service worker unavailable'}). Saves refresh the preview.`, 'ok');
    } catch (err2) {
      state.live.running = false;
      setLiveStatus(`Could not start preview: ${(err2 && err2.message) || err2}`, 'err');
    }
  }
  updateLiveButtons();
  return started;
}

function stopLiveServer() {
  const previous = state.live;
  if (previous.blobUrl) {
    try { URL.revokeObjectURL(previous.blobUrl); } catch (err) { /* ignore */ }
  }
  const frame = $('live-preview');
  if (frame) {
    frame.removeAttribute('src');
    frame.srcdoc = '<!doctype html><html><body></body></html>';
  }
  state.live = {
    running: false,
    mode: null,
    scope: null,
    entry: previous.entry,
    inlineHtml: '',
    blobUrl: null,
    syncSeq: previous.syncSeq + 1,
  };
  setLiveStatus('Preview stopped.');
  updateLiveButtons();
}

function openLiveInNewTab() {
  if (!state.live.running || !state.live.entry) {
    toast('Start the live preview server first.', 'info', 2200);
    return;
  }
  let url = '';
  if (state.live.mode === 'sw' && state.live.scope) {
    url = liveFileUrl(state.live.entry, state.live.scope);
  } else {
    if (!state.live.blobUrl && state.live.inlineHtml) {
      state.live.blobUrl = URL.createObjectURL(new Blob([state.live.inlineHtml], { type: 'text/html' }));
    }
    url = state.live.blobUrl || '';
  }
  if (!url) {
    toast('No preview URL is available.', 'info', 2200);
    return;
  }
  const win = window.open(url, '_blank', 'noopener');
  if (!win) toast('Allow pop-ups to open the preview in a new tab.', 'info', 2800);
}

async function refreshLiveAfterSave() {
  if (!state.live.running) return;
  const auto = $('live-autoreload');
  if (auto && !auto.checked) return;
  const files = collectLiveFiles();
  const entry = state.live.entry || '';
  if (!entry || !(entry in files)) {
    setLiveStatus(`Entry file "${entry}" was removed or renamed. Stop and start the preview again.`, 'err');
    return;
  }
  if (state.live.mode === 'sw') {
    try {
      await publishLiveFiles(files, { scope: state.live.scope });
      notifyLiveReload();
      state.live.syncSeq += 1;
    } catch (err) {
      setLiveStatus(`Could not refresh the preview: ${(err && err.message) || err}`, 'err');
    }
  } else if (state.live.mode === 'inline') {
    try {
      const html = rewriteHtmlInline(files[entry], files, entry);
      state.live.inlineHtml = html;
      if (state.live.blobUrl) {
        try { URL.revokeObjectURL(state.live.blobUrl); } catch (err) { /* ignore */ }
      }
      state.live.blobUrl = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
      const frame = $('live-preview');
      if (frame) frame.srcdoc = html;
      state.live.syncSeq += 1;
    } catch (err) {
      setLiveStatus(`Could not refresh the inline preview: ${(err && err.message) || err}`, 'err');
    }
  }
}

// ---- GitHub push ------------------------------------------------------------

function ghReadSaved() {
  try {
    const localToken = localStorage.getItem(GH_TOKEN_KEY);
    if (localToken) {
      let config = {};
      try { config = JSON.parse(localStorage.getItem(GH_CONFIG_KEY) || '{}') || {}; } catch (err) { config = {}; }
      return { token: localToken, config, remember: true };
    }
    const session = sessionStorage.getItem(GH_SESSION_KEY);
    if (session) {
      const parsed = JSON.parse(session);
      if (parsed && typeof parsed.token === 'string' && parsed.token) {
        return { token: parsed.token, config: parsed.config || {}, remember: false };
      }
    }
  } catch (err) {
    /* storage unavailable */
  }
  return null;
}

function ghClearStorage() {
  try { localStorage.removeItem(GH_TOKEN_KEY); } catch (err) { /* ignore */ }
  try { localStorage.removeItem(GH_CONFIG_KEY); } catch (err) { /* ignore */ }
  try { sessionStorage.removeItem(GH_SESSION_KEY); } catch (err) { /* ignore */ }
}

function ghPersist(token, config, remember) {
  ghClearStorage();
  const clean = {
    repo: String((config && config.repo) || ''),
    branch: String((config && config.branch) || ''),
    prefix: String((config && config.prefix) || ''),
  };
  try {
    if (remember) {
      localStorage.setItem(GH_TOKEN_KEY, token);
      localStorage.setItem(GH_CONFIG_KEY, JSON.stringify(clean));
    } else {
      sessionStorage.setItem(GH_SESSION_KEY, JSON.stringify({ token, config: clean }));
    }
  } catch (err) {
    /* storage unavailable — connection still works for this tab */
  }
}

function closeGhPermission() {
  const panel = $('gh-permission-panel');
  if (panel) panel.classList.add('hidden');
  const check = $('gh-permission-check');
  if (check) check.checked = false;
  const confirm = $('btn-gh-permission-confirm');
  if (confirm) {
    confirm.disabled = true;
    confirm.textContent = 'Push now';
  }
  const cancel = $('btn-gh-permission-cancel');
  if (cancel) cancel.disabled = false;
  state.gh.pending = null;
}

function ghPopulatePushSelects() {
  if (!state.workspace) return;
  const fileSel = $('gh-file-select');
  const folderSel = $('gh-folder-select');
  const files = [];
  const folders = [];
  walkAllNodes(state.workspace.root, (node) => {
    if (node.type === 'folder') {
      if (node.id !== state.workspace.root.id) folders.push(node);
    } else {
      files.push(node);
    }
  });
  const pathOf = (node) => getNodePath(state.workspace.root, node.id) || node.name;
  files.sort((a, b) => pathOf(a).localeCompare(pathOf(b)));
  folders.sort((a, b) => pathOf(a).localeCompare(pathOf(b)));
  const fill = (select, nodes, emptyLabel) => {
    if (!select) return;
    const prev = select.value;
    select.innerHTML = '';
    if (!nodes.length) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = emptyLabel;
      select.appendChild(opt);
      select.value = '';
      return;
    }
    for (const node of nodes) {
      const opt = document.createElement('option');
      opt.value = node.id;
      opt.textContent = pathOf(node);
      select.appendChild(opt);
    }
    if (nodes.some((node) => node.id === prev)) select.value = prev;
    else select.value = nodes[0].id;
  };
  fill(fileSel, files, 'No files in workspace');
  fill(folderSel, folders, 'No folders in workspace');
}

function applyGhScopeVisibility() {
  const picked = document.querySelector('input[name="gh-scope"]:checked');
  const scope = picked ? picked.value : 'workspace';
  const fileSel = $('gh-file-select');
  const folderSel = $('gh-folder-select');
  if (fileSel) fileSel.classList.toggle('hidden', scope !== 'file');
  if (folderSel) folderSel.classList.toggle('hidden', scope !== 'folder');
}

function updateGhPlan() {
  const planEl = $('gh-plan');
  const pushBtn = $('btn-gh-push');
  if (!planEl) return;
  if (!state.gh.client || !state.workspace) return;
  const picked = document.querySelector('input[name="gh-scope"]:checked');
  const scope = picked ? picked.value : 'workspace';
  let targetId = null;
  if (scope === 'file') targetId = ($('gh-file-select') && $('gh-file-select').value) || null;
  else if (scope === 'folder') targetId = ($('gh-folder-select') && $('gh-folder-select').value) || null;
  const prefixRaw = $('gh-push-prefix') ? $('gh-push-prefix').value : '';
  planEl.innerHTML = '';
  try {
    const prefix = normalizeRepoPrefix(prefixRaw);
    const plan = buildPushPlan({
      root: state.workspace.root,
      scope,
      targetId,
      prefix,
      pythonVersion: pythonVersionForExport(),
    });
    state.gh.plan = plan;
    const head = document.createElement('div');
    head.append('Push ', strongText(plan.label), ' — ', strongText(`${plan.files.length} file${plan.files.length === 1 ? '' : 's'} (${formatBytes(plan.totalBytes)})`));
    if (plan.prefix) head.append(' into repository folder ', codeText(plan.prefix));
    head.append('.');
    planEl.appendChild(head);
    if (plan.skipped.length) {
      const skip = document.createElement('div');
      skip.textContent = `Skipped ${plan.skipped.length}: ${plan.skipped[0].path} (${plan.skipped[0].reason})${plan.skipped.length > 1 ? ' …' : ''}`;
      planEl.appendChild(skip);
    }
    const ul = document.createElement('ul');
    const shown = plan.files.slice(0, 200);
    for (const file of shown) {
      const li = document.createElement('li');
      li.append(codeText(file.path), ` · ${formatBytes(file.bytes)}`);
      ul.appendChild(li);
    }
    if (plan.files.length > shown.length) {
      const li = document.createElement('li');
      li.textContent = `…and ${plan.files.length - shown.length} more`;
      ul.appendChild(li);
    }
    planEl.appendChild(ul);
    if (pushBtn) pushBtn.disabled = false;
  } catch (err) {
    state.gh.plan = null;
    const errEl = document.createElement('div');
    errEl.className = 'gh-plan-err';
    errEl.textContent = (err && err.message) || String(err);
    planEl.appendChild(errEl);
    if (pushBtn) pushBtn.disabled = true;
  }
}

function renderGhConnected() {
  if (!state.gh.client || !state.gh.info) return;
  const info = state.gh.info;
  const cfg = state.gh.config || {};
  $('gh-connect-panel').classList.add('hidden');
  $('gh-push-panel').classList.remove('hidden');
  const infoEl = $('gh-connected-info');
  if (infoEl) {
    infoEl.innerHTML = '';
    infoEl.append(`Connected to ${info.owner}/${info.repo} · default branch ${info.defaultBranch} · `);
    const link = document.createElement('a');
    link.href = info.htmlUrl;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = info.htmlUrl;
    infoEl.appendChild(link);
  }
  $('gh-push-branch').value = cfg.branch || info.defaultBranch || 'main';
  $('gh-push-prefix').value = cfg.prefix || '';
  $('gh-message').value = 'Update from PyForge';
  const wanted = cfg.scope || 'workspace';
  const radios = document.querySelectorAll('input[name="gh-scope"]');
  radios.forEach((radio) => { radio.checked = radio.value === wanted; });
  if (!Array.from(radios).some((radio) => radio.checked)) {
    const first = radios[0];
    if (first) first.checked = true;
  }
  ghPopulatePushSelects();
  applyGhScopeVisibility();
  const pushStatus = $('gh-push-status');
  if (pushStatus) {
    pushStatus.textContent = '';
    pushStatus.className = 'modal-status';
  }
  closeGhPermission();
  updateGhPlan();
}

function openGithubModal() {
  $('modal-github').classList.remove('hidden');
  closeGhPermission();
  const saved = ghReadSaved();
  const tokenInput = $('gh-token');
  const repoInput = $('gh-repo');
  const branchInput = $('gh-branch');
  const prefixInput = $('gh-prefix');
  const rememberInput = $('gh-remember');
  if (saved) {
    tokenInput.value = saved.token;
    repoInput.value = (saved.config && saved.config.repo) || '';
    branchInput.value = (saved.config && saved.config.branch) || 'main';
    prefixInput.value = (saved.config && saved.config.prefix) || '';
    rememberInput.checked = !!saved.remember;
  } else if (!state.gh.client) {
    tokenInput.value = '';
    rememberInput.checked = false;
  }
  if (state.gh.client && state.gh.info) {
    $('gh-connect-panel').classList.add('hidden');
    renderGhConnected();
    return;
  }
  $('gh-connect-panel').classList.remove('hidden');
  $('gh-push-panel').classList.add('hidden');
  $('gh-connect-status').textContent = '';
  $('gh-connect-status').className = 'modal-status';
  if (saved && saved.token && saved.config && saved.config.repo) {
    connectGitHub();
  } else {
    setTimeout(() => tokenInput.focus(), 30);
  }
}

async function connectGitHub() {
  const token = $('gh-token').value.trim();
  const repoRaw = $('gh-repo').value.trim();
  const branchDefault = $('gh-branch').value.trim() || 'main';
  const remember = $('gh-remember').checked;
  const status = $('gh-connect-status');
  const btn = $('btn-gh-connect');
  let repoInput;
  let prefix;
  try {
    repoInput = parseRepoSpec(repoRaw);
    prefix = normalizeRepoPrefix($('gh-prefix').value);
  } catch (err) {
    status.textContent = (err && err.message) || String(err);
    status.className = 'modal-status err';
    return;
  }
  if (!token) {
    status.textContent = 'Enter a GitHub personal access token.';
    status.className = 'modal-status err';
    $('gh-token').focus();
    return;
  }
  const original = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner spinner-on-primary"></span><span>Connecting…</span>';
  status.textContent = `Connecting to ${repoInput.owner}/${repoInput.repo}…`;
  status.className = 'modal-status';
  try {
    const client = new GitHubClient({ token, owner: repoInput.owner, repo: repoInput.repo });
    const info = await client.connect();
    state.gh.client = client;
    state.gh.info = info;
    state.gh.config = {
      repo: `${info.owner}/${info.repo}`,
      branch: repoInput.branch || branchDefault,
      prefix,
      scope: 'workspace',
    };
    state.gh.plan = null;
    ghPersist(token, state.gh.config, remember);
    status.textContent = '';
    status.className = 'modal-status';
    renderGhConnected();
    const pushStatus = $('gh-push-status');
    if (pushStatus) {
      pushStatus.textContent = `Connected to ${info.owner}/${info.repo}. Nothing is pushed until you confirm.`;
      pushStatus.className = 'modal-status ok';
    }
  } catch (err) {
    state.gh.client = null;
    state.gh.info = null;
    state.gh.plan = null;
    status.textContent = (err && err.message) || String(err);
    status.className = 'modal-status err';
  } finally {
    btn.disabled = false;
    btn.innerHTML = original;
  }
}

function strongText(text) {
  const el = document.createElement('strong');
  el.textContent = String(text == null ? '' : text);
  return el;
}

function codeText(text) {
  const el = document.createElement('code');
  el.textContent = String(text == null ? '' : text);
  return el;
}

function openGhPermissionPanel() {
  if (!state.gh.client || !state.gh.info) return;
  const status = $('gh-push-status');
  updateGhPlan();
  const plan = state.gh.plan;
  if (!plan) {
    if (status) {
      status.textContent = 'Nothing to push — fix the selection above first.';
      status.className = 'modal-status err';
    }
    return;
  }
  const branch = $('gh-push-branch').value.trim();
  if (!branch) {
    if (status) {
      status.textContent = 'Enter a branch name.';
      status.className = 'modal-status err';
    }
    $('gh-push-branch').focus();
    return;
  }
  const message = $('gh-message').value.trim() || 'Update from PyForge';
  state.gh.pending = { plan, branch, message };
  const info = state.gh.info;
  const summary = $('gh-permission-summary');
  summary.innerHTML = '';
  const lead = document.createElement('p');
  lead.style.margin = '0 0 8px';
  lead.append(
    'Push ',
    strongText(`${plan.files.length} file${plan.files.length === 1 ? '' : 's'} (${formatBytes(plan.totalBytes)})`),
    ' from ',
    strongText(plan.label),
    ' to ',
    codeText(`${info.owner}/${info.repo}`),
    ' on branch ',
    codeText(branch),
  );
  if (plan.prefix) lead.append(' under repository folder ', codeText(plan.prefix));
  lead.append('.');
  const detail = document.createElement('p');
  detail.style.margin = '0 0 8px';
  detail.append('Commit message: ', codeText(message), '. This creates a commit on GitHub immediately.');
  const permission = document.createElement('p');
  permission.style.margin = '0 0 8px';
  permission.textContent = 'Only continue if you own this repository or have permission to write this content to this repository and branch.';
  const ul = document.createElement('ul');
  const shown = plan.files.slice(0, 120);
  for (const file of shown) {
    const li = document.createElement('li');
    li.textContent = file.path;
    ul.appendChild(li);
  }
  if (plan.files.length > shown.length) {
    const li = document.createElement('li');
    li.textContent = `…and ${plan.files.length - shown.length} more`;
    ul.appendChild(li);
  }
  summary.append(lead, detail, permission, ul);
  const check = $('gh-permission-check');
  check.checked = false;
  const confirm = $('btn-gh-permission-confirm');
  confirm.disabled = true;
  confirm.textContent = 'Push now';
  const cancel = $('btn-gh-permission-cancel');
  cancel.disabled = false;
  $('gh-permission-panel').classList.remove('hidden');
  setTimeout(() => check.focus(), 20);
}

async function confirmGhPush() {
  const pending = state.gh.pending;
  const client = state.gh.client;
  const info = state.gh.info;
  const check = $('gh-permission-check');
  if (!pending || !client || !info || !check || !check.checked) return;
  const confirmBtn = $('btn-gh-permission-confirm');
  const cancelBtn = $('btn-gh-permission-cancel');
  confirmBtn.disabled = true;
  cancelBtn.disabled = true;
  confirmBtn.textContent = 'Pushing…';
  const pushStatus = $('gh-push-status');
  if (pushStatus) {
    pushStatus.textContent = `Pushing ${pending.plan.files.length} file${pending.plan.files.length === 1 ? '' : 's'} to ${info.owner}/${info.repo} on ${pending.branch}…`;
    pushStatus.className = 'modal-status';
  }
  try {
    const result = await client.pushFiles({
      branch: pending.branch,
      message: pending.message,
      files: pending.plan.files,
    });
    closeGhPermission();
    if (pushStatus) {
      pushStatus.innerHTML = '';
      pushStatus.className = 'modal-status ok';
      pushStatus.append(
        `Pushed ${result.files} file${result.files === 1 ? '' : 's'} to `,
        codeText(`${info.owner}/${info.repo}`),
        ' on branch ',
        codeText(result.branch),
        ' · commit ',
        codeText(String(result.commitSha || '').slice(0, 7)),
        ' · ',
      );
      const link = document.createElement('a');
      link.href = result.commitUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = 'View commit ↗';
      pushStatus.appendChild(link);
    }
    toast(`Pushed ${result.files} file${result.files === 1 ? '' : 's'} to ${info.owner}/${info.repo}@${result.branch}.`, 'success', 3600);
  } catch (err) {
    closeGhPermission();
    if (pushStatus) {
      pushStatus.textContent = `Push failed: ${(err && err.message) || err}`;
      pushStatus.className = 'modal-status err';
    }
    toast(`Push failed: ${(err && err.message) || err}`, 'error', 5400);
  } finally {
    confirmBtn.textContent = 'Push now';
    confirmBtn.disabled = true;
    cancelBtn.disabled = false;
  }
}

function disconnectGithub() {
  ghClearStorage();
  state.gh = { client: null, info: null, config: null, plan: null, pending: null };
  closeGhPermission();
  $('gh-push-panel').classList.add('hidden');
  $('gh-connect-panel').classList.remove('hidden');
  $('gh-token').value = '';
  $('gh-remember').checked = false;
  const status = $('gh-connect-status');
  if (status) {
    status.textContent = 'Disconnected. The saved token was removed from this browser.';
    status.className = 'modal-status';
  }
  const pushStatus = $('gh-push-status');
  if (pushStatus) {
    pushStatus.textContent = '';
    pushStatus.className = 'modal-status';
  }
}

// ---- PWA install + boot progress -------------------------------------------

function setBootProgress(percent) {
  const bar = $('boot-progress');
  const fill = $('boot-progress-fill');
  if (!bar || !fill) return;
  if (state.bootProgressTimer) {
    clearTimeout(state.bootProgressTimer);
    state.bootProgressTimer = null;
  }
  const pct = Math.max(0, Math.min(100, Number(percent) || 0));
  fill.style.width = `${pct}%`;
  bar.setAttribute('aria-valuenow', String(pct));
  bar.classList.remove('hidden');
}

function hideBootProgress(delay = 0) {
  const bar = $('boot-progress');
  if (state.bootProgressTimer) {
    clearTimeout(state.bootProgressTimer);
    state.bootProgressTimer = null;
  }
  const hide = () => {
    state.bootProgressTimer = null;
    if (bar) bar.classList.add('hidden');
  };
  if (delay > 0) state.bootProgressTimer = setTimeout(hide, delay);
  else hide();
}

async function installApp() {
  if (state.installPrompt) {
    const promptEvent = state.installPrompt;
    state.installPrompt = null;
    try {
      promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      toast(choice && choice.outcome === 'accepted' ? 'Installing PyForge…' : 'Installation dismissed.', 'info', 2400);
    } catch (err) {
      toast('Could not open the install prompt. Use your browser menu instead.', 'info', 3000);
    }
    return;
  }
  if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) {
    toast('PyForge is already installed.', 'info', 2200);
    return;
  }
  toast('This browser has not offered installation yet. Use its menu: Install app / Add to Home Screen.', 'info', 4200);
}

// ---- multi-tab sync ---------------------------------------------------------

function setupSyncChannel() {
  if (state.syncChannel) return;
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    state.syncChannel = new BroadcastChannel(SYNC_CHANNEL);
    state.syncChannel.onmessage = (event) => {
      handleSyncMessage(event.data).catch((err) => {
        console.warn('PyForge sync failed', err);
      });
    };
  } catch (err) {
    state.syncChannel = null;
  }
}

function isTabBusy() {
  if (!state.workspace) return false;
  if (state.dirty) return true;
  if (state.runningCells.size > 0) return true;
  if (state.fileRun && state.fileRun.active) return true;
  if (state.stdin) return true;
  if (state.repl && state.repl.busy) return true;
  if (state.runtime && typeof state.runtime.isBusy === 'function' && state.runtime.isBusy()) return true;
  return false;
}

async function handleSyncMessage(message) {
  if (!message || message.type !== 'saved' || message.source === state.tabId) return;
  if (isTabBusy()) {
    toast('Another tab saved changes. Save or finish your running work here to sync.', 'info', 4200);
    return;
  }
  let saved = null;
  try {
    saved = await loadWorkspace();
  } catch (err) {
    saved = null;
  }
  if (!saved) return;
  if (isTabBusy()) {
    toast('Another tab saved changes. Save or finish your running work here to sync.', 'info', 4200);
    return;
  }
  const currentActive = state.workspace && state.workspace.activeFileId;
  state.workspace = saved;
  $('app').classList.toggle('sidebar-collapsed', !!saved.settings.sidebarCollapsed);
  applyTheme();
  let target = null;
  if (currentActive) {
    const found = findNode(saved.root, currentActive);
    if (found && found.node.type !== 'folder') target = found.node;
  }
  if (!target) target = firstOpenableNode();
  renderTree();
  if (target) {
    saved.activeFileId = target.id;
    showNode(target);
  } else {
    saved.activeFileId = null;
    showEmpty();
  }
  setSaveStatus('Synced', '');
  toast('Workspace synced from another tab.', 'info', 2200);
}

function afterWorkspaceSaved() {
  if (state.syncChannel) {
    try {
      state.syncChannel.postMessage({ type: 'saved', at: Date.now(), source: state.tabId });
    } catch (err) {
      /* channel closed */
    }
  }
  refreshLiveAfterSave().catch(() => {});
}

// ---- modal + more-menu helpers ---------------------------------------------

const MODAL_IDS = [
  'modal-packages',
  'modal-live',
  'modal-github',
  'modal-palette',
  'modal-search',
  'modal-snippets',
  'modal-inspector',
  'modal-shortcuts',
];

function closeModal(id) {
  if (!id) return;
  if (id === 'modal-dialog') {
    closeDialog(null);
    return;
  }
  const el = $(id);
  if (!el) return;
  if (id === 'modal-packages') {
    closePackagesModal();
    return;
  }
  if (id === 'modal-github') closeGhPermission();
  if (id === 'modal-palette') state.palette.open = false;
  if (id === 'modal-search') {
    clearTimeout(state.search.timer);
    state.search.timer = null;
  }
  el.classList.add('hidden');
}

function closeTopModal() {
  for (let i = MODAL_IDS.length - 1; i >= 0; i -= 1) {
    const id = MODAL_IDS[i];
    const el = $(id);
    if (el && !el.classList.contains('hidden')) {
      closeModal(id);
      return true;
    }
  }
  return false;
}

function closeMoreMenu() {
  const menu = $('more-menu');
  if (menu) menu.classList.add('hidden');
  const btn = $('btn-more');
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

function toggleMoreMenu() {
  const menu = $('more-menu');
  if (!menu) return;
  if (menu.classList.contains('hidden')) {
    menu.classList.remove('hidden');
    $('btn-more').setAttribute('aria-expanded', 'true');
  } else {
    closeMoreMenu();
  }
}

function runMoreAction(action) {
  closeMoreMenu();
  switch (action) {
    case 'open-folder':
      openFolderPick();
      break;
    case 'search':
      openSearchModal();
      break;
    case 'snippets':
      openSnippetsModal();
      break;
    case 'inspector':
      openInspectorModal();
      break;
    case 'repl':
      openRepl();
      break;
    case 'backup':
      backupWorkspaceZip();
      break;
    case 'restore':
      $('restore-upload').click();
      break;
    case 'export-html':
      exportActiveHtml();
      break;
    case 'share':
      shareActive();
      break;
    case 'shortcuts':
      openShortcutsModal();
      break;
    case 'install':
      installApp();
      break;
    default:
      break;
  }
}

function openShortcutsModal() {
  $('modal-shortcuts').classList.remove('hidden');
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
  const workerReady = !!(state.runtime && state.runtime.workerReady);
  if (st === 'booting') {
    setBootProgress(35);
  } else if ((st === 'preparing' || st === 'installing') && !workerReady) {
    setBootProgress(70);
  } else if (st === 'ready') {
    setBootProgress(100);
    hideBootProgress(650);
  } else if (st === 'error') {
    hideBootProgress(0);
  }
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
      if (typeof cellId === 'string' && (cellId.startsWith(SCRIPT_PREFIX) || cellId.startsWith(REPL_PREFIX))) return;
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
  const runBtn = event.target.closest('[data-tree-run]');
  if (runBtn) {
    event.stopPropagation();
    const found = findNode(state.workspace.root, id);
    if (found && found.node.type === 'notebook') runNotebook(found.node);
    return;
  }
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
  hideBootProgress(0);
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

function isModalOpen() {
  return !!document.querySelector('.modal-backdrop:not(.hidden)');
}

// Shift/Ctrl/Alt+Enter must run the selected cell. Every cell shortcut is
// dispatched from here instead of Monaco's per-editor addCommand: those
// keybindings collide across standalone editors, so Monaco ran the last cell.
// Focus can also remain in another editor (or nowhere) after selecting a cell.
function handleCellRunKey(event, mode) {
  const view = state.activeCellId ? state.cellViews.get(state.activeCellId) : null;
  if (!view) return;
  const target = event.target;
  const monacoEl = target && target.closest ? target.closest('.monaco-editor') : null;
  const cellMonaco = monacoEl && monacoEl.closest ? monacoEl.closest('#cells') : null;
  if (!cellMonaco) {
    // Inputs outside Monaco (title field, REPL, stdin rows, dialogs) own Enter.
    if (isEditableTarget(target)) return;
  } else {
    // Only the editor's own textarea triggers cell actions; find/replace
    // widgets and other nested inputs keep their Enter behaviour.
    if (!(target.classList && target.classList.contains('inputarea'))) return;
  }
  if (view.cell.cell_type === 'code') {
    event.preventDefault();
    event.stopPropagation();
    const editorFocused = !!(view.editor && typeof view.editor.hasTextFocus === 'function' && view.editor.hasTextFocus());
    if (editorFocused && tryExpandTemplate(view.editor)) return;
    if (mode === 'advance') runCell(view.cell.id, { advance: true });
    else if (mode === 'insert') runCell(view.cell.id, { advance: false, insert: true });
    else runCell(view.cell.id, { advance: false });
    return;
  }
  if (view.cell.cell_type === 'markdown' && state.mdEditing.has(view.cell.id)) {
    event.preventDefault();
    event.stopPropagation();
    commitMarkdown(view);
    if (mode === 'advance') advanceFromCell(view);
    else if (mode === 'insert') addCellAfter(view, 'code');
    else focusCellView(view);
  }
}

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

  // New toolbar + notebook actions.
  $('btn-restart-run').addEventListener('click', restartAndRun);
  $('btn-run-notebook').addEventListener('click', () => runNotebook(activeNotebook()));
  $('btn-snippets').addEventListener('click', openSnippetsModal);
  $('btn-export-html').addEventListener('click', exportActiveHtml);
  $('btn-share').addEventListener('click', shareActive);
  $('btn-csv-toggle').addEventListener('click', toggleCsvView);
  $('btn-live').addEventListener('click', openLiveModal);
  $('btn-github').addEventListener('click', openGithubModal);
  $('btn-palette').addEventListener('click', openPalette);
  $('btn-open-folder').addEventListener('click', openFolderPick);
  $('folder-upload').addEventListener('change', (event) => handleFolderUpload(event.target.files));
  $('restore-upload').addEventListener('change', (event) => {
    const file = event.target.files && event.target.files[0];
    if (file) restoreWorkspaceFromZip(file);
  });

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

  // "More" dropdown.
  $('btn-more').addEventListener('click', (event) => {
    event.stopPropagation();
    toggleMoreMenu();
  });
  $('more-menu').addEventListener('click', (event) => {
    const btn = event.target.closest('[data-more-action]');
    if (!btn) return;
    event.stopPropagation();
    runMoreAction(btn.dataset.moreAction);
  });
  document.addEventListener('click', (event) => {
    if (!event.target.closest || !event.target.closest('.more-wrap')) closeMoreMenu();
  });

  // REPL dock.
  $('btn-repl-clear').addEventListener('click', clearReplOutput);
  $('btn-repl-close').addEventListener('click', closeRepl);
  $('btn-repl-run').addEventListener('click', submitRepl);
  $('repl-input').addEventListener('keydown', onReplInputKeydown);
  $('repl-input').addEventListener('input', autoSizeReplInput);

  // Live preview modal.
  $('btn-live-start').addEventListener('click', startLiveServer);
  $('btn-live-stop').addEventListener('click', stopLiveServer);
  $('btn-live-open').addEventListener('click', openLiveInNewTab);
  $('live-entry').addEventListener('change', (event) => {
    state.live.entry = event.target.value || null;
    updateLiveButtons();
    if (!state.live.running && state.live.entry) setLiveStatus('Choose an HTML file and press Start server.');
  });

  // GitHub modal.
  $('btn-gh-connect').addEventListener('click', connectGitHub);
  $('btn-gh-disconnect').addEventListener('click', disconnectGithub);
  document.querySelectorAll('input[name="gh-scope"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      applyGhScopeVisibility();
      if (state.gh.client) updateGhPlan();
    });
  });
  $('gh-file-select').addEventListener('change', updateGhPlan);
  $('gh-folder-select').addEventListener('change', updateGhPlan);
  $('gh-push-prefix').addEventListener('input', updateGhPlan);
  $('gh-message').addEventListener('input', () => {
    if (state.gh.pending) state.gh.pending.message = $('gh-message').value.trim() || 'Update from PyForge';
  });
  $('btn-gh-push').addEventListener('click', openGhPermissionPanel);
  $('gh-permission-check').addEventListener('change', (event) => {
    $('btn-gh-permission-confirm').disabled = !event.target.checked;
  });
  $('btn-gh-permission-confirm').addEventListener('click', confirmGhPush);
  $('btn-gh-permission-cancel').addEventListener('click', closeGhPermission);

  // Command palette.
  $('palette-input').addEventListener('input', onPaletteInput);
  $('palette-input').addEventListener('keydown', onPaletteKeydown);
  $('palette-list').addEventListener('click', (event) => {
    const item = event.target.closest('.palette-item');
    if (item) runPaletteIndex(Number(item.dataset.index));
  });

  // Workspace search.
  $('search-input').addEventListener('input', (event) => scheduleSearch(event.target.value));
  $('search-input').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      runSearch(event.target.value);
    }
  });
  $('search-results').addEventListener('click', (event) => {
    const item = event.target.closest('.search-item');
    if (!item) return;
    const picked = state.search.items[Number(item.dataset.index)];
    if (picked) openSearchResult(picked);
  });

  // Snippets + inspector.
  $('snippet-search').addEventListener('input', (event) => renderSnippets(event.target.value));
  $('snippet-list').addEventListener('click', handleSnippetClick);
  $('btn-inspector-refresh').addEventListener('click', refreshInspector);

  // Traceback source links.
  document.addEventListener('click', (event) => {
    const jump = event.target.closest ? event.target.closest('.traceback-jump') : null;
    if (!jump) return;
    event.preventDefault();
    handleTracebackActivate(jump);
  });

  // Drag-and-drop files / folders anywhere on the window.
  window.addEventListener('dragenter', onWindowDragEnter);
  window.addEventListener('dragover', onWindowDragOver);
  window.addEventListener('dragleave', onWindowDragLeave);
  window.addEventListener('drop', (event) => {
    handleWindowDrop(event).catch((err) => toast(`Drop failed: ${(err && err.message) || err}`, 'error', 4400));
  });

  // PWA install prompt (captured for the "Install PyForge app" action).
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    state.installPrompt = event;
  });
  window.addEventListener('appinstalled', () => {
    state.installPrompt = null;
    toast('PyForge installed as an app.', 'success', 2600);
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

  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
  });
  MODAL_IDS.forEach((id) => {
    const el = $(id);
    if (!el) return;
    el.addEventListener('mousedown', (event) => {
      if (event.target === el) closeModal(id);
    });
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
    const key = String(event.key || '').toLowerCase();
    const mod = event.ctrlKey || event.metaKey;
    const jump = event.target && event.target.closest ? event.target.closest('.traceback-jump') : null;
    if (jump && (event.key === 'Enter' || event.key === ' ') && !mod && !event.altKey) {
      event.preventDefault();
      event.stopPropagation();
      handleTracebackActivate(jump);
      return;
    }
    if (mod && !event.altKey && !event.shiftKey && key === 's') {
      event.preventDefault();
      event.stopPropagation();
      saveNow();
      return;
    }
    if (mod && !event.altKey && !event.shiftKey && key === 'k') {
      event.preventDefault();
      event.stopPropagation();
      if (state.palette.open) closePalette();
      else if (!isModalOpen()) openPalette();
      return;
    }
    if (event.key === 'Escape') {
      if (document.querySelector('.lightbox')) return;
      const menu = $('more-menu');
      if (menu && !menu.classList.contains('hidden')) {
        event.preventDefault();
        closeMoreMenu();
        return;
      }
      const perm = $('gh-permission-panel');
      if (perm && !perm.classList.contains('hidden')) {
        event.preventDefault();
        closeGhPermission();
        return;
      }
      if (!$('modal-dialog').classList.contains('hidden')) {
        event.preventDefault();
        closeDialog(null);
        return;
      }
      if (closeTopModal()) {
        event.preventDefault();
        return;
      }
      if ($('app').classList.contains('mobile-sidebar-open')) closeMobileSidebar();
      return;
    }
    // Everything below is a workspace shortcut: leave dialogs and inputs alone
    // while a modal is open.
    if (isModalOpen()) return;
    if (mod && event.shiftKey && !event.altKey) {
      if (key === 'f') { event.preventDefault(); event.stopPropagation(); openSearchModal(); return; }
      if (key === 'e') { event.preventDefault(); event.stopPropagation(); openInspectorModal(); return; }
      if (key === 'l') { event.preventDefault(); event.stopPropagation(); openLiveModal(); return; }
      if (key === 'g') { event.preventDefault(); event.stopPropagation(); openGithubModal(); return; }
      if (key === 'h') { event.preventDefault(); event.stopPropagation(); openShortcutsModal(); return; }
      if (event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        runNotebook(activeNotebook());
        return;
      }
    }
    if (mod && !event.altKey && !event.shiftKey && key === 'b') {
      event.preventDefault();
      event.stopPropagation();
      toggleSidebar();
      return;
    }
    if (event.key === 'Enter' && !event.isComposing) {
      if (mod && !event.shiftKey && !event.altKey) {
        handleCellRunKey(event, 'run');
        return;
      }
      if (event.shiftKey && !mod && !event.altKey) {
        handleCellRunKey(event, 'advance');
        return;
      }
      if (event.altKey && !mod && !event.shiftKey) {
        handleCellRunKey(event, 'insert');
        return;
      }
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
  setBootProgress(12);
  hydrateIcons();
  $('brand-logo').innerHTML = logoMarkup(30);
  renderBlockedList();
  renderQuickPackages();
  bindEvents();
  setupSyncChannel();

  const saved = await loadWorkspace();
  state.workspace = saved || seedWorkspace();
  $('app').classList.toggle('sidebar-collapsed', !!state.workspace.settings.sidebarCollapsed);
  applyTheme();
  await absorbShareHash();
  renderTree();

  try {
    await loadMonaco();
    state.monacoReady = true;
    setMonacoTheme(effectiveTheme());
    setBootProgress(25);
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
  hideBootProgress(0);
  $('status-text').textContent = 'PyForge failed to start';
  $('status-dot').className = 'status-dot dot-error';
  toast(`PyForge failed to start: ${(err && err.message) || err}`, 'error', 8000);
});


