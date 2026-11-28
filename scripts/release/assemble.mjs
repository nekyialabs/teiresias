/**
 * Put one release archive together from its pieces: the built program, the dashboard, the migrations, the pinned Node
 * runtime and a Postgres bundle. Used on a computer the same way as in CI.
 *
 *   node scripts/release/assemble.mjs --target linux-x64 --version 1.0.0 --commit <sha> \
 *        --build <folder> --node <folder> --postgres <folder or .tar.gz> --out <folder>
 *
 *   --build     a folder holding dist/cli.mjs, migrations/postgres, dashboard/dist, skills/teiresias (the skill, whole) and LICENSE
 *   --node      what fetch-node.mjs unpacked: node (node.exe) and LICENSE-node.txt
 *   --postgres  a Postgres bundle laid out as bin/ lib/ share/: a folder, or the .tar.gz that postgres-unix.yml makes
 *
 * Writes <out>/teiresias-<version>-<os>-<arch>.zip (Windows) or .tar.gz (everything else) and, beside it, the file's
 * sha256 as <name>.sha256. Inside, one top folder of the same name holds the layout docs/install.md describes, the
 * launcher (`teiresias` or `teiresias.cmd`), the licences and a SHA256SUMS of every file.
 */
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { pins } from "./fetch-node.mjs";
import { COMPLETE_MARKER } from "./notices.mjs";
import { extractTar, createTarGz } from "./lib/tar.mjs";
import { writeZip } from "./lib/zip.mjs";

export const TARGETS = ["windows-x64", "linux-x64", "linux-arm64", "macos-arm64", "macos-x64"];

/** The launcher on Linux and macOS: follows links (the one on the PATH is a link) to find the install, then runs its Node on its program. */
export const POSIX_LAUNCHER = `#!/bin/sh
# Teiresias: runs the Node that came with this install on this install's program.
self="$0"
while [ -h "$self" ]; do
  dir=$(cd "$(dirname "$self")" && pwd)
  target=$(readlink "$self")
  case "$target" in
    /*) self="$target" ;;
    *) self="$dir/$target" ;;
  esac
done
here=$(cd "$(dirname "$self")" && pwd)
exec "$here/runtime/node" "$here/dist/cli.mjs" "$@"
`;

/**
 * The launcher on Windows. cmd.exe reads a batch file a line at a time, opening it again by its name for each, so a command that runs
 * from a folder that is moved while it runs (`teiresias update` swaps this very folder) would find its next line gone: it prints
 * "The system cannot find the path specified" and the exit code is lost. `(goto) 2>nul` ends the batch file at once, so nothing is read
 * from it again, and the rest of the line (the program, with its arguments as they were written) runs as a plain command whose exit code
 * is the program's.
 */
export const WINDOWS_LAUNCHER = ["@echo off", '(goto) 2>nul & "%~dp0runtime\\node.exe" "%~dp0dist\\cli.mjs" %*', ""].join("\r\n");

function sha256Of(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

/** Every file and link under `root`, as paths relative to it with forward slashes, in code-point order. */
export function walk(root, rel = "") {
  const out = [];
  for (const entry of readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const name = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...walk(root, name));
    else out.push(name);
  }
  return out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function need(base, files, what) {
  for (const f of files) if (!existsSync(path.join(base, f))) throw new Error(`${what} is missing ${f}`);
}

export async function assemble({ target, version, commit, build, node, postgres, out }) {
  if (!TARGETS.includes(target)) throw new Error(`unknown target ${target}; the targets are ${TARGETS.join(", ")}`);
  if (!/^[0-9A-Za-z][0-9A-Za-z.+_-]*$/.test(version)) throw new Error(`the version "${version}" cannot be part of a file name`);
  const [osName, arch] = target.split("-");
  const windows = osName === "windows";
  const name = `teiresias-${version}-${target}`;
  const work = mkdtempSync(path.join(os.tmpdir(), "teiresias-assemble-"));
  const stage = path.join(work, name);
  try {
    mkdirSync(stage, { recursive: true });

    // the program, the schema, the dashboard
    need(build, ["dist/cli.mjs", "dist/THIRD-PARTY-SCOWL.txt", "migrations/postgres", "LICENSE", "THIRD-PARTY-NPM.txt", "surface.json", "skills/teiresias/SKILL.md"], "the build folder (scripts/release/notices.mjs makes THIRD-PARTY-NPM.txt, npm run surface:generate makes surface.json, skills/teiresias is the skill in the repository)");
    if (!readFileSync(path.join(build, "THIRD-PARTY-NPM.txt"), "utf8").includes(COMPLETE_MARKER)) {
      throw new Error("THIRD-PARTY-NPM.txt in the build folder is not a finished notices file (scripts/release/notices.mjs writes the line that says so)");
    }
    mkdirSync(path.join(stage, "dist"));
    cpSync(path.join(build, "dist", "cli.mjs"), path.join(stage, "dist", "cli.mjs"));
    cpSync(path.join(build, "dist", "THIRD-PARTY-SCOWL.txt"), path.join(stage, "THIRD-PARTY-SCOWL.txt"));
    cpSync(path.join(build, "migrations", "postgres"), path.join(stage, "migrations", "postgres"), { recursive: true });
    if (existsSync(path.join(build, "dashboard", "dist", "index.html"))) {
      cpSync(path.join(build, "dashboard", "dist"), path.join(stage, "dashboard", "dist"), { recursive: true });
    } else {
      throw new Error("the build folder has no dashboard/dist/index.html: build the dashboard first");
    }
    cpSync(path.join(build, "LICENSE"), path.join(stage, "LICENSE"));
    cpSync(path.join(build, "THIRD-PARTY-NPM.txt"), path.join(stage, "THIRD-PARTY-NPM.txt"));
    // What this version promises to keep stable (scripts/release/surface.ts). `teiresias compat` compares the running
    // version's with a newer one's, so every archive carries its own: a build folder without it fails above, not here.
    cpSync(path.join(build, "surface.json"), path.join(stage, "surface.json"));
    // The skill, whole (SKILL.md, references/ with references/generated/, hooks/): `teiresias skill install` copies it from here and
    // `teiresias update` refreshes the installed copies from the new program's. It is in SHA256SUMS like everything else, so an update checks it.
    cpSync(path.join(build, "skills", "teiresias"), path.join(stage, "skills", "teiresias"), { recursive: true });

    // the runtime
    const nodeFile = windows ? "node.exe" : "node";
    need(node, [nodeFile, "LICENSE-node.txt"], "the Node folder");
    mkdirSync(path.join(stage, "runtime"));
    cpSync(path.join(node, nodeFile), path.join(stage, "runtime", nodeFile));
    cpSync(path.join(node, "LICENSE-node.txt"), path.join(stage, "runtime", "LICENSE-node.txt"));

    // Postgres
    const pgDir = path.join(stage, "postgres");
    if (statSync(postgres).isDirectory()) cpSync(postgres, pgDir, { recursive: true, verbatimSymlinks: true });
    else {
      mkdirSync(pgDir);
      extractTar(postgres, pgDir, { strip: 1 });
    }
    const exe = (n) => (windows ? `${n}.exe` : n);
    need(pgDir, [...["postgres", "initdb", "pg_ctl", "pg_dump", "pg_restore", "psql"].map((n) => `bin/${exe(n)}`), "share/extension/vector.control"], "the Postgres bundle");
    const vectorLibs = windows ? ["lib/vector.dll"] : ["lib/vector.so", "lib/vector.dylib"];
    if (!vectorLibs.some((f) => existsSync(path.join(pgDir, f)))) throw new Error(`the Postgres bundle has no pgvector library (looked for ${vectorLibs.join(", ")})`);
    // The bundle's own checksum list is replaced by the archive's one.
    rmSync(path.join(pgDir, "SHA256SUMS"), { force: true });

    // launcher
    if (windows) writeFileSync(path.join(stage, "teiresias.cmd"), WINDOWS_LAUNCHER);
    else {
      writeFileSync(path.join(stage, "teiresias"), POSIX_LAUNCHER, { mode: 0o755 });
      chmodSync(path.join(stage, "teiresias"), 0o755);
    }

    // what it is
    const pgReadme = existsSync(path.join(pgDir, "README.txt")) ? "postgres/README.txt" : null;
    const licences = walk(pgDir).filter((f) => /licen[cs]e/i.test(f)).map((f) => `postgres/${f}`);
    writeFileSync(
      path.join(stage, "THIRD-PARTY.txt"),
      [
        "Teiresias is under the Apache License 2.0 (LICENSE). This archive also holds:",
        "",
        `  Node.js ${pins.node.version}   the official build from nodejs.org, unchanged      runtime/LICENSE-node.txt`,
        `  PostgreSQL ${pins.postgres.version}  ${windows ? "the EnterpriseDB binaries, slimmed" : "built from the official source"}`,
        `  pgvector ${pins.postgres.pgvector}   built at a pinned commit`,
        ...licences.map((l) => `      ${l}`),
        ...(pgReadme ? ["", `${pgReadme} says how the Postgres files were made.`] : []),
        "",
        "The program (dist/cli.mjs) and the dashboard (dashboard/dist) are built with npm packages, each under its own licence:",
        "their names, versions and licence texts are in THIRD-PARTY-NPM.txt.",
        "",
        "The program also holds a list of common English words (the cue's rule that a rare word must be uncommon in English too):",
        "SCOWL (Spell Checker Oriented Word Lists) 2020.12.07 by Kevin Atkinson, under its permissive licence. SCOWL's copyright and",
        "permission notice, kept as the header of the list, is in THIRD-PARTY-SCOWL.txt.",
        "",
      ].join("\n"),
    );
    writeFileSync(
      path.join(stage, "release.json"),
      `${JSON.stringify({ name, version, commit: commit ?? null, os: osName, arch, node: pins.node.version, postgres: pins.postgres.version, pgvector: pins.postgres.pgvector }, null, 2)}\n`,
    );

    // SHA256SUMS of everything above (a link is listed with the hash of the file it points to)
    const files = walk(stage).filter((f) => f !== "SHA256SUMS");
    writeFileSync(path.join(stage, "SHA256SUMS"), files.map((f) => `${sha256Of(path.join(stage, f))}  ${f}`).join("\n") + "\n");

    // pack
    mkdirSync(out, { recursive: true });
    const archive = path.join(out, windows ? `${name}.zip` : `${name}.tar.gz`);
    rmSync(archive, { force: true });
    if (windows) {
      const entries = [{ name: `${name}/`, dir: true }];
      const dirs = new Set();
      for (const f of walk(stage)) {
        const parts = f.split("/");
        for (let i = 1; i < parts.length; i++) {
          const d = parts.slice(0, i).join("/");
          if (!dirs.has(d)) {
            dirs.add(d);
            entries.push({ name: `${name}/${d}/`, dir: true });
          }
        }
        if (lstatSync(path.join(stage, f)).isSymbolicLink()) throw new Error(`a Windows archive cannot hold the link ${f}`);
        const executable = /^(runtime\/node\.exe|postgres\/bin\/.*\.(exe|dll))$/i.test(f);
        entries.push({ name: `${name}/${f}`, data: readFileSync(path.join(stage, f)), mode: executable ? 0o755 : 0o644 });
      }
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      await writeZip(archive, entries);
    } else {
      createTarGz(archive, work, name);
    }
    const sha = sha256Of(archive);
    writeFileSync(`${archive}.sha256`, `${sha}  ${path.basename(archive)}\n`);
    return { archive, sha256: sha, name, bytes: statSync(archive).size };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const value = (n) => {
    const at = args.indexOf(`--${n}`);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const missing = ["target", "version", "build", "node", "postgres", "out"].filter((n) => !value(n));
  if (missing.length) {
    console.error(`assemble: missing ${missing.map((m) => `--${m}`).join(", ")}`);
    process.exit(2);
  }
  assemble({
    target: value("target"),
    version: value("version"),
    commit: value("commit"),
    build: path.resolve(value("build")),
    node: path.resolve(value("node")),
    postgres: path.resolve(value("postgres")),
    out: path.resolve(value("out")),
  }).then(
    (r) => console.log(`${path.basename(r.archive)}  ${(r.bytes / 1024 / 1024).toFixed(1)} MB  sha256 ${r.sha256}`),
    (e) => {
      console.error(`assemble: ${e.message}`);
      process.exit(1);
    },
  );
}
