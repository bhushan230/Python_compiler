// Python runtime prelude. Loaded with importScripts() inside js/worker.js.
// The Python source lives in a String.raw template so it stays readable.
// Never use backticks or ${ inside the Python code below.

self.PYFORGE_PY_PRELUDE = String.raw`
import ast
import asyncio
import base64
import builtins
import importlib
import importlib.util
import io
import json
import os
import re
import sys
import traceback
import types
import warnings

_BLOCKED = {}
_STDIN_AVAILABLE = True
_PIP_FAILURES = {}
_PENDING_DISPLAYS = []
_CWD = "/home/pyodide"
_ANSI_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
_MAX_TEXT = 200000
_MAX_HTML = 1500000
_MAX_PNG = 12000000


def configure(config_json):
    global _BLOCKED, _STDIN_AVAILABLE, _CWD
    cfg = json.loads(config_json)
    _BLOCKED = {str(k).lower(): v for k, v in (cfg.get("blocked") or {}).items()}
    _STDIN_AVAILABLE = bool(cfg.get("stdin_available", True))
    _CWD = cfg.get("cwd") or "/home/pyodide"
    _PIP_FAILURES.clear()
    _PENDING_DISPLAYS.clear()
    os.environ["MPLBACKEND"] = "Agg"
    os.environ.setdefault("PYTHONIOENCODING", "utf-8")
    warnings.filterwarnings("ignore", message="FigureCanvasAgg is non-interactive.*")


def python_version():
    return sys.version.split()[0]


def _strip_ansi(text):
    return _ANSI_RE.sub("", text or "")


def blocked_message(name):
    info = _BLOCKED.get(str(name).lower(), {})
    label = str(info.get("label", name))
    why = info.get("why", "It is not available in the browser runtime.")
    alt = info.get("alt", "")
    head = label if "(" + str(name) + ")" in label else label + " (" + str(name) + ")"
    msg = head + " can't run in this browser.\nWhy: " + str(why)
    if alt:
        msg += "\nWhat to use instead: " + str(alt)
    return msg


def _package_base(name):
    base = str(name).strip().lower()
    base = re.sub(r"\[.*\]", "", base)
    base = re.split(r"[<>=!~;@\s]", base)[0]
    return base


def blocked_package(name):
    base = _package_base(name)
    if not base:
        return None
    if base in _BLOCKED:
        return blocked_message(base)
    alt = base.replace("_", "-")
    if alt in _BLOCKED:
        return blocked_message(alt)
    alt = base.replace("-", "_")
    if alt in _BLOCKED:
        return blocked_message(alt)
    return None


class _BlockedFinder:
    def find_spec(self, fullname, path=None, target=None):
        root = fullname.split(".")[0]
        if root.lower() in _BLOCKED:
            raise ImportError(blocked_message(root), name=root)
        return None


def _install_blocked_finder():
    for finder in list(sys.meta_path):
        if isinstance(finder, _BlockedFinder):
            return
    sys.meta_path.insert(0, _BlockedFinder())


def _ide_input(prompt=""):
    if not _STDIN_AVAILABLE:
        raise RuntimeError(
            "input() needs a cross-origin isolated page (SharedArrayBuffer). "
            "Open PyForge through serve.mjs, or deploy it over HTTPS with coi-serviceworker.js enabled."
        )
    if prompt:
        sys.stdout.write(str(prompt))
        sys.stdout.flush()
    line = sys.stdin.readline()
    if line == "":
        raise EOFError("EOF when reading a line")
    if line.endswith("\n"):
        line = line[:-1]
    if line.endswith("\r"):
        line = line[:-1]
    return line


def _install_display_shims():
    builtins.input = _ide_input

    class HTML:
        def __init__(self, data=""):
            self.data = str(data)

        def _repr_html_(self):
            return self.data

        def __repr__(self):
            return "<IPython.core.display.HTML object>"

    class Markdown:
        def __init__(self, data=""):
            self.data = str(data)

        def _repr_markdown_(self):
            return self.data

        def __repr__(self):
            return "<IPython.core.display.Markdown object>"

    class Pretty:
        def __init__(self, obj):
            self.obj = obj

        def _repr_html_(self):
            return "<pre>" + _html_escape(repr(self.obj)) + "</pre>"

        def __repr__(self):
            return repr(self.obj)

    class JSON:
        def __init__(self, data, expanded=False):
            self.data = data

        def _repr_json_(self):
            return self.data

        def __repr__(self):
            return repr(self.data)

    class Image:
        def __init__(self, data=None, url=None, filename=None, format=None, **kwargs):
            self._png = None
            self._html = None
            if isinstance(data, (bytes, bytearray)):
                raw = bytes(data)
                if raw[:8] == b"\x89PNG\r\n\x1a\n":
                    self._png = base64.b64encode(raw).decode("ascii")
                elif format == "jpeg" or raw[:3] == b"\xff\xd8\xff":
                    self._png = None
                    self._html = '<img alt="image" src="data:image/jpeg;base64,' + base64.b64encode(raw).decode("ascii") + '">'
                else:
                    self._html = '<img alt="image" src="data:image/png;base64,' + base64.b64encode(raw).decode("ascii") + '">'
            elif isinstance(data, str):
                if data.startswith("http://") or data.startswith("https://") or data.startswith("data:"):
                    self._png = None
                    self._html = '<img alt="image" src="' + _html_escape(data) + '">'
                else:
                    self._png = data
            elif url:
                self._html = '<img alt="image" src="' + _html_escape(str(url)) + '">'
            elif filename:
                try:
                    with open(filename, "rb") as fh:
                        raw = fh.read()
                    if raw[:8] == b"\x89PNG\r\n\x1a\n":
                        self._png = base64.b64encode(raw).decode("ascii")
                    else:
                        self._html = '<img alt="image" src="data:image/png;base64,' + base64.b64encode(raw).decode("ascii") + '">'
                except Exception as exc:
                    self._html = "<pre>Image error: " + _html_escape(str(exc)) + "</pre>"

        def _repr_png_(self):
            return self._png

        def _repr_html_(self):
            return self._html

        def __repr__(self):
            return "<IPython.core.display.Image object>"

    def display(*objs, **kwargs):
        for obj in objs:
            _PENDING_DISPLAYS.append(obj)

    def clear_output(wait=False):
        return None

    ip = types.ModuleType("IPython")
    disp = types.ModuleType("IPython.display")
    disp.HTML = HTML
    disp.Markdown = Markdown
    disp.Pretty = Pretty
    disp.JSON = JSON
    disp.Image = Image
    disp.display = display
    disp.clear_output = clear_output
    ip.display = disp
    ip.__path__ = []
    # Matplotlib probes IPython.get_ipython() to pick its interactive backend;
    # None tells it there is no IPython kernel, which is true in the worker.
    ip.get_ipython = lambda: None
    ip.version_info = (8, 0, 0)
    sys.modules.setdefault("IPython", ip)
    sys.modules.setdefault("IPython.display", disp)
    builtins.display = display
    builtins.HTML = HTML
    builtins.Markdown = Markdown
    builtins.Image = Image


def _html_escape(text):
    return str(text).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def scan_imports(code):
    try:
        tree = ast.parse(code)
    except SyntaxError:
        return "[]"
    skip = {"__future__", "builtins", "pyodide", "js", "micropip", "pyodide_js", "_pyforge"}
    mods = []
    seen = set()
    stdlib = getattr(sys, "stdlib_module_names", set())
    for node in ast.walk(tree):
        names = []
        if isinstance(node, ast.Import):
            names = [alias.name for alias in node.names]
        elif isinstance(node, ast.ImportFrom):
            if node.level == 0 and node.module:
                names = [node.module]
        for full in names:
            root = full.split(".")[0]
            if root in seen or root in skip or root in stdlib:
                continue
            seen.add(root)
            mods.append(root)
    return json.dumps(mods)


def module_available(name):
    try:
        return importlib.util.find_spec(name) is not None
    except Exception:
        return False


def missing_modules(mods_json):
    mods = json.loads(mods_json)
    missing = []
    for name in mods:
        try:
            if not name or name.lower() in _BLOCKED:
                continue
            if importlib.util.find_spec(name) is None:
                missing.append(name)
        except Exception:
            missing.append(name)
    return json.dumps(missing)


def set_pip_failure(module, reason):
    _PIP_FAILURES[str(module)] = _strip_ansi(str(reason))[:700]


def clear_pip_failures():
    _PIP_FAILURES.clear()


def _clean_error(exc):
    text = _strip_ansi(str(exc)).strip()
    if len(text) > 900:
        text = text[:900] + "…"
    if not text:
        text = type(exc).__name__
    return text


async def install_packages(specs_json):
    specs = json.loads(specs_json)
    if not isinstance(specs, list):
        specs = [specs]
    clean = []
    blocked = []
    for spec in specs:
        s = str(spec).strip()
        if not s:
            continue
        msg = blocked_package(s)
        if msg:
            blocked.append({"name": s, "message": msg})
        else:
            clean.append(s)
    if blocked:
        return json.dumps({"ok": False, "blocked": blocked, "installed": [], "error": None})
    if not clean:
        return json.dumps({"ok": False, "blocked": [], "installed": [], "error": "No package names given."})
    try:
        import micropip
        await micropip.install(clean)
    except Exception as exc:
        return json.dumps({"ok": False, "blocked": [], "installed": [], "error": _clean_error(exc)})
    return json.dumps({"ok": True, "blocked": [], "installed": clean, "error": None})


def _truncate(text, limit):
    if text is None:
        return ""
    if len(text) <= limit:
        return text
    return text[:limit] + "\n… [output truncated: " + format(len(text), ",") + " characters total]"


def _repr_html_safe(obj):
    fn = getattr(obj, "_repr_html_", None)
    if callable(fn):
        try:
            value = fn()
            if isinstance(value, str) and value.strip():
                return value
        except Exception:
            return None
    return None


def _repr_markdown_safe(obj):
    fn = getattr(obj, "_repr_markdown_", None)
    if callable(fn):
        try:
            value = fn()
            if isinstance(value, str) and value.strip():
                return value
        except Exception:
            return None
    return None


def _repr_png_safe(obj):
    fn = getattr(obj, "_repr_png_", None)
    if callable(fn):
        try:
            value = fn()
        except Exception:
            return None
        if isinstance(value, (bytes, bytearray)):
            return base64.b64encode(bytes(value)).decode("ascii")
        if isinstance(value, str):
            return value
    return None


def mime_bundle(obj):
    data = {}
    try:
        text = repr(obj)
    except Exception as exc:
        text = "<repr failed: " + str(exc) + ">"
    data["text/plain"] = _truncate(text, _MAX_TEXT)
    html = _repr_html_safe(obj)
    if html is not None:
        data["text/html"] = _truncate(html, _MAX_HTML)
    md = _repr_markdown_safe(obj)
    if md is not None:
        data["text/markdown"] = _truncate(md, _MAX_TEXT)
    png = _repr_png_safe(obj)
    if png is not None and len(png) <= _MAX_PNG:
        data["image/png"] = png
    return data


def _is_user_frame(filename):
    if not filename:
        return False
    fn = filename.replace("\\", "/")
    if fn.startswith("<cell") or fn in ("<string>", "<stdin>", "<module>"):
        return True
    if "/site-packages/" in fn or fn.startswith("/lib/python") or "/_pyodide/" in fn or fn.startswith("<frozen"):
        return False
    if fn.startswith(_CWD + "/"):
        return True
    return False


def _display_filename(filename):
    fn = filename.replace("\\", "/")
    if fn.startswith(_CWD + "/"):
        return fn[len(_CWD) + 1:]
    return fn


def format_error(exc):
    if isinstance(exc, (KeyboardInterrupt, asyncio.CancelledError)):
        return {
            "output_type": "error",
            "ename": "KeyboardInterrupt",
            "evalue": "Execution stopped by user.",
            "traceback": ["KeyboardInterrupt: Execution stopped by user."],
        }
    ename = type(exc).__name__
    try:
        evalue = _strip_ansi(str(exc))
    except Exception:
        evalue = ""
    lines = []
    if isinstance(exc, SyntaxError):
        try:
            text = "".join(traceback.format_exception_only(type(exc), exc))
        except Exception:
            text = ename + ": " + evalue
        lines.extend(_strip_ansi(text).rstrip("\n").split("\n"))
    else:
        frames = []
        try:
            te = traceback.TracebackException.from_exception(exc)
            stack = list(te.stack)
            frames = [f for f in stack if _is_user_frame(f.filename)]
            if not frames and stack:
                frames = stack[-3:]
        except Exception:
            frames = []
        if frames:
            lines.append("Traceback (most recent call last):")
            for frame in frames:
                lines.append('  File "' + _display_filename(frame.filename) + '", line ' + str(frame.lineno) + ", in " + str(frame.name))
                if frame.line:
                    lines.append("    " + frame.line.strip())
        try:
            only = _strip_ansi("".join(traceback.format_exception_only(type(exc), exc))).rstrip("\n")
        except Exception:
            only = ename + ": " + evalue
        lines.extend(only.split("\n"))
    if isinstance(exc, ModuleNotFoundError):
        mod = getattr(exc, "name", None) or ""
        root = mod.split(".")[0]
        if root in _PIP_FAILURES:
            reason = _PIP_FAILURES[root]
            lines.append("")
            lines.append("Note: '" + root + "' is not bundled with the browser runtime. PyForge tried to install it from PyPI with micropip, but that failed: " + reason)
            lines.append("Only pure-Python packages (no compiled C/C++/Rust extensions) can be installed in the browser.")
        elif root and root.lower() not in _BLOCKED:
            lines.append("")
            lines.append("Note: '" + root + "' is not available in this browser runtime. If it is a pure-Python PyPI package, install it from the Packages tab or with %pip install " + root + ".")
    if not lines:
        lines = [ename + ": " + evalue]
    return {"output_type": "error", "ename": ename, "evalue": evalue, "traceback": lines}


def _clear_pending():
    while _PENDING_DISPLAYS:
        _PENDING_DISPLAYS.pop(0)


def _figure_outputs():
    plt = sys.modules.get("matplotlib.pyplot")
    if plt is None:
        return []
    out = []
    try:
        nums = list(plt.get_fignums())
    except Exception:
        return []
    for num in nums:
        try:
            fig = plt.figure(num)
            buf = io.BytesIO()
            try:
                fig.savefig(buf, format="png", bbox_inches="tight")
            except Exception:
                buf = io.BytesIO()
                fig.savefig(buf, format="png")
            raw = buf.getvalue()
            if raw:
                out.append({
                    "output_type": "display_data",
                    "data": {
                        "image/png": base64.b64encode(raw).decode("ascii"),
                        "text/plain": "<Figure>",
                    },
                    "metadata": {},
                })
        except Exception as exc:
            out.append({"output_type": "stream", "name": "stderr", "text": "Could not render figure: " + str(exc) + "\n"})
    try:
        plt.close("all")
    except Exception:
        pass
    return out


def collect_outputs(result=None, execution_count=0):
    outputs = []
    while _PENDING_DISPLAYS:
        obj = _PENDING_DISPLAYS.pop(0)
        outputs.append({
            "output_type": "display_data",
            "data": mime_bundle(obj),
            "metadata": {},
        })
    if result is not None:
        outputs.append({
            "output_type": "execute_result",
            "execution_count": int(execution_count or 0),
            "data": mime_bundle(result),
            "metadata": {},
        })
    outputs.extend(_figure_outputs())
    return outputs


def after_run(result, execution_count=0):
    return json.dumps(collect_outputs(result, execution_count), ensure_ascii=False)


async def run_cell(code, filename, ns, execution_count):
    from pyodide.code import eval_code_async
    _clear_pending()
    try:
        result = await eval_code_async(code, globals=ns, filename=filename)
    except BaseException as exc:
        extra = collect_outputs(None, 0)
        extra.append(format_error(exc))
        return json.dumps({"ok": False, "outputs": extra}, ensure_ascii=False)
    try:
        outputs = collect_outputs(result, execution_count)
    except Exception as exc:
        outputs = [{"output_type": "stream", "name": "stderr", "text": "Could not format output: " + str(exc) + "\n"}]
    return json.dumps({"ok": True, "outputs": outputs}, ensure_ascii=False)


def list_packages():
    try:
        from importlib import metadata
    except Exception:
        return "[]"
    seen = {}
    try:
        dists = list(metadata.distributions())
    except Exception:
        dists = []
    for dist in dists:
        try:
            name = dist.metadata["Name"]
            version = dist.version
        except Exception:
            continue
        if name and name not in seen:
            seen[name] = version
    items = [{"name": k, "version": v} for k, v in sorted(seen.items(), key=lambda kv: kv[0].lower())]
    return json.dumps(items)


def inspect_namespace(ns):
    items = []
    try:
        keys = sorted(k for k in ns.keys() if isinstance(k, str) and not k.startswith("_"))
    except Exception:
        return "[]"
    for key in keys[:200]:
        try:
            val = ns.get(key)
        except Exception:
            continue
        try:
            cls = type(val)
            type_name = cls.__name__
            module = getattr(cls, "__module__", "") or ""
        except Exception:
            type_name = "object"
            module = ""
        try:
            rep = repr(val)
        except Exception:
            rep = "<unrepresentable>"
        if len(rep) > 160:
            rep = rep[:157] + "..."
        size = ""
        try:
            shape = getattr(val, "shape", None)
            if shape is not None:
                size = "x".join(str(int(d)) for d in tuple(shape))
            elif hasattr(val, "keys") and hasattr(val, "__len__"):
                size = str(len(val)) + " keys"
            elif isinstance(val, (str, bytes, bytearray)):
                size = str(len(val))
            elif hasattr(val, "__len__"):
                try:
                    size = str(len(val))
                except Exception:
                    size = ""
        except Exception:
            size = ""
        items.append({
            "name": key,
            "type": type_name,
            "module": module,
            "repr": rep,
            "size": size,
        })
    return json.dumps(items, ensure_ascii=False)


def _safe_rel(rel):
    rel = str(rel).replace("\\", "/")
    norm = os.path.normpath(rel)
    if norm.startswith("..") or os.path.isabs(norm) or norm in (".", ""):
        return None
    return norm


def fs_write_files(files_json):
    files = json.loads(files_json)
    desired = {}
    for rel, content in files.items():
        norm = _safe_rel(rel)
        if norm:
            desired[norm.replace(os.sep, "/")] = str(content)

    # Mirror the workspace into the runtime filesystem: drop files the user
    # deleted from the sidebar so they cannot reappear via fs_read_files.
    if os.path.isdir(_CWD):
        for root, dirs, names in os.walk(_CWD, topdown=False):
            dirs[:] = [d for d in dirs if not d.startswith(".") and d != "__pycache__"]
            for name in names:
                if name.startswith("."):
                    continue
                full = os.path.join(root, name)
                rel = os.path.relpath(full, _CWD).replace(os.sep, "/")
                if rel not in desired:
                    try:
                        os.remove(full)
                    except Exception:
                        pass
            if root != _CWD:
                try:
                    if not os.listdir(root):
                        os.rmdir(root)
                except Exception:
                    pass

    written = 0
    for rel, content in desired.items():
        try:
            full = os.path.join(_CWD, rel)
            parent = os.path.dirname(full)
            if parent and not os.path.isdir(parent):
                os.makedirs(parent, exist_ok=True)
            with open(full, "w", encoding="utf-8", newline="") as fh:
                fh.write(content)
            written += 1
        except Exception:
            continue
    try:
        importlib.invalidate_caches()
    except Exception:
        pass
    return written


def fs_read_files():
    out = {}
    total = 0
    if not os.path.isdir(_CWD):
        return "{}"
    for root, dirs, files in os.walk(_CWD):
        dirs[:] = [d for d in dirs if not d.startswith(".") and d != "__pycache__" and d != "node_modules"]
        for name in files:
            if name.startswith("."):
                continue
            full = os.path.join(root, name)
            try:
                if os.path.getsize(full) > 1500000:
                    continue
                if total > 3000000:
                    return json.dumps(out, ensure_ascii=False)
                with open(full, "rb") as fh:
                    raw = fh.read()
                if b"\x00" in raw:
                    continue
                text = raw.decode("utf-8")
                rel = os.path.relpath(full, _CWD).replace(os.sep, "/")
                out[rel] = text
                total += len(text)
            except Exception:
                continue
    return json.dumps(out, ensure_ascii=False)


def package_version(name):
    try:
        from importlib import metadata
        return metadata.version(name)
    except Exception:
        return ""


def setup():
    try:
        if os.path.isdir(_CWD):
            os.chdir(_CWD)
        else:
            os.makedirs(_CWD, exist_ok=True)
            os.chdir(_CWD)
    except Exception:
        pass
    if _CWD not in sys.path:
        sys.path.insert(0, _CWD)
    _install_blocked_finder()
    _install_display_shims()
`;
