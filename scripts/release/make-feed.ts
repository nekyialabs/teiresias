/**
 * Make the list of releases (releases.json) for one release, from the release's own data: its version and notes, the
 * archives and the sha256 each was given when it was assembled (SHA256SUMS), and its surface.json. The list is newest
 * first; the release before it is read from the list that was published, if there is one, and the "For forks" part is
 * made from the difference between that release's surface and this one's (src/updates/surface.ts: the same lines
 * `teiresias compat` prints).
 *
 *   npx tsx scripts/release/make-feed.ts --version 3.2.0 --archives <folder with the archives and SHA256SUMS> \
 *        --surface <surface.json> --notes <file, one note a line> --notes-url <address of the notes> --out <folder> \
 *        [--base-url https://releases.example.org/teiresias/] [--previous-feed <releases.json>] \
 *        [--previous-surface <surface.json>] [--date 2026-11-01] [--issued 2026-11-01T09:00:00Z] [--migrations-summary "a new index for search"]
 *
 * Writes <out>/releases.json and <out>/surface-<version>.json (this release's surface, with the release's version put in
 * it). It does not sign anything: scripts/release/sign-feed.mjs does, from a key in the environment. Nothing in the list
 * is a secret, and nothing in it is taken from a download: the hashes are the ones the build made.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

import { FEED_FORMAT, parseFeed, type Feed, type FeedArchive, type FeedRelease } from "../../src/updates/feed";
import { diffSurfaces, forForksOf, parseSurface, surfaceText, tablesTouched, type Surface, type SurfaceDiff } from "../../src/updates/surface";
import { compareVersions, isVersion, kindOfStep } from "../../src/updates/version";

export const TARGETS: Record<string, string> = { "linux-x64": "tar.gz", "linux-arm64": "tar.gz", "macos-arm64": "tar.gz", "macos-x64": "tar.gz", "windows-x64": "zip" };

const sha256 = (bytes: Uint8Array | string): string => createHash("sha256").update(bytes).digest("hex");

/** { file name: sha256 } from the text of a SHA256SUMS. */
export function sumsOf(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^([0-9a-fA-F]{64}) [ *](.+)$/.exec(line.trim());
    if (m) out.set(m[2], m[1].toLowerCase());
  }
  return out;
}

/** The archives of `version` found in `dir`, each with the sha256 SHA256SUMS gives for it (checked against the file itself) and its size. */
export function archivesIn(dir: string, version: string): Record<string, { name: string; sha256: string; bytes: number }> {
  const sumsFile = path.join(dir, "SHA256SUMS");
  if (!existsSync(sumsFile)) throw new Error(`${dir} has no SHA256SUMS: the hashes in the list come from the build that made the archives`);
  const sums = sumsOf(readFileSync(sumsFile, "utf8"));
  const found: Record<string, { name: string; sha256: string; bytes: number }> = {};
  for (const [target, ext] of Object.entries(TARGETS)) {
    const name = `teiresias-${version}-${target}.${ext}`;
    if (!readdirSync(dir).includes(name)) continue;
    const listed = sums.get(name);
    if (!listed) throw new Error(`${name} is in ${dir} but SHA256SUMS does not list it`);
    const actual = sha256(readFileSync(path.join(dir, name)));
    if (actual !== listed) throw new Error(`${name} is not the file SHA256SUMS describes (its sha256 is ${actual.slice(0, 12)}..., the sums say ${listed.slice(0, 12)}...)`);
    found[target] = { name, sha256: listed, bytes: statSync(path.join(dir, name)).size };
  }
  if (Object.keys(found).length === 0) throw new Error(`no archive of ${version} (teiresias-${version}-<system>.tar.gz or .zip) is in ${dir}`);
  return found;
}

/** A few words for what the new migrations do, from what they touch ("a new index on observations"). */
export function migrationWords(diff: SurfaceDiff | null): string {
  if (!diff || diff.migrations.added.length === 0) return "";
  const parts: string[] = [];
  const seen = new Set<string>();
  const say = (text: string): void => {
    if (!seen.has(text)) {
      seen.add(text);
      parts.push(text);
    }
  };
  for (const m of diff.migrations.added) {
    for (const [table, kinds] of Object.entries(m.touches)) {
      for (const kind of kinds) {
        if (kind === "create-table") say(`a new table, ${table}`);
        else if (kind === "alter-table") say(`a change to ${table}`);
        else if (kind === "create-index") say(`a new index on ${table}`);
        else if (kind === "trigger") say(`a trigger on ${table}`);
        else if (kind === "drop-table") say(`${table} removed`);
        else if (kind === "data") say(`rows in ${table}`);
      }
    }
  }
  if (parts.length === 0) return tablesTouched(diff.migrations.added).length === 0 ? "" : "changes to the tables";
  return parts.length > 3 ? `${parts.slice(0, 3).join("; ")}; and ${parts.length - 3} more` : parts.join("; ");
}

export interface FeedInput {
  version: string;
  /** YYYY-MM-DD. */
  date: string;
  /** Short lines. */
  notes: string[];
  notesUrl: string;
  archives: Record<string, { name: string; sha256: string; bytes: number }>;
  /** Where archives and the surface will be served from (https, with or without the trailing slash); without it the list names them by file name, next to itself. */
  baseUrl?: string;
  /** This release's surface.json. */
  surface: Buffer | string;
  /** The release before it: its surface (for the "For forks" part), and the list that was published. */
  previousSurface?: Buffer | string;
  previousFeed?: Buffer | string;
  /** When the list is made (an ISO time; now when not given). It is signed with the list: a later look refuses a list made earlier than one it accepted. */
  issued?: string;
  /** Words for the database changes, when the ones made from what they touch are not the ones to say. */
  migrationsSummary?: string;
}

export interface FeedOutput {
  releasesJson: string;
  surfaceName: string;
  surfaceJson: string;
  release: FeedRelease;
}

export function buildFeed(input: FeedInput): FeedOutput {
  if (!isVersion(input.version)) throw new Error(`"${input.version}" is not a version`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new Error(`"${input.date}" is not a date (YYYY-MM-DD)`);
  if (input.notes.length === 0) throw new Error("a release needs at least one note: say what it brings");
  const url = (name: string): string => (input.baseUrl ? `${input.baseUrl.replace(/\/+$/, "")}/${name}` : name);

  // This release's surface carries the release's version (a build of 3.2.0-rc.1 whose constant still says 3.2.0).
  const surface: Surface = { ...parseSurface(Buffer.from(input.surface)), version: input.version };
  const surfaceJson = surfaceText(surface);
  const surfaceName = `surface-${input.version}.json`;

  const previousFeed: Feed | null = input.previousFeed === undefined ? null : parseFeed(Buffer.from(input.previousFeed));
  const earlier = (previousFeed?.releases ?? []).filter((r) => r.version !== input.version);
  const before = earlier.filter((r) => compareVersions(r.version, input.version) < 0).sort((a, b) => compareVersions(b.version, a.version))[0] ?? null;

  const diff = input.previousSurface === undefined ? null : diffSurfaces(parseSurface(Buffer.from(input.previousSurface)), surface);
  const archives: Record<string, FeedArchive> = {};
  for (const [target, a] of Object.entries(input.archives)) archives[target] = { name: a.name, url: url(a.name), sha256: a.sha256, bytes: a.bytes };
  const changes = diff?.migrations.added.length ?? 0;
  const release: FeedRelease = {
    version: input.version,
    date: input.date,
    kind: kindOfStep(before?.version ?? (diff ? diff.from : null), input.version),
    notes: input.notes,
    notesUrl: /^https:\/\//.test(input.notesUrl) ? input.notesUrl : url(input.notesUrl),
    forForks: diff === null && before !== null
      ? { summary: "What changes for forks was not worked out for this release: the surface of the release before it was not given.", items: [] }
      : forForksOf(diff),
    migrations: { count: changes, summary: input.migrationsSummary ?? migrationWords(diff) },
    surface: { url: url(surfaceName), sha256: sha256(surfaceJson), bytes: Buffer.byteLength(surfaceJson) },
    archives,
  };
  const releases = [release, ...earlier].sort((a, b) => compareVersions(b.version, a.version));
  const issued = input.issued ?? new Date().toISOString();
  if (Number.isNaN(Date.parse(issued))) throw new Error(`"${issued}" is not a time`);
  const feed: Feed = { format: FEED_FORMAT, issued: new Date(issued).toISOString(), releases };
  const releasesJson = `${JSON.stringify(feed, null, 2)}\n`;
  // The list that is written is one the program will read: it is read back here, and a list that doesn't read is not written.
  parseFeed(Buffer.from(releasesJson));
  return { releasesJson, surfaceName, surfaceJson, release };
}

function main(argv: string[]): number {
  const value = (name: string): string | undefined => {
    const at = argv.indexOf(`--${name}`);
    return at >= 0 ? argv[at + 1] : undefined;
  };
  const need = ["version", "archives", "surface", "notes", "notes-url", "out"].filter((n) => !value(n));
  if (need.length > 0) {
    console.error(`make-feed: missing ${need.map((n) => `--${n}`).join(", ")}`);
    return 2;
  }
  try {
    const notes = readFileSync(value("notes")!, "utf8")
      .split(/\r?\n/)
      .map((l) => l.replace(/^\s*[-*]\s+/, "").trim())
      .filter(Boolean);
    const previousSurface = value("previous-surface");
    const previousFeed = value("previous-feed");
    const out = buildFeed({
      version: value("version")!,
      date: value("date") ?? new Date().toISOString().slice(0, 10),
      notes,
      notesUrl: value("notes-url")!,
      archives: archivesIn(path.resolve(value("archives")!), value("version")!),
      baseUrl: value("base-url"),
      surface: readFileSync(value("surface")!),
      previousSurface: previousSurface ? readFileSync(previousSurface) : undefined,
      previousFeed: previousFeed && existsSync(previousFeed) ? readFileSync(previousFeed) : undefined,
      migrationsSummary: value("migrations-summary"),
      issued: value("issued"),
    });
    const dir = path.resolve(value("out")!);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "releases.json"), out.releasesJson);
    writeFileSync(path.join(dir, out.surfaceName), out.surfaceJson);
    console.log(`wrote releases.json (${JSON.parse(out.releasesJson).releases.length} release(s), newest ${out.release.version}) and ${out.surfaceName}`);
    return 0;
  } catch (error) {
    console.error(`make-feed: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));
