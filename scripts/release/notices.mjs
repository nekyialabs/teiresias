/**
 * The notices for the npm packages whose code ships in the release: those in dist/cli.mjs (bundled from the root
 * package) and in dashboard/dist (bundled from the dashboard package). Built from each package's lock file: every
 * production entry (anything not marked dev), with its licence text read from the package's own folder in node_modules.
 *
 *   node scripts/release/notices.mjs --out THIRD-PARTY-NPM.txt [--root <repo>]
 *
 * It lists every production package, which can be a few more than the bundlers kept (a package the bundle did not reach
 * is named all the same: it is safer to name one too many than to leave one out). It fails, and writes nothing, if a
 * package has no licence file to quote, so a release cannot be assembled with a gap in its notices.
 */
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The line a finished notices file carries, and the assembler looks for. */
export const COMPLETE_MARKER = "Every package listed here has its licence text below.";

const LICENCE_FILE = /^(licen[cs]e|licen[cs]es|copying|copyright|unlicense|notice)(?:[.\-_].*)?$/i;

/** The licence files at the top of a package's folder, as { name, text }. */
export function licenceFilesOf(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => LICENCE_FILE.test(name) && statSync(path.join(dir, name)).isFile())
    .sort()
    .map((name) => ({ name, text: readFileSync(path.join(dir, name), "utf8").replace(/\r\n/g, "\n").trim() }))
    .filter((f) => f.text.length > 0);
}

/**
 * For a package that keeps its licence in its README and has no licence file: the README's "License" section, up to the
 * next heading. Used only when there is no file; it must hold some text of substance, or it counts as not found.
 */
export function licenceFromReadme(dir) {
  if (!existsSync(dir)) return [];
  const readme = readdirSync(dir).find((n) => /^readme(\.(md|markdown|txt))?$/i.test(n));
  if (!readme) return [];
  const lines = readFileSync(path.join(dir, readme), "utf8").replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex((l) => /^#{1,4}\s*licen[cs]e\b/i.test(l));
  if (start < 0) return [];
  const level = lines[start].match(/^#+/)[0].length;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const heading = lines[i].match(/^(#+)\s/);
    if (heading && heading[1].length <= level) {
      end = i;
      break;
    }
  }
  const text = lines.slice(start + 1, end).join("\n").trim();
  return text.length >= 200 && /permission|redistribut|licen[cs]ed/i.test(text) ? [{ name: `${readme}, its license section`, text }] : [];
}

/** The production packages of one project, from its package-lock.json: { name, version, license, dir }. */
export function productionPackages(projectDir) {
  const lock = JSON.parse(readFileSync(path.join(projectDir, "package-lock.json"), "utf8"));
  const out = [];
  for (const [key, entry] of Object.entries(lock.packages ?? {})) {
    if (key === "" || entry.dev) continue;
    const name = entry.name ?? key.slice(key.lastIndexOf("node_modules/") + "node_modules/".length);
    out.push({ name, version: entry.version ?? "?", license: entry.license ?? "UNKNOWN", dir: path.join(projectDir, key) });
  }
  return out.sort((a, b) => (a.name + a.version < b.name + b.version ? -1 : 1));
}

/** { text, count, missing }: `missing` names every package that has no licence text (and then `text` should not be used). */
export function buildNotices(projects) {
  const missing = [];
  const sections = [];
  let count = 0;
  for (const { label, dir } of projects) {
    const packages = productionPackages(dir);
    sections.push(`${"=".repeat(78)}\n${label}: ${packages.length} packages\n${"=".repeat(78)}\n`);
    for (const p of packages) {
      const files = licenceFilesOf(p.dir).length > 0 ? licenceFilesOf(p.dir) : licenceFromReadme(p.dir);
      if (files.length === 0) {
        missing.push(`${label}: ${p.name}@${p.version} (${p.license}) has no licence file in ${path.relative(dir, p.dir)}`);
        continue;
      }
      count += 1;
      sections.push(`--- ${p.name}@${p.version}  (${p.license})\n${files.map((f) => (files.length > 1 || /README/i.test(f.name) ? `[${f.name}]\n` : "") + f.text).join("\n\n")}\n`);
    }
  }
  const header = [
    "Third-party notices: npm packages in this release",
    "",
    "The program (dist/cli.mjs) and the dashboard (dashboard/dist) are built with the packages below. Each is under the licence",
    "whose text follows its name. They are the production packages named in package-lock.json of the program and of the",
    "dashboard; a few may not have been needed by the bundle, and none that were is left out.",
    "",
    COMPLETE_MARKER,
    "",
  ].join("\n");
  return { text: `${header}\n${sections.join("\n")}`, count, missing };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const value = (n) => {
    const at = args.indexOf(`--${n}`);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const root = path.resolve(value("root") ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ".."));
  if (!value("out")) {
    console.error("usage: node scripts/release/notices.mjs --out <file> [--root <repo>]");
    process.exit(2);
  }
  const projects = [
    { label: "the program (dist/cli.mjs)", dir: root },
    { label: "the dashboard (dashboard/dist)", dir: path.join(root, "dashboard") },
  ];
  try {
    const { text, count, missing } = buildNotices(projects);
    if (missing.length > 0) {
      console.error(`notices: ${missing.length} package(s) without a licence text, so no notices were written:\n  ${missing.join("\n  ")}\n(Is node_modules installed in both the root and dashboard/?)`);
      process.exit(1);
    }
    writeFileSync(path.resolve(value("out")), text);
    console.log(`notices: ${count} packages, ${Buffer.byteLength(text)} bytes -> ${value("out")}`);
  } catch (e) {
    console.error(`notices: ${e.message}`);
    process.exit(1);
  }
}
