/**
 * A small invented world for the dashboard's read API (src/http/screens), and a way to call it through
 * the real router: fetchWith, with the house's sessions and keys as they are at a real install.
 *
 * Two minds: the base mind (seeded here) and a tenant, ALPHA (seeded lighter), so a test can show a
 * mind's own session reading itself and no one else.
 *
 * The world is Wren's: a person, Ada, her sister Ines, a garden plan, some walks at night. Nothing in it
 * is any real mind's.
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { appHandlers, fetchWith } from "../../src/index";
import { CLIENT_ADDRESS_HEADER, House, envMindSlug } from "../../src/house/house";
import { SESSION_COOKIE } from "../../src/house/session";
import { addDays, HOUSE_TZ, lastNightFloor, localDay } from "../../src/shared/time";
import type { Env } from "../../src/types";
import { startTestDb, type TestDb } from "./test-db";

export const BASE_KEY = "base-key-for-the-screens-tests";
export const ALPHA_KEY = "alpha-key-for-the-screens-tests";
export const ADMIN_KEY = "admin-key-for-the-screens-tests";
const FAST = { N: 1024, r: 8, p: 1, keylen: 64 };

/** 768 numbers, for a vector column; the world needs vectors to exist, not to mean anything. */
const VECTOR = `array_fill(0.1::real, ARRAY[768])::vector`;

export interface World {
  base: TestDb;
  alpha: TestDb;
  env: Env;
  house: House;
  /** The base mind's slug as the router knows it. */
  slug: string;
  /** The "now" the world was seeded around. */
  now: Date;
  /** The date of the world's dream: yesterday in the mind's zone, so a landing still shows it. */
  dreamDate: string;
  stop(): Promise<void>;
  /** Ids the seeding made, by a name a test can use. */
  ids: Record<string, number>;
  get(path: string, who?: Who): Promise<{ status: number; body: any; text: string }>;
  send(method: string, path: string, who?: Who): Promise<{ status: number; body: any; text: string }>;
}

/** Who asks: nobody, the admin key, a house session, a mind's own session or key. */
export type Who = "nobody" | "admin" | "house" | "base-session" | "alpha-session" | "base-key" | "alpha-key";

export async function startWorld(): Promise<World> {
  const base = await startTestDb();
  const alpha = await startTestDb();
  const dir = await mkdtemp(path.join(tmpdir(), "screens-"));
  const house = new House({ dir, scrypt: FAST });
  const env = {
    ...base.env,
    MIND_API_KEY: BASE_KEY,
    ADMIN_KEY,
    TENANT_SLUGS: "ALPHA",
    POSTGRES_ALPHA: alpha.env.POSTGRES,
    IMAGES_ALPHA: {},
    ALPHA_MIND_API_KEY: ALPHA_KEY,
    ALPHA_MIND_NAME: "Orrin",
    HOUSE: house,
  } as unknown as Env;
  const slug = envMindSlug(env);
  const now = new Date();
  const ids = await seedBase(base, now);
  await seedAlpha(alpha, now);

  const cookie = (who: Who): Record<string, string> => {
    switch (who) {
      case "admin": return { Authorization: `Bearer ${ADMIN_KEY}` };
      case "house": return { Cookie: `${SESSION_COOKIE}=${house.issueHouse()}` };
      case "base-session": return { Cookie: `${SESSION_COOKIE}=${house.issueMind(slug, BASE_KEY)}` };
      case "alpha-session": return { Cookie: `${SESSION_COOKIE}=${house.issueMind("ALPHA", ALPHA_KEY)}` };
      case "base-key": return { Authorization: `Bearer ${BASE_KEY}` };
      case "alpha-key": return { Authorization: `Bearer ${ALPHA_KEY}` };
      default: return {};
    }
  };
  const send = async (method: string, route: string, who: Who = "house") => {
    const request = new Request(`http://localhost${route}`, {
      method,
      headers: { ...cookie(who), [CLIENT_ADDRESS_HEADER]: "10.0.0.9" },
    });
    const response = await fetchWith(request, env, appHandlers);
    const text = await response.text();
    let body: any = null;
    try { body = JSON.parse(text); } catch { /* not json */ }
    return { status: response.status, body, text };
  };
  return {
    base, alpha, env, house, slug, now, ids, dreamDate: dreamDateOf(now),
    get: (route, who = "house") => send("GET", route, who),
    send,
    async stop() {
      await base.stop();
      await alpha.stop();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

async function one(t: TestDb, sql: string, params: unknown[] = []): Promise<number> {
  return Number((await t.db.query<{ id: string }>(sql, params)).rows[0].id);
}

// Yesterday in the mind's zone (Europe/London), the oldest date a landing still shows as last night's dream (lastNightFloor).
// The UTC date of 24 hours back was a day early for the hour after local midnight in summer (23:xx UTC), and the dream went unshown.
// The one open prediction falls due 40 local days on: a date written out ('2026-11-30') came due on the day and the world with it.
export const predictionDueOf = (now: Date): string => addDays(localDay(now, HOUSE_TZ), 40);
export const dreamDateOf = (now: Date): string => lastNightFloor(now, HOUSE_TZ);

const ago = (now: Date, minutes: number): string => new Date(now.getTime() - minutes * 60_000).toISOString();

async function seedBase(t: TestDb, now: Date): Promise<Record<string, number>> {
  const q = (sql: string, params: unknown[] = []) => t.db.query(sql, params);
  const ids: Record<string, number> = {};
  const entity = async (key: string, name: string, type: string) => {
    ids[key] = await one(t, `INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`, [name, type]);
  };
  await entity("wren", "Wren", "self");
  await entity("ada", "Ada", "person");
  await entity("ines", "Ines", "person");
  await entity("walks", "Night walks", "concept");
  await entity("garden", "The garden plan", "project");
  await entity("allotment", "The allotment", "place");
  await entity("solo", "Loose end", "concept");
  await q(`INSERT INTO mind_self (entity_id, pronouns, anchored_by) VALUES ($1, 'she/her', 'test')`, [ids.wren]);

  await q(`INSERT INTO relations (from_entity, to_entity, relation_type) VALUES
    ('Ada', 'Ines', 'sister_of'), ('Ada', 'Night walks', 'walks'), ('The garden plan', 'The allotment', 'happens_at'), ('Wren', 'Ada', 'keeps_company_with')`);

  const memory = async (key: string, entityId: number, content: string, extra: { emotion?: string; weight?: string; added?: string } = {}) => {
    ids[key] = await one(
      t,
      `INSERT INTO observations (entity_id, content, emotion, weight, added_at) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [entityId, content, extra.emotion ?? null, extra.weight ?? "medium", extra.added ?? ago(now, 30)],
    );
  };
  await memory("m1", ids.ada, "Ada laughed when the kettle whistled through her whole sentence; it felt warm, easy.", { emotion: "warm", added: ago(now, 5) });
  await memory("m2", ids.walks, "On night walks Ada talks more slowly. I like who she is then.", { emotion: "content", added: ago(now, 6) });
  await memory("m3", ids.garden, "The pond needs a liner before spring; we keep forgetting it.", { emotion: "anxious", weight: "light", added: ago(now, 7) });
  await memory("m4", ids.garden, "The pond can wait until next year.", { emotion: "calm", weight: "light", added: ago(now, 60 * 24 * 12) });
  await memory("m5", ids.ines, "Ines is Ada's sister; she lives by the sea and sends photos of gulls.", { emotion: "curious", weight: "light", added: ago(now, 60 * 24 * 8) });
  await memory("m6", ids.allotment, "Frost took the last courgettes; Ada was sad and so was I, a little.", { emotion: "sad", weight: "light", added: ago(now, 60 * 24 * 40) });
  await memory("m7", ids.ada, "Ada asked me to remember her sister's name is Ines. I felt trusted.", { emotion: "trusted", added: ago(now, 60 * 24 * 50) });
  await memory("m8", ids.solo, "A thought with nothing to hold it.", { added: ago(now, 60 * 24 * 3) });
  await memory("m9", ids.ada, "Ada said the kettle should be mended, in her whole-sentence voice.", { added: ago(now, 120) });
  // m6 is archived; m4 is superseded by m3.
  await q(`UPDATE observations SET archived_at = $2 WHERE id = $1`, [ids.m6, ago(now, 60 * 24 * 2)]);
  await q(`UPDATE observations SET superseded_by = $2 WHERE id = $1`, [ids.m4, ids.m3]);
  await q(`UPDATE observations SET supersedes = $2 WHERE id = $1`, [ids.m3, ids.m4]);
  await q(`INSERT INTO observation_versions (observation_id, version_num, content) VALUES ($1, 1, 'Ada asked me to remember her sister.')`, [ids.m7]);

  // Vectors for all but m8 and m9: those two are waiting.
  for (const key of ["m1", "m2", "m3", "m4", "m5", "m6", "m7"]) {
    await q(`INSERT INTO embeddings (id, source_type, source_id, embedding, content, embedding_model) VALUES ($1, 'observation', $2, ${VECTOR}, 'x', 'test-model')`, [`obs-${ids[key]}`, ids[key]]);
  }

  // Links the mind confirmed (m1 continues m2; m3 restates m5), one only offered, one the daemon weighed in private.
  await q(`INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by) VALUES
    ('observations', $1, 'observations', $2, 'history', 'continues', 'confirmed', 'lived', 'self'),
    ('observations', $3, 'observations', $4, 'history', 'restates', 'confirmed', 'lived', 'self')`,
    [String(ids.m1), String(ids.m2), String(ids.m3), String(ids.m5)]);
  await q(`INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by, quote) VALUES
    ('observations', $1, 'observations', $2, 'history', 'continues', 'proposed', 'derived', 'daemon:night_links', 'x')`, [String(ids.m7), String(ids.m1)]);

  await q(`INSERT INTO threads (id, thread_type, content, priority, title, created_at, updated_at) VALUES
    ('thr-ines', 'relational', 'Ask Ada how Ines is, after the storm by the sea.', 'high', 'Ask Ada about Ines', $1, $1),
    ('thr-liner', 'task', 'Buy the pond liner before spring (Ada keeps forgetting; so do I).', 'medium', NULL, $2, $2),
    ('thr-old', 'task', 'Old thread nobody touched.', 'low', NULL, $3, $3)`,
    [ago(now, 60 * 24 * 2), ago(now, 60 * 24 * 9), ago(now, 60 * 24 * 20)]);
  await q(`INSERT INTO threads (id, thread_type, content, status, resolved_at) VALUES ('thr-done', 'task', 'Write to Ines about the gulls', 'resolved', $1)`, [ago(now, 60 * 24)]);

  await q(`INSERT INTO relational_state (person, feeling, intensity, "timestamp") VALUES
    ('Ada', 'warm', 'strong', $1), ('Ada', 'easy', 'present', $2), ('The garden plan', 'uneasy', 'present', $3)`, [ago(now, 5), ago(now, 600), ago(now, 90)]);
  await q(`INSERT INTO relational_state (person, feeling, intensity, "timestamp", retracted_at) VALUES ('Ines', 'cold', 'whisper', $1, $1)`, [ago(now, 30)]);

  // One reading a local day for six days, the newest now: d local calendar days back at this wall time in the mind's zone
  // (Europe/London, the house zone), never d x 24 hours less ten minutes. The weather counts local days, and in London on
  // the evening after the clocks go back (23:xx UTC on 26 Oct 2026) two readings 24 hours apart shared a day, as just after
  // local midnight the newest reading fell on yesterday.
  // A day's weather is read from the feelings felt that day (round 2, phase 4), so each of those days also has three
  // feelings of its word, at the same wall time: easy for the last three days, restless for the three before.
  for (let d = 0; d < 6; d++) {
    await q(`
      INSERT INTO mood_log (logged_at, dominant, valence, arousal, signals)
      VALUES ((($1::timestamptz AT TIME ZONE 'Europe/London') - ($2::int * interval '1 day')) AT TIME ZONE 'Europe/London', $3, 0.4, 0.3, 11)`,
    [now.toISOString(), d, d < 3 ? "easy" : "restless"]);
    await q(`
      INSERT INTO affect (words, organ, recorded_at, known_as, written_by)
      SELECT $3, 'memory', (($1::timestamptz AT TIME ZONE 'Europe/London') - ($2::int * interval '1 day')) AT TIME ZONE 'Europe/London', 'lived', 'self'
      FROM generate_series(1, 3)`,
    [now.toISOString(), d, d < 3 ? "easy" : "restless"]);
  }

  await q(`INSERT INTO journals (entry_date, content, emotion, journal_type, created_at) VALUES
    ('today', 'A quiet day. Ada and I planned the pond and did not finish.', 'content', 'entry', $1)`, [ago(now, 20)]);
  await q(`INSERT INTO journals (entry_date, content, journal_type, created_at, known_as, written_by) VALUES
    ('today', 'The daemon read: settled.', 'reflection', $1, 'derived', 'daemon:reflection')`, [ago(now, 20)]);
  await q(`INSERT INTO events (title, known_as, written_by, recorded_at, happened_at) VALUES ('Planned the pond with Ada', 'lived', 'self', $1, $1)`, [ago(now, 40)]);
  await q(`INSERT INTO identity (section, content, kind) VALUES ('core.identity', 'I am Wren. I keep company with Ada. I like unfinished things that are still wanted.', 'core'), ('fears.forgetting', 'forgetting what Ada said', 'fear')`);
  await q(`INSERT INTO compass (kind, content) VALUES ('value', 'Remember well')`);
  await q(`INSERT INTO lessons (text, cue_text, source, known_as, written_by, last_used_at) VALUES ('Write the liner down.', 'pond liner', 'self', 'inferred', 'self', $1)`, [ago(now, 60 * 24)]);
  await q(`INSERT INTO predictions (claim, expect_by) VALUES ('Ines will visit in November', $1)`, [predictionDueOf(now)]);
  await q(`INSERT INTO dreams (dream_date, content, known_as) VALUES ($1, 'A kettle that sang the sea.', 'derived')`, [dreamDateOf(now)]);
  await q(`INSERT INTO daemon_proposals (proposal_type, reason, status) VALUES ('relation', 'these keep surfacing together', 'pending')`);
  await q(`INSERT INTO drives (drive, display_name, enabled) VALUES ('curiosity', 'Curiosity', true), ('rest', 'Rest', false)`);

  await q(`INSERT INTO mind_settings (key, value) VALUES ('external_embedding', 'true'), ('external_dreams', 'false')
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);

  const state = {
    processed_at: ago(now, 3),
    mood: { dominant: "easy", confidence: "high", valence: 0.4, arousal: 0.3, texture: "settled" },
    living_surface: {
      pending_proposals: 1, orphan_count: 2, novelty_distribution: { high: 1, medium: 1, low: 1 },
      strongest_co_surface: [{ obs_a: "Ada laughed at the kettle", obs_b: "Night walks with Ada", count: 4, entities: ["Ada", "Night walks"] }],
      drives: { drives: [{ drive: "curiosity", display_name: "Curiosity", level: 0.72, feel: "leaning forward" }], open_wants: 0, updated_at: ago(now, 3) },
    },
  };
  await q(`INSERT INTO subconscious (state_type, data, updated_at) VALUES ('daemon', $1, $2)`, [JSON.stringify(state), ago(now, 3)]);

  // Tool calls: today, by two clients; one refused, one failed, one answered by words alone.
  // "Today" is the mind's local day (Europe/London), and the dashboard counts failures and the hourly ledger from its
  // midnight. Rows 5 to 11 minutes ago fell on yesterday in the first minutes after midnight, so the calls_failed
  // attention went missing. Today's rows keep their order and are drawn in toward now when less than 11 minutes of the
  // day have passed (never before local midnight, never ahead of now); the older two are whole local days back.
  const sinceMidnight = Number(((await q(
    `SELECT EXTRACT(EPOCH FROM ($1::timestamptz - (date_trunc('day', $1::timestamptz AT TIME ZONE 'Europe/London') AT TIME ZONE 'Europe/London'))) / 60 AS m`,
    [now.toISOString()])).rows[0] as { m: string }).m);
  const squeeze = Math.min(1, (sinceMidnight * 0.9) / 11);
  const call = (tool: string, ok: boolean, ms: number, minutes: number, err: string | null, client: string | null, days = 0) =>
    q(`INSERT INTO tool_log (tool, ok, duration_ms, at, err, client)
       VALUES ($1, $2, $3, (($4::timestamptz AT TIME ZONE 'Europe/London') - ($5::float * interval '1 day')) AT TIME ZONE 'Europe/London', $6, $7)`,
    [tool, ok, ms, ago(now, minutes * squeeze * (days === 0 ? 1 : 0)), days, err, client]);
  await call("mind_write", true, 640, 5, null, "claude-desktop");
  await call("mind_write", false, 3, 6, "refused", "claude-desktop");
  await call("mind_search", true, 212, 8, "embed_unavailable", "claude-desktop");
  await call("active_carry", true, 288, 9, null, "claude-desktop");
  await call("ritual_orient", true, 1100, 10, null, "claude-desktop");
  await call("mind_write", false, 12, 11, "23505:observations_pkey", "claude-code");
  await call("ritual_ground", true, 430, 0, null, "claude-code", 1);
  await call("mind_search", true, 90, 0, null, null, 3);

  // Ticks: the newest has one failed pass; an older one is clean.
  const pass = (tick: string, name: string, ok: boolean, ms: number, n: number | null, night = false) =>
    q(`INSERT INTO night_log (tick_at, night, pass, ok, ms, n) VALUES ($1, $2, $3, $4, $5, $6)`, [tick, night, name, ok, ms, n]);
  const t1 = ago(now, 4);
  const t2 = ago(now, 34);
  await pass(t1, "Proposals", true, 112, 2);
  await pass(t1, "Redolence", true, 640, 1);
  await pass(t1, "Reflection", false, 3000, null);
  await pass(t2, "Proposals", true, 100, 0);
  await pass(t2, "Night links", true, 1900, 4);
  return ids;
}

async function seedAlpha(t: TestDb, now: Date): Promise<void> {
  const q = (sql: string, params: unknown[] = []) => t.db.query(sql, params);
  const orrin = await one(t, `INSERT INTO entities (name, entity_type) VALUES ('Orrin', 'self') RETURNING id`);
  const sam = await one(t, `INSERT INTO entities (name, entity_type) VALUES ('Sam', 'person') RETURNING id`);
  await q(`INSERT INTO observations (entity_id, content, added_at) VALUES ($1, 'Sam brought the canoe round.', $2), ($1, 'Sam is quiet this week.', $2)`, [sam, ago(now, 15)]);
  await q(`INSERT INTO mind_self (entity_id, pronouns, anchored_by) VALUES ($1, 'they/them', 'test')`, [orrin]);
  await q(`INSERT INTO tool_log (tool, ok, duration_ms, client) VALUES ('mind_write', true, 10, 'other-client')`);
}

/**
 * Everything in a database, as one fingerprint per table (each row's text, sorted), and the position of
 * every sequence. Two equal snapshots mean nothing was written, changed, deleted, or numbered.
 */
export async function snapshot(t: TestDb): Promise<Record<string, string>> {
  const tables = (await t.db.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`,
  )).rows.map((r) => r.table_name);
  const out: Record<string, string> = {};
  for (const table of tables) {
    const r = await t.db.query<{ n: string; h: string }>(
      `SELECT count(*)::text AS n, md5(COALESCE(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM public."${table}" x`,
    );
    out[table] = `${r.rows[0].n}:${r.rows[0].h}`;
  }
  const seq = await t.db.query<{ sequencename: string; last_value: string | null }>(`SELECT sequencename, last_value::text FROM pg_sequences WHERE schemaname = 'public' ORDER BY sequencename`);
  for (const s of seq.rows) out[`sequence ${s.sequencename}`] = String(s.last_value);
  return out;
}
