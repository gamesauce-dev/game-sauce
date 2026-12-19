// A zip written as it goes, for files too big to hold in memory (videos). Stored, not compressed (videos and music are already compressed),
// each file read in pieces, with zip64 records throughout so neither one file nor the whole zip is limited to 4 GB.
// (src/lib/export.js has the small version for covers, which reads each picture whole.)
import fs from 'node:fs';
import zlib from 'node:zlib';

const table = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
/** CRC-32 of buf continuing from `prev` (0 to start). */
export function crcUpdate(prev, buf) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buf, prev) >>> 0;
  let c = (prev ^ 0xffffffff) >>> 0;
  for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const PIECE = 1024 * 1024;
const u64 = (b, off, n) => b.writeBigUInt64LE(BigInt(n), off);

/**
 * Async generator of zip bytes for [{ name, file }]. A file that cannot be read when its turn comes is left out.
 * Pipe it with stream.Readable.from(zipFiles(entries)) so a slow download holds the next piece back.
 */
export async function* zipFiles(entries) {
  const central = [];
  let offset = 0n;
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  for (const e of entries) {
    let fh;
    try { fh = await fs.promises.open(e.file, 'r'); } catch { continue; }
    try {
      const name = Buffer.from(e.name, 'utf8');
      const here = offset;
      // Local header: sizes and checksum come after the data (flag bit 3), with the zip64 extra field marking the sizes as 8 bytes.
      const extra = Buffer.alloc(20); extra.writeUInt16LE(1, 0); extra.writeUInt16LE(16, 2);
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(45, 4); local.writeUInt16LE(0x0808, 6); local.writeUInt16LE(0, 8);
      local.writeUInt16LE(dosTime, 10); local.writeUInt16LE(dosDate, 12);
      local.writeUInt32LE(0xffffffff, 18); local.writeUInt32LE(0xffffffff, 22); local.writeUInt16LE(name.length, 26); local.writeUInt16LE(extra.length, 28);
      yield local; yield name; yield extra;
      offset += BigInt(30 + name.length + extra.length);
      let crc = 0, size = 0n;
      const buf = Buffer.alloc(PIECE);
      for (;;) {
        const { bytesRead } = await fh.read(buf, 0, PIECE, null);
        if (!bytesRead) break;
        const piece = Buffer.from(buf.subarray(0, bytesRead));   // a copy: the buffer is reused while the piece is still being sent
        crc = crcUpdate(crc, piece); size += BigInt(bytesRead);
        yield piece;
      }
      const dd = Buffer.alloc(24);
      dd.writeUInt32LE(0x08074b50, 0); dd.writeUInt32LE(crc, 4); u64(dd, 8, size); u64(dd, 16, size);
      yield dd;
      offset += size + 24n;
      const cdExtra = Buffer.alloc(28); cdExtra.writeUInt16LE(1, 0); cdExtra.writeUInt16LE(24, 2); u64(cdExtra, 4, size); u64(cdExtra, 12, size); u64(cdExtra, 20, here);
      const cd = Buffer.alloc(46);
      cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(45, 4); cd.writeUInt16LE(45, 6); cd.writeUInt16LE(0x0808, 8); cd.writeUInt16LE(0, 10);
      cd.writeUInt16LE(dosTime, 12); cd.writeUInt16LE(dosDate, 14); cd.writeUInt32LE(crc, 16);
      cd.writeUInt32LE(0xffffffff, 20); cd.writeUInt32LE(0xffffffff, 24); cd.writeUInt16LE(name.length, 28); cd.writeUInt16LE(cdExtra.length, 30);
      cd.writeUInt32LE(0xffffffff, 42);
      central.push(Buffer.concat([cd, name, cdExtra]));
    } finally { await fh.close(); }
  }
  const cdBuf = Buffer.concat(central);
  const cdStart = offset;
  yield cdBuf;
  const n = central.length;
  const end64 = Buffer.alloc(56);
  end64.writeUInt32LE(0x06064b50, 0); u64(end64, 4, 44); end64.writeUInt16LE(45, 12); end64.writeUInt16LE(45, 14);
  u64(end64, 24, n); u64(end64, 32, n); u64(end64, 40, cdBuf.length); u64(end64, 48, cdStart);
  const loc = Buffer.alloc(20);
  loc.writeUInt32LE(0x07064b50, 0); u64(loc, 8, cdStart + BigInt(cdBuf.length)); loc.writeUInt32LE(1, 16);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Math.min(n, 0xffff), 8); end.writeUInt16LE(Math.min(n, 0xffff), 10);
  end.writeUInt32LE(0xffffffff, 12); end.writeUInt32LE(0xffffffff, 16);
  yield end64; yield loc; yield end;
}
