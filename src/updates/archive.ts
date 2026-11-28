/**
 * Getting a release archive and making sure it is what the signed list says: the download (streamed to disk, from an
 * https address or from the folder a folder feed lives in), its sha256 against the **signed** value before it is unpacked,
 * the unpacking beside the install, and the check of what came out against the archive's own SHA256SUMS.
 *
 * The rules are the installers' (scripts/install/install.sh and install.ps1), kept here in one place because a running
 * program cannot call a shell script: the checksum comes from the signed list and never from the download; nothing is
 * unpacked until the whole archive has hashed right; a name that would land outside the folder stops the unpacking; there
 * is exactly one top folder; release.json, dist/cli.mjs, the runtime and the launcher are there; the archive is for this
 * system; and every file listed in the archive's SHA256SUMS hashes to what it says.
 *
 * A .zip (Windows) is read here (the central directory, inflated with zlib); a .tar.gz is unpacked by the system's tar after
 * its list of names has been checked.
 */
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, lstatSync, mkdirSync, openSync, closeSync, readFileSync, readSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync, fstatSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import path from "node:path";
import { spawn } from "node:child_process";
import { finished } from "node:stream/promises";
import zlib from "node:zlib";

import { FeedError, type FeedArchive } from "./feed";
import { USER_AGENT, isInside, type FetchIo, type Location } from "./fetch";

export class ArchiveError extends Error {
  constructor(readonly code: "download" | "hash" | "unpack" | "layout" | "wrong-system" | "damaged" | "no-tool", message: string) {
    super(message);
    this.name = "ArchiveError";
  }
}

/** An archive is never larger than this, whatever the list says (a list that names more is not believed). */
export const MAX_ARCHIVE_BYTES = 4 * 1024 ** 3;
/** What an unpacked release may add up to (a zip bomb stops here). */
export const MAX_UNPACKED_BYTES = 8 * 1024 ** 3;
const INACTIVITY_MS = 60_000;
const TOTAL_MS = 60 * 60_000;

export async function sha256File(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

// ─── The download ───────────────────────────────────────────────────────────────

export interface Fetched {
  file: string;
  bytes: number;
  sha256: string;
}

/**
 * Bring the archive the signed list names into `dest`. `address` is what the list says: an https address, or a path beside the
 * list (a folder feed). The bytes are hashed as they are written; what is kept is the file only if it is the size and the sha256 the
 * signed list gives (a different size or hash removes it and says so). Redirects are followed a few times, each only to https.
 */
export async function fetchArchive(
  location: Location,
  archive: FeedArchive,
  dest: string,
  io: FetchIo = {},
  onBytes?: (done: number, of: number) => void,
): Promise<Fetched> {
  if (archive.bytes > MAX_ARCHIVE_BYTES) throw new ArchiveError("download", "The list names an archive larger than any release should be, so it was not fetched.");
  mkdirSync(path.dirname(dest), { recursive: true });
  const hash = createHash("sha256");
  let bytes = 0;
  const out = createWriteStream(dest, { mode: 0o600 });
  const done = new Promise<void>((resolve, reject) => {
    out.once("finish", resolve);
    out.once("error", reject);
  });
  // A failure before the stream has been waited on must not leave a rejection that nobody holds.
  done.catch(() => undefined);
  const feed = (chunk: Buffer): boolean => {
    bytes += chunk.length;
    if (bytes > archive.bytes) return false;
    hash.update(chunk);
    onBytes?.(bytes, archive.bytes);
    out.write(chunk);
    return true;
  };
  try {
    if (SCHEME.test(archive.url)) {
      await streamUrl(new URL(archive.url), io, feed, 0);
    } else if (location.kind === "folder") {
      const file = path.resolve(location.dir, ...archive.url.split("/"));
      let real: string;
      try {
        real = realpathSync(file);
      } catch {
        throw new ArchiveError("download", `${archive.url} is not in ${location.label}.`);
      }
      if (!(await isInside(location.dir, real))) throw new ArchiveError("download", "An address in the list points outside its folder, so it was not read.");
      await new Promise<void>((resolve, reject) => {
        const input = createReadStream(real);
        input.on("data", (chunk) => {
          if (!feed(chunk as Buffer)) input.destroy(new ArchiveError("hash", "The archive is larger than the signed list says."));
        });
        input.once("end", resolve);
        input.once("error", reject);
      });
    } else {
      await streamUrl(new URL(archive.url, location.base), io, feed, 0);
    }
    if (bytes > archive.bytes) throw new ArchiveError("hash", "The download is larger than the signed list says, so it was dropped.");
    out.end();
    await done;
  } catch (error) {
    // The file is taken away once the stream has let go of it (it opens it a moment after it is made, and a file that is deleted first is made again).
    out.destroy();
    await finished(out).catch(() => undefined);
    rmSync(dest, { force: true });
    if (error instanceof ArchiveError || error instanceof FeedError) throw error;
    throw new ArchiveError("download", `The download did not finish (${(error as NodeJS.ErrnoException).code ?? (error instanceof Error ? error.name : "error")}).`);
  }
  const sha256 = hash.digest("hex");
  if (bytes !== archive.bytes || sha256 !== archive.sha256) {
    rmSync(dest, { force: true });
    throw new ArchiveError("hash", `The download is not the file the signed list names (its ${bytes !== archive.bytes ? "size" : "checksum"} differs), so it was dropped and nothing was unpacked.`);
  }
  return { file: dest, bytes, sha256 };
}

const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//;

/** One GET, streamed into `feed`; follows up to three redirects, each only to a scheme the io allows (https unless a test widens it). */
function streamUrl(url: URL, io: FetchIo, feed: (chunk: Buffer) => boolean, hop: number): Promise<void> {
  const schemes = io.schemes ?? ["https:"];
  if (!schemes.includes(url.protocol)) return Promise.reject(new ArchiveError("download", "The archive's address is not https, so it was not fetched."));
  if (url.username !== "" || url.password !== "") return Promise.reject(new ArchiveError("download", "The archive's address carries a login, so it was not fetched."));
  return new Promise<void>((resolve, reject) => {
    const request = url.protocol === "https:" ? (io.request ?? httpsRequest) : httpRequest;
    let finished = false;
    let inactivity: NodeJS.Timeout;
    const end = (fn: () => void): void => {
      if (finished) return;
      finished = true;
      clearTimeout(inactivity);
      clearTimeout(total);
      fn();
    };
    const arm = (): void => {
      clearTimeout(inactivity);
      inactivity = setTimeout(() => {
        req.destroy();
        end(() => reject(new ArchiveError("download", "The download stopped answering (no data for a minute).")));
      }, INACTIVITY_MS);
    };
    const total = setTimeout(() => {
      req.destroy();
      end(() => reject(new ArchiveError("download", "The download took more than an hour, so it was stopped.")));
    }, TOTAL_MS);
    const req = request(
      {
        method: "GET",
        protocol: url.protocol,
        hostname: url.hostname.replace(/^\[|\]$/g, ""),
        port: url.port || undefined,
        path: `${url.pathname}${url.search}`,
        headers: { "User-Agent": USER_AGENT, Accept: "*/*", "Accept-Encoding": "identity" },
        agent: false,
      },
      (response) => {
        const status = response.statusCode ?? 0;
        if ([301, 302, 303, 307, 308].includes(status)) {
          response.resume();
          const where = typeof response.headers.location === "string" ? response.headers.location : "";
          end(() => {
            if (hop >= (io.maxRedirects ?? 3)) return reject(new ArchiveError("download", "The archive's address sent the request on too many times, so it was dropped."));
            let next: URL;
            try {
              next = new URL(where, url);
            } catch {
              return reject(new ArchiveError("download", "The archive's address sent the request on to something that is not an address."));
            }
            streamUrl(next, io, feed, hop + 1).then(resolve, reject);
          });
          return;
        }
        if (status !== 200) {
          response.resume();
          return end(() => reject(new ArchiveError("download", `${url.hostname} answered ${status} for the archive.`)));
        }
        arm();
        response.on("data", (chunk: Buffer) => {
          arm();
          if (!feed(chunk)) {
            // Too much, or the disk is slow: the caller decides which; either way stop reading.
            req.destroy();
            end(() => resolve());
          }
        });
        response.on("end", () => end(() => resolve()));
        response.on("error", (error: NodeJS.ErrnoException) => end(() => reject(new ArchiveError("download", `The download was cut (${error.code ?? "error"}).`))));
      },
    );
    arm();
    req.on("error", (error: NodeJS.ErrnoException) => end(() => reject(new ArchiveError("download", `${url.hostname} didn't answer (${error.code ?? "error"}).`))));
    req.end();
  });
}

// ─── Unpacking ──────────────────────────────────────────────────────────────────

/** A name that is not a file inside the folder: absolute, with a way up, a drive, a colon (a Windows stream), or a backslash. */
export function unsafeName(name: string): boolean {
  if (name === "" || name.startsWith("/") || name.includes("\\") || name.includes(":") || name.includes("\0")) return true;
  return name.split("/").some((part) => part === "..");
}

function crc32(buffer: Buffer): number {
  let crc = ~0;
  for (let i = 0; i < buffer.length; i++) {
    crc ^= buffer[i];
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}

interface ZipEntry {
  name: string;
  dir: boolean;
  method: number;
  crc: number;
  compressedSize: number;
  size: number;
  offset: number;
  mode: number;
}

// worded: DRAFT (Fable), awaiting Simon
const LINK_REFUSED =
  "The archive holds a hard link, a link that leads outside its folder, or another kind of entry that is not a file, a folder or a link inside it, so nothing was unpacked.";

/** The text after the entry's own name and " -> " on a `tar -tv` line of a symbolic link, or null when the line does not have that shape. */
export function symlinkTarget(line: string, name: string): string | null {
  const marker = ` ${name} -> `;
  const at = line.indexOf(marker);
  // The name must be found exactly once: a second place it could be split is a line this cannot read with certainty.
  if (at < 0 || line.indexOf(marker, at + 1) >= 0) return null;
  return line.slice(at + marker.length);
}

/**
 * Whether a symbolic link at `name` (a name in the archive, "top/dir/x") may point at `target`: a relative path with no NUL
 * that, resolved from the link's own folder, stays inside the archive's top folder. The top folder is the first part of the name.
 */
export function linkStaysInside(name: string, target: string): boolean {
  if (target === "" || target.includes("\0") || target.includes("\\") || target.startsWith("/")) return false;
  const parts = name.replace(/^(\.\/)+/, "").split("/").filter(Boolean);
  if (parts.length < 2) return false;
  const resolved = path.posix.normalize(path.posix.join(parts.slice(0, -1).join("/"), target));
  return resolved === parts[0] || resolved.startsWith(`${parts[0]}/`);
}

/**
 * Whether a `tar -tv` listing (its lines, and the names `tar -t` gives for the same entries) holds only files, folders and
 * symbolic links that stay inside the top folder. GNU tar and bsdtar both start a line with a type character (`-` file, `d`
 * folder, `l` symbolic link, `h` hard link, others for devices and pipes); bsdtar also marks a hard link with " link to " after
 * the name, so that is looked for too (a file whose own name says " link to " is refused with it, the safe side). A line that
 * cannot be read is refused.
 */
export function tarListingIsPlain(names: string[], lines: string[]): boolean {
  if (names.length !== lines.length) return false;
  return lines.every((line, i) => {
    const type = line[0];
    if (type === "-" || type === "d") return !/ link to /.test(line);
    if (type !== "l") return false;
    const target = symlinkTarget(line, names[i]);
    return target !== null && linkStaysInside(names[i], target);
  });
}

/** The entries of a zip, read from its central directory. */
export function listZip(file: string): ZipEntry[] {
  const fd = openSync(file, "r");
  try {
    const size = fstatSync(fd).size;
    const tailLength = Math.min(size, 65557);
    const tail = Buffer.alloc(tailLength);
    readSync(fd, tail, 0, tailLength, size - tailLength);
    const at = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (at < 0) throw new ArchiveError("unpack", "The archive is not a zip file.");
    const count = tail.readUInt16LE(at + 10);
    const centralSize = tail.readUInt32LE(at + 12);
    const centralStart = tail.readUInt32LE(at + 16);
    if (count === 0xffff || centralStart === 0xffffffff) throw new ArchiveError("unpack", "The archive uses zip64, which this reader does not.");
    const directory = Buffer.alloc(centralSize);
    readSync(fd, directory, 0, centralSize, centralStart);
    const entries: ZipEntry[] = [];
    let p = 0;
    for (let i = 0; i < count; i++) {
      if (directory.readUInt32LE(p) !== 0x02014b50) throw new ArchiveError("unpack", "The archive is damaged (its directory is not readable).");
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

/** Unpack a zip into `dest`. Every name is checked before anything is written; a name that would land outside stops it. */
export function extractZip(file: string, dest: string): number {
  const entries = listZip(file);
  const root = path.resolve(dest);
  let total = 0;
  for (const entry of entries) {
    if (unsafeName(entry.name.replace(/\/$/, "") || "x")) throw new ArchiveError("unpack", `The archive holds a file that would be put outside its folder (${entry.name.slice(0, 80)}), so nothing was unpacked.`);
    const target = path.resolve(root, entry.name);
    if (target !== root && !target.startsWith(root + path.sep)) throw new ArchiveError("unpack", "The archive holds a file that would be put outside its folder, so nothing was unpacked.");
    // Unix file type of the entry (the high bits of its mode): a release holds files and folders and nothing else. A zip
    // made on Windows carries no type (0), which is a plain file.
    const kind = entry.mode & 0o170000;
    if (kind !== 0 && kind !== 0o100000 && kind !== 0o040000) throw new ArchiveError("unpack", `${LINK_REFUSED} (${entry.name.slice(0, 80)})`);
    total += entry.size;
  }
  if (total > MAX_UNPACKED_BYTES) throw new ArchiveError("unpack", "The archive unpacks to far more than a release should be, so nothing was unpacked.");
  mkdirSync(root, { recursive: true });
  const fd = openSync(file, "r");
  let written = 0;
  try {
    for (const entry of entries) {
      const target = path.resolve(root, entry.name);
      if (entry.dir) {
        mkdirSync(target, { recursive: true });
        continue;
      }
      const header = Buffer.alloc(30);
      readSync(fd, header, 0, 30, entry.offset);
      if (header.readUInt32LE(0) !== 0x04034b50) throw new ArchiveError("unpack", `The archive is damaged (${path.basename(entry.name)} has no header).`);
      const dataAt = entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
      const body = Buffer.alloc(entry.compressedSize);
      readSync(fd, body, 0, entry.compressedSize, dataAt);
      const data = entry.method === 0 ? body : entry.method === 8 ? zlib.inflateRawSync(body) : null;
      if (data === null) throw new ArchiveError("unpack", `${path.basename(entry.name)} uses a compression this reader does not know.`);
      if (data.length !== entry.size || crc32(data) !== entry.crc) throw new ArchiveError("damaged", `${path.basename(entry.name)} is damaged (its size or checksum differs).`);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, data, { mode: entry.mode & 0o777 || 0o644 });
      written += 1;
    }
  } finally {
    closeSync(fd);
  }
  return written;
}

function runTar(args: string[], cwd: string): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("tar", args, { cwd, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env: { ...process.env, COPYFILE_DISABLE: "1" } });
    let out = "";
    child.stdout.on("data", (chunk: Buffer) => {
      if (out.length < 8_000_000) out += chunk.toString("utf8");
    });
    child.stderr.on("data", () => undefined);
    child.once("error", () => reject(new ArchiveError("no-tool", "tar is needed to unpack this archive and could not be run.")));
    child.once("exit", (code) => resolve({ code, out }));
  });
}

/** Unpack a .tar.gz into `dest` with the system's tar, after the names in it have been looked at. */
export async function extractTarGz(file: string, dest: string): Promise<void> {
  mkdirSync(dest, { recursive: true });
  const dir = path.dirname(path.resolve(file));
  const name = path.basename(file);
  const listing = await runTar(["-tzf", name], dir);
  if (listing.code !== 0) throw new ArchiveError("unpack", "The archive could not be read.");
  for (const entry of listing.out.split(/\r?\n/).filter(Boolean)) {
    if (unsafeName(entry.replace(/\/$/, "") || "x")) throw new ArchiveError("unpack", `The archive holds a file that would be put outside its folder (${entry.slice(0, 80)}), so nothing was unpacked.`);
  }
  // Hard links, special files and links that lead out are refused before anything is written; checkUnpacked looks again afterwards.
  const detail = await runTar(["-tvzf", name], dir);
  if (detail.code !== 0) throw new ArchiveError("unpack", "The archive could not be read.");
  if (!tarListingIsPlain(listing.out.split(/\r?\n/).filter(Boolean), detail.out.split(/\r?\n/).filter(Boolean))) throw new ArchiveError("unpack", LINK_REFUSED);
  const slashed = path.resolve(dest).replaceAll("\\", "/");
  const result = await runTar(["-xzf", name, "-C", slashed], dir);
  if (result.code !== 0) throw new ArchiveError("unpack", "The archive could not be unpacked.");
}

export async function unpackArchive(file: string, dest: string): Promise<void> {
  if (file.endsWith(".zip")) {
    extractZip(file, dest);
    return;
  }
  if (file.endsWith(".tar.gz") || file.endsWith(".tgz")) return extractTarGz(file, dest);
  throw new ArchiveError("unpack", "The archive is neither a .zip nor a .tar.gz.");
}

// ─── What came out ──────────────────────────────────────────────────────────────

export interface ReleaseFile {
  name: string;
  version: string;
  os: string;
  arch: string;
  postgres: string | null;
}

export interface Unpacked {
  /** The one top folder in the archive: the program, as it will be installed. */
  programDir: string;
  release: ReleaseFile;
  files: number;
}

function readReleaseFile(dir: string): ReleaseFile {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(readFileSync(path.join(dir, "release.json"), "utf8")) as Record<string, unknown>;
  } catch {
    throw new ArchiveError("layout", "The archive does not have the layout of a Teiresias release (release.json is not readable).");
  }
  const text = (key: string): string => (typeof parsed[key] === "string" ? (parsed[key] as string) : "");
  return { name: text("name"), version: text("version"), os: text("os"), arch: text("arch"), postgres: typeof parsed.postgres === "string" ? parsed.postgres : null };
}

/** The files SHA256SUMS lists, hashed: `<hash>  <path>`. Every one must be there and right, and no listed name may lead out. */
async function checkSums(dir: string): Promise<number> {
  const sums = path.join(dir, "SHA256SUMS");
  if (!existsSync(sums)) throw new ArchiveError("layout", "The archive has no SHA256SUMS of its own to check against.");
  let count = 0;
  for (const line of readFileSync(sums, "utf8").split(/\r?\n/)) {
    const m = /^([0-9a-f]{64}) [ *](.+)$/.exec(line);
    if (!m) continue;
    if (unsafeName(m[2])) throw new ArchiveError("damaged", "The archive's SHA256SUMS names a file outside the program's folder.");
    const file = path.join(dir, ...m[2].split("/"));
    let info;
    try {
      info = statSync(file);
    } catch {
      throw new ArchiveError("damaged", `The unpacked files do not match the archive's own SHA256SUMS (${m[2]} is missing): the archive is damaged. Nothing was installed.`);
    }
    if (!info.isFile() || (await sha256File(file)) !== m[1]) {
      throw new ArchiveError("damaged", `The unpacked files do not match the archive's own SHA256SUMS (${m[2]} differs): the archive is damaged. Nothing was installed.`);
    }
    count += 1;
  }
  if (count === 0) throw new ArchiveError("layout", "The archive's SHA256SUMS lists nothing.");
  return count;
}

/** Every link under `dir` must point to something inside it. */
function checkLinks(dir: string): void {
  const root = realpathSync(dir);
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isSymbolicLink()) {
        const target = path.resolve(path.dirname(full), readlinkSync(full));
        if (target !== root && !target.startsWith(root + path.sep)) throw new ArchiveError("layout", "The archive holds a link that leads outside its folder, so it was not used.");
      } else if (entry.isDirectory()) walk(full);
    }
  };
  walk(dir);
}

/**
 * Check the archive's unpacked content: one top folder with the layout of a release for `platform` and `version`, and every
 * file hashing to the archive's own SHA256SUMS.
 */
export async function checkUnpacked(stage: string, want: { platform: string; version: string }): Promise<Unpacked> {
  const tops = readdirSync(stage, { withFileTypes: true });
  if (tops.length !== 1 || !tops[0].isDirectory()) throw new ArchiveError("layout", "The archive does not have the layout of a Teiresias release (it needs exactly one top folder).");
  const programDir = path.join(stage, tops[0].name);
  const windows = want.platform.startsWith("windows");
  const needed = ["release.json", path.join("dist", "cli.mjs"), path.join("runtime", windows ? "node.exe" : "node"), windows ? "teiresias.cmd" : "teiresias", path.join("migrations", "postgres")];
  for (const rel of needed) {
    if (!existsSync(path.join(programDir, rel))) throw new ArchiveError("layout", "The archive does not have the layout of a Teiresias release.");
  }
  const release = readReleaseFile(programDir);
  if (`${release.os}-${release.arch}` !== want.platform) throw new ArchiveError("wrong-system", `This archive is for another system than this one (${want.platform}).`);
  if (release.version !== want.version) throw new ArchiveError("layout", `The archive says it is ${release.version || "no version"}, not the ${want.version} the signed list names, so it was not used.`);
  checkLinks(programDir);
  const files = await checkSums(programDir);
  return { programDir, release, files };
}

export const isDirectory = (p: string): boolean => {
  try {
    return lstatSync(p).isDirectory();
  } catch {
    return false;
  }
};
