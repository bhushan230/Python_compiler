// Main-thread client for the Pyodide worker.
// Owns the worker lifecycle, a single FIFO job queue (cells, package installs,
// package listings), shared stdin buffers and the Stop / Restart recovery path.

import {
  BLOCKED_LIBRARIES,
  IMPORT_TO_PYPI,
  resolvePyodideBaseUrl,
} from './config.js';

const STDIN_BUFFER_BYTES = 65536;
const STOP_GRACE_MS = 1800;

export class RuntimeClient {
  constructor(handlers = {}) {
    this.handlers = handlers;
    this.worker = null;
    this.workerReady = false;
    this.queue = [];
    this.busy = false;
    this.current = null;
    this.seq = 0;
    this.execCounter = 0;
    this.stdinCtl = null;
    this.stdinData = null;
    this.interruptBuf = null;
    this.stdinPending = false;
    this.stopTimer = null;
    this.stopRequested = false;
    this.state = 'idle';
    this.detail = '';
    this.info = { pyodideVersion: null, pythonVersion: null, localRuntime: false };
    this.started = false;
  }

  // ---- lifecycle ----------------------------------------------------------

  start() {
    if (this.started) return;
    this.started = true;
    this.boot();
  }

  boot() {
    this.clearStopTimer();
    this.workerReady = false;
    if (this.worker) {
      try { this.worker.terminate(); } catch (err) { /* ignore */ }
      this.worker = null;
    }

    // SharedArrayBuffer only exists on cross-origin isolated pages. Without it
    // the runtime still boots and runs; input() and hard interrupts are disabled.
    const hasSab = typeof SharedArrayBuffer !== 'undefined' && !!window.crossOriginIsolated;
    this.stdinCtl = hasSab ? new SharedArrayBuffer(8) : null;
    this.stdinData = hasSab ? new SharedArrayBuffer(STDIN_BUFFER_BYTES) : null;
    this.interruptBuf = hasSab ? new SharedArrayBuffer(4) : null;
    this.stdinPending = false;

    this.emitStatus('booting', 'Starting Python runtime…');

    let worker;
    try {
      worker = new Worker(new URL('./worker.js', import.meta.url));
    } catch (err) {
      this.failInit(String((err && err.message) || err));
      return;
    }
    this.worker = worker;

    worker.onmessage = (event) => {
      if (this.worker === worker) this.onMessage(event.data || {});
    };
    worker.onerror = (event) => {
      if (this.worker !== worker) return;
      const message = (event && event.message) || 'The Python runtime background worker failed.';
      if (!this.workerReady) {
        this.failInit(message);
      } else {
        this.handleFatal(message);
      }
    };
    worker.onmessageerror = () => {
      if (this.worker !== worker) return;
      this.handleFatal('The runtime sent a message that could not be decoded.');
    };

    const config = window.PYFORGE_CONFIG || {};
    worker.postMessage({
      type: 'init',
      pyodideBaseUrl: resolvePyodideBaseUrl(),
      localRuntime: !!config.localRuntime,
      stdinCtrl: this.stdinCtl,
      stdinData: this.stdinData,
      interruptBuf: this.interruptBuf,
      blocked: BLOCKED_LIBRARIES,
      importToPypi: IMPORT_TO_PYPI,
    });
  }

  failInit(message) {
    if (this.worker) {
      try { this.worker.terminate(); } catch (err) { /* ignore */ }
      this.worker = null;
    }
    this.workerReady = false;
    this.emitStatus('error', message);
    this.handlers.onFatal?.(message);
    this.cancelQueued('Runtime is not available.');
  }

  handleFatal(message) {
    if (this.worker) {
      try { this.worker.terminate(); } catch (err) { /* ignore */ }
      this.worker = null;
    }
    this.workerReady = false;
    this.emitStatus('error', message);
    this.handlers.onFatal?.(message);
    const job = this.current;
    this.current = null;
    this.busy = false;
    this.stopRequested = false;
    this.stdinPending = false;
    this.clearStopTimer();
    this.cancelQueued('Runtime stopped unexpectedly.');
    if (job) {
      this.resolveJobFailure(job, 'The Python runtime stopped unexpectedly.', message);
    }
  }

  resolveJobFailure(job, summary, detail) {
    if (!job) return;
    if (job.kind === 'run') {
      job.resolve?.({
        cellId: job.cellId,
        ok: false,
        cancelled: true,
        outputs: [{
          output_type: 'error',
          ename: 'RuntimeError',
          evalue: summary,
          traceback: [summary, ...String(detail || '').split('\n').slice(0, 12)],
        }],
        executionCount: job.executionCount || 0,
        durationMs: 0,
        fsFiles: {},
      });
    } else if (job.kind === 'install') {
      job.resolve?.({ ok: false, blocked: [], installed: [], error: summary });
    } else {
      job.resolve?.([]);
    }
  }

  // ---- message pump -------------------------------------------------------

  emitStatus(state, detail = '') {
    this.state = state;
    this.detail = detail;
    this.handlers.onStatus?.({ state, detail });
  }

  run(request) {
    return new Promise((resolve) => {
      if (this.state === 'idle') this.start();
      if (this.state === 'error') {
        resolve({
          cellId: request.cellId,
          ok: false,
          cancelled: false,
          outputs: [{
            output_type: 'error',
            ename: 'RuntimeError',
            evalue: 'The Python runtime is not available. Press Restart in the toolbar, then run the cell again.',
            traceback: ['RuntimeError: The Python runtime is not available. Press Restart and try again.'],
          }],
          executionCount: 0,
          durationMs: 0,
          fsFiles: {},
        });
        return;
      }
      this.queue.push({ kind: 'run', ...request, resolve });
      this.pump();
    });
  }

  install(specs) {
    return new Promise((resolve) => {
      if (this.state === 'idle') this.start();
      if (this.state === 'error') {
        resolve({ ok: false, blocked: [], installed: [], error: 'The Python runtime is not available. Press Restart and try again.' });
        return;
      }
      this.queue.push({ kind: 'install', specs, resolve });
      this.pump();
    });
  }

  listPackages() {
    return new Promise((resolve) => {
      if (this.state === 'idle') this.start();
      if (this.state === 'error') return resolve([]);
      this.queue.push({ kind: 'list', resolve });
      this.pump();
    });
  }

  inspect() {
    return new Promise((resolve) => {
      if (this.state === 'idle') this.start();
      if (this.state === 'error' || !this.workerReady) return resolve([]);
      this.queue.push({ kind: 'inspect', resolve });
      this.pump();
    });
  }

  pump() {
    if (this.busy || !this.workerReady || !this.worker) return;
    const job = this.queue.shift();
    if (!job) {
      if (this.state !== 'ready') this.emitStatus('ready', '');
      return;
    }

    this.busy = true;
    this.stopRequested = false;
    this.stdinPending = false;
    const id = `req_${++this.seq}`;
    job.id = id;
    this.current = job;

    if (job.kind === 'run') {
      job.executionCount = ++this.execCounter;
      if (this.interruptBuf) {
        try { Atomics.store(new Int32Array(this.interruptBuf), 0, 0); } catch (err) { /* ignore */ }
      }
      this.handlers.onRunStart?.({ cellId: job.cellId, executionCount: job.executionCount });
      this.emitStatus('busy', '');
      this.worker.postMessage({
        type: 'run',
        id,
        cellId: job.cellId,
        code: job.code,
        filename: job.filename,
        freshNamespace: !!job.freshNamespace,
        files: job.files || {},
        executionCount: job.executionCount,
      });
    } else if (job.kind === 'install') {
      this.emitStatus('installing', 'Installing packages…');
      this.worker.postMessage({ type: 'install', id, specs: job.specs });
    } else if (job.kind === 'list') {
      this.worker.postMessage({ type: 'list', id });
    } else if (job.kind === 'inspect') {
      this.worker.postMessage({ type: 'inspect', id });
    }
  }

  onMessage(message) {
    switch (message.type) {
      case 'status':
        if (this.busy) {
          if (this.stopRequested) {
            this.emitStatus('stopping', 'Stopping…');
          } else if (message.phase === 'installing') {
            this.emitStatus('installing', message.detail || 'Installing package…');
          } else {
            this.emitStatus('preparing', message.detail || 'Preparing packages…');
          }
        } else {
          this.emitStatus('booting', message.detail || 'Starting Python runtime…');
        }
        break;

      case 'ready':
        this.workerReady = true;
        this.info = {
          pyodideVersion: message.pyodideVersion,
          pythonVersion: message.pythonVersion,
          localRuntime: !!message.localRuntime,
        };
        this.handlers.onReady?.({ ...this.info });
        this.emitStatus('ready', '');
        this.pump();
        break;

      case 'stream':
        this.handlers.onStream?.({
          cellId: message.cellId,
          name: message.name,
          text: message.text,
        });
        break;

      case 'stdin-request':
        this.stdinPending = true;
        this.handlers.onStdinRequest?.({
          cellId: this.current && this.current.cellId,
          id: message.id,
        });
        break;

      case 'run-result':
        this.finishRunJob(message);
        break;

      case 'install-result': {
        const job = this.current;
        this.clearStopTimer();
        this.busy = false;
        this.current = null;
        this.stopRequested = false;
        this.stdinPending = false;
        if (job && job.kind === 'install') {
          job.resolve?.({
            ok: !!message.ok,
            blocked: message.blocked || [],
            installed: message.installed || [],
            error: message.error || null,
          });
        }
        this.pump();
        break;
      }

      case 'packages': {
        const job = this.current;
        this.busy = false;
        this.current = null;
        if (job && job.kind === 'list') {
          job.resolve?.(message.packages || []);
        }
        this.pump();
        break;
      }

      case 'inspect-result': {
        const job = this.current;
        this.busy = false;
        this.current = null;
        if (job && job.kind === 'inspect') {
          job.resolve?.(Array.isArray(message.items) ? message.items : []);
        }
        this.pump();
        break;
      }

      case 'packages-changed':
        this.handlers.onPackagesChanged?.();
        break;

      case 'fatal':
        this.handleFatal(message.message || 'The Python runtime failed.');
        break;

      default:
        break;
    }
  }

  finishRunJob(message) {
    const job = this.current;
    this.clearStopTimer();
    this.busy = false;
    this.current = null;
    this.stdinPending = false;
    const stopRequested = this.stopRequested;
    this.stopRequested = false;
    if (!job || job.kind !== 'run') {
      this.pump();
      return;
    }

    let outputs = Array.isArray(message.outputs) ? message.outputs : [];
    let ok = !!message.ok;
    if (stopRequested && !ok) {
      outputs = [{
        output_type: 'error',
        ename: 'KeyboardInterrupt',
        evalue: 'Execution stopped by user.',
        traceback: ['KeyboardInterrupt: Execution stopped by user.'],
      }];
    }
    const result = {
      cellId: job.cellId,
      requestedCellId: job.cellId,
      ok: stopRequested && !ok ? false : ok,
      outputs,
      executionCount: message.executionCount || job.executionCount,
      durationMs: message.durationMs || 0,
      fsFiles: message.fsFiles || {},
      cancelled: stopRequested,
    };
    job.resolve?.(result);
    this.pump();
  }

  // ---- stdin --------------------------------------------------------------

  answerStdin(value, eof = false) {
    if (!this.stdinCtl || !this.stdinData) return;
    const encoded = new TextEncoder().encode(String(value == null ? '' : value));
    const length = Math.min(encoded.length, STDIN_BUFFER_BYTES);
    new Uint8Array(this.stdinData, 0, length).set(encoded.subarray(0, length));
    const ctrl = new Int32Array(this.stdinCtl);
    Atomics.store(ctrl, 1, length);
    Atomics.store(ctrl, 0, eof ? 2 : 1);
    Atomics.notify(ctrl, 0, 1);
    this.stdinPending = false;
  }

  // ---- stopping / restarting ---------------------------------------------

  clearStopTimer() {
    if (this.stopTimer) {
      clearTimeout(this.stopTimer);
      this.stopTimer = null;
    }
  }

  cancelQueued(reason = 'Cancelled') {
    const queued = this.queue.splice(0);
    for (const job of queued) {
      if (job.kind === 'run') {
        job.resolve?.({
          cellId: job.cellId,
          ok: false,
          cancelled: true,
          outputs: [],
          executionCount: 0,
          durationMs: 0,
          fsFiles: {},
        });
      } else if (job.kind === 'install') {
        job.resolve?.({ ok: false, blocked: [], installed: [], error: reason });
      } else {
        job.resolve?.([]);
      }
    }
    return queued.length;
  }

  stop() {
    if (!this.started) return false;
    const cancelledCount = this.cancelQueued('Cancelled');
    const job = this.busy ? this.current : null;
    if (!job) return cancelledCount > 0;

    this.stopRequested = true;
    this.emitStatus('stopping', 'Stopping…');

    if (job.kind === 'run') {
      if (this.interruptBuf) {
        try { Atomics.store(new Int32Array(this.interruptBuf), 0, 2); } catch (err) { /* ignore */ }
      }
      if (this.stdinPending) {
        // Unblock input() immediately; the interrupt buffer stops what follows.
        this.answerStdin('', true);
      }
      this.clearStopTimer();
      this.stopTimer = setTimeout(() => this.forceStopRestart(job), STOP_GRACE_MS);
    } else {
      // Package downloads/installs run as async JS and ignore the interrupt
      // buffer, so a Stop here restarts the runtime after a short grace wait.
      this.clearStopTimer();
      this.stopTimer = setTimeout(() => this.forceStopRestart(job), STOP_GRACE_MS);
    }
    return true;
  }

  forceStopRestart(job) {
    if (this.current !== job) return;
    this.clearStopTimer();
    this.busy = false;
    this.current = null;
    this.stopRequested = false;
    this.stdinPending = false;

    this.cancelQueued('Cancelled');
    this.execCounter = 0;
    this.boot();

    if (job.kind === 'run') {
      job.resolve?.({
        cellId: job.cellId,
        ok: false,
        cancelled: true,
        hardRestart: true,
        outputs: [{
          output_type: 'error',
          ename: 'KeyboardInterrupt',
          evalue: 'Execution stopped. The runtime was restarted.',
          traceback: [
            'KeyboardInterrupt: Execution stopped.',
            'The Python runtime did not answer the stop signal in time, so it was restarted.',
            'Variables, functions and imported modules from earlier cells were reset.',
          ],
        }],
        executionCount: job.executionCount || 0,
        durationMs: 0,
        fsFiles: {},
      });
    } else if (job.kind === 'install') {
      job.resolve?.({ ok: false, blocked: [], installed: [], error: 'Cancelled — the runtime was restarted.' });
    } else {
      job.resolve?.([]);
    }
  }

  restart() {
    this.clearStopTimer();
    const job = this.busy ? this.current : null;
    this.cancelQueued('Cancelled');
    this.busy = false;
    this.current = null;
    this.stopRequested = false;
    this.stdinPending = false;
    this.execCounter = 0;
    this.boot();
    if (job) {
      if (job.kind === 'run') {
        job.resolve?.({
          cellId: job.cellId,
          ok: false,
          cancelled: true,
          outputs: [],
          executionCount: 0,
          durationMs: 0,
          fsFiles: {},
        });
      } else if (job.kind === 'install') {
        job.resolve?.({ ok: false, blocked: [], installed: [], error: 'Cancelled — the runtime was restarted.' });
      } else {
        job.resolve?.([]);
      }
    }
  }

  isBusy() {
    return this.busy || this.queue.length > 0;
  }
}
