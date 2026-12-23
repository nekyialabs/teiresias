// The release tooling that makes the list of releases and signs it: the key pair, the signature (from a key in the
// environment, never on a command line), the list built from the release's own data, and the whole chain end to end:
// what the tooling writes is what a running Teiresias believes. Every key is a throwaway.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

// @ts-expect-error plain JavaScript modules without type declarations
import { insideRepository, newKeyPair } from "../scripts/release/keygen.mjs";
// @ts-expect-error plain JavaScript modules without type declarations
import { KEY_VARIABLE, privateKeyOf, publicOf, signFeed } from "../scripts/release/sign-feed.mjs";
import { archivesIn, buildFeed, migrationWords, sumsOf } from "../scripts/release/make-feed";
import { FeedError, parseFeed, verifyFeed } from "../src/updates/feed";
import { runCompat, targetSurface } from "../src/updates/compat";
import { parseLocation } from "../src/updates/fetch";
import { diffSurfaces, parseSurface, surfaceText, type Surface } from "../src/updates/surface";
import { Updates } from "../src/updates/updates";
import { APP_VERSION } from "../src/shared/constants";

const roots: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "updates-release-"));
  roots.push(dir);
  return dir;
};
after(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

const script = (name: string): string => path.resolve("scripts/release", name);
function node(file: string, args: string[], env: Record<string, string> = {}): { status: number | null; out: string; err: string } {
  const r = spawnSync(process.execPath, [file, ...args], { encoding: "utf8", windowsHide: true, env: { ...process.env, TEIRESIAS_RELEASE_SIGNING_KEY: "", ...env } });
  return { status: r.status, out: r.stdout, err: r.stderr };
}
const sha = (b: Uint8Array | string): string => createHash("sha256").update(b).digest("hex");

// ─── The key pair ───────────────────────────────────────────────────────────────

test("keygen: a new pair is an Ed25519 seed and its 32-byte public half, and no two are the same", () => {
  const a = newKeyPair();
  const b = newKeyPair();
  assert.equal(Buffer.from(a.seed, "base64").length, 32);
  assert.equal(Buffer.from(a.publicKey, "base64").length, 32);
  assert.notEqual(a.seed, b.seed);
  assert.equal(publicOf(privateKeyOf(a.seed)), a.publicKey, "the public half is the seed's");
});

test("keygen: writes the private key outside the repository only, with the line to paste, and never twice", () => {
  assert.equal(insideRepository(path.resolve("scripts")), true);
  assert.equal(insideRepository(path.resolve(".")), true);
  assert.equal(insideRepository(os.tmpdir()), false);
  const refused = node(script("keygen.mjs"), ["--out", path.resolve("scratch-keys")]);
  assert.equal(refused.status, 1);
  assert.match(refused.err, /inside the repository/);
  assert.equal(existsSync(path.resolve("scratch-keys")), false, "nothing was written there");
  assert.equal(node(script("keygen.mjs"), []).status, 2);

  const out = path.join(scratch(), "keys");
  const ok = node(script("keygen.mjs"), ["--out", out, "--id", "test-a"]);
  assert.equal(ok.status, 0, ok.err);
  const seed = readFileSync(path.join(out, "release-signing-key.txt"), "utf8").trim();
  const pub = readFileSync(path.join(out, "release-signing-key.pub"), "utf8").trim();
  assert.ok(privateKeyOf(seed) && publicOf(privateKeyOf(seed)) === pub);
  assert.ok(!ok.out.includes(seed), "the private key is not printed");
  assert.match(ok.out, new RegExp(`\\{ id: "test-a", publicKey: "${pub.replace(/[+/=]/g, "\\$&")}" \\},`));
  if (process.platform !== "win32") assert.equal(statSync(path.join(out, "release-signing-key.txt")).mode & 0o077, 0, "private to its owner");
  const again = node(script("keygen.mjs"), ["--out", out]);
  assert.equal(again.status, 1);
  assert.match(again.err, /already there; it was not replaced/);
  assert.equal(readFileSync(path.join(out, "release-signing-key.txt"), "utf8").trim(), seed);
});

// ─── Signing ────────────────────────────────────────────────────────────────────

test("sign: a signature a running Teiresias believes; the key only ever from the environment", () => {
  const pair = newKeyPair();
  const bytes = Buffer.from('{"format":1,"releases":[]}\n');
  const { signature, fingerprint } = signFeed(bytes, pair.seed);
  assert.equal(verifyFeed(bytes, signature, [{ id: "t", publicKey: pair.publicKey }]), "t");
  assert.match(fingerprint, /^[0-9a-f]{16}$/);
  assert.ok(!signature.includes(pair.seed));

  const dir = scratch();
  const file = path.join(dir, "releases.json");
  writeFileSync(file, bytes);
  const r = node(script("sign-feed.mjs"), [file], { [KEY_VARIABLE]: pair.seed });
  assert.equal(r.status, 0, r.err);
  assert.ok(!r.out.includes(pair.seed) && !r.err.includes(pair.seed), "the key is not printed");
  assert.equal(verifyFeed(bytes, readFileSync(`${file}.sig`, "utf8"), [{ id: "t", publicKey: pair.publicKey }]), "t");
  // a key on the command line is not a key: it is read as a file name and nothing is signed with it
  rmSync(`${file}.sig`);
  const viaArgv = node(script("sign-feed.mjs"), [file, pair.seed]);
  assert.equal(viaArgv.status, 1);
  assert.match(viaArgv.err, /no signing key/);
  assert.equal(existsSync(`${file}.sig`), false);
});

test("sign: with no key it stops and says 'no signing key'; a wrong key or a different public key signs nothing", () => {
  const dir = scratch();
  const file = path.join(dir, "releases.json");
  writeFileSync(file, "{}\n");
  const none = node(script("sign-feed.mjs"), [file]);
  assert.equal(none.status, 1);
  assert.match(none.err, /^sign-feed: no signing key: set TEIRESIAS_RELEASE_SIGNING_KEY/);
  assert.equal(existsSync(`${file}.sig`), false);
  const junk = node(script("sign-feed.mjs"), [file], { [KEY_VARIABLE]: "not a key" });
  assert.equal(junk.status, 1);
  assert.match(junk.err, /is not a key/);
  const a = newKeyPair();
  const b = newKeyPair();
  const other = node(script("sign-feed.mjs"), [file, "--public", b.publicKey], { [KEY_VARIABLE]: a.seed });
  assert.equal(other.status, 1);
  assert.match(other.err, /not the one named with --public/);
  assert.equal(node(script("sign-feed.mjs"), []).status, 2);
  assert.throws(() => signFeed(Buffer.from("x"), ""), /no signing key/);
  assert.throws(() => signFeed(Buffer.from("x"), "   "), /no signing key/);
});

// ─── Making the list ────────────────────────────────────────────────────────────

const surface = (version: string, over: Partial<Surface> = {}): Surface => ({
  format: 1,
  version,
  tools: { mind_write: { schema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } } },
  routes: { "GET /api/search": { auth: "mind" } },
  settings: { env: ["MIND_NAME"], switches: { links: { default: "off" } } },
  migrations: [{ id: "0001_baseline", sha256: "a", touches: { observations: ["create-table"] } }],
  ...over,
});

/** Fake archives (just bytes) and the SHA256SUMS the build would have written for them. */
function archives(dir: string, version: string, targets: string[] = ["linux-x64", "windows-x64"]): void {
  mkdirSync(dir, { recursive: true });
  const lines: string[] = [];
  for (const target of targets) {
    const name = `teiresias-${version}-${target}.${target.startsWith("windows") ? "zip" : "tar.gz"}`;
    const bytes = Buffer.from(`archive of ${name}`);
    writeFileSync(path.join(dir, name), bytes);
    lines.push(`${sha(bytes)}  ${name}`);
  }
  writeFileSync(path.join(dir, "SHA256SUMS"), `${lines.join("\n")}\n`);
}

test("the archives: their hashes are the build's, checked against the files, and nothing is guessed", () => {
  const dir = scratch();
  archives(dir, "3.2.0");
  const found = archivesIn(dir, "3.2.0");
  assert.deepEqual(Object.keys(found), ["linux-x64", "windows-x64"]);
  assert.equal(found["linux-x64"].bytes, Buffer.byteLength("archive of teiresias-3.2.0-linux-x64.tar.gz"));
  assert.equal(found["windows-x64"].sha256, sums(dir, "teiresias-3.2.0-windows-x64.zip"));
  // an archive that is not the file the sums describe
  writeFileSync(path.join(dir, "teiresias-3.2.0-linux-x64.tar.gz"), "swapped");
  assert.throws(() => archivesIn(dir, "3.2.0"), /not the file SHA256SUMS describes/);
  // no sums, an archive the sums don't list, none at all
  rmSync(path.join(dir, "SHA256SUMS"));
  assert.throws(() => archivesIn(dir, "3.2.0"), /no SHA256SUMS/);
  const other = scratch();
  archives(other, "3.2.0");
  writeFileSync(path.join(other, "SHA256SUMS"), "");
  assert.throws(() => archivesIn(other, "3.2.0"), /does not list it/);
  assert.throws(() => archivesIn(other, "9.9.9"), /no archive of 9\.9\.9/);
  assert.equal(sumsOf(`${"a".repeat(64)}  x.tar.gz\n${"b".repeat(64)} *y.zip\njunk\n`).size, 2);
});

function sums(dir: string, name: string): string {
  return sumsOf(readFileSync(path.join(dir, "SHA256SUMS"), "utf8")).get(name)!;
}

const input = (dir: string, version: string, over: Record<string, unknown> = {}) => ({
  version,
  date: "2026-11-01",
  notes: ["Search answers faster on minds with many memories", "Fix: a thread resolved twice keeps its first resolution"],
  notesUrl: `notes/${version}.html`,
  archives: archivesIn(dir, version),
  surface: surfaceText(surface(version)),
  ...over,
});

test("a list: the release's own data, the surface stamped with its version and listed with its hash, every field the program reads", () => {
  const dir = scratch();
  archives(dir, "3.2.0");
  const out = buildFeed(input(dir, "3.2.0", { surface: surfaceText(surface("3.1.0")), baseUrl: "https://releases.example.org/teiresias/" }));
  const feed = parseFeed(Buffer.from(out.releasesJson));
  const r = feed.releases[0];
  assert.equal(r.version, "3.2.0");
  assert.equal(r.archives["linux-x64"].url, "https://releases.example.org/teiresias/teiresias-3.2.0-linux-x64.tar.gz");
  assert.equal(r.surface.url, "https://releases.example.org/teiresias/surface-3.2.0.json");
  assert.equal(r.surface.sha256, sha(out.surfaceJson));
  assert.equal(parseSurface(Buffer.from(out.surfaceJson)).version, "3.2.0", "the file the list names says it is the release's");
  assert.equal(r.notesUrl, "https://releases.example.org/teiresias/notes/3.2.0.html");
  assert.equal(r.forForks.summary, "This is the first release in this list, so there is nothing to compare it with.");
  assert.equal(r.kind, "minor");
  // with no base address the list names its files by name, to be found beside it
  const local = buildFeed(input(dir, "3.2.0"));
  assert.equal(local.release.archives["windows-x64"].url, "teiresias-3.2.0-windows-x64.zip");
});

test("a list: newest first, the earlier ones kept, a release made again replaces itself, and 'for forks' is the difference", () => {
  const first = scratch();
  archives(first, "3.1.0");
  const one = buildFeed(input(first, "3.1.0", { surface: surfaceText(surface("3.1.0")) }));
  const second = scratch();
  archives(second, "3.2.0");
  const changed = surface("3.2.0", {
    tools: {},
    routes: { "GET /api/search": { auth: "mind" }, "GET /api/new": { auth: "mind" } },
    migrations: [
      { id: "0001_baseline", sha256: "a", touches: { observations: ["create-table"] } },
      { id: "0005_search_index", sha256: "b", touches: { observations: ["create-index"] } },
    ],
  });
  const two = buildFeed(input(second, "3.2.0", {
    surface: surfaceText(changed),
    previousSurface: surfaceText(surface("3.1.0")),
    previousFeed: one.releasesJson,
  }));
  const feed = parseFeed(Buffer.from(two.releasesJson));
  assert.deepEqual(feed.releases.map((r) => r.version), ["3.2.0", "3.1.0"]);
  assert.equal(feed.releases[0].forForks.summary, "1 thing a house layer may rely on changed: Tool mind_write is gone.");
  assert.deepEqual(feed.releases[0].forForks.items, ["Tool mind_write is gone", "Added: 1 route", "1 database change, touching observations"]);
  assert.deepEqual(feed.releases[0].migrations, { count: 1, summary: "a new index on observations" });
  assert.equal(feed.releases[0].kind, "minor");
  // the same release again does not appear twice
  const again = buildFeed(input(second, "3.2.0", { previousFeed: two.releasesJson, previousSurface: surfaceText(surface("3.1.0")) }));
  assert.deepEqual(parseFeed(Buffer.from(again.releasesJson)).releases.map((r) => r.version), ["3.2.0", "3.1.0"]);
  // a release that follows another without the other's surface says it was not worked out, rather than that nothing changed
  const unknown = buildFeed(input(second, "3.2.0", { previousFeed: one.releasesJson }));
  assert.match(unknown.release.forForks.summary, /was not worked out/);
  // a patch and a major, from the release before
  const patchDir = scratch();
  archives(patchDir, "3.1.1");
  assert.equal(buildFeed(input(patchDir, "3.1.1", { previousFeed: one.releasesJson })).release.kind, "patch");
  const majorDir = scratch();
  archives(majorDir, "4.0.0");
  assert.equal(buildFeed(input(majorDir, "4.0.0", { previousFeed: one.releasesJson })).release.kind, "major");
});

test("a list: what is not a release is refused before anything is written", () => {
  const dir = scratch();
  archives(dir, "3.2.0");
  assert.throws(() => buildFeed({ ...input(dir, "3.2.0"), version: "three" }), /not a version/);
  assert.throws(() => buildFeed(input(dir, "3.2.0", { date: "yesterday" })), /not a date/);
  assert.throws(() => buildFeed(input(dir, "3.2.0", { notes: [] })), /at least one note/);
  assert.throws(() => buildFeed(input(dir, "3.2.0", { surface: "{}" })), /not in a shape|missing a part|surface/i);
});

test("the words for a release's database changes come from what its migrations touch", () => {
  const d = (added: Array<{ id: string; touches: Record<string, string[]> }>) => ({ ...diffSurfaces(surface("1.0.0"), surface("1.1.0")), migrations: { added, removed: [], editedInPlace: [] } });
  assert.equal(migrationWords(null), "");
  assert.equal(migrationWords(d([])), "");
  assert.equal(migrationWords(d([{ id: "0005_x", touches: { observations: ["create-index"] } }])), "a new index on observations");
  assert.equal(migrationWords(d([{ id: "0005_x", touches: { a: ["create-table"], b: ["alter-table", "trigger"] } }])), "a new table, a; a change to b; a trigger on b");
  assert.match(migrationWords(d([{ id: "0005_x", touches: { a: ["create-table"], b: ["create-table"], c: ["create-table"], d: ["create-table"] } }])), /; and 1 more$/);
});

// ─── All of it, end to end ──────────────────────────────────────────────────────

test("end to end: the tooling's list, signed, is believed by a running Teiresias, its surface is checked, and compat compares", async () => {
  const pair = newKeyPair();
  const trusted = { id: "t", publicKey: pair.publicKey };
  const [major, minor] = APP_VERSION.split(".").map(Number);
  const NEXT = `${major}.${minor + 1}.0`;
  const root = scratch();
  const releaseDir = path.join(root, "release");
  archives(releaseDir, NEXT, ["linux-x64", "windows-x64"]);
  const running = surface(APP_VERSION);
  const target = surface(NEXT, { tools: { mind_write: { schema: { type: "object", properties: { text: { type: "string" }, tag: { type: "string" } }, required: ["text"] } } } });
  const out = buildFeed(input(releaseDir, NEXT, { surface: surfaceText(target), previousSurface: surfaceText(running) }));
  const published = path.join(root, "published");
  mkdirSync(published);
  writeFileSync(path.join(published, "releases.json"), out.releasesJson);
  writeFileSync(path.join(published, out.surfaceName), out.surfaceJson);
  assert.equal(node(script("sign-feed.mjs"), [path.join(published, "releases.json")], { [KEY_VARIABLE]: pair.seed }).status, 0);

  // The app: its own surface and the marker of an installed release.
  const app = path.join(root, "app");
  mkdirSync(app);
  writeFileSync(path.join(app, "surface.json"), surfaceText(running));
  writeFileSync(path.join(app, "release.json"), "{}");
  const updates = new Updates({ dir: null, version: APP_VERSION, appRoot: app, env: { TEIRESIAS_RELEASES: published }, keys: [trusted], platform: "linux-x64" });
  const view = await updates.look();
  assert.equal(view.status, "waiting");
  assert.equal(view.release?.version, NEXT);
  assert.equal(view.release?.forForks.summary, "1 thing a house layer may rely on changed: Tool mind_write changed: parameter \"tag\" added (optional).");
  assert.equal(view.canUpdate, true);

  // The same list under a key nobody trusts is refused.
  const stranger = new Updates({ dir: null, version: APP_VERSION, appRoot: app, env: { TEIRESIAS_RELEASES: published }, keys: [{ id: "x", publicKey: newKeyPair().publicKey }], platform: "linux-x64" });
  assert.equal((await stranger.look()).status, "couldnt-look");

  // compat reads the target's surface from beside the list and checks it against the hash in the signed list
  const result = await runCompat({ updates, appRoot: app });
  assert.equal(result.to, NEXT);
  assert.deepEqual(result.diff.tools.changed.map((t) => t.name), ["mind_write"]);
  const { feed, location } = await updates.openFeed();
  assert.equal((await targetSurface(location, feed.releases[0])).version, NEXT);
  writeFileSync(path.join(published, out.surfaceName), surfaceText(surface(NEXT)));
  await assert.rejects(targetSurface(parseLocation(published), feed.releases[0]), (e: unknown) => e instanceof FeedError && e.code === "surface-mismatch");
});

// ─── The list's time, the check with the shipped keys, and the list before this one ──

import { fetchPrevious } from "../scripts/release/previous";
import { verifyFolder } from "../scripts/release/verify-feed";

test("a list is made at a time, now unless it is told otherwise, and it is in the signed bytes", () => {
  const dir = scratch();
  archives(dir, "3.2.0");
  const before = Date.now();
  const made = parseFeed(Buffer.from(buildFeed(input(dir, "3.2.0")).releasesJson));
  assert.ok(Date.parse(made.issued) >= before - 1000 && Date.parse(made.issued) <= Date.now() + 1000);
  assert.equal(parseFeed(Buffer.from(buildFeed(input(dir, "3.2.0", { issued: "2026-11-01T09:00:00+01:00" })).releasesJson)).issued, "2026-11-01T08:00:00.000Z");
  assert.throws(() => buildFeed(input(dir, "3.2.0", { issued: "whenever" })), /not a time/);
});

/** A published folder: the list, its surface, and a signature made with `seed`. */
function published(version: string, seed: string, surfaceOver?: string): string {
  const dir = scratch();
  const releaseDir = path.join(dir, "release");
  archives(releaseDir, version);
  const out = buildFeed(input(releaseDir, version));
  const folder = path.join(dir, "published");
  mkdirSync(folder);
  writeFileSync(path.join(folder, "releases.json"), out.releasesJson);
  writeFileSync(path.join(folder, out.surfaceName), surfaceOver ?? out.surfaceJson);
  writeFileSync(`${path.join(folder, "releases.json")}.sig`, signFeed(Buffer.from(out.releasesJson), seed).signature);
  return folder;
}

test("verify-feed: a list is believed only with a key this source ships; a wrong key or no key fails the release", async () => {
  const pair = newKeyPair();
  const other = newKeyPair();
  const folder = published("3.2.0", pair.seed);
  assert.match(await verifyFolder(folder, [{ id: "ours", publicKey: pair.publicKey }]), /^verify-feed: signed by ours; 1 release\(s\), newest 3\.2\.0, issued /);
  await assert.rejects(verifyFolder(folder, [{ id: "ours", publicKey: other.publicKey }]), (e: unknown) => e instanceof FeedError && e.code === "bad-signature");
  await assert.rejects(verifyFolder(folder, []), (e: unknown) => e instanceof FeedError && e.code === "no-keys");
  // and with the keys this source ships, a list signed by any other key (here a throwaway one) cannot pass: the script exits 1
  const run = spawnSync(process.execPath, [path.resolve("node_modules/tsx/dist/cli.mjs"), script("verify-feed.ts"), folder], { encoding: "utf8", windowsHide: true });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /^verify-feed: /);
  assert.doesNotMatch(run.stderr, /no trusted release key yet/);
  assert.equal(spawnSync(process.execPath, [path.resolve("node_modules/tsx/dist/cli.mjs"), script("verify-feed.ts")], { encoding: "utf8", windowsHide: true }).status, 2);
});

test("the list published before: fetched as a running Teiresias would, believed only if signed by a shipped key and if its surface is the one it names", async () => {
  const pair = newKeyPair();
  const folder = published("3.1.0", pair.seed);
  const out = path.join(scratch(), "previous");
  const keys = [{ id: "ours", publicKey: pair.publicKey }];
  assert.match(await fetchPrevious(folder, out, keys), /^previous: 1 release\(s\), newest 3\.1\.0, signature checked$/);
  assert.equal(parseFeed(readFileSync(path.join(out, "releases.json"))).releases[0].version, "3.1.0");
  assert.equal(parseSurface(readFileSync(path.join(out, "surface.json"))).version, "3.1.0");
  // and it is what make-feed is given: the list carries the earlier release, and 'for forks' is the difference
  const dir = scratch();
  archives(dir, "3.2.0");
  const made = buildFeed(input(dir, "3.2.0", { surface: surfaceText(surface("3.2.0", { tools: {} })), previousFeed: readFileSync(path.join(out, "releases.json")), previousSurface: readFileSync(path.join(out, "surface.json")) }));
  const feed = parseFeed(Buffer.from(made.releasesJson));
  assert.deepEqual(feed.releases.map((r) => r.version), ["3.2.0", "3.1.0"]);
  assert.match(feed.releases[0].forForks.summary, /^1 thing a house layer may rely on changed: Tool mind_write is gone\.$/);
  // not believed: another key, a surface that is not the one the list names
  await assert.rejects(fetchPrevious(folder, path.join(scratch(), "x"), [{ id: "x", publicKey: newKeyPair().publicKey }]), (e: unknown) => e instanceof FeedError && e.code === "bad-signature");
  const swapped = published("3.1.0", pair.seed, surfaceText(surface("3.1.0", { routes: {} })));
  await assert.rejects(fetchPrevious(swapped, path.join(scratch(), "y"), keys), (e: unknown) => e instanceof FeedError && e.code === "surface-mismatch");
  assert.equal(existsSync(path.join(scratch(), "y", "releases.json")), false);
});
