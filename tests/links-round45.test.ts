/**
 * Links rounds 4 and 5: the night reads and keeps links, and the mind judges the pairs.
 *
 *   1. Where an offer of any two memories lives (daemon_proposals.pair_key, 0021), and how it is answered: accepted writes the link,
 *      rejected is kept so the pair is never offered again, a deleted memory takes an offer nobody answered and not one that was.
 *   2. Night links read journals; "the same thing" comes from about rows.
 *   3. The cursor walk through old journals: bounded a night, one cursor a mode, never back.
 *   4. Memories about the same thing written close in time: its own cap, ordered by confidence.
 *   5. A journal on the same day as an event, about some of its things, offered as part_of that event.
 *   6. The standing terms: a hard cap per tend, a no stays a no, nothing piled onto the backlog.
 *   And the switches: shadow counts and writes no offer; with links off nothing of the new kinds exists.
 */

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { nightlyOfferLimit } from "../src/daemon/night-links-queue";
import { nightLinksShadowLine, readNightLinksMode, resetNightLinksModeCacheForTests, runNightLinks } from "../src/daemon/night-links";
import { handleMindProposals } from "../src/tools/ritual/tend";
import { linkOffersSection } from "../src/memory/link-proposals";
import { mcpContext } from "../src/memory/context";
import { pairKeyOf } from "../src/memory/link-ends";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import {
  LINK_ABOUT_CLOSE_NIGHTLY, LINK_CURSOR_NIGHTLY, LINK_OFFERS_PER_TEND, LINK_OFFER_NIGHTLY, LINK_PART_OF_NIGHTLY, LINK_PENDING_CAP, PROPOSAL_PENDING_CAP,
} from "../src/shared/constants";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { tagForTests } from "./helpers/tag";
import { holdBaselineBarsForTests } from "./helpers/bars";
import { dbOf } from "../src/db";
import { vectorUpsert } from "../src/vectors";

let t: TestDb;
let restoreEmbedder: () => void;
const real = { log: console.log, error: console.error };

const unit = (axis: number): number[] => Array.from({ length: 768 }, (_, i) => (i === axis ? 1 : 0));
/** A unit vector at cosine `cos` to axis(2k), in the plane of axes 2k and 2k+1: groups k never touch each other. */
function at(k: number, cos: number): number[] {
  const v = Array.from({ length: 768 }, () => 0);
  v[2 * k] = cos;
  v[2 * k + 1] = Math.sqrt(Math.max(0, 1 - cos * cos));
  return v;
}

holdBaselineBarsForTests();

before(async () => {
  restoreEmbedder = setEmbedderForTests(async () => tagForTests(unit(500)));
  t = await startTestDb();
});
after(async () => {
  restoreEmbedder();
  await t.stop();
});

const TABLES = [
  "judgments", "daemon_proposals", "memory_links", "night_link_cursor", "memory_entities", "embeddings", "event_participants",
  "journals", "observations", "events", "lessons", "relations", "mind_self", "entities", "night_log", "link_fade_log", "mind_settings",
];
beforeEach(async () => {
  console.log = () => {};
  for (const table of TABLES) await t.db.exec(`DELETE FROM ${table}`);
  await allowExternalFlowsForTests(t);
  await setSetting("links", true);
  await setMode("on");
  seq = 0;
});
afterEach(() => { console.log = real.log; console.error = real.error; });

let seq = 0;
const NOW = () => new Date();
const DAY = 86_400_000;

async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}

async function setSetting(key: string, value: unknown): Promise<void> {
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, JSON.stringify(value)]);
}
async function setMode(mode: string | null): Promise<void> {
  resetNightLinksModeCacheForTests();
  if (mode === null) await t.db.exec(`DELETE FROM mind_settings WHERE key = 'night_links'`);
  else await setSetting("night_links", mode);
}

async function entity(name: string, o: { closed?: boolean } = {}): Promise<number> {
  return (await rows<{ id: number }>(
    `INSERT INTO entities (name, entity_type, created_at, closed_at, closed_reason) VALUES ($1, 'concept', NOW() - INTERVAL '100 days', CASE WHEN $2 THEN NOW() END, CASE WHEN $2 THEN 'gone' END) RETURNING id`,
    [name, o.closed ?? false]))[0].id;
}
const freshEntity = () => entity(`Thing ${++seq}`);

/** An observation `hours` hours old. */
async function obs(e: number, content: string, hours: number): Promise<number> {
  return (await rows<{ id: number }>(
    `INSERT INTO observations (entity_id, content, written_by, known_as, source, added_at) VALUES ($1, $2, 'self', 'lived', 'conversation', NOW() - $3::interval) RETURNING id`,
    [e, content, `${hours} hours`]))[0].id;
}
async function journal(content: string, hours: number, o: { eventId?: number | null } = {}): Promise<number> {
  return (await rows<{ id: number }>(
    `INSERT INTO journals (entry_date, content, created_at, event_id) VALUES (CURRENT_DATE, $1, NOW() - $2::interval, $3) RETURNING id`,
    [content, `${hours} hours`, o.eventId ?? null]))[0].id;
}
async function lesson(hours: number): Promise<number> {
  return (await rows<{ id: number }>(
    `INSERT INTO lessons (text, cue_text, evidence, source, known_as, written_by, confirmed_by, created_at)
     VALUES ('mind the kettle', 'mind the kettle', '[]'::jsonb, 'self', 'inferred', 'self', 'self', NOW() - $1::interval) RETURNING id`,
    [`${hours} hours`]))[0].id;
}
async function event(title: string, o: { people?: number[]; place?: number | null; hoursAgo?: number } = {}): Promise<number> {
  const id = (await rows<{ id: number }>(
    `INSERT INTO events (title, known_as, written_by, happened_at) VALUES ($1, 'lived', 'self', NOW() - $2::interval) RETURNING id`,
    [title, `${o.hoursAgo ?? 0} hours`]))[0].id;
  for (const p of o.people ?? []) await rows(`INSERT INTO event_participants (event_id, entity_id, role) VALUES ($1, $2, 'with')`, [id, p]);
  if (o.place) await rows(`UPDATE events SET place_entity_id = $1 WHERE id = $2`, [o.place, id]);
  return id;
}
/** An about (or mentions) row of a memory. */
async function about(table: string, id: number, entityId: number, o: { role?: string; weight?: number; status?: string; derived?: boolean } = {}): Promise<void> {
  const derived = o.derived ?? false;
  await rows(
    `INSERT INTO memory_entities (mem_table, mem_id, entity_id, role, weight, status, known_as, written_by, resolved_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())`,
    [table, String(id), entityId, o.role ?? "about", o.weight ?? 1, o.status ?? "confirmed", derived ? "derived" : "lived", derived ? "daemon:names" : "self"]);
}
async function vec(source: "obs" | "journal", id: number, v: number[], entityId = 0): Promise<void> {
  await vectorUpsert(dbOf(t.env), [{
    id: source === "obs" ? `obs-${entityId}-${id}` : `journal-${id}`, values: tagForTests(v, WORKERS_EMBEDDING_MODEL), model: WORKERS_EMBEDDING_MODEL,
    metadata: { source: source === "obs" ? "observation" : "journal", content: "x" },
  }]);
}

/** An older observation and a newer journal, close, both about one thing: the night offers the journal as continuing the observation. */
async function journalPair(k: number, o: { journalHours?: number; obsHours?: number } = {}) {
  const e = await freshEntity();
  const older = await obs(e, `the latch jammed ${k}`, o.obsHours ?? 24 * 20);
  const newer = await journal(`the hinge mended ${k}`, o.journalHours ?? 24);
  await vec("obs", older, at(k, 0.9), e);
  await vec("journal", newer, at(k, 1));
  await about("journals", newer, e);
  return { e, older, newer };
}

const proposals = () => rows<{
  id: number; status: string; pair_key: string | null; from_obs_id: number | null; to_obs_id: number | null; confidence: number; reason: string;
  detail: { kind: string; source?: string; ends?: Array<{ t: string; id: string }>; link_id?: number }; resolved_at: Date | null;
}>(`SELECT * FROM daemon_proposals WHERE proposal_type = 'link' ORDER BY id`);
const links = () => rows<Record<string, unknown>>(`SELECT * FROM memory_links ORDER BY id`);
const pairJudgments = () => rows<{ chosen: string; rule_did: string; cited: Record<string, unknown>; label: string | null }>(
  `SELECT chosen, rule_did, cited, label FROM judgments WHERE subject_type = 'memory_pair' ORDER BY id`);
const tend = (params: Record<string, unknown> = {}) => handleMindProposals(t.env, params, mcpContext({ actor: "self:tend" }));
const night = (mode: "shadow" | "on" = "on", now: Date = NOW()) => runNightLinks(t.env, now, mode);
const nextNight = (n: number): Date => new Date(Date.now() + n * DAY);

// ---------------------------------------------------------------------------
// 1. Where an offer of any two memories lives, and how it is answered
// ---------------------------------------------------------------------------

test("a journal beside an older observation is offered with its ends in the offer, and the observation offers are untouched", async () => {
  const { older, newer } = await journalPair(0);
  const r = await night();
  assert.equal(r.offered, 1);
  const [p] = await proposals();
  assert.equal(p.status, "pending");
  assert.equal(p.pair_key, pairKeyOf({ table: "journals", id: String(newer) }, { table: "observations", id: String(older) }));
  assert.equal(p.pair_key, `journals:${newer}|observations:${older}`);
  assert.deepEqual(p.detail.ends, [{ t: "journals", id: String(newer) }, { t: "observations", id: String(older) }], "the later memory first");
  assert.equal(p.detail.kind, "continues");
  assert.equal(p.from_obs_id, null, "a journal is not an observation");
  assert.equal(p.to_obs_id, older, "an end that is an observation is also in its column, so a closed entity holds the offer");
  const [j] = await pairJudgments();
  assert.deepEqual([j.chosen, j.rule_did, j.cited.source, j.cited.mode, j.cited.proposal], ["continues", "offered", "journals", "on", p.id]);
  assert.match((await tend()), new RegExp(`\\*\\*#${p.id}\\*\\* journal #${newer} may continue observation #${older}:`));
});

test("accepted: the link is written (later to earlier, confirmed by the mind), the offer stays accepted, the judgment is labelled", async () => {
  const { older, newer } = await journalPair(0);
  await night();
  const [p] = await proposals();
  const reply = await tend({ action: "accept", proposal_id: p.id });
  const [link] = await links();
  assert.equal(reply, `Linked by you in tend: journal #${newer} → observation #${older} (continues), link #${link.id}.\nProposal #${p.id} accepted.`);
  assert.deepEqual(
    [link.from_table, link.from_id, link.to_table, link.to_id, link.family, link.kind, link.status, link.known_as, link.written_by, link.confirmed_by],
    ["journals", String(newer), "observations", String(older), "history", "continues", "confirmed", "derived", "daemon:nightlinks", "self:tend"]);
  const [after] = await proposals();
  assert.deepEqual([after.status, after.detail.link_id], ["accepted", Number(link.id)]);
  assert.equal((await pairJudgments())[0].label, "accepted");
  // Offered once: another night finds nothing to offer for the pair.
  assert.equal((await night("on", nextNight(1))).offered, 0);
});

test("rejected: kept, the pair is never offered again, and the memory deleted later leaves the no standing", async () => {
  const { older, newer } = await journalPair(0);
  await night();
  const [p] = await proposals();
  assert.match(await tend({ action: "reject", proposal_id: p.id }), /rejected/);
  assert.equal((await proposals())[0].status, "rejected");
  assert.equal((await pairJudgments())[0].label, "rejected");
  // However many nights pass, the same pair is not offered.
  for (let n = 1; n <= 3; n++) assert.equal((await night("on", nextNight(n))).offered, 0);
  assert.equal((await proposals()).length, 1);
  // The journal deleted: an answered offer stays (a no stays a no); the pair key still names it.
  await t.db.query(`DELETE FROM journals WHERE id = $1`, [newer]);
  assert.equal((await proposals()).length, 1);
  assert.equal((await proposals())[0].status, "rejected");
  assert.equal((await proposals())[0].to_obs_id, older);
});

test("a memory deleted takes the offers nobody answered, of any kind, and not the ones that were answered", async () => {
  const a = await journalPair(0);
  const b = await journalPair(1);
  await night();
  const offerOf = async (x: { newer: number; older: number }) => (await proposals()).find((p) => p.pair_key === pairKeyOf({ table: "journals", id: String(x.newer) }, { table: "observations", id: String(x.older) }))!;
  const pa = await offerOf(a);
  const pb = await offerOf(b);
  await tend({ action: "reject", proposal_id: pb.id });
  // A lesson end: a pending offer for a lesson deleted goes with it.
  const e = await freshEntity();
  const l = await lesson(2);
  const j = await journal("a day in the garden", 5);
  await about("lessons", l, e);
  await about("journals", j, e);
  await night();
  const lessonOffer = (await proposals()).find((p) => p.pair_key === pairKeyOf({ table: "lessons", id: String(l) }, { table: "journals", id: String(j) }));
  assert.ok(lessonOffer, "the lesson and the journal were offered");
  await t.db.query(`DELETE FROM lessons WHERE id = $1`, [l]);
  assert.equal((await proposals()).some((p) => p.id === lessonOffer!.id), false, "the unanswered offer went with the lesson");
  await t.db.query(`DELETE FROM journals WHERE id = $1`, [a.newer]);
  assert.equal((await proposals()).some((p) => p.id === pa.id), false, "the unanswered offer went with the journal");
  await t.db.query(`DELETE FROM journals WHERE id = $1`, [b.newer]);
  assert.equal((await proposals()).find((p) => p.id === pb.id)?.status, "rejected", "the answered one stays");
});

test("an offer that only says two memories belong together needs the mind's kind; with it the link is written, taught goes to the lesson", async () => {
  const e = await freshEntity();
  const l = await lesson(3);
  const j = await journal("the kettle boiled dry", 8);
  await about("lessons", l, e);
  await about("journals", j, e);
  const r = await night();
  assert.equal(r.offered, 1);
  const [p] = await proposals();
  assert.equal(p.detail.kind, "together");
  assert.equal(p.detail.source, "about_close");
  const listed = await tend();
  assert.match(listed, new RegExp(`\\*\\*#${p.id}\\*\\* (journal #${j} and lesson #${l}|lesson #${l} and journal #${j}) may belong together`));
  assert.match(listed, /accept with the kind you mean/);
  // No kind: nothing is written and it stays pending. A kind it may not be (part_of has no direction here) is the same.
  for (const kind of [undefined, "part_of", "nonsense"]) {
    const said = await tend({ action: "accept", proposal_id: p.id, ...(kind ? { kind } : {}) });
    assert.match(said, /what they are to each other is yours to say/);
    assert.match(said, new RegExp(`Proposal #${p.id} is still waiting`));
  }
  assert.equal((await links()).length, 0);
  assert.equal((await proposals())[0].status, "pending");
  // taught, from the journal to the lesson, whichever way round the offer had them.
  const reply = await tend({ action: "accept", proposal_id: p.id, kind: "taught" });
  const [link] = await links();
  assert.match(reply, new RegExp(`journal #${j} → lesson #${l} \\(taught\\)`));
  assert.deepEqual([link.from_table, link.to_table, link.family, link.kind, link.written_by, link.confirmed_by], ["journals", "lessons", "derivation", "taught", "daemon:nightlinks", "self:tend"]);
  assert.equal((await proposals())[0].status, "accepted");
});

test("together between two memories with no lesson: taught is not on offer, a history kind is, later to earlier", async () => {
  const e = await freshEntity();
  const o = await obs(e, "the gate stuck", 30);
  const j = await journal("I oiled the gate", 6);
  await about("journals", j, e);
  await night();
  const [p] = await proposals();
  assert.equal(p.detail.kind, "together");
  assert.match(await tend({ action: "accept", proposal_id: p.id, kind: "taught" }), /what they are to each other is yours to say/);
  assert.equal((await links()).length, 0);
  await tend({ action: "accept", proposal_id: p.id, kind: "resolves" });
  const [link] = await links();
  assert.deepEqual([link.from_table, link.from_id, link.to_table, link.to_id, link.kind], ["journals", String(j), "observations", String(o), "resolves"]);
});

// ---------------------------------------------------------------------------
// 2. Night links read journals; the same thing comes from about rows
// ---------------------------------------------------------------------------

test("the same thing from about rows: two observations filed on different things, both about a third, are weighed as the same thing", async () => {
  const s = await freshEntity();
  const e1 = await freshEntity();
  const e2 = await freshEntity();
  const older = await obs(e1, "the latch jammed", 24 * 20);
  const newer = await obs(e2, "the hinge mended", 24);
  await vec("obs", older, at(0, 0.9), e1);
  await vec("obs", newer, at(0, 1), e2);
  await about("observations", older, s);
  await about("observations", newer, s);
  // links on: the same thing, so a continuation; nothing in the legacy shape changes (its ends are its two ids).
  assert.equal((await night()).offered, 1);
  const [p] = await proposals();
  assert.equal(p.pair_key, null);
  assert.deepEqual([p.from_obs_id, p.to_obs_id, p.detail.kind], [newer, older, "continues"]);
  assert.equal((await rows<{ same: boolean }>(`SELECT (cited ->> 'sameEntity')::boolean AS same FROM judgments WHERE subject_type = 'pair'`))[0].same, true);
});

test("links off, the same two observations are not the same thing, and nothing of the new kinds is read or kept", async () => {
  await setSetting("links", false);
  const s = await freshEntity();
  const e1 = await freshEntity();
  const e2 = await freshEntity();
  const older = await obs(e1, "the latch jammed", 24 * 20);
  const newer = await obs(e2, "the hinge mended", 24);
  await vec("obs", older, at(0, 0.9), e1);
  await vec("obs", newer, at(0, 1), e2);
  await about("observations", older, s);
  await about("observations", newer, s);
  const p0 = await journalPair(1);
  const e = await freshEntity();
  const les = await lesson(3);
  const j = await journal("kettle", 8);
  await about("lessons", les, e);
  await about("journals", j, e);
  const r = await night();
  assert.equal(r.offered, 0, "no same thing, no journal pair, no about pair");
  assert.deepEqual(await proposals(), []);
  assert.deepEqual(await pairJudgments(), []);
  assert.equal((await rows(`SELECT 1 FROM night_link_cursor`)).length, 0);
  assert.ok(p0.older && p0.newer);
});

test("the observation offers a mind had before are as they were: same row shape, same text, no pair key", async () => {
  const e = await freshEntity();
  const older = await obs(e, "the latch jammed", 24 * 20);
  const newer = await obs(e, "the hinge mended", 24);
  await vec("obs", older, at(0, 0.9), e);
  await vec("obs", newer, at(0, 1), e);
  await night();
  const [p] = await proposals();
  assert.deepEqual([p.pair_key, p.from_obs_id, p.to_obs_id, p.detail.ends], [null, newer, older, undefined]);
  assert.match(await tend(), new RegExp(`\\*\\*#${p.id}\\*\\* observation #${newer} may continue observation #${older}:`));
  await tend({ action: "accept", proposal_id: p.id });
  const [link] = await links();
  assert.deepEqual([link.from_table, link.to_table, link.kind], ["observations", "observations", "continues"]);
});

// ---------------------------------------------------------------------------
// 3. The cursor walk through old journals
// ---------------------------------------------------------------------------

async function oldJournals(n: number): Promise<number[]> {
  const ids: number[] = [];
  // Oldest first, so ids rise with the walk; all far older than the night's window.
  for (let i = 0; i < n; i++) ids.push(await journal(`an old day ${i}`, 24 * (60 - i)));
  return ids;
}
const cursor = async (mode: string) => (await rows<{ after_id: string; night_rows: number }>(`SELECT after_id, night_rows FROM night_link_cursor WHERE cursor_key = $1`, [`journals:${mode}`]))[0];

test("the cursor walks old journals a bounded number a night, never back, and ends at the end", async () => {
  const ids = await oldJournals(12);
  await night("shadow");
  assert.deepEqual([Number((await cursor("shadow")).after_id), (await cursor("shadow")).night_rows], [ids[LINK_CURSOR_NIGHTLY - 1], LINK_CURSOR_NIGHTLY]);
  // The same night again, however many ticks: nothing more is read.
  await night("shadow");
  await night("shadow");
  assert.deepEqual([Number((await cursor("shadow")).after_id), (await cursor("shadow")).night_rows], [ids[LINK_CURSOR_NIGHTLY - 1], LINK_CURSOR_NIGHTLY]);
  await night("shadow", nextNight(1));
  assert.equal(Number((await cursor("shadow")).after_id), ids[2 * LINK_CURSOR_NIGHTLY - 1]);
  await night("shadow", nextNight(2));
  assert.deepEqual([Number((await cursor("shadow")).after_id), (await cursor("shadow")).night_rows], [ids[11], 2]);
  await night("shadow", nextNight(3));
  assert.equal(Number((await cursor("shadow")).after_id), ids[11], "at the end it reads nothing and never starts over");
  assert.equal(await cursor("on"), undefined, "shadow and on have a cursor each");
  assert.deepEqual(await proposals(), [], "shadow offers nothing");
});

test("an old journal is weighed against newer memory too, and offered the right way round (later to earlier)", async () => {
  const e = await freshEntity();
  const oldJ = await journal("the gate was stiff", 24 * 60);
  const newerObs = await obs(e, "I oiled the gate", 24 * 30);
  await vec("journal", oldJ, at(0, 1));
  await vec("obs", newerObs, at(0, 0.9), e);
  await about("journals", oldJ, e);
  const r = await night();
  assert.equal(r.offered, 1);
  const [p] = await proposals();
  assert.equal(p.detail.source, "cursor");
  assert.deepEqual(p.detail.ends, [{ t: "observations", id: String(newerObs) }, { t: "journals", id: String(oldJ) }]);
  await tend({ action: "accept", proposal_id: p.id });
  const [link] = await links();
  assert.deepEqual([link.from_table, link.from_id, link.to_table, link.to_id, link.kind], ["observations", String(newerObs), "journals", String(oldJ), "continues"]);
  // The mind has its own cursor for on, and it moved.
  assert.equal(Number((await cursor("on")).after_id), oldJ);
});

test("the walk does not flood: a night with many old journals offers at most the night's allowance", async () => {
  for (let k = 0; k < 8; k++) {
    const e = await freshEntity();
    const j = await journal(`old day ${k}`, 24 * (90 - k));
    const o = await obs(e, `later ${k}`, 24 * (40 - k));
    await vec("journal", j, at(k, 1));
    await vec("obs", o, at(k, 0.9), e);
    await about("journals", j, e);
  }
  const r = await night();
  assert.ok(r.offered <= LINK_CURSOR_NIGHTLY, `${r.offered} offered`);
  assert.ok(r.offered <= LINK_OFFER_NIGHTLY);
  assert.equal((await cursor("on")).night_rows, LINK_CURSOR_NIGHTLY);
});

// ---------------------------------------------------------------------------
// 4. About the same thing, close in time
// ---------------------------------------------------------------------------

test("about the same thing, close in time: both must be about it, never two observations, a mention, the self thing or a closed thing", async () => {
  const good = await freshEntity();
  const o1 = await obs(good, "the gate stuck again", 30);
  const j1 = await journal("the gate, and what I did", 6);
  await about("journals", j1, good);
  // Two observations on one thing: the observation pass's own business.
  const e2 = await freshEntity();
  await obs(e2, "one", 30);
  await obs(e2, "two", 6);
  // A mention is not about: both the name pass's and the mind's own.
  const e3 = await freshEntity();
  const j3 = await journal("mentions", 6);
  await about("journals", j3, e3, { role: "mentions", weight: 0.2, derived: true });
  const j3b = await journal("mentions more", 8);
  await about("journals", j3b, e3, { role: "mentions", weight: 0.3 });
  // Too far apart.
  const e4 = await freshEntity();
  await obs(e4, "long ago", 24 * 2 + 30);
  const j4 = await journal("much later", 6);
  await about("journals", j4, e4);
  // The mind's own self thing is in everything.
  const self = await freshEntity();
  await rows(`INSERT INTO mind_self (entity_id, anchored_by) VALUES ($1, 'test')`, [self]);
  const j5 = await journal("me", 6);
  const j5b = await journal("me too", 7);
  await about("journals", j5, self);
  await about("journals", j5b, self);
  // A closed thing.
  const closed = await entity("Closed", { closed: true });
  const j6 = await journal("closed", 6);
  const j6b = await journal("closed too", 7);
  await about("journals", j6, closed);
  await about("journals", j6b, closed);
  const r = await night();
  assert.equal(r.offered, 1);
  const offers = await proposals();
  assert.equal(offers.length, 1);
  assert.equal(offers[0].pair_key, `journals:${j1}|observations:${o1}`);
  assert.equal(offers[0].detail.kind, "together");
  assert.equal(offers[0].from_obs_id, null);
  assert.equal(offers[0].to_obs_id, o1);
  assert.match(offers[0].reason, /both are about the same thing and were written 24 hours apart; weights 1\.00/);
});

test("a pair already linked, or whose link the mind declined, is not offered", async () => {
  const e = await freshEntity();
  const o = await obs(e, "kettle", 30);
  const j = await journal("kettle again", 6);
  await about("journals", j, e);
  await rows(`INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by, resolved_at, judgment)
              VALUES ('journals', $1, 'observations', $2, 'history', 'continues', 'declined', 'derived', 'daemon:proposals', NOW(), 'x')`, [String(j), String(o)]);
  assert.equal((await night()).offered, 0);
  assert.deepEqual(await proposals(), []);
});

test("its own cap and its order: the strongest claims first, two a night, the rest left to come back", async () => {
  // Four pairs, each its own thing, with the lighter side of the pair weighing 1.0, 0.9, 0.8 and 0.7: confidence follows the lighter weight.
  const made: Array<{ j: number; o: number; weight: number }> = [];
  for (const [i, weight] of [0.7, 1, 0.8, 0.9].entries()) {
    const e = await freshEntity();
    const o = await obs(e, `observed ${i}`, 20 + i);
    const j = await journal(`written ${i}`, 4);
    await about("journals", j, e, { weight });
    made.push({ j, o, weight });
  }
  assert.equal(LINK_ABOUT_CLOSE_NIGHTLY, 2);
  const r1 = await night();
  assert.equal(r1.offered, LINK_ABOUT_CLOSE_NIGHTLY);
  const first = (await proposals()).map((p) => p.pair_key).sort();
  const by = (w: number) => made.find((m) => m.weight === w)!;
  assert.deepEqual(first, [`journals:${by(1).j}|observations:${by(1).o}`, `journals:${by(0.9).j}|observations:${by(0.9).o}`].sort(), "weights 1.0 and 0.9 first");
  // The same night, another tick: its cap is spent.
  assert.equal((await night()).offered, 0);
  // The next night: the next two, strongest first; then nothing is left.
  assert.equal((await night("on", nextNight(1))).offered, 2);
  const second = (await proposals()).map((p) => p.pair_key).filter((k) => !first.includes(k!)).sort();
  assert.deepEqual(second, [`journals:${by(0.8).j}|observations:${by(0.8).o}`, `journals:${by(0.7).j}|observations:${by(0.7).o}`].sort());
  assert.equal((await night("on", nextNight(2))).offered, 0);
  // They are ordered by confidence in tend as well.
  const conf = (await proposals()).map((p) => Number(p.confidence));
  assert.ok(conf.every((c) => c >= 0.6 && c <= 1));
});

test("a lesson is offered with a journal about the same thing, as any other kind is", async () => {
  const e = await freshEntity();
  const l = await lesson(30);
  const p = await rows<{ id: number }>(`INSERT INTO predictions (claim, made_at, known_as, written_by) VALUES ('rain', NOW() - INTERVAL '10 hours', 'lived', 'self') RETURNING id`);
  const j = await journal("the garden", 4);
  await about("lessons", l, e);
  await about("predictions", p[0].id, e);
  await about("journals", j, e);
  const r = await night();
  // The lesson is 30 hours older than the prediction and the journal; the prediction and journal are 6 hours apart.
  assert.ok(r.offered >= 1);
  const keys = (await proposals()).map((x) => x.pair_key);
  assert.ok(keys.includes(pairKeyOf({ table: "lessons", id: String(l) }, { table: "predictions", id: String(p[0].id) })));
});

// ---------------------------------------------------------------------------
// 5. A journal that is part of an event
// ---------------------------------------------------------------------------

test("a journal the same day as an event, about some of its things, is offered as part_of that event; accepted, it is kept from the part to the whole", async () => {
  const tova = await freshEntity();
  const orchard = await freshEntity();
  const ev = await event("the picnic", { people: [tova], place: orchard });
  const j = await journal("a long afternoon", 0);
  // About it, as about_close reads it: since round 2 (links finding 6) a mention, such as the name pass's, never counts.
  await about("journals", j, tova);
  const r = await night();
  assert.equal(r.offered, 1);
  const [p] = await proposals();
  assert.deepEqual([p.pair_key, p.detail.kind, p.detail.source], [`events:${ev}|journals:${j}`, "part_of", "event_part_of"]);
  assert.deepEqual(p.detail.ends, [{ t: "journals", id: String(j) }, { t: "events", id: String(ev) }], "from the part to the whole");
  assert.equal(Number(p.confidence), 0.7, "one of two things");
  assert.match(p.reason, /written the same day as the event, and about 1 of its 2 things/);
  assert.match(await tend(), new RegExp(`\\*\\*#${p.id}\\*\\* journal #${j} may be part of event #${ev}:`));
  const reply = await tend({ action: "accept", proposal_id: p.id });
  const [link] = await links();
  assert.match(reply, new RegExp(`journal #${j} → event #${ev} \\(part_of\\)`));
  assert.deepEqual([link.from_table, link.from_id, link.to_table, link.to_id, link.family, link.kind, link.written_by, link.confirmed_by],
    ["journals", String(j), "events", String(ev), "derivation", "part_of", "daemon:nightlinks", "self:tend"]);
});

test("part_of leaves out a journal of another day, one already in an event, the self thing and a closed thing", async () => {
  const tova = await freshEntity();
  const ev = await event("the picnic", { people: [tova] });
  const otherDay = await journal("last week", 24 * 3);
  await about("journals", otherDay, tova);
  const placed = await journal("already placed", 0, { eventId: await event("another", { people: [await freshEntity()] }) });
  await about("journals", placed, tova);
  const self = await freshEntity();
  await rows(`INSERT INTO mind_self (entity_id, anchored_by) VALUES ($1, 'test')`, [self]);
  await rows(`INSERT INTO event_participants (event_id, entity_id, role) VALUES ($1, $2, 'self')`, [ev, self]);
  const selfOnly = await journal("only me", 0);
  await about("journals", selfOnly, self);
  const closed = await entity("Closed", { closed: true });
  await rows(`INSERT INTO event_participants (event_id, entity_id, role) VALUES ($1, $2, 'with')`, [ev, closed]);
  const closedOnly = await journal("closed", 0);
  await about("journals", closedOnly, closed);
  const r = await night();
  assert.equal(r.offered, 0);
  assert.deepEqual(await proposals(), []);
});

test("part_of has its own cap, and a pair the mind rejected is not offered again", async () => {
  const tova = await freshEntity();
  const journals: number[] = [];
  const ev = await event("the picnic", { people: [tova] });
  for (let i = 0; i < 4; i++) {
    const j = await journal(`afternoon ${i}`, 0);
    await about("journals", j, tova);
    journals.push(j);
  }
  assert.equal(LINK_PART_OF_NIGHTLY, 2);
  assert.equal((await night()).offered, LINK_PART_OF_NIGHTLY);
  const [first] = await proposals();
  await tend({ action: "reject", proposal_id: first.id });
  await night("on", nextNight(1));
  await night("on", nextNight(2));
  const all = await proposals();
  assert.equal(all.filter((p) => p.pair_key === first.pair_key).length, 1, "never again");
  assert.equal(all.length, 4, "the other three, and the first once");
  assert.equal(new Set(all.map((p) => p.pair_key)).size, 4);
  assert.ok(journals.length === 4 && ev > 0);
});

// ---------------------------------------------------------------------------
// 6. The mind judges: a few at a time, nothing piled on
// ---------------------------------------------------------------------------

/** A pending offer of two observations, made by hand with a confidence. */
async function pendingOffer(confidence: number): Promise<number> {
  const e = await freshEntity();
  const a = await obs(e, `newer ${seq}`, 1);
  const b = await obs(e, `older ${seq}`, 100);
  return (await rows<{ id: number }>(`
    INSERT INTO daemon_proposals (proposal_type, from_obs_id, to_obs_id, from_entity_id, to_entity_id, reason, confidence, detail)
    VALUES ('link', $1, $2, $3, $3, 'close and later', $4, $5::jsonb) RETURNING id`,
  [a, b, e, confidence, JSON.stringify({ kind: "continues", features: {}, model: WORKERS_EMBEDDING_MODEL, version: "v2" })]))[0].id;
}

test("a tend shows a hard cap of link offers, the strongest first, and says how many wait", async () => {
  const ids: Array<[number, number]> = [];
  for (const c of [0.62, 0.9, 0.7, 0.85, 0.65, 0.95, 0.75, 0.8]) ids.push([c, await pendingOffer(c)]);
  assert.equal(LINK_OFFERS_PER_TEND, 5);
  const shown = (out: string) => [...out.matchAll(/\*\*#(\d+)\*\* observation/g)].map((m) => Number(m[1]));
  const out = await tend();
  const top = [...ids].sort((a, b) => b[0] - a[0]).slice(0, 5).map(([, id]) => id);
  assert.deepEqual(shown(out), top, "the five strongest, strongest first");
  assert.match(out, /Links the daemon found \(5\)/);
  assert.match(out, /5 of 8 link offers are shown; the rest wait, still pending/);
  assert.equal((await linkOffersSection(t.env)).count, 5);
  // Answering some brings the next into view; nothing is lost, nothing is expired by being unshown.
  await tend({ action: "reject", proposal_id: top[0] });
  await tend({ action: "reject", proposal_id: top[1] });
  const again = shown(await tend());
  assert.equal(again.length, 5);
  assert.deepEqual(again.slice(0, 3), top.slice(2));
  assert.equal(Number((await rows<{ n: string }>(`SELECT COUNT(*) AS n FROM daemon_proposals WHERE status = 'pending'`))[0].n), 6);
});

test("the nightly allowance falls as the link offers waiting grow, rounded up, to nothing at their cap", () => {
  // Audit 5, finding 2: the link queue against LINK_PENDING_CAP (20), not every kind against 200, which hit 0 at 160.
  assert.deepEqual([0, 1, 3, 4, 10, 16, 19, 20, 5000].map(nightlyOfferLimit), [5, 5, 5, 4, 3, 1, 1, 0, 0]);
  assert.equal(nightlyOfferLimit(0), LINK_OFFER_NIGHTLY);
  assert.equal(nightlyOfferLimit(LINK_PENDING_CAP), 0);
  assert.equal(nightlyOfferLimit(Number.NaN), LINK_OFFER_NIGHTLY, "an unreadable queue is read as empty, as the night always did");
});

/** `n` link offers already waiting (reason 'backlog'), or, with `kind`, `n` waiting of another kind. */
async function backlog(n: number, kind = "link"): Promise<void> {
  const e = await freshEntity();
  for (let i = 0; i < n; i++) {
    await rows(`INSERT INTO daemon_proposals (proposal_type, from_entity_id, to_entity_id, reason, confidence) VALUES ($2, $1, $1, 'backlog', 0.5)`, [e, kind]);
  }
}
/** The link offers the night made (the backlog left out). */
const pending = async () => Number((await rows<{ n: string }>(`SELECT COUNT(*) AS n FROM daemon_proposals WHERE status = 'pending' AND proposal_type = 'link' AND reason <> 'backlog'`))[0].n);

test("a mind with a full link queue is offered nothing, of any kind, and what could not be offered is left unweighed", async () => {
  await backlog(LINK_PENDING_CAP);
  for (let k = 0; k < 3; k++) await journalPair(k);
  const e = await freshEntity();
  const l = await lesson(2);
  const j = await journal("kettle", 6);
  await about("lessons", l, e);
  await about("journals", j, e);
  const ev = await event("tea", { people: [e] });
  const jj = await journal("tea day", 0);
  await about("journals", jj, e);
  const r = await night();
  assert.equal(r.offered, 0);
  assert.equal(await pending(), 0);
  assert.equal(r.stopped, "pending_cap");
  // Two journals here were made with no stored vector: they are remembered as looked at (as an observation's are), and nothing else is judged.
  assert.deepEqual((await pairJudgments()).filter((x) => x.chosen !== "no_vector"), [], "nothing was judged: it is all found again when there is room");
  assert.ok(ev > 0);
  // The queue cleared: the same night's pairs are offered then.
  await t.db.exec(`DELETE FROM daemon_proposals WHERE reason = 'backlog'`);
  assert.ok((await night()).offered > 0);
});

test("a mind that is behind is offered fewer: four fifths of the cap, one a night, never more than the allowance, whatever the source", async () => {
  await backlog(16);
  assert.equal(nightlyOfferLimit(16), 1);
  for (let k = 0; k < 4; k++) await journalPair(k);
  const tova = await freshEntity();
  await event("tea", { people: [tova] });
  const jj = await journal("tea day", 0);
  await about("journals", jj, tova);
  const r = await night();
  assert.equal(r.offered, 1);
  assert.equal(await pending(), 1);
  assert.equal((await night()).offered, 0, "the same night, another tick: the allowance is spent");
  assert.equal(await pending(), 1);
});

test("the observation offers obey the same allowance: none at a full queue, and they are not piled on", async () => {
  await backlog(LINK_PENDING_CAP);
  const e = await freshEntity();
  const older = await obs(e, "the latch jammed", 24 * 20);
  const newer = await obs(e, "the hinge mended", 24);
  await vec("obs", older, at(0, 0.9), e);
  await vec("obs", newer, at(0, 1), e);
  const r = await night();
  assert.equal(r.offered, 0);
  assert.equal(r.stopped, "pending_cap");
  assert.deepEqual((await proposals()).filter((p) => p.reason !== "backlog"), []);
});

test("audit 5: a full queue of other kinds (the co-surface pass's 200) no longer starves the night's link offers", async () => {
  await backlog(PROPOSAL_PENDING_CAP, "resonance");
  for (let k = 0; k < 8; k++) await journalPair(k);
  const r = await night();
  assert.equal(r.offered, LINK_OFFER_NIGHTLY);
});

test("a mind with an empty queue is offered what it always was, up to the night's five", async () => {
  for (let k = 0; k < 8; k++) await journalPair(k);
  const r = await night();
  assert.equal(r.offered, LINK_OFFER_NIGHTLY);
  assert.equal(r.stopped, "offers_tonight");
});

// ---------------------------------------------------------------------------
// The switches
// ---------------------------------------------------------------------------

test("shadow counts what it would offer and offers nothing: judgments only, kept for 'on' to weigh again", async () => {
  await journalPair(0);
  const tova = await freshEntity();
  const ev = await event("tea", { people: [tova] });
  const jj = await journal("tea day", 0);
  await about("journals", jj, tova);
  const l = await lesson(2);
  const j = await journal("kettle", 6);
  const e = await freshEntity();
  await about("lessons", l, e);
  await about("journals", j, e);
  const r = await night("shadow");
  assert.equal(r.offered, 0);
  assert.ok(r.weighed >= 3, `${r.weighed} weighed`);
  assert.deepEqual(await proposals(), []);
  assert.deepEqual(await links(), []);
  const judged = await pairJudgments();
  assert.ok(judged.every((x) => x.cited.mode === "shadow" && x.rule_did === "kept"));
  assert.deepEqual([...new Set(judged.filter((x) => x.chosen !== "no_pair").map((x) => x.cited.source))].sort(), ["about_close", "event_part_of", "journals"]);
  // The mind sees one line, in its health, counting them.
  await setMode("shadow");
  const line = await nightLinksShadowLine(t.env);
  assert.match(String(line), /Night links \(shadow\): \d+ pairs weighed, \d+ would have been offered this week/);
  assert.ok(Number(/(\d+) pairs weighed/.exec(String(line))![1]) >= 3);
  // The same night in shadow again weighs nothing twice; switched on, the pairs only shadow had seen are weighed again and offered.
  const again = await night("shadow");
  assert.equal(again.weighed, 0);
  await setMode("on");
  assert.equal(await readNightLinksMode(t.env, { fresh: true }), "on");
  const on = await night("on", nextNight(1));
  assert.ok(on.offered >= 3, `${on.offered} offered`);
  assert.ok(ev > 0);
});

test("with night_links off nothing of the new kinds is read; with links off the observation offers are all there is", async () => {
  await setSetting("links", false);
  await journalPair(0);
  const e = await freshEntity();
  const o = await obs(e, "the latch jammed", 24 * 20);
  const n = await obs(e, "the hinge mended", 24);
  await vec("obs", o, at(5, 0.9), e);
  await vec("obs", n, at(5, 1), e);
  const r = await night();
  assert.equal(r.offered, 1, "the observation pair, as it always was");
  const [p] = await proposals();
  assert.deepEqual([p.pair_key, p.from_obs_id, p.to_obs_id], [null, n, o]);
  assert.deepEqual(await pairJudgments(), []);
  assert.equal((await rows(`SELECT 1 FROM night_link_cursor`)).length, 0);
  await setMode(null);
  assert.equal(await readNightLinksMode(t.env, { fresh: true }), "off");
  assert.match(await tend(), /Waiting for your answer \(0\)/, "off shows none");
});

test("audit 5, finding 6: about_close holds to the same 0.6 bar: a light pair far apart in time is kept, not offered", async () => {
  const e = await freshEntity();
  // Weights 0.6, 40 hours apart: 0.6 x (1 - 0.3 x 40/48) = 0.45.
  const l = await lesson(46);
  const j = await journal("the kettle boiled dry", 6);
  await about("lessons", l, e, { weight: 0.6 });
  await about("journals", j, e, { weight: 0.6 });
  const r = await night();
  assert.equal(r.offered, 0);
  const kept = (await pairJudgments()).filter((x) => x.cited.source === "about_close");
  assert.equal(kept.length, 1);
  assert.equal(kept[0].rule_did, "kept");
});
