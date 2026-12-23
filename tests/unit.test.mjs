import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CONFIG,
  BLOCKED_LIBRARIES,
  QUICK_PACKAGES,
  lookupBlocked,
  blockedMessageFor,
  resolvePyodideBaseUrl,
} from '../js/config.js';

import {
  createCell,
  createFileNode,
  createFolderNode,
  createNotebookNode,
  createEmptyWorkspace,
  findNode,
  getNodePath,
  collectTextFileNodes,
  collectFilesMap,
  findNodeByPath,
  sanitizeName,
  validateName,
  uniqueChildName,
  ensureExtension,
  fileLanguage,
  fileKind,
  normalizeWorkspace,
  seedWorkspace,
} from '../js/storage.js';

import {
  splitSource,
  parseIpynb,
  notebookToIpynb,
  notebookToJson,
  notebookToPython,
} from '../js/ipynb.js';

// ---- config ---------------------------------------------------------------

test('config pins the runtime versions and limits', () => {
  assert.equal(CONFIG.pyodideVersion, '0.29.5');
  assert.equal(CONFIG.pythonVersion, '3.13.2');
  assert.match(CONFIG.pyodideBaseUrl, /cdn\.jsdelivr\.net\/pyodide\/v0\.29\.5\/full\/$/);
  assert.ok(CONFIG.limits.maxUploadBytes > 0);
  assert.ok(CONFIG.limits.maxStdinBytes > 0);
});

test('blocked library lookup handles case, extras and version specifiers', () => {
  assert.equal(lookupBlocked('tensorflow').label, 'TensorFlow');
  assert.equal(lookupBlocked('  TensorFlow>=2.15  ').label, 'TensorFlow');
  assert.equal(lookupBlocked('cv2').label, 'OpenCV (cv2)');
  assert.equal(lookupBlocked('opencv-python-headless').label, 'OpenCV');
  assert.equal(lookupBlocked('torch').label, 'PyTorch');
  assert.equal(lookupBlocked('torchvision').label, 'torchvision');
  assert.equal(lookupBlocked('not-a-real-package'), null);
  assert.equal(lookupBlocked(''), null);
  assert.ok(Object.keys(BLOCKED_LIBRARIES).length >= 30);
  assert.ok(QUICK_PACKAGES.some((p) => p.name === 'numpy'));
});

test('blocked message does not duplicate the (cv2) suffix', () => {
  const msg = blockedMessageFor('cv2');
  assert.match(msg, /^OpenCV \(cv2\) can't run in this browser\./);
  assert.doesNotMatch(msg, /\(cv2\) \(cv2\)/);
  assert.match(msg, /What to use instead:/);
  assert.equal(blockedMessageFor('numpy'), null);
});

test('resolvePyodideBaseUrl prefers query override, then runtime config, then CDN', () => {
  const prevWindow = globalThis.window;
  try {
    globalThis.window = { location: { search: '', href: 'http://localhost:8090/' } };
    assert.equal(resolvePyodideBaseUrl(), CONFIG.pyodideBaseUrl);

    globalThis.window = {
      location: { search: '', href: 'http://localhost:8090/' },
      PYFORGE_CONFIG: { pyodideBaseUrl: '/vendor/pyodide/v0.29.5/full/' },
    };
    assert.equal(resolvePyodideBaseUrl(), 'http://localhost:8090/vendor/pyodide/v0.29.5/full/');

    globalThis.window = {
      location: { search: '?pyodide=/custom/path', href: 'http://localhost:8090/' },
      PYFORGE_CONFIG: { pyodideBaseUrl: '/vendor/pyodide/v0.29.5/full/' },
    };
    assert.equal(resolvePyodideBaseUrl(), 'http://localhost:8090/custom/path/');
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});

// ---- storage: tree + paths ------------------------------------------------

test('collectTextFileNodes omits the empty root name from paths (regression)', () => {
  const ws = seedWorkspace();
  const entries = collectTextFileNodes(ws.root);
  const paths = entries.map((e) => e.path).sort();
  assert.deepEqual(paths, ['data/sample.csv', 'hello.py', 'notes.txt']);
  assert.ok(paths.every((p) => !p.startsWith('/')));
  assert.equal(collectFilesMap(ws.root)['data/sample.csv'].split('\n').length >= 16, true);
});

test('collectTextFileNodes handles nested folders', () => {
  const root = createFolderNode('');
  root.name = '';
  const a = createFolderNode('a');
  const b = createFolderNode('b');
  b.children.push(createFileNode('deep.txt', 'deep'));
  a.children.push(b, createFileNode('top.py', 'print(1)'));
  root.children.push(a, createFileNode('root.md', '# hi'));

  const paths = collectTextFileNodes(root).map((e) => e.path).sort();
  assert.deepEqual(paths, ['a/b/deep.txt', 'a/top.py', 'root.md']);
  const map = collectFilesMap(root);
  assert.equal(map['a/b/deep.txt'], 'deep');
  assert.equal(map['root.md'], '# hi');
});

test('findNode, findNodeByPath and getNodePath resolve nested nodes', () => {
  const ws = seedWorkspace();
  const data = findNodeByPath(ws.root, 'data');
  assert.ok(data && data.type === 'folder');
  const csv = findNodeByPath(ws.root, 'data/sample.csv');
  assert.equal(csv.name, 'sample.csv');
  assert.equal(getNodePath(ws.root, csv.id), 'data/sample.csv');

  const found = findNode(ws.root, csv.id);
  assert.equal(found.node, csv);
  assert.equal(found.parent, data);

  assert.equal(findNodeByPath(ws.root, 'data/missing.csv'), null);
  assert.equal(findNode(ws.root, 'nope'), null);
  assert.equal(getNodePath(ws.root, 'nope'), '');
});

test('seed workspace ships Welcome.ipynb, sample data, hello.py and notes.txt', () => {
  const ws = seedWorkspace();
  assert.equal(ws.version, 1);
  assert.equal(ws.root.type, 'folder');
  assert.equal(ws.root.name, '');
  const welcome = findNode(ws.root, ws.activeFileId).node;
  assert.equal(welcome.type, 'notebook');
  assert.equal(welcome.name, 'Welcome.ipynb');
  assert.ok(welcome.cells.length >= 10);
  assert.ok(welcome.cells.some((c) => c.cell_type === 'code' && c.source.includes('read_csv')));
  assert.ok(welcome.cells.some((c) => c.cell_type === 'code' && c.source.includes('import tensorflow')));
  assert.ok(ws.root.children.some((c) => c.name === 'data' && c.type === 'folder'));
  assert.ok(ws.root.children.some((c) => c.name === 'hello.py' && c.type === 'file'));
  assert.ok(ws.root.children.some((c) => c.name === 'notes.txt' && c.type === 'file'));
});

// ---- storage: names -------------------------------------------------------

test('sanitizeName strips control chars, slashes and trailing dots', () => {
  assert.equal(sanitizeName('  my/file.py  '), 'my-file.py');
  assert.equal(sanitizeName('bad\u0000name.txt'), 'badname.txt');
  assert.equal(sanitizeName('trailing...'), 'trailing');
  assert.equal(sanitizeName(''), 'Untitled');
  assert.equal(sanitizeName(null, 'fallback.txt'), 'fallback.txt');
  const long = sanitizeName('a'.repeat(200) + '.py');
  assert.equal(long.length, 120);
  assert.ok(long.endsWith('.py'));
});

test('validateName rejects empty, slashes, dots and overlong names', () => {
  assert.equal(validateName('ok.py'), null);
  assert.equal(validateName(''), 'Enter a name.');
  assert.equal(validateName('   '), 'Enter a name.');
  assert.equal(validateName('a/b'), 'Names cannot contain slashes.');
  assert.equal(validateName('a\\b'), 'Names cannot contain slashes.');
  assert.equal(validateName('..'), 'That name is reserved.');
  assert.equal(validateName('x'.repeat(121)), 'Keep the name under 120 characters.');
});

test('uniqueChildName appends numbers before the extension, case-insensitively', () => {
  const folder = createFolderNode('f');
  folder.children.push(createFileNode('notes.txt'), createFileNode('notes (2).txt'));
  assert.equal(uniqueChildName(folder, 'other.txt'), 'other.txt');
  assert.equal(uniqueChildName(folder, 'Notes.txt'), 'Notes (3).txt');
  assert.equal(ensureExtension('script', '.py'), 'script.py');
  assert.equal(ensureExtension('script.PY', '.py'), 'script.PY');
});

test('fileLanguage and fileKind map common extensions', () => {
  assert.equal(fileLanguage('hello.py'), 'python');
  assert.equal(fileLanguage('data.csv'), 'plaintext');
  assert.equal(fileLanguage('nb.ipynb'), 'json');
  assert.equal(fileLanguage('script.js'), 'javascript');
  assert.equal(fileLanguage('noext'), 'plaintext');
  assert.equal(fileKind('nb.ipynb'), 'notebook');
  assert.equal(fileKind('script.py'), 'python');
  assert.equal(fileKind('data.csv'), 'csv');
  assert.equal(fileKind('config.json'), 'json');
  assert.equal(fileKind('README.md'), 'markdown');
  assert.equal(fileKind('notes.txt'), 'text');
});

// ---- storage: normalisation -----------------------------------------------

test('normalizeWorkspace repairs shape and drops dangling activeFileId', () => {
  assert.equal(normalizeWorkspace(null), null);
  assert.equal(normalizeWorkspace({ root: { type: 'file' } }), null);

  const ws = normalizeWorkspace({
    root: {
      id: 'whatever',
      type: 'folder',
      name: 'ignored',
      children: [
        { id: 'n1', type: 'notebook', name: 'N.ipynb', cells: [{ cell_type: 'markdown', source: ['# Hi\n', 'there'] }] },
        { id: 'f1', type: 'folder', name: 'sub', children: [{ type: 'file', name: 'a.txt', content: 123 }] },
        { type: 'unknown' },
      ],
    },
    activeFileId: 'does-not-exist',
    settings: { theme: 'neon', sidebarCollapsed: 1 },
    expandedFolders: ['f1'],
  });

  assert.equal(ws.root.id, 'root');
  assert.equal(ws.root.name, '');
  assert.equal(ws.root.children.length, 2);
  assert.equal(ws.activeFileId, null);
  assert.equal(ws.settings.theme, 'auto');
  assert.equal(ws.settings.sidebarCollapsed, true);
  assert.deepEqual(ws.expandedFolders, ['f1']);
  const nb = ws.root.children[0];
  assert.equal(nb.cells.length, 1);
  assert.equal(nb.cells[0].source, '# Hi\nthere');
  const nested = ws.root.children[1].children[0];
  assert.equal(nested.content, '123');
});

test('normalizeWorkspace keeps an existing activeFileId', () => {
  const ws = normalizeWorkspace({
    root: { type: 'folder', name: '', children: [{ id: 'nb1', type: 'notebook', name: 'A.ipynb', cells: [] }] },
    activeFileId: 'nb1',
  });
  assert.equal(ws.activeFileId, 'nb1');
  assert.ok(ws.root.children[0].cells.length >= 1);
});

test('notebook cells carry outputs and execution counts only for code', () => {
  const code = createCell('code', 'x = 1');
  const md = createCell('markdown', '# Title');
  assert.deepEqual(code.outputs, []);
  assert.equal(code.execution_count, null);
  assert.equal('outputs' in md, false);
  const nb = createNotebookNode('T.ipynb', [code, md]);
  assert.equal(nb.cells.length, 2);
  const empty = createNotebookNode('Empty.ipynb', []);
  assert.equal(empty.cells.length, 1);
});

// ---- ipynb ----------------------------------------------------------------

test('splitSource splits into nbformat-style lines', () => {
  assert.deepEqual(splitSource('a\nb'), ['a\n', 'b']);
  assert.deepEqual(splitSource('a\n'), ['a\n']);
  assert.deepEqual(splitSource(''), []);
  assert.deepEqual(splitSource(null), []);
});

test('parseIpynb reads code/markdown cells and rejects bad input', () => {
  const src = JSON.stringify({
    nbformat: 4,
    nbformat_minor: 5,
    metadata: { kernelspec: { name: 'python3' } },
    cells: [
      { cell_type: 'markdown', metadata: {}, source: ['# Demo'] },
      {
        cell_type: 'code',
        execution_count: 3,
        metadata: {},
        source: ['print("hi")\n', '40 + 2'],
        outputs: [
          { output_type: 'stream', name: 'stdout', text: ['hi\n'] },
          { output_type: 'execute_result', execution_count: 3, metadata: {}, data: { 'text/plain': ['42'] } },
          { output_type: 'error', ename: 'ValueError', evalue: 'bad', traceback: ['ValueError: bad'] },
        ],
      },
    ],
  });

  const parsed = parseIpynb(src, 'demo.ipynb');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.nbformat, 4);
  assert.equal(parsed.notebook.name, 'demo.ipynb');
  assert.equal(parsed.notebook.cells.length, 2);
  assert.equal(parsed.notebook.cells[0].cell_type, 'markdown');
  const code = parsed.notebook.cells[1];
  assert.equal(code.source, 'print("hi")\n40 + 2');
  assert.equal(code.execution_count, 3);
  assert.equal(code.outputs.length, 3);
  assert.equal(code.outputs[0].text, 'hi\n');
  assert.equal(code.outputs[1].data['text/plain'], '42');
  assert.equal(code.outputs[2].ename, 'ValueError');

  assert.equal(parseIpynb('not json', 'x.ipynb').ok, false);
  assert.equal(parseIpynb('{"foo": 1}', 'x.ipynb').ok, false);
  assert.match(parseIpynb('{"foo": 1}', 'x.ipynb').error, /no notebook cells/i);
});

test('parseIpynb accepts nbformat 3 worksheets and empty notebooks', () => {
  const v3 = JSON.stringify({ worksheets: [{ cells: [{ cell_type: 'code', input: 'x = 1' }] }] });
  const parsed = parseIpynb(v3, 'old.ipynb');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.notebook.cells.length, 1);

  const empty = parseIpynb(JSON.stringify({ cells: [] }), 'empty.ipynb');
  assert.equal(empty.ok, true);
  assert.equal(empty.notebook.cells.length, 1);
  assert.equal(empty.notebook.cells[0].cell_type, 'code');
});

test('notebookToIpynb round-trips nbformat 4.5 with outputs', () => {
  const node = createNotebookNode('Round.ipynb', [
    createCell('markdown', '# Head\n\nText'),
    Object.assign(createCell('code', 'print("hi")\n2 + 2'), {
      execution_count: 7,
      outputs: [
        { output_type: 'stream', name: 'stdout', text: 'hi\n' },
        { output_type: 'execute_result', execution_count: 7, data: { 'text/plain': '4' }, metadata: {} },
        { output_type: 'display_data', data: { 'image/png': 'AAAA', 'text/plain': '<Figure>' }, metadata: {} },
        { output_type: 'error', ename: 'E', evalue: 'boom', traceback: ['E: boom'] },
      ],
    }),
  ]);

  const ipynb = notebookToIpynb(node);
  assert.equal(ipynb.nbformat, 4);
  assert.equal(ipynb.nbformat_minor, 5);
  assert.equal(ipynb.cells.length, 2);
  assert.deepEqual(ipynb.cells[0].source, ['# Head\n', '\n', 'Text']);
  assert.equal(ipynb.cells[0].outputs, undefined);
  const code = ipynb.cells[1];
  assert.equal(code.execution_count, 7);
  assert.deepEqual(code.source, ['print("hi")\n', '2 + 2']);
  assert.equal(code.outputs.length, 4);
  assert.equal(code.outputs[2].data['image/png'], 'AAAA');
  assert.equal(ipynb.metadata.language_info.version, CONFIG.pythonVersion);
  assert.equal(ipynb.metadata.pyforge.version, CONFIG.appVersion);

  const reparsed = parseIpynb(notebookToJson(node), 'Round.ipynb');
  assert.equal(reparsed.ok, true);
  assert.equal(reparsed.notebook.cells[1].outputs.length, 4);
  assert.equal(reparsed.notebook.cells[1].outputs[0].text, 'hi\n');
  assert.equal(reparsed.notebook.cells[1].outputs[3].evalue, 'boom');
});

test('notebookToPython comments markdown and separates code cells with # %%', () => {
  const node = createNotebookNode('X.ipynb', [
    createCell('markdown', '# Title\nNote'),
    createCell('code', 'a = 1\nprint(a)'),
    createCell('code', '   '),
    createCell('code', 'b = a + 1'),
  ]);
  const py = notebookToPython(node);
  assert.match(py, /^# %% \[markdown\]\n# # Title\n# Note\n\n# %%\na = 1\nprint\(a\)\n\n# %%\nb = a \+ 1\n$/);
  assert.doesNotMatch(py, /\n\s*\n# %%\n\n/);
});

test('createEmptyWorkspace starts clean', () => {
  const ws = createEmptyWorkspace();
  assert.equal(ws.activeFileId, null);
  assert.deepEqual(ws.root.children, []);
  assert.equal(ws.settings.theme, 'auto');
});
