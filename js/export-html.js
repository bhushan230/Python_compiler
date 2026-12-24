// Self-contained HTML export of a notebook: markdown, code cells and outputs
// rendered with the same sanitizers used in the app, plus inline CSS.

import { renderMarkdown, sanitizeHtml, escapeHtml, stripAnsi } from './render.js';

function themeVars(theme) {
  if (theme === 'light') {
    return {
      bg: '#f7f8fc', panel: '#ffffff', border: '#dfe4ee', text: '#141a26', muted: '#5b6579',
      code: '#f1f3f8', accent: '#4353d6', output: '#fbfcfe',
    };
  }
  return {
    bg: '#080b12', panel: '#101521', border: '#1c2537', text: '#e4e9f4', muted: '#93a0ba',
    code: '#0e121b', accent: '#7c8cff', output: '#0b0f18',
  };
}

function outputHtml(output) {
  if (!output || typeof output !== 'object') return '';
  const type = output.output_type;
  if (type === 'stream') {
    const name = output.name === 'stderr' ? 'stderr' : 'stdout';
    const text = stripAnsi(Array.isArray(output.text) ? output.text.join('') : String(output.text == null ? '' : output.text));
    return `<pre class="pf-out pf-stream pf-${name}">${escapeHtml(text)}</pre>`;
  }
  if (type === 'error') {
    const lines = Array.isArray(output.traceback) ? output.traceback : [];
    const text = lines.length
      ? lines.map((l) => stripAnsi(String(l))).join('\n')
      : `${output.ename || 'Error'}: ${output.evalue || ''}`;
    return `<pre class="pf-out pf-error">${escapeHtml(text)}</pre>`;
  }
  if (type === 'execute_result' || type === 'display_data') {
    const data = output.data || {};
    const parts = [];
    if (typeof data['image/png'] === 'string' && data['image/png']) {
      const src = data['image/png'].startsWith('data:') ? data['image/png'] : `data:image/png;base64,${data['image/png'].replace(/\s+/g, '')}`;
      parts.push(`<img class="pf-out-img" alt="Notebook output" src="${escapeHtml(src)}">`);
    }
    if (typeof data['image/svg+xml'] === 'string' && data['image/svg+xml']) {
      parts.push(`<div class="pf-out pf-html">${sanitizeHtml(data['image/svg+xml'])}</div>`);
    }
    if (typeof data['text/html'] === 'string' && data['text/html'].trim()) {
      const clean = sanitizeHtml(data['text/html']);
      if (clean.replace(/<[^>]*>/g, '').trim() || /<(table|svg|img|canvas|video|details)\b/i.test(clean)) {
        parts.push(`<div class="pf-out pf-html">${clean}</div>`);
      }
    }
    if (typeof data['text/markdown'] === 'string' && data['text/markdown'].trim()) {
      parts.push(`<div class="pf-out markdown-body">${renderMarkdown(data['text/markdown'])}</div>`);
    }
    if (!parts.length && data['text/plain'] != null && String(data['text/plain']).length) {
      parts.push(`<pre class="pf-out">${escapeHtml(stripAnsi(String(data['text/plain'])))}</pre>`);
    }
    if (!parts.length && typeof data['text/latex'] === 'string' && data['text/latex'].trim()) {
      parts.push(`<pre class="pf-out">${escapeHtml(data['text/latex'])}</pre>`);
    }
    return parts.join('\n');
  }
  return '';
}

export function notebookToHtml(node, { theme = 'dark', title = '' } = {}) {
  const vars = themeVars(theme === 'light' ? 'light' : 'dark');
  const docTitle = title || (node && node.name ? node.name.replace(/\.ipynb$/i, '') : 'Notebook');
  const cells = (node && Array.isArray(node.cells)) ? node.cells : [];
  const sections = [];
  for (const cell of cells) {
    if (cell.cell_type === 'markdown') {
      const html = renderMarkdown(cell.source || '');
      if (html.trim()) sections.push(`<section class="pf-cell pf-markdown markdown-body">${html}</section>`);
      continue;
    }
    const code = escapeHtml(String(cell.source || ''));
    const count = Number.isFinite(cell.execution_count) ? cell.execution_count : null;
    const outputs = (cell.outputs || []).map(outputHtml).filter(Boolean).join('\n');
    sections.push(
      `<section class="pf-cell pf-code">` +
      `<div class="pf-code-head"><span class="pf-prompt">In [${count == null ? ' ' : count}]:</span></div>` +
      `<pre class="pf-source"><code>${code}</code></pre>` +
      (outputs ? `<div class="pf-outputs">${outputs}</div>` : '') +
      `</section>`
    );
  }
  const css = `
:root{color-scheme:${theme === 'light' ? 'light' : 'dark'};}
*{box-sizing:border-box;}
body{margin:0;background:${vars.bg};color:${vars.text};font-family:'Inter','Segoe UI',system-ui,-apple-system,sans-serif;line-height:1.55;}
.pf-page{max-width:920px;margin:0 auto;padding:36px 22px 64px;}
.pf-title{font-size:24px;margin:0 0 22px;font-weight:650;letter-spacing:-0.01em;}
.pf-cell{margin:0 0 18px;border:1px solid ${vars.border};border-radius:12px;background:${vars.panel};overflow:hidden;}
.pf-markdown{padding:14px 18px;background:transparent;border:0;}
.pf-code-head{padding:7px 14px;border-bottom:1px solid ${vars.border};font-family:'JetBrains Mono','Fira Code',monospace;font-size:12px;color:${vars.muted};}
.pf-prompt{color:${vars.accent};}
pre{margin:0;font-family:'JetBrains Mono','Fira Code','SF Mono',Menlo,Consolas,monospace;font-size:13px;line-height:1.55;overflow-x:auto;}
.pf-source{padding:12px 14px;background:${vars.code};}
.pf-outputs{border-top:1px solid ${vars.border};}
.pf-out{margin:0;padding:10px 14px;background:${vars.output};white-space:pre-wrap;overflow-wrap:anywhere;}
.pf-stream.pf-stderr,.pf-error{color:#f87171;}
.pf-out-img{display:block;max-width:100%;height:auto;padding:10px 14px;background:#fff;}
.pf-html{padding:10px 14px;background:${vars.output};white-space:normal;overflow-x:auto;}
.pf-html table{border-collapse:collapse;font-size:13px;}
.pf-html th,.pf-html td{border:1px solid ${vars.border};padding:5px 9px;text-align:left;}
.pf-html th{background:${vars.code};}
.markdown-body h1,.markdown-body h2,.markdown-body h3{margin:0.7em 0 0.4em;line-height:1.25;}
.markdown-body p{margin:0.55em 0;}
.markdown-body a{color:${vars.accent};}
.markdown-body code{font-family:'JetBrains Mono','Fira Code',monospace;background:${vars.code};padding:1px 5px;border-radius:4px;font-size:0.92em;}
.markdown-body pre{background:${vars.code};padding:10px 12px;border-radius:8px;overflow-x:auto;}
.markdown-body pre code{background:none;padding:0;}
.markdown-body table{border-collapse:collapse;margin:0.6em 0;}
.markdown-body th,.markdown-body td{border:1px solid ${vars.border};padding:5px 9px;}
.markdown-body blockquote{margin:0.6em 0;padding:2px 12px;border-left:3px solid ${vars.border};color:${vars.muted};}
.markdown-body img{max-width:100%;}
@media print{body{background:#fff;color:#000;}.pf-cell{break-inside:avoid;}}
`;
  return `<!doctype html>
<html lang="en" data-theme="${theme === 'light' ? 'light' : 'dark'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(docTitle)}</title>
<style>${css}</style>
</head>
<body>
<main class="pf-page">
<h1 class="pf-title">${escapeHtml(docTitle)}</h1>
${sections.join('\n')}
</main>
</body>
</html>
`;
}
