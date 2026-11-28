/**
 * The demo seeder's guard: what a mind is to it (empty, a marked demo, or
 * neither), the claim it makes on an empty mind, the fingerprint it keeps of
 * what it wrote, and the removal. scripts/demo/seed.ts uses it; nothing here
 * writes memories.
 *
 *   - "Empty" means no rows in any table but the schema's own record (and the
 *     built-in organs), AND no settings row but the three the migrations seed,
 *     at their seeded values. A mind that has been onboarded and given settings,
 *     with no memories yet, is a real mind: it is refused.
 *   - The claim (check, mark, check again) is one transaction under an advisory
 *     lock, so two seeders cannot both find the mind empty, and data that
 *     appears while it is being marked makes the claim fail and roll back.
 *   - At the end of a seed the seeder stores a fingerprint of the tables a mind
 *     writes (counts, highest ids, a hash of the words) beside the mark. A
 *     demo mind used for real afterwards no longer matches it, and neither
 *     reseeding nor --remove will clear it without --force. What the daemon
 *     writes of its own (mood, snapshots, proposals, daemon-written rows) is
 *     not in the fingerprint, so a live daemon does not trip it.
 *   - Removal deletes exactly the settings keys the seeder recorded writing,
 *     and no others.
 */

import { dbOf, type Q } from "../../src/db";
import { withTx } from "../../src/memory/tx";
import type { Env } from "../../src/types";

/** The seeder stopped, said why, and (for a refusal) wrote nothing. */
export class SeedRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SeedRefused";
  }
}

/** Tables a teardown leaves, and an empty mind may hold rows in: the schema's own record, the settings, the organs. */
export const KEEP_TABLES = new Set(["schema_migrations", "migration_reports", "mind_settings", "organs"]);

/** The three rows the migrations seed, at their seeded values. Any other settings row, or one of these changed, is a mind's own. */
const BASELINE_SETTINGS: Record<string, unknown> = {
  event_gather: false,
  derived_must_cite: { dream: false, reflection: false, consolidation: false },
  mood_cloud: false,
};

/** The outward flows (src/shared/leaves.ts) the world declares; the seeder writes them false unless asked. */
export const FLOW_KEYS = ["external_embedding", "external_reflection", "external_consolidation", "external_dreams", "external_judgment"] as const;

/** The keys that mark and describe a demo mind. */
export const MARK_KEYS = ["demo_world", "demo_world_version", "demo_world_profile", "demo_world_keys", "demo_world_fingerprint", "demo_world_seeding"];

/** Every settings key the seeder writes (a feature switch, `links`, besides the flows and the marks). */
export const SEEDER_KEYS = [...MARK_KEYS, ...FLOW_KEYS, "links"];

/** One advisory-lock key for claiming a mind. */
const CLAIM_LOCK = "7439011230000001";

/** A seed that began this recently, and never wrote its fingerprint, may still be running. */
const SEEDING_GRACE_MS = 30 * 60_000;

/** The mark, read the same way everywhere: JSON true, or the text "true". */
export const isMarked = (value: unknown): boolean => value === true || value === "true";

const canonical = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x)
  ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1))) : x));

export const quoted = (name: string): string => `"${name.replace(/"/g, '""')}"`;
const qualified = (name: string): string => `"public".${quoted(name)}`;

export async function publicTables(q: Q): Promise<string[]> {
  const rows = await q.many(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`);
  return (rows as Array<{ tablename: string }>).map((r) => r.tablename);
}

export async function setSetting(q: Q, key: string, value: unknown): Promise<void> {
  await q.exec(
    `INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [key, JSON.stringify(value)],
  );
}

// ---------------------------------------------------------------------------
// What a mind is
// ---------------------------------------------------------------------------

/** What a mind is to the seeder. A refusal carries the sentence for seeding and the one for removing. */
export type Target =
  | { kind: "empty" }
  | { kind: "demo" }
  | { kind: "refused"; reason: string; removal: string };

/** The tables that say most plainly "this mind holds memories", looked at first. */
const TELLING_TABLES = ["entities", "observations", "journals", "threads", "events", "relations"];

const realMind = (what: string): Target => ({
  kind: "refused",
  reason: `this mind ${what} and is not marked as a demo world: it looks like a real mind, so nothing was written`,
  removal: "this mind is not marked as a demo world, so nothing was removed: it looks like a real mind",
});

/** The first table (the telling ones first) outside the kept ones that holds a row, or null. */
async function firstTableWithRows(q: Q, tables: string[]): Promise<string | null> {
  const ordered = [...tables].sort((a, b) => (TELLING_TABLES.indexOf(a) + 1 || 99) - (TELLING_TABLES.indexOf(b) + 1 || 99));
  for (const table of ordered) {
    if (KEEP_TABLES.has(table)) continue;
    const row = await q.one(`SELECT EXISTS (SELECT 1 FROM ${qualified(table)}) AS has`);
    if (row?.has) return table;
  }
  return null;
}

async function inspect(q: Q): Promise<Target> {
  const tables = await publicTables(q);
  if (!tables.includes("mind_settings") || !tables.includes("observations")) {
    return {
      kind: "refused",
      reason: "the database has no mind schema (run the migrations first), so nothing was written",
      removal: "the database has no mind schema, so there is nothing to remove",
    };
  }
  const mark = await q.one(`SELECT value FROM mind_settings WHERE key = 'demo_world'`);
  if (mark && isMarked(mark.value)) return { kind: "demo" };
  const held = await firstTableWithRows(q, tables);
  if (held) return realMind(`already holds data (${held} is not empty)`);
  const grown = await q.one(`SELECT EXISTS (SELECT 1 FROM organs WHERE origin <> 'builtin') AS has`);
  if (grown?.has) return realMind("has grown its own organs");
  const settings = (await q.many(`SELECT key, value FROM mind_settings ORDER BY key`)) as Array<{ key: string; value: unknown }>;
  for (const s of settings) {
    const seeded = Object.prototype.hasOwnProperty.call(BASELINE_SETTINGS, s.key);
    if (!seeded || canonical(BASELINE_SETTINGS[s.key]) !== canonical(s.value)) return realMind(`already has its own settings (${s.key})`);
  }
  return { kind: "empty" };
}

/** Is this mind empty, a marked demo, or neither (refused, with the reason)? Reads only. */
export async function checkTarget(env: Env): Promise<Target> {
  try {
    return await inspect(dbOf(env));
  } catch (e) {
    // The class of the failure only: the message of a connection error can carry the address.
    const code = (e as { code?: unknown } | null)?.code;
    const why = typeof code === "string" && /^[A-Za-z0-9_]{1,30}$/.test(code) ? code : e instanceof Error ? e.name : "error";
    return {
      kind: "refused",
      reason: `the database could not be read (${why}), so nothing was written`,
      removal: `the database could not be read (${why}), so nothing was removed`,
    };
  }
}

/**
 * Claim an empty mind: under one advisory lock and in one transaction, find it
 * empty, write the marks, and look again. Throws SeedRefused (and the marks are
 * rolled back) when it is not empty, is already a demo, or data appeared.
 */
export async function claimMind(env: Env, marks: Array<[string, unknown]>): Promise<void> {
  await withTx(env, async (tx) => {
    await tx.one(`SELECT pg_advisory_xact_lock($1::bigint)`, [CLAIM_LOCK]);
    const target = await inspect(tx);
    if (target.kind === "refused") throw new SeedRefused(target.reason);
    if (target.kind === "demo") throw new SeedRefused("this mind was marked as a demo world by another seed a moment ago, so nothing was written");
    for (const [key, value] of marks) await setSetting(tx, key, value);
    const late = await firstTableWithRows(tx, await publicTables(tx));
    if (late) throw new SeedRefused(`data appeared in ${late} while the mind was being marked, so nothing was written`);
  });
}

// ---------------------------------------------------------------------------
// The fingerprint
// ---------------------------------------------------------------------------

/** Per table: the rows, the highest id, and a hash of the words. */
export type Fingerprint = Record<string, { n: number; top?: string; words?: string }>;

/** The tables a mind writes into by its own hand (a daemon's rows are left out, see below). */
const FINGERPRINT_TABLES = [
  "entities", "observations", "observation_versions", "relations", "journals", "images", "threads", "thread_versions", "events",
  "event_participants", "memory_links", "identity", "compass", "lessons", "predictions", "tensions", "context_entries",
  "inner_entries", "organ_entries", "mind_self",
];

/** The column whose words are hashed, so an edit that changes no count still shows. */
const WORDS_COLUMN: Record<string, string> = { observations: "content", journals: "content", threads: "content", entities: "name" };

/**
 * What the seeder wrote, as a mind's own hand would count it. Rows written by a
 * daemon pass (written_by 'daemon:...') are not counted, nor are links that are
 * only proposed: the live daemon writes those, and must not make a demo look used.
 */
export async function fingerprint(q: Q): Promise<Fingerprint> {
  const present = new Set(await publicTables(q));
  const tables = FINGERPRINT_TABLES.filter((t) => present.has(t));
  const columns = (await q.many(
    `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ANY($1::text[])`, [tables],
  )) as Array<{ table_name: string; column_name: string }>;
  const has = (table: string, column: string): boolean => columns.some((c) => c.table_name === table && c.column_name === column);
  const out: Fingerprint = {};
  for (const table of tables) {
    const where = table === "memory_links" ? "status = 'confirmed'"
      : has(table, "written_by") ? "(written_by IS NULL OR written_by NOT LIKE 'daemon:%')" : "TRUE";
    const parts = ["COUNT(*)::int AS n"];
    if (has(table, "id")) parts.push("MAX(id)::text AS top");
    const words = WORDS_COLUMN[table];
    if (words && has(table, words)) parts.push(`md5(COALESCE(string_agg(${quoted(words)}::text, '|' ORDER BY ${has(table, "id") ? "id" : quoted(words)}), '')) AS words`);
    const row = await q.one(`SELECT ${parts.join(", ")} FROM ${qualified(table)} WHERE ${where}`);
    out[table] = { n: Number(row?.n ?? 0), ...(row?.top != null ? { top: String(row.top) } : {}), ...(row?.words != null ? { words: String(row.words) } : {}) };
  }
  return out;
}

/** What differs between two fingerprints, in counts (and "the words differ"). Empty when they agree. */
export function fingerprintDiff(was: Fingerprint, now: Fingerprint): string[] {
  const out: string[] = [];
  for (const table of new Set([...Object.keys(was), ...Object.keys(now)])) {
    const a = was[table];
    const b = now[table];
    if (!a || !b) continue;
    if (a.n !== b.n) out.push(`${table}: ${a.n} rows when seeded, ${b.n} now`);
    else if (a.top !== b.top) out.push(`${table}: the newest row is not the one seeded`);
    else if (a.words !== b.words) out.push(`${table}: the words differ from what was seeded`);
  }
  return out;
}

/** Store the fingerprint beside the mark and end the "seeding" stamp: the seed finished. */
export async function sealMind(env: Env): Promise<void> {
  const db = dbOf(env);
  await setSetting(db, "demo_world_fingerprint", await fingerprint(db));
  await db.exec(`DELETE FROM mind_settings WHERE key = 'demo_world_seeding'`);
}

/**
 * Refuse, in counts, when a marked demo mind is not as it was seeded (it has been
 * used), or when a seed is, or may still be, running. `force` skips both.
 */
export async function assertUnchanged(env: Env, what: "removed" | "cleared and seeded again", force: boolean): Promise<void> {
  if (force) return;
  const db = dbOf(env);
  const rows = (await db.many(`SELECT key, value FROM mind_settings WHERE key IN ('demo_world_seeding', 'demo_world_fingerprint')`)) as Array<{ key: string; value: unknown }>;
  const get = (key: string): unknown => rows.find((r) => r.key === key)?.value;
  const since = get("demo_world_seeding");
  if (typeof since === "string" && Date.now() - new Date(since).getTime() < SEEDING_GRACE_MS) {
    throw new SeedRefused(`a seed of this mind began less than 30 minutes ago and has not finished, so nothing was ${what}. If it has stopped, run again with --force`);
  }
  const was = get("demo_world_fingerprint") as Fingerprint | undefined;
  if (!was) return;
  const diff = fingerprintDiff(was, await fingerprint(db));
  if (diff.length) {
    throw new SeedRefused(`this demo mind is not as it was seeded, so it looks used, and nothing was ${what} (${diff.join("; ")}). If it is meant to go, run again with --force`);
  }
}

// ---------------------------------------------------------------------------
// Removing
// ---------------------------------------------------------------------------

/** Clear a marked demo mind that is as it was seeded (or any marked one, with force). Refuses anything else, writing nothing. */
export async function removeWorld(env: Env, opts: { force?: boolean } = {}): Promise<void> {
  const target = await checkTarget(env);
  if (target.kind !== "demo") {
    throw new SeedRefused(target.kind === "empty"
      ? "this mind is empty and not marked as a demo world, so there is nothing to remove"
      : target.removal);
  }
  await assertUnchanged(env, "removed", opts.force === true);
  await wipe(env);
}

/** Truncate the demo mind's tables and delete the settings keys the seeder wrote. The caller has checked the mind is a demo. */
export async function wipe(env: Env): Promise<void> {
  const db = dbOf(env);
  const recorded = (await db.one(`SELECT value FROM mind_settings WHERE key = 'demo_world_keys'`))?.value;
  const keys = Array.isArray(recorded) && recorded.every((k) => typeof k === "string") ? (recorded as string[]) : SEEDER_KEYS;
  const tables = (await publicTables(db)).filter((t) => !KEEP_TABLES.has(t));
  // One statement, so one transaction. The built-in organs are set aside first: organs point at self_changes, so the
  // cascade of the truncate reaches them. The organs a mind grew are not put back.
  if (tables.length) {
    await db.exec(`DO $$ BEGIN
      CREATE TEMP TABLE _demo_builtin_organs ON COMMIT DROP AS SELECT * FROM organs WHERE origin = 'builtin';
      TRUNCATE ${tables.map(qualified).join(", ")} RESTART IDENTITY CASCADE;
      DELETE FROM organs;
      INSERT INTO organs SELECT * FROM _demo_builtin_organs;
    END $$`);
  }
  // Only what the seeder wrote: any other settings row, the daemon's or the mind's, stays.
  await db.exec(`DELETE FROM mind_settings WHERE key = ANY($1::text[])`, [keys]);
}
