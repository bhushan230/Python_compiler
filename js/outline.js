// Notebook outline extraction. Pure helpers: markdown headings (fenced code
// ignored) plus one entry per code cell, ready for the outline panel.

export function stripInlineMarkdown(text) {
  return String(text == null ? '' : text)
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .trim();
}

export function extractMarkdownHeadings(source) {
  const headings = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  const lines = String(source == null ? '' : source).split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fence = line.match(/^\s*(`{3,}|~{3,})/);
    if (fence) {
      const ch = fence[1][0];
      if (!inFence) {
        inFence = true;
        fenceChar = ch;
        fenceLen = fence[1].length;
      } else if (ch === fenceChar && fence[1].length >= fenceLen) {
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
      }
      continue;
    }
    if (inFence) continue;
    const m = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (m) {
      headings.push({
        level: m[1].length,
        text: stripInlineMarkdown(m[2]) || '(untitled)',
        line: i + 1,
      });
    }
  }
  return headings;
}

export function summarizeCode(source, maxLen = 64) {
  const lines = String(source == null ? '' : source).split('\n');
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#')) return line.length > maxLen ? `${line.slice(0, maxLen - 1)}…` : line;
    return line.length > maxLen ? `${line.slice(0, maxLen - 1)}…` : line;
  }
  return '(empty cell)';
}

export function cellLanguage(cell) {
  if (!cell || cell.cell_type !== 'code') return 'markdown';
  const lang = String(cell.language || 'python').toLowerCase();
  if (lang === 'javascript' || lang === 'js') return 'javascript';
  if (lang === 'sql') return 'sql';
  return 'python';
}

export function extractOutline(cells) {
  const items = [];
  (cells || []).forEach((cell, index) => {
    if (!cell) return;
    if (cell.cell_type === 'markdown') {
      const headings = extractMarkdownHeadings(cell.source || '');
      for (const heading of headings) {
        items.push({
          cellId: cell.id,
          index,
          kind: 'heading',
          level: heading.level,
          text: heading.text,
          line: heading.line,
        });
      }
      return;
    }
    items.push({
      cellId: cell.id,
      index,
      kind: 'code',
      level: 0,
      language: cellLanguage(cell),
      text: summarizeCode(cell.source || ''),
    });
  });
  return items;
}
