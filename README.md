# PyForge

PyForge is a browser-based Python notebook and compiler. It runs CPython 3.13 through Pyodide (WebAssembly), needs no installation or backend, and gives you Jupyter-style cells, a file sidebar, rich outputs and a package manager in a single static site.

Everything runs locally in the browser tab. Workspace files, settings and theme are saved in IndexedDB (with a localStorage fallback) and nothing is uploaded to a server.

## Features

- **Real Python in the browser** — Pyodide 0.29.5 / CPython 3.13.2, running in a Web Worker so the UI never freezes.
- **Notebook cells** — code and Markdown cells, Shift+Enter to run, add/move/delete cells, execution counts, rich outputs (text, stderr, HTML tables, Matplotlib PNG plots, error tracebacks).
- **`input()` in cells** — an inline prompt appears under the cell while the runtime waits.
- **Stop and Restart** — Stop interrupts pure-Python loops immediately and falls back to restarting the worker for native blocking calls (`time.sleep`, etc.). Restart resets the interpreter state.
- **Bundled scientific stack** — NumPy, pandas, Matplotlib, SciPy, scikit-learn, SymPy, statsmodels, Pillow and micropip are bundled and load automatically on first import.
- **No-install packages** — pure-Python packages install from PyPI with `%pip install <name>` in a cell or from the **Packages** panel. Unsupported native libraries (TensorFlow, PyTorch, OpenCV, JAX, Numba, XGBoost, pygame, tkinter, …) are blocked with a clear explanation and a suggested alternative.
- **Jupyter `.ipynb` support** — import and export nbformat 4.5 notebooks with outputs preserved, plus export the open notebook to a `.py` script.
- **Files and scripts** — file tree with folders, upload, rename, delete, autosave; open and run `.py` scripts; view `.csv`, `.json`, `.md`, `.txt` and other text files. Files created or modified from Python (`open("out.txt", "w")`) sync back into the sidebar.
- **Editor** — Monaco 0.52.2 with syntax highlighting, Python completions, Ctrl+S save, Ctrl+Enter run script.
- **Light / dark / auto theme** and a responsive layout with a mobile sidebar drawer.
- **Zero build step** — plain HTML, CSS and ES modules. Third-party libraries are vendored under `vendor/` (Pyodide, Monaco, marked, DOMPurify, coi-serviceworker) so the app also works offline from the local server.

## Run locally

Requirements: Node.js 18+ (no npm install needed).

```bash
node serve.mjs
```

Open <http://localhost:8080/>. If port 8080 is busy, pick another:

```bash
PORT=8090 node serve.mjs
```

`serve.mjs` is a tiny static server that sends the `Cross-Origin-Opener-Policy` and `Cross-Origin-Embedder-Policy` headers needed for `SharedArrayBuffer` (which powers `input()`) and serves `/runtime-config.js` pointing at the vendored Pyodide build.

`runtime-config.js` in the repo points at the same vendored Pyodide copy, so static hosts such as GitHub Pages serve the runtime from the same origin. If `vendor/pyodide/v0.29.5/full` is removed, delete the override in `runtime-config.js` (or point it at another URL) to fall back to the Pyodide CDN at `https://cdn.jsdelivr.net/pyodide/v0.29.5/full/`.

## How it works

| File | Role |
| --- | --- |
| `index.html` | App shell, toolbar, sidebar, editor views, modals, coi-serviceworker bootstrap |
| `css/style.css` | Themes, layout, cell/output/editor styling |
| `js/app.js` | UI state, file tree, notebook/file views, dialogs, packages panel, autosave |
| `js/runtime.js` | Main-thread worker client, job queue, stdin/interrupt buffers, stop/restart recovery |
| `js/worker.js` | Worker: loads Pyodide, syncs workspace files, runs cells, handles pip/imports |
| `js/py-prelude.js` | Python prelude: file sync, blocked-import hook, Matplotlib capture, `input()`, display shims |
| `js/storage.js` | Workspace model (folders, files, notebooks), normalisation, IndexedDB/localStorage persistence, seed workspace |
| `js/ipynb.js` | `.ipynb` parse/export and `.py` export |
| `js/monaco.js` | Monaco loader, themes, Python completions, editor factories |
| `js/render.js` | Markdown and output rendering, DOMPurify sanitisation |
| `js/config.js` | Pinned versions, limits, blocked-library catalogue, Pyodide URL resolution |
| `js/icons.js` | Inline SVG icons |
| `serve.mjs` | Local static server with COOP/COEP headers and runtime config |
| `coi-serviceworker.js` | Registers a service worker that adds COOP/COEP on static hosts (GitHub Pages) |
| `tests/unit.test.mjs` | Node test suite for workspace, ipynb and config logic |

### Runtime behaviour

- The worker loads Pyodide once and keeps a user namespace across cells.
- Before every run, workspace text files are mirrored into Pyodide's in-memory filesystem at `/home/pyodide`, and files deleted from the workspace are removed from the runtime filesystem.
- After a run, text files created or changed in Python (non-hidden, UTF-8, under 1.5 MB) are synced back to the workspace.
- `input()` uses a `SharedArrayBuffer` + `Atomics.wait` handshake between the worker and the page. On pages without cross-origin isolation the runtime still boots and runs; `input()` raises a clear `RuntimeError` explaining how to enable isolation.
- `time.sleep()` and other native blocking calls cannot be interrupted by Pyodide's interrupt buffer, so Stop waits 1800 ms and then restarts the worker with an explanatory message.

## Deploying

The whole folder is a static site. On GitHub Pages, upload the repository and enable Pages (branch `main`, root folder). No build step is required.

Because GitHub Pages does not send COOP/COEP headers, `index.html` registers `coi-serviceworker.js` when the page is not already cross-origin isolated. The service worker re-serves responses with the required headers and reloads once, enabling `SharedArrayBuffer` and `input()`.

The deployed site at <https://bhushan230.github.io/Python_compiler/> serves Pyodide and Monaco from the vendored `vendor/` tree, so keep `vendor/` and `runtime-config.js` in the deployment. `js/config.js` → `CONFIG.pyodideBaseUrl` keeps the jsDelivr CDN URL as the code-level default if no runtime config is present.

## Tests

Unit tests (Node's built-in test runner, no dependencies):

```bash
node --test tests/
```

The suite covers workspace tree/path helpers (including the root-path regression), filename sanitisation, workspace normalisation, blocked-library messages, `.ipynb` import/export and `.py` export.

End-to-end checks were run with Playwright against a local server: initial boot and Welcome notebook (pandas table, Matplotlib plot, scikit-learn, `input()`, blocked TensorFlow message), Stop/Restart, `%pip install` and the Packages panel, file creation/edit/rename/delete/upload/download, Python-created file sync, Markdown cells, persistence across reload, mobile/tablet layouts, light/dark themes, and `coi-serviceworker.js` isolation on a plain static server without COOP/COEP headers.
