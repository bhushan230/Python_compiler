// Unit tests for the Wave 1–3 pure modules: grid stats, outline, find/replace,
// diff, local folder merge, JS cells, package cache, assistant, collab,
// changelog, storage fields and ipynb round-trip.

import test from 'node:test';
import assert from 'node:assert/strict';

import { computeColumnStats, columnStatsLabel, gridCsv } from '../js/grid.js';
import {
  stripInlineMarkdown,
  extractMarkdownHeadings,
  summarizeCode,
  cellLanguage,
  extractOutline,
} from '../js/outline.js';
import {
  escapeRegExp,
  validateQuery,
  findInCells,
  computeReplacement,
  replaceAllInCells,
  replaceMatchInSource,
} from '../js/findreplace.js';
import {
  splitLines,
  lineDiff,
  diffSummary,
  compactDiff,
  diffWorkspaceWithRemote,
} from '../js/diff.js';
import {
  fnv1a,
  contentHash,
  snapshotFromFiles,
  mergeFolderSync,
  formatSyncSummary,
} from '../js/localfolder.js';
import {
  normalizeCellLanguage,
  monacoLanguageFor,
  wrapJavaScriptSource,
  formatJsResult,
  runJavaScriptCell,
} from '../js/jscell.js';
import {
  PKG_HISTORY_KEY,
  PKG_CACHE_NAME,
  PKG_HISTORY_MAX,
  isCacheableUrl,
  parseInstalledSpecs,
  loadPkgHistory,
  recordPkgInstall,
  savePkgHistory,
  readWheelCacheStats,
  formatCacheBytes,
} from '../js/pkgcache.js';
import {
  ASSISTANT_KEY,
  ASSISTANT_DEFAULT_BASE,
  ASSISTANT_DEFAULT_MODEL,
  normalizeBaseUrl,
  chatCompletionsUrl,
  buildAssistantMessages,
  loadAssistantConfig,
  saveAssistantConfig,
  extractCodeBlocks,
  askAssistant,
} from '../js/assistant.js';
import {
  COLLAB_NAME_KEY,
  colorForId,
  makeSessionId,
  loadDisplayName,
  saveDisplayName,
  createCollabClient,
} from '../js/collab.js';
import {
  SEEN_VERSION_KEY,
  CHANGELOG,
  latestChangelog,
  shouldShowWhatsNew,
  loadSeenVersion,
  markVersionSeen,
} from '../js/changelog.js';
import {
  createCell,
  createNotebookNode,
  normalizeNotebookNode,
  normalizeLanguage,
} from '../js/storage.js';
import { parseIpynb, notebookToJson } from '../js/ipynb.js';

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    _map: map,
  };
}

// ---- grid -------------------------------------------------------------------

test('computeColumnStats handles numeric, mixed and empty columns', () => {
  const stats = computeColumnStats(['10', '20', '30', '40']);
  assert.equal(stats.count, 4);
  assert.equal(stats.filled, 4);
  assert.equal(stats.numericCount, 4);
  assert.equal(stats.unique, 4);
  assert.equal(stats.min, 10);
  assert.equal(stats.max, 40);
  assert.equal(stats.mean, 25);
  assert.equal(stats.median, 25);

  const odd = computeColumnStats(['1', '2', '100']);
  assert.equal(odd.median, 2);

  const mixed = computeColumnStats(['$1,200', 'n/a', '', '3.5']);
  assert.equal(mixed.count, 4);
  assert.equal(mixed.filled, 3);
  assert.equal(mixed.numericCount, 2);
  assert.equal(mixed.min, 3.5);
  assert.equal(mixed.max, 1200);

  const empty = computeColumnStats([]);
  assert.equal(empty.numericCount, 0);
  assert.equal(empty.mean, null);
  assert.equal(empty.median, null);
});

test('columnStatsLabel formats numeric and text summaries', () => {
  const label = columnStatsLabel(computeColumnStats(['1', '2', '3']));
  assert.match(label, /min 1/);
  assert.match(label, /max 3/);
  assert.match(label, /mean 2/);
  const text = columnStatsLabel(computeColumnStats(['a', 'b', 'a']));
  assert.match(text, /3 filled/);
  assert.match(text, /2 unique/);
  assert.equal(columnStatsLabel(computeColumnStats([])), '0 filled · 0 unique');
});

test('gridCsv writes headers and rows with the chosen delimiter', () => {
  const csv = gridCsv(['name', 'score'], [['Ada', '10'], ['Lin', '20']], ',');
  assert.equal(csv, 'name,score\nAda,10\nLin,20\n');
  const tsv = gridCsv(['a', 'b'], [['1', '2']], '\t');
  assert.equal(tsv, 'a\tb\n1\t2\n');
});

// ---- outline ----------------------------------------------------------------

test('stripInlineMarkdown removes formatting markers', () => {
  assert.equal(stripInlineMarkdown('**Bold** and `code` and [link](https://x)'), 'Bold and code and link');
  assert.equal(stripInlineMarkdown('__under__ *em* <b>tag</b>'), 'under em tag');
});

test('extractMarkdownHeadings ignores fenced code blocks', () => {
  const md = [
    '# Title',
    'text',
    '```python',
    '# not a heading',
    '```',
    '## Sub *section*',
    '###### Deep',
  ].join('\n');
  const headings = extractMarkdownHeadings(md);
  assert.deepEqual(headings, [
    { level: 1, text: 'Title', line: 1 },
    { level: 2, text: 'Sub section', line: 6 },
    { level: 6, text: 'Deep', line: 7 },
  ]);
});

test('summarizeCode picks the first non-empty line and truncates', () => {
  assert.equal(summarizeCode('\n\n# comment\nx = 1'), '# comment');
  assert.equal(summarizeCode('print("hello")'), 'print("hello")');
  assert.equal(summarizeCode('   \n'), '(empty cell)');
  const long = summarizeCode('x = ' + 'a'.repeat(100), 20);
  assert.equal(long.length, 20);
  assert.ok(long.endsWith('…'));
});

test('cellLanguage normalizes code cell languages', () => {
  assert.equal(cellLanguage({ cell_type: 'markdown' }), 'markdown');
  assert.equal(cellLanguage({ cell_type: 'code' }), 'python');
  assert.equal(cellLanguage({ cell_type: 'code', language: 'js' }), 'javascript');
  assert.equal(cellLanguage({ cell_type: 'code', language: 'SQL' }), 'sql');
  assert.equal(cellLanguage({ cell_type: 'code', language: 'weird' }), 'python');
});

test('extractOutline lists markdown headings and code cells in order', () => {
  const cells = [
    { id: 'c1', cell_type: 'markdown', source: '# Intro\n## Goals' },
    { id: 'c2', cell_type: 'code', language: 'python', source: 'import math' },
    { id: 'c3', cell_type: 'code', language: 'javascript', source: 'console.log(1)' },
    { id: 'c4', cell_type: 'markdown', source: 'plain text' },
  ];
  const items = extractOutline(cells);
  assert.deepEqual(items.map((it) => [it.cellId, it.kind, it.text]), [
    ['c1', 'heading', 'Intro'],
    ['c1', 'heading', 'Goals'],
    ['c2', 'code', 'import math'],
    ['c3', 'code', 'console.log(1)'],
  ]);
  assert.equal(items[0].level, 1);
  assert.equal(items[1].level, 2);
  assert.equal(items[3].language, 'javascript');
});

// ---- find & replace ---------------------------------------------------------

test('escapeRegExp and validateQuery handle literal and regex modes', () => {
  assert.equal(escapeRegExp('a.b*c'), 'a\\.b\\*c');
  assert.equal(validateQuery('abc', { regex: false }), '');
  assert.equal(validateQuery('(', { regex: true }), 'Invalid regular expression');
  assert.equal(validateQuery('a+', { regex: true }), '');
});

test('findInCells finds literal matches case-insensitively and reports lines', () => {
  const cells = [
    { id: 'a', source: 'x = 1\nprint(x)' },
    { id: 'b', source: 'X = 2' },
  ];
  const res = findInCells(cells, 'x');
  assert.equal(res.error, '');
  assert.equal(res.matches.length, 3);
  assert.deepEqual(res.matches.map((m) => m.cellId), ['a', 'a', 'b']);
  assert.equal(res.matches[1].line, 2);

  const cs = findInCells(cells, 'x', { caseSensitive: true });
  assert.equal(cs.matches.length, 2);

  const rx = findInCells([{ id: 'c', source: 'foo123bar' }], '([a-z]+)(\\d+)', { regex: true });
  assert.equal(rx.matches.length, 1);
  assert.deepEqual(rx.matches[0].groups, ['foo', '123']);
});

test('findInCells reports invalid regex and truncates at maxMatches', () => {
  const bad = findInCells([{ id: 'a', source: 'x' }], '(', { regex: true });
  assert.equal(bad.error, 'Invalid regular expression');
  assert.equal(bad.matches.length, 0);

  const many = findInCells([{ id: 'a', source: 'aaaaaa' }], 'a', {}, 3);
  assert.equal(many.matches.length, 3);
  assert.equal(many.truncated, true);
});

test('computeReplacement expands regex tokens and leaves literal mode alone', () => {
  const match = { text: 'foo123', groups: ['foo', '123'] };
  assert.equal(computeReplacement(match, '$2-$1', { regex: true }), '123-foo');
  assert.equal(computeReplacement(match, '[$&]', { regex: true }), '[foo123]');
  assert.equal(computeReplacement(match, '$$', { regex: true }), '$');
  assert.equal(computeReplacement(match, '$1', { regex: false }), '$1');
});

test('replaceAllInCells and replaceMatchInSource rewrite only changed cells', () => {
  const cells = [
    { id: 'a', source: 'cat dog cat' },
    { id: 'b', source: 'bird' },
  ];
  const res = replaceAllInCells(cells, 'cat', 'fox');
  assert.equal(res.total, 2);
  assert.equal(res.updates.length, 1);
  assert.equal(res.updates[0].cellId, 'a');
  assert.equal(res.updates[0].source, 'fox dog fox');

  const rx = replaceAllInCells([{ id: 'a', source: 'a1 b2' }], '([a-z])(\\d)', '$2$1', { regex: true });
  assert.equal(rx.updates[0].source, '1a 2b');

  const found = findInCells([{ id: 'a', source: 'one two one' }], 'one');
  const next = replaceMatchInSource('one two one', found.matches[1], 'ONE');
  assert.equal(next, 'one two ONE');
});

// ---- diff -------------------------------------------------------------------

test('splitLines normalizes newlines and drops a trailing empty line', () => {
  assert.deepEqual(splitLines('a\r\nb\rc\n'), ['a', 'b', 'c']);
  assert.deepEqual(splitLines(''), []);
  assert.deepEqual(splitLines('single'), ['single']);
});

test('lineDiff reports additions, deletions and same lines', () => {
  const diff = lineDiff('a\nb\nc', 'a\nB\nc\nd');
  assert.equal(diff.additions, 2);
  assert.equal(diff.deletions, 1);
  assert.equal(diff.truncated, false);
  assert.equal(diff.ops.filter((op) => op.type === 'same').length, 2);
  assert.deepEqual(diffSummary(diff.ops), { additions: 2, deletions: 1 });

  const truncated = lineDiff('1\n2\n3', '1\n2\n3', { maxLines: 2 });
  assert.equal(truncated.truncated, true);
});

test('compactDiff collapses long unchanged runs into gap rows', () => {
  const ops = [];
  for (let i = 0; i < 20; i += 1) ops.push({ type: 'same', text: `line ${i}` });
  ops.push({ type: 'add', text: 'new' });
  const rows = compactDiff(ops, 2);
  assert.ok(rows.some((r) => r.type === 'gap'));
  assert.ok(rows.some((r) => r.type === 'add' && r.text === 'new'));
  assert.ok(rows.length < ops.length);
});

test('diffWorkspaceWithRemote classifies added, modified, removed and unchanged', () => {
  const local = { 'same.py': 'x = 1', 'changed.py': 'x = 1', 'local.txt': 'mine' };
  const remote = { 'same.py': 'x = 1', 'changed.py': 'x = 2', 'remote.txt': 'theirs' };
  const items = diffWorkspaceWithRemote(local, remote);
  const byPath = Object.fromEntries(items.map((it) => [it.path, it]));
  assert.equal(byPath['same.py'].status, 'unchanged');
  assert.equal(byPath['changed.py'].status, 'modified');
  assert.equal(byPath['changed.py'].additions, 1);
  assert.equal(byPath['changed.py'].deletions, 1);
  assert.equal(byPath['local.txt'].status, 'removed');
  assert.equal(byPath['remote.txt'].status, 'added');
  assert.equal(byPath['remote.txt'].remoteContent, 'theirs');
  assert.deepEqual(items.map((it) => it.status), ['added', 'modified', 'removed', 'unchanged']);
});

// ---- local folder sync ------------------------------------------------------

test('contentHash and snapshotFromFiles are deterministic', () => {
  assert.equal(fnv1a('hello'), fnv1a('hello'));
  assert.notEqual(fnv1a('hello'), fnv1a('hellp'));
  assert.equal(contentHash('abc'), `${fnv1a('abc')}:3`);
  const snap = snapshotFromFiles({ 'b.txt': '2', 'a.txt': '1' });
  assert.deepEqual(Object.keys(snap), ['a.txt', 'b.txt']);
  assert.equal(snap['a.txt'], contentHash('1'));
});

test('mergeFolderSync pushes new workspace files and pulls new folder files', () => {
  const merged = mergeFolderSync({
    workspaceFiles: { 'ws.py': 'print(1)' },
    remoteFiles: { 'disk.py': 'print(2)' },
    snapshot: {},
  });
  assert.deepEqual(merged.folderWrites, { 'ws.py': 'print(1)' });
  assert.deepEqual(merged.workspaceUpdates, { 'disk.py': 'print(2)' });
  assert.equal(merged.summary.pushed, 1);
  assert.equal(merged.summary.pulled, 1);
  assert.equal(merged.summary.conflicts, 0);
  assert.equal(merged.snapshot['ws.py'], contentHash('print(1)'));
  assert.equal(merged.snapshot['disk.py'], contentHash('print(2)'));
});

test('mergeFolderSync detects one-sided edits and conflicts', () => {
  const base = { 'a.py': 'v1', 'b.py': 'v1', 'c.py': 'v1' };
  const snap = snapshotFromFiles(base);
  const merged = mergeFolderSync({
    workspaceFiles: { 'a.py': 'v2', 'b.py': 'v1', 'c.py': 'v2' },
    remoteFiles: { 'a.py': 'v1', 'b.py': 'v2', 'c.py': 'v3' },
    snapshot: snap,
  });
  assert.deepEqual(merged.folderWrites, { 'a.py': 'v2', 'c.py': 'v2' });
  assert.deepEqual(merged.workspaceUpdates, { 'b.py': 'v2' });
  assert.deepEqual(merged.conflicts, ['c.py']);
  assert.equal(merged.summary.conflicts, 1);
});

test('mergeFolderSync propagates deletions and first-sync conflicts', () => {
  const snap = snapshotFromFiles({ 'gone.py': 'x', 'kept.py': 'y' });
  const deleted = mergeFolderSync({
    workspaceFiles: { 'kept.py': 'y' },
    remoteFiles: { 'gone.py': 'x', 'kept.py': 'y' },
    snapshot: snap,
  });
  assert.deepEqual(deleted.folderDeletes, ['gone.py']);
  assert.equal(deleted.summary.deletedOnDisk, 1);

  const remoteDeleted = mergeFolderSync({
    workspaceFiles: { 'gone.py': 'x', 'kept.py': 'y' },
    remoteFiles: { 'kept.py': 'y' },
    snapshot: snap,
  });
  assert.deepEqual(remoteDeleted.workspaceDeletes, ['gone.py']);
  assert.equal(remoteDeleted.summary.deletedLocally, 1);

  const first = mergeFolderSync({
    workspaceFiles: { 'same.txt': 'ws' },
    remoteFiles: { 'same.txt': 'disk' },
    snapshot: {},
  });
  assert.deepEqual(first.folderWrites, { 'same.txt': 'ws' });
  assert.deepEqual(first.conflicts, ['same.txt']);
});

test('formatSyncSummary renders counts or in-sync text', () => {
  assert.equal(formatSyncSummary({ pulled: 0, pushed: 0, deletedLocally: 0, deletedOnDisk: 0, conflicts: 0 }), 'Already in sync.');
  const text = formatSyncSummary({ pulled: 2, pushed: 1, deletedLocally: 0, deletedOnDisk: 1, conflicts: 1 });
  assert.match(text, /2 pulled/);
  assert.match(text, /1 written/);
  assert.match(text, /1 removed from folder/);
  assert.match(text, /1 conflict/);
});

// ---- JS cells ---------------------------------------------------------------

test('normalizeCellLanguage and monacoLanguageFor map aliases', () => {
  assert.equal(normalizeCellLanguage('js'), 'javascript');
  assert.equal(normalizeCellLanguage('JavaScript'), 'javascript');
  assert.equal(normalizeCellLanguage('sqlite'), 'sql');
  assert.equal(normalizeCellLanguage(''), 'python');
  assert.equal(monacoLanguageFor('js'), 'javascript');
  assert.equal(monacoLanguageFor('sql'), 'sql');
  assert.equal(monacoLanguageFor('python'), 'python');
});

test('wrapJavaScriptSource returns the last expression', () => {
  const wrapped = wrapJavaScriptSource('const a = 2;\na * 3');
  assert.equal(wrapped.hasReturn, true);
  assert.match(wrapped.body, /return \(a \* 3\);/);
  const decl = wrapJavaScriptSource('const a = 2;');
  assert.equal(decl.hasReturn, false);
  const block = wrapJavaScriptSource('if (true) {\n  console.log(1);\n}');
  assert.equal(block.hasReturn, false);
});

test('formatJsResult formats primitives, objects and elements', () => {
  assert.deepEqual(formatJsResult(42), { text: '42' });
  assert.deepEqual(formatJsResult('hi'), { text: "'hi'" });
  assert.deepEqual(formatJsResult([1, 2]), { text: '[\n  1,\n  2\n]' });
  const el = { nodeType: 1, tagName: 'DIV', outerHTML: '<div></div>' };
  assert.deepEqual(formatJsResult(el), { text: '<div>', html: '<div></div>' });
});

test('runJavaScriptCell captures console output, results and errors', async () => {
  const ok = await runJavaScriptCell('console.log("hi");\n2 + 3', { executionCount: 4 });
  assert.equal(ok.ok, true);
  assert.equal(ok.executionCount, 4);
  const stream = ok.outputs.find((o) => o.output_type === 'stream');
  assert.equal(stream.name, 'stdout');
  assert.equal(stream.text, 'hi\n');
  const result = ok.outputs.find((o) => o.output_type === 'execute_result');
  assert.equal(result.data['text/plain'], '5');

  const err = await runJavaScriptCell('console.warn("careful");\nthrow new Error("boom")');
  assert.equal(err.ok, false);
  assert.equal(err.outputs[0].name, 'stderr');
  const errorOut = err.outputs.find((o) => o.output_type === 'error');
  assert.equal(errorOut.ename, 'Error');
  assert.equal(errorOut.evalue, 'boom');

  const empty = await runJavaScriptCell('   ');
  assert.deepEqual(empty.outputs, []);
});

// ---- package cache ----------------------------------------------------------

test('isCacheableUrl matches PyPI, jsDelivr and micropip hosts', () => {
  assert.equal(isCacheableUrl('https://pypi.org/pypi/requests/json'), true);
  assert.equal(isCacheableUrl('https://files.pythonhosted.org/packages/x.whl'), true);
  assert.equal(isCacheableUrl('https://cdn.jsdelivr.net/pyodide/v0.26.2/full/pyodide.asm.wasm'), true);
  assert.equal(isCacheableUrl('https://example.com/file.whl'), false);
  assert.equal(isCacheableUrl('not a url'), false);
});

test('parseInstalledSpecs extracts names and versions', () => {
  const specs = parseInstalledSpecs(['requests==2.32.3', 'beautifulsoup4', 'numpy>=1.26', '']);
  assert.deepEqual(specs.map((s) => [s.name, s.version]), [
    ['requests', '2.32.3'],
    ['beautifulsoup4', ''],
    ['numpy', '1.26'],
  ]);
});

test('recordPkgInstall dedupes, prepends and caps history', () => {
  let history = recordPkgInstall([], ['requests==2.32.3'], { source: 'modal', ts: 100 });
  history = recordPkgInstall(history, ['numpy==1.26.4'], { source: 'run', ts: 200 });
  assert.deepEqual(history.map((h) => h.name), ['numpy', 'requests']);
  history = recordPkgInstall(history, ['requests==2.32.4'], { source: 'run', ts: 300 });
  assert.equal(history.length, 2);
  assert.equal(history[0].name, 'requests');
  assert.equal(history[0].version, '2.32.4');
  assert.equal(history[0].source, 'run');

  let big = [];
  for (let i = 0; i < PKG_HISTORY_MAX + 10; i += 1) {
    big = recordPkgInstall(big, [`pkg${i}==1.0`], { ts: i });
  }
  assert.equal(big.length, PKG_HISTORY_MAX);
  assert.equal(big[0].name, `pkg${PKG_HISTORY_MAX + 9}`);
});

test('loadPkgHistory and savePkgHistory round-trip through storage', () => {
  const storage = fakeStorage();
  assert.deepEqual(loadPkgHistory(storage), []);
  savePkgHistory([{ name: 'requests', version: '2.32.3', ok: true, source: 'modal', ts: 1 }], storage);
  assert.ok(storage.getItem(PKG_HISTORY_KEY));
  const loaded = loadPkgHistory(storage);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].name, 'requests');
  assert.deepEqual(loadPkgHistory(fakeStorage({ [PKG_HISTORY_KEY]: 'not json' })), []);
});

test('readWheelCacheStats reads entries and formatCacheBytes scales', async () => {
  const fakeCaches = {
    open: async (name) => {
      assert.equal(name, PKG_CACHE_NAME);
      return {
        keys: async () => [{ url: 'https://pypi.org/a.whl' }, { url: 'https://pypi.org/b.whl' }],
        match: async (req) => ({
          clone: () => ({ arrayBuffer: async () => new ArrayBuffer(req.url.endsWith('a.whl') ? 1024 : 2048) }),
        }),
      };
    },
  };
  const stats = await readWheelCacheStats(PKG_CACHE_NAME, fakeCaches);
  assert.equal(stats.available, true);
  assert.equal(stats.count, 2);
  assert.equal(stats.bytes, 3072);
  assert.equal(stats.entries.length, 2);

  const unavailable = await readWheelCacheStats(PKG_CACHE_NAME, null);
  assert.equal(unavailable.available, false);

  assert.equal(formatCacheBytes(512), '512 B');
  assert.equal(formatCacheBytes(2048), '2.0 KB');
  assert.equal(formatCacheBytes(2 * 1024 * 1024), '2.00 MB');
});

// ---- assistant --------------------------------------------------------------

test('assistant URL helpers normalize base URLs', () => {
  assert.equal(normalizeBaseUrl(''), ASSISTANT_DEFAULT_BASE);
  assert.equal(normalizeBaseUrl('https://api.example.com/v1///'), 'https://api.example.com/v1');
  assert.equal(chatCompletionsUrl('https://api.example.com/v1'), 'https://api.example.com/v1/chat/completions');
  assert.equal(chatCompletionsUrl('https://api.example.com/v1/chat/completions'), 'https://api.example.com/v1/chat/completions');
});

test('buildAssistantMessages includes system, history, context and prompt', () => {
  const messages = buildAssistantMessages({
    prompt: 'Fix this',
    context: 'x = 1',
    history: [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
      { role: 'user', content: '   ' },
    ],
  });
  assert.equal(messages[0].role, 'system');
  assert.equal(messages[1].role, 'user');
  assert.equal(messages[2].role, 'assistant');
  assert.equal(messages.length, 4);
  assert.match(messages[3].content, /Notebook context:\nx = 1/);
  assert.match(messages[3].content, /Request:\nFix this/);
});

test('assistant config saves to the chosen storage and loads back', () => {
  const local = fakeStorage();
  const session = fakeStorage();
  const saved = saveAssistantConfig(
    { baseUrl: 'https://api.example.com/v1/', model: 'm1', apiKey: 'sk-test' },
    { storage: session, remember: false },
  );
  assert.equal(saved.baseUrl, 'https://api.example.com/v1');
  assert.equal(session.getItem(ASSISTANT_KEY) !== null, true);
  assert.equal(local.getItem(ASSISTANT_KEY), null);
  assert.deepEqual(loadAssistantConfig(session), {
    baseUrl: 'https://api.example.com/v1',
    model: 'm1',
    apiKey: 'sk-test',
  });
  assert.deepEqual(loadAssistantConfig(fakeStorage()), {
    baseUrl: ASSISTANT_DEFAULT_BASE,
    model: ASSISTANT_DEFAULT_MODEL,
    apiKey: '',
  });
});

test('extractCodeBlocks pulls fenced blocks with languages', () => {
  const text = 'Try this:\n```python\nprint(1)\n```\nand\n```sql\nSELECT 1\n```';
  const blocks = extractCodeBlocks(text);
  assert.deepEqual(blocks, [
    { language: 'python', code: 'print(1)' },
    { language: 'sql', code: 'SELECT 1' },
  ]);
  assert.deepEqual(extractCodeBlocks('no code'), []);
});

test('askAssistant calls the endpoint and handles success and failures', async () => {
  let seen = null;
  const fetchImpl = async (url, init) => {
    seen = { url, init };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: '```python\nprint(1)\n```' } }],
        usage: { total_tokens: 12 },
      }),
    };
  };
  const res = await askAssistant({
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'sk-test',
    model: 'm1',
    messages: [{ role: 'user', content: 'hi' }],
    fetchImpl,
  });
  assert.equal(res.ok, true);
  assert.match(res.content, /print\(1\)/);
  assert.equal(res.usage.total_tokens, 12);
  assert.equal(seen.url, 'https://api.example.com/v1/chat/completions');
  assert.equal(seen.init.headers.Authorization, 'Bearer sk-test');
  assert.equal(JSON.parse(seen.init.body).model, 'm1');

  const noKey = await askAssistant({ apiKey: '', fetchImpl });
  assert.equal(noKey.ok, false);
  assert.match(noKey.error, /API key/);

  const httpErr = await askAssistant({
    apiKey: 'sk-test',
    fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ error: { message: 'bad key' } }) }),
  });
  assert.equal(httpErr.ok, false);
  assert.equal(httpErr.status, 401);
  assert.equal(httpErr.error, 'bad key');

  const empty = await askAssistant({
    apiKey: 'sk-test',
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ choices: [] }) }),
  });
  assert.equal(empty.ok, false);
  assert.match(empty.error, /empty reply/);

  const network = await askAssistant({
    apiKey: 'sk-test',
    fetchImpl: async () => { throw new Error('offline'); },
  });
  assert.equal(network.ok, false);
  assert.match(network.error, /offline/);
});

// ---- collaboration ----------------------------------------------------------

test('collab helpers derive stable colors, ids and display names', () => {
  assert.equal(colorForId('tab_abc'), colorForId('tab_abc'));
  assert.match(colorForId('x'), /^#[0-9a-f]{6}$/);
  assert.match(makeSessionId(), /^tab_/);
  const storage = fakeStorage();
  const saved = saveDisplayName('  Ada  ', storage);
  assert.equal(saved, 'Ada');
  assert.equal(storage.getItem(COLLAB_NAME_KEY), 'Ada');
  assert.equal(loadDisplayName(storage), 'Ada');
  assert.match(loadDisplayName(fakeStorage()), /^Guest \d{3}$/);
});

test('createCollabClient announces presence, relays edits and closes', () => {
  const Original = globalThis.BroadcastChannel;
  const channels = [];
  class FakeChannel {
    constructor(name) {
      this.name = name;
      this.onmessage = null;
      this.closed = false;
      this.sent = [];
      channels.push(this);
    }
    postMessage(msg) { this.sent.push(msg); }
    close() { this.closed = true; }
  }
  globalThis.BroadcastChannel = FakeChannel;
  try {
    const presence = [];
    const edits = [];
    const client = createCollabClient({
      sessionId: 'tab_self',
      name: 'Ada',
      channelName: 'test-collab',
      onPresence: (peers) => presence.push(peers),
      onEdit: (edit) => edits.push(edit),
    });
    client.start();
    assert.equal(channels.length, 1);
    assert.equal(channels[0].name, 'test-collab');
    assert.equal(channels[0].sent[0].type, 'hello');

    channels[0].onmessage({ data: { type: 'hello', from: 'tab_other', name: 'Lin', color: '#123456', notebookId: 'nb1' } });
    const peers = client.peers();
    assert.equal(peers.length, 2);
    assert.equal(peers[0].self, true);
    assert.equal(peers[1].name, 'Lin');
    assert.equal(peers[1].notebookId, 'nb1');

    client.setNotebook('nb2');
    assert.equal(client.peers()[0].notebookId, 'nb2');
    client.setName('Ada L');
    assert.equal(client.name, 'Ada L');

    client.sendEdit({ notebookId: 'nb2', cellId: 'c1', source: 'x = 1' });
    const editMsg = channels[0].sent.find((m) => m.type === 'edit');
    assert.equal(editMsg.cellId, 'c1');
    assert.equal(editMsg.source, 'x = 1');

    channels[0].onmessage({
      data: { type: 'edit', from: 'tab_other', name: 'Lin', color: '#123456', notebookId: 'nb2', cellId: 'c1', source: 'x = 2' },
    });
    assert.equal(edits.length, 1);
    assert.equal(edits[0].source, 'x = 2');

    channels[0].onmessage({ data: { type: 'bye', from: 'tab_other' } });
    assert.equal(client.peers().length, 1);

    client.close();
    assert.equal(channels[0].closed, true);
    assert.equal(channels[0].sent[channels[0].sent.length - 1].type, 'bye');
  } finally {
    globalThis.BroadcastChannel = Original;
  }
});

// ---- changelog --------------------------------------------------------------

test('changelog exposes latest entry and version comparison', () => {
  assert.equal(latestChangelog().version, CHANGELOG[0].version);
  assert.equal(shouldShowWhatsNew('', '1.2.0'), true);
  assert.equal(shouldShowWhatsNew('1.2.0', '1.2.0'), false);
  assert.equal(shouldShowWhatsNew('1.1.0', '1.2.0'), true);
  assert.equal(shouldShowWhatsNew('1.2.0', '1.1.0'), false);
  assert.equal(shouldShowWhatsNew('0.9.0', '1.2.0'), true);
});

test('seen version persists through storage', () => {
  const storage = fakeStorage();
  assert.equal(loadSeenVersion(storage), '');
  markVersionSeen('1.2.0', storage);
  assert.equal(storage.getItem(SEEN_VERSION_KEY), '1.2.0');
  assert.equal(loadSeenVersion(storage), '1.2.0');
});

// ---- storage + ipynb --------------------------------------------------------

test('storage cells carry language and breakpoints', () => {
  assert.equal(normalizeLanguage('js'), 'javascript');
  assert.equal(normalizeLanguage('sql'), 'sql');
  const cell = createCell('code', 'x = 1');
  assert.equal(cell.language, 'python');
  assert.deepEqual(cell.breakpoints, []);
  const md = createCell('markdown', '# hi');
  assert.equal(md.breakpoints, undefined);

  const nb = createNotebookNode('Test.ipynb');
  assert.match(nb.kernelId, /^kernel_/);
  const normalized = normalizeNotebookNode({
    id: 'nb1',
    name: 'Test.ipynb',
    kernelId: 'kernel_custom',
    cells: [
      { id: 'c1', cell_type: 'code', source: 'x', language: 'sql', breakpoints: [5, 2, 2, -1, 'x', 0] },
      { id: 'c2', cell_type: 'code', source: 'y' },
    ],
  });
  assert.equal(normalized.kernelId, 'kernel_custom');
  assert.equal(normalized.cells[0].language, 'sql');
  assert.deepEqual(normalized.cells[0].breakpoints, [2, 5]);
  assert.equal(normalized.cells[1].language, 'python');
  assert.deepEqual(normalized.cells[1].breakpoints, []);
});

test('ipynb round-trip preserves cell language and kernel id', () => {
  const nb = createNotebookNode('Round.ipynb', [
    createCell('code', 'SELECT 1'),
    createCell('code', 'console.log(1)'),
    createCell('markdown', '# Notes'),
  ]);
  nb.kernelId = 'kernel_roundtrip';
  nb.cells[0].language = 'sql';
  nb.cells[1].language = 'javascript';
  const json = notebookToJson(nb);
  const parsed = parseIpynb(json, 'Round.ipynb');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.notebook.kernelId, 'kernel_roundtrip');
  assert.equal(parsed.notebook.cells[0].language, 'sql');
  assert.equal(parsed.notebook.cells[1].language, 'javascript');
  assert.equal(parsed.notebook.cells[2].cell_type, 'markdown');
  assert.equal(parsed.notebook.cells[2].source, '# Notes');
});
