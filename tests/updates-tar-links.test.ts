// An update's .tar.gz is looked at before tar writes anything: a hard link, a device, or a symbolic link that is absolute or leads out of the
// top folder refuses the whole archive (the real Linux release holds libpq symlinks, which stay inside and pass). The archives are written by hand here (ustar headers), so the test needs no link privilege and no particular tar to make them.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import zlib from "node:zlib";
import { ArchiveError, extractTarGz, extractZip, linkStaysInside, tarListingIsPlain } from "../src/updates/archive";
// @ts-expect-error plain JavaScript modules without type declarations
import { writeZip } from "../scripts/release/lib/zip.mjs";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "tar-links-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

interface TarEntry {
  name: string;
  /** 0 file, 1 hard link, 2 symbolic link, 5 folder */
  type: "0" | "1" | "2" | "5";
  data?: string;
  link?: string;
}

function tarGz(entries: TarEntry[]): string {
  const blocks: Buffer[] = [];
  for (const entry of entries) {
    const body = Buffer.from(entry.data ?? "");
    const header = Buffer.alloc(512);
    header.write(entry.name, 0, 100, "utf8");
    header.write((entry.type === "5" ? "0000755" : "0000644") + "\0", 100, 8, "ascii");
    header.write("0000000\0", 108, 8, "ascii");
    header.write("0000000\0", 116, 8, "ascii");
    header.write(body.length.toString(8).padStart(11, "0") + "\0", 124, 12, "ascii");
    header.write("00000000000\0", 136, 12, "ascii");
    header.fill(0x20, 148, 156);
    header.write(entry.type, 156, 1, "ascii");
    header.write(entry.link ?? "", 157, 100, "utf8");
    header.write("ustar\0", 257, 6, "ascii");
    header.write("00", 263, 2, "ascii");
    let sum = 0;
    for (const byte of header) sum += byte;
    header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
    blocks.push(header, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  const file = path.join(dir, `a-${Math.random().toString(16).slice(2, 8)}.tar.gz`);
  writeFileSync(file, zlib.gzipSync(Buffer.concat(blocks)));
  return file;
}

const refused = (e: unknown): boolean => e instanceof ArchiveError && e.code === "unpack" && /hard link, a link that leads outside its folder/.test(e.message);

test("a normal tar.gz still unpacks", async () => {
  const to = path.join(dir, "ok");
  await extractTarGz(tarGz([{ name: "top/", type: "5" }, { name: "top/a.txt", type: "0", data: "hello" }]), to);
  assert.equal(readFileSync(path.join(to, "top", "a.txt"), "utf8"), "hello");
});

test("a tar.gz with the shape of the real Linux release's libpq links unpacks, links and all", async (t) => {
  const to = path.join(dir, "libpq");
  await extractTarGz(
    tarGz([
      { name: "top/", type: "5" },
      { name: "top/postgres/", type: "5" },
      { name: "top/postgres/lib/", type: "5" },
      { name: "top/postgres/lib/libpq.so.5.18", type: "0", data: "lib" },
      { name: "top/postgres/lib/libpq.so", type: "2", link: "libpq.so.5.18" },
      { name: "top/postgres/lib/libpq.so.5", type: "2", link: "libpq.so.5.18" },
    ]),
    to,
  );
  assert.equal(readFileSync(path.join(to, "top", "postgres", "lib", "libpq.so.5.18"), "utf8"), "lib");
  // Whether the link itself could be made depends on the system (Windows needs a privilege for it); where it can, it works.
  if (existsSync(path.join(to, "top", "postgres", "lib", "libpq.so"))) {
    assert.equal(readFileSync(path.join(to, "top", "postgres", "lib", "libpq.so"), "utf8"), "lib");
  } else t.diagnostic("the system made no link here");
});

for (const [label, target] of [["an absolute target", "/etc/passwd"], ["a target that climbs out", "../../outside"], ["a target that climbs out of the top folder from a deep one", "../../../x"]] as const) {
  test(`a tar.gz with a symbolic link with ${label} is refused before anything is written`, async () => {
    const to = path.join(dir, "sym");
    const file = tarGz([
      { name: "top/", type: "5" },
      { name: "top/a.txt", type: "0", data: "first" },
      { name: "top/d/", type: "5" },
      { name: "top/d/escape", type: "2", link: target },
    ]);
    await assert.rejects(extractTarGz(file, to), refused);
    assert.deepEqual(existsSync(to) ? readdirSync(to) : [], [], "not even the plain file before the link was unpacked");
  });
}

test("a tar.gz with a hard link is refused before anything is written", async () => {
  const to = path.join(dir, "hard");
  const file = tarGz([
    { name: "top/", type: "5" },
    { name: "top/a.txt", type: "0", data: "first" },
    { name: "top/again", type: "1", link: "top/a.txt" },
  ]);
  await assert.rejects(extractTarGz(file, to), refused);
  assert.deepEqual(existsSync(to) ? readdirSync(to) : [], []);
});

test("the listing lines (GNU and bsdtar): files, folders and links that stay inside pass; hard links, devices, and links that lead out do not", () => {
  const ok = (name: string, line: string): boolean => tarListingIsPlain([name], [line]);
  const gnu = "user/group 0 2026-11-13 10:00";
  const bsd = " 0 0      0           0 Nov 13 22:40";
  assert.equal(ok("top/a.txt", `-rw-r--r-- user/group 5 2026-11-13 10:00 top/a.txt`), true);
  assert.equal(ok("top/", `drwxr-xr-x ${gnu} top/`), true);
  assert.equal(ok("top/lib/libpq.so", `lrwxrwxrwx ${gnu} top/lib/libpq.so -> libpq.so.5.18`), true);
  assert.equal(ok("top/lib/libpq.so", `lrwxrwxrwx${bsd} top/lib/libpq.so -> libpq.so.5.18`), true);
  assert.equal(ok("top/lib/x", `lrwxrwxrwx ${gnu} top/lib/x -> ../bin/y`), true, "up and down again, still inside");
  assert.equal(ok("top/x", `lrwxrwxrwx ${gnu} top/x -> ../y`), false, "out of the top folder");
  assert.equal(ok("top/x", `lrwxrwxrwx ${gnu} top/x -> /etc/passwd`), false);
  assert.equal(ok("top/x", `lrwxrwxrwx ${gnu} top/x -> `), false, "an empty target");
  assert.equal(ok("top/x", `lrwxrwxrwx ${gnu} top/x`), false, "no separator: not readable, so refused");
  assert.equal(ok("top/x", `lrwxrwxrwx ${gnu} top/x -> a -> b`), true, "a target that itself says -> is read after the name");
  assert.equal(ok("top/a -> b", `lrwxrwxrwx ${gnu} top/a -> b -> c`), true, "the name comes from the plain listing, so a name with -> in it is still split in the right place");
  assert.equal(ok("top/x", `lrwxrwxrwx ${gnu} top/x -> q top/x -> y`), false, "the name found twice in the line: refused");
  assert.equal(ok("x", `lrwxrwxrwx ${gnu} x -> y`), false, "a link outside any top folder");
  assert.equal(ok("top/b", `hrw-r--r-- ${gnu} top/b link to top/a`), false);
  assert.equal(ok("top/b", `-rw-r--r--  2 user group 0 Nov 13 10:00 top/b link to top/a`), false);
  assert.equal(ok("top/dev", `crw-r--r-- user/group 0,0 2026-11-13 10:00 top/dev`), false);
  assert.equal(tarListingIsPlain(["top/a", "top/b"], ["-rw-r--r-- x"]), false, "the two listings disagree");
  assert.equal(linkStaysInside("top/a/b", "../c"), true);
  assert.equal(linkStaysInside("top/a/b", "../../c"), false);
  assert.equal(linkStaysInside("top/a/b", "c\0d"), false);
  assert.equal(linkStaysInside("top/a/b", "."), true);
});

test("a zip entry that is a symbolic link is refused before anything is written; a plain one unpacks", async () => {
  const file = path.join(dir, "l.zip");
  await writeZip(file, [
    { name: "top/a.txt", data: Buffer.from("first"), mode: 0o644 },
    { name: "top/link", data: Buffer.from("../../outside"), mode: 0o120777 },
  ]);
  const to = path.join(dir, "zout");
  assert.throws(() => extractZip(file, to), refused);
  assert.equal(existsSync(path.join(to, "top", "a.txt")), false);
  const plain = path.join(dir, "p.zip");
  await writeZip(plain, [{ name: "top/a.txt", data: Buffer.from("first"), mode: 0o644 }]);
  assert.equal(extractZip(plain, path.join(dir, "pout")), 1);
});
