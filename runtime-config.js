// Default runtime config for static hosts (GitHub Pages).
// Points at the vendored Pyodide build shipped in this repository.
// serve.mjs overrides this response dynamically for local development.
window.PYFORGE_CONFIG = { "pyodideBaseUrl": "vendor/pyodide/v0.29.5/full/", "localRuntime": true };
