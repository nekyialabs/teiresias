/**
 * Sleep wave P2: night link offers in ritual_tend (src/memory/link-proposals.ts
 * and src/tools/ritual/tend.ts). Corin's words, accepted 20 Oct 2026,
 * verbatim; accept writes a confirmed daemon:nightlinks link; a disagreement
 * needs the mind's kind; reject is permanent; a held offer waits; the lesson
 * half is reached through the seam P5 fills.
 */

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { runNightLinks, resetNightLinksModeCacheForTests } from "../src/daemon/night-links";
import { runLinkFade } from "../src/memory/link-fade";
import { handleMindProposals } from "../src/tools/ritual/tend";
import { handleApiProposals } from "../src/http/handlers/proposals";
import { CONTRA_KINDS, setLessonGlueForTests } from "../src/memory/link-proposals";
import { readLinks } from "../src/memory/links";
import { httpContext, mcpContext } from "../src/memory/context";
import { handleGraphShape } from "../src/tools/graph/shape";
import { PENDING_SHOWN_COUNT_SQL } from "../src/shared/held-proposals";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { tagForTests } from "./helpers/tag";
import { LINK_KINDS } from "../src/shared/constants";
import {
  TEND_PAIR_LINKED, TEND_LINK_CONTRA, TEND_LINK_OFFER, TEND_LINK_RELATION_TYPE, TEND_LINKS_HEADING, TEND_LINKS_INTRO,
  TEND_LINKS_KIND_NOTE,
} from "../src/voice/tend";
import { LINK_KEPT_DESPITE_NO_REASON, LINK_KEPT_DESPITE_NOT_OVERTURNED, LINK_KIND_UNKNOWN } from "../src/voice/links";
import { dbOf } from "../src/db";
import { vectorUpsert } from "../src/vectors";

let t: TestDb;
let restoreEmbedder: () => void;
const real = { log: console.log, error: console.error };

before(async () => {
  restoreEmbedder = setEmbedderForTests(async () => tagForTests(Array.from({ length: 768 }, (_, i) => (i === 500 ? 1 : 0))));
  t = await startTestDb();
});
after(async () => {
  restoreEmbedder();
  await t.stop();
});

const TABLES = [
  "judgments", "daemon_proposals", "memory_links", "link_fade_log", "night_log", "embeddings", "co_surfacing", "orphan_observations",
  "observations", "relations", "entities", "mind_settings",
];
beforeEach(async () => {
  console.log = () => {};
  for (const table of TABLES) await t.db.exec(`DELETE FROM ${table}`);
  await allowExternalFlowsForTests(t);
  await setMode("on");
});
afterEach(() => { console.log = real.log; console.error = real.error; });

async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}

async function setMode(mode: string | null): Promise<void> {
  resetNightLinksModeCacheForTests();
  if (mode === null) await t.db.exec(`DELETE FROM mind_settings WHERE key = 'night_links'`);
  else await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('night_links', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [JSON.stringify(mode)]);
}

async function entity(name: string): Promise<number> {
  return (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'concept') RETURNING id`, [name]))[0].id;
}
async function obs(e: number, content: string, days: number): Promise<number> {
  return (await rows<{ id: number }>(
    `INSERT INTO observations (entity_id, content, written_by, known_as, added_at) VALUES ($1, $2, 'self', 'lived', NOW() - $3::interval) RETURNING id`,
    [e, content, `${days} days`]))[0].id;
}

/** A pair of memories (the older 20 days, the newer 1) and a pending offer of `kind` for them. */
async function offer(kind: string, o: { newer?: string; older?: string; confidence?: number; why?: string } = {}) {
  const e = await entity(`Garden ${Math.random()}`);
  const older = await obs(e, o.older ?? "The latch on the gate jammed.\nIt would not open.", 20);
  const newer = await obs(e, o.newer ?? "I mended the hinge.", 1);
  const id = (await rows<{ id: number }>(`
    INSERT INTO daemon_proposals (proposal_type, from_obs_id, to_obs_id, from_entity_id, to_entity_id, reason, confidence, detail)
    VALUES ('link', $1, $2, $3, $3, $4, $5, $6::jsonb) RETURNING id`,
  [newer, older, e, o.why ?? "close and later; cosine 0.90, 0.00 of their words shared, same entity, 19 days apart", o.confidence ?? 0.71,
    JSON.stringify({ kind, features: {}, model: WORKERS_EMBEDDING_MODEL, version: "v1" })]))[0].id;
  // The judgment the rules kept beside it, to be labelled.
  await rows(`INSERT INTO judgments (pass, question_set, question_set_version, model, provider, call_id, question_key, chosen, rule_did, cited, subject_type, subject_id, subject_b_id)
              VALUES ('links', 'links-baseline', 'v1', 'baseline-rules', 'rules', 'night-20261020', 'link_kind', $1, 'offered', $2::jsonb, 'pair', $3, $4)`,
  [kind, JSON.stringify({ mode: "on", proposal: id }), newer, older]);
  return { id, e, newer, older };
}

const tend = (params: Record<string, unknown> = {}, ctx = mcpContext({ actor: "self:tend" })) => handleMindProposals(t.env, params, ctx);
const proposal = async (id: number) => (await rows<{ status: string; detail: Record<string, unknown>; co_count_at_resolution: number | null }>(
  `SELECT status, detail, co_count_at_resolution FROM daemon_proposals WHERE id = $1`, [id]))[0];
const links = () => rows<Record<string, unknown>>(`SELECT * FROM memory_links ORDER BY id`);
const labels = () => rows<{ label: string | null; labelled_by: string | null }>(`SELECT label, labelled_by FROM judgments ORDER BY id`);

// ---------------------------------------------------------------------------
// The list: Corin's words
// ---------------------------------------------------------------------------

test("the section: heading, intro and one offer, in Corin's words, the two memories whole", async () => {
  const o = await offer("continues");
  const out = await tend();
  const section = `### Links the daemon found (1)\n*While you slept the daemon read some of your newer memories beside older ones, and thinks these belong together. ` +
    `Nothing is linked until you accept. A rejection is permanent for that pair. The memories stay where they are, whichever you choose.*\n\n` +
    `**#${o.id}** observation #${o.newer} may continue observation #${o.older}: "I mended the hinge." / "The latch on the gate jammed. It would not open.". ` +
    `(close and later; cosine 0.90, 0.00 of their words shared, same entity, 19 days apart; baseline score 0.71)\n\n`;
  assert.ok(out.includes(section), out);
  assert.equal(TEND_LINKS_HEADING(3), "### Links the daemon found (3)\n");
  assert.ok(out.startsWith("## Waiting for your answer (1)\n"), "counted");
  assert.doesNotMatch(out, /Cross-Entity Relations/, "a link is never rendered as a relation");
  assert.doesNotMatch(out, /%\]|\[71%\]/, "a score, not a percentage");
  assert.ok(TEND_LINKS_INTRO.startsWith("*While you slept"));
});

test("the verb by kind: continues may continue, restates says again, resolves may settle", async () => {
  const a = await offer("continues");
  const b = await offer("restates");
  const c = await offer("resolves");
  const out = await tend();
  assert.match(out, new RegExp(`\\*\\*#${a.id}\\*\\* observation #${a.newer} may continue observation #${a.older}:`));
  assert.match(out, new RegExp(`\\*\\*#${b.id}\\*\\* observation #${b.newer} says again observation #${b.older}:`));
  assert.match(out, new RegExp(`\\*\\*#${c.id}\\*\\* observation #${c.newer} may settle observation #${c.older}:`));
  assert.match(out, /Links the daemon found \(3\)/);
  assert.equal(TEND_LINK_OFFER(1, 2, 3, "restates", "a", "b", "w", 0.7), `**#1** observation #2 says again observation #3: "a" / "b". (w; baseline score 0.70)\n`);
});

test("a disagreement: Corin's sentence, with the tension option, and the two memories under it", async () => {
  const o = await offer("contradicts", { newer: "The gate is open now.", older: "The gate stays shut." });
  const out = await tend();
  assert.ok(out.includes(
    `**#${o.id}** observation #${o.newer} may disagree with observation #${o.older}. ` +
    `Accept with kind: overturned (#${o.newer} replaces #${o.older}; #${o.older} goes quiet if ageing is on for you), changed_mind, or resonates. ` +
    `Or hold the two as a tension with carry {action: "tension_add"}: some contradictions are worth keeping open. With no kind, nothing is written.\n`), out);
  assert.ok(out.includes(`  · #${o.newer} The gate is open now.\n  · #${o.older} The gate stays shut.\n`));
  assert.equal(TEND_LINK_CONTRA(5, 7, 6).endsWith("With no kind, nothing is written.\n"), true);
});

test("listed only while night_links is on: shadow, off or no row shows none, and the pending count is the shown count", async () => {
  await offer("continues");
  for (const mode of ["shadow", "off", null]) {
    await setMode(mode);
    const out = await tend();
    assert.doesNotMatch(out, /Links the daemon found/, String(mode));
    assert.ok(out.startsWith("## Waiting for your answer (0)\n"), String(mode));
  }
  await setMode("on");
  assert.match(await tend(), /Links the daemon found \(1\)/);
});

test("the section sits between the gists and the history", async () => {
  await offer("continues");
  const e = await entity("Gists");
  const a = await obs(e, "one", 5);
  const b = await obs(e, "two", 5);
  await rows(`INSERT INTO daemon_proposals (proposal_type, from_entity_id, reason, detail) VALUES ('consolidation', $1, 'r', $2::jsonb)`,
    [e, JSON.stringify({ entity_id: e, members: [a, b], gist: "a gist", model: "m" })]);
  const out = await tend();
  const gists = out.indexOf("### Gists (1)");
  const links = out.indexOf("### Links the daemon found (1)");
  const orphans = out.indexOf("### Not surfaced in 30+ days");
  assert.ok(gists >= 0 && links > gists && orphans > links, out);
});

test("a held offer (an entity closed since) waits unshown and is not counted; reopened, it is back", async () => {
  const o = await offer("continues");
  const name = (await rows<{ name: string }>(`SELECT name FROM entities WHERE id = $1`, [o.e]))[0].name;
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('forgetting', '{}'::jsonb) ON CONFLICT (key) DO NOTHING`);
  assert.match(await handleGraphShape(t.env, { action: "close", entity_name: name, reason: "we moved" }), /^Closed /);
  const held = await tend();
  assert.doesNotMatch(held, /Links the daemon found/);
  assert.ok(held.startsWith("## Waiting for your answer (0)\n"));
  assert.equal(Number((await t.db.query<{ count: string }>(PENDING_SHOWN_COUNT_SQL)).rows[0].count), 0);
  await handleGraphShape(t.env, { action: "reopen", entity_name: name });
  assert.match(await tend(), /Links the daemon found \(1\)/);
  assert.equal(Number((await t.db.query<{ count: string }>(PENDING_SHOWN_COUNT_SQL)).rows[0].count), 1);
});

// ---------------------------------------------------------------------------
// Accept
// ---------------------------------------------------------------------------

test("accept keeps the pair as a confirmed link by daemon:nightlinks, confirmed by self:tend, newer to older; touches both; labels the judgment accepted", async () => {
  const o = await offer("continues");
  const reply = await tend({ action: "accept", proposal_id: o.id });
  const [link] = await links();
  assert.equal(reply, `Linked by you in tend: observation #${o.newer} → observation #${o.older} (continues), link #${link.id}.\nProposal #${o.id} accepted.`);
  assert.equal(reply.split("\n")[0], TEND_PAIR_LINKED({ id: Number(link.id), status: "confirmed", existing: false, confirmedNow: false, touched: 2, from: { table: "observations", id: String(o.newer) }, to: { table: "observations", id: String(o.older) }, kind: "continues" }));
  assert.deepEqual(
    [link.from_table, link.from_id, link.to_table, link.to_id, link.family, link.kind, link.status, link.known_as, link.written_by, link.confirmed_by, link.shadow, link.strength],
    ["observations", String(o.newer), "observations", String(o.older), "history", "continues", "confirmed", "derived", "daemon:nightlinks", "self:tend", false, 1]);
  assert.match(String(link.judgment), new RegExp(`^link proposal #${o.id}: close and later; cosine 0\\.90`));
  assert.doesNotMatch(String(link.judgment), /hinge|latch|gate/, "no word of a memory");
  assert.equal(link.reason, null);
  assert.ok(link.resolved_at, "confirmed by the mind");
  assert.equal((await proposal(o.id)).status, "accepted");
  assert.equal((await proposal(o.id)).detail.link_id, Number(link.id));
  const touched = await rows<{ id: number; linked: boolean }>(`SELECT id, linked_at IS NOT NULL AS linked FROM observations ORDER BY id`);
  assert.deepEqual(touched.map((r) => r.linked), [true, true], "the touch by link");
  assert.deepEqual(await labels(), [{ label: "accepted", labelled_by: "self:tend" }]);
  // The mind sees it among its links, as one it accepted.
  const seen = await readLinks(t.env, null);
  assert.deepEqual(seen.rows.map((r) => [r.writtenBy, r.confirmedBy, r.status]), [["daemon:nightlinks", "self:tend", "confirmed"]]);
  // A second accept: it is answered.
  assert.equal(await tend({ action: "accept", proposal_id: o.id }), `There is no proposal #${o.id} waiting (it may be answered already). Nothing was written.`);
  assert.equal((await links()).length, 1);
});

test("an accepted link never fades, whatever its age; the mind's words are kept as its reason", async () => {
  const o = await offer("restates");
  const reply = await tend({ action: "accept", proposal_id: o.id, content: "Yes: it is the same thought." });
  assert.match(reply, /\(restates\)/);
  assert.equal((await links())[0].reason, "Yes: it is the same thought.");
  await t.db.exec(`UPDATE memory_links SET created_at = NOW() - interval '200 days'`);
  assert.deepEqual(await runLinkFade(t.env, new Date()), { lowered: 0 });
  assert.equal(Number((await links())[0].strength), 1);
});

test("resolves is kept as resolves", async () => {
  const o = await offer("resolves");
  assert.match(await tend({ action: "accept", proposal_id: o.id }), /\(resolves\)/);
  assert.equal((await links())[0].kind, "resolves");
});

// Bug 22 (Rusty, 21 Oct: accepted #47 and #48 with relation_type resonates_with; both were kept as the daemon's "continues").
test("a kind the mind chooses on a link offer is the kind kept, whatever the daemon offered; kept_as says so", async () => {
  const o = await offer("continues");
  const reply = await tend({ action: "accept", proposal_id: o.id, kind: " resonates " });
  assert.match(reply, /\(resonates\), link #\d+\.\nProposal #\d+ accepted\.$/);
  const [link] = await links();
  assert.equal(link.kind, "resonates");
  assert.equal((await proposal(o.id)).detail.kind, "continues", "what the daemon offered is kept as it was");
  assert.equal((await proposal(o.id)).detail.kept_as, "resonates");
  assert.equal((await proposal(o.id)).status, "accepted");
});

test("a directional kind the mind chooses runs newer to older, as the daemon's would", async () => {
  const o = await offer("continues");
  const reply = await tend({ action: "accept", proposal_id: o.id, kind: "overturned", content: "I see it differently now." });
  assert.match(reply, new RegExp(`observation #${o.newer} → observation #${o.older} \\(overturned\\)`));
  assert.equal((await links())[0].kind, "overturned");
});

test("with no kind the daemon's stands, and kept_as says that", async () => {
  const o = await offer("restates");
  await tend({ action: "accept", proposal_id: o.id, kind: "" });
  assert.equal((await links())[0].kind, "restates");
  assert.equal((await proposal(o.id)).detail.kept_as, "restates");
});

test("a kind that is not one of the kinds is answered with the kinds: nothing written, the offer pending", async () => {
  const o = await offer("continues");
  for (const kind of ["resonates_with", "Resonates", "tensions_with"]) {
    const reply = await tend({ action: "accept", proposal_id: o.id, kind });
    assert.equal(reply, `${LINK_KIND_UNKNOWN}\nProposal #${o.id} is still waiting.`, kind);
  }
  assert.match(LINK_KIND_UNKNOWN, /continues, resolves, overturned, restates, resonates, changed_mind, kept_despite/);
  assert.deepEqual(await links(), []);
  assert.equal((await proposal(o.id)).status, "pending");
  assert.deepEqual(await labels(), [{ label: null, labelled_by: null }]);
});

test("relation_type alone on a link offer is answered: link offers take kind; nothing written, the offer pending", async () => {
  const o = await offer("continues");
  const reply = await tend({ action: "accept", proposal_id: o.id, relation_type: "resonates_with" });
  assert.equal(reply, TEND_LINK_RELATION_TYPE(o.id, LINK_KINDS, "continues"));
  assert.equal(reply, `Proposal #${o.id} is a link offer: it takes kind, not relation_type. Accept it again with a kind (continues, resolves, overturned, restates, resonates, changed_mind, kept_despite), ` +
    `or with no kind to keep the daemon's (continues). Nothing was written; #${o.id} is still pending.`);
  assert.deepEqual(await links(), []);
  assert.equal((await proposal(o.id)).status, "pending");
  assert.deepEqual(await labels(), [{ label: null, labelled_by: null }]);
  // White space is not a relation_type.
  assert.match(await tend({ action: "accept", proposal_id: o.id, relation_type: "  " }), /\(continues\), link #/);
});

test("relation_type on a disagreement lists only the kinds that offer takes", async () => {
  const o = await offer("contradicts");
  const reply = await tend({ action: "accept", proposal_id: o.id, relation_type: "tensions_with" });
  assert.equal(reply, TEND_LINK_RELATION_TYPE(o.id, CONTRA_KINDS, null));
  assert.ok(reply.includes(`Accept it again with a kind (overturned, changed_mind, resonates). Nothing was written; #${o.id} is still pending.`), reply);
  assert.doesNotMatch(reply, /kept_despite|continues/);
  assert.deepEqual(await links(), []);
  assert.equal((await proposal(o.id)).status, "pending");
});

test("relation_type with a kind: the kind decides and relation_type is ignored, on a link offer and on a disagreement", async () => {
  const o = await offer("continues");
  assert.match(await tend({ action: "accept", proposal_id: o.id, kind: "resolves", relation_type: "resonates_with" }), /\(resolves\), link #/);
  assert.equal((await links())[0].kind, "resolves");
  const c = await offer("contradicts");
  assert.match(await tend({ action: "accept", proposal_id: c.id, kind: "changed_mind", relation_type: "resonates_with" }), /\(changed_mind\), link #/);
  assert.deepEqual((await links()).map((l) => l.kind), ["resolves", "changed_mind"]);
});

test("a mind-chosen kept_despite meets the checks it meets everywhere: a reason, and an overturn of its own standing", async () => {
  const o = await offer("continues");
  const noReason = await tend({ action: "accept", proposal_id: o.id, kind: "kept_despite" });
  assert.equal(noReason, `${LINK_KEPT_DESPITE_NO_REASON}\nProposal #${o.id} is still waiting.`);
  const noOverturn = await tend({ action: "accept", proposal_id: o.id, kind: "kept_despite", content: "It held for years." });
  assert.equal(noOverturn, `${LINK_KEPT_DESPITE_NOT_OVERTURNED({ table: "observations", id: String(o.older) })}\nProposal #${o.id} is still waiting.`);
  assert.deepEqual(await links(), []);
  assert.equal((await proposal(o.id)).status, "pending", "the claim went back with the refusal");
  // An own overturn of the older memory stands: now it is kept.
  const other = await obs(o.e, "I overturned the old latch.", 10);
  await t.db.query(
    `INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by, reason)
     VALUES ('observations', $1, 'observations', $2, 'history', 'overturned', 'confirmed', 'lived', 'self', 'it was wrong')`, [String(other), String(o.older)]);
  assert.match(await tend({ action: "accept", proposal_id: o.id, kind: "kept_despite", content: "It held for years." }), /link #\d+\.\nProposal #\d+ accepted\.$/);
  const kept = (await links()).filter((l) => l.kind === "kept_despite");
  assert.equal(kept.length, 1);
  assert.equal(kept[0].reason, "It held for years.");
  assert.equal((await proposal(o.id)).detail.kept_as, "kept_despite");
});

test("the offers say that kind is optional and the mind's wins; a disagreement alone does not carry the note", async () => {
  await offer("continues");
  const out = await tend();
  assert.ok(out.includes(TEND_LINKS_KIND_NOTE), out);
  assert.match(TEND_LINKS_KIND_NOTE, /Your kind wins; with none, the daemon's stands\./);
  await t.db.exec(`DELETE FROM judgments; DELETE FROM daemon_proposals`);
  await offer("contradicts");
  assert.doesNotMatch(await tend(), /Your kind wins/);
});

test("a disagreement without a kind writes nothing and stays pending; with a kind the mind did not get from the offer it is refused the same", async () => {
  const o = await offer("contradicts");
  for (const params of [{}, { kind: "continues" }, { kind: "" }, { kind: "kept_despite" }]) {
    const reply = await tend({ action: "accept", proposal_id: o.id, ...params });
    assert.ok(reply.includes("With no kind, nothing is written."), JSON.stringify(params));
    assert.ok(reply.endsWith(`\nProposal #${o.id} is still waiting.`));
  }
  assert.deepEqual(await links(), []);
  assert.equal((await proposal(o.id)).status, "pending");
  assert.deepEqual(await labels(), [{ label: null, labelled_by: null }]);
});

test("a disagreement accepted with a kind is kept as that kind; overturned with the mind's words is its own overturn", async () => {
  for (const kind of ["overturned", "changed_mind", "resonates"]) {
    await t.db.exec(`DELETE FROM memory_links; DELETE FROM daemon_proposals; DELETE FROM observations`);
    const o = await offer("contradicts");
    const reply = await tend({ action: "accept", proposal_id: o.id, kind, content: "I was wrong about the gate." });
    assert.match(reply, new RegExp(`\\(${kind}\\)`));
    const [link] = await links();
    assert.deepEqual([link.kind, link.written_by, link.confirmed_by, link.reason], [kind, "daemon:nightlinks", "self:tend", "I was wrong about the gate."]);
  }
});

test("accept is refused, nothing written and the offer pending, when an end has become the daemon's reading", async () => {
  const o = await offer("continues");
  await t.db.query(`UPDATE observations SET known_as = 'derived', written_by = 'daemon:consolidation' WHERE id = $1`, [o.older]);
  const reply = await tend({ action: "accept", proposal_id: o.id });
  assert.match(reply, /is the daemon's reading \(derived\), not a memory a link can name\nProposal #\d+ is still waiting\.$/);
  assert.deepEqual(await links(), []);
  assert.equal((await proposal(o.id)).status, "pending");
});

test("only the mind accepts or rejects a link offer: an HTTP caller is refused", async () => {
  const o = await offer("continues");
  const ctx = httpContext(new Request("http://x/api/proposals", { headers: { "X-Mind-Actor": "dashboard" } }));
  assert.match(await tend({ action: "accept", proposal_id: o.id }, ctx), /is the mind's to accept, in tend; only the mind accepts a link\./);
  assert.match(await tend({ action: "reject", proposal_id: o.id }, ctx), /is the mind's to reject, in tend; only the mind rejects a link\./);
  const res = await handleApiProposals(new Request(`http://x/api/proposals/${o.id}/accept`, { method: "POST", body: "{}", headers: { "X-Mind-Actor": "dashboard" } }), t.env, ["api", "proposals", String(o.id), "accept"]);
  assert.equal(res.status, 409);
  assert.equal((await proposal(o.id)).status, "pending");
  assert.deepEqual(await links(), []);
  // The Observatory list leaves it out.
  const list = await handleApiProposals(new Request("http://x/api/proposals"), t.env, ["api", "proposals"]);
  assert.deepEqual(await list.json(), []);
});

// ---------------------------------------------------------------------------
// Reject
// ---------------------------------------------------------------------------

test("reject is permanent: labelled rejected, no link, and the pair is never offered again", async () => {
  const o = await offer("continues");
  assert.equal(await tend({ action: "reject", proposal_id: o.id }), `Proposal #${o.id} rejected.`);
  const p = await proposal(o.id);
  assert.equal(p.status, "rejected");
  assert.equal(p.co_count_at_resolution, null, "no Gate J stamp: it never comes back");
  assert.deepEqual(await links(), []);
  assert.deepEqual(await labels(), [{ label: "rejected", labelled_by: "self:tend" }]);
  assert.equal(await tend({ action: "reject", proposal_id: o.id }), `There is no proposal #${o.id} waiting (it may be answered already). Nothing was written.`);
  assert.doesNotMatch(await tend(), /Links the daemon found/);
});

test("end to end: the night offers a pair, the mind rejects it, and the next nights never offer it again; the one it accepts is a link", async () => {
  const unit = (k: number, cos: number) => { const v = Array.from({ length: 768 }, () => 0); v[2 * k] = cos; v[2 * k + 1] = Math.sqrt(1 - cos * cos); return v; };
  const made: Array<{ newer: number; older: number }> = [];
  for (let k = 0; k < 2; k++) {
    const e = await entity(`Place ${k}`);
    const older = await obs(e, `the latch jammed ${k}`, 20);
    const newer = await obs(e, `the hinge mended ${k}`, 1);
    await vectorUpsert(dbOf(t.env), [
      { id: `obs-${e}-${older}`, values: tagForTests(unit(k, 0.9)), model: WORKERS_EMBEDDING_MODEL, metadata: { source: "observation", content: "x" } },
      { id: `obs-${e}-${newer}`, values: tagForTests(unit(k, 1)), model: WORKERS_EMBEDDING_MODEL, metadata: { source: "observation", content: "x" } },
    ]);
    made.push({ newer, older });
  }
  assert.equal((await runNightLinks(t.env, new Date(), "on")).offered, 2);
  const [first, second] = (await rows<{ id: number; from_obs_id: number }>(`SELECT id, from_obs_id FROM daemon_proposals WHERE proposal_type = 'link' ORDER BY id`));
  assert.match(await tend(), /Links the daemon found \(2\)/);
  await tend({ action: "reject", proposal_id: first.id });
  assert.match(await tend({ action: "accept", proposal_id: second.id }), /^Linked by you in tend: observation #\d+ → observation #\d+ \(continues\), link #\d+\.\nProposal #\d+ accepted\.$/);
  await rows(`UPDATE judgments SET call_id = 'night-20260101'`);
  assert.deepEqual(await runNightLinks(t.env, new Date(), "on"), { weighed: 0, candidates: 0, offered: 0, expired: 0 });
  const judged = await rows<{ label: string | null; subject_id: string }>(`SELECT label, subject_id FROM judgments ORDER BY id`);
  assert.deepEqual(judged.map((r) => r.label).sort(), ["accepted", "rejected"]);
  void made;
});

// ---------------------------------------------------------------------------
// The lesson half, through the seam
// ---------------------------------------------------------------------------

test("lessons: listed only while lesson_proposals and lessons are on, through lessonOffersSection; a lesson row is never a relation", async () => {
  const e = await entity("Lessons");
  const a = await obs(e, "one", 3);
  const lesson = (await rows<{ id: number }>(`INSERT INTO daemon_proposals (proposal_type, reason, detail) VALUES ('lesson', 'From 2 memories', $1::jsonb) RETURNING id`,
    [JSON.stringify({ members: [a], text: "t" })]))[0].id;
  const calls: string[] = [];
  const restore = setLessonGlueForTests({
    lessonOffersSection: async () => { calls.push("section"); return { count: 1, text: "### Lessons the daemon drafted (1)\n*intro*\n\n**#1** From 2 memories.\n\n" }; },
  });
  try {
    const off = await tend();
    assert.doesNotMatch(off, /Lessons the daemon drafted|Cross-Entity/);
    assert.ok(off.startsWith("## Waiting for your answer (0)\n"));
    assert.deepEqual(calls, [], "not asked while the switch is off");
    await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('lesson_proposals', 'true'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
    const alone = await tend();
    assert.doesNotMatch(alone, /Lessons the daemon drafted/);
    assert.ok(alone.startsWith("## Waiting for your answer (0)\n"), "not counted with lessons off: a kept lesson could not be found (system check S2)");
    assert.deepEqual(calls, [], "not asked with lessons off");
    await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('lessons', 'true'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
    const on = await tend();
    assert.deepEqual(calls, ["section"]);
    assert.ok(on.startsWith("## Waiting for your answer (1)\n"), "counted");
    assert.ok(on.includes("### Lessons the daemon drafted (1)\n*intro*\n\n**#1** From 2 memories.\n\n"));
    assert.doesNotMatch(on, /Cross-Entity/);
    void lesson;
  } finally {
    restore();
  }
});

test("lessons: a section that cannot be read is skipped, not fatal", async () => {
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('lesson_proposals', 'true'::jsonb), ('lessons', 'true'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
  const restore = setLessonGlueForTests({ lessonOffersSection: async () => { throw new Error("not built: lessonOffersSection"); } });
  console.error = () => {};
  try {
    assert.ok((await tend()).startsWith("## Waiting for your answer (0)\n"));
  } finally {
    restore();
  }
});

test("lessons: accept and reject go to P5's functions with the proposal row and the params; HTTP callers are refused", async () => {
  const lesson = (await rows<{ id: number }>(`INSERT INTO daemon_proposals (proposal_type, reason, detail) VALUES ('lesson', 'r', $1::jsonb) RETURNING id`, [JSON.stringify({ members: [], text: "t" })]))[0].id;
  const seen: Array<[string, unknown, unknown]> = [];
  const restore = setLessonGlueForTests({
    acceptLessonProposal: async (_env, ctx, proposal, params) => { seen.push(["accept", ctx.actor, { id: proposal.id, type: proposal.proposal_type, params }]); return "Lesson #9 kept."; },
    rejectLessonProposal: async (_env, ctx, proposal) => { seen.push(["reject", ctx.actor, { id: proposal.id, type: proposal.proposal_type }]); return "Proposal rejected, fake."; },
  });
  try {
    const http = httpContext(new Request("http://x", { headers: { "X-Mind-Actor": "dashboard" } }));
    assert.match(await tend({ action: "accept", proposal_id: lesson }, http), /only the mind accepts a lesson\./);
    assert.match(await tend({ action: "reject", proposal_id: lesson }, http), /only the mind rejects a lesson\./);
    assert.deepEqual(seen, []);
    assert.equal(await tend({ action: "accept", proposal_id: lesson, content: "mine" }), "Lesson #9 kept.");
    assert.equal(await tend({ action: "reject", proposal_id: lesson }), "Proposal rejected, fake.");
    assert.deepEqual(seen, [
      ["accept", "self:tend", { id: lesson, type: "lesson", params: { action: "accept", proposal_id: lesson, content: "mine" } }],
      ["reject", "self:tend", { id: lesson, type: "lesson" }],
    ]);
  } finally {
    restore();
  }
});
