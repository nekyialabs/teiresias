/**
 * The mind registry: the minds this house adds from the dashboard, kept in a file beside the house store.
 *
 *   <data dir>/minds.json   (mode 0600 where the OS has modes)
 *     { "version": 1,
 *       "minds":     [ { slug, name, pronouns, timezone, hue, with, createdAt, status, pausedAt,
 *                        database: { name, role, password },    // the mind's own login, made here
 *                        signingKey, sessionEpoch,
 *                        connectors: [ { id, app, label, hash, hint, createdAt, lastUsedAt, revokedAt } ] } ],
 *       "pausedEnv": { "<SLUG>": "<iso time>" },               // minds configured in the server's settings, paused from here
 *       "envEpochs": { "<SLUG>": <integer> },                   // raised when such a mind is paused: its browser sessions end
 *       "base":      { "hue", "with", "detailedAt", "connectors": [ ... ] },  // what the house keeps for the first mind (below)
 *       "creating":  { "<SLUG>": { "startedAt": "<iso time>" } } } // a mind being made, written before anything is made in Postgres;
 *                                                                // one that outlives its job is a leftover of an interrupted creation
 *
 * Minds configured in the server's settings (TENANT_SLUGS and the base mind) are not in this file: the house runs
 * on its settings, and the registry adds to it. A slug is in one place or the other, never both.
 *
 * The one thing kept here for the first (base) mind is what the settings file has no place for: the colour it was
 * given and who it is with (`base.hue`, `base.with`), when the guide gave it its details (`base.detailedAt`), and
 * its connectors (`base.connectors`), which work beside the keys in the settings file and are made, shown, rotated
 * and revoked as a dashboard-made mind's are, except for one thing: a dashboard-made mind has a `sessionEpoch` that
 * rotating or revoking a connector raises, which ends that mind's browser sessions. The first mind has none, and
 * rotating or revoking one of its connectors does not end any session. That loses nothing: the "I am a mind" door
 * accepts a connector's secret only for a mind made here, so no browser session of the first mind is ever made from
 * a connector. (Its sessions are made from its API key in the settings file, which a connector does not touch.)
 * Its name, pronouns and zone stay in the settings file.
 *
 * The same discipline as the house store (house/store.ts): every write is a temp file and a rename, so a crash
 * leaves the old file or the new one; mode 0600; nothing here is logged; and a file that exists but cannot be
 * understood is an error (RegistryError), never "no minds yet", so a damaged file cannot be written over. The
 * store assumes one server process as the only writer. Reads are cached against the file's size and modified
 * time, so the request path costs one stat, and a change made by hand is seen on the next request.
 *
 * A connector's secret is never stored: only its SHA-256 (hash) and its last four characters (hint). The mind's
 * database password has to be, because the server logs in with it; that is why the file is 0600 and is never
 * returned by any route.
 */
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

import { CONNECTOR_APPS, HUES, SLUG_PATTERN } from "./names";

export type MindStatus = "active" | "paused" | "deleting";

export interface StoredConnector {
  id: string;
  app: string;
  label: string;
  /** SHA-256 hex of the secret; "" once revoked. */
  hash: string;
  /** The last four characters of the secret. */
  hint: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface StoredMind {
  slug: string;
  name: string;
  pronouns: string;
  timezone: string;
  hue: string;
  with: string | null;
  createdAt: string;
  status: MindStatus;
  pausedAt: string | null;
  database: { name: string; role: string; password: string };
  /** Signs this mind's image URLs; stable for as long as the mind is. */
  signingKey: string;
  /** Raised whenever the mind's sign-ins must stop working (a pause, a revoke, a rotation). */
  sessionEpoch: number;
  connectors: StoredConnector[];
}

/** What the house keeps for the first mind, the one the settings file names (see the header). */
export interface BaseMindRecord {
  hue: string | null;
  with: string | null;
  /** When the first-run guide (or an admin) gave it its details; null while it still has the ones init gave it. */
  detailedAt: string | null;
  connectors: StoredConnector[];
}

export const EMPTY_BASE: BaseMindRecord = { hue: null, with: null, detailedAt: null, connectors: [] };

export interface RegistryFile {
  version: 1;
  minds: StoredMind[];
  base: BaseMindRecord;
  pausedEnv: Record<string, string>;
  envEpochs: Record<string, number>;
  creating: Record<string, { startedAt: string }>;
}

export class RegistryError extends Error {}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === "string";
const textOrNull = (v: unknown): v is string | null => v === null || typeof v === "string";

function checkConnector(c: unknown): StoredConnector {
  if (
    !isObject(c) || !text(c.id) || !text(c.app) || !(CONNECTOR_APPS as readonly string[]).includes(c.app) ||
    !text(c.label) || !text(c.hash) || !text(c.hint) || !text(c.createdAt) || !textOrNull(c.lastUsedAt) || !textOrNull(c.revokedAt)
  ) {
    throw new RegistryError("minds.json holds a connector in a shape this version does not understand");
  }
  return {
    id: c.id, app: c.app, label: c.label, hash: c.hash, hint: c.hint, createdAt: c.createdAt,
    lastUsedAt: c.lastUsedAt as string | null, revokedAt: c.revokedAt as string | null,
  };
}

function checkMind(m: unknown): StoredMind {
  if (
    !isObject(m) || !text(m.slug) || !SLUG_PATTERN.test(m.slug) || !text(m.name) || !text(m.pronouns) || !text(m.timezone) ||
    !text(m.hue) || !(HUES as readonly string[]).includes(m.hue) || !textOrNull(m.with) || !text(m.createdAt) ||
    !(m.status === "active" || m.status === "paused" || m.status === "deleting") || !textOrNull(m.pausedAt) ||
    !isObject(m.database) || !text(m.database.name) || !text(m.database.role) || !text(m.database.password) ||
    !text(m.signingKey) || m.signingKey === "" || !Number.isInteger(m.sessionEpoch) || !Array.isArray(m.connectors)
  ) {
    throw new RegistryError("minds.json holds a mind in a shape this version does not understand");
  }
  return {
    slug: m.slug, name: m.name, pronouns: m.pronouns, timezone: m.timezone, hue: m.hue, with: m.with as string | null,
    createdAt: m.createdAt, status: m.status, pausedAt: m.pausedAt as string | null,
    database: { name: m.database.name as string, role: m.database.role as string, password: m.database.password as string },
    signingKey: m.signingKey, sessionEpoch: m.sessionEpoch as number, connectors: m.connectors.map(checkConnector),
  };
}

const EMPTY: RegistryFile = { version: 1, minds: [], base: EMPTY_BASE, pausedEnv: {}, envEpochs: {}, creating: {} };

function checkBase(b: unknown): BaseMindRecord {
  if (b === undefined) return { ...EMPTY_BASE, connectors: [] };
  if (
    !isObject(b) || !textOrNull(b.hue ?? null) || !textOrNull(b.with ?? null) || !textOrNull(b.detailedAt ?? null) ||
    (b.hue != null && !(HUES as readonly string[]).includes(b.hue as string)) || !Array.isArray(b.connectors ?? [])
  ) {
    throw new RegistryError("minds.json holds the first mind's record in a shape this version does not understand");
  }
  return {
    hue: (b.hue ?? null) as string | null,
    with: (b.with ?? null) as string | null,
    detailedAt: (b.detailedAt ?? null) as string | null,
    connectors: ((b.connectors ?? []) as unknown[]).map(checkConnector),
  };
}

export class MindRegistry {
  private readonly file: string;
  private cache: { signature: string; state: RegistryFile } | null = null;
  /** The last registry this process read or wrote without trouble: what a caller on the request path falls back to when the file cannot be read. */
  lastGood: RegistryFile | null = null;

  constructor(readonly dir: string) {
    this.file = path.join(dir, "minds.json");
  }

  private signature(): string | null {
    try {
      const info = statSync(this.file);
      return `${info.size}:${info.mtimeMs}:${info.ino}`;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new RegistryError("minds.json cannot be read");
    }
  }

  /** The registry as it is on disk now (cached while the file is unchanged). The result must not be changed. */
  load(): RegistryFile {
    const signature = this.signature();
    if (signature === null) {
      this.cache = null;
      this.lastGood = EMPTY;
      return EMPTY;
    }
    if (this.cache?.signature === signature) return this.cache.state;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.file, "utf8"));
    } catch {
      throw new RegistryError("minds.json cannot be read");
    }
    if (!isObject(parsed) || parsed.version !== 1 || !Array.isArray(parsed.minds) || !isObject(parsed.pausedEnv)) {
      throw new RegistryError("minds.json is not in a shape this version understands");
    }
    const minds = parsed.minds.map(checkMind);
    const slugs = new Set<string>();
    for (const mind of minds) {
      if (slugs.has(mind.slug)) throw new RegistryError("minds.json lists a mind twice");
      slugs.add(mind.slug);
    }
    const pausedEnv: Record<string, string> = {};
    for (const [slug, at] of Object.entries(parsed.pausedEnv)) {
      if (!text(at) || !SLUG_PATTERN.test(slug)) throw new RegistryError("minds.json holds a pause in a shape this version does not understand");
      pausedEnv[slug] = at;
    }
    const envEpochs: Record<string, number> = {};
    if (parsed.envEpochs !== undefined) {
      if (!isObject(parsed.envEpochs)) throw new RegistryError("minds.json holds a session epoch in a shape this version does not understand");
      for (const [slug, n] of Object.entries(parsed.envEpochs)) {
        if (!Number.isInteger(n) || !SLUG_PATTERN.test(slug)) throw new RegistryError("minds.json holds a session epoch in a shape this version does not understand");
        envEpochs[slug] = n as number;
      }
    }
    const creating: Record<string, { startedAt: string }> = {};
    if (parsed.creating !== undefined) {
      if (!isObject(parsed.creating)) throw new RegistryError("minds.json holds an unfinished mind in a shape this version does not understand");
      for (const [slug, c] of Object.entries(parsed.creating)) {
        if (!SLUG_PATTERN.test(slug) || !isObject(c) || !text(c.startedAt)) {
          throw new RegistryError("minds.json holds an unfinished mind in a shape this version does not understand");
        }
        creating[slug] = { startedAt: c.startedAt };
      }
    }
    const state: RegistryFile = { version: 1, minds, base: checkBase(parsed.base), pausedEnv, envEpochs, creating };
    this.cache = { signature, state };
    this.lastGood = state;
    return state;
  }

  /**
   * Change the registry: `change` is given a copy to edit and its return value is handed back. The file is
   * written only if `change` returns; if it throws, nothing is written. Read, change and write happen with no
   * await between them, so two changes in this process cannot interleave.
   */
  mutate<T>(change: (state: RegistryFile) => T): T {
    const state: RegistryFile = structuredClone(this.load());
    const result = change(state);
    this.write(state);
    return result;
  }

  private write(state: RegistryFile): void {
    mkdirSync(this.dir, { recursive: true });
    const temp = path.join(this.dir, `minds.json.${randomBytes(6).toString("hex")}.tmp`);
    try {
      writeFileSync(temp, JSON.stringify(state, null, 2), { mode: 0o600 });
      try {
        chmodSync(temp, 0o600);
      } catch {
        /* the OS has no modes (Windows): the directory's own access is what protects it */
      }
      renameSync(temp, this.file);
    } catch (error) {
      rmSync(temp, { force: true });
      this.cache = null;
      throw error;
    }
    this.cache = null;
    this.lastGood = state;
    const signature = this.signature();
    if (signature) this.cache = { signature, state };
  }

  exists(): boolean {
    return existsSync(this.file);
  }
}
