// Monaco loader, themes, Python completions and editor factories.

import { TEMPLATES, findTemplateForLine, expandTemplateText } from './templates.js';

export const MONACO_FONT = "'JetBrains Mono', 'Fira Code', 'SF Mono', Menlo, Consolas, 'Liberation Mono', monospace";
export const EDITOR_THEME = { dark: 'pyforge-dark', light: 'pyforge-light' };

let monacoPromise = null;

export function loadMonaco() {
  if (window.monaco && window.monaco.editor) return Promise.resolve(window.monaco);
  if (monacoPromise) return monacoPromise;
  monacoPromise = new Promise((resolve, reject) => {
    const amd = window.require;
    if (!amd || typeof amd.config !== 'function') {
      reject(new Error('Monaco AMD loader did not load.'));
      return;
    }
    const vsPath = new URL('../vendor/monaco/vs', import.meta.url).href.replace(/\/$/, '');
    amd.config({ paths: { vs: vsPath } });
    amd(
      ['vs/editor/editor.main'],
      () => {
        if (!window.monaco) {
          reject(new Error('Monaco failed to initialise.'));
          return;
        }
        setupMonaco(window.monaco);
        resolve(window.monaco);
      },
      (err) => reject(err instanceof Error ? err : new Error('Monaco failed to load.')),
    );
  });
  monacoPromise.catch(() => { monacoPromise = null; });
  return monacoPromise;
}

function setupMonaco(monaco) {
  if (setupMonaco.done) return;
  setupMonaco.done = true;

  monaco.editor.defineTheme('pyforge-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '6d7b99', fontStyle: 'italic' },
      { token: 'keyword', foreground: 'c792ea' },
      { token: 'keyword.flow', foreground: 'c792ea' },
      { token: 'keyword.json', foreground: 'c792ea' },
      { token: 'string', foreground: '9ed48a' },
      { token: 'number', foreground: 'f5a66b' },
      { token: 'number.hex', foreground: 'f5a66b' },
      { token: 'number.float', foreground: 'f5a66b' },
      { token: 'type', foreground: 'ffd479' },
      { token: 'type.identifier', foreground: 'ffd479' },
      { token: 'identifier', foreground: 'dbe2f0' },
      { token: 'delimiter', foreground: '93a0bd' },
      { token: 'delimiter.bracket', foreground: '93a0bd' },
      { token: 'operator', foreground: 'b6c2dd' },
      { token: 'tag', foreground: 'ff8597' },
      { token: 'attribute.name', foreground: 'ffd479' },
      { token: 'attribute.value', foreground: '9ed48a' },
      { token: 'metatag', foreground: 'c792ea' },
      { token: 'string.key.json', foreground: '6cc7ff' },
      { token: 'string.value.json', foreground: '9ed48a' },
      { token: 'annotation', foreground: '7dd3fc' },
      { token: 'variable.predefined', foreground: '6cc7ff' },
    ],
    colors: {
      'editor.background': '#0e121b',
      'editor.foreground': '#dfe5f2',
      'editor.lineHighlightBackground': '#151b28',
      'editor.lineHighlightBorder': '#00000000',
      'editorLineNumber.foreground': '#48546e',
      'editorLineNumber.activeForeground': '#b8c4dd',
      'editorCursor.foreground': '#8b8bfa',
      'editor.selectionBackground': '#2f3d6b',
      'editor.inactiveSelectionBackground': '#232d4f',
      'editor.selectionHighlightBackground': '#2a355a66',
      'editor.wordHighlightBackground': '#2a355a66',
      'editorIndentGuide.background1': '#1f2738',
      'editorIndentGuide.activeBackground1': '#39476a',
      'editorBracketMatch.background': '#2a355a55',
      'editorBracketMatch.border': '#7c8cff88',
      'editorWidget.background': '#171d2b',
      'editorWidget.border': '#2a3347',
      'editorSuggestWidget.background': '#171d2b',
      'editorSuggestWidget.border': '#2a3347',
      'editorSuggestWidget.foreground': '#dfe5f2',
      'editorSuggestWidget.selectedBackground': '#26304a',
      'editorSuggestWidget.selectedForeground': '#ffffff',
      'editorSuggestWidget.selectedIconForeground': '#ffffff',
      'editorSuggestWidget.focusHighlightForeground': '#aebaff',
      'list.activeSelectionForeground': '#ffffff',
      'list.hoverForeground': '#dfe5f2',
      'editorSuggestWidget.highlightForeground': '#8b9bff',
      'editorHoverWidget.background': '#171d2b',
      'editorHoverWidget.border': '#2a3347',
      'input.background': '#0e121b',
      'input.border': '#2a3347',
      'focusBorder': '#7c8cff',
      'list.activeSelectionBackground': '#26304a',
      'list.hoverBackground': '#1e2638',
      'scrollbarSlider.background': '#33405c66',
      'scrollbarSlider.hoverBackground': '#3f4f7366',
      'editorGutter.background': '#0e121b',
    },
  });

  monaco.editor.defineTheme('pyforge-light', {
    base: 'vs',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '7d879c', fontStyle: 'italic' },
      { token: 'keyword', foreground: '7a3fd1' },
      { token: 'keyword.flow', foreground: '7a3fd1' },
      { token: 'keyword.json', foreground: '7a3fd1' },
      { token: 'string', foreground: '1a7f37' },
      { token: 'number', foreground: 'b45309' },
      { token: 'number.hex', foreground: 'b45309' },
      { token: 'number.float', foreground: 'b45309' },
      { token: 'type', foreground: '9a4f00' },
      { token: 'type.identifier', foreground: '9a4f00' },
      { token: 'identifier', foreground: '1c2333' },
      { token: 'delimiter', foreground: '5d6880' },
      { token: 'delimiter.bracket', foreground: '5d6880' },
      { token: 'operator', foreground: '3f4a61' },
      { token: 'tag', foreground: 'b42318' },
      { token: 'attribute.name', foreground: '9a4f00' },
      { token: 'attribute.value', foreground: '1a7f37' },
      { token: 'metatag', foreground: '7a3fd1' },
      { token: 'string.key.json', foreground: '0b6bcb' },
      { token: 'string.value.json', foreground: '1a7f37' },
      { token: 'annotation', foreground: '0369a1' },
      { token: 'variable.predefined', foreground: '0b6bcb' },
    ],
    colors: {
      'editor.background': '#ffffff',
      'editor.foreground': '#1c2333',
      'editor.lineHighlightBackground': '#f6f8fd',
      'editor.lineHighlightBorder': '#00000000',
      'editorLineNumber.foreground': '#a3adc2',
      'editorLineNumber.activeForeground': '#3f4a61',
      'editorCursor.foreground': '#4f5bd5',
      'editor.selectionBackground': '#cfd8ff',
      'editor.inactiveSelectionBackground': '#e3e8fb',
      'editor.selectionHighlightBackground': '#dfe6ffaa',
      'editor.wordHighlightBackground': '#dfe6ffaa',
      'editorIndentGuide.background1': '#e6e9f2',
      'editorIndentGuide.activeBackground1': '#b9c2d8',
      'editorBracketMatch.background': '#e3e8fb',
      'editorBracketMatch.border': '#4f5bd588',
      'editorWidget.background': '#ffffff',
      'editorWidget.border': '#d8deeb',
      'editorSuggestWidget.background': '#ffffff',
      'editorSuggestWidget.border': '#d8deeb',
      'editorSuggestWidget.foreground': '#1c2333',
      'editorSuggestWidget.selectedBackground': '#eef1fb',
      'editorSuggestWidget.selectedForeground': '#1c2333',
      'editorSuggestWidget.selectedIconForeground': '#1c2333',
      'editorSuggestWidget.focusHighlightForeground': '#4f5bd5',
      'list.activeSelectionForeground': '#1c2333',
      'list.hoverForeground': '#1c2333',
      'editorSuggestWidget.highlightForeground': '#4f5bd5',
      'editorHoverWidget.background': '#ffffff',
      'editorHoverWidget.border': '#d8deeb',
      'input.background': '#ffffff',
      'input.border': '#d8deeb',
      'focusBorder': '#4f5bd5',
      'list.activeSelectionBackground': '#eef1fb',
      'list.hoverBackground': '#f4f6fb',
      'scrollbarSlider.background': '#c4cce0aa',
      'scrollbarSlider.hoverBackground': '#aab4cfaa',
      'editorGutter.background': '#ffffff',
    },
  });

  const snippets = [
    { label: '%pip install', detail: 'magic — install a pure-Python package', insertText: '%pip install ${1:package}', doc: 'Installs a package from PyPI with micropip before running the cell.' },
    { label: 'import numpy as np', detail: 'snippet', insertText: 'import numpy as np', doc: 'NumPy is bundled and loads automatically.' },
    { label: 'import pandas as pd', detail: 'snippet', insertText: 'import pandas as pd', doc: 'pandas is bundled and loads automatically.' },
    { label: 'import matplotlib.pyplot as plt', detail: 'snippet', insertText: 'import matplotlib.pyplot as plt', doc: 'Matplotlib figures render inline.' },
    { label: 'import scipy', detail: 'snippet', insertText: 'import scipy', doc: 'SciPy is bundled and loads automatically.' },
    { label: 'from sklearn', detail: 'snippet', insertText: 'from sklearn.${1:model_selection} import ${2:train_test_split}', doc: 'scikit-learn is bundled and loads automatically.' },
    { label: 'pd.read_csv', detail: 'snippet', insertText: 'pd.read_csv("${1:data/sample.csv}")', doc: 'Read a CSV from the workspace working directory.' },
    { label: 'df.head', detail: 'snippet', insertText: '${1:df}.head()', doc: 'Preview the first rows of a DataFrame.' },
    { label: 'plt.plot', detail: 'snippet', insertText: 'plt.plot(${1:x}, ${2:y})\nplt.show()', doc: 'Create and display a line plot.' },
    { label: 'plt.show', detail: 'snippet', insertText: 'plt.show()', doc: 'Flush open Matplotlib figures into the cell output.' },
    { label: 'for loop', detail: 'snippet', insertText: 'for ${1:item} in ${2:items}:\n    ${3:pass}', doc: 'A for loop.' },
    { label: 'def function', detail: 'snippet', insertText: 'def ${1:name}(${2:args}):\n    ${3:pass}', doc: 'Define a function.' },
    { label: 'if __name__ == "__main__"', detail: 'snippet', insertText: 'if __name__ == "__main__":\n    ${1:main()}', doc: 'Script entry point.' },
    { label: 'with open', detail: 'snippet', insertText: 'with open("${1:file.txt}", "${2:r}", encoding="utf-8") as fh:\n    ${3:pass}', doc: 'Open a workspace file safely.' },
    { label: 'print', detail: 'snippet', insertText: 'print(${1:value})', doc: 'Print to the cell output.' },
    { label: 'input', detail: 'snippet', insertText: '${1:name} = input("${2:Prompt: }")', doc: 'Read a line from the notebook input box.' },
    { label: 'try/except', detail: 'snippet', insertText: 'try:\n    ${1:pass}\nexcept ${2:Exception} as exc:\n    ${3:print(exc)}', doc: 'Handle exceptions.' },
    { label: 'display', detail: 'snippet', insertText: 'display(${1:obj})', doc: 'Render a rich representation immediately.' },
  ];

  monaco.languages.registerCompletionItemProvider('python', {
    triggerCharacters: [],
    provideCompletionItems(model, position) {
      const word = model.getWordUntilPosition(position);
      const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
      const linePrefix = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
      // Only offer statement-level snippets outside strings/comments, plus the pip magic.
      if (/^\s*[%!]\s*$/.test(linePrefix) || word.word.length === 0) {
        return {
          suggestions: snippets.map((snippet) => ({
            label: snippet.label,
            kind: monaco.languages.CompletionItemKind.Snippet,
            detail: snippet.detail,
            documentation: snippet.doc,
            insertText: snippet.insertText,
            insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
            range,
            sortText: `z_${snippet.label}`,
          })),
        };
      }
      return { suggestions: snippets.filter((snippet) => snippet.label.toLowerCase().startsWith(word.word.toLowerCase()) || snippet.label.includes(word.word)).map((snippet) => ({
        label: snippet.label,
        kind: monaco.languages.CompletionItemKind.Snippet,
        detail: snippet.detail,
        documentation: snippet.doc,
        insertText: snippet.insertText,
        insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
        range,
        sortText: `z_${snippet.label}`,
      })) };
    },
  });

  registerTemplateCompletions(monaco);
  registerSqlCompletions(monaco);
}

function registerSqlCompletions(monaco) {
  const keywords = ['SELECT', 'FROM', 'WHERE', 'GROUP BY', 'ORDER BY', 'LIMIT', 'JOIN', 'LEFT JOIN', 'ON', 'INSERT INTO', 'UPDATE', 'DELETE FROM', 'CREATE TABLE', 'DROP TABLE', 'COUNT(*)', 'SUM(', 'AVG(', 'AS'];
  monaco.languages.registerCompletionItemProvider('sql', {
    triggerCharacters: [],
    provideCompletionItems(model, position) {
      const word = model.getWordUntilPosition(position);
      const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
      return {
        suggestions: keywords.map((kw) => ({
          label: kw,
          kind: monaco.languages.CompletionItemKind.Keyword,
          insertText: kw,
          range,
          sortText: `z_${kw}`,
        })),
      };
    },
  });
}

// ---- "!" template expansion -------------------------------------------------

const TEMPLATE_LANGUAGES = ['python', 'html', 'css', 'javascript', 'typescript', 'markdown', 'plaintext'];

function registerTemplateCompletions(monaco) {
  for (const language of TEMPLATE_LANGUAGES) {
    monaco.languages.registerCompletionItemProvider(language, {
      triggerCharacters: ['!'],
      provideCompletionItems(model, position) {
        const before = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
        const match = before.match(/^(\s*)(![A-Za-z0-9]*)$/);
        if (!match) return { suggestions: [] };
        const typed = match[2].toLowerCase();
        const startColumn = match[1].length + 1;
        const range = new monaco.Range(position.lineNumber, startColumn, position.lineNumber, position.column);
        const suggestions = [];
        for (const template of TEMPLATES) {
          for (const trigger of template.triggers) {
            if (!trigger.startsWith(typed)) continue;
            suggestions.push({
              label: trigger,
              kind: monaco.languages.CompletionItemKind.Snippet,
              detail: template.title,
              documentation: `${template.description} Press Enter on the trigger line to expand it.`,
              insertText: template.code,
              filterText: trigger,
              sortText: trigger === '!' ? '0' : `1_${trigger}`,
              range,
            });
          }
        }
        return { suggestions };
      },
    });
  }
}

// Replaces the current trigger line (`!`, `!css`, `!py`, ...) with its
// boilerplate. Returns true when an expansion happened.
export function tryExpandTemplate(editor) {
  const monaco = window.monaco;
  if (!monaco || !editor) return false;
  let model;
  let position;
  try {
    model = editor.getModel();
    position = editor.getPosition();
  } catch (err) {
    return false;
  }
  if (!model || !position) return false;
  const lineText = model.getLineContent(position.lineNumber);
  const template = findTemplateForLine(lineText);
  if (!template) return false;
  const result = expandTemplateText(model.getValue(), position.lineNumber, template);
  if (!result) return false;
  editor.pushUndoStop();
  editor.executeEdits('pyforge-template', [{
    range: model.getFullModelRange(),
    text: result.text,
    forceMoveMarkers: true,
  }]);
  const endPosition = { lineNumber: result.cursorLine, column: result.cursorColumn };
  editor.setPosition(endPosition);
  try {
    editor.revealPositionInCenterIfOutsideViewport(endPosition);
  } catch (err) {
    /* ignore */
  }
  editor.pushUndoStop();
  if (typeof editor.focus === 'function') editor.focus();
  return true;
}

// Capture-phase Enter handler: Monaco never sees the Enter when a trigger line
// is expanded, so no stray newline is inserted.
function bindTemplateEntry(editor, container) {
  if (!container) return;
  container.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return;
    if (event.defaultPrevented) return;
    if (typeof editor.hasTextFocus === 'function' && !editor.hasTextFocus()) return;
    let model;
    let position;
    try {
      model = editor.getModel();
      position = editor.getPosition();
    } catch (err) {
      return;
    }
    if (!model || !position) return;
    if (!findTemplateForLine(model.getLineContent(position.lineNumber))) return;
    if (tryExpandTemplate(editor)) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);
}

function baseOptions(language, extra = {}) {
  return {
    value: '',
    language,
    automaticLayout: true,
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    wordWrap: 'on',
    wrappingIndent: 'indent',
    lineNumbersMinChars: 2,
    lineDecorationsWidth: 12,
    lineNumbersPadding: 8,
    glyphMargin: false,
    folding: false,
    renderLineHighlight: 'line',
    renderLineHighlightOnlyWhenFocus: true,
    overviewRulerLanes: 0,
    hideCursorInOverviewRuler: true,
    fontSize: 13.5,
    lineHeight: 21,
    fontFamily: MONACO_FONT,
    fontLigatures: true,
    tabSize: 4,
    insertSpaces: true,
    detectIndentation: false,
    padding: { top: 10, bottom: 10 },
    quickSuggestions: { other: true, comments: false, strings: false },
    quickSuggestionsDelay: 100,
    suggestOnTriggerCharacters: true,
    acceptSuggestionOnEnter: 'smart',
    tabCompletion: 'on',
    wordBasedSuggestions: 'currentDocument',
    suggest: { showIcons: false },
    parameterHints: { enabled: true },
    bracketPairColorization: { enabled: true },
    guides: { bracketPairs: 'active', indentation: true },
    cursorBlinking: 'smooth',
    cursorSmoothCaretAnimation: 'on',
    smoothScrolling: true,
    fixedOverflowWidgets: true,
    stopRenderingLineAfter: 20000,
    ...extra,
  };
}

// ---- debugger breakpoints ---------------------------------------------------

export function getEditorBreakpoints(editor) {
  return Array.isArray(editor && editor._pfBreakpoints) ? editor._pfBreakpoints.slice() : [];
}

export function setEditorBreakpoints(editor, lines = []) {
  if (!editor) return [];
  const monaco = window.monaco;
  const clean = Array.from(new Set((lines || []).map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0))).sort((a, b) => a - b);
  editor._pfBreakpoints = clean;
  if (!monaco) return clean;
  const decorations = clean.map((line) => ({
    range: new monaco.Range(line, 1, line, 1),
    options: {
      glyphMarginClassName: 'pf-breakpoint-glyph',
      glyphMarginHoverMessage: { value: 'Breakpoint — click to remove' },
      stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
    },
  }));
  try {
    if (editor._pfBreakpointCollection) editor._pfBreakpointCollection.set(decorations);
    else editor._pfBreakpointCollection = editor.createDecorationsCollection(decorations);
  } catch (err) {
    try {
      editor.deltaDecorations(editor._pfBreakpointIds || [], decorations);
    } catch (err2) { /* ignore */ }
  }
  return clean;
}

function toggleEditorBreakpoint(editor, lineNumber) {
  const current = getEditorBreakpoints(editor);
  const next = current.includes(lineNumber)
    ? current.filter((n) => n !== lineNumber)
    : [...current, lineNumber];
  return setEditorBreakpoints(editor, next);
}

export function setEditorLanguage(editor, language) {
  const monaco = window.monaco;
  if (!monaco || !editor) return;
  const model = editor.getModel();
  if (model) monaco.editor.setModelLanguage(model, language === 'markdown' ? 'markdown' : language);
}

// Editor for notebook cells: grows to fit content, no scrollbars of its own.
export function createCellEditor(container, { value = '', language = 'python', readOnly = false, ariaLabel = 'Code cell', onFocus = null, breakpoints = [], onBreakpointChange = null } = {}) {
  const monaco = window.monaco;
  if (!monaco) throw new Error('Monaco is not loaded.');
  const isCode = language !== 'markdown';
  const editor = monaco.editor.create(container, baseOptions(language, {
    value,
    readOnly,
    glyphMargin: isCode,
    scrollbar: { vertical: 'hidden', horizontal: 'hidden', alwaysConsumeMouseWheel: false, handleMouseWheel: false },
    scrollbarAlwaysConsumeMouseWheel: false,
    ariaLabel,
    cursorWidth: 2,
    lineNumbers: isCode ? 'on' : 'off',
  }));

  const resize = () => {
    const height = Math.max(editor.getContentHeight(), 42);
    if (container.style.height !== `${height}px`) {
      container.style.height = `${height}px`;
      editor.layout();
    }
  };
  editor.onDidContentSizeChange(resize);
  resize();

  if (isCode) {
    editor._pfBreakpoints = [];
    setEditorBreakpoints(editor, breakpoints);
    editor.onMouseDown((event) => {
      if (!event || !event.target) return;
      if (event.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) return;
      const line = event.target.position ? event.target.position.lineNumber : null;
      if (!line) return;
      const next = toggleEditorBreakpoint(editor, line);
      if (typeof onBreakpointChange === 'function') onBreakpointChange(next);
    });
  }

  // Shift/Ctrl/Alt+Enter are handled once, centrally, in app.js. Per-editor
  // addCommand registrations collide across multiple standalone editors
  // (the last created editor wins), which ran the wrong cell.
  if (isCode) bindTemplateEntry(editor, container);
  if (onFocus) editor.onDidFocusEditorText(() => onFocus());
  editor.onDidFocusEditorWidget(() => {
    container.classList.add('focused');
  });
  editor.onDidBlurEditorWidget(() => {
    container.classList.remove('focused');
  });
  return editor;
}

// Full-height editor for text files (Python scripts, CSV, JSON, notes...).
export function createFileEditor(container, { value = '', language = 'plaintext', readOnly = false, ariaLabel = 'File editor', onSave = null, onRun = null } = {}) {
  const monaco = window.monaco;
  if (!monaco) throw new Error('Monaco is not loaded.');
  const editor = monaco.editor.create(container, baseOptions(language, {
    value,
    readOnly,
    ariaLabel,
    lineNumbers: 'on',
    scrollbar: { vertical: 'auto', horizontal: 'auto', alwaysConsumeMouseWheel: false, handleMouseWheel: true, useShadows: false, verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
    cursorWidth: 2,
  }));
  bindTemplateEntry(editor, container);
  if (onSave) editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => onSave());
  if (onRun) {
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => {
      if (tryExpandTemplate(editor)) return;
      onRun();
    });
  }
  return editor;
}

export function setMonacoTheme(themeName) {
  const monaco = window.monaco;
  if (!monaco) return;
  const name = themeName === 'light' ? EDITOR_THEME.light : EDITOR_THEME.dark;
  monaco.editor.setTheme(name);
}

export function layoutEditor(editor) {
  if (!editor) return;
  try {
    editor.layout();
  } catch (err) { /* editor was disposed */ }
}

export function autoSizeCellEditor(editor, container) {
  if (!editor) return;
  try {
    const height = Math.max(editor.getContentHeight(), 42);
    container.style.height = `${height}px`;
    editor.layout();
  } catch (err) { /* disposed */ }
}
