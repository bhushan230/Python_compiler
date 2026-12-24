// Enhances HTML tables (notebook outputs, CSV previews) with search, column
// sorting and pagination. Idempotent: each table is wrapped and marked once.

const PAGE_SIZE = 8;
const NUMERIC_RE = /^[-+]?[$€£¥]?\s*\(?[-+]?\d[\d,\s]*(?:\.\d+)?\)?%?$/;

function numericValue(text) {
  const raw = String(text == null ? '' : text).trim();
  if (!raw || !NUMERIC_RE.test(raw)) return null;
  let cleaned = raw.replace(/[$€£¥,\s]/g, '');
  let negative = false;
  if (/^\(.*\)$/.test(cleaned)) {
    negative = true;
    cleaned = cleaned.slice(1, -1);
  }
  cleaned = cleaned.replace(/%$/, '');
  const n = Number(cleaned);
  if (!Number.isFinite(n)) return null;
  return negative ? -n : n;
}

function compareValues(a, b) {
  const na = numericValue(a);
  const nb = numericValue(b);
  if (na != null && nb != null) return na - nb;
  if (na != null && nb == null) return -1;
  if (na == null && nb != null) return 1;
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
}

function headerColumns(table) {
  const thead = table.tHead;
  let headerRow = null;
  if (thead && thead.rows.length) headerRow = thead.rows[thead.rows.length - 1];
  else if (table.rows.length) headerRow = table.rows[0];
  if (!headerRow) return [];
  const cols = [];
  let colIndex = 0;
  for (const cell of Array.from(headerRow.cells)) {
    const span = Math.max(1, Number(cell.colSpan) || 1);
    cols.push({ cell, colIndex, span, label: cell.textContent.trim() });
    colIndex += span;
  }
  return cols;
}

function bodyRowsFor(table) {
  if (table.tBodies && table.tBodies.length) {
    const rows = [];
    for (const body of Array.from(table.tBodies)) rows.push(...Array.from(body.rows));
    return rows;
  }
  return Array.from(table.rows).slice(1);
}

function rowText(row, colIndex) {
  const cell = row.cells[colIndex];
  return cell ? cell.textContent.trim() : '';
}

function bindSearchAndSort(table, wrap, cols, state, render) {
  state.rows.forEach((row, idx) => {
    row.dataset.pfOrder = String(idx);
  });
  const headers = cols.filter((c) => c.cell.tagName === 'TH' || c.cell.tagName === 'TD');
  for (const col of headers) {
    const th = col.cell;
    th.classList.add('pf-sortable');
    th.tabIndex = 0;
    th.setAttribute('aria-sort', 'none');
    th.title = 'Click to sort';
    let ind = th.querySelector('.pf-sort-ind');
    if (!ind) {
      ind = document.createElement('span');
      ind.className = 'pf-sort-ind';
      ind.setAttribute('aria-hidden', 'true');
      ind.textContent = '↕';
      th.appendChild(ind);
    }
    const activate = () => {
      if (state.sortCol === col.colIndex) state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
      else {
        state.sortCol = col.colIndex;
        state.sortDir = 'asc';
      }
      for (const other of headers) {
        const oth = other.cell;
        if (oth !== th) {
          oth.setAttribute('aria-sort', 'none');
          const oi = oth.querySelector('.pf-sort-ind');
          if (oi) oi.textContent = '↕';
        }
      }
      th.setAttribute('aria-sort', state.sortDir === 'asc' ? 'ascending' : 'descending');
      ind.textContent = state.sortDir === 'asc' ? '↑' : '↓';
      state.page = 0;
      render();
    };
    th.addEventListener('click', activate);
    th.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        activate();
      }
    });
  }
}

export function enhanceTables(root = document, { minRows = 2, pageSize = PAGE_SIZE } = {}) {
  const scope = root && root.querySelectorAll ? root : document;
  const tables = Array.from(scope.querySelectorAll('table')).filter((t) => !t.hasAttribute('data-pf-enhanced') && !t.closest('.pf-table-wrap'));
  let enhanced = 0;
  for (const table of tables) {
    const rows = bodyRowsFor(table);
    if (rows.length < minRows) continue;
    const cols = headerColumns(table);
    if (!cols.length) continue;

    table.setAttribute('data-pf-enhanced', '1');
    const wrap = document.createElement('div');
    wrap.className = 'pf-table-wrap';
    table.parentNode.insertBefore(wrap, table);
    wrap.appendChild(table);

    const tools = document.createElement('div');
    tools.className = 'pf-table-tools';
    const search = document.createElement('input');
    search.type = 'search';
    search.className = 'pf-table-search';
    search.placeholder = 'Filter rows…';
    search.setAttribute('aria-label', 'Filter table rows');
    search.spellcheck = false;
    const count = document.createElement('span');
    count.className = 'pf-table-count';
    const pager = document.createElement('div');
    pager.className = 'pf-table-pager';
    const prev = document.createElement('button');
    prev.type = 'button';
    prev.className = 'icon-btn sm pf-page-prev';
    prev.textContent = '‹';
    prev.title = 'Previous page';
    prev.setAttribute('aria-label', 'Previous page');
    const pageLabel = document.createElement('span');
    pageLabel.className = 'pf-page-label';
    const next = document.createElement('button');
    next.type = 'button';
    next.className = 'icon-btn sm pf-page-next';
    next.textContent = '›';
    next.title = 'Next page';
    next.setAttribute('aria-label', 'Next page');
    pager.append(prev, pageLabel, next);
    tools.append(search, count, pager);
    wrap.insertBefore(tools, table);

    const state = { rows, sortCol: -1, sortDir: 'asc', page: 0, query: '', pageSize };
    const total = rows.length;

    const render = () => {
      const query = state.query.trim().toLowerCase();
      const filtered = rows.filter((row) => {
        if (!query) return true;
        return Array.from(row.cells).some((cell) => cell.textContent.toLowerCase().includes(query));
      });
      if (state.sortCol >= 0) {
        filtered.sort((a, b) => {
          const cmp = compareValues(rowText(a, state.sortCol), rowText(b, state.sortCol));
          return state.sortDir === 'asc' ? cmp : -cmp;
        });
      } else if (query) {
        filtered.sort((a, b) => Number(a.dataset.pfOrder) - Number(b.dataset.pfOrder));
      }
      const filteredSet = new Set(filtered);
      const paginate = filtered.length > state.pageSize;
      const pageCount = Math.max(1, Math.ceil(filtered.length / state.pageSize));
      if (state.page >= pageCount) state.page = pageCount - 1;
      if (state.page < 0) state.page = 0;
      const start = paginate ? state.page * state.pageSize : 0;
      const end = paginate ? start + state.pageSize : filtered.length;
      const visibleSet = new Set(filtered.slice(start, end));

      for (const row of rows) {
        const hidden = !visibleSet.has(row);
        row.classList.toggle('pf-row-hidden', hidden);
      }
      // Keep the visible order consistent with the sort by re-appending in order.
      const tbody = table.tBodies && table.tBodies.length ? table.tBodies[table.tBodies.length - 1] : table;
      const ordered = (state.sortCol >= 0 || query) ? filtered : rows;
      for (const row of ordered) {
        if (row.parentNode === tbody) tbody.appendChild(row);
      }
      for (const row of rows) {
        if (!filteredSet.has(row) && row.parentNode === tbody) tbody.appendChild(row);
      }

      pager.classList.toggle('hidden', !paginate);
      pageLabel.textContent = `Page ${state.page + 1} / ${pageCount}`;
      prev.disabled = state.page <= 0;
      next.disabled = state.page >= pageCount - 1;
      count.textContent = query || paginate
        ? `${filtered.length} of ${total} row${total === 1 ? '' : 's'}`
        : `${total} row${total === 1 ? '' : 's'}`;
    };

    search.addEventListener('input', () => {
      state.query = search.value;
      state.page = 0;
      render();
    });
    prev.addEventListener('click', () => {
      if (state.page > 0) {
        state.page -= 1;
        render();
      }
    });
    next.addEventListener('click', () => {
      const pageCount = Math.max(1, Math.ceil(rows.length / state.pageSize));
      if (state.page < pageCount - 1) {
        state.page += 1;
        render();
      }
    });

    bindSearchAndSort(table, wrap, cols, state, render);
    render();
    enhanced += 1;
  }
  return enhanced;
}

export function buildDataTable(container, headers, rows, { pageSize = PAGE_SIZE } = {}) {
  if (!container) return null;
  container.innerHTML = '';
  const table = document.createElement('table');
  table.className = 'pf-data-table';
  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  for (const header of headers || []) {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = String(header == null ? '' : header);
    headRow.appendChild(th);
  }
  thead.appendChild(headRow);
  table.appendChild(thead);
  const tbody = document.createElement('tbody');
  for (const row of rows || []) {
    const tr = document.createElement('tr');
    for (let i = 0; i < (headers || []).length; i += 1) {
      const td = document.createElement('td');
      td.textContent = row && row[i] != null ? String(row[i]) : '';
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  container.appendChild(table);
  enhanceTables(container, { minRows: 1, pageSize });
  return table;
}
