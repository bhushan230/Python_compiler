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

test('boots to Ready, cross-origin isolated, version 1.2.0', async () => {
  const info = await page.evaluate(() => ({
    version: window.PyForge.version,
    isolated: window.crossOriginIsolated,
    status: document.querySelector('#status-text')?.textContent,
    cells: document.querySelectorAll('.cell').length,
    treeRows: document.querySelectorAll('.tree-row').length,
  }));
  expect(info.status).toBe('Ready');
  expect(info.version).toBe('1.2.0');
  expect(info.isolated).toBe(true);
  expect(info.cells).toBeGreaterThan(0);
  expect(info.treeRows).toBeGreaterThan(0);
});

test('streams stdout/stderr from a Python cell', async () => {
  const { cellIds } = await makeNotebook(page, 'smoke-stream.ipynb', [
    { source: 'import sys\nprint("hello stdout")\nprint("hello stderr", file=sys.stderr)\nanswer = 41\nanswer + 1' },
  ]);
  const res = await runCellById(page, cellIds[0]);
  expect(res.ok).toBe(true);
  expect(res.text).toContain('hello stdout');
  expect(res.text).toContain('hello stderr');
  expect(res.text).toContain('42');
});

test('JavaScript and SQL cells run', async () => {
  const { cellIds } = await makeNotebook(page, 'smoke-lang.ipynb', [
    { source: 'console.log("js says hi");\n6 * 7', language: 'javascript' },
    { source: 'SELECT 1 AS n, \'ok\' AS label', language: 'sql' },
  ]);
  await page.evaluate((ids) => {
    const nb = window.PyForge.state.workspace.root.children.find((c) => c.name === 'smoke-lang.ipynb');
    nb.cells[0].language = 'javascript';
    nb.cells[1].language = 'sql';
    window.PyForge.actions.refreshWorkspaceViews();
    window.PyForge.actions.openNode(nb.id);
  }, cellIds);
  await page.waitForSelector('.cell-code .monaco-editor');
  const js = await runCellById(page, cellIds[0]);
  const sql = await runCellById(page, cellIds[1]);
  expect(js.ok).toBe(true);
  expect(js.text).toContain('js says hi');
  expect(js.text).toContain('42');
  expect(sql.ok).toBe(true);
  expect(sql.text).toContain('Loaded tables: sample');
  expect(sql.text).toContain('n\tlabel');
  expect(sql.text).toContain('1\tok');
});

test('editable dataframe grid writes CSV back to the workspace', async () => {
  await page.evaluate(() => {
    const a = window.PyForge.actions;
    const r = a.upsertWorkspaceFile('grid.csv', 'species,sepal_length\nsetosa,5.1\nsetosa,4.9\n', { asNotebook: false });
    a.refreshWorkspaceViews();
    a.openNode(r.node.id);
  });
  await page.waitForSelector('#file-view:not(.hidden)');
  await page.click('#btn-csv-toggle');
  await page.waitForSelector('.editable-grid');
  const firstCell = page.locator('.editable-grid .grid-cell').first();
  const before = await firstCell.innerText();
  await firstCell.click();
  await page.keyboard.press('Control+A');
  await page.keyboard.type('EDITED');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  const after = await page.evaluate(() => {
    const find = (node, out = []) => {
      if (node.type === 'file' && node.name === 'grid.csv') out.push(node);
      for (const c of node.children || []) find(c, out);
      return out;
    };
    return find(window.PyForge.state.workspace.root)[0]?.content;
  });
  expect(before).toBe('setosa');
  expect(after).toContain('EDITED,5.1');
});

test('outline, find/replace, multi-select and drag reorder', async () => {
  const { cellIds } = await makeNotebook(page, 'smoke-tools.ipynb', [
    { type: 'markdown', source: '# E2E Heading\nSome intro text.' },
    { source: 'import sys\nprint("hello stdout")\nprint("hello stderr", file=sys.stderr)\nanswer = 41\nanswer + 1' },
    { source: 'answer * 2' },
  ]);
  await page.click('#btn-outline');
  await page.waitForSelector('#outline-panel:not(.hidden)');
  const outlineItems = await page.locator('.outline-item').count();
  expect(outlineItems).toBeGreaterThanOrEqual(2);
  await page.click('#btn-outline-close');

  await page.click('#btn-find');
  await page.fill('#find-input', 'answer');
  await page.fill('#replace-input', 'total');
  await page.click('#btn-replace-all');
  await page.waitForTimeout(300);
  const sources = await page.evaluate(() => {
    const nb = window.PyForge.state.workspace.root.children.find((c) => c.name === 'smoke-tools.ipynb');
    return nb.cells.map((c) => c.source);
  });
  expect(sources[1]).toContain('total = 41');
  expect(sources[2]).toContain('total * 2');
  await page.click('#btn-find-close');

  const boxes = page.locator('.cell-code .cell-select');
  await boxes.nth(0).check();
  await boxes.nth(1).check();
  await page.waitForSelector('#multi-actions:not(.hidden)');
  const selectedText = await page.locator('#multi-count').innerText();
  expect(selectedText).toContain('2 cells selected');
  await page.click('#btn-multi-clear');

  const before = await page.evaluate(() => window.PyForge.state.workspace.root.children.find((c) => c.name === 'smoke-tools.ipynb').cells.map((c) => c.source.slice(0, 12)));
  await page.evaluate(() => {
    const cells = [...document.querySelectorAll('.cell')];
    const src = cells[2];
    const dst = cells[1];
    const dt = new DataTransfer();
    src.querySelector('.cell-drag').dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
    dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
    dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    src.querySelector('.cell-drag').dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
  });
  await page.waitForTimeout(300);
  const after = await page.evaluate(() => window.PyForge.state.workspace.root.children.find((c) => c.name === 'smoke-tools.ipynb').cells.map((c) => c.source.slice(0, 12)));
  expect(after).not.toEqual(before);
});

test('no console or page errors', async () => {
  await expectNoErrors(errors);
});
