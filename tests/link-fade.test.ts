/**
 * Sleep wave P2: link fade (src/memory/link-fade.ts), kept to what the minds
 * consented to: it touches only a link the daemon made
 * that no mind confirmed; it only lowers rank (strength), never below a floor,
 * hides and deletes nothing; touching restores; every change is logged.
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { runLinkFade, touchLinks, linkFadeLine } from "../src/memory/link-fade";
import { confirmLink, declineLink, readLinks, retractLink } from "../src/memory/links";
import { mcpContext } from "../src/memory/context";
import { withTx } from "../src/memory/tx";
import { LINK_FADE_FLOOR, LINK_FADE_STEP } from "../src/shared/constants";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { LINK_FADE_LINE } from "../src/voice/health";

let t: TestDb;
before(async () => { t = await startTestDb(); });
after(async () => { await t.stop(); });

beforeEach(async () => {
  await t.db.exec(`
    TRUNCATE memory_links, link_fade_log, observations, entities RESTART IDENTITY CASCADE;
  `);
});

const NOW = new Date("2026-10-20T03:00:00Z");

/** One observation. */
async function obs(entity: number, content: string, days = 0): Promise<number> {
  return (await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content, written_by, known_as, added_at) VALUES ($1, $2, 'self', 'lived', NOW() - $3::interval) RETURNING id`, [entity, content, `${days} days`])).rows[0].id;
}

interface LinkSeed {
  writtenBy?: string;
  status?: string;
  confirmedBy?: string | null;
  shadow?: boolean;
  /** Days since the link was made. */
  age?: number;
  /** Days since it was last followed, or null for never. */
  followed?: number | null;
  strength?: number;
}

let pair = 0;
/** A memory_links row between two fresh observations. */
async function link(seed: LinkSeed = {}): Promise<number> {
  const e = (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'concept') RETURNING id`, [`E${++pair}`])).rows[0].id;
  const a = await obs(e, `later ${pair}`);
  const b = await obs(e, `earlier ${pair}`, 3);
  const writtenBy = seed.writtenBy ?? "daemon:nightlinks";
  const daemon = writtenBy.startsWith("daemon:");
  const status = seed.status ?? "proposed";
  const day = 86_400_000;
  return (await t.db.query<{ id: number }>(`
    INSERT INTO memory_links (id, from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by, confirmed_by,
                              judgment, shadow, created_at, last_followed_at, strength, resolved_at)
    VALUES (${seed.shadow ? "-" + (pair + 1000) : "DEFAULT"}, 'observations', $1, 'observations', $2, 'history', 'continues', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
    RETURNING id`, [
    String(a), String(b), status, daemon ? "derived" : "lived", writtenBy, seed.confirmedBy ?? null,
    daemon ? "test" : null, seed.shadow ?? false,
    new Date(NOW.getTime() - (seed.age ?? 70) * day).toISOString(),
    seed.followed === undefined || seed.followed === null ? null : new Date(NOW.getTime() - seed.followed * day).toISOString(),
    seed.strength ?? 1,
    status === "proposed" ? null : NOW.toISOString(),
  ])).rows[0].id;
}

const strengthOf = async (id: number): Promise<number> =>
  Number((await t.db.query<{ strength: number }>(`SELECT strength FROM memory_links WHERE id = $1`, [id])).rows[0].strength);
const logRows = async () => (await t.db.query<{ link_id: number; from_strength: number; to_strength: number; reason: string }>(
  `SELECT link_id, from_strength, to_strength, reason FROM link_fade_log ORDER BY id`)).rows.map((r) => ({ ...r, link_id: Number(r.link_id) }));

test("only a link the daemon made that no mind confirmed, not followed for 60 days, is lowered; by 0.05, and logged", async () => {
  const eligible = await link({ age: 70 });
  const confirmed = await link({ age: 70, status: "confirmed", confirmedBy: "self:tend" });
  const own = await link({ age: 70, writtenBy: "self", status: "confirmed" });
  const ownTend = await link({ age: 70, writtenBy: "self:tend", status: "confirmed" });
  const shadow = await link({ age: 70, writtenBy: "daemon:resolver", shadow: true });
  const young = await link({ age: 10 });
  const followed = await link({ age: 100, followed: 5 });
  const declined = await link({ age: 70, status: "declined" });

  assert.deepEqual(await runLinkFade(t.env, NOW), { lowered: 1 });
  assert.equal(await strengthOf(eligible), 0.95);
  for (const untouched of [confirmed, own, ownTend, shadow, young, followed, declined]) assert.equal(await strengthOf(untouched), 1, `link ${untouched}`);
  assert.deepEqual(await logRows(), [{ link_id: eligible, from_strength: 1, to_strength: 0.95, reason: "not_followed" }]);
  assert.equal(LINK_FADE_STEP, 0.05);
});

test("a followed link counts from the day it was followed, not the day it was made", async () => {
  const id = await link({ age: 200, followed: 61 });
  assert.deepEqual(await runLinkFade(t.env, NOW), { lowered: 1 });
  assert.equal(await strengthOf(id), 0.95);
  const fresh = await link({ age: 200, followed: 59 });
  await runLinkFade(t.env, NOW);
  assert.equal(await strengthOf(fresh), 1);
});

test("a night's many ticks lower a link once: not again within 20 hours, again the next night", async () => {
  const id = await link({ age: 70 });
  await runLinkFade(t.env, NOW);
  assert.deepEqual(await runLinkFade(t.env, new Date(NOW.getTime() + 30 * 60_000)), { lowered: 0 });
  assert.equal(await strengthOf(id), 0.95);
  assert.deepEqual(await runLinkFade(t.env, new Date(NOW.getTime() + 24 * 3_600_000)), { lowered: 1 });
  assert.equal(await strengthOf(id), 0.9);
  assert.equal((await logRows()).length, 2);
});

test("it never goes below the floor, and never to 0: 0.32 becomes 0.3 and stays", async () => {
  const id = await link({ age: 70, strength: 0.32 });
  assert.equal(LINK_FADE_FLOOR, 0.3);
  await runLinkFade(t.env, NOW);
  assert.equal(await strengthOf(id), 0.3);
  assert.deepEqual(await runLinkFade(t.env, new Date(NOW.getTime() + 48 * 3_600_000)), { lowered: 0 });
  assert.equal(await strengthOf(id), 0.3);
  // A long fade from 1 reaches the floor exactly.
  const long = await link({ age: 70 });
  let at = NOW.getTime() + 72 * 3_600_000;
  for (let night = 0; night < 20; night++, at += 24 * 3_600_000) await runLinkFade(t.env, new Date(at));
  assert.equal(await strengthOf(long), 0.3);
  assert.ok((await logRows()).filter((r) => r.link_id === long).every((r) => r.to_strength >= 0.3 && r.reason === "not_followed"));
});

test("a faded link still shows in the link lists: fade hides nothing", async () => {
  const id = await link({ age: 70 });
  await runLinkFade(t.env, NOW);
  const { rows } = await readLinks(t.env, null);
  assert.deepEqual(rows.map((r) => r.id), [id]);
  const ofMemory = await readLinks(t.env, { table: "observations", id: String((await t.db.query<{ from_id: string }>(`SELECT from_id FROM memory_links`)).rows[0].from_id) });
  assert.equal(ofMemory.total, 1);
});

test("touchLinks restores strength to 1, stamps last_followed_at, and logs a restore only for one that had faded; a shadow row is never touched", async () => {
  const faded = await link({ strength: 0.6 });
  const whole = await link({ strength: 1 });
  const shadow = await link({ writtenBy: "daemon:resolver", shadow: true, strength: 0.6 });
  assert.equal(await touchLinks(t.env, [faded, whole, shadow, 999999, -3, 1.5]), 2);
  assert.equal(await strengthOf(faded), 1);
  assert.equal(await strengthOf(shadow), 0.6);
  const stamped = (await t.db.query<{ id: number; followed: boolean }>(`SELECT id, last_followed_at IS NOT NULL AS followed FROM memory_links ORDER BY id`)).rows;
  assert.deepEqual(stamped.map((r) => [Number(r.id) > 0, r.followed]), [[false, false], [true, true], [true, true]]);
  assert.deepEqual(await logRows(), [{ link_id: faded, from_strength: 0.6, to_strength: 1, reason: "restored" }]);
  assert.equal(await touchLinks(t.env, []), 0);
});

test("a touch restarts the clock: a link followed today is not lowered tonight", async () => {
  const id = await link({ age: 100 });
  await touchLinks(t.env, [id]);
  assert.deepEqual(await runLinkFade(t.env, new Date()), { lowered: 0 });
  assert.equal(await strengthOf(id), 1);
});

test("confirming, declining and retracting a link follow it: strength is restored", async () => {
  const a = await link({ strength: 0.5 });
  const b = await link({ strength: 0.5 });
  const c = await link({ strength: 0.5, writtenBy: "self", status: "confirmed" });
  const ctx = mcpContext({ knownAs: "lived" });
  await withTx(t.env, (tx) => confirmLink(tx, ctx, a));
  await withTx(t.env, (tx) => declineLink(tx, ctx, b, "no"));
  await withTx(t.env, (tx) => retractLink(tx, ctx, c, "not mine"));
  for (const id of [a, b, c]) assert.equal(await strengthOf(id), 1, `link ${id}`);
  assert.deepEqual((await logRows()).map((r) => r.reason), ["restored", "restored", "restored"]);
});

test("the mind_health line: the count of links lowered this week, only while there are some", async () => {
  assert.equal(await linkFadeLine(t.env), null);
  await link({ age: 70 });
  await link({ age: 80 });
  await runLinkFade(t.env, new Date());
  assert.equal(await linkFadeLine(t.env), LINK_FADE_LINE(2));
  assert.equal(LINK_FADE_LINE(2), "Link fade: 2 daemon-made links lowered this week; following one restores it");
});
