// Central configuration for PyForge. Everything external is pinned here.

export const CONFIG = {
  appName: 'PyForge',
  appVersion: '1.1.0',
  pyodideVersion: '0.29.5',
  pyodideBaseUrl: 'https://cdn.jsdelivr.net/pyodide/v0.29.5/full/',
  monacoBaseUrl: 'https://cdn.jsdelivr.net/npm/monaco-editor@0.52.2/min',
  pythonVersion: '3.13.2',
  storage: {
    dbName: 'pyforge',
    storeName: 'kv',
    key: 'workspace-v1',
    localStorageKey: 'pyforge.workspace.v1',
  },
  limits: {
    maxUploadBytes: 2 * 1024 * 1024,
    maxRuntimeFileBytes: 2 * 1024 * 1024,
    maxSyncBackBytes: 1.5 * 1024 * 1024,
    maxStdinBytes: 65536,
    autosaveDelayMs: 700,
    interruptFallbackMs: 1800,
    maxOutputText: 400000,
  },
  github: {
    apiBase: 'https://api.github.com',
  },
};

// Libraries that cannot run in the browser. Keys are lowercase package and
// import names. Shown verbatim to the user when someone tries to use one.
export const BLOCKED_LIBRARIES = {
  tensorflow: {
    label: 'TensorFlow',
    why: 'TensorFlow ships compiled C++/CUDA binaries and has no WebAssembly build, so it cannot run inside the browser sandbox.',
    alt: 'Use NumPy, SciPy or scikit-learn for numerical work and classic machine learning.',
  },
  'tensorflow-cpu': {
    label: 'TensorFlow',
    why: 'TensorFlow ships compiled C++/CUDA binaries and has no WebAssembly build, so it cannot run inside the browser sandbox.',
    alt: 'Use NumPy, SciPy or scikit-learn for numerical work and classic machine learning.',
  },
  'tensorflow-gpu': {
    label: 'TensorFlow',
    why: 'TensorFlow ships compiled C++/CUDA binaries and has no WebAssembly build, so it cannot run inside the browser sandbox.',
    alt: 'Use NumPy, SciPy or scikit-learn for numerical work and classic machine learning.',
  },
  'tensorflow-lite': {
    label: 'TensorFlow Lite',
    why: 'TensorFlow Lite depends on native C++ runtimes and has no WebAssembly wheel for Pyodide.',
    alt: 'Use scikit-learn or NumPy for on-device style models in the browser.',
  },
  tf_keras: {
    label: 'tf-keras',
    why: 'tf-keras is a wrapper around TensorFlow, which needs native C++/CUDA libraries that cannot run in the browser.',
    alt: 'Use scikit-learn for classic machine learning.',
  },
  torch: {
    label: 'PyTorch',
    why: 'PyTorch requires native C++/CPU/CUDA kernels and does not provide a WebAssembly build for browsers.',
    alt: 'Try scikit-learn, NumPy or SciPy instead.',
  },
  pytorch: {
    label: 'PyTorch',
    why: 'PyTorch requires native C++/CPU/CUDA kernels and does not provide a WebAssembly build for browsers.',
    alt: 'Try scikit-learn, NumPy or SciPy instead.',
  },
  torchvision: {
    label: 'torchvision',
    why: 'torchvision is built on PyTorch, which needs native C++/CUDA kernels that cannot run in the browser.',
    alt: 'Try scikit-learn or Pillow for image utilities.',
  },
  torchaudio: {
    label: 'torchaudio',
    why: 'torchaudio is built on PyTorch, which needs native C++/CUDA kernels that cannot run in the browser.',
    alt: 'Try NumPy or SciPy for signal processing.',
  },
  keras: {
    label: 'Keras',
    why: 'Keras needs a backend such as TensorFlow, JAX or PyTorch, and none of those native backends can run in the browser.',
    alt: 'Use scikit-learn for classic machine learning in the browser.',
  },
  jax: {
    label: 'JAX',
    why: 'JAX depends on XLA, a compiled native library that has no WebAssembly build for browsers.',
    alt: 'Use NumPy for array computing in the browser.',
  },
  jaxlib: {
    label: 'jaxlib',
    why: 'jaxlib ships compiled XLA binaries that cannot run inside the browser sandbox.',
    alt: 'Use NumPy for array computing in the browser.',
  },
  flax: {
    label: 'Flax',
    why: 'Flax is built on JAX/XLA, which requires native compiled libraries unavailable in the browser.',
    alt: 'Use NumPy or scikit-learn instead.',
  },
  numba: {
    label: 'Numba',
    why: 'Numba compiles Python to native machine code with LLVM at runtime, which is not possible inside the browser sandbox.',
    alt: 'Use NumPy vectorized operations for speed.',
  },
  llvmlite: {
    label: 'llvmlite',
    why: 'llvmlite needs LLVM to generate native machine code, which the browser sandbox cannot run.',
    alt: 'Use NumPy for numeric work.',
  },
  cupy: {
    label: 'CuPy',
    why: 'CuPy needs an NVIDIA GPU and CUDA drivers, which are not exposed to the browser runtime.',
    alt: 'Use NumPy, which runs on CPU inside the browser.',
  },
  cv2: {
    label: 'OpenCV (cv2)',
    why: 'OpenCV for Python ships compiled C++ wheels and has no WebAssembly build on PyPI, so micropip cannot install it.',
    alt: 'Use Pillow, NumPy or scikit-image (pure-Python parts) for basic image work, or OpenCV.js in JavaScript.',
  },
  'opencv-python': {
    label: 'OpenCV',
    why: 'opencv-python is a compiled C++ extension with no WebAssembly wheel, so it cannot run in the browser.',
    alt: 'Use Pillow, NumPy or scikit-image for basic image work.',
  },
  'opencv-python-headless': {
    label: 'OpenCV',
    why: 'opencv-python-headless is a compiled C++ extension with no WebAssembly wheel, so it cannot run in the browser.',
    alt: 'Use Pillow, NumPy or scikit-image for basic image work.',
  },
  'opencv-contrib-python': {
    label: 'OpenCV',
    why: 'OpenCV contrib is a compiled C++ extension with no WebAssembly wheel, so it cannot run in the browser.',
    alt: 'Use Pillow, NumPy or scikit-image for basic image work.',
  },
  onnxruntime: {
    label: 'ONNX Runtime',
    why: 'onnxruntime ships native C++ binaries and does not have a WebAssembly wheel for Pyodide.',
    alt: 'Use ONNX Runtime Web from JavaScript, or scikit-learn in Python.',
  },
  'onnxruntime-gpu': {
    label: 'ONNX Runtime GPU',
    why: 'onnxruntime-gpu needs native CUDA binaries and a GPU, which are not available in the browser runtime.',
    alt: 'Use ONNX Runtime Web from JavaScript, or scikit-learn in Python.',
  },
  xgboost: {
    label: 'XGBoost',
    why: 'XGBoost ships compiled C++ binaries with no WebAssembly wheel, so it cannot be installed in the browser.',
    alt: 'Use scikit-learn’s GradientBoostingClassifier or HistGradientBoostingClassifier.',
  },
  lightgbm: {
    label: 'LightGBM',
    why: 'LightGBM ships compiled C++ binaries with no WebAssembly wheel, so it cannot be installed in the browser.',
    alt: 'Use scikit-learn’s HistGradientBoostingClassifier.',
  },
  catboost: {
    label: 'CatBoost',
    why: 'CatBoost ships compiled C++ binaries with no WebAssembly wheel, so it cannot be installed in the browser.',
    alt: 'Use scikit-learn’s gradient boosting models.',
  },
  pygame: {
    label: 'Pygame',
    why: 'Pygame needs SDL native libraries and a desktop window, neither of which exists inside the browser sandbox.',
    alt: 'Use Matplotlib for 2D graphics, or plain JavaScript canvas for games.',
  },
  selenium: {
    label: 'Selenium',
    why: 'Selenium drives a separate desktop browser process, which is not available inside a browser tab.',
    alt: 'Use Pyodide’s js module or fetch() through the browser APIs instead.',
  },
  playwright: {
    label: 'Playwright',
    why: 'Playwright launches native browser binaries, which cannot run inside the browser sandbox.',
    alt: 'Use Pyodide’s js module to interact with the current page.',
  },
  tkinter: {
    label: 'Tkinter',
    why: 'Tkinter needs a native Tcl/Tk windowing toolkit, which does not exist in the browser sandbox.',
    alt: 'Use Matplotlib for plots and HTML outputs or the file sidebar for results.',
  },
  pyqt5: {
    label: 'PyQt5',
    why: 'Qt is a native desktop GUI toolkit with no WebAssembly build for the browser sandbox.',
    alt: 'Use Matplotlib for plots and HTML outputs.',
  },
  pyqt6: {
    label: 'PyQt6',
    why: 'Qt is a native desktop GUI toolkit with no WebAssembly build for the browser sandbox.',
    alt: 'Use Matplotlib for plots and HTML outputs.',
  },
  pyside6: {
    label: 'PySide6',
    why: 'Qt is a native desktop GUI toolkit with no WebAssembly build for the browser sandbox.',
    alt: 'Use Matplotlib for plots and HTML outputs.',
  },
  wxpython: {
    label: 'wxPython',
    why: 'wxPython wraps native desktop widgets that cannot exist inside a browser tab.',
    alt: 'Use Matplotlib for plots and HTML outputs.',
  },
  'llama-cpp-python': {
    label: 'llama-cpp-python',
    why: 'llama-cpp-python compiles native C++ inference code and needs native threads and model files on disk.',
    alt: 'Use smaller NumPy/scikit-learn models in the browser.',
  },
  vllm: {
    label: 'vLLM',
    why: 'vLLM needs CUDA GPUs and compiled native kernels, which are not available in the browser runtime.',
    alt: 'This runtime is best for NumPy, pandas, Matplotlib, SciPy and scikit-learn.',
  },
  bitsandbytes: {
    label: 'bitsandbytes',
    why: 'bitsandbytes ships native CUDA quantization kernels that cannot run in the browser.',
    alt: 'This runtime is best for NumPy, pandas, Matplotlib, SciPy and scikit-learn.',
  },
};

// Import name -> PyPI distribution name for pure-Python packages whose names
// differ. Built-in Pyodide packages (numpy, sklearn, PIL, yaml, ...) are
// handled by pyodide.loadPackagesFromImports before this map is consulted.
export const IMPORT_TO_PYPI = {
  skimage: 'scikit-image',
  bio: 'biopython',
  dateutil: 'python-dateutil',
  dotenv: 'python-dotenv',
  serial: 'pyserial',
  usb: 'pyusb',
  crypto: 'pycryptodome',
  jwt: 'pyjwt',
  openssl: 'pyopenssl',
  magic: 'python-magic',
  docx: 'python-docx',
  pptx: 'python-pptx',
  fitz: 'pymupdf',
  attr: 'attrs',
  bs4: 'beautifulsoup4',
  yaml: 'pyyaml',
  pil: 'pillow',
  sklearn: 'scikit-learn',
  cv2: 'opencv-python',
  wx: 'wxpython',
};

export const QUICK_PACKAGES = [
  { name: 'numpy', label: 'NumPy', desc: 'Arrays, linear algebra, random numbers', icon: 'N' },
  { name: 'pandas', label: 'pandas', desc: 'DataFrames, CSV, tables and analysis', icon: 'P' },
  { name: 'matplotlib', label: 'Matplotlib', desc: 'Plots and charts rendered inline', icon: 'M' },
  { name: 'scipy', label: 'SciPy', desc: 'Optimization, stats, linear algebra, signal', icon: 'S' },
  { name: 'scikit-learn', label: 'scikit-learn', desc: 'Machine learning models and metrics', icon: 'L' },
  { name: 'micropip', label: 'micropip', desc: 'Install pure-Python packages from PyPI', icon: 'μ' },
];

export function resolvePyodideBaseUrl() {
  try {
    const params = new URLSearchParams(window.location.search);
    const override = params.get('pyodide') || window.PYFORGE_CONFIG?.pyodideBaseUrl;
    if (override) {
      const url = new URL(override, window.location.href);
      return url.href.endsWith('/') ? url.href : `${url.href}/`;
    }
  } catch {
    // ignore malformed overrides and fall through to the CDN
  }
  return CONFIG.pyodideBaseUrl;
}

export function lookupBlocked(name) {
  const raw = String(name || '').trim().toLowerCase();
  if (!raw) return null;
  const base = raw
    .replace(/\[.*\]/g, '')
    .split(/[<>=!~;@\s]/)[0]
    .trim();
  return (
    BLOCKED_LIBRARIES[base] ||
    BLOCKED_LIBRARIES[base.replace(/_/g, '-')] ||
    BLOCKED_LIBRARIES[base.replace(/-/g, '_')] ||
    null
  );
}

export function blockedMessageFor(name) {
  const info = lookupBlocked(name);
  if (!info) return null;
  const clean = String(name).replace(/[<>=!~].*$/, '');
  const head = info.label.includes(`(${clean})`) ? info.label : `${info.label} (${clean})`;
  let msg = `${head} can't run in this browser.\nWhy: ${info.why}`;
  if (info.alt) msg += `\nWhat to use instead: ${info.alt}`;
  return msg;
}
