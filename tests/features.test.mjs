import test from 'node:test';
import assert from 'node:assert/strict';

import { CONFIG } from '../js/config.js';
import { createCell, createFileNode, createFolderNode, createNotebookNode, createEmptyWorkspace } from '../js/storage.js';
import { notebookToJson } from '../js/ipynb.js';
import { createZip, readZip, crc32, decodeZipText } from '../js/zip.js';
import { detectDelimiter, parseDelimited, tableToCsv } from '../js/csv.js';
import {
  buildSharePayload,
  encodeSharePayload,
  decodeSharePayload,
  parseShareHash,
  shareUrlFor,
  toBase64Url,
  fromBase64Url,
  SHARE_MAX_BYTES,
} from '../js/share.js';
import {
  parseRepoSpec,
  normalizeRepoPrefix,
  buildPushPlan,
  GitHubClient,
  GitHubError,
  encodeBase64Utf8,
} from '../js/github.js';
import { workspaceToZipEntries, workspaceFromZipEntries } from '../js/backup.js';
import {
  liveScopeUrl,
  liveFileUrl,
  contentTypeFor,
  rewriteHtmlInline,
  resolveRelative,
  findDefaultEntry,
} from '../js/live-server.js';
import { SNIPPETS } from '../js/snippets.js';

// ---- zip ------------------------------------------------------------------

test('crc32 matches known vector', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});

test('createZip and readZip round-trip text and unicode entries', async () => {
  const now = new Date(2026, 11, 23, 12, 30, 0);
  const big = 'print("hello world")\n'.repeat(400);
  const bytes = await createZip([
    { path: 'folder/hello.py', data: 'print("hi")\n' },
    { path: 'data/big.txt', data: big },
    { path: 'unicode/naïve-π.txt', data: 'héllo π' },
  ], { now });
  assert.equal(bytes[0], 0x50);
  assert.equal(bytes[1], 0x4b);
  const entries = await readZip(bytes);
  const map = Object.fromEntries(entries.map((e) => [e.path, decodeZipText(e.data)]));
  assert.equal(map['folder/hello.py'], 'print("hi")\n');
  assert.equal(map['data/big.txt'], big);
  assert.equal(map['unicode/naïve-π.txt'], 'héllo π');
});

test('readZip rejects a corrupted archive and oversized entries', async () => {
  const bytes = await createZip([{ path: 'a.txt', data: 'aaaa' }]);
  const bad = bytes.slice();
  bad[bad.length - 30] ^= 0xff;
  await assert.rejects(() => readZip(bad), /ZIP|corrupt|header|Checksum|size/i);
  const good = await createZip([{ path: 'a.txt', data: '1234567890' }]);
  await assert.rejects(() => readZip(good, { maxFileBytes: 4 }), /larger than/i);
});

test('readZip skips directories, __MACOSX and .DS_Store entries', async () => {
  const bytes = await createZip([
    { path: 'folder/a.txt', data: 'a' },
    { path: '__MACOSX/._a.txt', data: 'junk' },
    { path: 'folder/.DS_Store', data: 'junk' },
  ]);
  const entries = await readZip(bytes);
  assert.deepEqual(entries.map((e) => e.path), ['folder/a.txt']);
});

// ---- csv ------------------------------------------------------------------

test('detectDelimiter recognizes comma, tab, semicolon and pipe', () => {
  assert.equal(detectDelimiter('a,b,c\n1,2,3'), ',');
  assert.equal(detectDelimiter('a\tb\tc\n1\t2\t3'), '\t');
  assert.equal(detectDelimiter('a;b;c\n1;2;3'), ';');
  assert.equal(detectDelimiter('a|b|c\n1|2|3'), '|');
  assert.equal(detectDelimiter('a,b\n1,2', 'DATA.TSV'), '\t');
});

test('parseDelimited handles quotes, escaped quotes, CRLF and BOM', () => {
  const text = '\uFEFFname,note,value\r\n"Doe, Jane","She said ""hi""",10\r\nBob,"line1\nline2",20\r\n\r\n';
  const parsed = parseDelimited(text);
  assert.deepEqual(parsed.headers, ['name', 'note', 'value']);
  assert.equal(parsed.rows.length, 2);
  assert.deepEqual(parsed.rows[0], ['Doe, Jane', 'She said "hi"', '10']);
  assert.deepEqual(parsed.rows[1], ['Bob', 'line1\nline2', '20']);
  assert.equal(parsed.totalRows, 2);
  assert.equal(parsed.truncated, false);
});

test('parseDelimited enforces row and column caps', () => {
  const text = 'a,b,c,d\n' + Array.from({ length: 20 }, (_, i) => `${i},${i},${i},${i}`).join('\n');
  const parsed = parseDelimited(text, { delimiter: ',', maxRows: 5, maxCols: 2 });
  assert.equal(parsed.headers.length, 2);
  assert.equal(parsed.rows.length, 5);
  assert.equal(parsed.truncated, true);
  assert.equal(parsed.totalRows, 20);
});

test('tableToCsv escapes fields that need quoting', () => {
  const csv = tableToCsv(['a', 'b'], [['x,y', 'he said "z"']]);
  assert.equal(csv, 'a,b\n"x,y","he said ""z"""\n');
});

// ---- share ----------------------------------------------------------------

test('base64url round-trips arbitrary bytes', () => {
  const bytes = new Uint8Array(Array.from({ length: 300 }, (_, i) => i % 256));
  const token = toBase64Url(bytes);
  assert.match(token, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(fromBase64Url(token), bytes);
});

test('share payloads round-trip through compressed and raw tokens', async () => {
  const payload = buildSharePayload({ kind: 'notebook', name: 'Demo.ipynb', content: '{"cells":[]}'.repeat(50) });
  const token = await encodeSharePayload(payload);
  assert.ok(token.startsWith('z'));
  const decoded = await decodeSharePayload(token);
  assert.deepEqual(decoded, payload);
  const raw = `r${toBase64Url(new TextEncoder().encode(JSON.stringify(payload)))}`;
  assert.deepEqual(await decodeSharePayload(raw), payload);
  const url = shareUrlFor(token, 'https://example.github.io/Python_compiler/?x=1');
  assert.equal(url, `https://example.github.io/Python_compiler/#share=${token}`);
  assert.equal(parseShareHash(new URL(url).hash), token);
  assert.equal(parseShareHash('#other'), null);
});

test('share payloads over the 1 MB limit are rejected and corrupt tokens fail', async () => {
  const huge = 'x'.repeat(SHARE_MAX_BYTES + 1);
  assert.throws(() => buildSharePayload({ kind: 'file', name: 'big.txt', content: huge }), /1 MB/);
  await assert.rejects(() => decodeSharePayload('zinvalid'), /corrupted/i);
  await assert.rejects(() => decodeSharePayload('qabc'), /Unrecognized/);
});

// ---- github ---------------------------------------------------------------

test('parseRepoSpec accepts shorthand, URLs, .git and tree branches', () => {
  assert.deepEqual(parseRepoSpec('bhushan230/Python_compiler'), { owner: 'bhushan230', repo: 'Python_compiler', branch: null });
  assert.deepEqual(parseRepoSpec('https://github.com/bhushan230/Python_compiler.git'), { owner: 'bhushan230', repo: 'Python_compiler', branch: null });
  assert.deepEqual(parseRepoSpec('https://github.com/bhushan230/Python_compiler/tree/dev'), { owner: 'bhushan230', repo: 'Python_compiler', branch: 'dev' });
  assert.deepEqual(parseRepoSpec('git@github.com:octocat/hello-world.git'), { owner: 'octocat', repo: 'hello-world', branch: null });
  assert.throws(() => parseRepoSpec('not a repo'), GitHubError);
  assert.throws(() => parseRepoSpec(''), GitHubError);
});

test('normalizeRepoPrefix cleans slashes and rejects traversal', () => {
  assert.equal(normalizeRepoPrefix(''), '');
  assert.equal(normalizeRepoPrefix('/notebooks//demo/'), 'notebooks/demo');
  assert.equal(normalizeRepoPrefix('a\\b'), 'a/b');
  assert.throws(() => normalizeRepoPrefix('../etc'), /\.\./);
});

test('encodeBase64Utf8 handles unicode', () => {
  assert.equal(Buffer.from(encodeBase64Utf8('héllo π'), 'base64').toString('utf8'), 'héllo π');
});

function sampleWorkspace() {
  const ws = createEmptyWorkspace();
  const nb = createNotebookNode('Analysis.ipynb', [createCell('code', 'print(1)')]);
  const folder = createFolderNode('data');
  const csv = createFileNode('sample.csv', 'a,b\n1,2\n');
  folder.children.push(csv);
  const hidden = createFolderNode('node_modules');
  hidden.children.push(createFileNode('lib.js', 'x'));
  const dot = createFileNode('.env', 'SECRET=1');
  ws.root.children.push(nb, folder, hidden, dot);
  return { ws, nb, folder, csv };
}

test('buildPushPlan serializes notebooks and filters hidden folders', () => {
  const { ws } = sampleWorkspace();
  const plan = buildPushPlan({ root: ws.root, scope: 'workspace', prefix: '/site' });
  const paths = plan.files.map((f) => f.path);
  assert.deepEqual(paths.sort(), ['site/Analysis.ipynb', 'site/data/sample.csv']);
  assert.equal(plan.prefix, 'site');
  assert.equal(plan.label, 'the full workspace');
  const nbFile = plan.files.find((f) => f.path.endsWith('Analysis.ipynb'));
  assert.equal(nbFile.type, 'notebook');
  const nbJson = JSON.parse(nbFile.content);
  const expectedJson = JSON.parse(notebookToJson(ws.root.children[0], { pythonVersion: CONFIG.pythonVersion }));
  delete nbJson.metadata.pyforge.exported_at;
  delete expectedJson.metadata.pyforge.exported_at;
  assert.deepEqual(nbJson, expectedJson);
  assert.ok(plan.skipped.some((s) => s.path === 'site/node_modules'));
  assert.ok(plan.skipped.some((s) => s.path === 'site/.env'));
  assert.equal(plan.totalBytes, plan.files.reduce((s, f) => s + f.bytes, 0));
});

test('buildPushPlan supports single file and folder scopes', () => {
  const { ws, nb, folder } = sampleWorkspace();
  const single = buildPushPlan({ root: ws.root, scope: 'file', targetId: nb.id });
  assert.deepEqual(single.files.map((f) => f.path), ['Analysis.ipynb']);
  assert.match(single.label, /Analysis\.ipynb/);
  const dir = buildPushPlan({ root: ws.root, scope: 'folder', targetId: folder.id, prefix: 'backup' });
  assert.deepEqual(dir.files.map((f) => f.path), ['backup/data/sample.csv']);
  assert.throws(() => buildPushPlan({ root: ws.root, scope: 'file', targetId: folder.id }), /Pick a file/);
  assert.throws(() => buildPushPlan({ root: ws.root, scope: 'folder', targetId: nb.id }), /Pick a folder/);
});

// Fake GitHub Git Data API for client tests.
function fakeGitHub({ defaultBranch = 'main', branches = { main: 'commit0' }, failPatch422 = false } = {}) {
  const calls = [];
  const state = {
    blobs: new Map(),
    trees: new Map(),
    commits: new Map([['commit0', { sha: 'commit0', tree: { sha: 'tree0' } }]]),
    treesMap: new Map([['tree0', { tree: [] }]]),
    refs: new Map(Object.entries(branches).map(([name, sha]) => [`refs/heads/${name}`, { ref: `refs/heads/${name}`, object: { sha } }])),
  };
  const json = (status, body) => new Response(body === null ? '' : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const fetchImpl = async (url, init = {}) => {
    const method = init.method || 'GET';
    const path = url.replace('https://mock.local', '');
    calls.push({ method, path, body: init.body ? JSON.parse(init.body) : null, headers: init.headers });
    if (method === 'GET' && path === '/repos/me/proj') {
      return json(200, { name: 'proj', owner: { login: 'me' }, default_branch: defaultBranch, permissions: { push: true }, html_url: 'https://github.com/me/proj', size: 1 });
    }
    let m;
    if (method === 'GET' && (m = path.match(/^\/repos\/me\/proj\/git\/ref\/heads\/(.+)$/))) {
      const ref = `refs/heads/${decodeURIComponent(m[1])}`;
      return state.refs.has(ref) ? json(200, state.refs.get(ref)) : json(404, { message: 'Not Found' });
    }
    if (method === 'POST' && path === '/repos/me/proj/git/refs') {
      const { ref, sha } = JSON.parse(init.body);
      if (state.refs.has(ref)) return json(422, { message: 'Reference already exists' });
      state.refs.set(ref, { ref, object: { sha } });
      return json(201, state.refs.get(ref));
    }
    if (method === 'GET' && (m = path.match(/^\/repos\/me\/proj\/git\/commits\/(.+)$/))) {
      const c = state.commits.get(m[1]);
      return c ? json(200, c) : json(404, { message: 'Not Found' });
    }
    if (method === 'POST' && path === '/repos/me/proj/git/blobs') {
      const { content, encoding } = JSON.parse(init.body);
      assert.equal(encoding, 'base64');
      const sha = `blob${state.blobs.size + 1}`;
      state.blobs.set(sha, Buffer.from(content, 'base64').toString('utf8'));
      return json(201, { sha });
    }
    if (method === 'POST' && path === '/repos/me/proj/git/trees') {
      const body = JSON.parse(init.body);
      const sha = `tree${state.treesMap.size + 1}`;
      state.treesMap.set(sha, { base: body.base_tree || null, tree: body.tree });
      return json(201, { sha });
    }
    if (method === 'POST' && path === '/repos/me/proj/git/commits') {
      const body = JSON.parse(init.body);
      const sha = `commit${state.commits.size}`;
      state.commits.set(sha, { sha, tree: { sha: body.tree }, parents: body.parents, message: body.message });
      return json(201, { sha });
    }
    if (method === 'PATCH' && (m = path.match(/^\/repos\/me\/proj\/git\/refs\/heads\/(.+)$/))) {
      if (failPatch422) return json(422, { message: 'Update is not a fast forward' });
      const ref = `refs/heads/${decodeURIComponent(m[1])}`;
      const { sha } = JSON.parse(init.body);
      state.refs.set(ref, { ref, object: { sha } });
      return json(200, state.refs.get(ref));
    }
    return json(404, { message: 'Not Found' });
  };
  return { calls, state, fetchImpl };
}

test('GitHubClient connect and pushFiles commits through the Git Data API', async () => {
  const fake = fakeGitHub();
  const client = new GitHubClient({ token: 'tok_test', owner: 'me', repo: 'proj', apiBase: 'https://mock.local' });
  const origFetch = globalThis.fetch;
  globalThis.fetch = fake.fetchImpl;
  try {
    const info = await client.connect();
    assert.equal(info.defaultBranch, 'main');
    assert.equal(info.private, false);
    const result = await client.pushFiles({
      branch: 'main',
      message: 'Update from PyForge',
      files: [{ path: 'docs/a.txt', content: 'hello' }, { path: 'b.txt', content: 'π' }],
    });
    assert.equal(result.files, 2);
    assert.equal(result.branch, 'main');
    assert.equal(result.createdBranch, false);
    assert.ok(result.commitSha);
    assert.equal(result.commitUrl, 'https://github.com/me/proj/commit/' + result.commitSha);
    const treeCall = fake.calls.find((c) => c.method === 'POST' && c.path.endsWith('/git/trees'));
    assert.equal(treeCall.body.base_tree, 'tree0');
    assert.equal(treeCall.body.tree.length, 2);
    const commitCall = fake.calls.find((c) => c.method === 'POST' && c.path.endsWith('/git/commits'));
    assert.deepEqual(commitCall.body.parents, ['commit0']);
    const patch = fake.calls.find((c) => c.method === 'PATCH');
    assert.equal(patch.path, '/repos/me/proj/git/refs/heads/main');
    // token is only in the Authorization header
    assert.ok(fake.calls.every((c) => c.headers.Authorization === 'Bearer tok_test'));
    assert.ok(fake.calls.every((c) => !JSON.stringify(c).includes('tok_test') || c.headers.Authorization === 'Bearer tok_test'));
    const blobTexts = [...fake.state.blobs.values()];
    assert.ok(blobTexts.includes('hello'));
    assert.ok(blobTexts.includes('π'));
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('GitHubClient creates a missing branch from the default branch', async () => {
  const fake = fakeGitHub();
  const client = new GitHubClient({ token: 'tok', owner: 'me', repo: 'proj', apiBase: 'https://mock.local' });
  const origFetch = globalThis.fetch;
  globalThis.fetch = fake.fetchImpl;
  try {
    await client.connect();
    const result = await client.pushFiles({ branch: 'feature/site', message: 'push', files: [{ path: 'index.html', content: '<h1>hi</h1>' }] });
    assert.equal(result.createdBranch, true);
    const createRef = fake.calls.find((c) => c.method === 'POST' && c.path === '/repos/me/proj/git/refs');
    assert.equal(createRef.body.ref, 'refs/heads/feature/site');
    assert.equal(createRef.body.sha, 'commit0');
    assert.ok(fake.state.refs.has('refs/heads/feature/site'));
    const encodedRef = fake.calls.find((c) => c.method === 'GET' && c.path.includes('/ref/heads/feature'));
    assert.ok(encodedRef.path.endsWith('/ref/heads/feature/site'));
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('GitHubClient maps errors to readable messages without leaking the token', async () => {
  const fake = fakeGitHub({ failPatch422: true });
  const client = new GitHubClient({ token: 'tok_secret', owner: 'me', repo: 'proj', apiBase: 'https://mock.local' });
  const origFetch = globalThis.fetch;
  globalThis.fetch = fake.fetchImpl;
  try {
    const okClient = new GitHubClient({ token: 'tok_secret', owner: 'me', repo: 'proj', apiBase: 'https://mock.local' });
    await okClient.connect();
    await assert.rejects(
      () => okClient.pushFiles({ branch: 'main', message: 'm tok_secret', files: [{ path: 'a.txt', content: 'a' }] }),
      (err) => /branch moved/.test(err.message) && !err.message.includes('tok_secret'),
    );
  } finally {
    globalThis.fetch = origFetch;
  }
  const origFetch2 = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ message: 'Bad credentials' }), { status: 401 });
  try {
    const bad = new GitHubClient({ token: 'tok_secret', owner: 'me', repo: 'proj', apiBase: 'https://mock.local' });
    await assert.rejects(() => bad.connect(), (err) => /401/.test(err.message) && /token/i.test(err.message));
  } finally {
    globalThis.fetch = origFetch2;
  }
});

// ---- backup ---------------------------------------------------------------

test('workspace zip entries round-trip through workspaceFromZipEntries', async () => {
  const { ws } = sampleWorkspace();
  const entries = workspaceToZipEntries(ws.root, { pythonVersion: '3.13.2' });
  const paths = entries.map((e) => e.path).sort();
  assert.deepEqual(paths, ['.env', 'Analysis.ipynb', 'data/sample.csv', 'node_modules/lib.js']);
  const zipBytes = await createZip(entries);
  const unzipped = await readZip(zipBytes);
  const { items, skipped } = workspaceFromZipEntries(unzipped);
  assert.equal(skipped.length, 0);
  assert.equal(items.length, 4);
  const nbItem = items.find((i) => i.path === 'Analysis.ipynb');
  assert.equal(nbItem.type, 'notebook');
  assert.equal(nbItem.notebook.cells[0].source, 'print(1)');
  const csvItem = items.find((i) => i.path === 'data/sample.csv');
  assert.equal(csvItem.type, 'file');
  assert.equal(csvItem.content, 'a,b\n1,2\n');
});

test('workspaceFromZipEntries skips binary and invalid notebooks', () => {
  const { items, skipped } = workspaceFromZipEntries([
    { path: 'bin.dat', data: new Uint8Array([1, 0, 2]) },
    { path: 'bad.ipynb', data: new TextEncoder().encode('{not json') },
    { path: 'ok.txt', data: new TextEncoder().encode('fine') },
  ]);
  assert.equal(items.length, 1);
  assert.equal(items[0].path, 'ok.txt');
  assert.equal(skipped.length, 2);
});

// ---- live server helpers --------------------------------------------------

test('live scope and file URLs encode segments', () => {
  assert.equal(liveScopeUrl('https://example.com/app/index.html'), 'https://example.com/app/__live__/');
  const scope = 'https://example.com/app/__live__/';
  assert.equal(liveFileUrl('my site/index.html', scope), 'https://example.com/app/__live__/my%20site/index.html');
  assert.equal(contentTypeFor('a/b.js'), 'text/javascript; charset=utf-8');
  assert.equal(contentTypeFor('x.unknown'), 'application/octet-stream');
  assert.equal(resolveRelative('site/index.html', '../styles/main.css'), 'styles/main.css');
  assert.equal(resolveRelative('index.html', 'https://cdn.example/x.js'), null);
  assert.equal(findDefaultEntry({ 'a.html': '', 'site/index.html': '' }), 'site/index.html');
  assert.equal(findDefaultEntry({ 'index.html': '', 'b.html': '' }), 'index.html');
});

test('snippets list is well-formed', () => {
  assert.ok(SNIPPETS.length >= 10);
  const ids = new Set();
  for (const s of SNIPPETS) {
    assert.ok(s.id && s.title && s.category && s.description && s.code);
    assert.ok(!ids.has(s.id));
    ids.add(s.id);
  }
});

test('config adds github apiBase', () => {
  assert.equal(CONFIG.github.apiBase, 'https://api.github.com');
});
