import { expect } from '@playwright/test';

export const URL = process.env.PF_URL || 'http://127.0.0.1:8090/';

export function watchErrors(page, tag, errors) {
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`${tag} console: ${msg.text()}`);
  });
  page.on('pageerror', (err) => errors.push(`${tag} pageerror: ${err.message}`));
}

export async function boot(page) {
  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#status-text')?.textContent === 'Ready', null, { timeout: 120000 });
}

export function nbJson(cells) {
  return JSON.stringify({
    cells: cells.map((c) => ({
      cell_type: c.type || 'code',
      metadata: {},
      source: c.source,
      ...(c.type === 'markdown' ? {} : { outputs: [], execution_count: null }),
    })),
    metadata: {},
    nbformat: 4,
    nbformat_minor: 5,
  });
}

export async function makeNotebook(page, name, cells) {
  const res = await page.evaluate(({ name, json }) => {
    const r = window.PyForge.actions.upsertWorkspaceFile(name, json, { asNotebook: true });
    window.PyForge.actions.refreshWorkspaceViews();
    window.PyForge.actions.openNode(r.node.id);
    return { id: r.node.id, cellIds: r.node.cells.map((c) => c.id) };
  }, { name, json: nbJson(cells) });
  await page.waitForSelector('.cell-code .monaco-editor');
  return res;
}

export async function runCellById(page, cellId) {
  return page.evaluate(async (id) => {
    const res = await window.PyForge.actions.runCell(id);
    return {
      ok: res?.ok,
      outputs: res?.outputs || [],
      text: (res?.outputs || []).map((o) => (o.output_type === 'error' ? `${o.ename}: ${o.evalue}` : (o.data?.['text/plain'] || o.text || ''))).join('\n'),
    };
  }, cellId);
}

export async function expectNoErrors(errors) {
  expect(errors, `browser errors:\n${errors.join('\n')}`).toEqual([]);
}
