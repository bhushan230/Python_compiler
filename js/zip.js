// Minimal ZIP writer/reader for workspace backups (no dependencies).
// Writer: STORE or DEFLATE (raw) via CompressionStream. Reader: methods 0 and 8
// via DecompressionStream, with entry/size caps and CRC verification.

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function dosDateTime(date) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const year = Math.max(1980, d.getFullYear());
  const time = ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | ((Math.floor(d.getSeconds() / 2)) & 0x1f);
  const day = (((year - 1980) & 0x7f) << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f);
  return { time, date: day };
}

async function deflateRaw(bytes) {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch (err) {
    return null;
  }
}

async function inflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function normalizeEntryPath(raw) {
  const parts = String(raw == null ? '' : raw).replace(/\\/g, '/').split('/');
  const out = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') return null;
    out.push(part);
  }
  return out.join('/');
}

function concatBytes(chunks) {
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function u16(view, offset) {
  return view.getUint16(offset, true);
}

function u32(view, offset) {
  return view.getUint32(offset, true);
}

// files: Array<{ path, data: Uint8Array|string, compress?: boolean }>
export async function createZip(files, { compress = true, now = new Date() } = {}) {
  const { time, date } = dosDateTime(now);
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;
  let count = 0;

  for (const file of files || []) {
    const path = normalizeEntryPath(file && file.path);
    if (!path) continue;
    const raw = file.data instanceof Uint8Array
      ? file.data
      : (file.data instanceof ArrayBuffer ? new Uint8Array(file.data) : encoder.encode(String(file.data == null ? '' : file.data)));
    const nameBytes = encoder.encode(path);
    const crc = crc32(raw);
    let method = 0;
    let payload = raw;
    if (compress && file.compress !== false && raw.length > 64) {
      const deflated = await deflateRaw(raw);
      if (deflated && deflated.length < raw.length) {
        method = 8;
        payload = deflated;
      }
    }

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, method, true);
    lv.setUint16(10, time, true);
    lv.setUint16(12, date, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, payload.length, true);
    lv.setUint32(22, raw.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, method, true);
    cv.setUint16(12, time, true);
    cv.setUint16(14, date, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, payload.length, true);
    cv.setUint32(24, raw.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);

    localChunks.push(local, payload);
    centralChunks.push(central);
    offset += local.length + payload.length;
    count += 1;
  }

  const centralSize = centralChunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, count, true);
  ev.setUint16(10, count, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  return concatBytes([...localChunks, ...centralChunks, eocd]);
}

function findEocd(view, bytes) {
  const min = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= min; i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      const commentLen = view.getUint16(i + 20, true);
      if (i + 22 + commentLen === bytes.length) return i;
    }
  }
  return -1;
}

const SKIP_DIRS = new Set(['__MACOSX']);

export async function readZip(input, {
  maxEntries = 2000,
  maxFileBytes = 8 * 1024 * 1024,
  maxTotalBytes = 64 * 1024 * 1024,
} = {}) {
  let bytes;
  if (input instanceof Uint8Array) bytes = input;
  else if (input instanceof ArrayBuffer) bytes = new Uint8Array(input);
  else if (ArrayBuffer.isView(input)) bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  else throw new Error('Unsupported ZIP input.');
  if (bytes.length < 22) throw new Error('That file is too small to be a ZIP archive.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = findEocd(view, bytes);
  if (eocd < 0) throw new Error('That file is not a valid ZIP archive.');
  const total = u16(view, eocd + 10);
  let cdOffset = u32(view, eocd + 16);
  if (total === 0xffff || cdOffset === 0xffffffff) throw new Error('ZIP64 archives are not supported.');
  if (total > maxEntries) throw new Error(`Archive has too many entries (${total} > ${maxEntries}).`);

  const entries = [];
  let totalBytes = 0;
  let cursor = cdOffset;
  for (let i = 0; i < total; i += 1) {
    if (cursor + 46 > bytes.length || u32(view, cursor) !== 0x02014b50) {
      throw new Error('The ZIP central directory is corrupted.');
    }
    const flags = u16(view, cursor + 8);
    const method = u16(view, cursor + 10);
    const crc = u32(view, cursor + 16);
    const compSize = u32(view, cursor + 20);
    const uncompSize = u32(view, cursor + 24);
    const nameLen = u16(view, cursor + 28);
    const extraLen = u16(view, cursor + 30);
    const commentLen = u16(view, cursor + 32);
    const localOffset = u32(view, cursor + 42);
    const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLen);
    const rawName = decoder.decode(nameBytes);
    cursor += 46 + nameLen + extraLen + commentLen;

    const isDir = rawName.endsWith('/') || rawName.endsWith('\\');
    const path = normalizeEntryPath(rawName);
    if (!path || isDir) continue;
    const parts = path.split('/');
    if (parts.some((p) => SKIP_DIRS.has(p)) || parts[parts.length - 1] === '.DS_Store') continue;
    if (flags & 0x0001) continue; // encrypted entries are skipped
    if (method !== 0 && method !== 8) throw new Error(`Unsupported ZIP compression method ${method} for ${path}.`);
    if (uncompSize > maxFileBytes) throw new Error(`${path} is larger than the ${Math.round(maxFileBytes / (1024 * 1024))} MB file limit.`);
    if (localOffset + 30 > bytes.length || u32(view, localOffset) !== 0x04034b50) {
      throw new Error(`The ZIP local header for ${path} is corrupted.`);
    }
    const lNameLen = u16(view, localOffset + 26);
    const lExtraLen = u16(view, localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > bytes.length) throw new Error(`The ZIP data for ${path} is truncated.`);
    const compressed = bytes.subarray(dataStart, dataEnd);
    let data;
    if (method === 0) {
      data = compressed.slice();
    } else {
      try {
        data = await inflateRaw(compressed);
      } catch (err) {
        throw new Error(`Could not decompress ${path}: ${(err && err.message) || err}`);
      }
    }
    if (data.length > maxFileBytes) throw new Error(`${path} is larger than the ${Math.round(maxFileBytes / (1024 * 1024))} MB file limit.`);
    if (data.length !== uncompSize) throw new Error(`Size mismatch while reading ${path}.`);
    if (crc32(data) !== crc) throw new Error(`Checksum mismatch while reading ${path}.`);
    totalBytes += data.length;
    if (totalBytes > maxTotalBytes) throw new Error(`Archive exceeds the ${Math.round(maxTotalBytes / (1024 * 1024))} MB total limit.`);
    entries.push({ path, data });
  }
  return entries;
}

export function decodeZipText(data) {
  return new TextDecoder().decode(data);
}
