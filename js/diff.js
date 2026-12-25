// Line diff + workspace-vs-remote comparison, used by the GitHub pull panel.
// Bounded DP so a huge file cannot freeze the tab.

export function splitLines(text) {
  const raw = String(text == null ? '' : text).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (raw === '') return [];
  const lines = raw.split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

export function lineDiff(aText, bText, { maxLines = 1200 } = {}) {
  let a = splitLines(aText);
  let b = splitLines(bText);
  let truncated = false;
  if (a.length > maxLines) {
    a = a.slice(0, maxLines);
    truncated = true;
  }
  if (b.length > maxLines) {
    b = b.slice(0, maxLines);
    truncated = true;
  }
  const n = a.length;
  const m = b.length;
  if (n * m > 2_000_000) {
    const ops = [];
    for (const line of a) ops.push({ type: 'del', text: line });
    for (const line of b) ops.push({ type: 'add', text: line });
    return { ops, truncated: true, additions: m, deletions: n };
  }
  const width = m + 1;
  const dp = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      if (a[i] === b[j]) dp[i * width + j] = dp[(i + 1) * width + j + 1] + 1;
      else dp[i * width + j] = Math.max(dp[(i + 1) * width + j], dp[i * width + j + 1]);
    }
  }
  const ops = [];
  let i = 0;
  let j = 0;
  let additions = 0;
  let deletions = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ type: 'same', text: a[i] });
      i += 1;
      j += 1;
    } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
      ops.push({ type: 'del', text: a[i] });
      deletions += 1;
      i += 1;
    } else {
      ops.push({ type: 'add', text: b[j] });
      additions += 1;
      j += 1;
    }
  }
  while (i < n) {
    ops.push({ type: 'del', text: a[i] });
    deletions += 1;
    i += 1;
  }
  while (j < m) {
    ops.push({ type: 'add', text: b[j] });
    additions += 1;
    j += 1;
  }
  return { ops, truncated, additions, deletions };
}

export function diffSummary(ops) {
  let additions = 0;
  let deletions = 0;
  for (const op of ops || []) {
    if (op.type === 'add') additions += 1;
    else if (op.type === 'del') deletions += 1;
  }
  return { additions, deletions };
}

// Collapse long unchanged runs into context around changes for display.
export function compactDiff(ops, context = 3) {
  const rows = [];
  const list = Array.isArray(ops) ? ops : [];
  const keep = new Array(list.length).fill(false);
  for (let i = 0; i < list.length; i += 1) {
    if (list[i].type !== 'same') {
      for (let k = Math.max(0, i - context); k <= Math.min(list.length - 1, i + context); k += 1) keep[k] = true;
    }
  }
  let skipped = 0;
  for (let i = 0; i < list.length; i += 1) {
    if (keep[i]) {
      if (skipped) {
        rows.push({ type: 'gap', text: `… ${skipped} unchanged line${skipped === 1 ? '' : 's'} …` });
        skipped = 0;
      }
      rows.push(list[i]);
    } else {
      skipped += 1;
    }
  }
  if (skipped) rows.push({ type: 'gap', text: `… ${skipped} unchanged line${skipped === 1 ? '' : 's'} …` });
  return rows;
}

// localMap: workspace path -> content. remoteMap: repository-relative path -> content.
export function diffWorkspaceWithRemote(localMap = {}, remoteMap = {}) {
  const paths = new Set([...Object.keys(localMap || {}), ...Object.keys(remoteMap || {})]);
  const items = [];
  for (const path of paths) {
    const hasLocal = Object.prototype.hasOwnProperty.call(localMap, path);
    const hasRemote = Object.prototype.hasOwnProperty.call(remoteMap, path);
    const localContent = hasLocal ? String(localMap[path] == null ? '' : localMap[path]) : null;
    const remoteContent = hasRemote ? String(remoteMap[path] == null ? '' : remoteMap[path]) : null;
    if (hasLocal && hasRemote && localContent === remoteContent) {
      items.push({ path, status: 'unchanged', additions: 0, deletions: 0, ops: [], truncated: false, localContent, remoteContent });
      continue;
    }
    const diff = hasRemote
      ? lineDiff(hasLocal ? localContent : '', remoteContent)
      : { ops: [], additions: 0, deletions: 0, truncated: false };
    let status = 'modified';
    if (!hasLocal) status = 'added';
    else if (!hasRemote) status = 'removed';
    items.push({
      path,
      status,
      additions: diff.additions,
      deletions: diff.deletions,
      ops: diff.ops,
      truncated: diff.truncated,
      localContent,
      remoteContent,
    });
  }
  const order = { added: 0, modified: 1, removed: 2, unchanged: 3 };
  items.sort((a, b) => (order[a.status] - order[b.status]) || a.path.localeCompare(b.path));
  return items;
}
