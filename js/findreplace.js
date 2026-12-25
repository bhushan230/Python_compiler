// Notebook find & replace helpers. Pure functions over cell sources.

export function escapeRegExp(text) {
  return String(text == null ? '' : text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Returns a global RegExp, or null for an empty/invalid query. Invalid regex
// queries are reported via validateQuery so the UI can show a specific message.
export function buildRegex(query, { caseSensitive = false, regex = false } = {}) {
  const q = String(query == null ? '' : query);
  if (!q) return null;
  try {
    return new RegExp(regex ? q : escapeRegExp(q), caseSensitive ? 'g' : 'gi');
  } catch (err) {
    return null;
  }
}

export function validateQuery(query, opts = {}) {
  const q = String(query == null ? '' : query);
  if (!q) return '';
  if (!opts.regex) return '';
  try {
    // eslint-disable-next-line no-new
    new RegExp(q);
    return '';
  } catch (err) {
    return 'Invalid regular expression';
  }
}

export function findInCells(cells, query, opts = {}, maxMatches = 5000) {
  const re = buildRegex(query, opts);
  const matches = [];
  const invalid = validateQuery(query, opts);
  if (!re) return { matches, error: invalid, truncated: false };
  for (const cell of cells || []) {
    if (!cell) continue;
    const source = String(cell.source == null ? '' : cell.source);
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(source)) !== null) {
      matches.push({
        cellId: cell.id,
        start: m.index,
        end: m.index + m[0].length,
        text: m[0],
        groups: m.slice(1),
        line: source.slice(0, m.index).split('\n').length,
      });
      if (m[0].length === 0) re.lastIndex += 1;
      if (matches.length >= maxMatches) return { matches, error: '', truncated: true };
    }
  }
  return { matches, error: '', truncated: false };
}

// JS-style replacement token expansion for regex mode ($1, $&, $$).
export function computeReplacement(match, replacement, opts = {}) {
  const rep = String(replacement == null ? '' : replacement);
  if (!opts.regex) return rep;
  const groups = Array.isArray(match && match.groups) ? match.groups : [];
  return rep.replace(/\$(\$|&|\d{1,2})/g, (whole, token) => {
    if (token === '$') return '$';
    if (token === '&') return String((match && match.text) ?? '');
    const index = Number(token) - 1;
    if (index >= 0 && index < groups.length && groups[index] != null) return groups[index];
    return whole;
  });
}

// Replace every match in every cell. Returns only cells that changed.
export function replaceAllInCells(cells, query, replacement, opts = {}) {
  const re = buildRegex(query, opts);
  const updates = [];
  let total = 0;
  if (!re) return { updates, total };
  for (const cell of cells || []) {
    if (!cell) continue;
    const source = String(cell.source == null ? '' : cell.source);
    let count = 0;
    re.lastIndex = 0;
    let next;
    if (opts.regex) {
      next = source.replace(re, (...args) => {
        count += 1;
        const last = args[args.length - 1];
        const groups = typeof last === 'object' && last ? args.slice(1, -3) : args.slice(1, -2);
        return computeReplacement({ text: args[0], groups }, replacement, opts);
      });
    } else {
      next = source.replace(re, () => {
        count += 1;
        return String(replacement == null ? '' : replacement);
      });
    }
    if (count > 0) {
      updates.push({ cellId: cell.id, source: next, count });
      total += count;
    }
  }
  return { updates, total };
}

export function replaceMatchInSource(source, match, replacement, opts = {}) {
  const text = String(source == null ? '' : source);
  if (!match || typeof match.start !== 'number') return text;
  return text.slice(0, match.start) + computeReplacement(match, replacement, opts) + text.slice(match.end);
}
