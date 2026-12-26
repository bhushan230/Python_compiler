# PyForge

PyForge is a browser-based Python notebook and compiler. It runs CPython 3.13 through Pyodide (WebAssembly), needs no installation or backend, and gives you Jupyter-style cells, a file sidebar, rich outputs and a package manager in a single static site.

Everything runs locally in the browser tab. Workspace files, settings and theme are saved in IndexedDB (with a localStorage fallback) and nothing is uploaded to a server.

Current version: **1.2.0** (Waves 1–3 notebook workstation).

## Features

- **Real Python in the browser** — Pyodide 0.29.5 / CPython 3.13.2, running in a Web Worker so the UI never freezes.
- **Notebook cells** — code and Markdown cells, Shift+Enter runs only the selected cell, Ctrl+Enter runs without advancing, Alt+Enter runs and inserts a cell below; add/move/duplicate/split/merge/delete cells, run above/below, execution counts, rich outputs (text, stderr, HTML tables, Matplotlib PNG plots, clickable traceback line jumps).
- **Run controls on notebooks** — every notebook row in the file tree has a play button, plus a primary **Run notebook** button in the notebook toolbar and **Restart & run**.
- **`!` code templates** — type `!` (or `!html`, `!css`, `!js`, `!py`, `!md`, `!readme`, `!plot`, `!df`, `!table`, `!form`, `!fetch`, `!page`) on a line and press Enter to expand a starter template; bare `!` gives a full HTML5 boilerplate.
- **Command palette & shortcuts** — Ctrl+K palette for files and every command, Ctrl+Shift+H shortcut reference, Ctrl+Shift+F workspace search, Ctrl+Shift+E variable inspector, Ctrl+Shift+L live preview, Ctrl+Shift+G GitHub push.
- **Code snippets** — searchable snippet library inserts ready-made code cells.
- **Python REPL** — shared namespace with notebook cells, supports `input()` and output history.
- **Variable inspector** — lists current runtime variables with types and previews.
- **Workspace tools** — ZIP backup/restore, drag-and-drop uploads, whole-folder upload and local folder open, sortable/filterable/paginated CSV & HTML tables, multi-tab sync.
- **Share & export** — compressed `#share=` links import notebooks/files into another tab, and notebooks export as standalone HTML or `.py`.
- **Live preview server** — serves workspace HTML/CSS/JS in an iframe through a dedicated service worker scope with automatic refresh on save, plus inline fallback.
- **GitHub push** — connect with a token/repo/branch/prefix, pick a single file, folder or full workspace, and confirm an explicit per-push permission prompt (summary + checkbox) before anything is sent. Pushes commit through the Git Data API and can create a missing branch from the default branch; it never pushes automatically.
- **PWA & offline** — installable web app with manifest/icons, service worker shell cache, boot progress bar, and COOP/COEP isolation on static hosts.
- **`input()` in cells** — an inline prompt appears under the cell while the runtime waits.
- **Stop and Restart** — Stop interrupts pure-Python loops immediately and falls back to restarting the worker for native blocking calls (`time.sleep`, etc.). Restart resets the interpreter state.
- **Bundled scientific stack** — NumPy, pandas, Matplotlib, SciPy, scikit-learn, SymPy, statsmodels, Pillow and micropip are bundled and load automatically on first import.
- **No-install packages** — pure-Python packages install from PyPI with `%pip install <name>` in a cell or from the **Packages** panel. Unsupported native libraries (TensorFlow, PyTorch, OpenCV, JAX, Numba, XGBoost, pygame, tkinter, …) are blocked with a clear explanation and a suggested alternative.
- **Jupyter `.ipynb` support** — import and export nbformat 4.5 notebooks with outputs preserved, plus export the open notebook to a `.py` script.
- **Files and scripts** — file tree with folders, upload, rename, delete, autosave; open and run `.py` scripts; view `.csv`, `.json`, `.md`, `.txt` and other text files. Files created or modified from Python (`open("out.txt", "w")`) sync back into the sidebar.
- **Editor** — Monaco 0.52.2 with syntax highlighting, Python completions, Ctrl+S save, Ctrl+Enter run script.
- **Light / dark / auto theme** and a responsive layout with a mobile sidebar drawer.
- **Zero build step** — plain HTML, CSS and ES modules. Third-party libraries are vendored under `vendor/` (Pyodide, Monaco, marked, DOMPurify, coi-serviceworker, Plotly, sql.js) so the app also works offline from the local server.

### Wave 1 — notebook workstation

- **Streaming output** — stdout/stderr stream into the cell while it runs, with live stderr styling.
- **Offline wheel cache** — installed pure-Python wheels are cached in the service worker (`pyforge-wheels-1`) so packages reinstall offline; the Packages panel shows cache size, recent installs and a clear-cache button.
- **Editable dataframe grid** — open any CSV/TSV file and switch to **Table view** to edit cells, add/delete rows and columns, see column stats, and write the CSV back to the workspace.
- **Drag reorder + multi-select** — drag cells by their handle; select multiple cells with checkboxes or Ctrl/Cmd-click and run, move, duplicate or delete them together.
- **Outline** — a notebook outline panel listing Markdown headings and code cells for quick jumps.
- **Find & replace** — workspace-wide find bar with match count, next/prev, replace one and replace all.
- **Update toast + What's New** — a new service-worker version shows a toast with a changelog modal; seen version is remembered.
- **CI** — GitHub Actions runs the Node unit suite and the Playwright browser E2E suite.

### Wave 2 — debugging, sync and assistant

- **Debugger** — set breakpoints in the gutter, run with **Debug**, pause at breakpoints or step from the first line, inspect locals, step/continue/stop (uses `SharedArrayBuffer` + `Atomics.wait`; needs cross-origin isolation).
- **GitHub pull** — compare the workspace against a remote branch, review per-file diffs, pick files and apply them after an explicit confirmation dialog.
- **Two-way local folder sync** — connect a local folder with the File System Access API, merge both sides, push/pull changes, resolve conflicts (workspace wins on first sync) and remember the folder handle in IndexedDB.
- **SQL cells** — switch a cell's language to SQL; queries run against an in-memory SQLite database built from the workspace's CSV/TSV files using vendored sql.js (Pyodide 0.29.x has no `sqlite3` module). Results render as HTML/plain tables capped at 500 rows.
- **Test runner** — discovers `test*.py` / `*_test.py` files, runs `unittest` in the worker and shows pass/fail/error/skip counts, timings and failure messages.
- **BYOK assistant** — bring your own OpenAI-compatible endpoint, model and API key; the key stays in sessionStorage unless "Remember" is checked, and code blocks can be inserted straight into the notebook.

### Wave 3 — kernels, rich output and collaboration

- **Per-notebook kernels** — each notebook gets its own Python namespace and execution counter; the toolbar chip shows the active kernel and **Restart kernel** clears only that notebook's variables.
- **Interactive Plotly** — Plotly figures render lazily with the vendored Plotly bundle, themed to light/dark mode; SVG outputs from `IPython.display.SVG` render as sanitized inline SVG.
- **Collaboration** — same-browser tabs share presence and live cell edits over a `BroadcastChannel` (`pyforge-collab`), with collaborator chips and remote-edit highlighting.
- **Widgets** — built-in `ipywidgets` shim (sliders, text, checkbox, dropdown, button, `interact`/`interactive`) rendered as live controls whose events re-run Python handlers and update outputs.
- **Multi-language cells** — Python, JavaScript and SQL cells in one notebook; language is stored per cell and round-trips through `.ipynb` metadata.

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
| `js/zip.js` | ZIP writer/reader for workspace backups |
| `js/csv.js` | CSV/TSV parsing and preview helpers |
| `js/table.js` | Sortable, filterable, paginated table enhancement |
| `js/share.js` | Compressed share-link payload encode/decode |
| `js/backup.js` | Workspace ⇄ ZIP entry conversion |
| `js/github.js` | GitHub Git Data API client and push-plan builder |
| `js/live-server.js` | Live preview service-worker publish/rewrite helpers |
| `js/snippets.js` | Snippet library data and filtering |
| `js/export-html.js` | Standalone HTML notebook export |
| `js/templates.js` | `!` template definitions and line-trigger expansion |
| `js/outline.js` | Notebook outline extraction and rendering helpers |
| `js/findreplace.js` | Workspace find/replace matching and replacement helpers |
| `js/diff.js` | Line diff and workspace-vs-remote comparison helpers |
| `js/localfolder.js` | File System Access folder walking, merge and sync helpers |
| `js/grid.js` | Editable CSV/TSV dataframe grid model and CSV writer |
| `js/assistant.js` | BYOK assistant request builder, storage and response parsing |
| `js/collab.js` | BroadcastChannel presence and live-edit client |
| `js/jscell.js` | JavaScript cell runner and output capture |
| `js/pkgcache.js` | Offline wheel-cache stats, history and cache helpers |
| `js/changelog.js` | Version changelog entries and seen-version helpers |
| `sw.js` | App-shell service worker: offline cache, wheel cache, update flow + COOP/COEP re-wrapping |
| `__live__/sw.js` | Live preview service worker (scope `__live__/`) |
| `manifest.webmanifest` | PWA manifest |
| `serve.mjs` | Local static server with COOP/COEP headers and runtime config |
| `coi-serviceworker.js` | Registers a service worker that adds COOP/COEP on static hosts (GitHub Pages) |
| `tests/unit.test.mjs` | Node test suite for workspace, ipynb and config logic |
| `tests/features.test.mjs` | Node tests for ZIP, CSV, share, GitHub, backup, snippets, templates and more |
| `tests/templates.test.mjs` | Node tests for `!` template triggers and expansion |
| `tests/waves.test.mjs` | Node tests for Wave 1–3 modules (outline, find/replace, diff, grid, assistant, collab, JS cells, wheel cache, changelog, storage/ipynb language fields) |
| `tests/e2e/smoke.spec.mjs` | Playwright smoke suite: boot, streaming, JS/SQL cells, editable grid, outline/find/multi-select/drag |
| `tests/e2e/waves.spec.mjs` | Playwright suite for debugger, test runner, assistant, packages cache, What's New, GitHub pull, folder sync, widgets, Plotly/SVG, kernels and collaboration |
| `playwright.config.mjs` | Playwright config (starts `serve.mjs` on port 8090 unless `PF_URL` is set) |
| `ci/ci.yml` | GitHub Actions CI definition (unit tests + Playwright E2E). Copy to `.github/workflows/ci.yml` and push with a token that has `workflow` scope. |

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
npm test
# or: node --test tests/*.test.mjs
```

The suite covers workspace tree/path helpers (including the root-path regression), filename sanitisation, workspace normalisation, blocked-library messages, `.ipynb` import/export, `.py` export, ZIP backup/restore, CSV parsing, table enhancements, share links, GitHub push planning, snippets, templates, HTML export, and the Wave 1–3 modules (outline, find/replace, diff, editable grid, assistant, collaboration, JS cells, wheel cache, changelog, cell language/kernel metadata).

Browser E2E tests (Playwright, Chromium):

```bash
npm install
npx playwright install chromium
npm run test:e2e
```

`playwright.config.mjs` starts `PORT=8090 node serve.mjs` automatically unless `PF_URL` points at an already-running server. Set `PF_CHROME=/path/to/chrome` to use a local Chrome binary instead of Playwright's bundled Chromium. The E2E suites cover boot/isolation, streaming, JS/SQL cells, editable grid, outline/find/multi-select/drag, debugger pause/step/stop, unittest runner, BYOK assistant, wheel cache stats/history/clear, What's New toast/modal, GitHub pull compare/diff/apply, local folder sync, widgets, Plotly/SVG rendering, per-notebook kernels and cross-tab collaboration.

CI (`ci/ci.yml`) runs `npm test` and `npm run test:e2e` on pushes and pull requests to `main`. GitHub blocks OAuth tokens without `workflow` scope from writing `.github/workflows/`, so copy `ci/ci.yml` to `.github/workflows/ci.yml` and commit it with a token that has that scope (or paste it in the GitHub web editor).
