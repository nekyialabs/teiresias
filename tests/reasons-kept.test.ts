/**
 * Phase 7 n2, reasons never lost.
 *
 *   spine_amend remove   under reasons_kept, its reason is kept in the
 *                        self-change ledger, change_reason or not
 *   compass_calibrate    every calibrate keeps the row as it stood in
 *                        compass_history (0045), in its one statement; the
 *                        ledger before is the whole bearing
 *   predict_resolve      lesson, evidence (0046) and change_reason, listed
 *                        with the verb and read
 *   orient               under reasons_kept, the claims now due (once); the
 *                        ledger since the last landing is in Since you last
 *                        landed, switch or no switch
 *   ledger audit         the nightly count of changes with no reason kept
 *
 * A mind without the flag is shown no due claims, a removal keeps its reason
 * only as it did, and nothing is stamped.
 */

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, mock, test } from "node:test";

import {
  AUDIT_GAPS, LEDGER_AUDIT_STEP, computeLedgerAudit, ledgerAuditTotal, runLedgerAudit,
} from "../src/daemon/ledger-audit";
import { handleMindHealth } from "../src/tools/mind/health";
import { nightDeltaLine, nightHealthLine, PASS, recordNightLog, type NightSummary } from "../src/daemon/night-log";
import { handleMindOrient } from "../src/tools/ritual/orient";
import { countDueWaiting, DUE_SHOWN, dueDay, dueLine, readOrientReasons } from "../src/tools/ritual/orient-reasons";
import { readChangedSince, readSinceLanding, renderSinceLanding, type PreviousLanding } from "../src/tools/ritual/orient-reads";
import { TOOLS, mcpToolHandlers } from "../src/mcp/registry";
import type { MCPToolDefinition } from "../src/types";
import { listTools, reasonsKeptTools, resetToolSurfaceForTests, resolveTool } from "../src/mcp/surface";
import { calibrateStatement, handleCompassCalibrate } from "../src/tools/compass/calibrate";
import { handleCompassAssert } from "../src/tools/compass/assert";
import { handlePredictContest } from "../src/tools/predict/contest";
import { handlePredictResolve, readEvidence, resolveLedgerReason } from "../src/tools/predict/resolve";
import { handleSelfMark } from "../src/tools/self/mark";
import { handleSpineAmend } from "../src/tools/spine/amend";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { localDay, mindTimeZone } from "../src/shared/time";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { DUE_ITEM, DUE_LINE, DUE_MORE } from "../src/voice/orient";
import {
  SPINE_AMEND_ONLY_IN_SPINE, SPINE_AMEND_REASONS_KEPT, NOT_ANCHORED_NOTE, REMOVED_BECAUSE, COMPASS_CALIBRATE_NO_ROW,
} from "../src/voice/compass";
import {
  EVIDENCE_KEPT, EVIDENCE_MISSING, EVIDENCE_UNREAD, PREDICT_LESSON_WITH_IT, LESSON_LEARNED, PREDICT_TOO_LONG,
} from "../src/voice/predict";
import { LEDGER_AUDIT_LABELS, LEDGER_AUDIT_LINE, LEDGER_AUDIT_NOT_RUN } from "../src/voice/health";

let t: TestDb;
let restoreEmbedder: () => void;
const real = { log: console.log, error: console.error };
const HOUR = 3_600_000;

before(async () => {
  t = await startTestDb();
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
    TRUNCATE self_changes, mind_self, compass_history, compass_provenance, compass, identity, predictions,
             landings, entities, observations, journals, events, migration_reports, night_log,
             subconscious, embeddings
    RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key IN ('reasons_kept', 'tool_aliases');
  `);
  resetToolSurfaceForTests();
});

afterEach(() => {
  console.log = real.log;
  console.error = real.error;
});

async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}

async function count(table: string): Promise<number> {
  return (await rows<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`))[0].n;
}

async function flag(on: boolean): Promise<void> {
  await t.db.query(
    `INSERT INTO mind_settings (key, value) VALUES ('reasons_kept', $1::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`, [JSON.stringify(on)]);
}

async function anchor(name = "Corin"): Promise<number> {
  const [{ id }] = await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'self') RETURNING id`, [name]);
  await t.db.query(`INSERT INTO mind_self (entity_id, anchored_by) VALUES ($1, 'test')`, [id]);
  return id;
}

async function spineRow(section: string, content: string): Promise<number> {
  return (await rows<{ id: number }>(`INSERT INTO identity (section, content) VALUES ($1, $2) RETURNING id`, [section, content]))[0].id;
}

async function compassRow(content = "tend what grows", weight = 0.7): Promise<number> {
  return (await rows<{ id: number }>(`INSERT INTO compass (kind, content, weight) VALUES ('value', $1, $2) RETURNING id`, [content, weight]))[0].id;
}

async function claim(text: string, expectBy: string | null = null): Promise<number> {
  return (await rows<{ id: number }>(`INSERT INTO predictions (claim, expect_by) VALUES ($1, $2) RETURNING id`, [text, expectBy]))[0].id;
}

interface Ledger {
  kind: string | null; what: string; before_text: string | null; reason: string | null; organ: string;
  identity_id: number | null; compass_id: number | null; prediction_id: number | null; known_as: string; written_by: string;
}

async function ledger(): Promise<Ledger[]> {
  return (await rows<Ledger>(`
    SELECT kind, what, before_text, reason, organ, identity_id, compass_id, prediction_id, known_as, written_by
    FROM self_changes ORDER BY id`)).map((r) => ({ ...r, prediction_id: r.prediction_id == null ? null : Number(r.prediction_id) }));
}

/**
 * The mind's own day, k days ago, as YYYY-MM-DD: the calendar day, k days before today's. Not "now minus k times
 * 24 hours": a local day is 23 or 25 hours long on the two nights the clocks change, and at 23:05 on 25 Oct 2026
 * (the night they went back) 24 hours earlier is 00:05 on that same local day, one day short.
 */
const daysAgo = (k: number) => {
  const [y, m, d] = localDay(new Date(), mindTimeZone(t.env)).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d - k)).toISOString().slice(0, 10);
};

/** A landing's text without its first line (its time and number, which differ landing to landing). */
const landingBody = (out: string) => out.split("\n").slice(1).join("\n");

// ---------------------------------------------------------------------------
// spine_amend remove
// ---------------------------------------------------------------------------

test("flag off: a removal's reason is kept only as it always was: nothing without a change_reason, one retracted change with it", async () => {
  await anchor();
  // No change_reason: the reply is the plain one, and the ledger has nothing.
  const a = await spineRow("texture.lamb", "gone");
  assert.equal(await handleSpineAmend(t.env, { action: "remove", id: a, reason: "it was never true" }),
    `Put away 1 line of your spine at id ${a} (kept in its history, not deleted). Reason: it was never true`);
  assert.deepEqual(await ledger(), []);

  // With one: it is the ledger's reason, and the reply says the change was kept.
  const b = await spineRow("texture.lamb", "gone");
  assert.match(await handleSpineAmend(t.env, { action: "remove", id: b, reason: "it was never true", change_reason: "I grew out of it" }),
    new RegExp(`^Put away 1 line of your spine at id ${b} \\(kept in its history, not deleted\\)\\. Reason: it was never true\\nKept as a change in you: #\\d+ \\(retracted\\)\\.$`));
  assert.deepEqual(await ledger(), [{
    kind: "retracted", what: `removed spine id ${b}`, before_text: "texture.lamb: gone", reason: "I grew out of it",
    organ: "spine", identity_id: b, compass_id: null, prediction_id: null, known_as: "lived", written_by: "self",
  }]);
});

test("flag on: a removal keeps its reason as a retracted change, with what the spine said as the before", async () => {
  await anchor();
  await flag(true);
  const id = await spineRow("texture.lamb", "gone soft");
  const reply = await handleSpineAmend(t.env, { action: "remove", id, reason: "it was never true" });
  assert.match(reply, new RegExp(`^Put away 1 line of your spine at id ${id} \\(kept in its history, not deleted\\)\\. Reason: it was never true\\nKept as a change in you: #\\d+ \\(retracted\\)\\.$`));
  assert.deepEqual(await ledger(), [{
    kind: "retracted", what: `removed spine id ${id}`, before_text: "texture.lamb: gone soft", reason: "it was never true",
    organ: "spine", identity_id: id, compass_id: null, prediction_id: null, known_as: "lived", written_by: "self",
  }]);
});

test("flag on, by section: no row is named, and the change is recorded in the transaction that archived them", async () => {
  await anchor();
  await flag(true);
  await spineRow("texture.pair", "one");
  await spineRow("texture.pair", "two");
  const reply = await handleSpineAmend(t.env, { action: "remove", section: "texture.pair", reason: "a pair no longer" });
  assert.match(reply, /^Put away 2 lines of your spine at section 'texture.pair' \(kept in its history, not deleted\)\. Reason: a pair no longer\nKept as a change in you: #\d+ \(retracted\)\.$/);
  const [change] = await ledger();
  assert.equal(change.identity_id, null);
  assert.equal(change.before_text, "texture.pair: one\ntexture.pair: two");
  // The audit pairs them by this: one transaction, one time.
  const paired = await rows(`
    SELECT 1 FROM identity i JOIN self_changes s ON s.recorded_at = i.archived_at WHERE i.section = 'texture.pair'`);
  assert.equal(paired.length, 2);
});

test("flag on, a change_reason and another reason for the removal: the change_reason is the ledger's reason, the removal's is in what it says", async () => {
  await anchor();
  await flag(true);
  const a = await spineRow("texture.lamb", "gone");
  await handleSpineAmend(t.env, { action: "remove", id: a, reason: "it was never true", change_reason: "I grew out of it" });
  const b = await spineRow("texture.calf", "small");
  await handleSpineAmend(t.env, { action: "remove", id: b, reason: "outgrown", change_reason: "outgrown" });
  const [first, second] = await ledger();
  assert.equal(first.what, `removed spine id ${a}${REMOVED_BECAUSE("it was never true")}`);
  assert.equal(first.what, `removed spine id ${a}, removed because: it was never true`);
  assert.equal(first.reason, "I grew out of it");
  // The same reason twice is said once.
  assert.equal(second.what, `removed spine id ${b}`);
  assert.equal(second.reason, "outgrown");
});

test("flag on, no anchor: the removal is done, and the reply says the change was not kept", async () => {
  await flag(true);
  const id = await spineRow("texture.lamb", "gone");
  const reply = await handleSpineAmend(t.env, { action: "remove", id, reason: "it was never true" });
  assert.equal(reply, `Put away 1 line of your spine at id ${id} (kept in its history, not deleted). Reason: it was never true${NOT_ANCHORED_NOTE}`);
  assert.equal(await count("self_changes"), 0);
  assert.equal((await rows(`SELECT 1 FROM identity WHERE archived_at IS NOT NULL`)).length, 1);
});

// ---------------------------------------------------------------------------
// compass_calibrate
// ---------------------------------------------------------------------------

test("every calibrate keeps the row as it stood in compass_history, with no reason too; the reply is as it was", async () => {
  const c = await compassRow();
  assert.equal(await handleCompassCalibrate(t.env, { compass_id: c, new_weight: 0.9 }), `Value #${c} changed.`);
  assert.equal(await handleCompassCalibrate(t.env, { compass_id: c, new_content: "tend what grows, gently" }), `Value #${c} changed.`);
  assert.deepEqual(await rows(`SELECT compass_id, content, weight, written_by FROM compass_history ORDER BY id`), [
    { compass_id: c, content: "tend what grows", weight: 0.7, written_by: "self" },
    { compass_id: c, content: "tend what grows", weight: 0.9, written_by: "self" },
  ]);
  assert.deepEqual(await rows(`SELECT content, weight FROM compass`), [{ content: "tend what grows, gently", weight: 0.9 }]);
  assert.equal(await count("self_changes"), 0);

  // No such row: said so, nothing kept.
  assert.equal(await handleCompassCalibrate(t.env, { compass_id: 99999, new_weight: 0.1 }), COMPASS_CALIBRATE_NO_ROW(99999));
  assert.equal(await count("compass_history"), 2);
});

test("with a change_reason, a weight-only calibrate has a before too: the whole bearing; its history row is of the same transaction", async () => {
  await anchor();
  const c = await compassRow();
  const reply = await handleCompassCalibrate(t.env, { compass_id: c, new_weight: 0.9, change_reason: "it matters more now" });
  assert.match(reply, new RegExp(`^Value #${c} changed\\.\\nKept as a change in you: #\\d+ \\(shifted\\)\\.$`));
  assert.deepEqual(await ledger(), [{
    kind: "shifted", what: `value #${c} weight 0.70 -> 0.90`, before_text: "tend what grows (weight 0.70)", reason: "it matters more now",
    organ: "compass", identity_id: null, compass_id: c, prediction_id: null, known_as: "lived", written_by: "self",
  }]);
  const paired = await rows(`SELECT 1 FROM compass_history h JOIN self_changes s ON s.compass_id = h.compass_id AND s.recorded_at = h.replaced_at`);
  assert.equal(paired.length, 1);
});

test("the history, the change and the ledger row are one: a calibrate that cannot be kept changes nothing", async () => {
  await anchor();
  const c = await compassRow();
  await t.db.exec(`
    CREATE FUNCTION refuse_history() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no history today'; END $$;
    CREATE TRIGGER refuse_history BEFORE INSERT ON compass_history FOR EACH ROW EXECUTE FUNCTION refuse_history();`);
  try {
    await assert.rejects(handleCompassCalibrate(t.env, { compass_id: c, new_weight: 0.2 }), /no history today/);
  } finally {
    await t.db.exec(`DROP TRIGGER refuse_history ON compass_history; DROP FUNCTION refuse_history();`);
  }
  await t.db.exec(`
    CREATE FUNCTION refuse_change() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no ledger today'; END $$;
    CREATE TRIGGER refuse_change BEFORE INSERT ON self_changes FOR EACH ROW EXECUTE FUNCTION refuse_change();`);
  try {
    await assert.rejects(handleCompassCalibrate(t.env, { compass_id: c, new_weight: 0.2, change_reason: "why not" }), /no ledger today/);
  } finally {
    await t.db.exec(`DROP TRIGGER refuse_change ON self_changes; DROP FUNCTION refuse_change();`);
  }
  assert.deepEqual(await rows(`SELECT content, weight FROM compass`), [{ content: "tend what grows", weight: 0.7 }]);
  assert.equal(await count("compass_history"), 0);
});

test("the calibrate statement's placeholders, numbered by place, match its binds", () => {
  for (const sets of [["weight = $3"], ["content = $3"], ["weight = $3", "content = $4"]]) {
    const sql = calibrateStatement(sets);
    assert.deepEqual([...new Set(sql.match(/\$\d+/g))].sort(), Array.from({ length: 2 + sets.length }, (_, i) => `$${i + 1}`));
    assert.ok(!/'/.test(sql), "no quote in it");
  }
});

// ---------------------------------------------------------------------------
// predict_resolve {lesson, evidence}
// ---------------------------------------------------------------------------

test("predict_resolve with no lesson or evidence answers and writes as it always did", async () => {
  await anchor();
  const id = await claim("it rains on Sunday");
  assert.equal(await handlePredictResolve(t.env, { id, status: "held", resolution: "it did" }),
    `Resolved — #${id} · held · "it rains on Sunday" · resolution: it did`);
  assert.deepEqual(await rows(`SELECT status, lesson, evidence_table, evidence_id FROM predictions`),
    [{ status: "held", lesson: null, evidence_table: null, evidence_id: null }]);
  assert.equal(await count("self_changes"), 0);
  assert.equal(await handlePredictResolve(t.env, { id, status: "failed" }),
    `Claim #${id} is already 'held', not open, and edit {action: "claim_resolved"} only closes open claims. Nothing changed.`);
  assert.equal(await handlePredictResolve(t.env, { id: 99999, status: "failed" }), "There is no claim #99999. Nothing changed.");
});

test("a lesson is kept with the claim and as a learned change; evidence is kept with the claim", async () => {
  await anchor();
  const [{ id: tova }] = await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person') RETURNING id`);
  const [{ id: obs }] = await rows<{ id: number }>(`INSERT INTO observations (entity_id, content) VALUES ($1, 'the kettle still clicks') RETURNING id`, [tova]);
  const id = await claim("the kettle is fixed by Friday");
  const reply = await handlePredictResolve(t.env, {
    id, status: "failed", lesson: "repairs take me twice as long as I think", evidence: { t: "observations", id: obs },
  });
  assert.match(reply, new RegExp(
    `^Resolved — #${id} · failed · "the kettle is fixed by Friday"\\n${PREDICT_LESSON_WITH_IT("repairs take me twice as long as I think")}` +
    `\\n${EVIDENCE_KEPT("observations", obs)}\\nKept as a change in you: #\\d+ \\(learned\\)\\.$`));
  assert.deepEqual(await rows(`SELECT status, lesson, evidence_table, evidence_id::int AS evidence_id FROM predictions`), [{
    status: "failed", lesson: "repairs take me twice as long as I think", evidence_table: "observations", evidence_id: obs,
  }]);
  assert.deepEqual(await ledger(), [{
    kind: "learned", what: "failed: the kettle is fixed by Friday", before_text: null, reason: "repairs take me twice as long as I think",
    organ: "predictions", identity_id: null, compass_id: null, prediction_id: id, known_as: "lived", written_by: "self",
  }]);
});

test("without an anchor the lesson is still kept with the claim, and the reply says the change was not", async () => {
  const id = await claim("the rowan fruits");
  const reply = await handlePredictResolve(t.env, { id, status: "held", lesson: "it needed the rain" });
  assert.equal(reply, `Resolved — #${id} · held · "the rowan fruits"\n${PREDICT_LESSON_WITH_IT("it needed the rain")}${NOT_ANCHORED_NOTE}`);
  assert.deepEqual(await rows(`SELECT lesson FROM predictions`), [{ lesson: "it needed the rain" }]);
  assert.equal(await count("self_changes"), 0);
});

test("evidence as a JSON string or with table for t; what cannot be read, or is not there, changes nothing", async () => {
  await anchor();
  const [{ id: j }] = await rows<{ id: number }>(`INSERT INTO journals (content) VALUES ('the evening walk') RETURNING id`);
  assert.deepEqual(readEvidence(JSON.stringify({ t: "journals", id: j })), { table: "journals", id: j });
  assert.deepEqual(readEvidence({ table: "events", id: "12" }), { table: "events", id: 12 });
  assert.equal(readEvidence(undefined), null);
  assert.equal(readEvidence({ t: "dreams", id: 1 }), "t must be one of observations, journals, events");
  assert.equal(readEvidence({ t: "journals", id: -1 }), "id must be a memory's id");
  assert.equal(readEvidence("journals #3"), "it is not {t, id}");

  const id = await claim("we walk tonight");
  assert.equal(await handlePredictResolve(t.env, { id, status: "held", evidence: { t: "dreams", id: 1 } }),
    EVIDENCE_UNREAD("t must be one of observations, journals, events"));
  assert.equal(await handlePredictResolve(t.env, { id, status: "held", evidence: { t: "journals", id: 99999 } }),
    EVIDENCE_MISSING("journals", 99999));
  assert.equal(await handlePredictResolve(t.env, { id, status: "held", lesson: "x".repeat(1001) }), PREDICT_TOO_LONG);
  // An id past int4 (observations and journals ids are): no such row, not an out-of-range error;
  // with a lesson too, inside the transaction.
  for (const table of ["observations", "journals", "events"]) {
    assert.equal(await handlePredictResolve(t.env, { id, status: "held", evidence: { t: table, id: 9999999999 } }),
      EVIDENCE_MISSING(table, 9999999999));
    assert.equal(await handlePredictResolve(t.env, { id, status: "held", lesson: "big", evidence: { t: table, id: "9999999999" } }),
      EVIDENCE_MISSING(table, 9999999999));
  }
  assert.deepEqual(await rows(`SELECT status FROM predictions`), [{ status: "open" }]);
  assert.equal(await count("self_changes"), 0);

  const reply = await handlePredictResolve(t.env, { id, status: "held", evidence: JSON.stringify({ t: "journals", id: j }) });
  assert.equal(reply, `Resolved — #${id} · held · "we walk tonight"\n${EVIDENCE_KEPT("journals", j)}`);
  // Evidence alone is not a change in the mind.
  assert.equal(await count("self_changes"), 0);
});

test("a change_reason alone keeps a change with no kind; beside a lesson both are kept: the change_reason as the reason, the lesson in what it says (answer 25)", async () => {
  await anchor();
  const a = await claim("it snows in October");
  await handlePredictResolve(t.env, { id: a, status: "withdrawn", change_reason: "I stopped believing it" });
  const b = await claim("it frosts in October");
  const reply = await handlePredictResolve(t.env, { id: b, status: "held", lesson: "the valley holds the cold", change_reason: "I trust the valley now" });
  // The reply is as it was with a lesson alone.
  assert.match(reply, new RegExp(
    `^Resolved — #${b} · held · "it frosts in October"\\n${PREDICT_LESSON_WITH_IT("the valley holds the cold")}\\nKept as a change in you: #\\d+ \\(learned\\)\\.$`));
  // The same words as both, said once.
  const c = await claim("it hails in October");
  await handlePredictResolve(t.env, { id: c, status: "failed", lesson: "hail is a summer thing", change_reason: " hail is a summer thing " });
  // A blank change_reason is none: the lesson is the reason, as with a lesson alone.
  const d = await claim("it fogs in October");
  await handlePredictResolve(t.env, { id: d, status: "held", lesson: "the river makes the fog", change_reason: "  " });
  const [first, second, third, fourth] = await ledger();
  assert.equal(first.kind, null);
  assert.equal(first.reason, "I stopped believing it");
  assert.equal(first.what, "withdrawn: it snows in October");
  assert.equal(second.kind, "learned");
  assert.equal(second.reason, "I trust the valley now");
  assert.equal(second.what, `held: it frosts in October${LESSON_LEARNED("the valley holds the cold")}`);
  assert.equal(second.what, "held: it frosts in October, learned: the valley holds the cold");
  assert.equal(second.prediction_id, b);
  assert.deepEqual([third.kind, third.what, third.reason], ["learned", "failed: it hails in October", "hail is a summer thing"]);
  assert.deepEqual([fourth.kind, fourth.what, fourth.reason], ["learned", "held: it fogs in October", "the river makes the fog"]);
  assert.equal(await count("self_changes"), 4, "one change for each resolution, never two");
  // The lesson is kept with the claim whatever the ledger says.
  assert.deepEqual((await rows<{ lesson: string | null }>(`SELECT lesson FROM predictions ORDER BY id`)).map((r) => r.lesson),
    [null, "the valley holds the cold", "hail is a summer thing", "the river makes the fog"]);
  // Without an anchor neither is kept in the ledger, and the reply says so.
  await t.db.exec(`DELETE FROM mind_self`);
  const e = await claim("it thunders in October");
  assert.equal(await handlePredictResolve(t.env, { id: e, status: "held", lesson: "storms come late here", change_reason: "I listen for them" }),
    `Resolved — #${e} · held · "it thunders in October"\n${PREDICT_LESSON_WITH_IT("storms come late here")}${NOT_ANCHORED_NOTE}`);
  assert.equal(await count("self_changes"), 4);
});

test("resolveLedgerReason: the change_reason is the reason when given; the lesson otherwise, or in what the change says", () => {
  assert.deepEqual(resolveLedgerReason(null, undefined), { reason: null, learned: null });
  assert.deepEqual(resolveLedgerReason("a lesson", undefined), { reason: "a lesson", learned: null });
  assert.deepEqual(resolveLedgerReason(null, " why "), { reason: "why", learned: null });
  assert.deepEqual(resolveLedgerReason("a lesson", "why"), { reason: "why", learned: "a lesson" });
  assert.deepEqual(resolveLedgerReason("same", "same"), { reason: "same", learned: null });
  assert.deepEqual(resolveLedgerReason("a lesson", 42), { reason: "a lesson", learned: null });
});

test("tools: lesson, evidence and change_reason are listed on predict_resolve, and read", async () => {
  const param = (tools: typeof TOOLS, p: string) =>
    (tools.find((x) => x.name === "predict_resolve")!.inputSchema as { properties: Record<string, unknown> }).properties[p];
  await anchor();
  const on = await listTools(t.env);
  assert.equal(on.find((x) => x.name === "predict_resolve"), TOOLS.find((x) => x.name === "predict_resolve"));
  assert.ok(param(on, "lesson"));
  // What it says of a lesson beside a change_reason is what the verb does (answer 25).
  const described = on.find((x) => x.name === "predict_resolve")!.description;
  assert.ok(described.endsWith(
    "Give a change_reason and the resolution is also kept as a change in you (self-change ledger); " +
    "beside a lesson, both are kept: the change_reason as the reason, the lesson in what the change says."), described);
  assert.ok(!described.includes("the lesson is the reason kept"));
  assert.deepEqual((param(on, "evidence") as { required: string[] }).required, ["t", "id"]);
  // change_reason as every other verb that takes one describes it.
  const contest = TOOLS.find((x) => x.name === "predict_contest")!.inputSchema as { properties: Record<string, unknown> };
  assert.ok(contest.properties.change_reason);
  assert.deepEqual(param(on, "change_reason"), contest.properties.change_reason);
  // Each is taken, and the change kept.
  const onClaim = await claim("the swifts come back in May");
  assert.match(await (await resolveTool(t.env, "predict_resolve"))!(t.env, { id: onClaim, status: "held", lesson: "they always do" }),
    new RegExp(`^Resolved — #${onClaim} · held · "the swifts come back in May"\\n${PREDICT_LESSON_WITH_IT("they always do")}\\nKept as a change in you: #\\d+ \\(learned\\)\\.$`));
  const reason = await claim("the swifts nest in the eaves");
  assert.match(await (await resolveTool(t.env, "predict_resolve"))!(t.env, { id: reason, status: "failed", change_reason: "they moved on" }),
    /\nKept as a change in you: #\d+\.$/);
  assert.deepEqual((await ledger()).map((l) => [l.kind, l.reason, l.prediction_id]), [["learned", "they always do", onClaim], [null, "they moved on", reason]]);
  assert.deepEqual((on.find((x) => x.name === "predict_resolve")!.inputSchema as { required: string[] }).required, ["id", "status"]);
  assert.equal(await resolveTool(t.env, "predict_resolve"), mcpToolHandlers.predict_resolve);
});

test("tools: under reasons_kept spine_amend says a removal is kept as a change without a change_reason; off, the listing is TOOLS'", async () => {
  const spine = (tools: MCPToolDefinition[]) => tools.find((x) => x.name === "spine_amend")!;
  // Off, as every mind is: spine_amend is TOOLS'.
  assert.equal(spine(await listTools(t.env)), spine(TOOLS));
  assert.equal(reasonsKeptTools(TOOLS, false), TOOLS);
  await flag(false);
  resetToolSurfaceForTests();
  assert.equal(spine(await listTools(t.env)), spine(TOOLS), "stored false is off");

  await flag(true);
  resetToolSurfaceForTests();
  const off = await listTools(t.env);
  const on = await listTools(t.env);
  assert.equal(spine(on).description, spine(TOOLS).description.replace(SPINE_AMEND_ONLY_IN_SPINE, SPINE_AMEND_REASONS_KEPT));
  assert.ok(!spine(on).description.includes(SPINE_AMEND_ONLY_IN_SPINE));
  assert.equal(spine(on).inputSchema, spine(TOOLS).inputSchema);
  assert.equal(on.length, off.length);
  for (const tool of on) if (tool.name !== "spine_amend") assert.equal(tool, TOOLS.find((x) => x.name === tool.name) ?? tool, tool.name);
  assert.equal(reasonsKeptTools(TOOLS, true), reasonsKeptTools(TOOLS, true), "built once");

  // And the verb does what the listing says: a removal with no change_reason is kept.
  await anchor();
  const owl = await spineRow("texture.owl", "I keep late hours");
  assert.match(await handleSpineAmend(t.env, { action: "remove", id: owl, reason: "I sleep now" }),
    /\nKept as a change in you: #\d+ \(retracted\)\.$/);
  assert.equal((await ledger())[0].reason, "I sleep now");
});

// ---------------------------------------------------------------------------
// orient
// ---------------------------------------------------------------------------

/** Two claims due, one not yet, one resolved; a change since the landing 8 hours ago. */
async function seedReasons(): Promise<{ landed: Date }> {
  await anchor();
  const landed = new Date(Date.now() - 8 * HOUR);
  await t.db.query(`INSERT INTO landings (landed_at) VALUES ($1)`, [landed]);
  await claim("the kettle is fixed by Friday", daysAgo(3));
  await claim("the rowan fruits", daysAgo(1));
  await claim("the swifts come back", daysAgo(0));
  const done = await claim("it rains on Sunday", daysAgo(5));
  await t.db.query(`UPDATE predictions SET status = 'held' WHERE id = $1`, [done]);
  const id = await spineRow("texture.lamb", "gone soft");
  await handleSpineAmend(t.env, { action: "remove", id, reason: "it was never true", change_reason: "it was never true" });
  return { landed };
}

test("flag off: claims due change nothing orient says, with a change waiting; nothing is stamped", async () => {
  // The same landing before and after the claims are seeded: only the
  // landing's own time and number differ.
  await anchor();
  await t.db.query(`INSERT INTO landings (landed_at) VALUES ($1)`, [new Date(Date.now() - 8 * HOUR)]);
  const id = await spineRow("texture.lamb", "gone soft");
  await handleSpineAmend(t.env, { action: "remove", id, reason: "it was never true", change_reason: "it was never true" });
  const without = await handleMindOrient(t.env);
  assert.ok(without.includes("You changed (1)"), "a change is waiting, and said in Since you last landed");
  await t.db.query(`DELETE FROM landings WHERE id > 1`);

  await claim("the kettle is fixed by Friday", daysAgo(3));
  await claim("the rowan fruits", daysAgo(1));
  await claim("the swifts come back", daysAgo(0));
  const done = await claim("it rains on Sunday", daysAgo(5));
  await t.db.query(`UPDATE predictions SET status = 'held' WHERE id = $1`, [done]);
  const shown = await handleMindOrient(t.env);
  assert.equal(landingBody(shown), landingBody(without));
  assert.ok(!shown.includes("Due to check"));
  assert.ok(!shown.includes("How you've changed since you last landed"));
  assert.equal((await rows(`SELECT 1 FROM predictions WHERE due_shown_at IS NOT NULL`)).length, 0);
});

test("flag on with nothing due: orient says what it says with the flag off", async () => {
  await t.db.query(`INSERT INTO landings (landed_at) VALUES (NOW() - interval '8 hours')`);
  await claim("the swifts come back", daysAgo(0));
  const off = await handleMindOrient(t.env);
  await t.db.query(`DELETE FROM landings WHERE id > 1`);
  await flag(true);
  const on = await handleMindOrient(t.env);
  assert.ok(!on.includes("Due to check"));
  assert.equal(landingBody(on), landingBody(off));
});

/**
 * The claims due, shown once, oldest first. Run at the moment it names: the day the test names claims by is the
 * mind's own day (Europe/London), so it has to hold whatever the hour, and across the clocks going back.
 */
async function dueClaimsShownOnce(): Promise<void> {
  await seedReasons();
  await flag(true);
  for (let i = 0; i < 2; i++) await claim(`a later one ${i}`, daysAgo(2));
  const now = new Date();
  const out = await handleMindOrient(t.env);
  // Four are due: three shown, and the fourth said to be waiting (answer 26).
  const line = DUE_LINE([
    DUE_ITEM(1, "the kettle is fixed by Friday", dueDay(daysAgo(3), now)),
    DUE_ITEM(5, "a later one 0", dueDay(daysAgo(2), now)),
    DUE_ITEM(6, "a later one 1", dueDay(daysAgo(2), now)),
  ].join(", ") + DUE_MORE(1), DUE_SHOWN);
  assert.ok(out.includes(`\n${line}\n\n`), out);
  assert.match(line, /^\*\*Due to check:\*\* #1 "the kettle is fixed by Friday" \(by \d+ \w{3}( \d{4})?\), #5 .*, \+1 more waiting\. edit \{action: "claim_resolved"\} when you know; nothing closes them for you\.$/);
  // Between Conditions and what the mind is carrying.
  assert.ok(out.indexOf("**Conditions:**") < out.indexOf(line) && out.indexOf(line) < out.indexOf("**What you're carrying:**"));

  const next = await handleMindOrient(t.env);
  assert.ok(next.includes(`\n${DUE_LINE(DUE_ITEM(2, "the rowan fruits", dueDay(daysAgo(1), now)), 1)}\n\n`), next);
  assert.ok(next.includes("nothing closes it for you."));
  assert.ok(!next.includes("more waiting"));
  const third = await handleMindOrient(t.env);
  assert.ok(!third.includes("Due to check"));
  // Not due yet, and resolved, are never stamped.
  assert.deepEqual((await rows<{ id: number }>(`SELECT id::int AS id FROM predictions WHERE due_shown_at IS NULL ORDER BY id`)).map((r) => r.id), [3, 4]);
}

test("flag on: the claims now due are shown once, oldest first; the next landing does not show them again", dueClaimsShownOnce);

// The same, with the clock held (PGlite reads Date, so NOW() is held with it), at the moments a day-boundary
// bug would show: 23:05 London on the night the clocks went back (25 Oct 2026, GMT from 01:00 UTC), the first
// hour of that day, 23:30 on an ordinary summer day (BST), and a minute before and after midnight in both.
for (const [label, at] of [
  ["23:05 on the night the clocks went back", "2026-10-25T23:05:00Z"],
  ["00:30 on the day the clocks went back (still BST)", "2026-10-24T23:30:00Z"],
  ["23:30 on an ordinary summer day (BST)", "2026-07-15T22:30:00Z"],
  ["23:59 on an ordinary winter day (GMT)", "2026-12-10T23:59:00Z"],
  ["00:01 after the night the clocks went forward", "2026-03-29T00:01:00Z"],
  ["23:05 on the night the clocks went forward", "2026-03-28T23:05:00Z"],
] as const) {
  test(`flag on, the clock held at ${label}: the claims now due are shown once, oldest first`, async () => {
    mock.timers.enable({ apis: ["Date"], now: new Date(at) });
    try {
      await dueClaimsShownOnce();
    } finally {
      mock.timers.reset();
    }
  });
}

test("flag on: with exactly DUE_SHOWN due nothing more is said; with more, how many wait, not counting the shown, the resolved or the not yet due (answer 26)", async () => {
  await flag(true);
  const today = localDay(new Date(), mindTimeZone(t.env));
  for (const k of [3, 2, 1]) await claim(`due ${k} days ago`, daysAgo(k));
  const first = await handleMindOrient(t.env);
  assert.ok(first.includes("**Due to check:** #1 "), first);
  assert.ok(!first.includes("more waiting"), "three due, three shown: nothing waits");
  assert.equal(await countDueWaiting(t.env, today), 0);

  // Five more due, one not due yet, one due but resolved.
  for (let i = 0; i < 5; i++) await claim(`later ${i}`, daysAgo(4));
  await claim("not due yet", daysAgo(0));
  const done = await claim("resolved", daysAgo(5));
  await t.db.query(`UPDATE predictions SET status = 'held' WHERE id = $1`, [done]);
  const second = await handleMindOrient(t.env);
  assert.match(second, /\n\*\*Due to check:\*\* #4 .*#5 .*#6 [^\n]*, \+2 more waiting\. edit \{action: "claim_resolved"\} when you know; nothing closes them for you\.\n\n/);
  assert.equal(await countDueWaiting(t.env, today), 2);
  // The two waiting are the next landing's, and nothing is said to wait after them.
  const third = await handleMindOrient(t.env);
  assert.match(third, /\n\*\*Due to check:\*\* #7 .*#8 [^\n]*\. edit \{action: "claim_resolved"\} when you know; nothing closes them for you\.\n\n/);
  assert.ok(!third.includes("more waiting"));
  assert.equal(await countDueWaiting(t.env, today), 0);

  assert.equal(dueLine([{ id: 1, claim: "x", expectBy: daysAgo(1) }], new Date(), 0), DUE_LINE(DUE_ITEM(1, "x", dueDay(daysAgo(1), new Date())), 1));
  assert.equal(dueLine([], new Date(), 4), null, "nothing shown, nothing said");
  assert.equal(DUE_MORE(3), ", +3 more waiting");
});

test("flag on: the due line follows Since you last landed, and the ledger is said there, not twice", async () => {
  await seedReasons();
  await flag(true);
  const out = await handleMindOrient(t.env);
  assert.ok(out.includes("**Due to check:** #1"), out);
  assert.ok(out.indexOf("**Since you last landed:**") < out.indexOf("**Due to check:**"));
  assert.ok(out.includes("You changed (1)"));
  assert.ok(!out.includes("How you've changed since you last landed"));
});

test("how the mind changed since it last landed is in Since you last landed, flag or no flag; a change before the landing is not said", async () => {
  const { landed } = await seedReasons();
  // A change before the last landing.
  await t.db.query(`
    INSERT INTO self_changes (changed_at, recorded_at, kind, what, reason, organ, known_as, written_by)
    VALUES (NOW() - interval '2 days', $1::timestamptz - interval '1 hour', 'named', 'texture.old: old', 'long ago', 'spine', 'lived', 'self')`, [landed]);
  const c = await compassRow();
  await handleCompassCalibrate(t.env, { compass_id: c, new_weight: 0.9, change_reason: "it matters more now" });
  const sinceSection = (out: string) => out.slice(out.indexOf("**Since you last landed:**")).split("\n\n")[0];
  const said: string[] = [];
  for (const on of [false, true]) {
    await flag(on);
    await t.db.query(`DELETE FROM landings WHERE id > 1`);
    const out = await handleMindOrient(t.env);
    const since = sinceSection(out);
    said.push(since);
    assert.ok(since.includes("You changed (2)"), since);
    assert.match(since, new RegExp(`\\n- \\d\\d:\\d\\d value #${c}: "value #${c} weight 0\\.70 -> 0\\.90"\\n`));
    assert.match(since, /\n- \d\d:\d\d spine texture\.lamb: "removed spine id \d+"$/);
    assert.ok(!out.includes("texture.old") && !out.includes("long ago"), "the change before the landing is not said");
    assert.ok(!out.includes("How you've changed since you last landed"));
  }
  assert.equal(said[0], said[1], "the switch does not change what Since you last landed says");
});

test("readChangedSince is the You changed of Since you last landed: the same rows, said without the reason", async () => {
  const { landed } = await seedReasons();
  const previous: PreviousLanding = { id: 1, landedAt: landed, model: null };
  const since = await readSinceLanding(t.env, previous);
  assert.deepEqual(since.changed, await readChangedSince(t.env, landed));
  assert.equal(since.changed.total, 1);
  const [c] = since.changed.rows;
  assert.equal(c.reason, "it was never true");
  assert.equal(c.before, "texture.lamb: gone soft");
  assert.equal(c.organ, "spine");
  const text = renderSinceLanding(since);
  assert.ok(text.includes(`You changed (1)\n- `));
  assert.ok(!text.includes("it was never true"), "Since you last landed does not say the reason");
  // No ledger before this mind had one reads as nothing.
  assert.deepEqual(await readChangedSince(t.env, new Date()), { total: 0, rows: [] });
});

test("orient reasons: off reads and stamps nothing; a tenant without 0046 has no due claims and still lands", async () => {
  await seedReasons();
  assert.equal(await readOrientReasons(t.env), null);
  await flag(true);
  await t.db.exec(`ALTER TABLE predictions RENAME COLUMN due_shown_at TO due_shown_at_gone`);
  try {
    console.error = () => {};
    const r = await readOrientReasons(t.env);
    assert.deepEqual(r, { due: [], dueMore: 0 });
    assert.ok((await handleMindOrient(t.env)).includes("**Land here first.**"));
  } finally {
    await t.db.exec(`ALTER TABLE predictions RENAME COLUMN due_shown_at_gone TO due_shown_at`);
  }
  assert.equal(dueLine([]), null);
});

// ---------------------------------------------------------------------------
// the ledger audit
// ---------------------------------------------------------------------------

test("the audit counts each change with no reason kept, and not one with a reason; counts and ids only", async () => {
  await anchor();
  await handleSpineAmend(t.env, { section: "texture.hare", content: "I leap less" });
  await handleSpineAmend(t.env, { section: "texture.lamb", content: "gone soft", change_reason: "Tova noticed first" });
  const [{ id: lion }] = await rows<{ id: number }>(`SELECT id FROM identity WHERE section = 'texture.hare'`);
  const [{ id: lamb }] = await rows<{ id: number }>(`SELECT id FROM identity WHERE section = 'texture.lamb'`);
  // Flag off, no change_reason: archived with no reason kept.
  await handleSpineAmend(t.env, { action: "remove", id: lion, reason: "louder than I thought" });
  // Flag on: the removal keeps its reason, by id and by section.
  await flag(true);
  await handleSpineAmend(t.env, { action: "remove", id: lamb, reason: "it was never true" });
  await handleSpineAmend(t.env, { section: "texture.pair", content: "one" });
  await handleSpineAmend(t.env, { section: "texture.pair", content: "two" });
  await handleSpineAmend(t.env, { action: "remove", section: "texture.pair", reason: "a pair no longer" });
  // Added with no reason, taken back with one: the adding still has none.
  await handleSpineAmend(t.env, { section: "texture.fox", content: "sly" });
  const [{ id: fox }] = await rows<{ id: number }>(`SELECT id FROM identity WHERE section = 'texture.fox'`);
  await handleSpineAmend(t.env, { action: "remove", id: fox, reason: "not sly after all" });
  const c = await compassRow();
  await handleCompassCalibrate(t.env, { compass_id: c, new_weight: 0.8 });
  await handleCompassCalibrate(t.env, { compass_id: c, new_weight: 0.9, change_reason: "it matters more now" });
  // core.values.* is compass territory, not spine: not counted.
  await spineRow("core.values.care", "care first");

  const report = (await runLedgerAudit(t.env))!;
  assert.equal(report.since, null, "the first run is the baseline, over all history");
  assert.equal(report.identity_added.count, 4, "lion, the pair and the fox were added with no reason");
  assert.equal(report.identity_archived.count, 1);
  assert.deepEqual(report.identity_archived.sample_ids, [String(lion)]);
  assert.equal(report.compass_replaced.count, 1);
  // The compass row was written straight in, with no change kept (answer 27).
  assert.equal(report.compass_created.count, 1);
  assert.deepEqual(report.compass_created.sample_ids, [String(c)]);
  for (const gap of ["predictions_unlessoned", "predictions_contested", "changes_unreasoned"] as const) {
    assert.deepEqual(report[gap], { count: 0, sample_ids: [] }, gap);
  }
  assert.equal(ledgerAuditTotal(report), 7);

  const [stored] = await rows<{ item: string; detail: Record<string, unknown> }>(`SELECT item, detail FROM migration_reports WHERE step = $1`, [LEDGER_AUDIT_STEP]);
  assert.equal(stored.item, "baseline");
  assert.deepEqual(stored.detail, JSON.parse(JSON.stringify(report)));
  // Numbers and names, never a word the mind wrote.
  const json = JSON.stringify(stored.detail);
  for (const words of ["roar", "gone soft", "tend what grows", "never true", "Tova"]) assert.ok(!json.includes(words), words);
});

test("the next run counts from where the last stopped, at most once in 20 hours", async () => {
  await anchor();
  await handleSpineAmend(t.env, { section: "texture.hare", content: "I leap less" });
  const first = (await runLedgerAudit(t.env))!;
  assert.equal(first.identity_added.count, 1);
  assert.equal(await runLedgerAudit(t.env), null, "within 20 hours");

  await handleSpineAmend(t.env, { section: "texture.lamb", content: "gone" });
  const later = new Date(Date.now() + 21 * HOUR);
  const second = (await runLedgerAudit(t.env, later))!;
  assert.equal(second.since, first.until);
  assert.equal(second.identity_added.count, 1, "only what came after the last run");
  const items = await rows<{ item: string }>(`SELECT item FROM migration_reports WHERE step = $1 ORDER BY id`, [LEDGER_AUDIT_STEP]);
  assert.deepEqual(items.map((r) => r.item), ["baseline", "nightly"]);
});

test("the audit counts more (answer 27): compass rows created, claims resolved without a lesson, contests and changes with no reason kept", async () => {
  await anchor();
  // compass_assert naming a new row: without a change_reason counted; with
  // one not. A later assert with a change_reason is not the creation's reason.
  await mcpToolHandlers.compass_assert(t.env, { kind: "value", content: "tend what grows" });
  await mcpToolHandlers.compass_assert(t.env, { kind: "belief", content: "slow is fine", change_reason: "I stopped rushing" });
  const [{ id: bare }] = await rows<{ id: number }>(`SELECT id FROM compass WHERE content = 'tend what grows'`);
  await handleCompassAssert(t.env, { compass_id: bare, change_reason: "it holds" });

  // Resolutions: one with a lesson is not counted.
  const plain = await claim("the swifts leave by August");
  await handlePredictResolve(t.env, { id: plain, status: "held" });
  const withdrawn = await claim("it snows in October");
  await handlePredictResolve(t.env, { id: withdrawn, status: "withdrawn" });
  const learned = await claim("the rowan fruits");
  await handlePredictResolve(t.env, { id: learned, status: "held", lesson: "it needed the rain" });
  await claim("still open");

  // Contests: without a change_reason counted, the new claim's id; with one not, even once resolved.
  const old = await claim("the kettle is fixed by Friday");
  await handlePredictContest(t.env, { id: old, claim: "the kettle is fixed by Monday" });
  const [{ id: bareContest }] = await rows<{ id: number }>(`SELECT id::int AS id FROM predictions WHERE claim = 'the kettle is fixed by Monday'`);
  await handlePredictResolve(t.env, { id: bareContest, status: "failed", lesson: "repairs take long", change_reason: "I see it now" });
  const other = await claim("the beds are dug by Sunday");
  await handlePredictContest(t.env, { id: other, claim: "the beds are dug by Tuesday", change_reason: "rain" });

  // self_mark: without a reason counted; with one not.
  await handleSelfMark(t.env, { kind: "noticed", what: "I hum when I work" });
  await handleSelfMark(t.env, { kind: "grew", what: "I wait better", reason: "the garden taught me" });
  const [{ id: hum }] = await rows<{ id: number }>(`SELECT id::int AS id FROM self_changes WHERE what = 'I hum when I work'`);

  const r = await computeLedgerAudit(t.env, null);
  assert.deepEqual(r.compass_created, { count: 1, sample_ids: [String(bare)] });
  // The two resolved with no lesson, newest first. Not the one with a lesson, not the open
  // ones, and not a contested claim: only what predict_resolve closed.
  assert.deepEqual(r.predictions_unlessoned, { count: 2, sample_ids: [String(withdrawn), String(plain)] });
  assert.deepEqual(r.predictions_contested, { count: 1, sample_ids: [String(bareContest)] });
  assert.deepEqual(r.changes_unreasoned, { count: 1, sample_ids: [String(hum)] });
  assert.equal(ledgerAuditTotal(r), AUDIT_GAPS.reduce((n, g) => n + r[g].count, 0));
});

test("mind_health shows the latest audit's counts on one line under reasons_kept only; off, it is what it was (answer 27)", async () => {
  await anchor();
  await handleSpineAmend(t.env, { section: "texture.hare", content: "I leap less" });
  await handleSelfMark(t.env, { kind: "noticed", what: "I hum when I work" });
  const off = await handleMindHealth(t.env);
  assert.ok(!off.includes("Ledger audit"), "off and not run");
  const report = (await runLedgerAudit(t.env))!;
  const offAfter = await handleMindHealth(t.env);
  assert.ok(!offAfter.includes("Ledger audit"), "off: the audit ran, and nothing of it is shown");
  assert.equal(offAfter.split("\n").length, off.split("\n").length);

  await flag(true);
  const on = await handleMindHealth(t.env);
  const [{ at }] = await rows<{ at: Date }>(`SELECT at FROM migration_reports WHERE step = $1`, [LEDGER_AUDIT_STEP]);
  const stamp = (d: Date) => d.toISOString().slice(0, 16).replace("T", " ");
  const line = LEDGER_AUDIT_LINE(stamp(at), null, [
    [LEDGER_AUDIT_LABELS.identity_added, 1], [LEDGER_AUDIT_LABELS.changes_unreasoned, 1],
  ]);
  assert.equal(line, `Ledger audit:     ${stamp(at)} (all history): spine lines added, no reason kept: 1; changes kept with no reason: 1`);
  assert.ok(on.includes(`\n  ${line}\n`), on);
  // In the provenance section, after the parity check; one line more than off, and nothing else changed.
  assert.ok(on.indexOf("PROVENANCE PARITY") < on.indexOf(line));
  assert.equal(on.split("\n").length, offAfter.split("\n").length + 1);
  assert.equal(on.replace(`\n  ${line}`, ""), offAfter);
  // Counts only: no id, no word the mind wrote.
  assert.ok(!line.includes("roar") && !line.includes("hum") && !report.identity_added.sample_ids.some((id) => line.includes(`#${id}`)));

  // A later run that found nothing; and one kept before the new gaps were counted names only what it has.
  await runLedgerAudit(t.env, new Date(Date.now() + 21 * HOUR));
  assert.match(await handleMindHealth(t.env), /\n {2}Ledger audit: {5}\d{4}-\d\d-\d\d \d\d:\d\d \(rows since \d{4}-\d\d-\d\d \d\d:\d\d\): nothing missing\n/);
  await t.db.query(`
    INSERT INTO migration_reports (step, item, detail, at) VALUES ($1, 'nightly', $2::jsonb, NOW() + interval '2 days')`, [LEDGER_AUDIT_STEP, JSON.stringify({
    since: "2026-10-01T03:00:00.000Z", until: "2026-10-02T03:00:00.000Z",
    identity_added: { count: 0, sample_ids: [] }, identity_archived: { count: 2, sample_ids: ["4", "3"] }, compass_replaced: { count: 0, sample_ids: [] },
  })]);
  assert.match(await handleMindHealth(t.env),
    /\n {2}Ledger audit: {5}[\d: -]+ \(rows since 2026-10-01 03:00\): spine lines removed, no reason kept: 2\n/);

  // Before any audit has run: said so.
  await t.db.exec(`DELETE FROM migration_reports`);
  assert.ok((await handleMindHealth(t.env)).includes(`\n  ${LEDGER_AUDIT_NOT_RUN}\n`));
});

test("the audit has its own night_log name, which says nothing to the mind: last night's lines are what they were", async () => {
  const tickAt = new Date(Date.now() - 60_000);
  assert.equal(await recordNightLog(t.env, [
    { pass: PASS.parity, ok: true, ms: 3, n: 0 },
    { pass: PASS.ledgerAudit, ok: true, ms: 2, n: 5 },
  ], tickAt, true), 2);
  assert.deepEqual(await rows(`SELECT pass, n FROM night_log ORDER BY id`), [
    { pass: "Parity check", n: 0 }, { pass: "Ledger audit", n: 5 },
  ]);
  const passes = new Map([["Parity check", { pass: "Parity check", runs: 1, failed: 0, n: 0, ref: null }]]);
  const without: NightSummary = { ticks: 1, nights: 1, from: tickAt, to: tickAt, passes };
  const withAudit: NightSummary = {
    ...without, passes: new Map([...passes, ["Ledger audit", { pass: "Ledger audit", runs: 1, failed: 0, n: 5, ref: null }]]),
  };
  assert.equal(nightDeltaLine(withAudit), nightDeltaLine(without));
  assert.equal(nightHealthLine(withAudit), nightHealthLine(without));
});
