// App changelog + "what's new" helpers. Used by the update toast and modal.

export const SEEN_VERSION_KEY = 'pyforge.seenVersion';

export const CHANGELOG = [
  {
    version: '1.2.0',
    date: '2026-12-25',
    title: 'Waves 1–3: notebook workstation',
    highlights: [
      'Streaming stdout/stderr with live stderr styling and offline wheel cache',
      'Editable CSV grid with column stats, row/column editing and CSV write-back',
      'Drag-reorder cells, multi-select actions, notebook outline, find & replace',
      'Python debugger with breakpoints, step/continue/stop and locals inspector',
      'GitHub pull with per-file diff preview; two-way local folder sync',
      'SQL cells (%%sql / sqlite3 over workspace CSVs), unittest test runner, BYOK assistant',
      'Per-notebook kernels, interactive Plotly figures, embedded widgets, JavaScript cells',
      'BroadcastChannel collaboration presence + live cell edits',
    ],
  },
  {
    version: '1.1.0',
    date: '2026-12-24',
    title: 'Notebook upgrades',
    highlights: [
      'Matplotlib inline figures, templates, share links and live preview',
      'Package manager, inspector, testing and GitHub backup',
    ],
  },
];

export function latestChangelog() {
  return CHANGELOG[0];
}

export function shouldShowWhatsNew(seenVersion, currentVersion = CHANGELOG[0].version) {
  if (!seenVersion) return true;
  if (String(seenVersion) === String(currentVersion)) return false;
  const seenIndex = CHANGELOG.findIndex((entry) => entry.version === String(seenVersion));
  const currentIndex = CHANGELOG.findIndex((entry) => entry.version === String(currentVersion));
  if (currentIndex < 0) return false;
  if (seenIndex < 0) return true;
  return currentIndex < seenIndex;
}

export function loadSeenVersion(storage = globalThis.localStorage) {
  try {
    return (storage && storage.getItem(SEEN_VERSION_KEY)) || '';
  } catch (err) {
    return '';
  }
}

export function markVersionSeen(version = CHANGELOG[0].version, storage = globalThis.localStorage) {
  try { storage && storage.setItem(SEEN_VERSION_KEY, String(version)); } catch (err) { /* ignore */ }
  return String(version);
}
