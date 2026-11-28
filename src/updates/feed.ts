/**
 * The list of releases (releases.json) and the check that makes it believable.
 *
 * The list is newest first and carries, per release, what a house needs to decide and, later, to update: the notes,
 * what changes for a fork, how many database changes there are, and an archive per kind of computer with its sha256.
 * `releases.json.sig` is an Ed25519 signature over the exact bytes of the list, made with the release key and checked
 * here with Node's own crypto against public keys built into the running version (keys.ts). An unsigned, wrongly signed
 * or unreadable list is refused with a sentence and is never taken for "up to date".
 *
 * Nothing here reads the network or the disk: the bytes are given. (fetch.ts gets them.)
 */
import { createPublicKey, verify, type KeyObject } from "node:crypto";

import type { TrustedKey } from "./keys";
import { compareVersions, isPrerelease, isVersion, type UpdateKind } from "./version";

export const FEED_FORMAT = 1;
export const KINDS: readonly UpdateKind[] = ["patch", "minor", "major"];

export interface FeedArchive {
  name: string;
  url: string;
  sha256: string;
  bytes: number;
}

export interface FeedRelease {
  version: string;
  /** The day it came out, YYYY-MM-DD. */
  date: string;
  kind: UpdateKind;
  /** Short lines, as the dashboard and the terminal show them. */
  notes: string[];
  notesUrl: string;
  /** What changes in the surface a fork leans on (see surface.ts), in a sentence and the items behind it. */
  forForks: { summary: string; items: string[] };
  /** The database changes this release brings, per mind: how many and a few words. */
  migrations: { count: number; summary: string };
  /** The release's surface.json: what upstream promises to keep stable, listed with its hash so a copy is checked. */
  surface: { url: string; sha256: string; bytes: number };
  /** One archive per kind of computer ("linux-x64", "windows-x64" ...). */
  archives: Record<string, FeedArchive>;
}

export interface Feed {
  format: typeof FEED_FORMAT;
  /** When this list was made (an ISO time, signed with the rest). A later look refuses a list issued before one it has already accepted: a replayed old list. */
  issued: string;
  releases: FeedRelease[];
}

/** Why a list was not used. The code is for the program; the text is for a person. */
export type FeedErrorCode =
  | "no-host" | "bad-location" | "unreachable" | "timeout" | "http-status" | "redirect" | "too-big" | "folder-unreadable"
  | "unsigned" | "bad-signature" | "no-keys" | "malformed" | "too-new" | "empty" | "older-than-seen" | "replayed" | "from-the-future" | "no-build"
  | "surface-missing" | "surface-mismatch" | "surface-unreadable";

export class FeedError extends Error {
  constructor(readonly code: FeedErrorCode, message: string) {
    super(message);
    this.name = "FeedError";
  }
}

// ─── The signature ──────────────────────────────────────────────────────────────

/** The DER prefix of an Ed25519 public key (SubjectPublicKeyInfo) in front of its 32 bytes. */
const SPKI_ED25519 = Buffer.from("302a300506032b6570032100", "hex");

/** A key object for a trusted key, or null when what is written in the source is not an Ed25519 public key. */
export function keyObjectOf(key: TrustedKey): KeyObject | null {
  try {
    const raw = Buffer.from(key.publicKey, "base64");
    if (raw.length !== 32) return null;
    return createPublicKey({ key: Buffer.concat([SPKI_ED25519, raw]), format: "der", type: "spki" });
  } catch {
    return null;
  }
}

/**
 * Whether `signature` (the text of releases.json.sig: base64 of the 64-byte signature, a trailing newline allowed) is
 * a signature of exactly `bytes` by one of `keys`. Returns the id of the key that made it. Throws FeedError.
 */
export function verifyFeed(bytes: Uint8Array, signature: string, keys: readonly TrustedKey[]): string {
  const usable = keys.map((key) => ({ key, object: keyObjectOf(key) })).filter((k): k is { key: TrustedKey; object: KeyObject } => k.object !== null);
  if (usable.length === 0) {
    throw new FeedError("no-keys", "This version of Teiresias was built without a release key, so it cannot tell a real list of releases from a forged one. The list was not used.");
  }
  const text = signature.trim();
  const sig = /^[A-Za-z0-9+/]+={0,2}$/.test(text) ? Buffer.from(text, "base64") : Buffer.alloc(0);
  if (sig.length !== 64) {
    throw new FeedError("bad-signature", "The signature that came with the list of releases is not a signature, so the list was not used.");
  }
  for (const { key, object } of usable) {
    let good = false;
    try {
      good = verify(null, bytes, object, sig);
    } catch {
      good = false;
    }
    if (good) return key.id;
  }
  throw new FeedError("bad-signature", "The list of releases is not signed by a key this version trusts, so it was not used. Nothing was changed.");
}

// ─── Reading the list ───────────────────────────────────────────────────────────

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const isText = (v: unknown, max = 2000): v is string => typeof v === "string" && v.trim() !== "" && v.length <= max;
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/**
 * An address in the list: an https:// address, or a path relative to the list (no folder above it, no scheme, no
 * backslash). Never http, file or anything else.
 */
export function isListedAddress(v: unknown): v is string {
  if (!isText(v, 1000)) return false;
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(v)) {
    try {
      const url = new URL(v);
      return url.protocol === "https:" && url.username === "" && url.password === "";
    } catch {
      return false;
    }
  }
  // eslint-disable-next-line no-control-regex
  return !v.startsWith("/") && !v.includes("\\") && !v.split("/").includes("..") && !/[\u0000-\u001f]/.test(v);
}

const SHA256 = /^[0-9a-f]{64}$/;

function bad(what: string): never {
  throw new FeedError("malformed", `The list of releases is not in a shape this version understands (${what}), so it was not used.`);
}

function archiveOf(v: unknown, where: string): FeedArchive {
  if (!isObject(v) || !isText(v.name, 200) || !isListedAddress(v.url) || typeof v.sha256 !== "string" || !SHA256.test(v.sha256) || !isCount(v.bytes)) bad(where);
  return { name: v.name as string, url: v.url as string, sha256: v.sha256 as string, bytes: v.bytes as number };
}

function releaseOf(v: unknown, index: number): FeedRelease {
  const at = `release ${index + 1}`;
  if (!isObject(v)) bad(at);
  if (typeof v.version !== "string" || !isVersion(v.version)) bad(`${at} has no version`);
  if (typeof v.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v.date)) bad(`${at} has no date`);
  if (!KINDS.includes(v.kind as UpdateKind)) bad(`${at} has no kind`);
  if (!Array.isArray(v.notes) || v.notes.length > 30 || !v.notes.every((n) => isText(n, 400))) bad(`${at} has no notes`);
  if (!isListedAddress(v.notesUrl)) bad(`${at} has no notes address`);
  const f = v.forForks;
  if (!isObject(f) || !isText(f.summary, 600) || !Array.isArray(f.items) || f.items.length > 200 || !f.items.every((n) => isText(n, 400))) bad(`${at} has no word for forks`);
  const m = v.migrations;
  if (!isObject(m) || !isCount(m.count) || typeof m.summary !== "string" || m.summary.length > 400) bad(`${at} has no database changes`);
  const s = v.surface;
  if (!isObject(s) || !isListedAddress(s.url) || typeof s.sha256 !== "string" || !SHA256.test(s.sha256) || !isCount(s.bytes)) bad(`${at} has no surface`);
  if (!isObject(v.archives)) bad(`${at} has no archives`);
  const archives: Record<string, FeedArchive> = {};
  for (const [platform, archive] of Object.entries(v.archives)) {
    if (!/^[a-z0-9]+-[a-z0-9]+$/.test(platform)) bad(`${at} names the computer "${platform.slice(0, 40)}"`);
    archives[platform] = archiveOf(archive, `${at}, ${platform}`);
  }
  return {
    version: v.version as string,
    date: v.date as string,
    kind: v.kind as UpdateKind,
    notes: (v.notes as string[]).map((n) => n.trim()),
    notesUrl: v.notesUrl as string,
    forForks: { summary: (f.summary as string).trim(), items: (f.items as string[]).map((n) => n.trim()) },
    migrations: { count: m.count as number, summary: (m.summary as string).trim() },
    surface: { url: s.url as string, sha256: s.sha256 as string, bytes: s.bytes as number },
    archives,
  };
}

/** The list in `bytes`. Throws FeedError: "malformed" for anything that is not a list this version reads, "too-new" for a later format, "empty" for no releases. */
export function parseFeed(bytes: Uint8Array): Feed {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(bytes).toString("utf8"));
  } catch {
    return bad("it is not JSON");
  }
  if (!isObject(parsed)) return bad("it is not a list");
  if (typeof parsed.format !== "number") return bad("it has no format");
  if (parsed.format > FEED_FORMAT) {
    throw new FeedError("too-new", "The list of releases is in a newer format than this version reads. Nothing is wrong: this version can't tell whether there is an update. Update by hand once (see docs/updates.md).");
  }
  if (parsed.format !== FEED_FORMAT) return bad("its format is not known");
  if (typeof parsed.issued !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(parsed.issued) || Number.isNaN(Date.parse(parsed.issued))) return bad("it does not say when it was made");
  if (!Array.isArray(parsed.releases)) return bad("it has no releases");
  if (parsed.releases.length === 0) throw new FeedError("empty", "The list of releases is empty, so it says nothing about what is newest. It was not used.");
  const releases = parsed.releases.map(releaseOf);
  const seen = new Set<string>();
  for (const r of releases) {
    if (seen.has(r.version)) bad(`${r.version} is listed twice`);
    seen.add(r.version);
  }
  return { format: FEED_FORMAT, issued: new Date(parsed.issued).toISOString(), releases };
}

/** How far ahead of this computer's clock a list may say it was made before it is not believed (clocks differ; a day is plenty). */
export const ISSUED_SLACK_MS = 24 * 60 * 60_000;

/**
 * Whether a list's `issued` can be believed: not far ahead of the clock, and, for the usual list (not one named by hand), not earlier
 * than the newest one already accepted (a replayed old list). Throws FeedError; returns the time to remember.
 */
export function checkIssued(feed: Feed, o: { nowMs: number; floor: string | null; byHand: boolean }): string {
  const issued = Date.parse(feed.issued);
  if (issued > o.nowMs + ISSUED_SLACK_MS) {
    throw new FeedError("from-the-future", `The list of releases says it was made on ${feed.issued.slice(0, 10)}, which is later than this computer's clock allows, so it was not used. Check the date and time on this computer.`);
  }
  if (!o.byHand && o.floor !== null && issued < Date.parse(o.floor)) {
    throw new FeedError("replayed", `The list of releases was made on ${feed.issued.slice(0, 10)}, earlier than one already seen (${o.floor.slice(0, 10)}). An old copy may have been put in its place, so it was not used.`);
  }
  return feed.issued;
}

// ─── Deciding ───────────────────────────────────────────────────────────────────

export interface Decision {
  /** The house runs a version newer than anything it may be offered: a candidate not yet listed, or a checkout ahead of the newest release. A quiet state, not a failure. */
  ahead: boolean;
  /** The highest release in the list, not counting pre-releases (null when it lists only pre-releases): what the next look must not go below. */
  newestListed: string | null;
  /** The newest release this house may be offered that is newer than the one running; null when it is up to date. */
  release: FeedRelease | null;
  /** That release's archive for this computer (null for a source checkout, which is not updated from an archive). */
  archive: FeedArchive | null;
}

export interface DecideOptions {
  running: string;
  /** "linux-x64" ... */
  platform: string;
  /** A source checkout is updated with git: no archive is needed. */
  source: boolean;
  /** Pre-releases are offered (the house is on one, or the feed was named by hand). */
  allowPre: boolean;
  /** The highest release (not a pre-release) an earlier look saw in the usual list, so a copy of an older list can't be passed off as news. Null for a list named by hand, which neither raises the floor nor is held to it. */
  newestSeen: string | null;
}

export function newestOf(releases: readonly FeedRelease[]): FeedRelease {
  return releases.reduce((a, b) => (compareVersions(b.version, a.version) > 0 ? b : a));
}

/** What the list says to this house. Throws FeedError when the list can't be used as news. */
export function decide(feed: Feed, o: DecideOptions): Decision {
  const stable = feed.releases.filter((r) => !isPrerelease(r.version));
  const newestListed = stable.length > 0 ? newestOf(stable).version : null;
  if (o.newestSeen !== null && newestListed !== null && compareVersions(newestListed, o.newestSeen) < 0) {
    throw new FeedError("older-than-seen", `The list of releases says the newest is ${newestListed}, but an earlier look saw ${o.newestSeen}. An older copy of the list may have been put in its place, so it was not used.`);
  }
  const eligible = feed.releases.filter((r) => o.allowPre || !isPrerelease(r.version));
  if (eligible.length === 0) return { ahead: false, newestListed, release: null, archive: null };
  const best = newestOf(eligible);
  const against = compareVersions(best.version, o.running);
  if (against < 0) return { ahead: true, newestListed, release: null, archive: null };
  if (against === 0) return { ahead: false, newestListed, release: null, archive: null };
  if (o.source) return { ahead: false, newestListed, release: best, archive: null };
  const archive = best.archives[o.platform];
  if (!archive) {
    throw new FeedError("no-build", `${best.version} is out, but the list has no build of it for this computer (${o.platform}).`);
  }
  return { ahead: false, newestListed, release: best, archive };
}
