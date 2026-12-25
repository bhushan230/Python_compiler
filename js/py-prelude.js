// Python runtime prelude. Loaded with importScripts() inside js/worker.js.
// The Python source lives in a String.raw template so it stays readable.
// Never use backticks or ${ inside the Python code below.

self.PYFORGE_PY_PRELUDE = String.raw`
import ast
import asyncio
import base64
import builtins
import contextlib
import importlib
import importlib.util
import io
import json
import os
import re
import sys
import traceback
import types
import uuid
import tempfile
import shutil
import time
import warnings

_BLOCKED = {}
_STDIN_AVAILABLE = True
_PIP_FAILURES = {}
_PENDING_DISPLAYS = []
_WIDGETS = {}
_WIDGET_OUTPUTS = {}
_DEBUG_ENABLED = False
_DEBUG_BREAKPOINTS = {}
_DEBUG_STEP = False
_DEBUG_PAUSE = None
_SQLITE = None
_PLOTLY_PATCHED = False
_CWD = "/home/pyodide"
_ANSI_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
_MAX_TEXT = 200000
_MAX_HTML = 1500000
_MAX_PNG = 12000000
_MAX_PLOTLY = 6000000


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

    class SVG:
        def __init__(self, data=""):
            self.data = str(data)

        def _repr_svg_(self):
            return self.data

        def _repr_mimebundle_(self, **kwargs):
            return {"image/svg+xml": self.data, "text/plain": "<IPython.core.display.SVG object>"}

        def __repr__(self):
            return "<IPython.core.display.SVG object>"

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

    class _Widget:
        _kind = "widget"

        def __init__(self, value=None, description="", **kwargs):
            self.id = uuid.uuid4().hex[:12]
            self.value = value
            self.description = "" if description is None else str(description)
            self.disabled = bool(kwargs.get("disabled", False))
            self.layout = kwargs.get("layout")
            self._extra = {}
            self._observers = []
            self._click_handlers = []
            self._group = None
            self._name = ""
            _WIDGETS[self.id] = self

        def _base_json(self):
            data = {
                "id": self.id,
                "kind": self._kind,
                "value": self.value,
                "description": self.description,
                "disabled": self.disabled,
            }
            data.update(self._extra)
            return data

        def _widget_json(self):
            return self._base_json()

        def _repr_mimebundle_(self, **kwargs):
            return {
                "application/vnd.pyforge.widget+json": self._widget_json(),
                "text/plain": self._plain(),
            }

        def _plain(self):
            return self._kind + "(" + repr(self.value) + ")"

        def __repr__(self):
            return self._plain()

        def observe(self, handler, names="value"):
            self._observers.append(handler)

        def unobserve(self, handler):
            self._observers = [h for h in self._observers if h is not handler]

        def on_click(self, handler):
            self._click_handlers.append(handler)

        def _notify(self, name="value", old=None):
            for handler in list(self._observers):
                try:
                    handler({"name": name, "old": old, "new": self.value, "owner": self, "type": "change"})
                except Exception:
                    pass
            if self._group is not None:
                _run_interact(self._group)

        def _set_value(self, value, from_event=True):
            old = self.value
            self.value = value
            if from_event:
                self._notify("value", old)

    class IntSlider(_Widget):
        _kind = "int-slider"

        def __init__(self, value=0, min=0, max=100, step=1, description="", **kwargs):
            super().__init__(int(value), description, **kwargs)
            self._extra = {"min": int(min), "max": int(max), "step": int(step)}

        def _set_value(self, value, from_event=True):
            try:
                ivalue = int(round(float(value)))
            except Exception:
                ivalue = self.value
            ivalue = max(self._extra["min"], min(self._extra["max"], ivalue))
            super()._set_value(ivalue, from_event)

    class FloatSlider(_Widget):
        _kind = "float-slider"

        def __init__(self, value=0.0, min=0.0, max=100.0, step=0.1, description="", **kwargs):
            super().__init__(float(value), description, **kwargs)
            self._extra = {"min": float(min), "max": float(max), "step": float(step)}

        def _set_value(self, value, from_event=True):
            try:
                fvalue = float(value)
            except Exception:
                fvalue = self.value
            fvalue = max(self._extra["min"], min(self._extra["max"], fvalue))
            super()._set_value(fvalue, from_event)

    class IntText(_Widget):
        _kind = "int-text"

        def __init__(self, value=0, description="", **kwargs):
            super().__init__(int(value), description, **kwargs)

        def _set_value(self, value, from_event=True):
            try:
                super()._set_value(int(float(value)), from_event)
            except Exception:
                pass

    class FloatText(_Widget):
        _kind = "float-text"

        def __init__(self, value=0.0, description="", **kwargs):
            super().__init__(float(value), description, **kwargs)

        def _set_value(self, value, from_event=True):
            try:
                super()._set_value(float(value), from_event)
            except Exception:
                pass

    class Text(_Widget):
        _kind = "text"

        def __init__(self, value="", description="", placeholder="", **kwargs):
            super().__init__("" if value is None else str(value), description, **kwargs)
            self._extra = {"placeholder": str(placeholder or "")}

    class Textarea(_Widget):
        _kind = "textarea"

        def __init__(self, value="", description="", placeholder="", rows=4, **kwargs):
            super().__init__("" if value is None else str(value), description, **kwargs)
            self._extra = {"placeholder": str(placeholder or ""), "rows": int(rows)}

    class Checkbox(_Widget):
        _kind = "checkbox"

        def __init__(self, value=False, description="", **kwargs):
            super().__init__(bool(value), description, **kwargs)

        def _set_value(self, value, from_event=True):
            if isinstance(value, str):
                value = value.lower() in ("true", "1", "yes", "on")
            super()._set_value(bool(value), from_event)

    class Dropdown(_Widget):
        _kind = "dropdown"

        def __init__(self, options=None, value=None, description="", **kwargs):
            raw = options if options is not None else []
            if isinstance(raw, dict):
                items = [{"label": str(k), "value": v} for k, v in raw.items()]
            else:
                items = [{"label": str(o), "value": o} for o in raw]
            super().__init__(value if value is not None else (items[0]["value"] if items else None), description, **kwargs)
            self._extra = {"options": items}
            self._option_values = [it["value"] for it in items]

        def _set_value(self, value, from_event=True):
            match = None
            found = False
            for opt in self._option_values:
                if str(opt) == str(value):
                    match = opt
                    found = True
                    break
            if not found and self._option_values:
                return
            super()._set_value(match if found else value, from_event)

    class ToggleButton(_Widget):
        _kind = "toggle-button"

        def __init__(self, value=False, description="", **kwargs):
            super().__init__(bool(value), description, **kwargs)
            self._extra = {"tooltip": str(kwargs.get("tooltip", "") or "")}

        def _set_value(self, value, from_event=True):
            if isinstance(value, str):
                value = value.lower() in ("true", "1", "yes", "on")
            super()._set_value(bool(value), from_event)

    class Button(_Widget):
        _kind = "button"

        def __init__(self, description="Button", **kwargs):
            super().__init__(kwargs.get("value", 0), description, **kwargs)
            self._extra = {"button_style": str(kwargs.get("button_style", "") or ""), "tooltip": str(kwargs.get("tooltip", "") or "")}

        def _plain(self):
            return "Button(" + repr(self.description) + ")"

    class HTML(_Widget):
        _kind = "html"

        def __init__(self, value="", **kwargs):
            super().__init__("" if value is None else str(value), "", **kwargs)

    class Label(_Widget):
        _kind = "label"

        def __init__(self, value="", **kwargs):
            super().__init__("" if value is None else str(value), "", **kwargs)

    class Output(_Widget):
        _kind = "output"

        def __init__(self, **kwargs):
            super().__init__("", "", **kwargs)
            _WIDGET_OUTPUTS[self.id] = []

        def _widget_json(self):
            data = self._base_json()
            data["outputs"] = _WIDGET_OUTPUTS.get(self.id, [])
            return data

        def clear_output(self, wait=False):
            _WIDGET_OUTPUTS[self.id] = []

        def __enter__(self):
            return self

        def __exit__(self, exc_type, exc, tb):
            return False

    class _WidgetModule(types.ModuleType):
        pass

    def _coerce_widget(value):
        if isinstance(value, bool):
            return Checkbox(value=value, description=str(value))
        if isinstance(value, int):
            lo = min(0, value - 50)
            hi = max(100, value + 50)
            return IntSlider(value=value, min=lo, max=hi, step=1, description="")
        if isinstance(value, float):
            return FloatSlider(value=value, min=min(0.0, value - 50.0), max=max(100.0, value + 50.0), step=0.1, description="")
        if isinstance(value, (list, tuple)):
            return Dropdown(options=[{"label": str(v), "value": v} for v in value], value=value[0] if value else None, description="")
        return Text(value="" if value is None else str(value), description="")

    def _widget_outputs_for(result):
        extra = []
        while _PENDING_DISPLAYS:
            obj = _PENDING_DISPLAYS.pop(0)
            extra.append({
                "output_type": "display_data",
                "data": mime_bundle(obj),
                "metadata": {},
            })
        if result is not None:
            extra.append({
                "output_type": "display_data",
                "data": mime_bundle(result),
                "metadata": {},
            })
        return extra

    def _run_interact(group_id):
        group = _WIDGETS.get(group_id)
        if group is None or group.get("kind") != "interact":
            return []
        values = {}
        for child_id in group.get("children", []):
            child = _WIDGETS.get(child_id)
            if child is not None:
                values[child._name] = child.value
        try:
            _clear_pending()
            out_buf = io.StringIO()
            err_buf = io.StringIO()
            with contextlib.redirect_stdout(out_buf), contextlib.redirect_stderr(err_buf):
                result = group["fn"](**values)
            outputs = []
            if out_buf.getvalue():
                outputs.append({"output_type": "stream", "name": "stdout", "text": out_buf.getvalue()})
            if err_buf.getvalue():
                outputs.append({"output_type": "stream", "name": "stderr", "text": err_buf.getvalue()})
            outputs.extend(_widget_outputs_for(result))
            outputs.extend(_figure_outputs())
        except Exception as exc:
            outputs = [format_error(exc)]
        _WIDGET_OUTPUTS[group_id] = outputs
        return outputs

    def _make_interact_group(fn, params):
        group_id = uuid.uuid4().hex[:12]
        children = []
        values = {}
        for name, spec in params.items():
            if isinstance(spec, _Widget):
                widget = spec
            elif isinstance(spec, dict):
                spec = dict(spec)
                kind = spec.pop("kind", None)
                if kind == "int-slider":
                    widget = IntSlider(**spec)
                elif kind == "float-slider":
                    widget = FloatSlider(**spec)
                elif kind == "int-text":
                    widget = IntText(**spec)
                elif kind == "float-text":
                    widget = FloatText(**spec)
                elif kind == "text":
                    widget = Text(**spec)
                elif kind == "textarea":
                    widget = Textarea(**spec)
                elif kind == "checkbox":
                    widget = Checkbox(**spec)
                elif kind == "dropdown":
                    widget = Dropdown(**spec)
                elif kind == "toggle-button":
                    widget = ToggleButton(**spec)
                elif kind == "html":
                    widget = HTML(**spec)
                elif kind == "label":
                    widget = Label(**spec)
                elif "options" in spec:
                    widget = Dropdown(**spec)
                elif isinstance(spec.get("value", 0), bool):
                    widget = Checkbox(**spec)
                elif isinstance(spec.get("value", 0), int):
                    widget = IntSlider(**spec)
                elif isinstance(spec.get("value", 0), float):
                    widget = FloatSlider(**spec)
                else:
                    widget = Text(**spec)
            else:
                widget = _coerce_widget(spec)
                if not widget.description:
                    widget.description = name
            widget._name = name
            widget._group = group_id
            children.append(widget.id)
            _WIDGETS[widget.id] = widget
            values[name] = widget.value
        _WIDGETS[group_id] = {
            "kind": "interact",
            "id": group_id,
            "children": children,
            "fn": fn,
            "names": list(params.keys()),
        }
        _run_interact(group_id)
        return group_id, children

    class _InteractGroup:
        def __init__(self, group_id, children):
            self.id = group_id
            self._children = children

        def _widget_json(self):
            controls = []
            for cid in self._children:
                child = _WIDGETS.get(cid)
                if child is not None:
                    controls.append(child._widget_json())
            return {
                "id": self.id,
                "kind": "interact",
                "controls": controls,
                "outputs": _WIDGET_OUTPUTS.get(self.id, []),
            }

        def _repr_mimebundle_(self, **kwargs):
            return {
                "application/vnd.pyforge.widget+json": self._widget_json(),
                "text/html": '<div class="pf-widget-out" data-widget-id="' + self.id + '"></div>',
                "text/plain": "<interactive widget " + self.id + ">",
            }

        def __repr__(self):
            return "<interactive widget " + self.id + ">"

    def interact(fn, **params):
        group_id, children = _make_interact_group(fn, params)
        return _InteractGroup(group_id, children)

    def interactive(fn, **params):
        def wrapper(*args, **kwargs):
            if not params and not kwargs:
                return interact(fn)
            return interact(fn, **params)
        if params:
            wrapper.widget = interact(fn, **params)
        return wrapper

    def widget_event(payload_json):
        try:
            payload = json.loads(payload_json)
        except Exception:
            return json.dumps({"outputs": [], "group": None, "widget": None})
        wid = str(payload.get("id", ""))
        entry = _WIDGETS.get(wid)
        if entry is None:
            return json.dumps({"outputs": [], "group": None, "widget": None})
        if isinstance(entry, dict):
            if entry.get("kind") == "interact":
                outputs = _run_interact(wid)
                return json.dumps({
                    "outputs": outputs,
                    "group": wid,
                    "widget": _InteractGroup(wid, entry.get("children", []))._widget_json(),
                }, ensure_ascii=False)
            return json.dumps({"outputs": [], "group": None, "widget": None})
        widget = entry
        name = str(payload.get("name", "value"))
        if name == "click":
            for handler in list(widget._click_handlers):
                try:
                    handler(widget)
                except Exception:
                    pass
            outputs = _widget_outputs_for(None)
            return json.dumps({"outputs": outputs, "group": None, "widget": widget._widget_json()}, ensure_ascii=False)
        if "value" in payload:
            widget._set_value(payload.get("value"), True)
        group_id = widget._group
        outputs = _run_interact(group_id) if group_id else []
        result = {"outputs": outputs, "group": group_id, "widget": widget._widget_json()}
        if group_id and group_id in _WIDGETS:
            children = _WIDGETS[group_id].get("children", [])
            result["group_widget"] = _InteractGroup(group_id, children)._widget_json()
        return json.dumps(result, ensure_ascii=False)

    globals()["widget_event"] = widget_event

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
    disp.SVG = SVG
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
    builtins.SVG = SVG

    wmod = types.ModuleType("ipywidgets")
    for _cls in (IntSlider, FloatSlider, IntText, FloatText, Text, Textarea, Checkbox, Dropdown, ToggleButton, Button, HTML, Label, Output):
        setattr(wmod, _cls.__name__, _cls)
    wmod.interact = interact
    wmod.interactive = interactive
    wmod.Widget = _Widget
    sys.modules.setdefault("ipywidgets", wmod)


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


def _repr_svg_safe(obj):
    fn = getattr(obj, "_repr_svg_", None)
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


def _json_safe(value, depth=0):
    if depth > 40:
        return str(value)
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    if isinstance(value, dict):
        return {str(k): _json_safe(v, depth + 1) for k, v in value.items()}
    if isinstance(value, (list, tuple, set)):
        return [_json_safe(v, depth + 1) for v in value]
    if isinstance(value, (bytes, bytearray)):
        try:
            return bytes(value).decode("utf-8", "replace")
        except Exception:
            return ""
    for attr in ("tolist", "to_list"):
        fn = getattr(value, attr, None)
        if callable(fn):
            try:
                return _json_safe(fn(), depth + 1)
            except Exception:
                pass
    item = getattr(value, "item", None)
    if callable(item):
        try:
            return _json_safe(item(), depth + 1)
        except Exception:
            pass
    return str(value)


def _repr_mimebundle_safe(obj):
    fn = getattr(obj, "_repr_mimebundle_", None)
    if not callable(fn):
        return None
    try:
        value = fn()
    except Exception:
        return None
    if isinstance(value, tuple) and len(value) >= 1:
        value = value[0]
    return value if isinstance(value, dict) else None


def _plotly_json_safe(obj):
    raw = None
    fn = getattr(obj, "to_plotly_json", None)
    if callable(fn):
        try:
            raw = fn()
        except Exception:
            raw = None
    if raw is None:
        return None
    try:
        import plotly.utils as _pu
        encoded = json.dumps(raw, cls=_pu.PlotlyJSONEncoder)
        text = encoded if len(encoded) <= _MAX_PLOTLY else None
    except Exception:
        text = None
    safe = _json_safe(raw)
    try:
        size = len(json.dumps(safe, ensure_ascii=False))
    except Exception:
        return None
    if size > _MAX_PLOTLY:
        return None
    return safe


def _pf_plotly_show(fig, *args, **kwargs):
    try:
        display(fig)
    except Exception:
        pass
    return None


def _patch_plotly_module(pio):
    global _PLOTLY_PATCHED
    try:
        if pio is not None and getattr(pio, "show", None) is not _pf_plotly_show:
            pio.show = _pf_plotly_show
            _PLOTLY_PATCHED = True
    except Exception:
        pass


def _ensure_plotly_shim():
    pio = sys.modules.get("plotly.io")
    if pio is not None:
        _patch_plotly_module(pio)


def _js_debug_pause(info_json):
    try:
        import js
        fn = getattr(js.globalThis, "__pfDebugPause", None)
        if fn is None:
            return 2
        return int(fn(info_json))
    except Exception:
        return 2


def set_debug(config_json):
    global _DEBUG_ENABLED, _DEBUG_BREAKPOINTS, _DEBUG_STEP, _DEBUG_PAUSE
    try:
        cfg = json.loads(config_json)
    except Exception:
        cfg = {}
    _DEBUG_ENABLED = bool(cfg.get("enabled"))
    _DEBUG_STEP = bool(cfg.get("step"))
    raw = cfg.get("breakpoints") or {}
    _DEBUG_BREAKPOINTS = {}
    if isinstance(raw, dict):
        for fname, lines in raw.items():
            clean = set()
            for line in lines or []:
                try:
                    clean.add(int(line))
                except Exception:
                    pass
            _DEBUG_BREAKPOINTS[str(fname)] = clean
    _DEBUG_PAUSE = _js_debug_pause if (_DEBUG_ENABLED and cfg.get("pause", True)) else None


def _debug_locals_json(frame):
    items = {}
    try:
        keys = sorted(k for k in frame.f_locals.keys() if isinstance(k, str) and not k.startswith("__"))
    except Exception:
        return "{}"
    for key in keys[:60]:
        try:
            val = frame.f_locals[key]
        except Exception:
            continue
        try:
            rep = repr(val)
        except Exception:
            rep = "<unrepresentable>"
        if len(rep) > 180:
            rep = rep[:177] + "..."
        items[key] = {"type": type(val).__name__, "repr": rep}
    try:
        return json.dumps(items, ensure_ascii=False)
    except Exception:
        return "{}"


def _trace_dispatch(frame, event, arg):
    global _DEBUG_STEP
    if event != "line":
        return _trace_dispatch
    filename = frame.f_code.co_filename or ""
    if not _is_user_frame(filename):
        return _trace_dispatch
    if _DEBUG_PAUSE is None:
        return _trace_dispatch
    display_name = _display_filename(filename)
    lineno = frame.f_lineno
    hit = _DEBUG_STEP or lineno in _DEBUG_BREAKPOINTS.get(display_name, set()) or lineno in _DEBUG_BREAKPOINTS.get(filename, set())
    if not hit:
        return _trace_dispatch
    try:
        line_text = ""
        import linecache
        line_text = (linecache.getline(filename, lineno) or "").strip()
    except Exception:
        line_text = ""
    info = {
        "filename": display_name,
        "lineno": int(lineno),
        "locals": json.loads(_debug_locals_json(frame)),
        "line": line_text[:200],
    }
    try:
        cmd = int(_DEBUG_PAUSE(json.dumps(info, ensure_ascii=False)))
    except Exception:
        cmd = 2
    if cmd == 3:
        raise KeyboardInterrupt("Stopped in debugger.")
    _DEBUG_STEP = cmd == 1
    return _trace_dispatch


def mime_bundle(obj):
    data = {}
    try:
        text = repr(obj)
    except Exception as exc:
        text = "<repr failed: " + str(exc) + ">"
    data["text/plain"] = _truncate(text, _MAX_TEXT)
    bundle = _repr_mimebundle_safe(obj)
    if bundle is not None:
        widget = bundle.get("application/vnd.pyforge.widget+json")
        if isinstance(widget, dict):
            data["application/vnd.pyforge.widget+json"] = _json_safe(widget)
        svg_bundle = bundle.get("image/svg+xml")
        if isinstance(svg_bundle, str) and svg_bundle.strip():
            data["image/svg+xml"] = _truncate(svg_bundle, _MAX_HTML)
        plotly_data = bundle.get("application/vnd.plotly.v1+json")
        if plotly_data is None and type(obj).__module__.split(".")[0] == "plotly":
            plotly_data = _plotly_json_safe(obj)
        if plotly_data is not None:
            safe_plotly = _json_safe(plotly_data)
            try:
                size = len(json.dumps(safe_plotly, ensure_ascii=False))
            except Exception:
                size = _MAX_PLOTLY + 1
            if size <= _MAX_PLOTLY:
                data["application/vnd.plotly.v1+json"] = safe_plotly
                data["text/html"] = _truncate(
                    "<div class=\"pf-plotly-placeholder\">Plotly figure (" + str(size) + " bytes)</div>",
                    _MAX_HTML,
                )
    if "text/html" not in data:
        html = _repr_html_safe(obj)
        if html is not None:
            data["text/html"] = _truncate(html, _MAX_HTML)
    md = _repr_markdown_safe(obj)
    if md is not None:
        data["text/markdown"] = _truncate(md, _MAX_TEXT)
    if "image/svg+xml" not in data:
        svg = _repr_svg_safe(obj)
        if svg is not None:
            data["image/svg+xml"] = _truncate(svg, _MAX_HTML)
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
    _ensure_plotly_shim()
    use_trace = bool(_DEBUG_ENABLED and _DEBUG_PAUSE is not None)
    if use_trace:
        sys.settrace(_trace_dispatch)
    try:
        try:
            result = await eval_code_async(code, globals=ns, filename=filename)
        except BaseException as exc:
            if use_trace:
                sys.settrace(None)
            extra = collect_outputs(None, 0)
            extra.append(format_error(exc))
            return json.dumps({"ok": False, "outputs": extra}, ensure_ascii=False)
        if use_trace:
            sys.settrace(None)
        try:
            outputs = collect_outputs(result, execution_count)
        except Exception as exc:
            outputs = [{"output_type": "stream", "name": "stderr", "text": "Could not format output: " + str(exc) + "\n"}]
        return json.dumps({"ok": True, "outputs": outputs}, ensure_ascii=False)
    finally:
        if use_trace:
            try:
                sys.settrace(None)
            except Exception:
                pass


def _sql_ident(name):
    return '"' + str(name).replace('"', '""') + '"'


def _split_sql_statements(sql):
    stmts = []
    buf = []
    in_single = False
    in_double = False
    in_line_comment = False
    in_block_comment = False
    i = 0
    n = len(sql)
    while i < n:
        ch = sql[i]
        nxt = sql[i + 1] if i + 1 < n else ""
        if in_line_comment:
            buf.append(ch)
            if ch == "\n":
                in_line_comment = False
            i += 1
            continue
        if in_block_comment:
            buf.append(ch)
            if ch == "*" and nxt == "/":
                buf.append(nxt)
                in_block_comment = False
                i += 2
                continue
            i += 1
            continue
        if not in_single and not in_double:
            if ch == "-" and nxt == "-":
                in_line_comment = True
                buf.append(ch)
                i += 1
                continue
            if ch == "/" and nxt == "*":
                in_block_comment = True
                buf.append(ch)
                i += 1
                continue
        if ch == "'" and not in_double:
            if in_single and nxt == "'":
                buf.append("''")
                i += 2
                continue
            in_single = not in_single
        elif ch == '"' and not in_single:
            if in_double and nxt == '"':
                buf.append('""')
                i += 2
                continue
            in_double = not in_double
        if ch == ";" and not in_single and not in_double:
            stmt = "".join(buf).strip()
            if stmt:
                stmts.append(stmt)
            buf = []
        else:
            buf.append(ch)
        i += 1
    tail = "".join(buf).strip()
    if tail:
        stmts.append(tail)
    return stmts


def _load_csv_tables(conn):
    import csv as _csv
    loaded = []
    seen = set()
    for root, dirs, files in os.walk(_CWD):
        dirs[:] = [d for d in dirs if not d.startswith(".") and d != "__pycache__" and d != "node_modules"]
        for name in sorted(files):
            lower = name.lower()
            if not (lower.endswith(".csv") or lower.endswith(".tsv")):
                continue
            base = os.path.splitext(name)[0]
            table = re.sub(r"[^A-Za-z0-9_]", "_", base).strip("_") or "data"
            if table[0].isdigit():
                table = "t_" + table
            if table.lower().startswith("sqlite_"):
                table = "t_" + table
            candidate = table
            suffix = 2
            while candidate.lower() in seen:
                candidate = table + "_" + str(suffix)
                suffix += 1
            table = candidate
            seen.add(table.lower())
            full = os.path.join(root, name)
            delim = "\t" if lower.endswith(".tsv") else ","
            try:
                if os.path.getsize(full) > 1500000:
                    continue
                with open(full, "r", encoding="utf-8-sig", newline="") as fh:
                    reader = _csv.reader(fh, delimiter=delim)
                    header = next(reader, None)
                    if not header:
                        continue
                    cols = []
                    used = set()
                    for idx, label in enumerate(header[:200]):
                        clean = re.sub(r"\s+", "_", str(label).strip()) or ("col_" + str(idx + 1))
                        base_col = clean
                        n2 = 2
                        while clean.lower() in used:
                            clean = base_col + "_" + str(n2)
                            n2 += 1
                        used.add(clean.lower())
                        cols.append(clean)
                    col_sql = ", ".join(_sql_ident(c) + " TEXT" for c in cols)
                    conn.execute("CREATE TABLE " + _sql_ident(table) + " (" + col_sql + ")")
                    placeholders = ", ".join(["?"] * len(cols))
                    insert_sql = "INSERT INTO " + _sql_ident(table) + " VALUES (" + placeholders + ")"
                    batch = []
                    for row in reader:
                        if len(batch) >= 500:
                            conn.executemany(insert_sql, batch)
                            batch = []
                        if len(row) < len(cols):
                            row = row + [""] * (len(cols) - len(row))
                        batch.append([str(v) for v in row[:len(cols)]])
                    if batch:
                        conn.executemany(insert_sql, batch)
                    loaded.append(table)
            except Exception:
                continue
    conn.commit()
    return loaded


def _sql_html_table(columns, rows):
    head = "".join("<th>" + _html_escape(c) + "</th>" for c in columns)
    body = []
    for row in rows:
        cells = []
        for value in row:
            text = "" if value is None else str(value)
            if len(text) > 300:
                text = text[:297] + "..."
            cells.append("<td>" + _html_escape(text) + "</td>")
        body.append("<tr>" + "".join(cells) + "</tr>")
    return (
        '<div class="pf-sql-result"><table class="pf-data-table"><thead><tr>'
        + head
        + "</tr></thead><tbody>"
        + "".join(body)
        + "</tbody></table></div>"
    )


def _sql_plain_table(columns, rows):
    lines = ["\t".join(str(c) for c in columns)]
    for row in rows:
        cells = []
        for value in row:
            text = "" if value is None else str(value)
            if len(text) > 300:
                text = text[:297] + "..."
            cells.append(text.replace("\t", " ").replace("\n", " "))
        lines.append("\t".join(cells))
    return "\n".join(lines)


def run_sql(sql, files_json):
    global _SQLITE
    try:
        import sqlite3 as _sqlite3
    except Exception as exc:
        return json.dumps({"ok": False, "outputs": [{"output_type": "error", "ename": "ImportError", "evalue": "sqlite3 is not available: " + str(exc), "traceback": ["ImportError: sqlite3 is not available"]}]}, ensure_ascii=False)
    try:
        if files_json:
            fs_write_files(files_json)
    except Exception:
        pass
    text = str(sql or "")
    lines = text.split("\n")
    if lines and lines[0].strip().lower().startswith("%%sql"):
        text = "\n".join(lines[1:])
    statements = _split_sql_statements(text)
    outputs = []
    ok = True
    conn = None
    try:
        conn = _sqlite3.connect(":memory:")
        tables = _load_csv_tables(conn)
        if tables:
            outputs.append({"output_type": "stream", "name": "stdout", "text": "Loaded tables: " + ", ".join(tables) + "\n"})
        for stmt in statements:
            try:
                cur = conn.cursor()
                cur.execute(stmt)
                if cur.description is not None:
                    columns = [d[0] for d in cur.description]
                    rows = cur.fetchmany(500)
                    more = cur.fetchone() is not None
                    html = _sql_html_table(columns, rows)
                    if more:
                        html += '<p class="sql-note">Showing first 500 rows.</p>'
                    plain = _sql_plain_table(columns, rows)
                    if more:
                        plain += "\n… showing first 500 rows"
                    outputs.append({
                        "output_type": "display_data",
                        "data": {"text/html": html, "text/plain": plain},
                        "metadata": {},
                    })
                else:
                    conn.commit()
                    affected = cur.rowcount if cur.rowcount is not None and cur.rowcount >= 0 else 0
                    outputs.append({"output_type": "stream", "name": "stdout", "text": "OK (" + str(affected) + " rows affected)\n"})
            except Exception as exc:
                ok = False
                outputs.append({
                    "output_type": "error",
                    "ename": "SQLError",
                    "evalue": str(exc),
                    "traceback": ["SQLError: " + str(exc)],
                })
                break
    except Exception as exc:
        ok = False
        outputs.append({"output_type": "error", "ename": "SQLError", "evalue": str(exc), "traceback": ["SQLError: " + str(exc)]})
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass
    if not statements:
        outputs.append({"output_type": "stream", "name": "stdout", "text": "No SQL statement to run.\n"})
    return json.dumps({"ok": ok, "outputs": outputs}, ensure_ascii=False)


def run_tests(files_json):
    import unittest
    started = time.time()
    try:
        files = json.loads(files_json or "{}")
    except Exception:
        files = {}
    tmp = tempfile.mkdtemp(prefix="pyforge-tests-")
    written = 0
    for rel, content in (files or {}).items():
        norm = _safe_rel(rel)
        if not norm:
            continue
        text = str(content)
        if len(text) > 600000:
            continue
        full = os.path.join(tmp, norm)
        parent = os.path.dirname(full)
        try:
            if parent and not os.path.isdir(parent):
                os.makedirs(parent, exist_ok=True)
            with open(full, "w", encoding="utf-8", newline="") as fh:
                fh.write(text)
            written += 1
        except Exception:
            continue

    old_cwd = os.getcwd()
    path_added = False
    records = []

    class RecordingResult(unittest.TextTestResult):
        def startTest(self, test):
            self._pf_start = time.time()
            super().startTest(test)

        def _record(self, test, status, message=""):
            elapsed = int(round((time.time() - getattr(self, "_pf_start", time.time())) * 1000))
            records.append({
                "name": str(test),
                "status": status,
                "message": message[-1200:] if message else "",
                "durationMs": elapsed,
            })

        def addSuccess(self, test):
            super().addSuccess(test)
            self._record(test, "pass")

        def addFailure(self, test, err):
            super().addFailure(test, err)
            self._record(test, "fail", self._exc_info_to_string(err, test))

        def addError(self, test, err):
            super().addError(test, err)
            self._record(test, "error", self._exc_info_to_string(err, test))

        def addSkip(self, test, reason):
            super().addSkip(test, reason)
            self._record(test, "skip", str(reason))

        def addExpectedFailure(self, test, err):
            super().addExpectedFailure(test, err)
            self._record(test, "pass", "expected failure")

        def addUnexpectedSuccess(self, test):
            super().addUnexpectedSuccess(test)
            self._record(test, "fail", "unexpected success")

    stream = io.StringIO()
    try:
        os.chdir(tmp)
        sys.path.insert(0, tmp)
        path_added = True
        loader = unittest.TestLoader()
        suite = unittest.TestSuite()
        suite.addTests(loader.discover(tmp, pattern="test*.py", top_level_dir=tmp))
        try:
            suite.addTests(loader.discover(tmp, pattern="*_test.py", top_level_dir=tmp))
        except Exception:
            pass
        runner = unittest.TextTestRunner(stream=stream, verbosity=1, resultclass=RecordingResult)
        result = runner.run(suite)
        total = len(records)
        passed = sum(1 for r in records if r["status"] == "pass")
        failed = sum(1 for r in records if r["status"] == "fail")
        errors = sum(1 for r in records if r["status"] == "error")
        skipped = sum(1 for r in records if r["status"] == "skip")
        elapsed_ms = int(round((time.time() - started) * 1000))
        summary = {
            "total": total,
            "passed": passed,
            "failed": failed,
            "errors": errors,
            "skipped": skipped,
            "files": written,
            "timeMs": elapsed_ms,
            "successful": bool(result.wasSuccessful()),
        }
        payload = {
            "ok": True,
            "tests": records,
            "summary": summary,
            "output": stream.getvalue()[-4000:],
            "note": "" if total else "No tests discovered. Add test_*.py or *_test.py files to the workspace.",
        }
        return json.dumps(payload, ensure_ascii=False)
    except Exception as exc:
        return json.dumps({"ok": False, "tests": records, "summary": {"total": len(records), "passed": 0, "failed": 0, "errors": 1, "skipped": 0, "files": written, "timeMs": int(round((time.time() - started) * 1000)), "successful": False}, "error": str(exc), "output": stream.getvalue()[-4000:], "note": ""}, ensure_ascii=False)
    finally:
        try:
            os.chdir(old_cwd)
        except Exception:
            pass
        if path_added:
            try:
                sys.path.remove(tmp)
            except Exception:
                pass
        try:
            shutil.rmtree(tmp, ignore_errors=True)
        except Exception:
            pass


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


def _install_plotly_import_hook():
    if getattr(builtins, "_pf_import_hook", False):
        return
    original = builtins.__import__

    def _hook(name, globals=None, locals=None, fromlist=(), level=0):
        mod = original(name, globals, locals, fromlist, level)
        if name and (name == "plotly" or name.startswith("plotly.")):
            _ensure_plotly_shim()
        return mod

    builtins.__import__ = _hook
    builtins._pf_import_hook = True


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
    _install_plotly_import_hook()
`;
