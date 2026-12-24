import test from 'node:test';
import assert from 'node:assert/strict';

import {
  TEMPLATES,
  templateTriggerForLine,
  findTemplateForLine,
  expandTemplateText,
  getTemplate,
} from '../js/templates.js';

test('template triggers are unique, lowercase and include ! -> html', () => {
  const seen = new Set();
  for (const tpl of TEMPLATES) {
    assert.ok(tpl.triggers.length >= 1);
    assert.ok(tpl.code.trim().length > 0);
    for (const trigger of tpl.triggers) {
      assert.match(trigger, /^![a-z0-9]*$/);
      assert.ok(!seen.has(trigger), `duplicate trigger ${trigger}`);
      seen.add(trigger);
    }
  }
  assert.ok(TEMPLATES.length >= 10, 'expected a healthy set of templates');
  assert.equal(findTemplateForLine('!').id, 'html');
  assert.equal(getTemplate('!html').id, 'html');
});

test('bare ! expands to a complete HTML5 boilerplate', () => {
  const html = findTemplateForLine('!');
  assert.ok(html);
  assert.ok(html.code.startsWith('<!DOCTYPE html>'));
  assert.ok(html.code.includes('<meta charset="UTF-8">'));
  assert.ok(html.code.includes('name="viewport"'));
  assert.ok(html.code.includes('<title>Document</title>'));
  assert.ok(html.code.includes('<body>'));
  assert.ok(html.code.trimEnd().endsWith('</html>'));
});

test('trigger detection ignores whitespace, case and non-trigger lines', () => {
  assert.equal(templateTriggerForLine('   !css  '), '!css');
  assert.equal(templateTriggerForLine('!PY'), '!py');
  assert.equal(templateTriggerForLine('!js').length > 1, true);
  assert.equal(templateTriggerForLine('print(1)'), null);
  assert.equal(templateTriggerForLine('x = !'), null);
  assert.equal(templateTriggerForLine('!unknown'), null);
  assert.equal(templateTriggerForLine('! html'), null);
  assert.equal(templateTriggerForLine('![alt](img.png)'), null);
  assert.equal(findTemplateForLine('!unknown'), null);
});

test('expandTemplateText replaces the trigger line in place', () => {
  const tpl = findTemplateForLine('!');
  const single = expandTemplateText('!', 1, tpl);
  assert.equal(single.text, tpl.code);
  assert.equal(single.startLine, 1);
  assert.equal(single.endLine, tpl.code.split('\n').length);
  assert.equal(single.cursorLine, single.endLine);
  assert.equal(single.cursorColumn, '</html>'.length + 1);

  const css = findTemplateForLine('!css');
  const mid = expandTemplateText('x = 1\n   !css   \ny = 2', 2, css);
  assert.ok(mid.text.startsWith('x = 1\n* {'));
  assert.ok(mid.text.endsWith('}\ny = 2'));
  assert.equal(mid.startLine, 2);
  assert.equal(mid.endLine, 2 + css.code.split('\n').length - 1);

  const py = findTemplateForLine('!py');
  const multi = expandTemplateText('a = 1\n\n!py\n\nb = 2\n', 3, py);
  assert.ok(multi.text.startsWith('a = 1\n\n#!/usr/bin/env python3'));
  assert.ok(multi.text.endsWith('    main()\n\nb = 2\n'));
});

test('expandTemplateText refuses lines that are not triggers', () => {
  const tpl = findTemplateForLine('!');
  assert.equal(expandTemplateText('print("hi")', 1, tpl), null);
  assert.equal(expandTemplateText('!nope', 1, tpl), null);
  assert.equal(expandTemplateText('!', 1, null), null);
});

test('multiple template families exist (web, python, markdown)', () => {
  const ids = new Set(TEMPLATES.map((t) => t.id));
  for (const id of ['html', 'page', 'css', 'js', 'py', 'md', 'readme', 'plot', 'df', 'table', 'form', 'fetch']) {
    assert.ok(ids.has(id), `missing template ${id}`);
  }
  assert.ok(findTemplateForLine('!plot').code.includes('import matplotlib.pyplot as plt'));
  assert.ok(findTemplateForLine('!df').code.includes('import pandas as pd'));
  assert.ok(findTemplateForLine('!fetch').code.includes('async function loadJson'));
});
