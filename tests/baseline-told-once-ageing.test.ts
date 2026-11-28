// What a landing told a mind once, the ageing tables, the settings clock, and
// the link checks that ageing leans on (the reason a daemon row may carry, the
// kinds a link may have), against the baseline schema.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
before(async () => {
  t = await startTestDb();
});
after(async () => {
  await t.stop();
});

const rows = async <R extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  (await t.db.query<R>(sql, params)).rows;

async function landing(): Promise<number> {
  return (await rows<{ id: number }>(`INSERT INTO landings (model) VALUES ('Opus 5.5') RETURNING id`))[0].id;
}

// ---------------------------------------------------------------------------
// told_once
// ---------------------------------------------------------------------------

test("told_once keeps one row a key, and a key is a slug, never words", async () => {
  const id = await landing();
  const tell = (key: string, landingId: number | null = id) =>
    t.db.query(`INSERT INTO told_once (key, since, landing_id) VALUES ($1, NOW(), $2)`, [key, landingId]);
  await tell("dream_recurrence_v2");
  await assert.rejects(tell("dream_recurrence_v2"), /told_once_pkey/);
  for (const key of ["Dream recurrence", "", "2nd", "the counting changed"]) {
    await assert.rejects(tell(key), /told_once_key_check/, key);
  }
  await tell("x");
  await tell("a" + "b".repeat(63));
  await assert.rejects(tell("a" + "b".repeat(64)), /told_once_key_check/, "64 characters after the first is too long");
  await assert.rejects(tell("links", 99999), /foreign key/);
});

test("told_once: told_at defaults to now, since and landing_id to nothing, and the landing that told it may go while the row stays", async () => {
  const id = await landing();
  await t.db.query(`INSERT INTO told_once (key, landing_id) VALUES ('told_once_default_row', $1)`, [id]);
  const [row] = await rows<{ since: Date | null; told_at: Date; landing_id: number }>(
    `SELECT since, told_at, landing_id FROM told_once WHERE key = 'told_once_default_row'`);
  assert.equal(row.since, null);
  assert.ok(Math.abs(Date.now() - row.told_at.getTime()) < 60_000, "told_at is NOW()");
  assert.equal(Number(row.landing_id), id);

  await t.db.query(`INSERT INTO told_once (key) VALUES ('told_once_no_landing')`);
  assert.equal((await rows<{ landing_id: number | null }>(`SELECT landing_id FROM told_once WHERE key = 'told_once_no_landing'`))[0].landing_id, null);

  await t.db.query(`DELETE FROM landings WHERE id = $1`, [id]);
  assert.deepEqual(await rows(`SELECT key, landing_id FROM told_once WHERE key = 'told_once_default_row'`),
    [{ key: "told_once_default_row", landing_id: null }]);
});

// ---------------------------------------------------------------------------
// ageing_armed, ageing_offers, ageing_weeks, ageing_held
// ---------------------------------------------------------------------------

test("ageing_armed holds one row, id 1, with a count that is never negative", async () => {
  await t.db.exec(`DELETE FROM ageing_armed`);
  await t.db.query(`INSERT INTO ageing_armed (links) VALUES (31)`);
  await assert.rejects(t.db.query(`INSERT INTO ageing_armed (links) VALUES (32)`), /ageing_armed_pkey/);
  await assert.rejects(t.db.query(`INSERT INTO ageing_armed (id, links) VALUES (2, 32)`), /ageing_armed_one_check/);
  const [row] = await rows<{ id: number; links: number; armed_at: Date }>(`SELECT id, links, armed_at FROM ageing_armed`);
  assert.equal(row.id, 1);
  assert.equal(row.links, 31);
  assert.ok(Math.abs(Date.now() - row.armed_at.getTime()) < 60_000, "armed_at defaults to now");
  await t.db.exec(`DELETE FROM ageing_armed`);
  await assert.rejects(t.db.query(`INSERT INTO ageing_armed (links) VALUES (-1)`), /ageing_armed_links_check/);
  await t.db.query(`INSERT INTO ageing_armed (links) VALUES (0)`);
  await t.db.exec(`DELETE FROM ageing_armed`);
});

test("ageing_offers takes a known pool, a known table and an id, never words", async () => {
  const offer = (pool: string, table: string, id: string) =>
    t.db.query(`INSERT INTO ageing_offers (pool, mem_table, mem_id) VALUES ($1, $2, $3)`, [pool, table, id]);
  for (const pool of ["rising", "dream", "surface", "spark", "week", "risen", "tend", "shown"]) await offer(pool, "observations", "7");
  for (const table of ["journals", "events", "identity", "compass", "images", "entities"]) await offer("rising", table, "7");
  await offer("dream", "threads", "t-council");
  await offer("dream", "observations", "x".repeat(64));
  await assert.rejects(offer("search", "observations", "7"), /ageing_offers_pool_check/);
  await assert.rejects(offer("rising", "dreams", "7"), /ageing_offers_table_check/);
  await assert.rejects(offer("rising", "observations", "  "), /ageing_offers_id_check/);
  await assert.rejects(offer("rising", "observations", ""), /ageing_offers_id_check/);
  await assert.rejects(offer("rising", "observations", "x".repeat(65)), /ageing_offers_id_check/);
  const [fresh] = await rows<{ boosted: boolean; offered_at: Date }>(
    `SELECT boosted, offered_at FROM ageing_offers WHERE mem_id = 't-council'`);
  assert.equal(fresh.boosted, false, "not boosted by default");
  assert.ok(Math.abs(Date.now() - fresh.offered_at.getTime()) < 60_000, "offered_at defaults to now");
});

test("ageing_held names an observation once", async () => {
  await t.db.query(`INSERT INTO ageing_held (obs_id) VALUES (41)`);
  await assert.rejects(t.db.query(`INSERT INTO ageing_held (obs_id) VALUES (41)`), /ageing_held_pkey/);
  const [row] = await rows<{ quiet_at: Date }>(`SELECT quiet_at FROM ageing_held WHERE obs_id = 41`);
  assert.ok(Math.abs(Date.now() - row.quiet_at.getTime()) < 60_000, "quiet_at defaults to now");
});

test("ageing_weeks holds one row a week, counts that are never negative and never repeat or boost more than was offered, and ids under top", async () => {
  const id = await landing();
  const week = (w: string, counts: number[], top?: string, landingId: number | null = id) => t.db
    .query(`INSERT INTO ageing_weeks (week, heavier, quieter, offered, repeated, boosted, top, landing_id)
            VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7::jsonb, '{}'::jsonb), $8)`, [w, ...counts, top ?? null, landingId]);

  await week("2026-09-28", [2, 1, 10, 3, 2], `{"heavier": [{"t": "observations", "id": "7", "n": 2}], "quieter": []}`);
  await assert.rejects(week("2026-09-28", [0, 0, 0, 0, 0]), /ageing_weeks_pkey/);
  await assert.rejects(week("2026-10-05", [-1, 0, 0, 0, 0]), /ageing_weeks_counts_check/);
  await assert.rejects(week("2026-10-05", [0, -1, 0, 0, 0]), /ageing_weeks_counts_check/);
  await assert.rejects(week("2026-10-05", [0, 0, 2, 3, 0]), /ageing_weeks_counts_check/, "repeated over offered");
  await assert.rejects(week("2026-10-05", [0, 0, 2, 0, 3]), /ageing_weeks_counts_check/, "boosted over offered");
  await assert.rejects(week("2026-10-05", [0, 0, 0, 0, 0], "[]"), /ageing_weeks_top_check/);
  await assert.rejects(week("2026-10-05", [0, 0, 0, 0, 0], `"words"`), /ageing_weeks_top_check/);
  // As many repeated or boosted as offered is allowed, and top defaults to an empty object.
  await week("2026-10-12", [0, 0, 4, 4, 4]);
  const [row] = await rows<{ top: unknown; shown_at: Date | null; logged_at: Date }>(
    `SELECT top, shown_at, logged_at FROM ageing_weeks WHERE week = '2026-10-12'`);
  assert.deepEqual(row.top, {});
  assert.equal(row.shown_at, null);
  assert.ok(Math.abs(Date.now() - row.logged_at.getTime()) < 60_000, "logged_at defaults to now");

  // The landing that showed it may go; the week stays.
  await t.db.query(`DELETE FROM landings WHERE id = $1`, [id]);
  assert.deepEqual(await rows(`SELECT week::text AS week, landing_id FROM ageing_weeks ORDER BY week`),
    [{ week: "2026-09-28", landing_id: null }, { week: "2026-10-12", landing_id: null }]);
  await assert.rejects(week("2026-10-19", [0, 0, 0, 0, 0], undefined, 99999), /foreign key/);
});

// ---------------------------------------------------------------------------
// mind_settings_updated_at
// ---------------------------------------------------------------------------

test("mind_settings_updated_at is an enabled trigger", async () => {
  const [trigger] = await rows<{ tgenabled: string }>(
    `SELECT tgenabled::text FROM pg_trigger WHERE tgrelid = 'mind_settings'::regclass AND tgname = 'mind_settings_updated_at'`);
  assert.equal(trigger?.tgenabled, "O");
});

test("mind_settings: an UPDATE that leaves updated_at as it was sets it to now; one that sets it, to a time or to NULL, keeps it", async () => {
  const settingAt = async () => (await rows<{ at: Date | null }>(`SELECT updated_at AS at FROM mind_settings WHERE key = 'ageing'`))[0].at;
  const nowIs = async () => (await rows<{ now: Date }>(`SELECT NOW() AS now`))[0].now.getTime();
  const long = new Date("2026-09-01T00:00:00Z");
  try {
    await t.db.query(`INSERT INTO mind_settings (key, value, updated_at) VALUES ('ageing', 'false'::jsonb, $1)`, [long]);
    assert.equal((await settingAt())!.getTime(), long.getTime(), "an insert keeps the time it is given");

    let t0 = await nowIs();
    await t.db.query(`UPDATE mind_settings SET value = 'true'::jsonb WHERE key = 'ageing'`);
    assert.ok((await settingAt())!.getTime() >= t0, "the value alone: updated_at moves to the write");

    await t.db.query(`UPDATE mind_settings SET updated_at = $1 WHERE key = 'ageing'`, [long]);
    assert.equal((await settingAt())!.getTime(), long.getTime(), "set to another time on purpose: kept");

    t0 = await nowIs();
    await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('ageing', 'false'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
    assert.ok((await settingAt())!.getTime() >= t0, "an upsert of the value alone: updated_at moves");

    await t.db.query(`UPDATE mind_settings SET updated_at = $1 WHERE key = 'ageing'`, [long]);
    t0 = await nowIs();
    await t.db.query(`UPDATE mind_settings SET value = 'true'::jsonb, updated_at = updated_at WHERE key = 'ageing'`);
    assert.ok((await settingAt())!.getTime() >= t0, "named as it was is left as it was: it moves");

    await t.db.query(`UPDATE mind_settings SET updated_at = NULL WHERE key = 'ageing'`);
    assert.equal(await settingAt(), null, "NULL on purpose: kept");
  } finally {
    await t.db.query(`DELETE FROM mind_settings WHERE key = 'ageing'`);
  }
});

// ---------------------------------------------------------------------------
// memory_links: reason and kind
// ---------------------------------------------------------------------------

let nextFrom = 100;
const nextId = () => String(nextFrom++);

function proposedLink(reason: string | null) {
  return t.db.query<{ id: number }>(`
    INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by, judgment, reason)
    VALUES ('observations', $2, 'observations', '1', 'history', 'continues', 'proposed', 'derived', 'daemon:resolver', 'names it', $1)
    RETURNING id`, [reason, nextId()]);
}

test("memory_links_reason_check: a daemon row carries a reason only once the mind confirmed it; the mind's own rows carry one freely", async () => {
  await assert.rejects(proposedLink("the daemon saying why"), /memory_links_reason_check/);
  const [{ id }] = (await proposedLink(null)).rows;
  await assert.rejects(t.db.query(`UPDATE memory_links SET reason = 'still proposed' WHERE id = $1`, [id]), /memory_links_reason_check/);
  await t.db.query(
    `UPDATE memory_links SET status = 'confirmed', confirmed_by = 'self', resolved_at = NOW(), reason = 'yes, it goes on from that' WHERE id = $1`, [id]);
  assert.deepEqual(await rows(`SELECT status, confirmed_by, reason FROM memory_links WHERE id = $1`, [id]),
    [{ status: "confirmed", confirmed_by: "self", reason: "yes, it goes on from that" }]);
  await t.db.query(`
    INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by, reason)
    VALUES ('observations', $1, 'observations', '1', 'derivation', NULL, 'confirmed', 'lived', 'self', 'my own words')`, [nextId()]);
});

test("memory_links_kind_check allows no kind and each of the seven kinds, kept_despite of any status, and refuses anything else", async () => {
  const link = (kind: string | null, status = "confirmed") => t.db.query<{ id: number }>(`
    INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by, reason, resolved_at)
    VALUES ('observations', $1, 'observations', '1', $2, $3, $4, 'lived', 'self', 'for this reason',
            CASE WHEN $4 IN ('retracted', 'declined') THEN NOW() END)
    RETURNING id`, [nextId(), kind ? "history" : "derivation", kind, status]);
  for (const kind of [null, "continues", "resolves", "overturned", "restates", "resonates", "changed_mind", "kept_despite"]) {
    await link(kind);
  }
  await link("kept_despite", "retracted");
  await link("kept_despite", "declined");
  await assert.rejects(link("kept"), /memory_links_kind_check/);
  await assert.rejects(link("kept despite"), /memory_links_kind_check/);
  await assert.rejects(link("KEPT_DESPITE"), /memory_links_kind_check/);
  await assert.rejects(link(""), /memory_links_kind_check/);
  assert.equal((await rows<{ n: number }>(`SELECT count(*)::int AS n FROM memory_links WHERE kind = 'kept_despite'`))[0].n >= 3, true);

  // A kept_despite link can be retracted after the fact, with its note.
  const [{ id }] = (await link("kept_despite")).rows;
  await t.db.query(`UPDATE memory_links SET status = 'retracted', resolved_at = NOW(), resolution_note = 'not kept after all' WHERE id = $1`, [id]);
  assert.deepEqual(await rows(`SELECT kind, status, resolution_note FROM memory_links WHERE id = $1`, [id]),
    [{ kind: "kept_despite", status: "retracted", resolution_note: "not kept after all" }]);
});
