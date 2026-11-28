/**
 * Get the pinned official Node runtime for one target and unpack the two files the release needs from it.
 *
 *   node scripts/release/fetch-node.mjs --target linux-x64 --out <folder> [--archive <already downloaded file>]
 *
 * The version, the file name and the sha256 are pinned in scripts/release/pins.json; nothing about which Node to
 * trust is fetched at build time. The download is hashed before it is opened, and a file that does not match is
 * refused. <folder> gets `node` (`node.exe` on Windows) and `LICENSE-node.txt`.
 */
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, createReadStream, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { extractTar } from "./lib/tar.mjs";
import { extractZip } from "./lib/zip.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
export const pins = JSON.parse(readFileSync(path.join(here, "pins.json"), "utf8"));

export function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(file).on("data", (chunk) => hash.update(chunk)).on("error", reject).on("end", () => resolve(hash.digest("hex")));
  });
}

/** Download `url` to `file` (Node's own fetch; redirects followed). */
async function download(url, file) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  writeFileSync(file, Buffer.from(await response.arrayBuffer()));
}

export async function fetchNode(target, out, archive) {
  const pin = pins.node.targets[target];
  if (!pin) throw new Error(`no Node pin for ${target}; the targets are ${Object.keys(pins.node.targets).join(", ")}`);
  const work = mkdtempSync(path.join(os.tmpdir(), "teiresias-node-"));
  try {
    let file = archive;
    if (!file) {
      file = path.join(work, pin.file);
      console.log(`downloading ${pins.node.baseUrl}${pin.file}`);
      await download(`${pins.node.baseUrl}${pin.file}`, file);
    }
    const actual = await sha256File(file);
    if (actual !== pin.sha256) throw new Error(`${path.basename(file)} has sha256 ${actual}, and the pinned value is ${pin.sha256}. Nothing was unpacked.`);
    console.log(`sha256 matches the pin for ${pin.file}`);

    mkdirSync(out, { recursive: true });
    const isWindows = target.startsWith("windows-");
    const binary = isWindows ? "node.exe" : "node";
    const top = pin.file.replace(/\.(zip|tar\.xz|tar\.gz)$/, "");
    const unpacked = path.join(work, "unpacked");
    mkdirSync(unpacked);
    if (pin.file.endsWith(".zip")) {
      extractZip(file, unpacked, { only: (name) => name === `${top}/${binary}` || name === `${top}/LICENSE` });
    } else {
      const wanted = [`${top}/bin/node`, `${top}/LICENSE`];
      extractTar(file, unpacked, { members: wanted });
    }
    const from = isWindows ? path.join(unpacked, top, binary) : path.join(unpacked, top, "bin", "node");
    copyFileSync(from, path.join(out, binary));
    copyFileSync(path.join(unpacked, top, "LICENSE"), path.join(out, "LICENSE-node.txt"));
    if (!isWindows) chmodSync(path.join(out, binary), 0o755);
    return { version: pins.node.version, file: pin.file, sha256: pin.sha256, dir: out };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const value = (name) => {
    const at = args.indexOf(`--${name}`);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const target = value("target");
  const out = value("out");
  if (!target || !out) {
    console.error("usage: node scripts/release/fetch-node.mjs --target <windows-x64|linux-x64|linux-arm64|macos-arm64|macos-x64> --out <folder> [--archive <file>]");
    process.exit(2);
  }
  fetchNode(target, path.resolve(out), value("archive") && path.resolve(value("archive"))).then(
    (r) => console.log(`node ${r.version} for ${target} is in ${r.dir}`),
    (e) => {
      console.error(`fetch-node: ${e.message}`);
      process.exit(1);
    },
  );
}
