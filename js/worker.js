// PyForge runtime worker (classic worker).
// Loads Pyodide, runs Python/JS/SQL cells, streams output, handles input()
// through a SharedArrayBuffer, supports the debugger pause loop, per-notebook
// kernels, tests, widgets and installs packages with micropip on demand.

importScripts(new URL('py-prelude.js', self.location.href).href);

let pyodide = null;
let pf = null;
const kernels = new Map();
let stdinCtrl = null;
let stdinData = null;
let interruptBuf = null;
let debugCtl = null;
let currentRunId = null;
let currentCellId = null;
let currentKernelId = 'default';
let streamSink = null;
let importToPypi = {};
let initialized = false;

const stdoutDecoder = new TextDecoder();
const stderrDecoder = new TextDecoder();

function post(message) {
  self.postMessage(message);
}

function status(phase, detail) {
  post({ type: 'status', phase, detail: detail || '' });
}

function mapToPypi(name) {
  const raw = String(name || '').trim();
  const lower = raw.toLowerCase();
  return importToPypi[lower] || importToPypi[lower.replace(/_/g, '-')] || importToPypi[lower.replace(/-/g, '_')] || raw;
}

function freshNamespace() {
  return pyodide.runPython("dict(__name__='__main__')");
}

function ensureKernel(kernelId) {
  const id = String(kernelId || 'default');
  let entry = kernels.get(id);
  if (!entry) {
    entry = { id, ns: freshNamespace() };
    kernels.set(id, entry);
  }
  return entry;
}

// Blocks inside the Python trace callback until the main thread writes a
// command (1 step, 2 continue, 3 stop) into the shared debug control buffer.
globalThis.__pfDebugPause = (infoJson) => {
  if (!debugCtl) return 2;
  let info = {};
  try { info = JSON.parse(String(infoJson || '{}')); } catch (err) { info = {}; }
  try { Atomics.store(debugCtl, 0, 0); } catch (err) { return 2; }
  post({
    type: 'debug-pause',
    id: currentRunId,
    cellId: currentCellId,
    kernelId: currentKernelId,
    filename: info.filename || '',
    lineno: info.lineno || 0,
    line: info.line || '',
    locals: info.locals || {},
  });
  try {
    Atomics.wait(debugCtl, 0, 0);
  } catch (err) {
    return 2;
  }
  const cmd = Atomics.load(debugCtl, 0);
  Atomics.store(debugCtl, 0, 0);
  return cmd;
};

// Translate notebook pip magics before execution. Returns the cleaned code plus
// the package specs that must be installed before the code runs.
function preprocessCode(code) {
  const installs = [];
  const out = [];
  const lines = String(code == null ? '' : code).split('\n');
  for (const line of lines) {
    const pip = line.match(/^\s*[%!]\s*(?:pip3?|python3?\s+-m\s+pip)\s+install\s+(.+?)\s*$/);
    if (pip) {
      out.push('# [pyforge] ' + line.trim());
      const commentFree = pip[1].replace(/\s+#.*$/, '');
      for (let token of commentFree.split(/\s+/)) {
        token = token.replace(/^['"]|['"]$/g, '');
        if (!token || token.startsWith('-') || token === '.') continue;
        installs.push(token);
      }
      continue;
    }
    if (/^\s*%(matplotlib)\b/.test(line)) {
      out.push('# [pyforge] ' + line.trim());
      continue;
    }
    out.push(line);
  }
  return { code: out.join('\n'), installs };
}

function isSqlCell(message) {
  if (String(message.language || '').toLowerCase() === 'sql') return true;
  const lines = String(message.code || '').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    return trimmed.toLowerCase().startsWith('%%sql');
  }
  return false;
}

function installFailureOutput(result) {
  let message = 'Package installation failed.';
  if (result && Array.isArray(result.blocked) && result.blocked.length) {
    message = result.blocked.map((b) => b.message).join('\n\n');
  } else if (result && result.error) {
    message = String(result.error);
  }
  const lines = message.split('\n');
  return {
    output_type: 'error',
    ename: 'ImportError',
    evalue: lines[0],
    traceback: lines,
  };
}

async function handleInit(m) {
  // Buffers arrive as null on pages that are not cross-origin isolated.
  stdinCtrl = m.stdinCtrl ? new Int32Array(m.stdinCtrl) : null;
  stdinData = m.stdinData ? new Uint8Array(m.stdinData) : null;
  interruptBuf = m.interruptBuf ? new Int32Array(m.interruptBuf) : null;
  debugCtl = m.debugCtl ? new Int32Array(m.debugCtl) : null;
  const stdinAvailable = !!(stdinCtrl && stdinData);
  importToPypi = {};
  for (const [key, value] of Object.entries(m.importToPypi || {})) {
    importToPypi[String(key).toLowerCase()] = value;
  }
  kernels.clear();

  const base = String(m.pyodideBaseUrl || '');
  status('loading', 'Downloading Python runtime…');
  importScripts(base + 'pyodide.js');
  pyodide = await loadPyodide({ indexURL: base });

  pyodide.setStdout({
    write: (buffer) => {
      const text = stdoutDecoder.decode(buffer, { stream: true });
      if (text && streamSink) streamSink('stdout', text);
      return buffer.length;
    },
    isatty: false,
  });
  pyodide.setStderr({
    write: (buffer) => {
      const text = stderrDecoder.decode(buffer, { stream: true });
      if (text && streamSink) streamSink('stderr', text);
      return buffer.length;
    },
    isatty: false,
  });
  pyodide.setStdin({
    stdin: () => {
      if (!stdinAvailable) return null;
      Atomics.store(stdinCtrl, 0, 0);
      Atomics.store(stdinCtrl, 1, 0);
      post({ type: 'stdin-request', id: currentRunId });
      Atomics.wait(stdinCtrl, 0, 0);
      const flag = Atomics.load(stdinCtrl, 0);
      if (flag === 2) return null;
      const length = Atomics.load(stdinCtrl, 1);
      return new TextDecoder().decode(stdinData.slice(0, length));
    },
    isatty: true,
  });
  if (interruptBuf) pyodide.setInterruptBuffer(interruptBuf);

  status('loading', 'Starting the Python kernel…');
  pyodide.globals.set('__pf_prelude_src', self.PYFORGE_PY_PRELUDE);
  pyodide.runPython(`
import sys, types
_m = types.ModuleType("_pyforge")
sys.modules["_pyforge"] = _m
exec(compile(__pf_prelude_src, "<pyforge-prelude>", "exec"), _m.__dict__)
`);
  pyodide.globals.delete('__pf_prelude_src');
  pf = pyodide.pyimport('_pyforge');
  pf.setup();
  pf.configure(JSON.stringify({
    blocked: m.blocked || {},
    stdin_available: stdinAvailable,
    cwd: '/home/pyodide',
  }));

  status('loading', 'Loading package installer (micropip)…');
  await pyodide.loadPackage('micropip');

  ensureKernel('default');
  const pyVersion = pyodide.runPython('import sys; sys.version.split()[0]');
  initialized = true;
  post({
    type: 'ready',
    pyodideVersion: pyodide.version,
    pythonVersion: String(pyVersion),
    localRuntime: !!m.localRuntime,
  });
}

function errorOutput(ename, message) {
  const lines = String(message || '').split('\n').slice(0, 40);
  return {
    output_type: 'error',
    ename,
    evalue: (lines[lines.length - 1] || ename).slice(0, 300),
    traceback: lines,
  };
}

// ---------- SQL cells: sql.js (SQLite WASM) on the worker thread ----------
// Pyodide 0.29.x ships no sqlite3 module, so SQL cells run against an in-memory
// SQLite database built from the workspace's CSV/TSV files via vendored sql.js.

let sqlJsPromise = null;

function loadSqlJs() {
  if (!sqlJsPromise) {
    sqlJsPromise = (async () => {
      importScripts(new URL('../vendor/sql/sql-wasm.js', self.location.href).href);
      return initSqlJs({
        locateFile: (file) => new URL('../vendor/sql/' + file, self.location.href).href,
      });
    })().catch((err) => {
      sqlJsPromise = null;
      throw err;
    });
  }
  return sqlJsPromise;
}

function sqlIdent(name) {
  return '"' + String(name).replace(/"/g, '""') + '"';
}

function sqlHtmlEscape(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function splitSqlStatements(sql) {
  const stmts = [];
  let buf = '';
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;
  let i = 0;
  const n = sql.length;
  const pushBuf = (ch) => { buf += ch; };
  while (i < n) {
    const ch = sql[i];
    const nxt = i + 1 < n ? sql[i + 1] : '';
    if (inLineComment) {
      pushBuf(ch);
      if (ch === '\n') inLineComment = false;
      i += 1;
      continue;
    }
    if (inBlockComment) {
      pushBuf(ch);
      if (ch === '*' && nxt === '/') {
        pushBuf(nxt);
        inBlockComment = false;
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }
    if (inSingle) {
      pushBuf(ch);
      if (ch === "'" && nxt === "'") {
        pushBuf(nxt);
        i += 2;
        continue;
      }
      if (ch === "'") inSingle = false;
      i += 1;
      continue;
    }
    if (inDouble) {
      pushBuf(ch);
      if (ch === '"' && nxt === '"') {
        pushBuf(nxt);
        i += 2;
        continue;
      }
      if (ch === '"') inDouble = false;
      i += 1;
      continue;
    }
    if (ch === '-' && nxt === '-') {
      inLineComment = true;
      pushBuf(ch);
      pushBuf(nxt);
      i += 2;
      continue;
    }
    if (ch === '/' && nxt === '*') {
      inBlockComment = true;
      pushBuf(ch);
      pushBuf(nxt);
      i += 2;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      pushBuf(ch);
      i += 1;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      pushBuf(ch);
      i += 1;
      continue;
    }
    if (ch === ';') {
      const stmt = buf.trim();
      if (stmt) stmts.push(stmt);
      buf = '';
      i += 1;
      continue;
    }
    pushBuf(ch);
    i += 1;
  }
  const tail = buf.trim();
  if (tail) stmts.push(tail);
  return stmts;
}

function parseDelimited(text, delimiter) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const src = String(text).replace(/^\uFEFF/, '');
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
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
      i += 1;
      continue;
    }
    if (ch === delimiter) {
      row.push(field);
      field = '';
      i += 1;
      continue;
    }
    if (ch === '\r') {
      if (src[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i += 1;
      continue;
    }
    if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i += 1;
      continue;
    }
    field += ch;
    i += 1;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function safeWorkspaceRel(rel) {
  const raw = String(rel || '').replace(/\\/g, '/');
  if (!raw || raw.startsWith('/')) return null;
  const parts = [];
  for (const part of raw.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') return null;
    parts.push(part);
  }
  return parts.length ? parts.join('/') : null;
}

function loadWorkspaceCsvTables(db, files) {
  const loaded = [];
  const seen = new Set();
  const entries = Object.entries(files || {})
    .map(([rel, content]) => [safeWorkspaceRel(rel), content])
    .filter(([rel]) => !!rel)
    .sort((a, b) => a[0].localeCompare(b[0]));
  for (const [rel, content] of entries) {
    const lower = rel.toLowerCase();
    if (!lower.endsWith('.csv') && !lower.endsWith('.tsv')) continue;
    const parts = rel.split('/');
    if (parts.some((p) => p.startsWith('.'))) continue;
    const base = parts[parts.length - 1].replace(/\.[^.]+$/, '');
    let table = base.replace(/[^A-Za-z0-9_]/g, '_').replace(/^_+|_+$/g, '') || 'data';
    if (/^\d/.test(table)) table = 't_' + table;
    if (/^sqlite_/i.test(table)) table = 't_' + table;
    let candidate = table;
    let suffix = 2;
    while (seen.has(candidate.toLowerCase())) {
      candidate = `${table}_${suffix}`;
      suffix += 1;
    }
    table = candidate;
    seen.add(table.toLowerCase());
    const text = String(content == null ? '' : content);
    if (text.length > 1500000) continue;
    try {
      const rows = parseDelimited(text, lower.endsWith('.tsv') ? '\t' : ',');
      if (!rows.length) continue;
      const header = rows[0];
      if (!header.length) continue;
      const cols = [];
      const used = new Set();
      for (let idx = 0; idx < Math.min(header.length, 200); idx += 1) {
        let clean = String(header[idx] == null ? '' : header[idx]).trim().replace(/\s+/g, '_') || `col_${idx + 1}`;
        const baseCol = clean;
        let n2 = 2;
        while (used.has(clean.toLowerCase())) {
          clean = `${baseCol}_${n2}`;
          n2 += 1;
        }
        used.add(clean.toLowerCase());
        cols.push(clean);
      }
      const colSql = cols.map((c) => `${sqlIdent(c)} TEXT`).join(', ');
      db.run(`CREATE TABLE ${sqlIdent(table)} (${colSql})`);
      const placeholders = cols.map(() => '?').join(', ');
      const insertSql = `INSERT INTO ${sqlIdent(table)} VALUES (${placeholders})`;
      for (let r = 1; r < rows.length; r += 1) {
        const row = rows[r];
        if (row.length === 1 && row[0] === '') continue;
        const values = cols.map((_, idx) => {
          const v = row[idx];
          return v == null ? '' : String(v);
        });
        db.run(insertSql, values);
      }
      loaded.push(table);
    } catch (err) {
      // A malformed or oversized CSV must not kill the whole SQL cell.
    }
  }
  return loaded;
}

function sqlHtmlTable(columns, rows) {
  const head = columns.map((c) => `<th>${sqlHtmlEscape(c)}</th>`).join('');
  const body = rows.map((row) => {
    const cells = row.map((value) => {
      let text = value == null ? '' : String(value);
      if (text.length > 300) text = text.slice(0, 297) + '...';
      return `<td>${sqlHtmlEscape(text)}</td>`;
    }).join('');
    return `<tr>${cells}</tr>`;
  }).join('');
  return `<div class="pf-sql-result"><table class="pf-data-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

function sqlPlainTable(columns, rows) {
  const lines = [columns.map((c) => String(c)).join('\t')];
  for (const row of rows) {
    const cells = row.map((value) => {
      let text = value == null ? '' : String(value);
      if (text.length > 300) text = text.slice(0, 297) + '...';
      return text.replace(/\t/g, ' ').replace(/\n/g, ' ');
    });
    lines.push(cells.join('\t'));
  }
  return lines.join('\n');
}

async function runSqlCell(sql, files) {
  let SQL;
  try {
    SQL = await loadSqlJs();
  } catch (err) {
    return {
      ok: false,
      outputs: [errorOutput('SQLError', 'Could not load the SQL engine: ' + String((err && err.message) || err))],
    };
  }
  let text = String(sql == null ? '' : sql);
  const lines = text.split('\n');
  if (lines.length && lines[0].trim().toLowerCase().startsWith('%%sql')) {
    text = lines.slice(1).join('\n');
  }
  const statements = splitSqlStatements(text);
  const outputs = [];
  let ok = true;
  let db = null;
  try {
    db = new SQL.Database();
    const tables = loadWorkspaceCsvTables(db, files);
    if (tables.length) {
      outputs.push({ output_type: 'stream', name: 'stdout', text: 'Loaded tables: ' + tables.join(', ') + '\n' });
    }
    for (const stmt of statements) {
      try {
        const before = db.getRowsModified();
        const results = db.exec(stmt);
        if (results && results.length) {
          for (const res of results) {
            const columns = res.columns || [];
            const allRows = res.values || [];
            const rows = allRows.slice(0, 500);
            const more = allRows.length > 500;
            let html = sqlHtmlTable(columns, rows);
            if (more) html += '<p class="sql-note">Showing first 500 rows.</p>';
            let plain = sqlPlainTable(columns, rows);
            if (more) plain += '\n… showing first 500 rows';
            outputs.push({
              output_type: 'display_data',
              data: { 'text/html': html, 'text/plain': plain },
              metadata: {},
            });
          }
        } else {
          // sql.js reports rows changed via getRowsModified() for the last statement.
          const changed = db.getRowsModified();
          outputs.push({ output_type: 'stream', name: 'stdout', text: `OK (${changed >= 0 ? changed : 0} rows affected)\n` });
        }
      } catch (err) {
        ok = false;
        const message = String((err && err.message) || err);
        outputs.push({
          output_type: 'error',
          ename: 'SQLError',
          evalue: message,
          traceback: ['SQLError: ' + message],
        });
        break;
      }
    }
  } catch (err) {
    ok = false;
    const message = String((err && err.message) || err);
    outputs.push({
      output_type: 'error',
      ename: 'SQLError',
      evalue: message,
      traceback: ['SQLError: ' + message],
    });
  } finally {
    if (db) {
      try { db.close(); } catch (err) { /* ignore */ }
    }
  }
  if (!statements.length) {
    outputs.push({ output_type: 'stream', name: 'stdout', text: 'No SQL statement to run.\n' });
  }
  return { ok, outputs };
}

async function handleRun(m) {
  if (!initialized) throw new Error('Runtime is not ready.');
  currentRunId = m.id;
  currentCellId = m.cellId;
  currentKernelId = String(m.kernelId || 'default');
  const startedAt = performance.now();
  if (interruptBuf) {
    try { Atomics.store(interruptBuf, 0, 0); } catch (err) { /* ignore */ }
  }

  const streamEntries = [];
  streamSink = (name, text) => {
    const last = streamEntries[streamEntries.length - 1];
    if (last && last.output_type === 'stream' && last.name === name) {
      last.text += text;
    } else {
      streamEntries.push({ output_type: 'stream', name, text });
    }
    post({ type: 'stream', id: m.id, cellId: m.cellId, kernelId: currentKernelId, name, text });
  };

  let parsedOutputs = [];
  let ok = true;
  let fsFiles = {};
  let debugApplied = false;

  try {
    try {
      pf.fs_write_files(JSON.stringify(m.files || {}));
    } catch (err) {
      // File sync failures should never stop a run.
      console.error('[pyforge] workspace file sync failed:', (err && err.message) || err, Object.keys(m.files || {}));
    }

    if (isSqlCell(m)) {
      let result;
      try {
        result = await runSqlCell(m.code || '', m.files || {});
      } catch (err) {
        result = { ok: false, outputs: [errorOutput('SQLError', String((err && err.message) || err))] };
      }
      ok = !!result.ok;
      parsedOutputs = result.outputs || [];
    } else {
      const prepared = preprocessCode(m.code || '');

      if (prepared.installs.length) {
        status('installing', 'Installing ' + prepared.installs.join(', ') + '…');
        const result = JSON.parse(await pf.install_packages(JSON.stringify(prepared.installs)));
        if (!result.ok) {
          parsedOutputs = [installFailureOutput(result)];
          ok = false;
          throw { __pfHandled: true };
        }
        post({ type: 'packages-changed', installed: prepared.installs });
      }

      pf.clear_pip_failures();

      if (prepared.code.trim()) {
        let mods = [];
        try {
          mods = JSON.parse(pf.scan_imports(prepared.code));
        } catch (err) {
          mods = [];
        }

        try {
          await pyodide.loadPackagesFromImports(prepared.code, {
            messageCallback: (msg) => status('loading', String(msg)),
          });
        } catch (err) {
          // A package listed in the lockfile may be missing from a local mirror;
          // the micropip pass below gets another shot at it.
        }

        let missing = [];
        try {
          missing = JSON.parse(pf.missing_modules(JSON.stringify(mods)));
        } catch (err) {
          missing = [];
        }

        for (const mod of missing) {
          const pypiName = mapToPypi(mod);
          status('installing', 'Installing ' + pypiName + ' from PyPI…');
          let result;
          try {
            result = JSON.parse(await pf.install_packages(JSON.stringify([pypiName])));
          } catch (err) {
            result = { ok: false, blocked: [], installed: [], error: String((err && err.message) || err) };
          }
          if (result.ok) {
            post({ type: 'packages-changed', installed: [pypiName] });
          } else if (result.blocked && result.blocked.length) {
            pf.set_pip_failure(mod, result.blocked[0].message);
          } else {
            pf.set_pip_failure(mod, result.error || 'micropip could not install this package.');
          }
        }

        const filename = m.filename || '<cell ' + m.executionCount + '>';
        const ns = m.freshNamespace ? freshNamespace() : ensureKernel(currentKernelId).ns;
        if (m.debug && debugCtl) {
          const breakpoints = {};
          const lines = Array.isArray(m.breakpoints) ? m.breakpoints : [];
          breakpoints[filename] = lines;
          pf.set_debug(JSON.stringify({
            enabled: true,
            step: !!m.debugStep || lines.length === 0,
            breakpoints,
          }));
          debugApplied = true;
        }
        pyodide.globals.set('__pf_code', prepared.code);
        pyodide.globals.set('__pf_filename', filename);
        pyodide.globals.set('__pf_ns', ns);
        pyodide.globals.set('__pf_count', m.executionCount);
        let resultJson;
        try {
          resultJson = await pyodide.runPythonAsync('import _pyforge\nawait _pyforge.run_cell(__pf_code, __pf_filename, __pf_ns, __pf_count)');
        } catch (err) {
          const message = String((err && err.message) || err);
          const lines = message.split('\n').slice(0, 40);
          resultJson = JSON.stringify({
            ok: false,
            outputs: [{
              output_type: 'error',
              ename: 'RuntimeError',
              evalue: (lines[lines.length - 1] || 'Runtime error').slice(0, 300),
              traceback: lines,
            }],
          });
        } finally {
          if (debugApplied) {
            try { pf.set_debug('{"enabled": false}'); } catch (err) { /* ignore */ }
          }
          for (const key of ['__pf_code', '__pf_filename', '__pf_ns', '__pf_count']) {
            try { pyodide.globals.delete(key); } catch (err) { /* ignore */ }
          }
        }
        const parsed = JSON.parse(resultJson);
        ok = !!parsed.ok;
        parsedOutputs = parsed.outputs || [];
      } else if (prepared.installs.length) {
        parsedOutputs = [{ output_type: 'stream', name: 'stdout', text: 'Installed: ' + prepared.installs.join(', ') + '\n' }];
      }
    }

    try {
      fsFiles = JSON.parse(pf.fs_read_files());
    } catch (err) {
      fsFiles = {};
    }
  } catch (err) {
    if (!(err && err.__pfHandled)) {
      const message = String((err && err.message) || err);
      const lines = message.split('\n').slice(0, 40);
      parsedOutputs = [{
        output_type: 'error',
        ename: 'RuntimeError',
        evalue: (lines[lines.length - 1] || 'Runtime error').slice(0, 300),
        traceback: lines,
      }];
      ok = false;
    }
  } finally {
    if (debugApplied) {
      try { pf.set_debug('{"enabled": false}'); } catch (err) { /* ignore */ }
    }
    streamSink = null;
    currentRunId = null;
    currentCellId = null;
  }

  post({
    type: 'run-result',
    id: m.id,
    cellId: m.cellId,
    kernelId: currentKernelId,
    ok,
    outputs: streamEntries.concat(parsedOutputs),
    executionCount: m.executionCount,
    durationMs: Math.round(performance.now() - startedAt),
    fsFiles,
  });
}

async function handleRunTests(m) {
  let result;
  try {
    result = JSON.parse(pf.run_tests(JSON.stringify(m.files || {})));
  } catch (err) {
    result = {
      ok: false,
      tests: [],
      summary: { total: 0, passed: 0, failed: 0, errors: 1, skipped: 0, files: 0, timeMs: 0, successful: false },
      error: String((err && err.message) || err),
      output: '',
      note: '',
    };
  }
  post({
    type: 'tests-result',
    id: m.id,
    ok: !!result.ok,
    tests: result.tests || [],
    summary: result.summary || {},
    output: result.output || '',
    note: result.note || '',
    error: result.error || null,
  });
}

function handleWidgetEvent(m) {
  let result = { outputs: [], group: null, widget: null };
  try {
    if (pf) result = JSON.parse(pf.widget_event(JSON.stringify(m.payload || {})));
  } catch (err) {
    result = { outputs: [], group: null, widget: null, error: String((err && err.message) || err) };
  }
  post({
    type: 'widget-result',
    id: m.id,
    widgetId: (m.payload && m.payload.id) || null,
    outputs: result.outputs || [],
    group: result.group || null,
    widget: result.widget || null,
    groupWidget: result.group_widget || null,
  });
}

function handleResetKernel(m) {
  const kernelId = String(m.kernelId || 'default');
  if (!initialized) {
    post({ type: 'kernel-reset', id: m.id, kernelId, ok: false });
    return;
  }
  const wasIdle = kernels.get(kernelId);
  if (wasIdle && wasIdle.ns) {
    try { wasIdle.ns.destroy(); } catch (err) { /* pythonproxy destroy may not exist */ }
  }
  kernels.set(kernelId, { id: kernelId, ns: freshNamespace() });
  post({ type: 'kernel-reset', id: m.id, kernelId, ok: true });
}

async function handleInstall(m) {
  let result;
  try {
    result = JSON.parse(await pf.install_packages(JSON.stringify(m.specs || [])));
  } catch (err) {
    result = { ok: false, blocked: [], installed: [], error: String((err && err.message) || err) };
  }
  post({
    type: 'install-result',
    id: m.id,
    ok: !!result.ok,
    blocked: result.blocked || [],
    installed: result.installed || [],
    error: result.error || null,
  });
  if (result.ok) post({ type: 'packages-changed', installed: result.installed || m.specs || [] });
}

function handleList(m) {
  let packages = [];
  try {
    packages = JSON.parse(pf.list_packages());
  } catch (err) {
    packages = [];
  }
  post({ type: 'packages', id: m.id, packages });
}

function handleInspect(m) {
  let items = [];
  try {
    if (initialized && pf) {
      const entry = kernels.get(String(m.kernelId || 'default'));
      if (entry && entry.ns) {
        pyodide.globals.set('__pf_inspect_ns', entry.ns);
        const raw = pyodide.runPython('import _pyforge\n_pyforge.inspect_namespace(__pf_inspect_ns)');
        pyodide.globals.delete('__pf_inspect_ns');
        items = JSON.parse(raw);
      }
    }
  } catch (err) {
    items = [];
  }
  post({ type: 'inspect-result', id: m.id, items });
}

self.onmessage = async (event) => {
  const message = event.data || {};
  try {
    if (message.type === 'init') {
      await handleInit(message);
    } else if (message.type === 'run') {
      await handleRun(message);
    } else if (message.type === 'run-tests') {
      await handleRunTests(message);
    } else if (message.type === 'widget-event') {
      handleWidgetEvent(message);
    } else if (message.type === 'reset-kernel') {
      handleResetKernel(message);
    } else if (message.type === 'install') {
      await handleInstall(message);
    } else if (message.type === 'list') {
      handleList(message);
    } else if (message.type === 'inspect') {
      handleInspect(message);
    }
  } catch (err) {
    post({
      type: 'fatal',
      message: String((err && err.stack) || err),
      requestId: message.id || null,
    });
  }
};
