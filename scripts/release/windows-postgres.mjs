/**
 * The Windows Postgres bundle: EnterpriseDB's official binaries (hash-pinned in pins.json), slimmed to what a database
 * needs, with the pgvector files built by .github/workflows/pgvector-windows.yml laid over them.
 *
 *   node scripts/release/windows-postgres.mjs --edb-zip <file> --pgvector <folder> --pgvector-license <file> --out <folder>
 *
 * The result is a folder with bin/ lib/ share/ and the licences, the same shape as the Unix bundles.
 * Kept from the EDB zip: bin, lib, share, and EDB's licence files for Postgres and its command line tools.
 * Left out: pgAdmin 4 (most of the zip's size), StackBuilder, documentation, headers, import libraries and pgxs.
 */
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { pins, sha256File } from "./fetch-node.mjs";
import { extractZip } from "./lib/zip.mjs";

const KEEP_FILES = ["server_license.txt", "commandlinetools_3rd_party_licenses.txt"];

/** Whether a path inside the EDB zip (pgsql/...) is part of the bundle. */
export function keep(name) {
  const rel = name.replace(/^pgsql\//, "");
  if (rel === name) return false;
  if (KEEP_FILES.includes(rel)) return true;
  if (/^(bin|lib|share)\//.test(rel)) {
    if (/^lib\/(pgxs|pkgconfig)\//.test(rel)) return false;
    if (/^lib\/.*\.lib$/.test(rel)) return false;
    return true;
  }
  return false;
}

export async function windowsPostgres({ edbZip, pgvector, pgvectorLicense, out, expectedSha256 = pins.postgres.windowsZip.sha256 }) {
  const actual = await sha256File(edbZip);
  if (actual !== expectedSha256) throw new Error(`${path.basename(edbZip)} has sha256 ${actual}, and the pinned value is ${expectedSha256}. Nothing was unpacked.`);
  console.log("sha256 of the EDB zip matches the pin");
  const work = mkdtempSync(path.join(os.tmpdir(), "teiresias-winpg-"));
  try {
    const count = extractZip(edbZip, work, { only: keep });
    const root = path.join(work, "pgsql");
    if (!existsSync(path.join(root, "bin", "postgres.exe"))) throw new Error("the EDB zip has no pgsql/bin/postgres.exe");
    // pgvector over it: the library and the extension's control and SQL files, nothing else.
    for (const f of ["lib/vector.dll"]) {
      if (!existsSync(path.join(pgvector, f))) throw new Error(`the pgvector folder has no ${f}`);
      copyFileSync(path.join(pgvector, f), path.join(root, f));
    }
    const extension = path.join(pgvector, "share", "extension");
    const vectorFiles = readdirSync(extension).filter((f) => f === "vector.control" || /^vector--.*\.sql$/.test(f));
    if (!vectorFiles.includes("vector.control")) throw new Error("the pgvector folder has no share/extension/vector.control");
    for (const f of vectorFiles) copyFileSync(path.join(extension, f), path.join(root, "share", "extension", f));
    copyFileSync(pgvectorLicense, path.join(root, "LICENSE-pgvector.txt"));
    writeFileSync(
      path.join(root, "README.txt"),
      [
        `PostgreSQL ${pins.postgres.version} with pgvector ${pins.postgres.pgvector} for Windows x64.`,
        "",
        `PostgreSQL: the EnterpriseDB binaries zip ${pins.postgres.windowsZip.url}`,
        `            (sha256 ${pins.postgres.windowsZip.sha256}), unchanged except that pgAdmin 4, StackBuilder,`,
        "            documentation, headers, import libraries and pgxs were left out.",
        "pgvector:   built with MSVC at a pinned commit by Teiresias's pgvector-windows workflow.",
        "",
        "Licences: server_license.txt and commandlinetools_3rd_party_licenses.txt (EnterpriseDB's, for the files above),",
        "          LICENSE-pgvector.txt.",
        "",
      ].join("\r\n"),
    );
    rmSync(out, { recursive: true, force: true });
    mkdirSync(path.dirname(out), { recursive: true });
    cpSync(root, out, { recursive: true });
    return { files: count, vectorFiles: vectorFiles.length };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const value = (n) => {
    const at = args.indexOf(`--${n}`);
    return at >= 0 ? path.resolve(args[at + 1]) : undefined;
  };
  const wanted = { edbZip: value("edb-zip"), pgvector: value("pgvector"), pgvectorLicense: value("pgvector-license"), out: value("out") };
  if (Object.values(wanted).some((v) => !v)) {
    console.error("usage: node scripts/release/windows-postgres.mjs --edb-zip <file> --pgvector <folder> --pgvector-license <file> --out <folder>");
    process.exit(2);
  }
  windowsPostgres(wanted).then(
    (r) => console.log(`windows-postgres: ${r.files} files from the EDB zip, ${r.vectorFiles} pgvector extension files`),
    (e) => {
      console.error(`windows-postgres: ${e.message}`);
      process.exit(1);
    },
  );
}
