// Workspace model + persistence.
// The whole workspace (folders, notebooks, text files, settings) is stored as
// one JSON document in IndexedDB, with localStorage as a fallback.

import { CONFIG } from './config.js';

const DB_NAME = CONFIG.storage.dbName;
const STORE_NAME = CONFIG.storage.storeName;
const DOC_KEY = CONFIG.storage.key;
const LOCAL_KEY = CONFIG.storage.localStorageKey;

export function uid(prefix = 'n') {
  const random = Math.random().toString(36).slice(2, 9);
  return `${prefix}_${Date.now().toString(36)}${random}`;
}

export function normalizeLanguage(language) {
  const lang = String(language == null ? '' : language).trim().toLowerCase();
  if (lang === 'javascript' || lang === 'js') return 'javascript';
  if (lang === 'sql' || lang === 'sqlite') return 'sql';
  return 'python';
}

export function createCell(cellType = 'code', source = '') {
  const cell = {
    id: uid('cell'),
    cell_type: cellType === 'markdown' ? 'markdown' : 'code',
    source: String(source),
    metadata: {},
  };
  if (cell.cell_type === 'code') {
    cell.outputs = [];
    cell.execution_count = null;
    cell.language = 'python';
    cell.breakpoints = [];
  }
  return cell;
}

export function createFolderNode(name) {
  return { id: uid('fld'), type: 'folder', name, children: [] };
}

export function createFileNode(name, content = '') {
  return { id: uid('file'), type: 'file', name, content: String(content) };
}

export function createNotebookNode(name, cells = null) {
  const list = cells && cells.length ? cells : [createCell('code', '')];
  return {
    id: uid('nb'),
    type: 'notebook',
    name,
    kernelId: uid('kernel'),
    cells: list,
    metadata: {
      kernelspec: { display_name: 'Python 3 (Pyodide)', language: 'python', name: 'python3' },
      language_info: { name: 'python', version: CONFIG.pythonVersion },
    },
  };
}

export function createRootFolder() {
  return { id: 'root', type: 'folder', name: '', children: [] };
}

export function createEmptyWorkspace() {
  const now = Date.now();
  return {
    version: 1,
    root: createRootFolder(),
    activeFileId: null,
    settings: { theme: 'auto', sidebarCollapsed: false },
    expandedFolders: [],
    createdAt: now,
    updatedAt: now,
  };
}

// ---- tree helpers ---------------------------------------------------------

export function findNode(root, id, parent = null) {
  if (!root) return null;
  if (root.id === id) return { node: root, parent, index: parent ? parent.children.indexOf(root) : -1 };
  if (root.type === 'folder' && Array.isArray(root.children)) {
    for (const child of root.children) {
      const found = findNode(child, id, root);
      if (found) return found;
    }
  }
  return null;
}

export function findParent(root, id, parent = null) {
  if (!root) return null;
  if (root.id === id) return parent;
  if (root.type === 'folder' && Array.isArray(root.children)) {
    for (const child of root.children) {
      if (child.id === id) return root;
      const found = findParent(child, id, root);
      if (found) return found;
    }
  }
  return null;
}

export function getNodePath(root, id) {
  const chain = [];
  function walk(node, trail) {
    if (node.id === id) {
      chain.push(...trail, node.name);
      return true;
    }
    if (node.type === 'folder' && Array.isArray(node.children)) {
      for (const child of node.children) {
        if (walk(child, [...trail, node.name])) return true;
      }
    }
    return false;
  }
  if (!root) return '';
  const found = walk(root, []);
  return found ? chain.filter(Boolean).join('/') : '';
}

export function collectTextFileNodes(root) {
  const files = [];
  function walk(node, trail) {
    if (node.type === 'file') {
      files.push({ path: [...trail, node.name].join('/'), node });
    } else if (node.type === 'folder' && Array.isArray(node.children)) {
      // The workspace root has an empty name and is not part of file paths.
      const nextTrail = node.name ? [...trail, node.name] : trail;
      for (const child of node.children) walk(child, nextTrail);
    }
  }
  if (root) walk(root, []);
  return files;
}

export function collectFilesMap(root) {
  const map = {};
  for (const entry of collectTextFileNodes(root)) map[entry.path] = entry.node.content;
  return map;
}

export function findNodeByPath(root, path) {
  const parts = String(path).split('/').filter(Boolean);
  let current = root;
  for (let i = 0; i < parts.length; i += 1) {
    if (!current || current.type !== 'folder') return null;
    const next = current.children.find((child) => child.name === parts[i]);
    if (!next) return null;
    if (i === parts.length - 1) return next;
    current = next;
  }
  return null;
}

// ---- names ---------------------------------------------------------------

export function sanitizeName(rawName, fallback = 'Untitled') {
  let name = String(rawName == null ? '' : rawName)
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/]/g, '-')
    .trim()
    .replace(/\.+$/, '');
  if (!name) name = fallback;
  if (name.length > 120) {
    const dot = name.lastIndexOf('.');
    if (dot > 0 && name.length - dot <= 12) {
      name = name.slice(0, 120 - (name.length - dot)) + name.slice(dot);
    } else {
      name = name.slice(0, 120);
    }
  }
  return name;
}

export function validateName(rawName) {
  const name = String(rawName == null ? '' : rawName).trim();
  if (!name) return 'Enter a name.';
  if (/[\\/]/.test(name)) return 'Names cannot contain slashes.';
  if (name.length > 120) return 'Keep the name under 120 characters.';
  if (name === '.' || name === '..') return 'That name is reserved.';
  return null;
}

export function uniqueChildName(parent, desired) {
  const names = new Set((parent.children || []).map((child) => child.name.toLowerCase()));
  if (!names.has(desired.toLowerCase())) return desired;
  const dot = desired.lastIndexOf('.');
  const hasExt = dot > 0 && dot < desired.length - 1;
  const stem = hasExt ? desired.slice(0, dot) : desired;
  const ext = hasExt ? desired.slice(dot) : '';
  for (let i = 2; i < 10000; i += 1) {
    const candidate = `${stem} (${i})${ext}`;
    if (!names.has(candidate.toLowerCase())) return candidate;
  }
  return `${stem} (${Date.now()})${ext}`;
}

export function ensureExtension(name, extension) {
  return name.toLowerCase().endsWith(extension) ? name : `${name}${extension}`;
}

export function fileLanguage(name) {
  const lower = String(name || '').toLowerCase();
  const ext = lower.includes('.') ? lower.slice(lower.lastIndexOf('.')) : '';
  const map = {
    '.py': 'python',
    '.pyw': 'python',
    '.ipynb': 'json',
    '.json': 'json',
    '.jsonl': 'json',
    '.md': 'markdown',
    '.markdown': 'markdown',
    '.txt': 'plaintext',
    '.csv': 'plaintext',
    '.tsv': 'plaintext',
    '.log': 'plaintext',
    '.html': 'html',
    '.htm': 'html',
    '.css': 'css',
    '.scss': 'scss',
    '.js': 'javascript',
    '.mjs': 'javascript',
    '.ts': 'typescript',
    '.jsx': 'javascript',
    '.xml': 'xml',
    '.svg': 'xml',
    '.yaml': 'yaml',
    '.yml': 'yaml',
    '.toml': 'ini',
    '.ini': 'ini',
    '.sh': 'shell',
    '.bash': 'shell',
    '.sql': 'sql',
    '.c': 'c',
    '.h': 'c',
    '.cpp': 'cpp',
    '.hpp': 'cpp',
    '.java': 'java',
    '.rs': 'rust',
    '.go': 'go',
    '.rb': 'ruby',
    '.php': 'php',
    '.tex': 'latex',
    '.r': 'r',
  };
  return map[ext] || 'plaintext';
}

export function fileKind(name) {
  const lower = String(name || '').toLowerCase();
  if (lower.endsWith('.ipynb')) return 'notebook';
  if (lower.endsWith('.py')) return 'python';
  if (lower.endsWith('.csv') || lower.endsWith('.tsv')) return 'csv';
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.md')) return 'markdown';
  return 'text';
}

// ---- normalisation --------------------------------------------------------

function normalizeCell(raw) {
  const type = raw && (raw.cell_type === 'markdown' || raw.cell_type === 'raw' ? 'markdown' : 'code');
  const source = Array.isArray(raw && raw.source) ? raw.source.join('') : String((raw && raw.source) || '');
  const metadata = raw && typeof raw.metadata === 'object' && raw.metadata ? raw.metadata : {};
  const cell = {
    id: raw && raw.id ? String(raw.id) : uid('cell'),
    cell_type: type,
    source,
    metadata,
  };
  if (type === 'code') {
    cell.outputs = Array.isArray(raw && raw.outputs) ? raw.outputs : [];
    cell.execution_count = raw && Number.isFinite(raw.execution_count) ? raw.execution_count : null;
    const metaLang = metadata && metadata.pyforge && typeof metadata.pyforge === 'object' ? metadata.pyforge.language : '';
    cell.language = normalizeLanguage((raw && raw.language) || metaLang || 'python');
    const bp = raw && Array.isArray(raw.breakpoints) ? raw.breakpoints : [];
    cell.breakpoints = Array.from(new Set(bp.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0))).sort((a, b) => a - b);
  }
  return cell;
}

export function normalizeNotebookNode(raw, fallbackName = 'Untitled.ipynb') {
  const cells = Array.isArray(raw && raw.cells) ? raw.cells.map(normalizeCell) : [createCell('code', '')];
  return {
    id: raw && raw.id ? String(raw.id) : uid('nb'),
    type: 'notebook',
    name: (raw && raw.name) || fallbackName,
    kernelId: raw && raw.kernelId ? String(raw.kernelId) : uid('kernel'),
    cells: cells.length ? cells : [createCell('code', '')],
    metadata: raw && typeof raw.metadata === 'object' && raw.metadata ? raw.metadata : {
      kernelspec: { display_name: 'Python 3 (Pyodide)', language: 'python', name: 'python3' },
      language_info: { name: 'python', version: CONFIG.pythonVersion },
    },
  };
}

function normalizeNode(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.type === 'folder') {
    const children = Array.isArray(raw.children) ? raw.children.map(normalizeNode).filter(Boolean) : [];
    return {
      id: raw.id ? String(raw.id) : uid('fld'),
      type: 'folder',
      name: String(raw.name || 'Folder'),
      children,
    };
  }
  if (raw.type === 'notebook') return normalizeNotebookNode(raw);
  if (raw.type === 'file') {
    return {
      id: raw.id ? String(raw.id) : uid('file'),
      type: 'file',
      name: String(raw.name || 'untitled.txt'),
      content: typeof raw.content === 'string' ? raw.content : String(raw.content == null ? '' : raw.content),
    };
  }
  return null;
}

export function normalizeWorkspace(raw) {
  if (!raw || typeof raw !== 'object' || !raw.root || raw.root.type !== 'folder') return null;
  const root = normalizeNode(raw.root);
  if (!root) return null;
  root.id = 'root';
  root.name = '';
  const workspace = {
    version: 1,
    root,
    activeFileId: typeof raw.activeFileId === 'string' ? raw.activeFileId : null,
    settings: {
      theme: ['light', 'dark', 'auto'].includes(raw.settings && raw.settings.theme) ? raw.settings.theme : 'auto',
      sidebarCollapsed: !!(raw.settings && raw.settings.sidebarCollapsed),
    },
    expandedFolders: Array.isArray(raw.expandedFolders) ? raw.expandedFolders.map(String) : [],
    createdAt: raw.createdAt || Date.now(),
    updatedAt: raw.updatedAt || Date.now(),
  };
  if (workspace.activeFileId && !findNode(workspace.root, workspace.activeFileId)) {
    workspace.activeFileId = null;
  }
  return workspace;
}

// ---- persistence ----------------------------------------------------------

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is not available'));
      return;
    }
    let request;
    try {
      request = indexedDB.open(DB_NAME, 1);
    } catch (err) {
      reject(err);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'key' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Could not open IndexedDB'));
    request.onblocked = () => reject(new Error('IndexedDB is blocked by another tab'));
  });
  dbPromise.catch(() => { dbPromise = null; });
  return dbPromise;
}

async function idbGet(key) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(key);
    req.onsuccess = () => resolve(req.result ? req.result.value : null);
    req.onerror = () => reject(req.error || new Error('Could not read workspace'));
  });
}

async function idbSet(key, value) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put({ key, value });
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error || new Error('Could not write workspace'));
    tx.onabort = () => reject(tx.error || new Error('Workspace write was aborted'));
  });
}

export async function loadWorkspace() {
  let raw = null;
  try {
    raw = await idbGet(DOC_KEY);
  } catch (err) {
    raw = null;
  }
  if (!raw) {
    try {
      raw = window.localStorage.getItem(LOCAL_KEY);
    } catch (err) {
      raw = null;
    }
  }
  if (!raw) return null;
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return normalizeWorkspace(parsed);
  } catch (err) {
    return null;
  }
}

export async function saveWorkspace(workspace) {
  workspace.updatedAt = Date.now();
  const json = JSON.stringify(workspace);
  try {
    await idbSet(DOC_KEY, json);
    return { ok: true, backend: 'indexeddb' };
  } catch (err) {
    try {
      window.localStorage.setItem(LOCAL_KEY, json);
      return { ok: true, backend: 'localstorage' };
    } catch (err2) {
      return { ok: false, error: err2 || err };
    }
  }
}

export function hasSavedWorkspaceSync() {
  try {
    return !!window.localStorage.getItem(LOCAL_KEY);
  } catch (err) {
    return false;
  }
}

// ---- seed workspace -------------------------------------------------------

const SAMPLE_CSV = `species,sepal_length,sepal_width,petal_length,petal_width
setosa,5.1,3.5,1.4,0.2
setosa,4.9,3.0,1.4,0.2
setosa,4.7,3.2,1.3,0.2
setosa,4.6,3.1,1.5,0.2
setosa,5.0,3.6,1.4,0.2
versicolor,7.0,3.2,4.7,1.4
versicolor,6.4,3.2,4.5,1.5
versicolor,6.9,3.1,4.9,1.5
versicolor,5.5,2.3,4.0,1.3
versicolor,6.5,2.8,4.6,1.5
virginica,6.3,3.3,6.0,2.5
virginica,5.8,2.7,5.1,1.9
virginica,7.1,3.0,5.9,2.1
virginica,6.3,2.9,5.6,1.8
virginica,6.5,3.0,5.8,2.2
`;

const HELLO_PY = `"""Sample script.

Open me from the Files sidebar, then press "Run script" above the editor.
The working directory is the workspace root, so data/sample.csv is readable.
"""
import csv


def load_rows(path="data/sample.csv"):
    with open(path, newline="", encoding="utf-8") as handle:
        return list(csv.DictReader(handle))


def main():
    rows = load_rows()
    species = sorted({row["species"] for row in rows})
    print(f"Loaded {len(rows)} rows from data/sample.csv")
    for name in species:
        values = [float(r["petal_length"]) for r in rows if r["species"] == name]
        print(f"  {name:<12} mean petal length = {sum(values) / len(values):.2f} cm")


if __name__ == "__main__":
    main()
`;

const NOTES_TXT = `PyForge — quick reference
=========================

Cells
  Shift+Enter   run the cell and move to the next one
  Ctrl+Enter    run the cell and stay here
  Alt+Enter     run the cell and insert a code cell below
  Double-click  edit a Markdown cell
  Ctrl/Cmd+S    save the workspace

Notebook files
  Download      export the open notebook as .ipynb (nbformat 4)
  Upload        import a .ipynb or any text file from the Files toolbar

Packages
  NumPy, pandas, Matplotlib, SciPy and scikit-learn load the first time
  you import them. Pure-Python packages from PyPI install automatically
  on import, or from the Packages panel. Magics also work:

      %pip install requests

  TensorFlow, PyTorch, OpenCV (cv2), XGBoost and other libraries with
  native binaries cannot run in a browser, and PyForge says so clearly.

Runtime
  Stop          interrupts running code (the runtime restarts if needed)
  Restart       resets the Python process and clears all variables
  input()       opens an input box right inside the cell output
`;

function buildWelcomeNotebook() {
  const cells = [
    createCell('markdown', `# Welcome to PyForge

**Python in your browser.** No installs, no server — this is CPython 3.13 compiled to WebAssembly (Pyodide) running entirely in this tab.

- Press **Shift+Enter** (or the ▶ button) to run a cell. **Ctrl+Enter** runs and stays.
- Files live in the sidebar and autosave to this browser.
- Tables, plots and errors render right under each cell.
- Open the **Packages** panel in the toolbar to see bundled libraries and install pure-Python packages.

Run the next cell to say hello.`),
    createCell('code', `# Your first cell — press Shift+Enter to run it
import sys

print("Hello from Python", sys.version.split()[0])
print("2 ** 10 =", 2 ** 10)

name = "PyForge"
name`),
    createCell('markdown', `## Numbers and tables

**NumPy** and **pandas** load automatically the first time you import them. Workspace files are mounted in Python's working directory, so \`data/sample.csv\` opens with a normal relative path.`),
    createCell('code', `import numpy as np
import pandas as pd

df = pd.read_csv("data/sample.csv")
print("shape:", df.shape)
df.head()`),
    createCell('markdown', `## Plots

**Matplotlib** figures render inline. Call \`plt.show()\` when you are finished with a figure — PyForge captures every open figure at the end of the cell either way.`),
    createCell('code', `import matplotlib.pyplot as plt

means = df.groupby("species")[["petal_length", "petal_width"]].mean()
means.plot(kind="bar", figsize=(6.4, 3.4), rot=0)
plt.title("Average petal size by species")
plt.ylabel("cm (mean)")
plt.tight_layout()
plt.show()`),
    createCell('markdown', `## Machine learning with scikit-learn

**SciPy** and **scikit-learn** are one import away — the first run downloads and loads them into the tab.`),
    createCell('code', `from sklearn.linear_model import LinearRegression
from sklearn.metrics import r2_score

X = df[["petal_length"]].to_numpy()
y = df["petal_width"].to_numpy()

model = LinearRegression().fit(X, y)
print("R² on training data:", round(r2_score(y, model.predict(X)), 3))
print("petal_width ≈", round(float(model.coef_[0]), 3), "× petal_length +", round(float(model.intercept_), 3))`),
    createCell('markdown', `## Reading input

\`input()\` works too — a text box appears under the cell while the runtime waits. Press **Stop** in the toolbar to cancel it.`),
    createCell('code', `name = input("What's your name? ")
print(f"Nice to meet you, {name}!")`),
    createCell('markdown', `## Libraries that cannot run here

Some packages need native binaries that WebAssembly does not provide. Importing one gives a plain explanation instead of a hang or a cryptic error. Run this cell to see the message for TensorFlow:`),
    createCell('code', `try:
    import tensorflow
except ImportError as exc:
    print("PyForge's clear message:")
    print(exc)`),
    createCell('markdown', `## Make it yours

- **Files** — create notebooks, Python scripts, CSV/JSON/text files and folders from the sidebar. Everything autosaves. Text files created or changed from Python show up there too.
- **Export** — the download button saves the open notebook as a standard \`.ipynb\` (nbformat 4). Upload it later with the upload button.
- **Try more** — open \`hello.py\` and press **Run script**, or install a pure-Python package with \`%pip install requests\`.`),
  ];
  return createNotebookNode('Welcome.ipynb', cells);
}

export function seedWorkspace() {
  const workspace = createEmptyWorkspace();
  const welcome = buildWelcomeNotebook();
  const dataFolder = createFolderNode('data');
  const sampleCsv = createFileNode('sample.csv', SAMPLE_CSV);
  const helloPy = createFileNode('hello.py', HELLO_PY);
  const notes = createFileNode('notes.txt', NOTES_TXT);
  dataFolder.children.push(sampleCsv);
  workspace.root.children.push(welcome, helloPy, notes, dataFolder);
  workspace.activeFileId = welcome.id;
  workspace.expandedFolders = [dataFolder.id];
  return workspace;
}
