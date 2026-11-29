// Real release archives for the update's end-to-end tests: two versions of this repository's own program built with esbuild (the
// version number and the trusted key swapped in while it is bundled, so `keys.ts` is never edited), put together by
// scripts/release/assemble.mjs with the pinned layout, a copy of this machine's Node, and a slimmed copy of the Postgres bundle
// TEIRESIAS_PG_BIN names. A folder feed for them is signed with a throwaway key. Everything is in a temp folder.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

import { surfaceText, type Surface } from "../../src/updates/surface";
import type { TrustedKey } from "../../src/updates/keys";
import { makeKey, makeRelease, sha256Of, signBytes, feedBytes, type TestKey } from "./updates-fixtures";

const ROOT = path.resolve(__dirname, "..", "..");

export const PG_BIN = process.env.TEIRESIAS_PG_BIN;
export const platformArchive = (version: string): { target: string; name: string; platform: string } =>
  process.platform === "win32"
    ? { target: "windows-x64", name: `teiresias-${version}-windows-x64.zip`, platform: "windows-x64" }
    : process.platform === "darwin"
      ? { target: `macos-${process.arch === "arm64" ? "arm64" : "x64"}`, name: `teiresias-${version}-macos-${process.arch === "arm64" ? "arm64" : "x64"}.tar.gz`, platform: `macos-${process.arch === "arm64" ? "arm64" : "x64"}` }
      : { target: `linux-${process.arch === "arm64" ? "arm64" : "x64"}`, name: `teiresias-${version}-linux-${process.arch === "arm64" ? "arm64" : "x64"}.tar.gz`, platform: `linux-${process.arch === "arm64" ? "arm64" : "x64"}` };

function copyTree(from: string, to: string, keep: (rel: string) => boolean = () => true, rel = ""): void {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const r = rel ? `${rel}/${entry.name}` : entry.name;
    if (!keep(r)) continue;
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) copyTree(source, target, keep, r);
    else copyFileSync(source, target);
  }
}

/** A slimmed copy of the Postgres bundle TEIRESIAS_PG_BIN is in: bin (the programs and their libraries), lib and share. */
export function slimPostgres(dest: string): string {
  if (!PG_BIN) throw new Error("TEIRESIAS_PG_BIN is not set");
  const root = path.dirname(path.resolve(PG_BIN));
  if (existsSync(path.join(dest, "bin")) && statSync(path.join(dest, "bin")).isDirectory()) return dest;
  const windows = process.platform === "win32";
  const programs = new Set(["postgres", "initdb", "pg_ctl", "pg_dump", "pg_restore", "psql", "pg_isready"].map((n) => (windows ? `${n}.exe` : n)));
  copyTree(path.join(root, "bin"), path.join(dest, "bin"), (rel) => (/\.exe$/i.test(rel) ? programs.has(rel) : true));
  copyTree(path.join(root, "lib"), path.join(dest, "lib"), (rel) => !/^(pgxs|pkgconfig)\//.test(rel) && !/\.lib$/.test(rel));
  copyTree(path.join(root, "share"), path.join(dest, "share"));
  return dest;
}

const requireFromRepo = createRequire(path.join(ROOT, "package.json"));
// esbuild is installed under tsx (as scripts/build-server.mjs finds it); it has no types here, so only what is used is described.
interface Esbuild {
  build(options: Record<string, unknown>): Promise<unknown>;
}
interface BuildApi {
  onLoad(options: { filter: RegExp }, callback: (args: { path: string }) => { contents: string; loader: string }): void;
}
const esbuild = createRequire(requireFromRepo.resolve("tsx/package.json"))("esbuild") as Esbuild;

/** Bundle the command line as version `version`, trusting `key`. */
export async function buildCli(out: string, version: string, key: TrustedKey): Promise<void> {
  mkdirSync(path.dirname(out), { recursive: true });
  await esbuild.build({
    entryPoints: [path.join(ROOT, "src", "cli", "bin.ts")],
    outfile: out, bundle: true, platform: "node", format: "esm", target: "node20", sourcemap: false, minify: false, legalComments: "none",
    external: ["pg-native"],
    banner: {
      js: [
        "import { createRequire as __createRequire } from 'node:module';",
        "import { fileURLToPath as __fileURLToPath } from 'node:url';",
        "import { dirname as __dirnameOf } from 'node:path';",
        "const require = __createRequire(import.meta.url);",
        "const __filename = __fileURLToPath(import.meta.url);",
        "const __dirname = __dirnameOf(__filename);",
      ].join("\n"),
    },
    logLevel: "warning",
    plugins: [
      {
        name: "release-kit",
        setup(build: BuildApi) {
          build.onLoad({ filter: /src[\\/]shared[\\/]constants\.ts$/ }, (args) => {
            const text = readFileSync(args.path, "utf8");
            if (!/export const APP_VERSION = "[^"]+";/.test(text)) throw new Error("the version line in constants.ts is not where the kit looks for it");
            return { contents: text.replace(/export const APP_VERSION = "[^"]+";/, `export const APP_VERSION = "${version}";`), loader: "ts" };
          });
          build.onLoad({ filter: /src[\\/]updates[\\/]keys\.ts$/ }, (args) => {
            const text = readFileSync(args.path, "utf8");
            // The list is swapped whole, whatever it holds (empty, or the owner's real keys), so the throwaway key is the only one.
            const marker = /export const TRUSTED_RELEASE_KEYS: readonly TrustedKey\[\] = \[[^\]]*\];/;
            if (!marker.test(text)) throw new Error("the key list in keys.ts is not where the kit looks for it");
            return { contents: text.replace(marker, `export const TRUSTED_RELEASE_KEYS: readonly TrustedKey[] = [${JSON.stringify(key)}];`), loader: "ts" };
          });
        },
      },
    ],
  });
}

export interface ReleaseSpec {
  version: string;
  /** Files added to migrations/postgres, by name. */
  migrations?: Record<string, string>;
  /** Files taken away from it (a release that does not hold one an install has). */
  withoutMigrations?: string[];
  /** A built dashboard to put in the archive instead of the one-line page the tests use (to look at the real pages in a browser). */
  dashboardDist?: string;
}

export interface BuiltArchive {
  version: string;
  archive: string;
  name: string;
  sha256: string;
  bytes: number;
  /** The ids of the migrations it holds (names without .sql). */
  migrationIds: string[];
}

export interface Kit {
  root: string;
  key: TestKey;
  node: string;
  pg: string;
  /** Builds (and caches by version and migrations) an archive in `out`. */
  archive(spec: ReleaseSpec, out?: string): Promise<BuiltArchive>;
  dispose(): void;
}

export async function makeKit(options: { cacheRoot?: string } = {}): Promise<Kit> {
  const root = options.cacheRoot ?? mkdtempSync(path.join(os.tmpdir(), "teiresias-kit-"));
  mkdirSync(root, { recursive: true });
  const key = makeKey("kit");
  const node = path.join(root, "node");
  mkdirSync(node, { recursive: true });
  copyFileSync(process.execPath, path.join(node, process.platform === "win32" ? "node.exe" : "node"));
  writeFileSync(path.join(node, "LICENSE-node.txt"), "Node.js\n");
  const pg = slimPostgres(path.join(root, "pg"));
  const clis = new Map<string, string>();
  let counter = 0;

  return {
    root, key, node, pg,
    async archive(spec, out = path.join(root, "out")) {
      const build = path.join(root, `build-${spec.version}-${counter++}`);
      let cli = clis.get(spec.version);
      if (!cli) {
        cli = path.join(root, `cli-${spec.version}`, "dist", "cli.mjs");
        await buildCli(cli, spec.version, key.trusted);
        clis.set(spec.version, cli);
      }
      mkdirSync(path.join(build, "dist"), { recursive: true });
      copyFileSync(cli, path.join(build, "dist", "cli.mjs"));
      writeFileSync(path.join(build, "dist", "THIRD-PARTY-SCOWL.txt"), "SCOWL notice\n");
      copyTree(path.join(ROOT, "migrations", "postgres"), path.join(build, "migrations", "postgres"), (rel) => !rel.includes("/") || rel.startsWith("down/"));
      for (const [name, sql] of Object.entries(spec.migrations ?? {})) writeFileSync(path.join(build, "migrations", "postgres", name), sql);
      for (const name of spec.withoutMigrations ?? []) rmSync(path.join(build, "migrations", "postgres", name), { force: true });
      mkdirSync(path.join(build, "dashboard", "dist"), { recursive: true });
      if (spec.dashboardDist) copyTree(spec.dashboardDist, path.join(build, "dashboard", "dist"));
      else writeFileSync(path.join(build, "dashboard", "dist", "index.html"), "<!doctype html><title>Teiresias</title>\n");
      writeFileSync(path.join(build, "LICENSE"), "Apache\n");
      writeFileSync(path.join(build, "THIRD-PARTY-NPM.txt"), "Third-party notices\n\nEvery package listed here has its licence text below.\n");
      const migrationIds = readdirSync(path.join(build, "migrations", "postgres"), { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith(".sql")).map((e) => e.name.replace(/\.sql$/, "")).sort();
      const surface: Surface = {
        format: 1, version: spec.version, tools: {}, routes: {}, settings: { env: [], switches: {} },
        migrations: migrationIds.map((id) => ({ id, sha256: sha256Of(id), touches: {} })),
      };
      writeFileSync(path.join(build, "surface.json"), surfaceText(surface));
      // the real skill, as the release workflow gathers it
      copyTree(path.join(ROOT, "skills", "teiresias"), path.join(build, "skills", "teiresias"));
      mkdirSync(out, { recursive: true });
      const { target, name } = platformArchive(spec.version);
      const r = spawnSync(process.execPath, [path.join(ROOT, "scripts", "release", "assemble.mjs"), "--target", target, "--version", spec.version, "--build", build, "--node", node, "--postgres", pg, "--out", out], {
        encoding: "utf8", windowsHide: true, maxBuffer: 16 * 1024 * 1024,
      });
      rmSync(build, { recursive: true, force: true });
      if (r.status !== 0) throw new Error(`assemble failed: ${r.stdout}${r.stderr}`);
      const archive = path.join(out, name);
      const bytes = statSync(archive).size;
      return { version: spec.version, archive, name, sha256: readFileSync(`${archive}.sha256`, "utf8").slice(0, 64), bytes, migrationIds };
    },
    dispose() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/** Write a signed folder feed that lists `releases` (newest first), each with its archive (copied beside the list) and its surface. */
export function writeFeed(feedDir: string, key: TestKey, releases: Array<{ built: BuiltArchive; notes?: string[]; migrations?: { count: number; summary: string } }>): void {
  mkdirSync(feedDir, { recursive: true });
  const list = releases.map(({ built, notes, migrations }) => {
    copyFileSync(built.archive, path.join(feedDir, built.name));
    const surface = surfaceText({
      format: 1, version: built.version, tools: {}, routes: {}, settings: { env: [], switches: {} },
      migrations: built.migrationIds.map((id) => ({ id, sha256: sha256Of(id), touches: {} })),
    });
    writeFileSync(path.join(feedDir, `surface-${built.version}.json`), surface);
    const base = makeRelease(built.version, {
      notes: notes ?? ["Search answers faster on minds with many memories"],
      migrations: migrations ?? { count: 1, summary: "a new index for search" },
      surface: { url: `surface-${built.version}.json`, sha256: sha256Of(surface), bytes: Buffer.byteLength(surface) },
    });
    const { platform } = platformArchive(built.version);
    return { ...base, archives: { [platform]: { name: built.name, url: built.name, sha256: built.sha256, bytes: built.bytes } } };
  });
  const feed = { format: 1, issued: new Date(Date.now() - 3_600_000).toISOString(), releases: list };
  const bytes = feedBytes(feed);
  writeFileSync(path.join(feedDir, "releases.json"), bytes);
  writeFileSync(path.join(feedDir, "releases.json.sig"), signBytes(bytes, key));
}
