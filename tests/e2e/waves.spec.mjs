import { test, expect } from '@playwright/test';
import { URL, watchErrors, boot, makeNotebook, runCellById, expectNoErrors } from './helpers.mjs';

test.describe.configure({ mode: 'serial' });

let context;
let page;
const errors = [];

test.beforeAll(async ({ browser }) => {
  context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  page = await context.newPage();
  watchErrors(page, 'p1', errors);
  await boot(page);
});

test.afterAll(async () => {
  await context?.close();
});

test('debugger: pause, step, continue', async () => {
  const { cellIds } = await makeNotebook(page, 'debug.ipynb', [
    { type: 'markdown', source: '# Debug me' },
    { source: 'x = 1\ny = 2\nz = x + y\nprint("z is", z)\nz' },
  ]);
  await page.locator('.cell-code').first().click();
  await page.click('#btn-debug-run');
  await page.waitForFunction(() => {
    const loc = document.querySelector('#debug-location')?.textContent || '';
    return /<cell 2>:\d+/.test(loc) && !document.querySelector('#btn-debug-step')?.disabled;
  }, null, { timeout: 30000 });
  const firstLoc = await page.locator('#debug-location').innerText();
  expect(await page.locator('#debug-bar').isVisible()).toBe(true);
  await page.click('#btn-debug-step');
  await page.waitForFunction((prev) => (document.querySelector('#debug-location')?.textContent || '') !== prev, firstLoc, { timeout: 15000 });
  const secondLoc = await page.locator('#debug-location').innerText();
  const locals = await page.locator('#debug-locals').innerText();
  await page.click('#btn-debug-continue');
  await page.waitForFunction(() => {
    const c = document.querySelector('.cell-code');
    return c && !c.classList.contains('running');
  }, null, { timeout: 20000 });
  const outText = await page.evaluate(() => {
    const nb = window.PyForge.state.workspace.root.children.find((c) => c.name === 'debug.ipynb');
    return JSON.stringify(nb.cells[1].outputs);
  });
  expect(secondLoc).not.toBe(firstLoc);
  expect(locals).toMatch(/x/);
  expect(locals).toMatch(/1/);
  expect(outText).toContain('z is 3');
  expect(cellIds.length).toBe(2);
});

test('debugger: stop raises KeyboardInterrupt', async () => {
  await makeNotebook(page, 'debug-stop.ipynb', [
    { source: 'total = 0\nfor i in range(50):\n    total += i\nprint("done", total)' },
  ]);
  await page.locator('.cell-code').first().click();
  await page.click('#btn-debug-run');
  await page.waitForFunction(() => /:\d+/.test(document.querySelector('#debug-location')?.textContent || '') && !document.querySelector('#btn-debug-step')?.disabled, null, { timeout: 30000 });
  await page.click('#btn-debug-stop');
  await page.waitForFunction(() => {
    const c = document.querySelector('.cell-code');
    return c && !c.classList.contains('running');
  }, null, { timeout: 20000 });
  const outs = await page.evaluate(() => {
    const nb = window.PyForge.state.workspace.root.children.find((c) => c.name === 'debug-stop.ipynb');
    return nb.cells[0].outputs;
  });
  const err = outs.find((o) => o.output_type === 'error');
  expect(err).toBeTruthy();
  expect(err.ename).toBe('KeyboardInterrupt');
});

test('test runner: discovers and reports pass + fail', async () => {
  await page.evaluate(() => {
    const a = window.PyForge.actions;
    a.upsertWorkspaceFile('mathlib.py', 'def add(a, b):\n    return a + b\n', { asNotebook: false });
    a.upsertWorkspaceFile('test_mathlib.py', [
      'import unittest',
      'from mathlib import add',
      '',
      'class TestMath(unittest.TestCase):',
      '    def test_add(self):',
      '        self.assertEqual(add(1, 1), 2)',
      '',
      '    def test_fail(self):',
      '        self.assertEqual(add(2, 2), 5)',
      '',
    ].join('\n'), { asNotebook: false });
    a.refreshWorkspaceViews();
  });
  await page.click('#btn-tests');
  await page.waitForSelector('#modal-tests:not(.hidden)');
  await page.click('#btn-tests-run');
  await page.waitForFunction(() => {
    const t = document.querySelector('#tests-status')?.textContent || '';
    return t && !/Running unittest/.test(t);
  }, null, { timeout: 60000 });
  const status = await page.locator('#tests-status').innerText();
  const rows = await page.locator('#tests-results .test-row').count();
  const failedRow = page.locator('#tests-results .test-row.status-failed');
  const failCount = await failedRow.count();
  const failMsg = failCount ? await failedRow.first().innerText() : '';
  await page.click('[data-close-modal="modal-tests"]');
  expect(rows).toBe(2);
  expect(failCount).toBe(1);
  expect(status).toMatch(/1\/2 passed/);
  expect(failMsg).toContain('AssertionError');
});

test('assistant: BYOK request, code block insert, key not persisted', async () => {
  await makeNotebook(page, 'assistant.ipynb', [{ source: 'x = 1' }]);
  let seenReq = null;
  await page.route('**/mock/v1/chat/completions', async (route) => {
    const req = route.request();
    seenReq = { method: req.method(), auth: req.headers().authorization || '', body: JSON.parse(req.postData() || '{}') };
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        choices: [{ message: { content: 'Here you go:\n```python\nprint("from assistant")\n```' } }],
        usage: { total_tokens: 17 },
      }),
    });
  });
  await page.click('#btn-assistant');
  await page.waitForSelector('#modal-assistant:not(.hidden)');
  await page.fill('#assistant-base', `${URL}mock/v1`);
  await page.fill('#assistant-model', 'test-model');
  await page.fill('#assistant-key', 'sk-e2e-secret');
  await page.fill('#assistant-prompt', 'Print a greeting');
  await page.click('#btn-assistant-ask');
  await page.waitForSelector('.assistant-code button[data-insert-msg]', { timeout: 15000 });
  const before = await page.evaluate(() => window.PyForge.state.workspace.root.children.find((c) => c.name === 'assistant.ipynb').cells.length);
  const status = await page.locator('#assistant-status').innerText();
  await page.click('.assistant-code button[data-insert-msg]');
  await page.waitForTimeout(300);
  const after = await page.evaluate(() => {
    const nb = window.PyForge.state.workspace.root.children.find((c) => c.name === 'assistant.ipynb');
    return { count: nb.cells.length, last: nb.cells[nb.cells.length - 1] };
  });
  const stored = await page.evaluate(() => ({
    local: localStorage.getItem('pyforge.assistant.v1'),
    session: sessionStorage.getItem('pyforge.assistant.v1'),
    bodyText: document.body.innerText.includes('sk-e2e-secret'),
  }));
  await page.click('[data-close-modal="modal-assistant"]');
  await page.unroute('**/mock/v1/chat/completions');
  expect(seenReq?.auth).toBe('Bearer sk-e2e-secret');
  expect(seenReq.body.model).toBe('test-model');
  expect(seenReq.body.messages.some((m) => m.role === 'user' && /Print a greeting/.test(m.content))).toBe(true);
  expect(status).toContain('17 tokens');
  expect(after.count).toBe(before + 1);
  expect(after.last.language).toBe('python');
  expect(after.last.source).toContain('from assistant');
  expect(stored.local).toBeNull();
  expect(stored.session).toContain('sk-e2e-secret');
  expect(stored.bodyText).toBe(false);
});

test('packages modal: cache stats + history + clear cache', async () => {
  await page.evaluate(async () => {
    const cache = await caches.open('pyforge-wheels-1');
    await cache.put(new Request(`${location.origin}/vendor/pyodide/v0.29.5/full/pyodide-lock.json`), new Response('{}', { headers: { 'content-type': 'application/json' } }));
  });
  await page.click('#btn-packages');
  await page.waitForSelector('#modal-packages:not(.hidden)');
  await page.waitForFunction(() => /Offline wheel cache:/.test(document.querySelector('#pkg-cache-stats')?.textContent || ''), null, { timeout: 10000 });
  const statsBefore = await page.locator('#pkg-cache-stats').innerText();
  await page.evaluate(() => window.PyForge.actions.handlePackagesChanged(['requests==2.32.3']));
  await page.waitForSelector('#pkg-history .pkg-history-row');
  const hist = await page.locator('#pkg-history').innerText();
  await page.click('#btn-pkg-clear-cache');
  await page.waitForTimeout(500);
  const statsAfter = await page.locator('#pkg-cache-stats').innerText();
  const cleared = await page.evaluate(() => caches.has('pyforge-wheels-1'));
  await page.click('[data-close-modal="modal-packages"]');
  expect(hist).toContain('requests==2.32.3');
  expect(statsBefore).toContain('1 file');
  expect(statsAfter).toContain('0 files');
  expect(cleared).toBe(false);
});

test("what's new modal + update toast", async () => {
  await page.evaluate(() => window.PyForge.actions.showUpdateToast({}));
  await page.waitForSelector('.toast-update');
  const toastText = await page.locator('.toast-update').innerText();
  await page.click('.toast-update [data-update-action="whatsnew"]');
  await page.waitForSelector('#modal-whatsnew:not(.hidden)');
  const entries = await page.locator('#modal-whatsnew .whatsnew-entry').count();
  const seen = await page.evaluate(() => localStorage.getItem('pyforge.seenVersion'));
  await page.click('[data-close-modal="modal-whatsnew"]');
  expect(entries).toBeGreaterThanOrEqual(1);
  expect(toastText).toMatch(/new version/i);
  expect(seen).toBe('1.2.0');
});

test('github pull: compare, diff, apply via confirm', async () => {
  await page.evaluate(() => {
    const remote = {
      'hello.py': 'print("remote hello")\n',
      'remote_new.txt': 'new from remote\n',
      'data/sample.csv': 'a,b\n1,2\n',
    };
    window.PyForge.state.gh.client = {
      async fetchRepoFiles(opts) {
        window.__pullOpts = opts;
        return { branch: 'main', commitSha: 'abc1234deadbeef', treeSha: 'tree1', files: remote, skipped: [] };
      },
    };
    window.PyForge.state.gh.info = { owner: 'test', repo: 'repo', defaultBranch: 'main' };
  });
  await page.evaluate(() => { window.__pullComparePromise = window.PyForge.actions.ghPullCompare(); });
  await page.waitForFunction(() => document.querySelectorAll('#gh-pull-list .gh-pull-item').length > 0, null, { timeout: 10000 });
  await page.evaluate(() => window.__pullComparePromise);
  const rows = await page.locator('#gh-pull-list .gh-pull-item').count();
  const badges = await page.locator('#gh-pull-list .gh-pull-badge').allInnerTexts();
  const diffLines = await page.locator('#gh-pull-diff .diff-line').count();
  const hasAdd = await page.locator('#gh-pull-diff .diff-add').count();
  expect(rows).toBeGreaterThanOrEqual(3);
  expect(badges).toContain('modified');
  expect(badges).toContain('added');
  expect(diffLines).toBeGreaterThan(0);
  expect(hasAdd).toBeGreaterThan(0);
  expect(await page.locator('#btn-gh-pull-apply').isDisabled()).toBe(false);
  await page.evaluate(() => { window.__pullApplyPromise = window.PyForge.actions.ghPullApply(); });
  await page.waitForSelector('#modal-dialog:not(.hidden)');
  const dialogText = await page.locator('#modal-dialog').innerText();
  expect(dialogText).toContain('Overwrite');
  await page.click('#dialog-confirm');
  await page.evaluate(() => window.__pullApplyPromise);
  await page.waitForTimeout(300);
  const after = await page.evaluate(() => {
    const find = (node, out = []) => {
      if (node.type === 'file') out.push(node);
      for (const c of node.children || []) find(c, out);
      return out;
    };
    const files = find(window.PyForge.state.workspace.root);
    return { hello: files.find((f) => f.name === 'hello.py')?.content, hasRemoteNew: !!files.find((f) => f.name === 'remote_new.txt') };
  });
  expect(after.hello).toBe('print("remote hello")\n');
  expect(after.hasRemoteNew).toBe(true);
});

test('folder sync: pushes workspace, pulls disk, resolves conflicts', async () => {
  await page.evaluate(() => {
    const a = window.PyForge.actions;
    for (const p of ['hello.py', 'notes.txt', 'data/sample.csv', 'shared.txt']) {
      a.upsertWorkspaceFile(p, `ws ${p}\n`, { asNotebook: false });
    }
    a.refreshWorkspaceViews();
  });
  await page.evaluate(() => {
    const tree = {
      'disk_only.txt': 'from disk\n',
      'shared.txt': 'disk version\n',
      'sub': { 'nested.txt': 'nested disk\n' },
    };
    const makeFile = (name, parent) => ({
      kind: 'file',
      name,
      async getFile() {
        const text = parent[name];
        return { size: new Blob([text]).size, text: async () => text };
      },
      async createWritable() {
        let buf = '';
        return { async write(chunk) { buf += String(chunk); }, async close() { parent[name] = buf; } };
      },
    });
    const makeDir = (name, node) => ({
      kind: 'directory',
      name,
      async queryPermission() { return 'granted'; },
      async requestPermission() { return 'granted'; },
      async *entries() {
        for (const [k, v] of Object.entries(node)) {
          yield [k, typeof v === 'string' ? makeFile(k, node) : makeDir(k, v)];
        }
      },
      async getDirectoryHandle(k, opts = {}) {
        if (!(k in node)) {
          if (opts.create) node[k] = {};
          else throw new DOMException('NotFound', 'NotFoundError');
        }
        return makeDir(k, node[k]);
      },
      async getFileHandle(k, opts = {}) {
        if (!(k in node)) {
          if (opts.create) node[k] = '';
          else throw new DOMException('NotFound', 'NotFoundError');
        }
        return makeFile(k, node);
      },
      async removeEntry(k) { delete node[k]; },
    });
    window.__fakeTree = tree;
    window.showDirectoryPicker = async () => makeDir('sync-test', tree);
  });
  await page.evaluate(() => { window.__syncPromise = window.PyForge.actions.folderSyncFlow(); });
  await page.waitForFunction(() => document.querySelector('#folder-sync-label')?.textContent.includes('sync-test'), null, { timeout: 15000 });
  await page.evaluate(() => window.__syncPromise);
  const result = await page.evaluate(() => {
    const files = [];
    const walk = (node) => {
      if (node.type === 'file') files.push({ name: node.name, content: node.content });
      for (const c of node.children || []) walk(c);
    };
    walk(window.PyForge.state.workspace.root);
    const root = (node, prefix = '', out = {}) => {
      for (const [k, v] of Object.entries(node)) {
        const p = prefix ? `${prefix}/${k}` : k;
        if (typeof v === 'string') out[p] = v; else root(v, p, out);
      }
      return out;
    };
    return {
      disk: root(window.__fakeTree),
      diskOnly: files.find((f) => f.name === 'disk_only.txt')?.content,
      snapshot: JSON.parse(localStorage.getItem('pyforge.folderSync.v1') || '{}'),
      label: document.querySelector('#folder-sync-label')?.textContent,
      toast: [...document.querySelectorAll('.toast')].map((t) => t.innerText).join(' | '),
    };
  });
  expect(result.disk['hello.py']).toBe('ws hello.py\n');
  expect(result.disk['data/sample.csv']).toBe('ws data/sample.csv\n');
  expect(result.disk['shared.txt']).toBe('ws shared.txt\n');
  expect(result.disk['sub/nested.txt']).toBe('nested disk\n');
  expect(result.diskOnly).toBe('from disk\n');
  expect(result.snapshot.name).toBe('sync-test');
  expect(Object.keys(result.snapshot.snapshot || {}).length).toBeGreaterThanOrEqual(4);
  expect(result.label).toContain('sync-test');
  expect(result.toast).toContain('Folder sync');
});

test('widgets: standalone slider + interact group update', async () => {
  const { cellIds } = await makeNotebook(page, 'widgets.ipynb', [
    { source: 'import ipywidgets as widgets\ns = widgets.IntSlider(value=3, min=0, max=10, description="Pick")\ns' },
    { source: 'import ipywidgets as widgets\ndef show(n):\n    print("n is", n)\nwidgets.interact(show, n=widgets.IntSlider(value=2, min=1, max=5))' },
  ]);
  const r1 = await runCellById(page, cellIds[0]);
  const cell0 = page.locator('.cell-code').nth(0);
  const cell1 = page.locator('.cell-code').nth(1);
  await cell0.locator('.widget-slider').waitFor({ timeout: 15000 });
  const before0 = await cell0.locator('.widget-value-readout').innerText();
  await cell0.locator('.widget-slider').evaluate((el) => {
    el.value = '7';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForTimeout(400);
  const after0 = await cell0.locator('.widget-value-readout').innerText();

  const r2 = await runCellById(page, cellIds[1]);
  await cell1.locator('.widget-group .widget-slider').waitFor({ timeout: 15000 });
  const out = cell1.locator('.pf-widget-out');
  const beforeOut = await out.innerText();
  await cell1.locator('.widget-group .widget-slider').evaluate((el) => {
    el.value = '4';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForFunction(() => {
    const cells = [...document.querySelectorAll('.cell-code')];
    const c = cells[cells.length - 1];
    return c && /n is 4/.test(c.innerText);
  }, null, { timeout: 15000 });
  const afterOut = await out.innerText();
  expect(r1.ok).toBe(true);
  expect(before0).toBe('3');
  expect(after0).toBe('7');
  expect(r2.ok).toBe(true);
  expect(beforeOut).toContain('n is 2');
  expect(afterOut).toContain('n is 4');
});

test('plotly + SVG outputs render', async () => {
  const { cellIds } = await makeNotebook(page, 'viz.ipynb', [
    { source: 'import plotly.graph_objects as go\nfig = go.Figure(data=[go.Bar(x=["a", "b", "c"], y=[2, 3, 1])], layout={"title": "E2E bars"})\nfig' },
    { source: 'from IPython.display import SVG\nSVG(\'<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40"><rect width="120" height="40" fill="teal"/></svg>\')' },
  ]);
  const r1 = await runCellById(page, cellIds[0]);
  await page.waitForSelector('.output-plotly[data-plotly-ready="true"] .js-plotly-plot', { timeout: 45000 });
  const plotCount = await page.locator('.output-plotly .js-plotly-plot').count();
  const r2 = await runCellById(page, cellIds[1]);
  await page.waitForSelector('.output-svg svg rect', { timeout: 10000 });
  const svgRect = await page.locator('.output-svg svg rect').count();
  const svgFill = await page.locator('.output-svg svg rect').first().getAttribute('fill');
  expect(r1.ok).toBe(true);
  expect(r2.ok).toBe(true);
  expect(plotCount).toBeGreaterThanOrEqual(1);
  expect(svgRect).toBeGreaterThanOrEqual(1);
  expect(svgFill).toBe('teal');
});

test('per-notebook kernels: isolation + restart clears only that notebook', async () => {
  const k1 = await makeNotebook(page, 'k1.ipynb', [{ source: 'secret = 123' }, { source: 'secret' }]);
  const k2 = await makeNotebook(page, 'k2.ipynb', [{ source: 'try:\n    print("seen", secret)\nexcept NameError:\n    print("missing")' }]);
  const k1Set = await runCellById(page, k1.cellIds[0]);
  const k1Run = await runCellById(page, k1.cellIds[1]);
  await page.evaluate((id) => window.PyForge.actions.openNode(id), k1.id);
  await page.waitForSelector('.cell-code .monaco-editor');
  const k2Run = await runCellById(page, k2.cellIds[0]);
  await page.evaluate((id) => window.PyForge.actions.openNode(id), k1.id);
  await page.waitForSelector('.cell-code .monaco-editor');
  const chipK1 = await page.locator('#kernel-chip').innerText();
  await page.click('#btn-kernel-restart');
  await page.waitForTimeout(800);
  const k1Cleared = await runCellById(page, k1.cellIds[1]);
  await page.evaluate((id) => window.PyForge.actions.openNode(id), k2.id);
  await page.waitForSelector('.cell-code .monaco-editor');
  const chipK2 = await page.locator('#kernel-chip').innerText();
  expect(k1Set.ok).toBe(true);
  expect(k1Run.text).toContain('123');
  expect(k2Run.text).toContain('missing');
  expect(chipK1).not.toBe(chipK2);
  expect(k1Cleared.ok).toBe(false);
  expect(k1Cleared.text).toContain('NameError');
});

test('collaboration: presence across tabs + live cell edit', async () => {
  const col = await makeNotebook(page, 'collab.ipynb', [{ source: 'message = "hello"' }]);
  await page.waitForTimeout(1200);
  const page2 = await context.newPage();
  watchErrors(page2, 'p2', errors);
  await boot(page2);
  await page2.evaluate((id) => {
    window.PyForge.actions.openNode(id);
    const nb = window.PyForge.state.workspace.root.children.find((c) => c.name === 'collab.ipynb');
    window.__collabCellId = nb.cells[0].id;
  }, col.id);
  await page2.waitForSelector('.cell-code .monaco-editor');
  await page.evaluate((id) => window.PyForge.actions.openNode(id), col.id);
  await page.waitForSelector('.cell-code .monaco-editor');
  await page.waitForFunction(() => document.querySelectorAll('#presence-list .presence-chip').length >= 2, null, { timeout: 10000 });
  const chips1 = await page.locator('#presence-list .presence-chip').allInnerTexts();
  expect(await page.locator('#presence-bar').isVisible()).toBe(true);
  await page.evaluate((cid) => window.PyForge.actions.applyCellSource(cid, 'message = "from tab 1"'), col.cellIds[0]);
  await page2.waitForFunction(() => {
    const nb = window.PyForge.state.workspace.root.children.find((c) => c.name === 'collab.ipynb');
    return nb && nb.cells[0].source === 'message = "from tab 1"';
  }, null, { timeout: 8000 });
  const p2State = await page2.evaluate((cid) => {
    const cell = document.querySelector(`.cell[data-cell-id="${cid}"]`);
    return { source: window.PyForge.state.workspace.root.children.find((c) => c.name === 'collab.ipynb').cells[0].source, remote: cell ? cell.classList.contains('remote-edit') : false };
  }, col.cellIds[0]);
  const chips2 = await page2.locator('#presence-list .presence-chip').allInnerTexts();
  await page2.close();
  expect(chips1.length).toBeGreaterThanOrEqual(2);
  expect(chips2.length).toBeGreaterThanOrEqual(2);
  expect(p2State.source).toBe('message = "from tab 1"');
});

test('no console or page errors', async () => {
  await expectNoErrors(errors);
});
