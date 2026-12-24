// CSV / TSV parser for the data viewer. Handles quoted fields, escaped quotes,
// CRLF and a BOM, with hard row/column caps so a huge file cannot freeze the tab.

export function detectDelimiter(text, filename = '') {
  const lower = String(filename || '').toLowerCase();
  if (lower.endsWith('.tsv') || lower.endsWith('.tab')) return '\t';
  const sample = String(text || '').slice(0, 4096);
  const firstLine = sample.split(/\r?\n/).find((line) => line.trim()) || '';
  const counts = { ',': 0, '\t': 0, ';': 0, '|': 0 };
  let quoted = false;
  for (const ch of firstLine) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch in counts) counts[ch] += 1;
  }
  let best = ',';
  for (const [delim, count] of Object.entries(counts)) {
    if (count > counts[best]) best = delim;
  }
  return best;
}

export function parseDelimited(text, { delimiter = null, maxRows = 5000, maxCols = 200, filename = '' } = {}) {
  const source = String(text == null ? '' : text).replace(/^\uFEFF/, '');
  const delim = delimiter || detectDelimiter(source, filename);
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let fieldWasQuoted = false;
  let totalRows = 0;
  let truncated = false;
  let i = 0;

  const pushField = () => {
    row.push(field);
    field = '';
    fieldWasQuoted = false;
  };
  const pushRow = () => {
    if (row.length === 1 && row[0] === '' && !fieldWasQuoted) {
      // Skip blank lines.
    } else {
      totalRows += 1;
      if (rows.length < maxRows + 1) {
        if (row.length > maxCols) {
          row = row.slice(0, maxCols);
          truncated = true;
        }
        rows.push(row);
      } else {
        truncated = true;
      }
    }
    row = [];
  };

  while (i < source.length) {
    const ch = source[i];
    if (inQuotes) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"' && field === '') {
      inQuotes = true;
      fieldWasQuoted = true;
      i += 1;
      continue;
    }
    if (ch === delim) {
      pushField();
      i += 1;
      continue;
    }
    if (ch === '\r') {
      if (source[i + 1] === '\n') i += 1;
      pushField();
      pushRow();
      i += 1;
      continue;
    }
    if (ch === '\n') {
      pushField();
      pushRow();
      i += 1;
      continue;
    }
    field += ch;
    i += 1;
  }
  if (field !== '' || row.length > 0) {
    pushField();
    pushRow();
  }

  const headerRow = rows.length ? rows[0] : [];
  const headers = headerRow.map((h, idx) => (h === '' ? `Column ${idx + 1}` : h));
  const body = rows.slice(1);
  return {
    headers,
    rows: body,
    delimiter: delim,
    truncated,
    totalRows: Math.max(0, totalRows - 1),
  };
}

export function tableToCsv(headers, rows, delimiter = ',') {
  const encodeCell = (value) => {
    const text = String(value == null ? '' : value);
    if (text.includes('"') || text.includes(delimiter) || text.includes('\n') || text.includes('\r')) {
      return `"${text.replace(/"/g, '""')}"`;
    }
    return text;
  };
  const lines = [headers.map(encodeCell).join(delimiter)];
  for (const row of rows) lines.push(row.map(encodeCell).join(delimiter));
  return `${lines.join('\n')}\n`;
}
