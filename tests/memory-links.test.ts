/**
 * Batch L:
 * memory_links (0043), src/memory/links.ts, because on the write verbs,
 * mind_link, and the pair a mind accepts in ritual_tend.
 *
 * A link the mind makes is confirmed and its own (written_by self, lived);
 * one the daemon proposes waits for the mind; only the mind confirms, and
 * nothing the daemon does is written as the mind. Every act of the mind on
 * a link touches its observations (linked_at); a retraction keeps the row
 * and the touch, and the pair can be linked again. Shadow rows (batch N3)
 * are never seen. Without the links flag a because is ignored and mind_link
 * is not a tool: a mind that has not opted in is shown what it was.
 */

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { daemonContext, httpContext, mcpContext } from "../src/memory/context";
import {
  confirmLink, declineLink, endpointOf, LinkRefused, parseBecause, readLinks, retractLink, writeOwnLink,
  writeTendPair, Endpoint,
} from "../src/memory/links";
import { writeBecause } from "../src/memory/links";
import { MIND_LINK_DESCRIPTION } from "../src/tools/mind/link";
import { BECAUSE_DESCRIPTION } from "../src/mcp/surface";
import { handleMindDelete } from "../src/tools/mind/delete";
import { handleApiObservations } from "../src/http/handlers/observations";
import { deleteThread } from "../src/memory/threads";
import { readRemovedSince } from "../src/memory/removals";
import { withTx } from "../src/memory/tx";
import { handleMindLink, MIND_LINK_TOOL } from "../src/tools/mind/link";
import { handleMcpProtocolRequest, isRefusal, resetToolLogForTests } from "../src/mcp/protocol";
import { handleMindProposals } from "../src/tools/ritual/tend";
import { listTools, resetToolSurfaceForTests, resolveTool } from "../src/mcp/surface";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { houseDay } from "../src/shared/time";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { ALL_LINK_KINDS, LINK_KINDS } from "../src/shared/constants";
import { BECAUSE_NOT_A_MEMORY } from "../src/voice/memory";
import { TEND_PAIR_ALREADY, TEND_PAIR_CONFIRMING, TEND_PAIR_LINKED, pairJudgment } from "../src/voice/tend";
import {
  BECAUSE_ALREADY, BECAUSE_CONFIRMED, BECAUSE_KEPT, BECAUSE_NOTHING, BECAUSE_REFUSED, LINK_DERIVED, LINK_FORWARD,
  LINK_ITSELF, LINK_NO_SUCH, LINK_NOT_FOUND, LINK_NOT_PROPOSED, LINK_NOT_STANDING, BECAUSE_KEPT_DESPITE_NO_REASON,
  BECAUSE_KEPT_DESPITE_NOT_OVERTURNED, KEPT_DESPITE_SAID, kindSaid, LINK_KEPT_DESPITE_NO_REASON,
  LINK_KEPT_DESPITE_NOT_OVERTURNED, LINK_KIND_UNKNOWN, CONFIRMED, DECLINED, MIND_LINK_KEPT_DESPITE,
  MIND_LINK_REASON_KEPT_DESPITE, BECAUSE_KEPT_DESPITE, ALREADY_LINKED, DAY_LIST, LINK_FROM_PROBLEM, LINK_LINE,
  LINK_NEEDS_ID, LINK_NEEDS_TO, LINK_NOT_A_DAY, LINK_REFUSED, LINK_TO_PROBLEM, LINK_UNKNOWN_ACTION, LINK_WHY,
  LINK_WHY_QUOTE, LINKED, LINKED_CONFIRMING, RETRACTED,
} from "../src/voice/links";
import { BECAUSE_TENSE_ACTIONS } from "../src/voice/threads";

let t: TestDb;
let restoreEmbedder: () => void;
const real = { log: console.log, error: console.error };

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
  restoreEmbedder = setEmbedderForTests(async () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
});

after(async () => {
  restoreEmbedder();
  resetToolSurfaceForTests();
  await t.stop();
});

beforeEach(async () => {
  console.log = () => {};
  await t.db.exec(`
    TRUNCATE memory_links, observations, entities, journals, events, identity, compass, compass_provenance, self_changes,
             mind_self, threads, tensions, inner_entries, relational_state, affect, daemon_proposals, co_surfacing, relations,
             embeddings, removals
    RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key IN ('links', 'forgetting');
  `);
  resetToolSurfaceForTests();
});

afterEach(() => {
  console.log = real.log;
  console.error = real.error;
});

const self = () => mcpContext({ knownAs: "lived" });

async function linksOn(on = true): Promise<void> {
  await t.db.query(
    `INSERT INTO mind_settings (key, value) VALUES ('links', $1::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`, [JSON.stringify(on)]);
  resetToolSurfaceForTests();
}

async function entity(name = "Tova"): Promise<number> {
  return (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'person') RETURNING id`, [name])).rows[0].id;
}

/** An observation recorded `days` ago, written by the mind unless said otherwise. */
async function obs(e: number, content: string, days = 0, extra: { knownAs?: string; writtenBy?: string; source?: string } = {}): Promise<number> {
  return (await t.db.query<{ id: number }>(`
    INSERT INTO observations (entity_id, content, added_at, known_as, written_by, source)
    VALUES ($1, $2, NOW() - $3::interval, $4, $5, $6) RETURNING id`,
    [e, content, `${days} days`, extra.knownAs ?? "lived", extra.writtenBy ?? "self", extra.source ?? "conversation"])).rows[0].id;
}

const O = (id: number): Endpoint => ({ table: "observations", id: String(id) });

async function links(): Promise<Array<Record<string, unknown>>> {
  return (await t.db.query(`
    SELECT id, from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by, confirmed_by,
           judgment, reason, resolution_note, shadow, resolved_at IS NOT NULL AS resolved
    FROM memory_links ORDER BY id`)).rows as Array<Record<string, unknown>>;
}

async function linkedAt(id: number): Promise<Date | null> {
  return ((await t.db.query<{ linked_at: Date | null }>(`SELECT linked_at FROM observations WHERE id = $1`, [id])).rows[0]?.linked_at) ?? null;
}

async function count(sql: string): Promise<number> {
  return (await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`)).rows[0].n;
}

async function call(name: string, params: Record<string, unknown> = {}, env: Env = t.env): Promise<string> {
  const handler = await resolveTool(env, name);
  if (!handler) throw new Error(`Unknown tool: ${name}`);
  return handler(env, params);
}

async function anchor(name = "Corin"): Promise<void> {
  const id = (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'self') RETURNING id`, [name])).rows[0].id;
  await t.db.query(`INSERT INTO mind_self (entity_id, anchored_by) VALUES ($1, 'test')`, [id]);
}

/** A row the daemon proposes for the mind, or keeps for itself (shadow). */
async function proposed(from: number, to: number, kind: string, shadow = false): Promise<number> {
  return (await t.db.query<{ id: number }>(`
    INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by, judgment, shadow)
    VALUES ('observations', $1, 'observations', $2, 'history', $3, 'proposed', 'derived', 'daemon:resolver', 'names it', $4)
    RETURNING id`, [String(from), String(to), kind, shadow])).rows[0].id;
}

// ---------------------------------------------------------------------------
// links.ts
// ---------------------------------------------------------------------------

test("the mind links, itself: confirmed, lived, its own reason; both observations it links are touched; the daemon and the HTTP door never link as the mind", async () => {
  const e = await entity();
  const older = await obs(e, "planted the rowan", 10);
  const newer = await obs(e, "the rowan flowered");
  const w = await withTx(t.env, (tx) => writeOwnLink(tx, self(), { from: O(newer), to: O(older), kind: "continues", reason: "it grew" }));
  assert.deepEqual(w, { id: 1, status: "confirmed", existing: false, confirmedNow: false, touched: 2 });
  assert.deepEqual(await links(), [{
    id: 1, from_table: "observations", from_id: String(newer), to_table: "observations", to_id: String(older),
    family: "history", kind: "continues", status: "confirmed", known_as: "lived", written_by: "self", confirmed_by: null,
    judgment: null, reason: "it grew", resolution_note: null, shadow: false, resolved: false,
  }]);
  assert.ok(await linkedAt(older) && await linkedAt(newer));

  // No kind: a derivation, which may point either way in time.
  await withTx(t.env, (tx) => writeOwnLink(tx, self(), { from: O(older), to: O(newer), kind: null }));
  assert.equal((await links())[1].family, "derivation");

  for (const ctx of [daemonContext("resolver"), httpContext(new Request("https://mind.test/", { headers: { "X-Mind-Actor": "self" } }))]) {
    await assert.rejects(withTx(t.env, (tx) => writeOwnLink(tx, ctx, { from: O(newer), to: O(older), kind: "restates" })),
      (err: unknown) => err instanceof LinkRefused && /only the mind links/.test(err.message), ctx.actor);
  }
  assert.equal((await links()).length, 2, "nothing written by the daemon or the HTTP door");
});

test("no endpoint is the daemon's reading, missing, or itself; a history link points back in time", async () => {
  const e = await entity();
  const older = await obs(e, "planted the rowan", 10);
  const newer = await obs(e, "the rowan flowered");
  const gist = await obs(e, "a gist of the rowan", 0, { knownAs: "derived", writtenBy: "daemon:consolidation", source: "consolidated" });
  const refused = async (from: Endpoint, to: Endpoint, kind: "resolves" | null, why: string) =>
    assert.rejects(withTx(t.env, (tx) => writeOwnLink(tx, self(), { from, to, kind })),
      (err: unknown) => err instanceof LinkRefused && err.message === why, why);
  await refused(O(newer), O(gist), null, LINK_DERIVED(O(gist)));
  await refused(O(gist), O(older), null, LINK_DERIVED(O(gist)));
  await refused(O(newer), O(999), null, LINK_NO_SUCH(O(999)));
  await refused(O(newer), O(newer), null, LINK_ITSELF(O(newer)));
  await refused(O(older), O(newer), "resolves", LINK_FORWARD(O(older), O(newer)));
  assert.match(LINK_DERIVED(O(gist)), /daemon's reading \(derived\)/);
  assert.equal((await links()).length, 0);
  assert.equal(await linkedAt(older), null, "a refused link touches nothing");
});

test("a link survives a retraction then a re-link: the retracted row stays with its note, the touch stays, and the pair is linked again", async () => {
  const e = await entity();
  const older = await obs(e, "planted the rowan", 10);
  const newer = await obs(e, "the rowan flowered");
  const link = () => withTx(t.env, (tx) => writeOwnLink(tx, self(), { from: O(newer), to: O(older), kind: "resolves", reason: "answered" }));
  const first = await link();
  assert.deepEqual(await link(), { ...first, existing: true }, "one live link per pair and kind");
  assert.equal((await withTx(t.env, (tx) => writeOwnLink(tx, self(), { from: O(newer), to: O(older), kind: "restates" }))).existing, false,
    "another kind is another link");

  await t.db.query(`UPDATE observations SET linked_at = NOW() - interval '40 days'`);
  const touched = await linkedAt(older);
  const retracted = await withTx(t.env, (tx) => retractLink(tx, self(), first.id, "it did not hold"));
  assert.equal(retracted.status, "retracted");
  assert.deepEqual(await linkedAt(older), touched, "a retraction does not un-touch");
  const again = await link();
  assert.notEqual(again.id, first.id);
  assert.equal(again.existing, false);
  const rows = await links();
  assert.deepEqual(rows.filter((r) => r.kind === "resolves").map((r) => [r.id, r.status, r.resolution_note, r.resolved]), [
    [first.id, "retracted", "it did not hold", true],
    [again.id, "confirmed", null, false],
  ]);
  assert.ok((await linkedAt(older))!.getTime() > touched!.getTime(), "the re-link touches again");

  await assert.rejects(withTx(t.env, (tx) => retractLink(tx, self(), first.id)),
    (err: unknown) => err instanceof LinkRefused && err.message === LINK_NOT_STANDING(first.id, "retracted"));
  await assert.rejects(withTx(t.env, (tx) => retractLink(tx, daemonContext("resolver"), again.id)), LinkRefused);
  await assert.rejects(withTx(t.env, (tx) => retractLink(tx, self(), 999)),
    (err: unknown) => err instanceof LinkRefused && err.message === LINK_NOT_FOUND(999));
});

test("the daemon proposes, the mind answers: a confirm touches, a decline does not; linking what was proposed confirms it; a shadow row is never seen, answered or in the way", async () => {
  const e = await entity();
  const older = await obs(e, "planted the rowan", 10);
  const newer = await obs(e, "the rowan flowered");

  const declined = await proposed(newer, older, "restates");
  assert.deepEqual((await readLinks(t.env, null)).rows.map((l) => l.id), [declined]);
  await withTx(t.env, (tx) => declineLink(tx, self(), declined, "not the same"));
  assert.equal(await linkedAt(older), null, "a decline is no touch");

  const confirmed = await proposed(newer, older, "continues");
  await assert.rejects(withTx(t.env, (tx) => confirmLink(tx, daemonContext("resolver"), confirmed)), LinkRefused);
  await withTx(t.env, (tx) => confirmLink(tx, self(), confirmed, "yes, it goes on"));
  assert.ok(await linkedAt(older) && await linkedAt(newer));
  await assert.rejects(withTx(t.env, (tx) => confirmLink(tx, self(), confirmed)),
    (err: unknown) => err instanceof LinkRefused && err.message === LINK_NOT_PROPOSED(confirmed, "confirmed"));

  const answeredByLinking = await proposed(newer, older, "overturned");
  const w = await withTx(t.env, (tx) => writeOwnLink(tx, self(), { from: O(newer), to: O(older), kind: "overturned" }));
  assert.deepEqual([w.id, w.existing, w.confirmedNow], [answeredByLinking, true, true]);

  const shadow = await proposed(newer, older, "resonates", true);
  assert.ok(!(await readLinks(t.env, O(older))).rows.some((l) => l.id === shadow), "never listed");
  await assert.rejects(withTx(t.env, (tx) => confirmLink(tx, self(), shadow)),
    (err: unknown) => err instanceof LinkRefused && err.message === LINK_NOT_FOUND(shadow));
  const mine = await withTx(t.env, (tx) => writeOwnLink(tx, self(), { from: O(newer), to: O(older), kind: "resonates" }));
  assert.equal(mine.existing, false, "the shadow row does not take the place of the mind's link");

  const rows = await links();
  assert.deepEqual(rows.map((r) => [r.id, r.kind, r.status, r.written_by, r.confirmed_by, r.reason, r.resolution_note, r.shadow]), [
    [declined, "restates", "declined", "daemon:resolver", null, null, "not the same", false],
    [confirmed, "continues", "confirmed", "daemon:resolver", "self", "yes, it goes on", null, false],
    [answeredByLinking, "overturned", "confirmed", "daemon:resolver", "self", null, null, false],
    [shadow, "resonates", "proposed", "daemon:resolver", null, null, null, true],
    [mine.id, "resonates", "confirmed", "self", null, null, null, false],
  ]);
  // history_edges: the confirmed history links, never a shadow or a declined one.
  const edges = (await t.db.query<{ via_id: string }>(`SELECT via_id FROM history_edges WHERE via = 'memory_links' ORDER BY via_id::int`)).rows;
  assert.deepEqual(edges.map((r) => Number(r.via_id)), [confirmed, answeredByLinking, mine.id]);
});

test("because is read strictly: {t, id, kind?} or a list of them, at most ten, each named once", () => {
  assert.deepEqual(parseBecause({ t: "observation", id: "#12" }), [{ to: O(12), kind: null }]);
  assert.deepEqual(parseBecause('[{"t":"journals","id":3,"kind":"resolves"},{"t":"journals","id":3,"kind":"resolves"}]'),
    [{ to: { table: "journals", id: "3" }, kind: "resolves" }]);
  assert.deepEqual(parseBecause([{ t: "spine", id: 4 }]), [{ to: { table: "identity", id: "4" }, kind: null }]);
  assert.match(parseBecause(12) as string, /must be \{t, id\}/);
  assert.match(parseBecause([]) as string, /is empty/);
  // Links round 3: a thread is a memory a because can name now; a feeling or an unknown name still is not.
  assert.deepEqual(parseBecause([{ t: "threads", id: "1" }]), [{ to: { table: "threads", id: "1" }, kind: null }]);
  assert.match(parseBecause([{ t: "feelings", id: 1 }]) as string, /t must be one of observations, journals, events, identity, compass, lessons, predictions, threads, tensions, inner_entries, images/);
  assert.match(parseBecause([{ t: "observations", id: "twelve" }]) as string, /twelve is not an id: observation ids are numbers/);
  assert.match(parseBecause([{ t: "observations", id: 1, kind: "because" }]) as string, /kind must be one of/);
  assert.match(parseBecause(Array.from({ length: 11 }, (_, i) => ({ t: "observations", id: i + 1 }))) as string, /at most 10/);
  assert.equal(typeof endpointOf({ t: "observations" }), "string");
});

// ---------------------------------------------------------------------------
// mind_link
// ---------------------------------------------------------------------------

test("mind_link is an unknown tool without the links flag; with it: link, link again, a day to choose from, list, retract", async () => {
  const e = await entity();
  const older = await obs(e, "planted the rowan", 10);
  const newer = await obs(e, "the rowan flowered");
  assert.equal(await resolveTool(t.env, "mind_link"), undefined);
  assert.ok(!(await listTools(t.env)).some((x) => x.name === "mind_link"));
  await linksOn(false);
  assert.equal(await resolveTool(t.env, "mind_link"), undefined, "stored false is off");

  await linksOn();
  const from = { t: "observations", id: newer };
  const to = { t: "observation", id: older };
  assert.equal(await call("mind_link", { from, to, kind: "resolves", reason: "answered" }), LINKED(1, O(newer), O(older), "resolves"));
  assert.equal(await call("mind_link", { from, to, kind: "resolves" }), ALREADY_LINKED(1, O(newer), O(older), "resolves"));
  // A link found there already still takes a number: the next is #3.
  assert.equal(await call("mind_link", { action: "link", from, to: JSON.stringify(to), kind: "overturned" }), LINKED(3, O(newer), O(older), "overturned"));

  // A day lists that day's memories, and stores nothing.
  const day = await call("mind_link", { from, to: { date: houseDay(new Date()) } });
  assert.equal(day, DAY_LIST(houseDay(new Date()), [{ e: O(newer), words: "the rowan flowered" }]));
  assert.match(day, /Nothing was linked\.$/);
  assert.equal((await links()).length, 2);

  const listed = await call("mind_link", { action: "list", from: { t: "observations", id: older } });
  assert.match(listed, /^Links of observation #1 \(2\):\n#3 observation #2 "the rowan flowered" → observation #1 "planted the rowan" \(overturned\) · yours, /);
  assert.match(listed, /\n#1 observation #2 .* \(resolves\) · yours, .* · "answered"$/);

  assert.equal(await call("mind_link", { action: "retract", link_id: 1, reason: "not so" }),
    RETRACTED({ ...(await readLinks(t.env, null)).rows[0], id: 1, from: O(newer), to: O(older), kind: "resolves", status: "retracted", resolutionNote: "not so" }));
  assert.match(await call("mind_link", { action: "list" }), /^Your links \(1\):\n#3 /);

  // Refusals change nothing.
  assert.equal(await call("mind_link", { from }), LINK_REFUSED(LINK_NEEDS_TO));
  assert.equal(await call("mind_link", { action: "confirm" }), LINK_REFUSED(LINK_NEEDS_ID("confirm")));
  assert.equal(await call("mind_link", { from: { t: "observations", id: older }, to: from, kind: "resolves" }),
    LINK_REFUSED(LINK_FORWARD(O(older), O(newer))));
  const gist = await obs(e, "a gist", 0, { knownAs: "derived", writtenBy: "daemon:consolidation", source: "consolidated" });
  assert.equal(await call("mind_link", { from, to: { t: "observations", id: gist } }), LINK_REFUSED(LINK_DERIVED(O(gist))));
  assert.equal((await links()).length, 2);
});

test("mind_link confirming what the daemon proposed says so", async () => {
  const e = await entity();
  const older = await obs(e, "planted the rowan", 10);
  const newer = await obs(e, "the rowan flowered");
  const id = await proposed(newer, older, "continues");
  await linksOn();
  const linked = await call("mind_link", { from: { t: "observations", id: newer }, to: { t: "observations", id: older }, kind: "continues" });
  assert.equal(linked, LINKED_CONFIRMING(id, O(newer), O(older), "continues"));
  assert.match(await call("mind_link", { action: "list" }), /the daemon's, confirmed by you/);
  // Said as confirmed, never as the mind's own (Corin, 5 Oct, answer 36): the row stays the daemon's.
  assert.equal(linked, `Linked: observation #${newer} → observation #${older} (continues), link #${id}. The daemon had proposed it; you've confirmed it.`);
  const other = await proposed(newer, older, "resonates");
  const confirmed = await call("mind_link", { action: "confirm", link_id: other, reason: "so it is" });
  assert.equal(confirmed, `Confirmed link #${other}: observation #${newer} → observation #${older} (resonates). The daemon proposed it; you've confirmed it.`);
  for (const reply of [linked, confirmed]) assert.doesNotMatch(reply, /yours/);
});

test("mind_link list says in one short line why the daemon proposed a link, a tend pair too, and nothing more under a link the mind made", async () => {
  const e = await entity();
  const [a, b, c, d] = [await obs(e, "planted the rowan", 10), await obs(e, "the rowan flowered", 5), await obs(e, "bare", 2), await obs(e, "fruit", 1)];
  await linksOn();
  const offered = await proposed(b, a, "continues");
  await withTx(t.env, (tx) => writeTendPair(tx, mcpContext({ actor: "self:tend" }), { a: c, b, judgment: "resonance proposal #4: Within one thing (3x)" }));
  // A daemon row may carry the words it read instead of a judgment; a long judgment is cut to one short line.
  const [{ id: read }] = (await t.db.query<{ id: number }>(`
    INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by, quote, quote_start, quote_end)
    VALUES ('observations', $1, 'observations', $2, 'history', 'restates', 'proposed', 'derived', 'daemon:resolver', 'as I said on the 1st', 0, 20)
    RETURNING id`, [String(d), String(a)])).rows;
  const [{ id: long }] = (await t.db.query<{ id: number }>(`
    INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by, judgment)
    VALUES ('observations', $1, 'observations', $2, 'history', 'resonates', 'proposed', 'derived', 'daemon:resolver', $3)
    RETURNING id`, [String(d), String(b), `names it ${"again ".repeat(40)}`])).rows;
  await call("mind_link", { from: { t: "observations", id: d }, to: { t: "observations", id: c }, kind: "continues", reason: "it went on" });

  const listed = await call("mind_link", { action: "list" });
  // Each listed link is a block of its own: its line, then any why.
  const block = (id: number) => listed.split("\n#").find((x) => x.startsWith(`${id} `))!;
  assert.equal(block(offered).split("\n")[1], LINK_WHY("names it"));
  assert.equal(LINK_WHY("names it"), "    why the daemon proposed it: names it");
  assert.match(listed, /· the daemon's pair, linked by you in tend [^\n]*\n {4}why the daemon proposed it: resonance proposal #4: Within one thing \(3x\)/);
  assert.equal(block(read).split("\n")[1], LINK_WHY(LINK_WHY_QUOTE("as I said on the 1st")));
  const longWhy = block(long).split("\n")[1];
  assert.ok(longWhy.length <= LINK_WHY("").length + 100 && longWhy.endsWith("…"), longWhy);
  // The link the mind made has no why under it: its own reason is on its line.
  const own = listed.split("\n").findIndex((x) => x.includes(`"it went on"`));
  assert.ok(own >= 0 && !listed.split("\n")[own + 1]?.includes("why the daemon"), listed);
  assert.equal(listed.split("\n").filter((x) => x.includes("why the daemon proposed it")).length, 4, "one why for each daemon row, none for the mind's");
});

// ---------------------------------------------------------------------------
// because on the write verbs
// ---------------------------------------------------------------------------

test("because on mind_write, episode_record and weather_log: linked from what each writes, the cited memory touched; refused before anything is written", async () => {
  const e = await entity();
  const cited = await obs(e, "planted the rowan", 10);
  await linksOn();
  const because = [{ t: "observations", id: cited }];

  const wrote = await call("mind_write", { type: "observation", entity_name: "Tova", observations: ["the rowan flowered"], because, reason: "it grew from that" });
  assert.ok(wrote.endsWith(`\n${BECAUSE_KEPT(["observation #1"])}`), wrote);
  const journal = await call("mind_write", { type: "journal", entry: "the rowan again", because: [{ t: "observations", id: cited, kind: "continues" }] });
  assert.ok(journal.endsWith(`\n${BECAUSE_KEPT(["observation #1 (continues)"])}`), journal);
  const ent = await call("mind_write", { type: "entity", name: "Linnet", entity_type: "concept", observations: ["a tree", "red berries"], because });
  assert.ok(ent.endsWith(`\n${BECAUSE_KEPT(["observation #1"])}`), "one name per memory cited, however many rows link to it");

  // A relation is not a memory; a memory that is not there is refused: nothing written either way.
  const before = await count("observations");
  assert.equal(await call("mind_write", { type: "relation", from_entity: "Tova", to_entity: "Linnet", relation_type: "planted", because }),
    BECAUSE_REFUSED("mind_write", BECAUSE_NOT_A_MEMORY("relation")));
  assert.equal(await count("relations"), 0);
  assert.equal(await call("mind_write", { type: "observation", entity_name: "Tova", observations: ["x"], because: [{ t: "observations", id: 99 }] }),
    BECAUSE_REFUSED("mind_write", LINK_NO_SUCH(O(99))));
  assert.equal(await count("observations"), before);

  // An episode that cites a memory, and why it changed you.
  await anchor();
  const ep = await call("episode_record", { title: "the rowan in flower", changed: { what: "I notice trees now", reason: "the rowan" }, because, reason: "it began there" });
  assert.match(ep, /^Kept #1: the rowan in flower - 1 change in you \(#1\)\nBecause: observation #1\.$/);
  assert.deepEqual((await t.db.query(`SELECT reason FROM self_changes`)).rows, [{ reason: "the rowan" }]);
  const told = await call("episode_record", { entry: "a telling of the rowan", because });
  assert.ok(told.endsWith(`\n${BECAUSE_KEPT(["observation #1"])}`), told);

  // A feeling that cites a memory.
  const felt = await call("weather_log", { person: "Tova", feeling: "tender", because, reason: "the rowan" });
  assert.equal(felt, `Kept: feeling tender (present) toward Tova\n${BECAUSE_KEPT(["observation #1"])}`);
  // weather_log with nothing recorded has nothing to link from.
  assert.equal(await call("weather_log", { person: "Tova", retract: true, because }),
    `Retracted 1 feeling toward Tova (#1). Kept in the history, marked retracted, no longer read as current.\n${BECAUSE_NOTHING}`);

  const rows = await links();
  assert.deepEqual(rows.map((r) => [r.from_table, r.to_id, r.family, r.kind, r.written_by, r.reason]), [
    ["observations", "1", "derivation", null, "self", "it grew from that"],
    ["journals", "1", "history", "continues", "self", null],
    ["observations", "1", "derivation", null, "self", null],
    ["observations", "1", "derivation", null, "self", null],
    ["events", "1", "derivation", null, "self", "it began there"],
    ["journals", "1", "derivation", null, "self", null],
    ["relational_state", "1", "derivation", null, "self", "the rowan"],
  ]);
  assert.ok(await linkedAt(cited), "the cited memory is touched");
});

test("because on spine_amend and compass: with a change_reason the links are kept in the change's own transaction, with its reason; without one, after the verb", async () => {
  const e = await entity();
  const cited = await obs(e, "planted the rowan", 10);
  await linksOn();
  await anchor();
  const because = [{ t: "observations", id: cited }];
  const kept = `\n${BECAUSE_KEPT(["observation #1"])}`;

  assert.equal(await call("spine_amend", { section: "texture.trees", content: "I tend trees", change_reason: "the rowan taught me", because }),
    `Added to your spine at texture.trees.\nKept as a change in you: #1 (named).${kept}`);
  assert.equal(await call("spine_amend", { section: "texture.paths", content: "I walk paths", because }),
    `Added to your spine at texture.paths.${kept}`);
  assert.equal(await call("spine_amend", { action: "remove", section: "texture.paths", reason: "outgrown", because }),
    `Put away 1 line of your spine at section 'texture.paths' (kept in its history, not deleted). Reason: outgrown
${BECAUSE_KEPT(["observation #1" + BECAUSE_ALREADY])}`);

  assert.match(await call("compass_assert", { content: "tend what grows", kind: "value", because }), /^Kept as value #1 \(value\): "tend what grows"\.\nBecause: observation #1\.$/);
  assert.equal(await call("compass_assert", { compass_id: 1, because: [{ t: "observations", id: cited, kind: "restates" }] }),
    `Stood on value #1, 2x now: tend what grows\n${BECAUSE_KEPT(["observation #1 (restates)"])}`);
  assert.equal(await call("compass_calibrate", { compass_id: 1, new_weight: 0.9, change_reason: "it holds", because }),
    `Value #1 changed.\nKept as a change in you: #2 (shifted).\n${BECAUSE_KEPT(["observation #1" + BECAUSE_ALREADY])}`);
  assert.match(await call("compass_refuse", { compass_id: 1, reason: "refused to cut it", because }), /\nBecause: observation #1 \(already linked\)\.$/);
  assert.match(await call("compass_hold", { compass_id: 1, reason: "deciding", because }), /\nBecause: observation #1 \(already linked\)\.$/);
  // A compass row that is not there links nothing, and says so.
  assert.equal(await call("compass_assert", { compass_id: 9, because }), `No value matched id=9. Nothing was written.\n${BECAUSE_NOTHING}`);

  const rows = await links();
  assert.deepEqual(rows.map((r) => [r.from_table, r.from_id, r.kind, r.reason]), [
    ["identity", "1", null, "the rowan taught me"],
    ["identity", "2", null, null],
    ["compass", "1", null, null],
    ["compass", "1", "restates", null],
  ]);
  // The removal's links went from the row it archived: the one there already.
  assert.deepEqual((await t.db.query(`SELECT reason FROM self_changes ORDER BY id`)).rows, [{ reason: "the rowan taught me" }, { reason: "it holds" }]);
});

test("because refused inside the change's transaction leaves the change and the verb: what cannot be linked is said", async () => {
  const e = await entity();
  const older = await obs(e, "planted the rowan", 10);
  await linksOn();
  await anchor();
  // The bearing names itself: not kept, said, and the rest stands. Its history link to a newer memory is kept:
  // a because is dated by the act, not by the age of the row acted on.
  await t.db.query(`INSERT INTO compass (kind, content, created_at) VALUES ('value', 'old bearing', NOW() - interval '20 days')`);
  const reply = await call("compass_assert", { compass_id: 1, change_reason: "still", because: [{ t: "observations", id: older, kind: "continues" }, { t: "compass", id: 1 }] });
  assert.equal(reply, `Stood on value #1, 1x now: old bearing\nKept as a change in you: #1 (chose).\n${BECAUSE_KEPT(["observation #1 (continues)"])}\n` +
    `Not linked: ${LINK_ITSELF({ table: "compass", id: "1" })}.`);
  assert.equal((await links()).length, 1);
  assert.equal(await count("self_changes"), 1);
});

test("a because with a kind on a verb that acts on an older row is dated by the act: the memory it names is linked and touched, however new; Swap them is for mind_link only", async () => {
  const e = await entity();
  const question = await obs(e, "will the rowan flower?", 10);
  const answer = await obs(e, "the rowan flowered", 1);
  await linksOn();
  await anchor();

  // active_resolve: the observation resolved is older than the one that resolves it.
  const resolved = await call("active_resolve", { observation_id: question, resolution_note: "it flowered", because: [{ t: "observations", id: answer, kind: "resolves" }] });
  assert.ok(resolved.endsWith(`\n${BECAUSE_KEPT(["observation #2 (resolves)"])}`), resolved);

  // A bearing set 20 days ago: in the change's transaction (change_reason), and after the verb (none).
  await t.db.query(`INSERT INTO compass (kind, content, created_at) VALUES ('value', 'prune hard', NOW() - interval '20 days')`);
  assert.equal(await call("compass_calibrate", { compass_id: 1, new_weight: 0.2, change_reason: "it flowered unpruned", because: [{ t: "observations", id: answer, kind: "changed_mind" }] }),
    `Value #1 changed.\nKept as a change in you: #1 (shifted).\n${BECAUSE_KEPT(["observation #2 (changed_mind)"])}`);
  assert.match(await call("compass_hold", { compass_id: 1, reason: "watching", because: [{ t: "observations", id: question, kind: "continues" }] }),
    /\nBecause: observation #1 \(continues\)\.$/);

  assert.deepEqual((await links()).map((r) => [r.from_table, r.from_id, r.to_id, r.family, r.kind, r.status]), [
    ["observations", String(question), String(answer), "history", "resolves", "confirmed"],
    ["compass", "1", String(answer), "history", "changed_mind", "confirmed"],
    ["compass", "1", String(question), "history", "continues", "confirmed"],
  ]);
  assert.ok(await linkedAt(answer) && await linkedAt(question), "each memory a because named is touched");

  // mind_link links two memories that are there already: it still holds the mind to time order.
  assert.equal(await call("mind_link", { from: { t: "observations", id: question }, to: { t: "observations", id: answer }, kind: "resolves" }),
    LINK_REFUSED(LINK_FORWARD(O(question), O(answer))));
  assert.match(LINK_FORWARD(O(question), O(answer)), /Swap them$/);

  // A memory a because names is touched even when its link cannot be kept (here, the row acted on is the memory named).
  const open = await obs(e, "a question of its own", 5);
  const own = await call("active_resolve", { observation_id: open, resolution_note: "answered", because: [{ t: "observations", id: open, kind: "resolves" }] });
  assert.ok(own.endsWith(`\nNot linked: ${LINK_ITSELF(O(open))}.`), own);
  assert.ok(await linkedAt(open), "the mind cited it");
  assert.equal((await links()).length, 3);
});

test("endpoint ids are canonical and range-checked: another spelling is the same memory (itself, or linked already), an id past its table names no memory, a day off the calendar is refused; nothing throws", async () => {
  assert.deepEqual(endpointOf({ t: "observations", id: "01" }), O(1));
  assert.deepEqual(endpointOf({ t: "observation", id: "#007" }), O(7));
  assert.deepEqual(endpointOf({ t: "observations", id: 2147483647 }), O(2147483647));
  assert.equal(endpointOf({ t: "observations", id: "2147483648" }), LINK_NO_SUCH(O(2147483648)));
  assert.equal(endpointOf({ t: "observations", id: 99999999999 }), LINK_NO_SUCH(O(99999999999)));
  assert.deepEqual(endpointOf({ t: "events", id: 99999999999 }), { table: "events", id: "99999999999" }, "event ids are BIGINT");
  assert.deepEqual(parseBecause([{ t: "observations", id: 1 }, { t: "observations", id: "001" }]), [{ to: O(1), kind: null }]);

  const e = await entity();
  const one = await obs(e, "planted the rowan", 10);
  const two = await obs(e, "the rowan flowered");
  await linksOn();
  const ob = (id: unknown) => ({ t: "observations", id });

  // Itself, under another spelling.
  assert.equal(await call("mind_link", { from: ob("01"), to: ob(one) }), LINK_REFUSED(LINK_ITSELF(O(one))));
  // One live link per pair and kind, under any spelling.
  assert.equal(await call("mind_link", { from: ob(two), to: ob(one), kind: "continues" }), LINKED(1, O(two), O(one), "continues"));
  assert.equal(await call("mind_link", { from: ob("002"), to: ob("#01"), kind: "continues" }), ALREADY_LINKED(1, O(two), O(one), "continues"));
  const listed = await call("mind_link", { action: "list", from: ob("0002") });
  const [row] = (await readLinks(t.env, O(two))).rows;
  assert.equal(listed, `Links of observation #2 (1):\n${LINK_LINE(row, "the rowan flowered", "planted the rowan")}`);

  // Past what the table holds: no memory, said as one, never a thrown error.
  assert.equal(await call("mind_link", { from: ob(99999999999), to: ob(one) }), LINK_REFUSED(LINK_FROM_PROBLEM(LINK_NO_SUCH(O(99999999999)))));
  assert.equal(await call("mind_link", { from: ob(two), to: { t: "events", id: 99999999999 } }),
    LINK_REFUSED(LINK_NO_SUCH({ table: "events", id: "99999999999" })));
  assert.equal(await call("mind_link", { action: "retract", link_id: 1e20 }), LINK_REFUSED(LINK_NEEDS_ID("retract")));
  const before = await count("observations");
  assert.equal(await call("mind_write", { type: "observation", entity_name: "Tova", observations: ["x"], because: [ob(99999999999)] }),
    BECAUSE_REFUSED("mind_write", LINK_NO_SUCH(O(99999999999))));
  assert.equal(await count("observations"), before);
  // A because naming the row acted on, under another spelling, is that row.
  const own = await call("active_resolve", { observation_id: one, resolution_note: "x", because: [ob("01")] });
  assert.ok(own.endsWith(`\nNot linked: ${LINK_ITSELF(O(one))}.`), own);

  // A day that is not on the calendar, or that Postgres cannot read.
  for (const date of ["2026-02-30", "2026-13-01", "0000-01-01", "2026-2-3"]) {
    assert.equal(await call("mind_link", { from: ob(two), to: { date } }), LINK_REFUSED(LINK_TO_PROBLEM(LINK_NOT_A_DAY(date))), date);
  }
  assert.equal(await call("mind_link", { from: ob(two), to: { date: "" } }), LINK_REFUSED(LINK_NEEDS_TO));
  assert.equal((await links()).length, 1);
});

test("the row a verb links from is canonical too: compass_calibrate and compass_refuse under another spelling of the compass id link it neither to itself nor twice; a text id stays as given", async () => {
  const e = await entity();
  const cited = await obs(e, "planted the rowan", 10);
  await linksOn();
  await anchor();
  await t.db.query(`INSERT INTO compass (id, kind, content, created_at) VALUES (7, 'value', 'tend what grows', NOW() - interval '20 days')`);
  const bearing: Endpoint = { table: "compass", id: "7" };

  // Itself, under another spelling: in the change's transaction (change_reason), and after the verb (none).
  assert.equal(await call("compass_calibrate", { compass_id: "07", new_weight: 0.9, change_reason: "it holds", because: [{ t: "compass", id: 7, kind: "restates" }] }),
    `Value #07 changed.\nKept as a change in you: #1 (shifted).\nNot linked: ${LINK_ITSELF(bearing)}.`);
  assert.equal(await call("compass_refuse", { compass_id: "007", reason: "refused to cut it", because: [{ t: "compass", id: "7" }] }),
    `Refusal kept against value #007 (source #1): refused to cut it\nNot linked: ${LINK_ITSELF(bearing)}.`);
  assert.equal((await links()).length, 0);

  // One live link per pair and kind, whichever spelling of the row acted on each verb was given.
  // (Two refusals in one second are two edges since r17, so each refusal's reply is held whole.)
  const because = [{ t: "observations", id: cited }];
  const already = `\n${BECAUSE_KEPT(["observation #1" + BECAUSE_ALREADY])}`;
  assert.equal(await call("compass_calibrate", { compass_id: "07", new_weight: 0.8, change_reason: "still holds", because }),
    `Value #07 changed.\nKept as a change in you: #2 (shifted).\n${BECAUSE_KEPT(["observation #1"])}`);
  const refused = await call("compass_refuse", { compass_id: 7, reason: "refused again", because });
  assert.equal(refused, `Refusal kept against value #7 (source #2): refused again${already}`);
  assert.equal(await call("compass_calibrate", { compass_id: "0007", new_weight: 0.7, because }), `Value #0007 changed.${already}`);
  const mine = await call("compass_refuse", { compass_id: "07", reason: "and again", change_reason: "it is mine", because });
  assert.equal(mine, `Refusal kept against value #07 (source #3): and again\nKept as a change in you: #3 (chose).${already}`);
  assert.deepEqual((await links()).map((r) => [r.from_table, r.from_id, r.to_table, r.to_id, r.status]), [
    ["compass", "7", "observations", String(cited), "confirmed"],
  ]);

  // A text id is not a number: kept as given, leading zeros and all.
  await t.db.query(`INSERT INTO threads (id, thread_type, content, status) VALUES ('007', 'intention', 'watch the rowan', 'active')`);
  assert.equal(await call("active_resolve", { thread_id: "007", resolution_note: "watched", because }),
    `Thread resolved: 007\n${BECAUSE_KEPT(["observation #1"])}`);
  assert.deepEqual((await links()).map((r) => [r.from_table, r.from_id]), [["compass", "7"], ["threads", "007"]]);
});

test("a refused mind_link is logged as refused, the way every house refusal is; an answer is logged ok", async () => {
  for (const s of [LINK_REFUSED(LINK_FROM_PROBLEM(LINK_NO_SUCH(O(9)))), LINK_UNKNOWN_ACTION("weave")]) {
    assert.ok(isRefusal(s), s);
  }
  assert.ok(!isRefusal(DAY_LIST("2026-10-05", [])), "a day's list is an answer");

  const e = await entity();
  await obs(e, "planted the rowan", 10);
  await linksOn();
  resetToolLogForTests();
  await t.db.exec(`DELETE FROM tool_log`);
  const mcp = async (args: Record<string, unknown>): Promise<string> => {
    const res = await handleMcpProtocolRequest(
      new Request("http://mind/mcp", {
        method: "POST",
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "mind_link", arguments: args } }),
      }),
      t.env,
      { serverName: "test", serverVersion: "0", tools: [], toolHandlers: { mind_link: handleMindLink } },
    );
    return ((await res.json()) as { result: { content: Array<{ text: string }> } }).result.content[0].text;
  };
  assert.equal(await mcp({ from: { t: "observations", id: 9 }, to: { t: "observations", id: 1 } }), LINK_REFUSED(LINK_NO_SUCH(O(9))));
  assert.equal(await mcp({ action: "weave" }), LINK_UNKNOWN_ACTION("weave"));
  await mcp({ action: "list" });
  assert.deepEqual((await t.db.query(`SELECT tool, ok, err FROM tool_log ORDER BY id`)).rows, [
    { tool: "mind_link", ok: false, err: "refused" },
    { tool: "mind_link", ok: false, err: "refused" },
    { tool: "mind_link", ok: true, err: null },
  ]);
});

test("because on active_tense, active_resolve and want_met: from the tension, the thread or observation resolved, the want met", async () => {
  const e = await entity();
  const cited = await obs(e, "planted the rowan", 10);
  const open = await obs(e, "will it flower?", 5);
  await linksOn();
  const because = [{ t: "observations", id: cited }];

  const added = JSON.parse(await call("active_tense", { action: "add", pole_a: "prune", pole_b: "let it grow", because }));
  assert.equal(added.because, BECAUSE_KEPT(["observation #1"]));
  assert.deepEqual(JSON.parse(await call("active_tense", { action: "list", because })),
    { error: BECAUSE_REFUSED("active_tense", BECAUSE_TENSE_ACTIONS) });

  assert.match(await call("active_resolve", { observation_id: open, resolution_note: "it flowered", because }), /\nBecause: observation #1\.$/);
  await t.db.query(`INSERT INTO threads (id, thread_type, content, status) VALUES ('thread-linnet', 'intention', 'watch the rowan', 'active')`);
  assert.equal(await call("active_resolve", { thread_id: "thread-linnet", resolution_note: "watched", because }),
    `Thread resolved: thread-linnet\n${BECAUSE_KEPT(["observation #1"])}`);
  assert.equal(await call("active_resolve", { thread_id: "thread-none", resolution_note: "x", because }), `There is no thread thread-none. Nothing was changed.\n${BECAUSE_NOTHING}`);

  await t.db.query(`INSERT INTO inner_entries (kind, body, charge) VALUES ('quiet_want', 'see it flower', 0.4)`);
  assert.match(await call("want_met", { id: 1, note: "it did", because }), /^Want met, #1: "see it flower"[\s\S]*\nBecause: observation #1\.$/);

  const rows = await links();
  assert.deepEqual(rows.map((r) => [r.from_table, r.from_id, r.reason]), [
    ["tensions", added.tension_id, null],
    ["observations", String(open), "it flowered"],
    ["threads", "thread-linnet", "watched"],
    ["inner_entries", "1", "it did"],
  ]);
});

test("without the links flag a because is ignored: every reply is what it was, nothing is linked, nothing touched, changed.reason not kept", async () => {
  const calls: Array<[string, Record<string, unknown>]> = [
    ["mind_write", { type: "observation", entity_name: "Tova", observations: ["the rowan flowered"] }],
    ["mind_write", { type: "relation", from_entity: "Tova", to_entity: "Tova", relation_type: "is" }],
    ["episode_record", { title: "the rowan in flower", changed: { what: "I notice trees now", reason: "the rowan" } }],
    ["episode_record", { entry: "a telling" }],
    ["spine_amend", { section: "texture.trees", content: "I tend trees", change_reason: "the rowan" }],
    ["compass_assert", { content: "tend what grows", kind: "value" }],
    ["compass_assert", { compass_id: 9 }],
    ["weather_log", { person: "Tova", feeling: "tender" }],
    ["want_met", { id: 1 }],
    ["active_resolve", { observation_id: 1, resolution_note: "x" }],
  ];
  const run = async (withBecause: boolean, flag: boolean | null) => {
    await t.db.exec(`
      TRUNCATE memory_links, observations, entities, journals, events, identity, compass, self_changes, mind_self,
               relational_state, affect, inner_entries, relations, embeddings RESTART IDENTITY CASCADE;
      DELETE FROM mind_settings WHERE key = 'links';`);
    if (flag !== null) await linksOn(flag);
    const e = await entity();
    await obs(e, "planted the rowan", 10);
    await anchor();
    await t.db.query(`INSERT INTO inner_entries (kind, body, charge) VALUES ('quiet_want', 'see it flower', 0.4)`);
    const replies: string[] = [];
    for (const [name, params] of calls) {
      replies.push(await call(name, withBecause ? { ...params, because: [{ t: "observations", id: 1 }], reason: "why" } : params));
    }
    return {
      replies,
      links: await count("memory_links"),
      touched: await count("observations WHERE linked_at IS NOT NULL"),
      reasons: (await t.db.query(`SELECT reason FROM self_changes ORDER BY id`)).rows,
    };
  };
  const plain = await run(false, null);
  for (const flag of [null, false]) assert.deepEqual(await run(true, flag), plain, `flag ${flag}`);
  assert.equal(plain.links, 0);
  assert.equal(plain.touched, 0);
  assert.deepEqual(plain.reasons, [{ reason: null }, { reason: "the rowan" }], "an episode change keeps no reason without the flag");
});

// ---------------------------------------------------------------------------
// The tend pair
// ---------------------------------------------------------------------------

test("tend: an accepted pair is kept as the daemon's resonates link, newer to older, confirmed by the mind; its judgment holds none of their words; the reply is what it was; an HTTP accept keeps no link", async () => {
  const e = await entity();
  const older = await obs(e, "planted the rowan", 10);
  const newer = await obs(e, "the rowan flowered");
  const propose = async () => (await t.db.query<{ id: number }>(`
    INSERT INTO daemon_proposals (proposal_type, from_obs_id, to_obs_id, from_entity_id, to_entity_id, reason, confidence)
    VALUES ('resonance', $1, $2, $3, $3, $4, 0.8) RETURNING id`,
    [older, newer, e, `Within one thing (3x): "planted the rowan..." ↔ "the rowan flowered..."`])).rows[0].id;

  const id = await propose();
  const reply = await handleMindProposals(t.env, { action: "accept", proposal_id: id, relation_type: "resonates_with" });
  assert.equal(reply, `Relation made: **Tova** --[resonates_with]--> **Tova**\nProposal #${id} accepted.`);
  assert.deepEqual(await links(), [{
    id: 1, from_table: "observations", from_id: String(newer), to_table: "observations", to_id: String(older),
    family: "history", kind: "resonates", status: "confirmed", known_as: "derived", written_by: "daemon:proposals",
    confirmed_by: "self:tend", judgment: `resonance proposal #${id}: Within one thing (3x)`, reason: null,
    resolution_note: null, shadow: false, resolved: true,
  }]);
  assert.doesNotMatch(String((await links())[0].judgment), /rowan/);
  assert.ok(await linkedAt(older) && await linkedAt(newer), "the mind accepting the pair touched both");

  // Accepted by the HTTP door: the relation, and no link (only the mind confirms).
  await t.db.exec(`TRUNCATE memory_links; UPDATE observations SET linked_at = NULL;`);
  const http = await propose();
  await handleMindProposals(t.env, { action: "accept", proposal_id: http, relation_type: "resonates_with" },
    httpContext(new Request("https://mind.test/", { headers: { "X-Mind-Actor": "dashboard" } })));
  assert.equal((await links()).length, 0);
  assert.equal(await linkedAt(older), null);

  // A pair with a gist in it keeps no link, and the accept stands.
  const gist = await obs(e, "a gist", 0, { knownAs: "derived", writtenBy: "daemon:consolidation", source: "consolidated" });
  assert.equal(await withTx(t.env, (tx) => writeTendPair(tx, mcpContext({ actor: "self:tend" }), { a: older, b: gist, judgment: "x" })), null);

  assert.equal(pairJudgment({ id: 4, proposal_type: "relation", reason: `"a" ↔ "b": odd` }), "relation proposal #4");
  assert.equal(pairJudgment({ id: 5, proposal_type: "relation", reason: `Co-surfaced 2x: "a..." ↔ "b..."` }), "relation proposal #5: Co-surfaced 2x");
});

test("tend, with the links flag: the accept reply names the link it kept, or the one there already, or the proposal it confirmed; never for the HTTP door, and without the flag never", async () => {
  const e = await entity();
  const [older, newer, third] = [await obs(e, "planted the rowan", 10), await obs(e, "the rowan flowered"), await obs(e, "bare", 5)];
  const propose = async (a: number, b: number) => (await t.db.query<{ id: number }>(`
    INSERT INTO daemon_proposals (proposal_type, from_obs_id, to_obs_id, from_entity_id, to_entity_id, reason, confidence)
    VALUES ('resonance', $1, $2, $3, $3, 'Within one thing (3x)', 0.8) RETURNING id`, [a, b, e])).rows[0].id;
  // Each accept here is of a pair in the one entity, and the first writes the entity's relation to itself;
  // an accept after it would write only the link (CS-2, tests/co-surfacing.test.ts). This test is about the
  // reply's link line, so each accept starts with no relation.
  const accept = async (id: number, ctx?: Parameters<typeof handleMindProposals>[2]) => {
    await t.db.exec(`DELETE FROM relations`);
    return handleMindProposals(t.env, { action: "accept", proposal_id: id, relation_type: "resonates_with" }, ctx);
  };
  const created = (id: number, line = "") => `Relation made: **Tova** --[resonates_with]--> **Tova**${line}\nProposal #${id} accepted.`;
  await linksOn();

  const first = await propose(older, newer);
  const w = { id: 1, from: O(newer), to: O(older), kind: "resonates" as const, status: "confirmed" as const, existing: false, confirmedNow: false, touched: 2 };
  assert.equal(await accept(first), created(first, `\n${TEND_PAIR_LINKED(w)}`));
  assert.equal(TEND_PAIR_LINKED(w), `Linked by you in tend: observation #${newer} → observation #${older} (resonates), link #1.`);
  const again = await propose(newer, older);
  assert.equal(await accept(again), created(again, `\n${TEND_PAIR_ALREADY({ ...w, existing: true })}`));

  // The daemon had proposed that very link: accepting the pair confirms it, as the mind in tend.
  const offered = await proposed(third, older, "resonates");
  const pair = await propose(older, third);
  const confirming = TEND_PAIR_CONFIRMING({ ...w, id: offered, from: O(third), to: O(older), existing: true, confirmedNow: true });
  assert.equal(await accept(pair), created(pair, `\n${confirming}`));
  assert.match(confirming, /The daemon had proposed it; you've confirmed it\.$/);
  assert.equal((await links()).find((l) => l.id === offered)?.confirmed_by, "self:tend");

  // The HTTP door keeps no link, and says none.
  const http = await propose(third, newer);
  assert.equal(await accept(http, httpContext(new Request("https://mind.test/", { headers: { "X-Mind-Actor": "dashboard" } }))), created(http));
  // Without the flag the reply is what it was, though the link is kept.
  await linksOn(false);
  const plain = await propose(third, newer);
  assert.equal(await accept(plain), created(plain));
  assert.equal((await links()).filter((l) => l.from_id === String(third) && l.to_id === String(newer)).length, 0, "third is older than newer");
  assert.equal((await links()).filter((l) => l.from_id === String(newer) && l.to_id === String(third)).length, 1);
});

// ---------------------------------------------------------------------------
// A memory deleted takes its links (Corin, 5 Oct, answer 11)
// ---------------------------------------------------------------------------

/** A link the mind made itself, straight into the table: any endpoints. */
async function ownRow(fromTable: string, fromId: string | number, toTable: string, toId: string | number, kind: string | null = null): Promise<number> {
  return (await t.db.query<{ id: number }>(`
    INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by)
    VALUES ($1, $2, $3, $4, $5, $6, 'confirmed', 'lived', 'self') RETURNING id`,
    [fromTable, String(fromId), toTable, String(toId), kind ? "history" : "derivation", kind])).rows[0].id;
}

async function removalsOf(table: string): Promise<Array<{ row_id: string | null; actor: string; n_rows: number }>> {
  return (await t.db.query<{ row_id: string | null; actor: string; n_rows: number }>(
    `SELECT row_id, actor, n_rows FROM removals WHERE table_name = $1 ORDER BY id`, [table])).rows;
}

test("deleting an observation takes every link from or to it, any status and the daemon's shadow rows too, recorded by the deleter; the reply and orient's removed count are what they were", async () => {
  const e = await entity();
  const [a, b, c, d] = [await obs(e, "planted the rowan", 10), await obs(e, "the rowan flowered", 5), await obs(e, "bare", 2), await obs(e, "fruit", 1)];
  const own = await ownRow("observations", b, "observations", a, "continues");
  const tend = (await withTx(t.env, (tx) => writeTendPair(tx, mcpContext({ actor: "self:tend" }), { a: c, b, judgment: "resonance proposal #1" })))!.id;
  const offered = await proposed(b, a, "resolves");
  const shadow = await proposed(d, b, "restates", true);
  const gone = await ownRow("observations", d, "observations", b, "changed_mind");
  await t.db.query(`UPDATE memory_links SET status = 'retracted', resolved_at = NOW(), resolution_note = 'not so' WHERE id = $1`, [gone]);
  const kept = await ownRow("observations", d, "observations", c, "continues");

  const before = await count("removals");
  const reply = await handleMindDelete(t.env, { observation_id: b });
  assert.equal(reply, `Deleted observation #${b}: "the rowan flowered..." Its vector went with it.`, "the reply is what it was");
  assert.deepEqual((await links()).map((l) => l.id), [kept], "only the link that does not touch it stays");
  assert.equal(await count(`memory_links WHERE id = ANY(ARRAY[${[own, tend, offered, shadow, gone].join(",")}]::bigint[])`), 0);
  assert.deepEqual(await removalsOf("memory_links"), [{ row_id: null, actor: "self", n_rows: 5 }]);
  assert.deepEqual(await removalsOf("observations"), [{ row_id: String(b), actor: "self", n_rows: 1 }]);
  assert.equal(await count("removals"), before + 2);
  // Orient's delta counts the memory, not the links that went with it.
  assert.deepEqual(await readRemovedSince(t.env, new Date(Date.now() - 60_000)), [{ actor: "self", count: 1 }]);

  // One link: its own id in the ledger. The HTTP door deletes as itself.
  await t.db.exec(`TRUNCATE removals`);
  const one = await ownRow("observations", d, "observations", a, "continues");
  const res = await handleApiObservations(
    new Request(`https://mind.test/api/observations/${a}`, { method: "DELETE", headers: { "X-Mind-Actor": "dashboard" } }), t.env,
    ["api", "observations", String(a)]);
  assert.equal(res.status, 200);
  assert.deepEqual(await removalsOf("memory_links"), [{ row_id: String(one), actor: "http:dashboard", n_rows: 1 }]);
  assert.deepEqual((await links()).map((l) => l.id), [kept]);

  // A memory with no links: no links row in the ledger.
  await t.db.exec(`TRUNCATE removals`);
  const lone = await obs(e, "alone");
  await handleMindDelete(t.env, { observation_id: lone });
  assert.deepEqual(await removalsOf("memory_links"), []);
});

test("an entity deleted takes its observations' links; a journal, a thread, a tension and a feeling deleted take theirs; each in the ledger by who deleted", async () => {
  const tova = await entity();
  const garden = await entity("Garden");
  const [m1, m2] = [await obs(tova, "Tova planted it", 10), await obs(tova, "Tova watered it", 5)];
  const [g0, g1] = [await obs(garden, "the garden bare", 20), await obs(garden, "the garden in rain", 1)];
  await ownRow("observations", g1, "observations", m1, "continues");
  await ownRow("observations", m2, "observations", m1, "continues");
  await ownRow("observations", g1, "observations", m2, "resonates");
  const stays = await ownRow("observations", g1, "observations", g0, "continues");
  assert.equal(await handleMindDelete(t.env, { entity_name: "Tova" }), "Deleted the thing 'Tova' with its 2 observations. Their vectors went with them.");
  assert.deepEqual((await links()).map((l) => l.id), [stays], "only the link that touches none of Tova's memories stays");
  assert.deepEqual(await removalsOf("memory_links"), [{ row_id: null, actor: "self", n_rows: 3 }]);
  await t.db.exec(`TRUNCATE memory_links`);

  await t.db.exec(`TRUNCATE removals`);
  const g2 = await obs(garden, "the garden in sun", 0);
  const [{ id: journal }] = (await t.db.query<{ id: number }>(`INSERT INTO journals (content) VALUES ('a long day') RETURNING id`)).rows;
  const toJournal = await ownRow("observations", g2, "journals", journal);
  assert.match(await handleMindDelete(t.env, { journal_id: journal }), /^Deleted journal entry #\d+: "a long day\.\.\." Its vector went with it\.$/);
  assert.deepEqual(await removalsOf("memory_links"), [{ row_id: String(toJournal), actor: "self", n_rows: 1 }]);

  await t.db.exec(`TRUNCATE removals`);
  await t.db.query(`INSERT INTO threads (id, thread_type, content, status) VALUES ('thread-a', 'intention', 'watch it', 'active'), ('thread-b', 'intention', 'water it', 'active')`);
  const fromA = await ownRow("threads", "thread-a", "observations", g2);
  const fromB = await ownRow("threads", "thread-b", "observations", g2);
  assert.equal(await handleMindDelete(t.env, { thread_id: "thread-a" }), `Deleted thread 'thread-a': "watch it..."`);
  await deleteThread(t.env, "thread-b", "http:dashboard");
  assert.deepEqual(await removalsOf("memory_links"), [
    { row_id: String(fromA), actor: "self", n_rows: 1 },
    { row_id: String(fromB), actor: "http:dashboard", n_rows: 1 },
  ]);

  await t.db.exec(`TRUNCATE removals`);
  await t.db.query(`INSERT INTO tensions (id, pole_a, pole_b) VALUES ('tension-1', 'prune', 'let it grow'), ('tension-2a', 'rest', 'go'), ('tension-2b', 'stay', 'leave')`);
  const t1 = await ownRow("tensions", "tension-1", "observations", g2);
  const t2a = await ownRow("tensions", "tension-2a", "observations", g2);
  const t2b = await ownRow("tensions", "tension-2b", "observations", g2);
  assert.equal(await handleMindDelete(t.env, { tension_id: "tension-1" }), "Deleted tension 'tension-1': prune <-> let it grow");
  // active_tense delete takes one tension (a prefix that starts two is refused, nothing written), and its links.
  assert.match(JSON.parse(await call("active_tense", { action: "delete", tension_id: "tension-2" })).error, /too short/);
  assert.equal(JSON.parse(await call("active_tense", { action: "delete", tension_id: "tension-2a" })).success, true);
  assert.equal(JSON.parse(await call("active_tense", { action: "delete", tension_id: "tension-2b" })).success, true);
  assert.deepEqual(await removalsOf("memory_links"), [
    { row_id: String(t1), actor: "self", n_rows: 1 },
    { row_id: String(t2a), actor: "self", n_rows: 1 },
    { row_id: String(t2b), actor: "self", n_rows: 1 },
  ]);

  await t.db.exec(`TRUNCATE removals`);
  const feel = async (feeling: string) => (await t.db.query<{ id: number }>(
    `INSERT INTO relational_state (person, feeling, intensity) VALUES ('Garden', $1, 'present') RETURNING id`, [feeling])).rows[0].id;
  const [f1, f2, f3] = [await feel("calm"), await feel("glad"), await feel("still")];
  const l1 = await ownRow("relational_state", f1, "observations", g2);
  await ownRow("relational_state", f2, "observations", g2);
  await ownRow("relational_state", f3, "observations", g2);
  assert.equal(await call("weather_log", { person: "Garden", clear_id: f1 }), `Deleted feeling #${f1} toward Garden`);
  assert.equal(await call("weather_log", { person: "Garden", clear: true }), "Cleared 2 feelings toward Garden");
  assert.deepEqual(await removalsOf("memory_links"), [
    { row_id: String(l1), actor: "self", n_rows: 1 },
    { row_id: null, actor: "self", n_rows: 2 },
  ]);
  assert.deepEqual(await links(), []);
});

// ---------------------------------------------------------------------------
// Provenance
// ---------------------------------------------------------------------------

const SRC = join(__dirname, "..", "src");
function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? sourceFiles(p) : p.endsWith(".ts") ? [p] : [];
  });
}
const rel = (p: string) => relative(SRC, p).split(sep).join("/");

test("only memory/links.ts writes memory_links; no daemon file calls a link writer; the tend pair is written as the daemon's proposal", () => {
  const files = sourceFiles(SRC).map((p) => ({ path: rel(p), text: readFileSync(p, "utf8") }));
  const writers = files.filter((f) => /(INSERT INTO|UPDATE|DELETE FROM)\s+memory_links/.test(f.text)).map((f) => f.path);
  // The sleep wave's link fade (memory/link-fade.ts) is the one other writer, and writes strength and last_followed_at only: it makes no link, answers none and deletes none.
  assert.deepEqual(writers, ["memory/link-fade.ts", "memory/links.ts"], "and only links.ts deletes a link, with the memory it touches (dropLinksOf)");
  const fade = files.find((f) => f.path === "memory/link-fade.ts")!.text;
  for (const m of fade.matchAll(/UPDATE\s+memory_links\s+SET\s+([^\n]+)/g)) assert.match(m[1], /^(strength|strength = 1, last_followed_at)\b/, "link fade writes strength and last_followed_at only");
  assert.doesNotMatch(fade, /(INSERT INTO|DELETE FROM)\s+memory_links/);
  const calls = /\b(writeOwnLink|writeTendPair|writeNightLink|confirmLink|declineLink|retractLink|writeBecause|linkBecause)\(/;
  const daemon = files.filter((f) => f.path.startsWith("daemon/") && calls.test(f.text)).map((f) => f.path);
  assert.deepEqual(daemon, []);
  const tend = files.filter((f) => f.path !== "memory/links.ts" && /\bwriteTendPair\(/.test(f.text)).map((f) => f.path);
  assert.deepEqual(tend, ["tools/ritual/tend.ts"]);
  const links = files.find((f) => f.path === "memory/links.ts")!.text;
  assert.match(links, /writtenBy: "daemon:proposals", confirmedBy: ctx\.actor/);
  assert.equal(MIND_LINK_TOOL.name, "mind_link");
});

test("every word mind_link says is a marked constant (Simon's words, accepted): handleMindLink builds no text of its own, and every text and description in its voice is marked", () => {
  // Every line is marked as his on the line above it: "// worded: Simon, <date>" (5 Oct, or 11 Oct for the lines that had waited).
  // Links round 3 added lines Simon has not yet read; they carry the repo's draft marker instead (`worded: DRAFT (Fable), awaiting Simon`).
  const MARKED = /\/\/ worded: (Simon, \d{1,2} Oct 2026|Simon, 23 Dec 2026|DRAFT \(Fable\), awaiting Simon)/;
  const src = readFileSync(join(SRC, "tools", "mind", "link.ts"), "utf8");
  const body = src.slice(src.indexOf("export async function handleMindLink"));
  assert.ok(!body.includes("`"), "no template literal in handleMindLink");
  assert.doesNotMatch(body, /return\s+["']/, "no string literal returned from handleMindLink");
  const voice = readFileSync(join(SRC, "voice", "links.ts"), "utf8").split("\n");
  // The mind_link sections of the voice file: sentences, and the parameter descriptions.
  let inLink = false;
  voice.forEach((line, i) => {
    if (/^\/\/ --- /.test(line)) inLink = /^\/\/ --- mind_link ---/.test(line);
    if (!inLink) return;
    const exported = /^export const (\w+)/.exec(line);
    if (exported && exported[1] !== "MIND_LINK_PARAMS") {
      assert.ok(MARKED.test(voice[i - 1]) || MARKED.test(voice[i - 2]), `${exported[1]} (voice/links.ts line ${i + 1}) is not marked as Simon's words`);
    }
    if (/^  \w+: /.test(line) && voice.slice(0, i).reverse().find((l) => /^export const /.test(l))?.startsWith("export const MIND_LINK_PARAMS")) {
      assert.ok(MARKED.test(voice[i - 1]), `the description on voice/links.ts line ${i + 1} is not marked as Simon's words`);
    }
  });
});

test("a because that names a link the daemon proposed confirms it, and says so", async () => {
  const e = await entity();
  const older = await obs(e, "planted the rowan", 10);
  await linksOn();
  await t.db.query(`INSERT INTO compass (kind, content) VALUES ('value', 'tend what grows')`);
  // The daemon reads compass #1 as resting on the rowan, and proposes it.
  await t.db.query(`
    INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, status, known_as, written_by, judgment)
    VALUES ('compass', '1', 'observations', $1, 'derivation', 'proposed', 'derived', 'daemon:resolver', 'names it')`, [String(older)]);
  const reply = await call("compass_assert", { compass_id: 1, because: [{ t: "observations", id: older }], reason: "it does" });
  assert.equal(reply, `Stood on value #1, 1x now: tend what grows\n${BECAUSE_KEPT(["observation #1" + BECAUSE_CONFIRMED])}`);
  assert.deepEqual((await links()).map((r) => [r.id, r.status, r.written_by, r.confirmed_by, r.reason, r.resolved]),
    [[1, "confirmed", "daemon:resolver", "self", "it does", true]]);
  assert.ok(await linkedAt(older));
});

test("with reasons_kept (n2) on too: a removal kept in the ledger by its own reason still links from the row it archived; a calibrate keeps its history and links from the compass row", async () => {
  const e = await entity();
  const cited = await obs(e, "planted the rowan", 10);
  await linksOn();
  await anchor();
  await t.db.query(`
    INSERT INTO mind_settings (key, value) VALUES ('reasons_kept', 'true'::jsonb)
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`);
  resetToolSurfaceForTests();
  try {
    const because = [{ t: "observations", id: cited }];
    assert.equal(await call("spine_amend", { section: "texture.paths", content: "I walk paths", because }),
      `Added to your spine at texture.paths.\n${BECAUSE_KEPT(["observation #1"])}`);
    // No change_reason: under reasons_kept the removal's own reason is kept (n2), and the because links (L).
    assert.equal(await call("spine_amend", { action: "remove", section: "texture.paths", reason: "outgrown", because }),
      `Put away 1 line of your spine at section 'texture.paths' (kept in its history, not deleted). Reason: outgrown\nKept as a change in you: #1 (retracted).\n${BECAUSE_KEPT(["observation #1" + BECAUSE_ALREADY])}`);
    // A change_reason and a different removal reason: both kept (n2), the link carries the change_reason (L).
    await call("spine_amend", { section: "texture.gates", content: "I mend gates", because: [{ t: "observations", id: cited, kind: "resonates" }] });
    assert.equal(await call("spine_amend", { action: "remove", id: 2, reason: "the gate is gone", change_reason: "I stopped mending", because }),
      `Put away 1 line of your spine at id 2 (kept in its history, not deleted). Reason: the gate is gone\nKept as a change in you: #2 (retracted).\n${BECAUSE_KEPT(["observation #1"])}`);
    assert.deepEqual((await t.db.query(`SELECT kind, what, reason, before_text FROM self_changes ORDER BY id`)).rows, [
      { kind: "retracted", what: "removed spine section 'texture.paths'", reason: "outgrown", before_text: "texture.paths: I walk paths" },
      { kind: "retracted", what: "removed spine id 2, removed because: the gate is gone", reason: "I stopped mending", before_text: "texture.gates: I mend gates" },
    ]);

    // compass_calibrate with no change_reason: the history is kept (n2) and the because links from the row (L).
    await t.db.query(`INSERT INTO compass (kind, content, weight) VALUES ('value', 'tend what grows', 0.7)`);
    assert.equal(await call("compass_calibrate", { compass_id: 1, new_weight: 0.9, because }),
      `Value #1 changed.\n${BECAUSE_KEPT(["observation #1"])}`);
    assert.deepEqual((await t.db.query(`SELECT compass_id, content, weight, written_by FROM compass_history ORDER BY id`)).rows,
      [{ compass_id: 1, content: "tend what grows", weight: 0.7, written_by: "self" }]);
    assert.deepEqual((await links()).map((r) => [r.from_table, r.from_id, r.kind, r.reason]), [
      ["identity", "1", null, null],
      ["identity", "2", "resonates", null],
      ["identity", "2", null, "I stopped mending"],
      ["compass", "1", null, null],
    ]);
  } finally {
    await t.db.exec(`DELETE FROM mind_settings WHERE key = 'reasons_kept'`);
    resetToolSurfaceForTests();
  }
});

// ---------------------------------------------------------------------------
// kept_despite (0053; Corin, 5 Oct, Rusty agreeing): "I overturned this, and I still keep it, for this reason"
// ---------------------------------------------------------------------------

test("kept_despite: mind_link keeps a belief despite its overturn only with a reason, from a later memory; every reply says the kind in words; list shows the reason", async () => {
  const e = await entity();
  const belief = await obs(e, "the rowan will never fruit", 10);
  const by = await obs(e, "the rowan fruited after all", 2);
  const keeper = await obs(e, "I keep it: it held for years");
  await linksOn();
  const B = { t: "observations", id: belief };
  assert.equal(await call("mind_link", { from: { t: "observations", id: by }, to: B, kind: "overturned", reason: "it fruited" }),
    "Linked: observation #2 → observation #1 (overturned), link #1. retract with link_id 1 if it stops holding.");

  // For this reason: none, or only spaces, is refused in the house form, and nothing is written.
  for (const reason of [undefined, null, "", "   "]) {
    const r = await call("mind_link", { from: { t: "observations", id: keeper }, to: B, kind: "kept_despite", reason });
    assert.equal(r, LINK_REFUSED(LINK_KEPT_DESPITE_NO_REASON), String(reason));
    assert.equal(r, "edit: kind kept_despite needs a reason: why you keep it, though you overturned it. Nothing was written.");
    assert.ok(isRefusal(r));
  }
  assert.equal((await links()).length, 1);
  await assert.rejects(withTx(t.env, (tx) => writeOwnLink(tx, self(), { from: O(keeper), to: O(belief), kind: "kept_despite" })),
    (err: unknown) => err instanceof LinkRefused && err.message === LINK_KEPT_DESPITE_NO_REASON);

  // With one: kept as the mind's own history link, with its words.
  const reason = "it held for years, and I still steer by it";
  const made = await call("mind_link", { from: { t: "observations", id: keeper }, to: B, kind: "kept_despite", reason });
  assert.equal(made, LINKED(2, O(keeper), O(belief), "kept_despite"));
  assert.equal(made, "Linked: observation #3 → observation #1 (kept despite its overturn), link #2. retract with link_id 2 if it stops holding.");
  const row = (await links()).find((l) => l.id === 2)!;
  assert.deepEqual([row.family, row.kind, row.status, row.known_as, row.written_by, row.reason],
    ["history", "kept_despite", "confirmed", "lived", "self", reason]);
  assert.ok((await linkedAt(belief)) && (await linkedAt(keeper)), "both touched");
  assert.equal(await call("mind_link", { from: { t: "observations", id: keeper }, to: B, kind: "kept_despite", reason }),
    "Already linked: observation #3 → observation #1 (kept despite its overturn), link #2.");
  // A kind like any other: from must be the later memory.
  assert.equal(await call("mind_link", { from: B, to: { t: "observations", id: keeper }, kind: "kept_despite", reason }),
    LINK_REFUSED(LINK_FORWARD(O(belief), O(keeper))));

  // The list: the kind in words, the reason of the mind after it.
  const listed = await call("mind_link", { action: "list", from: B });
  assert.match(listed, new RegExp(
    "^Links of observation #1 \\(2\\):\\n" +
    "#2 observation #3 \"I keep it: it held for years\" → observation #1 \"the rowan will never fruit\" \\(kept despite its overturn\\) " +
    "· yours, [^\\n]+ · \"it held for years, and I still steer by it\"\\n" +
    "#1 observation #2 \"the rowan fruited after all\" → observation #1 \"the rowan will never fruit\" \\(overturned\\) · yours, [^\\n]+ · \"it fruited\"$"));

  // Retracted, it says so in the same words, and stays in the history.
  const retracted = await call("mind_link", { action: "retract", link_id: 2, reason: "not any more" });
  assert.equal(retracted,
    "Retracted link #2: observation #3 → observation #1 (kept despite its overturn). Why: \"not any more\". It stays in the history; link the pair again if it holds after all.");
  assert.match(await call("mind_link", { action: "list", from: B }), /\(kept despite its overturn\) · retracted [^\n]+: "not any more"/);

  // The house knows the kind; an unknown kind names it among the rest.
  assert.equal(LINK_KIND_UNKNOWN, "kind must be one of continues, resolves, overturned, restates, resonates, changed_mind, kept_despite, taught, part_of");
  assert.equal(await call("mind_link", { from: { t: "observations", id: keeper }, to: B, kind: "kept" }), LINK_REFUSED(LINK_KIND_UNKNOWN));
});

test("kept_despite, said: in words only for kept_despite; every other kind is said as its name, byte for byte, in every reply that names a link", async () => {
  assert.equal(kindSaid("kept_despite"), KEPT_DESPITE_SAID);
  assert.equal(KEPT_DESPITE_SAID, "kept despite its overturn");
  for (const kind of LINK_KINDS.filter((k) => k !== "kept_despite")) {
    assert.equal(kindSaid(kind), kind, kind);
    assert.equal(LINKED(4, O(2), O(1), kind), `Linked: observation #2 → observation #1 (${kind}), link #4. retract with link_id 4 if it stops holding.`);
    assert.equal(ALREADY_LINKED(4, O(2), O(1), kind), `Already linked: observation #2 → observation #1 (${kind}), link #4.`);
    assert.equal(LINKED_CONFIRMING(4, O(2), O(1), kind),
      `Linked: observation #2 → observation #1 (${kind}), link #4. The daemon had proposed it; you've confirmed it.`);
  }
  assert.equal(LINKED(4, O(2), O(1), null), "Linked: observation #2 → observation #1, link #4. retract with link_id 4 if it stops holding.");
});

test("kept_despite, answered: a row of that kind waiting for the mind (no pass proposes one) is confirmed only with a reason and an own overturn of its to end standing; confirm and decline say the kind in words", async () => {
  const e = await entity();
  const older = await obs(e, "the rowan will never fruit", 10);
  const newer = await obs(e, "I keep it");
  await linksOn();
  const id = await proposed(newer, older, "kept_despite");
  assert.equal(await call("mind_link", { action: "confirm", link_id: id }), LINK_REFUSED(LINK_KEPT_DESPITE_NO_REASON));
  assert.equal((await links())[0].status, "proposed", "nothing written");
  // With a reason, but nothing of the mind's own overturns the memory it keeps: refused, as the mind links it.
  assert.equal(await call("mind_link", { action: "confirm", link_id: id, reason: "it still guides me" }),
    LINK_REFUSED(LINK_KEPT_DESPITE_NOT_OVERTURNED(O(older))));
  assert.equal((await links())[0].status, "proposed", "nothing written");
  const by = await obs(e, "the rowan fruited after all", 5);
  await withTx(t.env, (tx) => writeOwnLink(tx, self(), { from: O(by), to: O(older), kind: "overturned" }));
  const confirmed = await call("mind_link", { action: "confirm", link_id: id, reason: "it still guides me" });
  assert.equal(confirmed,
    `Confirmed link #${id}: observation #${newer} → observation #${older} (kept despite its overturn). The daemon proposed it; you've confirmed it.`);
  await t.db.query(`UPDATE memory_links SET status = 'retracted', resolved_at = NOW() WHERE id = $1`, [id]);
  const other = await proposed(newer, older, "kept_despite");
  const declined = await call("mind_link", { action: "decline", link_id: other, reason: "no" });
  assert.equal(declined, `Declined link #${other}: observation #${newer} → observation #${older} (kept despite its overturn). Why: "no".`);
  const [l] = (await readLinks(t.env, O(older))).rows.filter((x) => x.id === other);
  assert.equal(DECLINED(l), declined);
  assert.ok(CONFIRMED({ ...l, status: "confirmed" }).includes("(kept despite its overturn)"));
});

test("kept_despite in a because: kept with the reason of the verb and said in words; with no reason refused before the verb writes anything; without the links flag ignored, as every because is", async () => {
  const e = await entity();
  const belief = await obs(e, "the rowan will never fruit", 10);
  const because = [{ t: "observations", id: belief, kind: "kept_despite" }];
  const write = (extra: Record<string, unknown> = {}) =>
    call("mind_write", { type: "observation", entity_name: "Tova", observations: ["the rowan, kept"], because, ...extra });

  // Without the flag: ignored, as any parameter the verb does not know always was.
  const off = await write();
  assert.doesNotMatch(off, /Because|kept_despite|Not linked/);
  assert.equal((await links()).length, 0);

  await linksOn();
  const before = await count("observations");
  for (const extra of [{}, { reason: "  " }]) {
    assert.equal(await write(extra), BECAUSE_REFUSED("mind_write", BECAUSE_KEPT_DESPITE_NO_REASON));
  }
  assert.equal(await write(),
    "remember: because with kind kept_despite needs a reason (reason, or change_reason): why you keep it, though you overturned it. Nothing was written.");
  assert.equal(await count("observations"), before, "nothing the verb would write was written");
  assert.equal((await links()).length, 0);

  // With a reason, but the belief was never overturned by the mind: refused before the verb writes anything.
  assert.equal(await write({ reason: "it still guides me" }), BECAUSE_REFUSED("mind_write", BECAUSE_KEPT_DESPITE_NOT_OVERTURNED(O(belief))));
  assert.equal(await count("observations"), before, "nothing the verb would write was written");
  assert.equal((await links()).length, 0);

  const by = await obs(e, "the rowan fruited after all", 5);
  await withTx(t.env, (tx) => writeOwnLink(tx, self(), { from: O(by), to: O(belief), kind: "overturned" }));
  const kept = await write({ reason: "it still guides me" });
  assert.ok(kept.endsWith(`\nBecause: observation #${belief} (kept despite its overturn).`), kept);
  const [row] = (await links()).filter((l) => l.kind === "kept_despite");
  assert.deepEqual([row.from_table, row.to_id, row.family, row.kind, row.written_by, row.reason],
    ["observations", String(belief), "history", "kept_despite", "self", "it still guides me"]);
  // Another kind in the same because needs no reason; kept_despite beside it still does.
  assert.equal(await call("mind_write", {
    type: "observation", entity_name: "Tova", observations: ["x"],
    because: [{ t: "observations", id: belief, kind: "continues" }, { t: "observations", id: belief, kind: "kept_despite" }],
  }), BECAUSE_REFUSED("mind_write", BECAUSE_KEPT_DESPITE_NO_REASON));
  assert.ok((await call("mind_write", {
    type: "observation", entity_name: "Tova", observations: ["y"], because: [{ t: "observations", id: belief, kind: "continues" }],
  })).endsWith(`\nBecause: observation #${belief} (continues).`));
});

test("kept_despite in a because: only reason or change_reason is its reason; a verb's own words (a tension's context, a resolution note, a want's note, changed.reason) are not taken for one, and nothing the verb would write is written; every other kind takes them, as it did", async () => {
  const e = await entity();
  const belief = await obs(e, "the rowan will never fruit", 10);
  const open = await obs(e, "will it fruit?", 8);
  const by = await obs(e, "the rowan fruited after all", 5);
  await linksOn();
  await withTx(t.env, (tx) => writeOwnLink(tx, self(), { from: O(by), to: O(belief), kind: "overturned" }));
  await t.db.query(`INSERT INTO inner_entries (kind, body, charge) VALUES ('quiet_want', 'see it fruit', 0.4)`);
  const because = [{ t: "observations", id: belief, kind: "kept_despite" }];
  const refused = (tool: string) => BECAUSE_REFUSED(tool, BECAUSE_KEPT_DESPITE_NO_REASON);

  // active_tense: its context (or a resolution) is what the tension is about, not why the mind keeps what it overturned.
  const tense = { action: "add", pole_a: "prune", pole_b: "let it grow", context: "the rowan question", because };
  assert.deepEqual(JSON.parse(await call("active_tense", tense)), { error: refused("active_tense") });
  assert.deepEqual(JSON.parse(await call("active_tense", { ...tense, resolution: "it fruited" })), { error: refused("active_tense") });
  assert.equal(await count("tensions"), 0, "nothing the verb would write was written");
  // Each other verb with a word of its own on why: refused the same, and nothing written.
  assert.equal(await call("active_resolve", { observation_id: open, resolution_note: "it fruited", because }), refused("active_resolve"));
  assert.equal(await call("want_met", { id: 1, note: "it did", because }), refused("want_met"));
  assert.equal(await call("episode_record", { title: "the rowan fruited", changed: { what: "I trust trees", reason: "the rowan" }, because }),
    refused("episode_record"));
  assert.equal(await count("events"), 0);
  assert.equal(await count("inner_entries WHERE satisfied_at IS NOT NULL"), 0);
  assert.deepEqual((await links()).map((l) => l.kind), ["overturned"], "only the overturn");

  // With reason, or change_reason: kept with it, not with the verb's own words.
  const added = JSON.parse(await call("active_tense", { ...tense, reason: "it held for years" }));
  assert.equal(added.because, `Because: observation #${belief} (kept despite its overturn).`);
  const again = JSON.parse(await call("active_tense", { ...tense, pole_a: "cut", pole_b: "leave", change_reason: "I still steer by it" }));
  assert.equal(again.because, `Because: observation #${belief} (kept despite its overturn).`);
  assert.deepEqual((await links()).filter((l) => l.kind === "kept_despite").map((l) => [l.from_table, l.from_id, l.reason]), [
    ["tensions", added.tension_id, "it held for years"],
    ["tensions", again.tension_id, "I still steer by it"],
  ]);

  // Every other kind still takes the verb's own words for its reason, as it did.
  const plain = JSON.parse(await call("active_tense", {
    action: "add", pole_a: "water", pole_b: "wait", context: "the rowan question", because: [{ t: "observations", id: open, kind: "continues" }],
  }));
  assert.equal(plain.because, `Because: observation #${open} (continues).`);
  assert.deepEqual((await links()).filter((l) => l.kind === "continues").map((l) => [l.from_id, l.reason]),
    [[plain.tension_id, "the rowan question"]]);
});

/** An overturn of `to` by `from`, as the case has it: who wrote it, its status, a shadow row or not, its reason. */
async function overturnRow(
  from: number, to: number, o: { writtenBy?: string; status?: string; shadow?: boolean; reason?: string | null } = {},
): Promise<number> {
  const by = o.writtenBy ?? "self";
  const daemon = by.startsWith("daemon:");
  const status = o.status ?? "confirmed";
  return (await t.db.query<{ id: number }>(`
    INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by, confirmed_by,
                              judgment, reason, shadow, resolved_at)
    VALUES ('observations', $1, 'observations', $2, 'history', 'overturned', $3::text, $4, $5, $6, $7, $8, $9,
            CASE WHEN $3::text = 'proposed' THEN NULL ELSE NOW() END)
    RETURNING id`,
  [String(from), String(to), status, daemon ? "derived" : "lived", by, daemon && status === "confirmed" ? "self" : null,
    daemon ? "names it" : null, o.reason ?? null, o.shadow === true])).rows[0].id;
}

test("kept_despite keeps only what the mind overturned: with no own overturn of it standing (none, a proposal, a declined or shadow row, one confirmed without the mind's words, one retracted, one of another memory) it is refused, through mind_link and because, and nothing is written; an own overturn standing, by the mind or the daemon's confirmed in its words, lets it be kept", async () => {
  const e = await entity();
  await linksOn();
  const keep = (keeper: number, to: number) => call("mind_link", {
    from: { t: "observations", id: keeper }, to: { t: "observations", id: to }, kind: "kept_despite", reason: "it held for years" });
  let n = 0;
  const belief = async (o: Parameters<typeof overturnRow>[2] | null) => {
    n++;
    const b = await obs(e, `belief ${n}`, 10);
    const by = await obs(e, `it was not so ${n}`, 5);
    if (o) await overturnRow(by, b, o);
    return { b, keeper: await obs(e, `I keep it ${n}`) };
  };

  const never = await belief(null);
  const refusal = LINK_REFUSED(LINK_KEPT_DESPITE_NOT_OVERTURNED(O(never.b)));
  assert.equal(refusal,
    `edit: kind kept_despite keeps a memory you overturned, and observation #${never.b} has no overturned link of yours standing. Nothing was written.`);
  assert.equal(await keep(never.keeper, never.b), refusal);
  assert.ok(isRefusal(refusal));
  await assert.rejects(withTx(t.env, (tx) => writeOwnLink(tx, self(), { from: O(never.keeper), to: O(never.b), kind: "kept_despite", reason: "x" })),
    (err: unknown) => err instanceof LinkRefused && err.message === LINK_KEPT_DESPITE_NOT_OVERTURNED(O(never.b)));

  for (const o of [
    { writtenBy: "daemon:resolver", status: "proposed" },
    { writtenBy: "daemon:resolver", status: "proposed", shadow: true },
    { writtenBy: "daemon:resolver", status: "declined" },
    { writtenBy: "daemon:resolver", status: "confirmed" },
    { status: "retracted", reason: "not now" },
  ]) {
    const { b, keeper } = await belief(o);
    assert.equal(await keep(keeper, b), LINK_REFUSED(LINK_KEPT_DESPITE_NOT_OVERTURNED(O(b))), JSON.stringify(o));
  }
  // An own overturn of another memory keeps nothing here.
  const other = await belief({ reason: "it fruited" });
  assert.equal(await keep(other.keeper, never.b), refusal);
  assert.equal(await count("memory_links WHERE kind = 'kept_despite'"), 0, "nothing written");

  for (const o of [{ reason: "it fruited" }, { writtenBy: "self:tend" }, { writtenBy: "daemon:resolver", status: "confirmed", reason: "yes, it fruited" }]) {
    const { b, keeper } = await belief(o);
    assert.match(await keep(keeper, b), /^Linked: observation #\d+ → observation #\d+ \(kept despite its overturn\), link #\d+\./, JSON.stringify(o));
  }
  assert.equal(await count("memory_links WHERE kind = 'kept_despite'"), 3);

  // because: refused before the verb writes anything, as a memory that is not there is.
  const before = await count("observations");
  assert.equal(await call("mind_write", {
    type: "observation", entity_name: "Tova", observations: ["kept"], reason: "it held for years",
    because: [{ t: "observations", id: other.b, kind: "continues" }, { t: "observations", id: never.b, kind: "kept_despite" }],
  }), BECAUSE_REFUSED("mind_write", BECAUSE_KEPT_DESPITE_NOT_OVERTURNED(O(never.b))));
  assert.equal(BECAUSE_REFUSED("mind_write", BECAUSE_KEPT_DESPITE_NOT_OVERTURNED(O(never.b))),
    `remember: because with kind kept_despite names observation #${never.b}, which has no overturned link of yours standing: ` +
    "kept_despite keeps a memory you overturned. Nothing was written.");
  assert.equal(await count("observations"), before);
  // An overturn gone between the check and the write: that link is not kept, and said; the rest are.
  const out = await withTx(t.env, (tx) => writeBecause(tx, self(), [O(never.keeper)], {
    items: [{ to: O(other.b), kind: "continues" }, { to: O(never.b), kind: "kept_despite" }], reason: "it held for years" }));
  assert.deepEqual(out.kept.map((k) => [k.to, k.kind]), [[O(other.b), "continues"]]);
  assert.deepEqual(out.notKept, [{ to: O(never.b), why: LINK_KEPT_DESPITE_NOT_OVERTURNED(O(never.b)) }]);
  assert.equal(await count("memory_links WHERE kind = 'kept_despite'"), 3);
});

test("kept_despite in the tools: mind_link's description and reason say what it is and that it needs a reason; because lists it; each after Corin's accepted words, as they were", async () => {
  assert.ok(MIND_LINK_DESCRIPTION.startsWith("Link two of your memories, so a later you can follow one to the other."));
  assert.ok(MIND_LINK_DESCRIPTION.endsWith(MIND_LINK_KEPT_DESPITE));
  assert.ok(MIND_LINK_DESCRIPTION.includes("A memory you link counts as touched, if your forgetting numbers count links. With kind kept_despite"));
  assert.match(MIND_LINK_KEPT_DESPITE, /overturned to and keep it all the same, for the reason you give \(reason is required with it\)/);
  assert.match(MIND_LINK_KEPT_DESPITE, /adds no weight/);
  const props = MIND_LINK_TOOL.inputSchema.properties as Record<string, { enum?: string[]; description?: string }>;
  assert.deepEqual(props.kind.enum, [...ALL_LINK_KINDS]);
  assert.deepEqual(ALL_LINK_KINDS.slice(0, LINK_KINDS.length), [...LINK_KINDS], "the seven are first, in their order; taught and part_of follow");
  assert.ok(props.kind.enum!.includes("kept_despite"));
  assert.equal(props.reason.description,
    "link and confirm: why, in your words, kept with the link. decline and retract: why not" + MIND_LINK_REASON_KEPT_DESPITE);
  assert.ok(BECAUSE_DESCRIPTION.endsWith(BECAUSE_KEPT_DESPITE));
  assert.ok(BECAUSE_DESCRIPTION.includes("search {view: \"links\"} shows them, and edit {action: \"link_retract\"} takes one back. kind kept_despite"));

  await linksOn();
  const listed = await listTools(t.env);
  const writeTool = listed.find((x) => x.name === "mind_write")!;
  const because = (writeTool.inputSchema.properties as Record<string, { description: string; items: { properties: { kind: { enum: string[] } } } }>).because;
  assert.equal(because.description, BECAUSE_DESCRIPTION);
  assert.ok(because.items.properties.kind.enum.includes("kept_despite"));
  assert.equal(listed.find((x) => x.name === "mind_link")!.description, MIND_LINK_DESCRIPTION);
});
