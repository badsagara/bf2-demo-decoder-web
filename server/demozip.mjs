// BF2 Round Replay (v275, Sagara: "Давай зробимо кнопку, якою можна скачати всі демо в фільтрі rounds по гравцю чи по
// іншому принципу" - one ZIP from the server, for the admins, its size shown first) - the demos of the rounds All rounds
// shows, as one .zip streamed as it is made: nothing kept on the disk, no memory but a file's chunk at a time.
//
// The archive: each demo stored as it is (method 0 - a demo hardly packs smaller, and the game reads it straight from
// the .zip once unpacked); a demo kept gzipped on the server (.bf2demo.gz) is unpacked into it as .bf2demo. Every
// size is known before the first byte (a file's size; a .gz's from its last 4 bytes - the game's demos are far under
// 4 GB), so the length is sent (the browser shows how far it is and how long is left), and each file's CRC-32 is
// worked out just before it goes (a first read of the file - the second one, which sends it, comes from the disk's
// cache), so every local header has its CRC and sizes (no data descriptors: every unzipper reads it, macOS's Archive
// Utility too). Past 4 GB in all (offsets) or 65,535 files: ZIP64's records (APPNOTE 4.5.3, 4.3.14-16).
import fs from 'node:fs';
import zlib from 'node:zlib';

const U32 = 0xFFFFFFFF, U16 = 0xFFFF;
// CRC-32 (IEEE): zlib's own where Node has it (22.2+), else a table
const TAB = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export const crc32 = typeof zlib.crc32 === 'function' ? (buf, c = 0) => zlib.crc32(buf, c) >>> 0 : (buf, c = 0) => { c = ~c >>> 0; for (let i = 0; i < buf.length; i++) c = TAB[(c ^ buf[i]) & 0xFF] ^ (c >>> 8); return ~c >>> 0; };

// a file's time as MS-DOS keeps it (local time; 1980 at the earliest)
function dosTime(ms) {
  const d = new Date(ms), y = Math.max(1980, d.getFullYear());
  return { time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date: ((y - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() };
}
// a .gz file's size unpacked: its last 4 bytes (ISIZE, the size mod 2^32)
export function gzSize(f) {
  const fd = fs.openSync(f, 'r'); try { const st = fs.fstatSync(fd), b = Buffer.alloc(4); if (st.size < 18) return null; fs.readSync(fd, b, 0, 4, st.size - 4); return b.readUInt32LE(0); } finally { fs.closeSync(fd); }
}
// the files' places in the archive: { name, file, gz, size, mtimeMs } (or { name, text } - a small file made here) in,
// each with its offset and its header's length, and the archive's whole length, out. z64: from what offset on the
// records are ZIP64's (tests set it low)
export function zipPlan(items, z64 = U32) {
  let off = 0; const E = [];
  for (const it of items) {
    const nm = Buffer.from(it.name, 'utf8'), data = it.text != null ? Buffer.from(it.text, 'utf8') : null, size = data ? data.length : it.size;
    const bigL = size >= U32;   // (a file of 4 GB or more: ZIP64 in its local header too)
    const lh = 30 + nm.length + (bigL ? 20 : 0);
    E.push({ ...it, nm, data, size, bigL, off, lh, ...dosTime(it.mtimeMs || Date.now()) });
    off += lh + size;
  }
  const cdOff = off; let cd = 0;
  for (const e of E) { e.cx = (e.size >= U32 || e.size >= z64 ? 16 : 0) + (e.off >= U32 || e.off >= z64 ? 8 : 0); cd += 46 + e.nm.length + (e.cx ? 4 + e.cx : 0); }
  const zip64 = E.length >= U16 || cdOff >= z64 || cd >= z64 || cdOff + cd >= U32 || E.some(e => e.cx);
  return { E, cdOff, cdSize: cd, zip64, total: cdOff + cd + (zip64 ? 56 + 20 : 0) + 22 };
}
const u16 = (b, o, v) => b.writeUInt16LE(v & 0xFFFF, o), u32 = (b, o, v) => b.writeUInt32LE(v >>> 0, o), u64 = (b, o, v) => b.writeBigUInt64LE(BigInt(v), o);
function localHeader(e) {
  const b = Buffer.alloc(e.lh);
  u32(b, 0, 0x04034b50); u16(b, 4, e.bigL ? 45 : 20); u16(b, 6, 0x0800); u16(b, 8, 0); u16(b, 10, e.time); u16(b, 12, e.date);
  u32(b, 14, e.crc); u32(b, 18, e.bigL ? U32 : e.size); u32(b, 22, e.bigL ? U32 : e.size); u16(b, 26, e.nm.length); u16(b, 28, e.bigL ? 20 : 0);
  e.nm.copy(b, 30);
  if (e.bigL) { const x = 30 + e.nm.length; u16(b, x, 1); u16(b, x + 2, 16); u64(b, x + 4, e.size); u64(b, x + 12, e.size); }
  return b;
}
function centralDir(P) {
  const parts = [];
  for (const e of P.E) {
    const bigS = e.cx >= 16, bigO = e.cx === 8 || e.cx === 24, b = Buffer.alloc(46 + e.nm.length + (e.cx ? 4 + e.cx : 0));
    u32(b, 0, 0x02014b50); u16(b, 4, (3 << 8) | 45); u16(b, 6, e.cx ? 45 : 20); u16(b, 8, 0x0800); u16(b, 10, 0); u16(b, 12, e.time); u16(b, 14, e.date);
    u32(b, 16, e.crc); u32(b, 20, bigS ? U32 : e.size); u32(b, 24, bigS ? U32 : e.size); u16(b, 28, e.nm.length); u16(b, 30, e.cx ? 4 + e.cx : 0); u16(b, 32, 0);
    u16(b, 34, 0); u16(b, 36, 0); u32(b, 38, (0o100644 << 16) >>> 0); u32(b, 42, bigO ? U32 : e.off);
    e.nm.copy(b, 46);
    if (e.cx) { let x = 46 + e.nm.length; u16(b, x, 1); u16(b, x + 2, e.cx); x += 4; if (bigS) { u64(b, x, e.size); u64(b, x + 8, e.size); x += 16; } if (bigO) u64(b, x, e.off); }
    parts.push(b);
  }
  const n = P.E.length, tail = [];
  if (P.zip64) {
    const z = Buffer.alloc(56 + 20), at = P.cdOff + P.cdSize;
    u32(z, 0, 0x06064b50); u64(z, 4, 44); u16(z, 12, (3 << 8) | 45); u16(z, 14, 45); u32(z, 16, 0); u32(z, 20, 0); u64(z, 24, n); u64(z, 32, n); u64(z, 40, P.cdSize); u64(z, 48, P.cdOff);
    u32(z, 56, 0x07064b50); u32(z, 60, 0); u64(z, 64, at); u32(z, 72, 1);
    tail.push(z);
  }
  const d = Buffer.alloc(22); u32(d, 0, 0x06054b50); u16(d, 4, 0); u16(d, 6, 0);
  u16(d, 8, P.zip64 ? U16 : n); u16(d, 10, P.zip64 ? U16 : n); u32(d, 12, P.zip64 ? U32 : P.cdSize); u32(d, 16, P.zip64 ? U32 : P.cdOff); u16(d, 20, 0);
  tail.push(d);
  return Buffer.concat([...parts, ...tail]);
}
// a file's bytes as they go into the archive (a .gz unpacked), chunk by chunk
const chunks = e => e.gz ? fs.createReadStream(e.file, { highWaterMark: 1 << 20 }).pipe(zlib.createGunzip({ chunkSize: 1 << 20 })) : fs.createReadStream(e.file, { highWaterMark: 1 << 20 });
// its CRC-32 and size as they go into the archive (crcs: a cache, file|size|mtime -> [crc, size])
async function crcOf(e, crcs) {
  const k = `${e.file}|${e.fsize}|${e.mtimeMs}`, c = crcs && crcs.get(k); if (c) return c;
  let crc = 0, n = 0; for await (const b of chunks(e)) { crc = crc32(b, crc); n += b.length; }
  const v = [crc, n]; if (crcs) { crcs.set(k, v); if (crcs.size > 20000) crcs.delete(crcs.keys().next().value); } return v;
}
// the archive into out (a writable: the response), with backpressure. gone(): the client went away. Throws when a
// file changed under it (its size not what the plan said): the response is then cut, never a wrong archive
// stall: ms with nothing taken by the client before giving up (a connection the proxy never closed)
export async function streamZip(out, P, { crcs = null, gone = () => false, onFile = null, stall = 600e3 } = {}) {
  const put = b => new Promise((ok, no) => {
    if (gone()) return no(new Error('gone')); if (out.write(b)) return ok();
    const end = (f, x) => { clearTimeout(tm); out.off('drain', d); out.off('close', c); f(x); }, d = () => end(ok), c = () => end(no, new Error('gone'));
    const tm = setTimeout(() => end(no, new Error(`nothing taken for ${Math.round(stall / 1000)} s`)), stall);
    out.once('drain', d); out.once('close', c);
  });
  let at = 0;
  for (const e of P.E) {
    if (e.data) { e.crc = crc32(e.data); await put(localHeader(e)); await put(e.data); at += e.lh + e.size; continue; }
    const [crc, n] = await crcOf(e, crcs); if (n !== e.size) throw new Error(`${e.name}: ${n} bytes, not ${e.size}`);
    e.crc = crc; if (at !== e.off) throw new Error('offset'); await put(localHeader(e)); at += e.lh;
    let c2 = 0, m = 0; for await (const b of chunks(e)) { if (m + b.length > e.size) throw new Error(`${e.name}: grew`); c2 = crc32(b, c2); m += b.length; await put(b); }
    if (m !== e.size || c2 !== crc) throw new Error(`${e.name}: changed while it went`);
    at += m; if (onFile) onFile(e);
  }
  const cd = centralDir(P); await put(cd); at += cd.length;
  if (at !== P.total) throw new Error(`length ${at}, not ${P.total}`);
  return at;
}
