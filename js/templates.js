// Emmet-style "!" code templates. Type a trigger on its own line and press
// Enter (or any run shortcut in a notebook cell) to replace that line with
// the boilerplate. Pure data + helpers so the expansion is unit-testable.

export const TEMPLATES = [
  {
    id: 'html',
    triggers: ['!', '!html', '!html5'],
    title: 'HTML5 boilerplate',
    description: 'Complete HTML5 document skeleton. Typing ! then Enter expands this.',
    language: 'html',
    code: [
      '<!DOCTYPE html>',
      '<html lang="en">',
      '<head>',
      '  <meta charset="UTF-8">',
      '  <meta name="viewport" content="width=device-width, initial-scale=1.0">',
      '  <title>Document</title>',
      '</head>',
      '<body>',
      '  <h1>Hello, world!</h1>',
      '</body>',
      '</html>',
    ].join('\n'),
  },
  {
    id: 'page',
    triggers: ['!page'],
    title: 'HTML page with CSS and JS',
    description: 'HTML5 page linked to style.css and script.js for the live preview server.',
    language: 'html',
    code: [
      '<!DOCTYPE html>',
      '<html lang="en">',
      '<head>',
      '  <meta charset="UTF-8">',
      '  <meta name="viewport" content="width=device-width, initial-scale=1.0">',
      '  <title>My Page</title>',
      '  <link rel="stylesheet" href="style.css">',
      '</head>',
      '<body>',
      '  <main id="app">',
      '    <h1>My Page</h1>',
      '    <p>Edit this page and press Ctrl+S — the preview refreshes.</p>',
      '  </main>',
      '',
      '  <script src="script.js"></script>',
      '</body>',
      '</html>',
    ].join('\n'),
  },
  {
    id: 'css',
    triggers: ['!css'],
    title: 'CSS starter stylesheet',
    description: 'Reset, custom properties and base page styles.',
    language: 'css',
    code: [
      '* {',
      '  box-sizing: border-box;',
      '  margin: 0;',
      '  padding: 0;',
      '}',
      '',
      ':root {',
      '  --bg: #ffffff;',
      '  --surface: #f3f4f6;',
      '  --text: #111827;',
      '  --accent: #2563eb;',
      '}',
      '',
      'body {',
      '  min-height: 100vh;',
      '  font-family: system-ui, -apple-system, "Segoe UI", sans-serif;',
      '  line-height: 1.6;',
      '  color: var(--text);',
      '  background: var(--bg);',
      '  padding: 2rem;',
      '}',
    ].join('\n'),
  },
  {
    id: 'js',
    triggers: ['!js', '!javascript'],
    title: 'JavaScript starter',
    description: 'Strict-mode script that waits for the DOM and grabs #app.',
    language: 'javascript',
    code: [
      "'use strict';",
      '',
      "document.addEventListener('DOMContentLoaded', () => {",
      "  const app = document.querySelector('#app') || document.body;",
      "  console.log('Page ready', app);",
      '});',
    ].join('\n'),
  },
  {
    id: 'py',
    triggers: ['!py', '!python'],
    title: 'Python script entry point',
    description: 'Main function, docstring and the if __name__ guard.',
    language: 'python',
    code: [
      '#!/usr/bin/env python3',
      '"""Script entry point."""',
      '',
      '',
      'def main() -> None:',
      '    print("Hello, world!")',
      '',
      '',
      'if __name__ == "__main__":',
      '    main()',
    ].join('\n'),
  },
  {
    id: 'md',
    triggers: ['!md', '!markdown'],
    title: 'Markdown notes',
    description: 'Heading, summary, bullet list and notes section.',
    language: 'markdown',
    code: [
      '# Title',
      '',
      'Short description of this document.',
      '',
      '## Overview',
      '',
      '- Point one',
      '- Point two',
      '',
      '## Notes',
      '',
      'Write details here.',
    ].join('\n'),
  },
  {
    id: 'readme',
    triggers: ['!readme'],
    title: 'README skeleton',
    description: 'Project title, features, getting started and structure.',
    language: 'markdown',
    code: [
      '# Project Name',
      '',
      'One-line description of the project.',
      '',
      '## Features',
      '',
      '- Feature one',
      '- Feature two',
      '',
      '## Getting started',
      '',
      '1. Open the project in PyForge.',
      '2. Run the notebook or preview the HTML page.',
      '',
      '## Project structure',
      '',
      '- `index.html` — entry page',
      '- `style.css` — styles',
      '- `script.js` — behaviour',
    ].join('\n'),
  },
  {
    id: 'plot',
    triggers: ['!plot', '!chart'],
    title: 'Matplotlib line chart',
    description: 'NumPy data with a labelled Matplotlib plot for a notebook cell.',
    language: 'python',
    code: [
      'import matplotlib.pyplot as plt',
      'import numpy as np',
      '',
      'x = np.linspace(0, 2 * np.pi, 200)',
      'plt.figure(figsize=(6, 3.5))',
      'plt.plot(x, np.sin(x), label="sin(x)")',
      'plt.plot(x, np.cos(x), label="cos(x)")',
      'plt.title("Plot title")',
      'plt.xlabel("x")',
      'plt.ylabel("y")',
      'plt.legend()',
      'plt.grid(True, alpha=0.3)',
      'plt.show()',
    ].join('\n'),
  },
  {
    id: 'df',
    triggers: ['!df', '!dataframe'],
    title: 'pandas DataFrame starter',
    description: 'Small DataFrame built from a dictionary and displayed.',
    language: 'python',
    code: [
      'import pandas as pd',
      '',
      'data = {',
      '    "name": ["Ada", "Linus", "Grace"],',
      '    "score": [95, 88, 91],',
      '}',
      'df = pd.DataFrame(data)',
      'df',
    ].join('\n'),
  },
  {
    id: 'table',
    triggers: ['!table'],
    title: 'HTML table',
    description: 'Table with a header row and two body rows.',
    language: 'html',
    code: [
      '<table>',
      '  <thead>',
      '    <tr>',
      '      <th>Name</th>',
      '      <th>Value</th>',
      '    </tr>',
      '  </thead>',
      '  <tbody>',
      '    <tr>',
      '      <td>Item one</td>',
      '      <td>10</td>',
      '    </tr>',
      '    <tr>',
      '      <td>Item two</td>',
      '      <td>20</td>',
      '    </tr>',
      '  </tbody>',
      '</table>',
    ].join('\n'),
  },
  {
    id: 'form',
    triggers: ['!form'],
    title: 'HTML form',
    description: 'Labelled name, email and message fields with a submit button.',
    language: 'html',
    code: [
      '<form id="contact-form">',
      '  <label>',
      '    Name',
      '    <input type="text" name="name" placeholder="Your name" required>',
      '  </label>',
      '  <label>',
      '    Email',
      '    <input type="email" name="email" placeholder="you@example.com" required>',
      '  </label>',
      '  <label>',
      '    Message',
      '    <textarea name="message" rows="4" placeholder="Write a message"></textarea>',
      '  </label>',
      '  <button type="submit">Send</button>',
      '</form>',
    ].join('\n'),
  },
  {
    id: 'fetch',
    triggers: ['!fetch'],
    title: 'JavaScript fetch example',
    description: 'Async helper with response check plus a .then/.catch call.',
    language: 'javascript',
    code: [
      'async function loadJson(url) {',
      '  const response = await fetch(url);',
      '  if (!response.ok) {',
      "    throw new Error('HTTP ' + response.status);",
      '  }',
      '  return response.json();',
      '}',
      '',
      "loadJson('/data/sample.json')",
      '  .then((data) => console.log(data))',
      '  .catch((err) => console.error(err));',
    ].join('\n'),
  },
];

const TRIGGER_INDEX = new Map();
for (const template of TEMPLATES) {
  for (const trigger of template.triggers) {
    TRIGGER_INDEX.set(trigger.toLowerCase(), template);
  }
}

// Returns the trigger text when `lineText` is a single known template trigger
// (leading/trailing whitespace ignored), otherwise null.
export function templateTriggerForLine(lineText) {
  const raw = String(lineText == null ? '' : lineText).trim();
  if (!raw || raw[0] !== '!' || raw.length > 24) return null;
  if (!/^![A-Za-z0-9]*$/.test(raw)) return null;
  const key = raw.toLowerCase();
  return TRIGGER_INDEX.has(key) ? key : null;
}

export function findTemplateForLine(lineText) {
  const trigger = templateTriggerForLine(lineText);
  return trigger ? TRIGGER_INDEX.get(trigger) || null : null;
}

export function getTemplate(trigger) {
  return TRIGGER_INDEX.get(String(trigger == null ? '' : trigger).trim().toLowerCase()) || null;
}

// Replaces the 1-based `lineNumber` line of `text` with the template code.
// Returns the new text and the cursor spot at the end of the inserted block.
export function expandTemplateText(text, lineNumber, template) {
  if (!template || !template.code) return null;
  const source = String(text == null ? '' : text).replace(/\r\n/g, '\n');
  const lines = source.split('\n');
  const total = lines.length;
  const wanted = Math.max(1, Math.min(total, Number(lineNumber) || 1));
  const index = wanted - 1;
  if (!findTemplateForLine(lines[index])) return null;
  const before = lines.slice(0, index);
  const after = lines.slice(index + 1);
  const codeLines = template.code.replace(/\r\n/g, '\n').split('\n');
  const nextLines = [...before, ...codeLines, ...after];
  const startLine = index + 1;
  const endLine = startLine + codeLines.length - 1;
  const lastCodeLine = codeLines[codeLines.length - 1] || '';
  return {
    text: nextLines.join('\n'),
    startLine,
    endLine,
    cursorLine: endLine,
    cursorColumn: lastCodeLine.length + 1,
    templateId: template.id,
  };
}
