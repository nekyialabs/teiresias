/**
 * Make the installers for one release: scripts/install/install.sh and install.ps1 with that release's version, its
 * download address and the sha256 of each of its archives written into them. The installer checks a download against
 * these values, so they must come from the build that made the archives, not from the download.
 *
 *   node scripts/release/make-installers.mjs --sums <SHA256SUMS of the archives> --version 1.0.0 [--base-url https://.../] --out <folder>
 *
 * The installers are meant to be handed out apart from the archives (a web page, the release notes), so that an
 * archive and the value it is checked against do not travel together.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const TARGETS = { "linux-x64": "tar.gz", "linux-arm64": "tar.gz", "macos-arm64": "tar.gz", "macos-x64": "tar.gz", "windows-x64": "zip" };

/** { target: sha256 } from a SHA256SUMS text that lists teiresias-<version>-<target>.<ext> files. */
export function pinsFromSums(text, version) {
  const found = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^([0-9a-fA-F]{64}) [ *](.+)$/.exec(line.trim());
    if (!m) continue;
    for (const [target, ext] of Object.entries(TARGETS)) {
      if (m[2] === `teiresias-${version}-${target}.${ext}`) found[target] = m[1].toLowerCase();
    }
  }
  return found;
}

function setLine(text, pattern, value, what) {
  const matches = text.match(new RegExp(pattern.source, "gm"));
  if (!matches || matches.length !== 1) throw new Error(`the installer template has ${matches?.length ?? 0} lines for ${what}, expected 1`);
  return text.replace(pattern, (_, head) => `${head}${value}`);
}

export function makeInstallers({ sums, version, baseUrl = "", out }) {
  if (!/^[0-9A-Za-z][0-9A-Za-z.+_-]*$/.test(version)) throw new Error(`bad version ${version}`);
  // It is written into a shell script inside double quotes and into a PowerShell script inside single quotes: only characters
  // that mean nothing to either are allowed (no quote, space, $, backtick, backslash, semicolon, ampersand or brace).
  if (baseUrl && !/^https:\/\/[A-Za-z0-9][A-Za-z0-9.-]*(:\d{1,5})?(\/[A-Za-z0-9._~%+@-]*)*\/?$/.test(baseUrl)) {
    throw new Error("the base address must be an https:// address made only of letters, digits and . - _ ~ % + @ : /");
  }
  const pins = pinsFromSums(sums, version);
  if (Object.keys(pins).length === 0) throw new Error(`no archive of version ${version} is listed in the sums`);

  let sh = readFileSync(path.join(here, "..", "install", "install.sh"), "utf8").replace(/\r\n/g, "\n");
  sh = setLine(sh, /^(RELEASE_VERSION=")[^"]*"$/m, `${version}"`, "RELEASE_VERSION");
  sh = setLine(sh, /^(RELEASE_BASE_URL=")[^"]*"$/m, `${baseUrl}"`, "RELEASE_BASE_URL");
  for (const target of ["linux-x64", "linux-arm64", "macos-arm64", "macos-x64"]) {
    sh = setLine(sh, new RegExp(`^(PIN_${target.replace("-", "_")}=")[^"]*"$`, "m"), `${pins[target] ?? ""}"`, `PIN_${target}`);
  }

  let ps = readFileSync(path.join(here, "..", "install", "install.ps1"), "utf8").replace(/\r\n/g, "\n");
  ps = setLine(ps, /^(\$ReleaseVersion = ')[^']*'$/m, `${version}'`, "$ReleaseVersion");
  ps = setLine(ps, /^(\$ReleaseBaseUrl = ')[^']*'$/m, `${baseUrl}'`, "$ReleaseBaseUrl");
  ps = setLine(ps, /^(\$PinWindowsX64 = ')[^']*'$/m, `${pins["windows-x64"] ?? ""}'`, "$PinWindowsX64");

  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, "install.sh"), sh, { mode: 0o755 });
  writeFileSync(path.join(out, "install.ps1"), ps);
  return pins;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const value = (n) => {
    const at = args.indexOf(`--${n}`);
    return at >= 0 ? args[at + 1] : undefined;
  };
  if (!value("sums") || !value("version") || !value("out")) {
    console.error("usage: node scripts/release/make-installers.mjs --sums <SHA256SUMS> --version <version> [--base-url https://.../] --out <folder>");
    process.exit(2);
  }
  try {
    const pins = makeInstallers({ sums: readFileSync(value("sums"), "utf8"), version: value("version"), baseUrl: value("base-url") ?? "", out: path.resolve(value("out")) });
    for (const [target, sha] of Object.entries(pins)) console.log(`${target}  ${sha}`);
  } catch (e) {
    console.error(`make-installers: ${e.message}`);
    process.exit(1);
  }
}
