// JavaScript notebook cell support. Cells with language 'javascript' run on the
// main thread in an async function with console output captured and the final
// expression returned as an execute_result, mirroring Python cell outputs.

const JS_KEYWORDS = /^(?:const|let|var|function|class|if|else|for|while|do|switch|case|default|try|catch|finally|throw|return|import|export|async|await|debugger|with)\b/;
const DECL_ONLY = /^(?:const|let|var|function|class|import|export)\b/;

export function normalizeCellLanguage(language) {
  const lang = String(language == null ? '' : language).trim().toLowerCase();
  if (lang === 'javascript' || lang === 'js') return 'javascript';
  if (lang === 'sql' || lang === 'sqlite') return 'sql';
  return 'python';
}

export function monacoLanguageFor(language) {
  const lang = normalizeCellLanguage(language);
  if (lang === 'javascript') return 'javascript';
  if (lang === 'sql') return 'sql';
  return 'python';
}

function findLastStatementLine(lines) {
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')) continue;
    return i;
  }
  return -1;
}

export function wrapJavaScriptSource(source) {
  const text = String(source == null ? '' : source);
  const lines = text.split('\n');
  const idx = findLastStatementLine(lines);
  if (idx < 0) return { body: text, hasReturn: false };
  const raw = lines[idx];
  const indent = raw.match(/^\s*/)[0];
  const stmt = raw.trim();
  if (DECL_ONLY.test(stmt) || JS_KEYWORDS.test(stmt) && !/^(?:return|await|new|typeof|void)\b/.test(stmt)) {
    return { body: text, hasReturn: false };
  }
  if (stmt.endsWith(';') && /^(?:const|let|var)\b/.test(stmt)) return { body: text, hasReturn: false };
  if (!stmt || stmt.endsWith('{') || stmt.endsWith('}') || stmt.startsWith('}')) return { body: text, hasReturn: false };
  lines[idx] = `${indent}return (${stmt.replace(/;\s*$/, '')});`;
  return { body: lines.join('\n'), hasReturn: true };
}

function formatArg(value) {
  if (typeof value === 'string') return value;
  if (value instanceof Error) return value.stack || `${value.name}: ${value.message}`;
  if (value === undefined) return 'undefined';
  if (value === null) return 'null';
  if (typeof value === 'function') return `[Function ${value.name || 'anonymous'}]`;
  if (typeof value === 'object') {
    try {
      const seen = new WeakSet();
      return JSON.stringify(value, (k, v) => {
        if (typeof v === 'object' && v !== null) {
          if (seen.has(v)) return '[Circular]';
          seen.add(v);
        }
        return v;
      }, 2);
    } catch (err) {
      return String(value);
    }
  }
  return String(value);
}

export function formatJsResult(value) {
  if (value && value.nodeType === 1) {
    return { text: `<${value.tagName.toLowerCase()}>`, html: value.outerHTML };
  }
  if (Array.isArray(value) || (value && typeof value === 'object')) {
    return { text: formatArg(value) };
  }
  return { text: typeof value === 'string' ? `'${value}'` : formatArg(value) };
}

function makeOutputs(name, text) {
  if (!text) return null;
  const line = text.endsWith('\n') ? text : `${text}\n`;
  return { output_type: 'stream', name, text: line };
}

// Runs a JavaScript cell. Returns { ok, outputs, durationMs }.
export async function runJavaScriptCell(source, { executionCount = 0, globalScope = globalThis } = {}) {
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const logs = [];
  let logLine = '';
  const pushLog = (name, args) => {
    const text = args.map(formatArg).join(' ');
    if (logLine) {
      logs.push(makeOutputs('stdout', logLine));
      logLine = '';
    }
    logs.push(makeOutputs(name, text));
  };
  const capturedConsole = {
    log: (...args) => pushLog('stdout', args),
    info: (...args) => pushLog('stdout', args),
    debug: (...args) => pushLog('stdout', args),
    warn: (...args) => pushLog('stderr', args),
    error: (...args) => pushLog('stderr', args),
    table: (...args) => pushLog('stdout', args),
    clear: () => { logs.length = 0; },
  };

  const wrapped = wrapJavaScriptSource(source, executionCount);
  const trimmed = String(source == null ? '' : source).trim();
  if (!trimmed) {
    return { ok: true, outputs: [], executionCount, durationMs: 0 };
  }

  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  let fn;
  try {
    // Shadow console inside the cell so logs are captured per run.
    fn = new AsyncFunction('console', `"use strict";\n${wrapped.body}`);
  } catch (err) {
    return {
      ok: false,
      outputs: [{ output_type: 'error', ename: err && err.name ? err.name : 'SyntaxError', evalue: String((err && err.message) || err), traceback: [`${err && err.name ? err.name : 'SyntaxError'}: ${(err && err.message) || err}`] }],
      executionCount,
      durationMs: Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt),
    };
  }

  // Cells share a global scope through window so later cells can see earlier
  // declarations when users write plain scripts. Direct eval inside the async
  // function keeps `let`/`const` local per cell, matching notebook behaviour.
  const outputs = [];
  try {
    const result = await fn.call(globalScope, capturedConsole);
    for (const entry of logs) if (entry) outputs.push(entry);
    if (result !== undefined) {
      const formatted = formatJsResult(result);
      const data = { 'text/plain': formatted.text };
      if (formatted.html) data['text/html'] = formatted.html;
      outputs.push({
        output_type: 'execute_result',
        execution_count: executionCount,
        data,
        metadata: {},
      });
    }
    return {
      ok: true,
      outputs,
      executionCount,
      durationMs: Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt),
    };
  } catch (err) {
    for (const entry of logs) if (entry) outputs.push(entry);
    const name = (err && err.name) || 'Error';
    const message = String((err && err.message) || err);
    const stackLines = String((err && err.stack) || '').split('\n').slice(0, 12);
    outputs.push({
      output_type: 'error',
      ename: name,
      evalue: message,
      traceback: stackLines.length ? stackLines : [`${name}: ${message}`],
    });
    return {
      ok: false,
      outputs,
      executionCount,
      durationMs: Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt),
    };
  }
}
