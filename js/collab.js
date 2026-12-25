// Lightweight collaboration presence + live cell edits over BroadcastChannel.
// Tabs on the same origin join the channel, announce themselves, and exchange
// cell source updates. Workspace persistence itself still uses the existing
// pyforge-sync channel; this one is only presence and live typing.

export const COLLAB_CHANNEL = 'pyforge-collab';
export const COLLAB_NAME_KEY = 'pyforge.collab.name';
const PEER_TTL_MS = 6500;
const HEARTBEAT_MS = 2000;

const COLORS = ['#5b6cff', '#20c9b0', '#f59e0b', '#ef476f', '#a78bfa', '#38bdf8', '#84cc16', '#fb7185'];

export function colorForId(id) {
  const s = String(id || '');
  let h = 0;
  for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return COLORS[h % COLORS.length];
}

export function makeSessionId() {
  const rand = Math.random().toString(36).slice(2, 8);
  return `tab_${Date.now().toString(36)}${rand}`;
}

export function loadDisplayName(storage = globalThis.localStorage) {
  try {
    const saved = storage && storage.getItem(COLLAB_NAME_KEY);
    if (saved && saved.trim()) return saved.trim().slice(0, 24);
  } catch (err) { /* ignore */ }
  return `Guest ${Math.floor(100 + Math.random() * 900)}`;
}

export function saveDisplayName(name, storage = globalThis.localStorage) {
  const clean = String(name == null ? '' : name).trim().slice(0, 24);
  try { storage.setItem(COLLAB_NAME_KEY, clean); } catch (err) { /* ignore */ }
  return clean;
}

export function createCollabClient({
  sessionId = makeSessionId(),
  name = 'Guest',
  color = colorForId(sessionId),
  channelName = COLLAB_CHANNEL,
  onPresence = null,
  onEdit = null,
} = {}) {
  const peers = new Map();
  let channel = null;
  let heartbeat = null;
  let pruneTimer = null;
  let closed = false;
  let self = { sessionId, name, color, notebookId: null, updatedAt: Date.now() };

  const snapshot = () => {
    const now = Date.now();
    const list = [];
    for (const [id, peer] of peers) {
      if (now - peer.updatedAt > PEER_TTL_MS) {
        peers.delete(id);
        continue;
      }
      list.push({ sessionId: id, name: peer.name, color: peer.color, notebookId: peer.notebookId || null });
    }
    list.unshift({ sessionId: self.sessionId, name: self.name, color: self.color, notebookId: self.notebookId, self: true });
    return list;
  };

  const emitPresence = () => {
    try { onPresence?.(snapshot()); } catch (err) { /* ignore */ }
  };

  const post = (message) => {
    if (!channel || closed) return;
    try { channel.postMessage({ ...message, from: self.sessionId, name: self.name, color: self.color }); } catch (err) { /* ignore */ }
  };

  const announce = (type = 'hello') => {
    post({ type, notebookId: self.notebookId, ts: Date.now() });
  };

  const handleMessage = (event) => {
    const msg = event && event.data;
    if (!msg || typeof msg !== 'object' || !msg.from || msg.from === self.sessionId) return;
    if (msg.type === 'bye') {
      if (peers.delete(msg.from)) emitPresence();
      return;
    }
    if (msg.type === 'hello') {
      const known = peers.has(msg.from);
      peers.set(msg.from, {
        name: String(msg.name || 'Guest').slice(0, 24),
        color: msg.color || colorForId(msg.from),
        notebookId: msg.notebookId || null,
        updatedAt: Date.now(),
      });
      announce('here');
      if (!known) emitPresence();
      else emitPresence();
      return;
    }
    if (msg.type === 'here' || msg.type === 'heartbeat' || msg.type === 'state') {
      const known = peers.has(msg.from);
      peers.set(msg.from, {
        name: String(msg.name || (peers.get(msg.from) || {}).name || 'Guest').slice(0, 24),
        color: msg.color || colorForId(msg.from),
        notebookId: msg.notebookId || null,
        updatedAt: Date.now(),
      });
      if (!known || msg.type === 'state') emitPresence();
      return;
    }
    if (msg.type === 'edit') {
      try {
        onEdit?.({
          from: msg.from,
          name: String(msg.name || 'Guest'),
          color: msg.color || colorForId(msg.from),
          notebookId: msg.notebookId || null,
          cellId: msg.cellId || null,
          source: String(msg.source == null ? '' : msg.source),
          ts: msg.ts || Date.now(),
        });
      } catch (err) { /* ignore */ }
    }
  };

  const start = () => {
    if (channel || closed) return;
    if (typeof BroadcastChannel === 'undefined') return;
    channel = new BroadcastChannel(channelName);
    channel.onmessage = handleMessage;
    announce('hello');
    heartbeat = setInterval(() => {
      announce('heartbeat');
      emitPresence();
    }, HEARTBEAT_MS);
    pruneTimer = setInterval(emitPresence, PEER_TTL_MS / 2);
  };

  const hello = () => announce('hello');

  const setNotebook = (notebookId) => {
    self.notebookId = notebookId || null;
    announce('state');
    emitPresence();
  };

  const setName = (nextName) => {
    self.name = String(nextName || '').trim().slice(0, 24) || self.name;
    announce('state');
    emitPresence();
  };

  const sendEdit = ({ notebookId, cellId, source }) => {
    post({
      type: 'edit',
      notebookId: notebookId || self.notebookId || null,
      cellId,
      source: String(source == null ? '' : source),
      ts: Date.now(),
    });
  };

  const close = () => {
    if (closed) return;
    announce('bye');
    closed = true;
    if (heartbeat) clearInterval(heartbeat);
    if (pruneTimer) clearInterval(pruneTimer);
    heartbeat = null;
    pruneTimer = null;
    if (channel) {
      try { channel.close(); } catch (err) { /* ignore */ }
      channel = null;
    }
    peers.clear();
    emitPresence();
  };

  return {
    sessionId: self.sessionId,
    get name() { return self.name; },
    get color() { return self.color; },
    start,
    hello,
    setNotebook,
    setName,
    sendEdit,
    close,
    peers: snapshot,
  };
}
