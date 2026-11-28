/**
 * A small zip writer and reader with no dependencies (node:zlib does the compression), so the Windows archive can be
 * made and a Windows download unpacked on any system the release is built on. Only what the release needs: files and
 * folders, deflate or stored, UTF-8 names, no encryption, no zip64 (an archive over 4 GB or 65,535 entries is refused).
 */
import { closeSync, createWriteStream, fstatSync, mkdirSync, openSync, readSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import path from "node:path";
import zlib from "node:zlib";

// 1 January 2024, 00:00 in DOS time: the archive does not depend on when it was made.
const DOS_TIME = 0;
const DOS_DATE = ((2024 - 1980) << 9) | (1 << 5) | 1;

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(buffer, start = 0) {
  if (typeof zlib.crc32 === "function") return zlib.crc32(buffer, start);
  let c = ~start >>> 0;
  for (let i = 0; i < buffer.length; i++) c = crcTable[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

/**
 * Write a zip. `entries` are { name, data: Buffer } for a file, { name, dir: true } for a folder, with forward-slash
 * names, and { mode } (Unix permission bits) if the file should be executable when unpacked on a system that has them.
 */
export async function writeZip(file, entries) {
  mkdirSync(path.dirname(file), { recursive: true });
  const out = createWriteStream(file);
  const central = [];
  let offset = 0;
  const put = async (buffer) => {
    if (!out.write(buffer)) await once(out, "drain");
    offset += buffer.length;
  };
  for (const entry of entries) {
    const name = Buffer.from(entry.dir && !entry.name.endsWith("/") ? `${entry.name}/` : entry.name, "utf8");
    const data = entry.dir ? Buffer.alloc(0) : entry.data;
    const crc = crc32(data);
    const deflated = entry.dir || data.length === 0 ? data : zlib.deflateRawSync(data, { level: 9 });
    const method = entry.dir || data.length === 0 || deflated.length >= data.length ? 0 : 8;
    const body = method === 8 ? deflated : data;
    const mode = entry.dir ? 0o40755 : 0o100000 | (entry.mode ?? 0o644);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const headerAt = offset;
    await put(local);
    await put(name);
    await put(body);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE((3 << 8) | 20, 4); // made by Unix, version 2.0
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0x0800, 8);
    c.writeUInt16LE(method, 10);
    c.writeUInt16LE(DOS_TIME, 12);
    c.writeUInt16LE(DOS_DATE, 14);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(body.length, 20);
    c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(((mode << 16) | (entry.dir ? 0x10 : 0)) >>> 0, 38);
    c.writeUInt32LE(headerAt, 42);
    central.push(Buffer.concat([c, name]));
    if (headerAt > 0xfffffff0) throw new Error("the archive is over 4 GB; zip64 is not supported");
  }
  if (entries.length > 65534) throw new Error("too many entries for a plain zip");
  const centralStart = offset;
  for (const record of central) await put(record);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(offset - centralStart, 12);
  end.writeUInt32LE(centralStart, 16);
  await put(end);
  out.end();
  await once(out, "finish");
}

/** The entries of a zip, read from its central directory: { name, dir, method, crc, size, compressedSize, offset, mode }. */
export function listZip(file) {
  const fd = openSync(file, "r");
  try {
    const size = fstatSync(fd).size;
    const tailLength = Math.min(size, 65557);
    const tail = Buffer.alloc(tailLength);
    readSync(fd, tail, 0, tailLength, size - tailLength);
    let at = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (at < 0) throw new Error("not a zip file (no end record)");
    const count = tail.readUInt16LE(at + 10);
    const centralSize = tail.readUInt32LE(at + 12);
    const centralStart = tail.readUInt32LE(at + 16);
    if (count === 0xffff || centralStart === 0xffffffff) throw new Error("zip64 is not supported");
    const directory = Buffer.alloc(centralSize);
    readSync(fd, directory, 0, centralSize, centralStart);
    const entries = [];
    let p = 0;
    for (let i = 0; i < count; i++) {
      if (directory.readUInt32LE(p) !== 0x02014b50) throw new Error("damaged zip (bad central directory)");
      const nameLength = directory.readUInt16LE(p + 28);
      const extraLength = directory.readUInt16LE(p + 30);
      const commentLength = directory.readUInt16LE(p + 32);
      const name = directory.toString("utf8", p + 46, p + 46 + nameLength);
      entries.push({
        name,
        dir: name.endsWith("/"),
        method: directory.readUInt16LE(p + 10),
        crc: directory.readUInt32LE(p + 16),
        compressedSize: directory.readUInt32LE(p + 20),
        size: directory.readUInt32LE(p + 24),
        mode: directory.readUInt32LE(p + 38) >>> 16,
        offset: directory.readUInt32LE(p + 42),
      });
      p += 46 + nameLength + extraLength + commentLength;
    }
    return entries;
  } finally {
    closeSync(fd);
  }
}

/** Unpack a zip into `dest`. A name that would land outside it (.. or an absolute path) stops the whole thing. */
export function extractZip(file, dest, { only } = {}) {
  const entries = listZip(file);
  const root = path.resolve(dest);
  const fd = openSync(file, "r");
  let written = 0;
  try {
    for (const entry of entries) {
      if (only && !only(entry.name)) continue;
      const target = path.resolve(root, entry.name);
      if (target !== root && !target.startsWith(root + path.sep)) throw new Error(`the zip holds a path outside its folder: ${entry.name}`);
      if (entry.dir) {
        mkdirSync(target, { recursive: true });
        continue;
      }
      const header = Buffer.alloc(30);
      readSync(fd, header, 0, 30, entry.offset);
      if (header.readUInt32LE(0) !== 0x04034b50) throw new Error(`damaged zip (bad entry header for ${entry.name})`);
      const dataAt = entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
      const body = Buffer.alloc(entry.compressedSize);
      readSync(fd, body, 0, entry.compressedSize, dataAt);
      const data = entry.method === 0 ? body : entry.method === 8 ? zlib.inflateRawSync(body) : null;
      if (data === null) throw new Error(`${entry.name} uses a compression method this reader does not know (${entry.method})`);
      if (data.length !== entry.size || crc32(data) !== entry.crc) throw new Error(`${entry.name} is damaged (size or checksum differs)`);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, data, { mode: entry.mode & 0o777 || 0o644 });
      written += 1;
    }
  } finally {
    closeSync(fd);
  }
  return written;
}

