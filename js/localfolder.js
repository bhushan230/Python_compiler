// Two-way local folder sync. Pure merge logic + a small hash snapshot so both
// sides can change independently between syncs without losing either edit.

export function fnv1a(text) {
  const s = String(text == null ? '' : text);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function contentHash(text) {
  const s = String(text == null ? '' : text);
  return `${fnv1a(s)}:${s.length}`;
}

export function snapshotFromFiles(files = {}) {
  const snap = {};
  for (const path of Object.keys(files || {}).sort()) snap[path] = contentHash(files[path]);
  return snap;
}

// Merge workspace and folder contents relative to the last snapshot.
// - workspaceUpdates: path -> remote content to write into the workspace
// - folderWrites: path -> workspace content to write into the folder
// - workspaceDeletes / folderDeletes: paths to remove on either side
// - conflicts: paths changed on both sides (workspace wins, listed for clarity)
export function mergeFolderSync({ workspaceFiles = {}, remoteFiles = {}, snapshot = {} } = {}) {
  const wsMap = workspaceFiles || {};
  const remMap = remoteFiles || {};
  const snap = snapshot || {};
  const paths = Array.from(new Set([...Object.keys(wsMap), ...Object.keys(remMap), ...Object.keys(snap)])).sort();
  const workspaceUpdates = {};
  const workspaceDeletes = [];
  const folderWrites = {};
  const folderDeletes = [];
  const conflicts = [];
  const nextSnapshot = {};
  const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

  for (const path of paths) {
    const inWs = has(wsMap, path);
    const inRem = has(remMap, path);
    const inSnap = has(snap, path);
    const wsText = inWs ? String(wsMap[path] == null ? '' : wsMap[path]) : null;
    const remText = inRem ? String(remMap[path] == null ? '' : remMap[path]) : null;
    const hWs = inWs ? contentHash(wsText) : null;
    const hRem = inRem ? contentHash(remText) : null;
    const hSnap = inSnap ? snap[path] : null;

    if (inWs && inRem) {
      if (hWs === hRem) {
        nextSnapshot[path] = hWs;
        continue;
      }
      if (!inSnap) {
        folderWrites[path] = wsText;
        conflicts.push(path);
        nextSnapshot[path] = hWs;
        continue;
      }
      const wsChanged = hWs !== hSnap;
      const remChanged = hRem !== hSnap;
      if (!wsChanged && remChanged) {
        workspaceUpdates[path] = remText;
        nextSnapshot[path] = hRem;
      } else if (wsChanged && !remChanged) {
        folderWrites[path] = wsText;
        nextSnapshot[path] = hWs;
      } else {
        folderWrites[path] = wsText;
        conflicts.push(path);
        nextSnapshot[path] = hWs;
      }
      continue;
    }

    if (inWs && !inRem) {
      if (!inSnap || has(snap, path) && hWs !== hSnap) {
        folderWrites[path] = wsText;
        nextSnapshot[path] = hWs;
      } else {
        workspaceDeletes.push(path);
      }
      continue;
    }

    if (!inWs && inRem) {
      if (!inSnap || hRem !== hSnap) {
        workspaceUpdates[path] = remText;
        nextSnapshot[path] = hRem;
      } else {
        folderDeletes.push(path);
      }
    }
  }

  return {
    workspaceUpdates,
    workspaceDeletes,
    folderWrites,
    folderDeletes,
    conflicts,
    snapshot: nextSnapshot,
    summary: {
      pulled: Object.keys(workspaceUpdates).length,
      pushed: Object.keys(folderWrites).length,
      deletedLocally: workspaceDeletes.length,
      deletedOnDisk: folderDeletes.length,
      conflicts: conflicts.length,
    },
  };
}

export function formatSyncSummary(summary) {
  if (!summary) return 'Nothing to sync.';
  const parts = [];
  if (summary.pulled) parts.push(`${summary.pulled} pulled from folder`);
  if (summary.pushed) parts.push(`${summary.pushed} written to folder`);
  if (summary.deletedLocally) parts.push(`${summary.deletedLocally} removed locally`);
  if (summary.deletedOnDisk) parts.push(`${summary.deletedOnDisk} removed from folder`);
  if (summary.conflicts) parts.push(`${summary.conflicts} conflict${summary.conflicts === 1 ? '' : 's'} (workspace kept)`);
  return parts.length ? parts.join(' · ') : 'Already in sync.';
}
