// PyForge runtime worker (classic worker).
// Loads Pyodide, runs Python cells, streams output, handles input() through
// a SharedArrayBuffer, auto-loads bundled packages and installs pure-Python
// packages with micropip on demand.

importScripts(new URL('py-prelude.js', self.location.href).href);

let pyodide = null;
let pf = null;
let userNs = null;
let stdinCtrl = null;
let stdinData = null;
let interruptBuf = null;
let currentRunId = null;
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
  const stdinAvailable = !!(stdinCtrl && stdinData);
  importToPypi = {};
  for (const [key, value] of Object.entries(m.importToPypi || {})) {
    importToPypi[String(key).toLowerCase()] = value;
  }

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

  userNs = pyodide.runPython("dict(__name__='__main__')");
  const pyVersion = pyodide.runPython('import sys; sys.version.split()[0]');
  initialized = true;
  post({
    type: 'ready',
    pyodideVersion: pyodide.version,
    pythonVersion: String(pyVersion),
    localRuntime: !!m.localRuntime,
  });
}

async function handleRun(m) {
  if (!initialized) throw new Error('Runtime is not ready.');
  currentRunId = m.id;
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
    post({ type: 'stream', id: m.id, cellId: m.cellId, name, text });
  };

  let parsedOutputs = [];
  let ok = true;
  let fsFiles = {};

  try {
    try {
      pf.fs_write_files(JSON.stringify(m.files || {}));
    } catch (err) {
      // File sync failures should never stop a run.
      console.error('[pyforge] workspace file sync failed:', (err && err.message) || err, Object.keys(m.files || {}));
    }

    const prepared = preprocessCode(m.code || '');

    if (prepared.installs.length) {
      status('installing', 'Installing ' + prepared.installs.join(', ') + '…');
      const result = JSON.parse(await pf.install_packages(JSON.stringify(prepared.installs)));
      if (!result.ok) {
        parsedOutputs = [installFailureOutput(result)];
        ok = false;
        throw { __pfHandled: true };
      }
      post({ type: 'packages-changed' });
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
          post({ type: 'packages-changed' });
        } else if (result.blocked && result.blocked.length) {
          pf.set_pip_failure(mod, result.blocked[0].message);
        } else {
          pf.set_pip_failure(mod, result.error || 'micropip could not install this package.');
        }
      }

      const filename = m.filename || '<cell ' + m.executionCount + '>';
      const ns = m.freshNamespace ? pyodide.runPython("dict(__name__='__main__')") : userNs;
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
    streamSink = null;
    currentRunId = null;
  }

  post({
    type: 'run-result',
    id: m.id,
    cellId: m.cellId,
    ok,
    outputs: streamEntries.concat(parsedOutputs),
    executionCount: m.executionCount,
    durationMs: Math.round(performance.now() - startedAt),
    fsFiles,
  });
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
  if (result.ok) post({ type: 'packages-changed' });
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
    if (userNs && pf) {
      pyodide.globals.set('__pf_inspect_ns', userNs);
      const raw = pyodide.runPython('import _pyforge\n_pyforge.inspect_namespace(__pf_inspect_ns)');
      pyodide.globals.delete('__pf_inspect_ns');
      items = JSON.parse(raw);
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
