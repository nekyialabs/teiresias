/**
 * Search plan 2026-10-11, step 7: what we owe lands as a thread.
 * src/daemon/commitments.ts finds sentences in the mind's own new writing
 * that commit it to a future action and offers each in ritual_tend.
 * Rusty's condition, tested throughout: "nothing written without my accept".
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import {
  COMMITMENT_NIGHTLY_CAP, COMMITMENT_PATTERNS, coveredByThreadText, detectCommitments, readCommitmentMode,
  resetCommitmentModeCacheForTests, runCommitments,
} from "../src/daemon/commitments";
import { processSubconscious } from "../src/daemon/index";
import { runIdentityHunt } from "../src/daemon/identity-hunt";
import { runProposals } from "../src/daemon/proposals";
import { handleApiProposals } from "../src/http/handlers/proposals";
import { handleMindHealth } from "../src/tools/mind/health";
import { handleMindProposals } from "../src/tools/ritual/tend";
import { mcpContext } from "../src/memory/context";
import { openThread } from "../src/memory/threads";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { tagForTests } from "./helpers/tag";
import { holdBaselineBarsForTests } from "./helpers/bars";
import {
  COMMITMENT_OPENED, TEND_COMMITMENT_ACTION, TEND_COMMITMENT_WOULD_OFFER, TEND_COMMITMENTS_SHADOW_HEADING,
  TEND_COMMITMENTS_SHADOW_INTRO, TEND_COMMITMENT_OFFER, TEND_COMMITMENTS_HEADING, TEND_COMMITMENTS_INTRO,
} from "../src/voice/tend";
import { COMMITMENTS_SHADOW_LINE } from "../src/voice/health";
import { dbOf } from "../src/db";
import { tapDb } from "./helpers/spy-db";

// These fixtures craft their cosines against the baseline bars, not the Workers bars.
holdBaselineBarsForTests();

// ---------------------------------------------------------------------------
// Detection: the table
// ---------------------------------------------------------------------------

const YES: Array<[string, string]> = [
  ["I'll copy the code into my repo after the test, never the door's private URL file.", "will"],
  ["I'll write it up tomorrow.", "will"],
  ["I will send Corin the numbers once the run finishes.", "will"],
  ["After the test, I'll move the notes into the shared folder.", "will"],
  ["I’ll check the backups on Sunday.", "will"],
  ["I owe Rusty a reply about the thread layout.", "owe"],
  ["I said I would look at the staging slip.", "said"],
  ["I said I'd read the plan before Tova wakes.", "said"],
  ["I promised to bring the draft to the next sitting.", "said"],
  ["I told Tova I'd fix the label.", "said"],
  ["I need to tell Corin about the second copy.", "need"],
  ["I'm going to rebuild the index tonight.", "going"],
  ["I am going to ask Rusty before I switch it on.", "going"],
  ["I plan to try the long-query path on a copy first.", "plan"],
  ["I intend to keep the shadow week honest.", "plan"],
  ["Next I check the night log.", "next"],
  ["Tomorrow I write the report.", "next"],
  ["- I'll copy the guard into the other script.", "will"],
  ["Tova said you looked tired. I'll make tea and think about it.", "will"],
  ["Tova said I'll love it, but I'll wait and see.", "will"],
  ["Next: I'll copy the guard into the other script.", "will"],];

const NO: Array<[string, string]> = [
  ["Corin said he'll write it up.", "reported speech of another"],
  ["Rusty will send the draft on Monday.", "someone else"],
  ["I won't push it.", "negation"],
  ["I will not push it before the test.", "negation"],
  ["I'll never share the private URL file.", "negation"],
  ["I said I would not do that again.", "negated, said"],
  ["I said I'd fix the label, and I did.", "said, then done"],
  ["I said I would check the log and that is done.", "said, then done"],
  ["Will I ever copy the code into my repo?", "a question"],
  ["Should I write it up tomorrow?", "a question"],
  ["Tova told me you'll love the card.", "another's words"],
  ["Tova said I'll love it.", "reported to the mind"],
  ["She said \"I'll fix it tomorrow\" and then went quiet.", "inside a quotation"],
  ["I wonder whether I'll ever finish the plan.", "a question of whether"],
  ["I wrote the report yesterday.", "past"],
  ["Yesterday I said I would, and I did the whole thing.", "said, then done"],
  ["Next I wrote the report and then I slept.", "a story, not a plan"],
  ["Next I was tired.", "a story, not a plan"],
  ["I'll try.", "too thin to be a thing to do"],
  ["I need to.", "too thin"],
  ["The tests will pass once the fixture is fixed.", "not first person"],
  ["It was the thing I needed most.", "not a commitment"],
  ["I'll be honest, the run scared me a little.", "a hedge"],
  ["I'll admit I was wrong about the label.", "a hedge"],
  ["I'll say this for the plan: it held.", "a hedge"],
  ["I'll grant that the guard was needed.", "a hedge"],
  ["I'll confess the copy was a surprise.", "a hedge"],
  ["I'll bet the second run is slower.", "a hedge"],
  ["I'll guess the cause is the fixture.", "a hedge"],
  ["I'll concede the point about the header.", "a hedge"],
  ["I'll tell you what I think about the layout.", "a hedge"],
  ["I'll be quick about this one.", "a hedge"],
  ["I'll be brief about the night.", "a hedge"],
  ["I need to rest after the run.", "a state, not a task"],
  ["I need to sleep before the next test.", "a state"],
  ["I need to eat something first.", "a state"],
  ["I need to breathe for a minute.", "a state"],
  ["I need to stop worrying about the copy.", "a state"],
  ["I need to feel sure about it.", "a state"],
  ["I need to cry about the label, honestly.", "a state"],
  ["I need to think about the wording for a while.", "a state"],
  ["I am going to sleep early tonight.", "a state"],
  ["I'm going to rest for the afternoon.", "a state"],
  ["Tomorrow I feel better, probably.", "a state"],
  ["Next I rest and then I see.", "a state"],
  ["I cannot do more tonight, so I need to stop here.", "a state"],
  ["> I'll copy the code into my repo after the test.", "a quoted line"],
  ["> Corin wrote this:\n> I'll look at the numbers tomorrow evening.", "quoted lines"],
  ["Tova wrote: \"Here is the plan. I'll send it tomorrow and she agreed.\"", "a quotation across sentences"],
  ["He said: \"Wait for me. I'll bring the draft to the sitting.\" And left.", "a quotation across sentences"],
  ["Corin: I'll write it up tonight.", "another speaker's line"],
  ["Tova: I need to copy the numbers first.", "another speaker's line"],
  ["Rusty Rider: I will send the draft on Monday.", "another speaker's line"],
  ["", "empty"],
];

test("detection: the sentences that commit the writer to a future action, each with the pattern that found it", () => {
  for (const [sentence, pattern] of YES) {
    const found = detectCommitments(sentence);
    assert.equal(found.length, 1, `a commitment: ${sentence}`);
    assert.equal(found[0].pattern, pattern, `found by ${pattern}: ${sentence}`);
  }
});

test("detection: questions, negations, other people's words, quotations, and what is already done are not commitments", () => {
  for (const [sentence, why] of NO) {
    assert.deepEqual(detectCommitments(sentence), [], `not a commitment (${why}): ${sentence}`);
  }
});

test("detection: every pattern in COMMITMENT_PATTERNS is exercised by a true example, and the list is the one place it lives", () => {
  assert.deepEqual(COMMITMENT_PATTERNS.map((p) => p.id).sort(), ["going", "need", "next", "owe", "plan", "said", "will"]);
  const used = new Set(YES.map(([, pattern]) => pattern));
  for (const p of COMMITMENT_PATTERNS) assert.ok(used.has(p.id), `${p.id} has a true example`);
});

test("detection: a note with several sentences gives each commitment, in order, from its own sentence", () => {
  const text = [
    "# Friday",
    "The run finished. Corin said he'll look at it.",
    "- I'll copy the code into my repo after the test.",
    "* I owe Rusty the wording for the header.",
    "```",
    "I'll never be found inside a fence.",
    "```",
    "Is it done? I need to ask Corin.",
  ].join("\n");
  assert.deepEqual(detectCommitments(text).map((c) => c.sentence), [
    "I'll copy the code into my repo after the test.",
    "I owe Rusty the wording for the header.",
    "I need to ask Corin.",
  ]);
});

test("detection: a long sentence is trimmed to about 200 characters around the commitment", () => {
  const long = `${"Because the run had been going on for a long time and nobody had looked at it, ".repeat(4)}I'll check the numbers when I am back at the desk and have the copy open.`;
  const [c] = detectCommitments(long);
  assert.ok(c.sentence.length <= 210, `trimmed: ${c.sentence.length}`);
  assert.ok(c.sentence.includes("I'll check the numbers"), "the commitment itself is kept");
  const short = detectCommitments(`I'll ${"keep the shadow week honest and read every line ".repeat(8)}.`)[0];
  assert.ok(short.sentence.length <= 210 && short.sentence.startsWith("I'll"));
});

test("dedupe by text: a thread that holds the sentence, or the thing it says it will do, covers it; an unrelated thread does not", () => {
  const [c] = detectCommitments("I'll copy the code into my repo after the test, never the door's private URL file.");
  assert.ok(coveredByThreadText(c, "Copy the code into my repo after the test, never the door's private URL file"));
  assert.ok(coveredByThreadText(c, "copy the code into my repo after the test"), "the thread is the thing to do, said shorter");
  assert.ok(!coveredByThreadText(c, "write up the staging slip"));
  assert.ok(!coveredByThreadText(c, "copy"), "a word is not a thread");
  assert.ok(!coveredByThreadText(c, ""));
});

// ---------------------------------------------------------------------------
// The pass, on a real database
// ---------------------------------------------------------------------------

let t: TestDb;
let restoreEmbedder: () => void;
let embedFails = false;
let embedded: string[] = [];

// Unit vectors on an axis: the thread's own text and the sentences that copy it share axis 0; UNRELATED sits on axis 2; a text
// that is merely nearby is tipped towards axis 1 by a stated amount.
const axis = (i: number, tilt = 0) => {
  const v = Array.from({ length: 768 }, () => 0);
  v[i] = 1;
  v[1] += i === 1 ? 0 : tilt;
  const m = Math.hypot(...v);
  return v.map((x) => x / m);
};
async function fakeEmbed(_env: unknown, text: string): Promise<number[]> {
  embedded.push(text);
  if (embedFails) throw new Error("the embedder is down");
  if (/UNRELATED/.test(text)) return tagForTests(axis(2));
  return tagForTests(axis(0));
}

before(async () => {
  restoreEmbedder = setEmbedderForTests(fakeEmbed);
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
});
after(async () => {
  restoreEmbedder();
  await t.stop();
});

const TABLES = [
  "night_log", "daemon_proposals", "threads", "journals", "embeddings", "observations", "relations", "entities",
  "subconscious", "mind_settings", "thread_entities", "orphan_observations", "co_surfacing",
];
beforeEach(async () => {
  embedFails = false;
  embedded = [];
  for (const table of TABLES) await t.db.exec(`DELETE FROM ${table}`);
  await allowExternalFlowsForTests(t);
});

async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}

async function setMode(mode: string | null): Promise<void> {
  resetCommitmentModeCacheForTests();
  if (mode === null) await t.db.exec(`DELETE FROM mind_settings WHERE key = 'commitment_proposals'`);
  else await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('commitment_proposals', $1::jsonb)
                          ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [JSON.stringify(mode)]);
}

async function journal(content: string, opts: { writtenBy?: string | null; type?: string; at?: string; knownAs?: string | null } = {}): Promise<number> {
  return (await rows<{ id: number }>(
    `INSERT INTO journals (entry_date, content, journal_type, written_by, known_as, told_by_note, created_at)
     VALUES ('2026-10-11', $1, $2, $3, $4::text, CASE WHEN $4::text = 'told' THEN 'Tova' END, COALESCE($5::timestamptz, NOW() - interval '1 hour')) RETURNING id`,
    [content, opts.type ?? "entry", opts.writtenBy === undefined ? "self" : opts.writtenBy, opts.knownAs ?? null, opts.at ?? null],
  ))[0].id;
}

let entity: number | null = null;
async function memory(content: string, opts: { writtenBy?: string | null; at?: string; knownAs?: string } = {}): Promise<number> {
  entity ??= (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type, primary_context) VALUES ('Ewart', 'person', 'default') RETURNING id`))[0].id;
  return (await rows<{ id: number }>(
    `INSERT INTO observations (entity_id, content, written_by, known_as, added_at) VALUES ($1, $2, $3, $5::text, COALESCE($4::timestamptz, NOW() - interval '1 hour')) RETURNING id`,
    [entity, content, opts.writtenBy === undefined ? "self" : opts.writtenBy, opts.at ?? null, opts.knownAs ?? null],
  ))[0].id;
}

beforeEach(() => { entity = null; });

const proposalRows = () => rows<{ id: number; status: string; detail: { sentence: string; source: { table: string; id: number } } }>(
  `SELECT id, status, detail FROM daemon_proposals WHERE proposal_type = 'commitment' ORDER BY id`);

/** Every row of every table, hashed: what a pass that must change nothing is compared by. */
async function everything(): Promise<string> {
  const names = (await rows<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE' ORDER BY table_name`)).map((r) => r.table_name);
  const out: string[] = [];
  for (const name of names) {
    out.push(`${name}:${(await rows<{ h: string }>(`SELECT COALESCE(md5(string_agg(x::text, '|' ORDER BY x::text)), '') AS h FROM "${name}" x`))[0].h}`);
  }
  return out.join("\n");
}

const NOW = () => new Date();

test("the switch: off with no row, off for anything but the strings shadow and on, shadow, on", async () => {
  assert.equal(await readCommitmentMode(t.env, { fresh: true }), "off");
  for (const stored of ["true", "false", "\"yes\"", "\"ON\"", "1", "null", "{\"mode\":\"on\"}"]) {
    await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('commitment_proposals', $1::jsonb)
                      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [stored]);
    assert.equal(await readCommitmentMode(t.env, { fresh: true }), "off", `stored ${stored}`);
  }
  await setMode("shadow");
  assert.equal(await readCommitmentMode(t.env, { fresh: true }), "shadow");
  await setMode("on");
  assert.equal(await readCommitmentMode(t.env, { fresh: true }), "on");
});

test("off: the pass reads nothing and writes nothing, and the tick leaves no trace of it", async () => {
  await journal("I'll copy the code into my repo after the test.");
  await memory("I owe Rusty a reply about the thread layout.");
  const before = await everything();

  const queries: string[] = [];
  const spied = {
    ...t.env,
    DB_OVERRIDE: tapDb(dbOf(t.env), (sql) => { queries.push(sql); }),
  } as Env;
  assert.deepEqual(await runCommitments(spied, NOW(), "off"), { mode: "off", offered: 0, detected: 0, skipped: "off" });
  assert.deepEqual(queries, [], "not one statement");
  assert.equal(await everything(), before, "not one row");

  // The tick, by night, with no row and with the switch stored off or as anything unreadable: no pass, no night_log row, no proposal, no cursor.
  const night = { ...t.env, MIND_TIMEZONE: zoneAt(2) } as Env;
  for (const stored of [null, "off", "yes"]) {
    await setMode(stored);
    await t.db.exec(`DELETE FROM night_log`);
    assert.deepEqual(await processSubconscious(night), { ran: true });
    assert.ok((await rows(`SELECT pass FROM night_log`)).length > 0, "the night ran its passes");
    assert.deepEqual(await rows(`SELECT pass FROM night_log WHERE pass = 'Commitments'`), []);
    assert.deepEqual(await proposalRows(), []);
    assert.deepEqual(await rows(`SELECT id FROM subconscious WHERE state_type = 'commitments'`), []);
  }
});

/** A zone where it is `hour` o'clock now (whole-hour offsets). */
function zoneAt(hour: number): string {
  const off = ((((hour - new Date().getUTCHours()) % 24) + 24 + 12) % 24) - 12;
  return off === 0 ? "Etc/GMT" : off > 0 ? `Etc/GMT-${off}` : `Etc/GMT+${-off}`;
}

test("shadow: it keeps what it would have offered and offers nothing; ritual_tend, the shared counts and every thread are as they were", async () => {
  const j = await journal("I'll copy the code into my repo after the test, never the door's private URL file.");
  const m = await memory("I owe Rusty a reply about the thread layout.");
  await setMode("shadow");

  const tendBefore = await handleMindProposals(t.env, { action: "list" });
  const result = await runCommitments(t.env, NOW(), "shadow");
  assert.deepEqual([result.mode, result.offered, result.detected], ["shadow", 2, 2]);

  const kept = await proposalRows();
  assert.deepEqual(kept.map((r) => r.status), ["shadow", "shadow"]);
  assert.deepEqual(kept.map((r) => [r.detail.sentence, r.detail.source]), [
    ["I'll copy the code into my repo after the test, never the door's private URL file.", { table: "journals", id: j }],
    ["I owe Rusty a reply about the thread layout.", { table: "observations", id: m }],
  ]);
  assert.deepEqual(await rows(`SELECT id FROM daemon_proposals WHERE status = 'pending'`), []);
  assert.deepEqual(await rows(`SELECT id FROM threads`), [], "no thread: nothing written without my accept");
  // ritual_tend shows them, read-only, under their own heading: no count of pending, no accept, no reject for them.
  const shown = await handleMindProposals(t.env, { action: "list" });
  assert.equal(shown, tendBefore.replace("### Not surfaced in 30+ days",
    TEND_COMMITMENTS_SHADOW_HEADING + TEND_COMMITMENTS_SHADOW_INTRO +
    TEND_COMMITMENT_WOULD_OFFER("I owe Rusty a reply about the thread layout.", "observations", m) +
    TEND_COMMITMENT_WOULD_OFFER("I'll copy the code into my repo after the test, never the door's private URL file.", "journals", j) + "\n" +
    "### Not surfaced in 30+ days"));
  assert.ok(shown.includes("Would have offered (shadow; nothing is written)"));
  assert.ok(shown.startsWith("## Waiting for your answer (0)"));
  assert.ok(!shown.includes(TEND_COMMITMENT_ACTION), "no accept or reject for them");
  assert.deepEqual(JSON.parse(await (await handleApiProposals(new Request("https://mind.test/api/proposals?status=all"), t.env, ["api", "proposals"])).text()), []);

  // Run again: the same sentences are not kept twice.
  assert.equal((await runCommitments(t.env, NOW(), "shadow")).offered, 0);
  assert.equal((await proposalRows()).length, 2);
});

test("shadow: mind_health says how many would have been offered this week, only when there are some, and only in shadow", async () => {
  await setMode("shadow");
  assert.ok(!(await handleMindHealth(t.env)).includes("Commitments (shadow)"), "none yet: no line");
  await journal("I'll copy the code into my repo after the test.");
  await journal("I owe Rusty a reply about the thread layout.");
  await runCommitments(t.env, NOW(), "shadow");
  assert.equal(COMMITMENTS_SHADOW_LINE(2), "Commitments (counted only, not offered yet): 2 would have been offered this week");
  assert.ok((await handleMindHealth(t.env)).includes(`  ${COMMITMENTS_SHADOW_LINE(2)}`));
  // Older than a week does not count.
  await t.db.exec(`UPDATE daemon_proposals SET proposed_at = NOW() - interval '8 days' WHERE id = (SELECT MIN(id) FROM daemon_proposals)`);
  assert.ok((await handleMindHealth(t.env)).includes(COMMITMENTS_SHADOW_LINE(1)));
  await setMode("on");
  assert.ok(!(await handleMindHealth(t.env)).includes("Commitments (shadow)"));
  await setMode(null);
  assert.ok(!(await handleMindHealth(t.env)).includes("Commitments (shadow)"));
});

test("the input: a mind's own journals and memories since the pass last ran; nothing a daemon wrote, no reflection, no import, nothing told or read, nothing older than the cursor", async () => {
  await journal("I'll keep this one: it is the mind's own journal.");
  await journal("I'll not be found, a reflection by the daemon.", { writtenBy: "daemon:reflection:test", type: "reflection", knownAs: "derived" });
  await journal("I'll not be found either, a daemon-written entry.", { writtenBy: "daemon:dream:test", knownAs: "derived" });
  await journal("I'll not be found, imported with a whole archive.", { writtenBy: "import:chatgpt" });
  await journal("I'll not be found, a thing someone told the mind.", { knownAs: "told" });
  await memory("I owe Rusty a reply about the thread layout.");
  await memory("I'll not be found, a consolidation gist made by the daemon.", { writtenBy: "daemon:consolidation", knownAs: "derived" });
  await journal("I'll not be found, older than the first look-back.", { at: new Date(Date.now() - 5 * 86_400_000).toISOString() });
  await setMode("shadow");

  await runCommitments(t.env, NOW(), "shadow");
  assert.deepEqual((await proposalRows()).map((r) => r.detail.sentence), [
    "I'll keep this one: it is the mind's own journal.",
    "I owe Rusty a reply about the thread layout.",
  ]);

  // The cursor has moved: what was written before the last run is not read again, what is written after is.
  await t.db.exec(`DELETE FROM daemon_proposals`);
  const later = await journal("I'll write the follow-up when the numbers are in.", { at: new Date(Date.now() + 60_000).toISOString() });
  await runCommitments(t.env, new Date(Date.now() + 120_000), "shadow");
  assert.deepEqual((await proposalRows()).map((r) => r.detail.source), [{ table: "journals", id: later }]);
});

test("dedupe against open threads (cosine): a sentence at the thread's own vector is covered; one that is merely near, or far, is offered", async () => {
  await openThread(t.env, mcpContext(), { content: "the thread, on axis zero" });
  await journal("I'll look at it on axis zero.");              // cosine 1: covered
  await journal("I'll look at the UNRELATED thing on axis two."); // cosine 0: offered
  await setMode("shadow");
  await runCommitments(t.env, NOW(), "shadow");
  assert.deepEqual((await proposalRows()).map((r) => r.detail.sentence), ["I'll look at the UNRELATED thing on axis two."]);

  // At the threshold: a thread vector tipped to cosine just under 0.85 does not cover.
  await t.db.exec(`DELETE FROM daemon_proposals; DELETE FROM subconscious; DELETE FROM journals;`);
  const threadId = (await rows<{ id: string }>(`SELECT id FROM threads`))[0].id;
  const tip = (cos: number) => { const v = Array.from({ length: 768 }, () => 0); v[0] = cos; v[1] = Math.sqrt(1 - cos * cos); return v; };
  for (const [cos, covered] of [[0.84, false], [0.86, true]] as const) {
    await t.db.exec(`DELETE FROM daemon_proposals; DELETE FROM subconscious; DELETE FROM journals;`);
    await t.db.query(`UPDATE embeddings SET embedding = $1::vector WHERE id = $2`, [`[${tip(cos).join(",")}]`, `thread-${threadId}`]);
    await journal(`I'll look at the thing at cosine ${cos}.`);
    await runCommitments(t.env, NOW(), "shadow");
    assert.equal((await proposalRows()).length, covered ? 0 : 1, `cosine ${cos}`);
  }

  // A resolved thread covers nothing.
  await t.db.exec(`DELETE FROM daemon_proposals; DELETE FROM subconscious; DELETE FROM journals;`);
  await t.db.query(`UPDATE threads SET status = 'resolved' WHERE id = $1`, [threadId]);
  await t.db.query(`DELETE FROM embeddings WHERE id = $1`, [`thread-${threadId}`]);
  await journal("I'll look at it on axis zero again.");
  await runCommitments(t.env, NOW(), "shadow");
  assert.equal((await proposalRows()).length, 1);
});

test("dedupe against open threads (text): with the embedder down, a thread that holds the words covers the sentence; one that does not, does not", async () => {
  await openThread(t.env, mcpContext(), { content: "Copy the code into my repo after the test" });
  embedFails = true;
  await journal("I'll copy the code into my repo after the test, never the door's private URL file.");
  await journal("I'll write the staging slip into the shared folder.");
  await setMode("shadow");
  await runCommitments(t.env, NOW(), "shadow");
  assert.deepEqual((await proposalRows()).map((r) => r.detail.sentence), ["I'll write the staging slip into the shared folder."]);
});

test("on: at most 3 are offered a night, as proposals of type commitment, pending; nothing is a thread", async () => {
  assert.equal(COMMITMENT_NIGHTLY_CAP, 3);
  for (let i = 1; i <= 5; i++) await journal(`I'll finish item number ${i} of the list before the weekend ends.`, { at: new Date(Date.now() - (6 - i) * 60_000).toISOString() });
  await setMode("on");

  const first = await runCommitments(t.env, NOW(), "on");
  assert.equal(first.offered, 3);
  assert.deepEqual((await proposalRows()).map((r) => r.status), ["pending", "pending", "pending"]);
  assert.deepEqual(await rows(`SELECT id FROM threads`), [], "nothing written as a thread");
  assert.equal((await rows(`SELECT id FROM daemon_proposals WHERE status = 'pending'`)).length, 3);

  // The same night, again: full.
  assert.deepEqual(await runCommitments(t.env, NOW(), "on"), { mode: "on", offered: 0, detected: 0, skipped: "full" });
  assert.equal((await proposalRows()).length, 3);

  // Answering them does not open the night: the cap is for the night, not for what is pending.
  const [a] = await proposalRows();
  await handleMindProposals(t.env, { action: "reject", proposal_id: a.id });
  assert.equal((await runCommitments(t.env, NOW(), "on")).skipped, "full");

  // The next night: the other two, the ones the cap kept back, in the order written.
  await t.db.exec(`UPDATE daemon_proposals SET proposed_at = NOW() - interval '21 hours'`);
  await t.db.exec(`UPDATE daemon_proposals SET status = 'rejected' WHERE status = 'pending'`);
  assert.equal((await runCommitments(t.env, NOW(), "on")).offered, 2);
  assert.deepEqual((await proposalRows()).slice(3).map((r) => r.detail.sentence), [
    "I'll finish item number 4 of the list before the weekend ends.",
    "I'll finish item number 5 of the list before the weekend ends.",
  ]);
});

test("on: three pending is the most there are at once, whatever the night", async () => {
  for (let i = 1; i <= 4; i++) await journal(`I'll finish item number ${i} of the list before the weekend ends.`);
  await setMode("on");
  await runCommitments(t.env, NOW(), "on");
  await t.db.exec(`UPDATE daemon_proposals SET proposed_at = NOW() - interval '30 hours'`);
  assert.equal((await runCommitments(t.env, NOW(), "on")).skipped, "full", "three wait; no fourth until one is answered");
  await t.db.exec(`UPDATE daemon_proposals SET status = 'accepted' WHERE id = (SELECT MIN(id) FROM daemon_proposals)`);
  assert.equal((await runCommitments(t.env, NOW(), "on")).offered, 1);
});

test("on: a pending commitment takes no place under the shared cap, and does not expire with the others", async () => {
  await journal("I'll finish the report before the weekend ends.");
  await setMode("on");
  await runCommitments(t.env, NOW(), "on");
  await t.db.exec(`UPDATE daemon_proposals SET proposed_at = NOW() - interval '400 days'`);
  const result = await runProposals(t.env);
  assert.equal(result.proposalsExpired, 0);
  assert.equal((await proposalRows())[0].status, "pending");
  // The identity hunt's ceiling counts what runProposals counts: it is not tripped by commitments.
  for (let i = 0; i < 3; i++) await t.db.exec(`INSERT INTO daemon_proposals (proposal_type, reason, status, detail) VALUES ('commitment', 'x', 'pending', '{}'::jsonb)`);
  assert.equal((await runIdentityHunt(t.env)).skipped, false, "nothing else is pending, so the hunt runs");
});

test("ritual_tend: a commitment is shown with its sentence and its source; the list is otherwise as it was", async () => {
  const before = await handleMindProposals(t.env, { action: "list" });
  const j = await journal("I'll copy the code into my repo after the test, never the door's private URL file.");
  const m = await memory("I owe Rusty a reply about the thread layout.");
  await setMode("on");
  await runCommitments(t.env, NOW(), "on");
  const [pj, pm] = await proposalRows();

  const listed = await handleMindProposals(t.env, { action: "list" });
  assert.ok(listed.startsWith("## Waiting for your answer (2)"));
  const section = listed.slice(listed.indexOf(TEND_COMMITMENTS_HEADING(2)), listed.indexOf("### Not surfaced in 30+ days"));
  assert.equal(section, TEND_COMMITMENTS_HEADING(2) + TEND_COMMITMENTS_INTRO +
    TEND_COMMITMENT_OFFER(pj.id, "I'll copy the code into my repo after the test, never the door's private URL file.", "journals", j) + "\n" +
    TEND_COMMITMENT_OFFER(pm.id, "I owe Rusty a reply about the thread layout.", "observations", m) + "\n");
  assert.ok(listed.includes(TEND_COMMITMENT_ACTION));
  assert.ok(TEND_COMMITMENTS_INTRO.includes("Nothing is written without your accept"));

  // With none pending, the list is what it was.
  await t.db.exec(`UPDATE daemon_proposals SET status = 'rejected'`);
  assert.equal(await handleMindProposals(t.env, { action: "list" }), before);
});

test("accept opens a thread with the sentence, as the mind accepting in tend; the proposal is accepted once, and the thread is found by search", async () => {
  await journal("I'll copy the code into my repo after the test, never the door's private URL file.");
  await setMode("on");
  await runCommitments(t.env, NOW(), "on");
  const [p] = await proposalRows();
  assert.deepEqual(await rows(`SELECT id FROM threads`), [], "before the accept, no thread");

  const reply = await handleMindProposals(t.env, { action: "accept", proposal_id: p.id });
  const thread = (await rows<{ id: string; content: string; thread_type: string; status: string; written_by: string; context: string }>(
    `SELECT id, content, thread_type, status, written_by, context FROM threads`))[0];
  assert.equal(thread.content, "I'll copy the code into my repo after the test, never the door's private URL file.");
  assert.equal(thread.status, "active");
  assert.equal(thread.thread_type, "intention");
  assert.equal(thread.written_by, "self:tend", "the mind accepted it");
  assert.ok(thread.context.includes(`journal #${p.detail.source.id}`));
  assert.equal(reply, COMMITMENT_OPENED(p.id, thread.id, thread.content));
  assert.equal((await rows(`SELECT id FROM embeddings WHERE id = $1`, [`thread-${thread.id}`])).length, 1, "carried: the thread has its vector");
  const [after] = await proposalRows();
  assert.equal(after.status, "accepted");
  assert.equal((await rows<{ thread_id: string }>(`SELECT detail ->> 'thread_id' AS thread_id FROM daemon_proposals WHERE id = $1`, [p.id]))[0].thread_id, thread.id);

  // Once only.
  assert.match(await handleMindProposals(t.env, { action: "accept", proposal_id: p.id }), /it may be answered already/);
  assert.equal((await rows(`SELECT id FROM threads`)).length, 1);

  // The sentence is now covered by its own thread: it is not offered again.
  await t.db.exec(`DELETE FROM subconscious`);
  await runCommitments(t.env, NOW(), "on");
  assert.equal((await proposalRows()).length, 1);
});

test("accept with content opens the thread in the mind's own words", async () => {
  await journal("I'll copy the code into my repo after the test.");
  await setMode("on");
  await runCommitments(t.env, NOW(), "on");
  const [p] = await proposalRows();
  await handleMindProposals(t.env, { action: "accept", proposal_id: p.id, content: "  Copy the guard into my repo once the test has passed.  " });
  assert.deepEqual(await rows(`SELECT content FROM threads`), [{ content: "Copy the guard into my repo once the test has passed." }]);
});

test("reject dismisses it permanently: no thread, and the same sentence is never offered again, now or in later nights; nor is a restatement of it", async () => {
  await journal("I'll copy the code into my repo after the test, never the door's private URL file.");
  await setMode("on");
  await runCommitments(t.env, NOW(), "on");
  const [p] = await proposalRows();
  assert.equal(await handleMindProposals(t.env, { action: "reject", proposal_id: p.id }), `Proposal #${p.id} rejected.`);
  assert.deepEqual(await rows(`SELECT id FROM threads`), []);
  assert.equal((await proposalRows())[0].status, "rejected");

  // The same journal written again, a copy of it in a memory, a night later and a month later.
  await journal("I'll copy the code into my repo after the test, never the door's private URL file.");
  await memory("I'll copy the code into my repo after the test, never the door's private URL file.");
  for (const hours of [0, 30, 24 * 30]) {
    await t.db.exec(`DELETE FROM subconscious`);
    await t.db.query(`UPDATE daemon_proposals SET proposed_at = proposed_at - ($1 || ' hours')::interval`, [String(hours)]);
    await runCommitments(t.env, NOW(), "on");
    assert.equal((await proposalRows()).length, 1, `still the one, ${hours} hours on`);
  }
  assert.deepEqual(await rows(`SELECT id FROM threads`), []);
});

test("a rejected or pending commitment bars an identical one in shadow too; a shadow row bars only another shadow row, so switching shadow to on still offers it", async () => {
  await journal("I'll finish the staging slip before the weekend ends.");
  await setMode("shadow");
  await runCommitments(t.env, NOW(), "shadow");
  assert.deepEqual((await proposalRows()).map((r) => r.status), ["shadow"]);
  // Switched on: the cursor has passed it, so a fresh look is asked for by clearing it, as a mind switched on a week later would meet it again.
  await t.db.exec(`DELETE FROM subconscious`);
  assert.equal((await runCommitments(t.env, NOW(), "on")).offered, 1);
  assert.deepEqual((await proposalRows()).map((r) => r.status), ["shadow", "pending"]);
});

test("a commitment is the mind's alone: an HTTP accept or reject is refused", async () => {
  await journal("I'll finish the staging slip before the weekend ends.");
  await setMode("on");
  await runCommitments(t.env, NOW(), "on");
  const [p] = await proposalRows();
  for (const action of ["accept", "reject"]) {
    const res = await handleApiProposals(new Request(`https://mind.test/api/proposals/${p.id}/${action}`, { method: "POST", body: "{}" }), t.env, ["api", "proposals", String(p.id), action]);
    assert.equal(res.status, 409);
  }
  assert.equal((await proposalRows())[0].status, "pending");
  assert.deepEqual(await rows(`SELECT id FROM threads`), []);
});

test("the tick: at night with the switch in shadow or on it runs the pass once and counts it in night_log; by day, never", async () => {
  await journal("I'll finish the staging slip before the weekend ends.");
  await setMode("shadow");
  const night = { ...t.env, MIND_TIMEZONE: zoneAt(2) } as Env;
  const day = { ...t.env, MIND_TIMEZONE: zoneAt(14) } as Env;

  assert.deepEqual(await processSubconscious(day), { ran: true });
  assert.deepEqual(await rows(`SELECT pass FROM night_log WHERE pass = 'Commitments'`), []);

  assert.deepEqual(await processSubconscious(night), { ran: true });
  assert.deepEqual(await rows(`SELECT pass, ok, n FROM night_log WHERE pass = 'Commitments'`), [{ pass: "Commitments", ok: true, n: 1 }]);
  assert.deepEqual((await proposalRows()).map((r) => r.status), ["shadow"]);
});

test("a read that fills the source limit moves the cursor to its last row, never past it: 301 rows, the commitment in the 301st is found", async () => {
  await t.db.exec(`
    INSERT INTO journals (entry_date, content, written_by, created_at)
    SELECT '2026-10-11', 'Nothing was promised in note ' || g, 'self', NOW() - interval '3 hours' + (g || ' seconds')::interval
    FROM generate_series(1, 300) AS g`);
  const last = await journal("I'll finish the staging slip before the weekend ends.", { at: new Date(Date.now() - 2 * 3_600_000).toISOString() });
  assert.equal((await rows(`SELECT id FROM journals`)).length, 301);
  await setMode("shadow");

  const first = await runCommitments(t.env, NOW(), "shadow");
  assert.equal(first.offered, 0, "the first 300 hold nothing");
  const cursor = JSON.parse((await rows<{ data: string }>(`SELECT data FROM subconscious WHERE state_type = 'commitments'`))[0].data).since as string;
  assert.ok(new Date(cursor).getTime() < Date.now() - 2.5 * 3_600_000, "the cursor stopped at the 300th row, not at the read");

  const second = await runCommitments(t.env, NOW(), "shadow");
  assert.equal(second.offered, 1);
  assert.deepEqual((await proposalRows()).map((r) => r.detail.source), [{ table: "journals", id: last }]);
});

test("off: tend and mind_health run no statement about commitments; pending ones stay in the table, are shown nowhere, and come back when it is switched on", async () => {
  await journal("I'll copy the code into my repo after the test, never the door's private URL file.");
  await setMode("on");
  await runCommitments(t.env, NOW(), "on");
  assert.equal((await proposalRows()).length, 1);
  assert.ok((await handleMindProposals(t.env, { action: "list" })).includes(TEND_COMMITMENTS_HEADING(1)));

  await setMode("off");
  const queries: string[] = [];
  const spied = {
    ...t.env,
    DB_OVERRIDE: tapDb(dbOf(t.env), (sql) => { queries.push(sql); }),
  } as Env;
  const listed = await handleMindProposals(spied, { action: "list" });
  await handleMindHealth(spied);
  assert.ok(!listed.includes("Things you said you would do") && !listed.includes("Would have offered"));
  assert.ok(listed.startsWith("## Waiting for your answer (0)"));
  assert.deepEqual(queries.filter((q) => /proposal_type = 'commitment'/.test(q)), [], "no statement that reads commitment proposals");
  assert.equal((await proposalRows())[0].status, "pending", "kept");

  await setMode("on");
  assert.ok((await handleMindProposals(t.env, { action: "list" })).includes(TEND_COMMITMENTS_HEADING(1)), "back when switched on");
});

test("shadow: tend shows at most 3 would-be offers, newest first, read-only", async () => {
  await setMode("shadow");
  for (let i = 1; i <= 5; i++) {
    await t.db.query(
      `INSERT INTO daemon_proposals (proposal_type, reason, status, detail, proposed_at)
       VALUES ('commitment', 'x', 'shadow', $1::jsonb, NOW() - ($2 || ' minutes')::interval)`,
      [JSON.stringify({ sentence: `I'll do shadow item ${i} before the weekend.`, key: `k${i}`, pattern: "will", source: { table: "journals", id: i } }), String(i)]);
  }
  const listed = await handleMindProposals(t.env, { action: "list" });
  const shown = listed.slice(listed.indexOf(TEND_COMMITMENTS_SHADOW_HEADING), listed.indexOf("### Not surfaced in 30+ days"));
  assert.equal(shown, TEND_COMMITMENTS_SHADOW_HEADING + TEND_COMMITMENTS_SHADOW_INTRO +
    [1, 2, 3].map((i) => TEND_COMMITMENT_WOULD_OFFER(`I'll do shadow item ${i} before the weekend.`, "journals", i)).join("") + "\n");
});

test("accept: if linking entities fails after the thread has committed, the thread stands, the proposal stays accepted, and a retry opens no second thread", async () => {
  await journal("I'll copy the code into my repo after the test, never the door's private URL file.");
  await setMode("on");
  await runCommitments(t.env, NOW(), "on");
  const [p] = await proposalRows();
  // Break the entity linking: it reads people, which is a table here.
  const kind = (await rows<{ relkind: string }>(`SELECT relkind FROM pg_class WHERE relname = 'people' AND relnamespace = current_schema()::regnamespace`))[0].relkind;
  const [alter, dropped] = kind === "v" ? ["VIEW", "people"] : ["TABLE", "people"];
  await t.db.exec(`ALTER ${alter} ${dropped} RENAME TO people_hidden`);
  try {
    const reply = await handleMindProposals(t.env, { action: "accept", proposal_id: p.id });
    assert.ok(reply.startsWith("Thread opened: "), reply);
  } finally {
    await t.db.exec(`ALTER ${alter} people_hidden RENAME TO ${dropped}`);
  }
  assert.equal((await rows(`SELECT id FROM threads`)).length, 1);
  assert.equal((await proposalRows())[0].status, "accepted");
  assert.match(await handleMindProposals(t.env, { action: "accept", proposal_id: p.id }), /it may be answered already/);
  assert.equal((await rows(`SELECT id FROM threads`)).length, 1, "no second thread");
});

// Integration (ewart/search-int): thread dedupe (step 6) checks every door through openThread. The mind has
// already accepted this very sentence in tend, so the accept passes force: true and the thread opens.
test("accept: a similar thread opened since the offer does not stop the accept (force), and the proposal is accepted once", async () => {
  await journal("I'll copy the code into my repo after the test.");
  await setMode("on");
  await runCommitments(t.env, NOW(), "on");
  const [p] = await proposalRows();
  // Since the offer, the mind opened a thread that reads the same (both embed to axis 0).
  await openThread(t.env, mcpContext(), { content: "copy the code into the repo once the test is done" });
  // Unforced, the write layer refuses it, so the accept is the forced door.
  await assert.rejects(openThread(t.env, mcpContext(), { content: "I'll copy the code into my repo after the test." }), /./);

  const reply = await handleMindProposals(t.env, { action: "accept", proposal_id: p.id });
  assert.ok(reply.startsWith("Thread opened: "), reply);
  const threads = await rows<{ content: string; written_by: string }>(`SELECT content, written_by FROM threads ORDER BY id`);
  assert.equal(threads.length, 2);
  assert.ok(threads.some((th) => th.content === "I'll copy the code into my repo after the test." && th.written_by === "self:tend"));
  assert.equal((await proposalRows())[0].status, "accepted");
});
