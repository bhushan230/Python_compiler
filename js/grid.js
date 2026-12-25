// Editable CSV grid for the table view. Cells and headers are contenteditable;
// row/column edits write the whole sheet back through tableToCsv so the CSV
// text and the table can never drift apart.

import { tableToCsv } from './csv.js';

function toNumber(value) {
  const raw = String(value == null ? '' : value).trim().replace(/[$€£¥,\s]/g, '');
  if (!raw) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

export function computeColumnStats(values = []) {
  const list = Array.isArray(values) ? values : [];
  const numbers = [];
  const seen = new Set();
  let filled = 0;
  for (const value of list) {
    const text = String(value == null ? '' : value);
    if (text.trim() !== '') {
      filled += 1;
      seen.add(text);
    }
    const n = toNumber(text);
    if (n != null) numbers.push(n);
  }
  if (!numbers.length) {
    return { count: list.length, filled, numericCount: 0, unique: seen.size, min: null, max: null, mean: null, median: null };
  }
  const sorted = numbers.slice().sort((a, b) => a - b);
  const sum = sorted.reduce((acc, n) => acc + n, 0);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return {
    count: list.length,
    filled,
    numericCount: numbers.length,
    unique: seen.size,
    min: sorted[0],
    max: sorted[sorted.length - 1],
    mean: sum / sorted.length,
    median,
  };
}

function formatStat(n) {
  if (n == null) return '—';
  const abs = Math.abs(n);
  if (abs !== 0 && (abs >= 1e6 || abs < 1e-3)) return n.toExponential(2);
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/\.?0+$/, '');
}

export function columnStatsLabel(stats) {
  if (!stats || !stats.numericCount) {
    return stats ? `${stats.filled} filled · ${stats.unique} unique` : '';
  }
  return `min ${formatStat(stats.min)} · max ${formatStat(stats.max)} · mean ${formatStat(stats.mean)} · median ${formatStat(stats.median)}`;
}

export function gridCsv(headers, rows, delimiter = ',') {
  return tableToCsv(headers, rows, delimiter);
}

export function renderEditableGrid(container, headersInput, rowsInput, opts = {}) {
  if (!container) return null;
  const {
    delimiter = ',',
    readOnly = false,
    maxRows = 5000,
    maxCols = 200,
    onChange = null,
    pageSize = 25,
  } = opts;
  const headers = (headersInput || []).map((h) => String(h == null ? '' : h));
  const rows = (rowsInput || []).map((row) => {
    const out = [];
    for (let i = 0; i < headers.length; i += 1) out.push(row && row[i] != null ? String(row[i]) : '');
    return out;
  });
  let page = 0;
  let pageRows = Math.max(1, Math.min(pageSize, rows.length || 1));

  container.innerHTML = '';
  const wrap = document.createElement('div');
  wrap.className = 'editable-grid-wrap';
  const toolbar = document.createElement('div');
  toolbar.className = 'grid-toolbar';
  toolbar.innerHTML = `
    <span class="grid-summary"></span>
    <span class="spacer"></span>
    <button class="btn btn-ghost btn-sm" type="button" data-grid-action="add-row" title="Add a row at the end">+ Row</button>
    <button class="btn btn-ghost btn-sm" type="button" data-grid-action="add-col" title="Add a column at the end">+ Column</button>
  `;
  const table = document.createElement('table');
  table.className = 'pf-data-table editable-grid';
  table.setAttribute('aria-label', 'Editable data grid');
  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  const corner = document.createElement('th');
  corner.className = 'grid-corner';
  corner.textContent = '#';
  headRow.appendChild(corner);
  const headCells = [];
  for (let c = 0; c < headers.length; c += 1) {
    const th = document.createElement('th');
    th.scope = 'col';
    th.className = 'grid-head';
    th.contentEditable = readOnly ? 'false' : 'true';
    th.spellcheck = false;
    th.dataset.col = String(c);
    th.textContent = headers[c];
    th.title = 'Click to rename column';
    headRow.appendChild(th);
    headCells.push(th);
  }
  const actHead = document.createElement('th');
  actHead.className = 'grid-act-head';
  actHead.textContent = '';
  headRow.appendChild(actHead);
  thead.appendChild(headRow);
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  table.appendChild(tbody);
  const tfoot = document.createElement('tfoot');
  const statsRow = document.createElement('tr');
  statsRow.className = 'grid-stats-row';
  const statsCorner = document.createElement('td');
  statsCorner.className = 'grid-stats-label';
  statsCorner.textContent = 'Stats';
  statsRow.appendChild(statsCorner);
  const statsCells = [];
  for (let c = 0; c < headers.length; c += 1) {
    const td = document.createElement('td');
    td.className = 'grid-stat';
    td.dataset.col = String(c);
    statsRow.appendChild(td);
    statsCells.push(td);
  }
  statsRow.appendChild(document.createElement('td'));
  tfoot.appendChild(statsRow);
  table.appendChild(tfoot);

  const pager = document.createElement('div');
  pager.className = 'grid-pager pf-table-pager';
  pager.innerHTML = `
    <button type="button" class="icon-btn sm grid-page-prev" title="Previous page" aria-label="Previous page">‹</button>
    <span class="grid-page-label"></span>
    <button type="button" class="icon-btn sm grid-page-next" title="Next page" aria-label="Next page">›</button>
  `;
  wrap.append(toolbar, table, pager);
  container.appendChild(wrap);

  const summaryEl = toolbar.querySelector('.grid-summary');
  const addRowBtn = toolbar.querySelector('[data-grid-action="add-row"]');
  const addColBtn = toolbar.querySelector('[data-grid-action="add-col"]');
  const prevBtn = pager.querySelector('.grid-page-prev');
  const nextBtn = pager.querySelector('.grid-page-next');
  const pageLabel = pager.querySelector('.grid-page-label');
  if (readOnly) {
    addRowBtn.disabled = true;
    addColBtn.disabled = true;
    addRowBtn.classList.add('hidden');
    addColBtn.classList.add('hidden');
  }

  const emit = () => {
    refreshSummary();
    if (typeof onChange === 'function') onChange(gridCsv(headers, rows, delimiter), { headers, rows });
  };

  const refreshSummary = () => {
    summaryEl.textContent = `${rows.length} row${rows.length === 1 ? '' : 's'} × ${headers.length} column${headers.length === 1 ? '' : 's'}`;
  };

  const refreshStats = () => {
    for (let c = 0; c < statsCells.length; c += 1) {
      const stats = computeColumnStats(rows.map((row) => row[c]));
      statsCells[c].textContent = columnStatsLabel(stats);
      statsCells[c].title = `${stats.numericCount} numeric · ${stats.filled} filled · ${stats.unique} unique`;
    }
  };

  const renderRows = () => {
    tbody.innerHTML = '';
    const pageCount = Math.max(1, Math.ceil(rows.length / pageRows));
    if (page >= pageCount) page = pageCount - 1;
    if (page < 0) page = 0;
    const start = page * pageRows;
    const end = Math.min(rows.length, start + pageRows);
    const frag = document.createDocumentFragment();
    for (let r = start; r < end; r += 1) {
      const tr = document.createElement('tr');
      tr.dataset.row = String(r);
      const idxCell = document.createElement('td');
      idxCell.className = 'grid-row-num';
      idxCell.textContent = String(r + 1);
      tr.appendChild(idxCell);
      for (let c = 0; c < headers.length; c += 1) {
        const td = document.createElement('td');
        td.className = 'grid-cell';
        td.contentEditable = readOnly ? 'false' : 'true';
        td.spellcheck = false;
        td.dataset.row = String(r);
        td.dataset.col = String(c);
        td.textContent = rows[r][c] == null ? '' : rows[r][c];
        tr.appendChild(td);
      }
      const act = document.createElement('td');
      act.className = 'grid-row-act';
      if (!readOnly) {
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'icon-btn sm grid-row-del';
        del.title = 'Delete row';
        del.setAttribute('aria-label', `Delete row ${r + 1}`);
        del.dataset.gridAction = 'del-row';
        del.dataset.row = String(r);
        del.textContent = '×';
        act.appendChild(del);
      }
      tr.appendChild(act);
      frag.appendChild(tr);
    }
    if (!rows.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = headers.length + 2;
      td.className = 'grid-empty';
      td.textContent = 'No rows yet — use + Row to add one.';
      tr.appendChild(td);
      frag.appendChild(tr);
    }
    tbody.appendChild(frag);
    const paginate = rows.length > pageRows;
    pager.classList.toggle('hidden', !paginate);
    pageLabel.textContent = `Rows ${rows.length ? start + 1 : 0}–${end} of ${rows.length} · page ${page + 1} / ${pageCount}`;
    prevBtn.disabled = page <= 0;
    nextBtn.disabled = page >= pageCount - 1;
    refreshSummary();
    refreshStats();
  };

  const onCellInput = (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (target.classList.contains('grid-cell')) {
      const r = Number(target.dataset.row);
      const c = Number(target.dataset.col);
      if (Number.isInteger(r) && Number.isInteger(c) && rows[r]) {
        rows[r][c] = target.textContent;
        const stats = computeColumnStats(rows.map((row) => row[c]));
        if (statsCells[c]) {
          statsCells[c].textContent = columnStatsLabel(stats);
          statsCells[c].title = `${stats.numericCount} numeric · ${stats.filled} filled · ${stats.unique} unique`;
        }
        emit();
      }
    } else if (target.classList.contains('grid-head')) {
      const c = Number(target.dataset.col);
      if (Number.isInteger(c)) {
        headers[c] = target.textContent.trim() || `Column ${c + 1}`;
        emit();
      }
    }
  };

  const onKeydown = (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement) || !target.contentEditable || target.contentEditable === 'false') return;
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      target.blur();
      if (target.classList.contains('grid-cell')) {
        const r = Number(target.dataset.row);
        const c = Number(target.dataset.col);
        const next = tbody.querySelector(`.grid-cell[data-row="${r + 1}"][data-col="${c}"]`);
        if (next) next.focus();
        else if (r + 1 === rows.length && r + 1 === (page + 1) * pageRows && !readOnly) addRow();
      }
    } else if (event.key === 'Escape') {
      event.preventDefault();
      const r = Number(target.dataset.row);
      const c = Number(target.dataset.col);
      if (target.classList.contains('grid-cell') && rows[r]) target.textContent = rows[r][c] || '';
      else if (target.classList.contains('grid-head') && headers[c] != null) target.textContent = headers[c];
      target.blur();
    }
  };

  const onHeadBlur = (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement) || !target.classList.contains('grid-head')) return;
    const c = Number(target.dataset.col);
    const clean = target.textContent.trim() || `Column ${c + 1}`;
    if (target.textContent !== clean) target.textContent = clean;
    headers[c] = clean;
    emit();
  };

  const addRow = () => {
    if (readOnly) return;
    if (rows.length >= maxRows) return;
    rows.push(new Array(headers.length).fill(''));
    page = Math.floor((rows.length - 1) / pageRows);
    renderRows();
    emit();
    const last = tbody.querySelector(`.grid-cell[data-row="${rows.length - 1}"][data-col="0"]`);
    if (last) last.focus();
  };

  const addColumn = () => {
    if (readOnly) return;
    if (headers.length >= maxCols) return;
    headers.push(`Column ${headers.length + 1}`);
    for (const row of rows) row.push('');
    renderGrid();
    emit();
  };

  const deleteRow = (r) => {
    if (readOnly || !Number.isInteger(r) || r < 0 || r >= rows.length) return;
    rows.splice(r, 1);
    renderRows();
    emit();
  };

  const renderGrid = () => {
    // Rebuild header row when columns change.
    while (headRow.children.length > 1) headRow.removeChild(headRow.lastElementChild);
    headCells.length = 0;
    for (let c = 0; c < headers.length; c += 1) {
      const th = document.createElement('th');
      th.scope = 'col';
      th.className = 'grid-head';
      th.contentEditable = readOnly ? 'false' : 'true';
      th.spellcheck = false;
      th.dataset.col = String(c);
      th.textContent = headers[c];
      th.title = 'Click to rename column';
      headRow.appendChild(th);
      headCells.push(th);
    }
    const actHead = document.createElement('th');
    actHead.className = 'grid-act-head';
    headRow.appendChild(actHead);
    while (statsRow.children.length > 1) statsRow.removeChild(statsRow.lastElementChild);
    statsCells.length = 0;
    for (let c = 0; c < headers.length; c += 1) {
      const td = document.createElement('td');
      td.className = 'grid-stat';
      td.dataset.col = String(c);
      statsRow.appendChild(td);
      statsCells.push(td);
    }
    statsRow.appendChild(document.createElement('td'));
    renderRows();
  };

  table.addEventListener('input', onCellInput);
  table.addEventListener('keydown', onKeydown);
  table.addEventListener('focusout', onHeadBlur);
  table.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-grid-action="del-row"]');
    if (btn) {
      event.preventDefault();
      deleteRow(Number(btn.dataset.row));
    }
  });
  addRowBtn.addEventListener('click', addRow);
  addColBtn.addEventListener('click', addColumn);
  prevBtn.addEventListener('click', () => { if (page > 0) { page -= 1; renderRows(); } });
  nextBtn.addEventListener('click', () => {
    const pageCount = Math.max(1, Math.ceil(rows.length / pageRows));
    if (page < pageCount - 1) { page += 1; renderRows(); }
  });

  renderRows();

  return {
    getData: () => ({ headers: headers.slice(), rows: rows.map((r) => r.slice()), csv: gridCsv(headers, rows, delimiter) }),
    setPageSize: (n) => {
      const size = Math.max(1, Number(n) || 1);
      pageRows = size;
      page = 0;
      renderRows();
    },
    addRow,
    addColumn,
    deleteRow,
    refresh: renderRows,
  };
}
