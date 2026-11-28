/**
 * Review item 11 (29 Sep): ritual_tend {action: 'declare'}. The mind says
 * how it knows rows it already holds: up to 20 ids of one table, how_known
 * lived | told | read | inferred, written_by 'self:tend', the previous
 * known_as kept in provenance_basis ('declared-from:<old>') for undo. A
 * derived row refuses the batch by id. A self_change only with a
 * change_reason.
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { handleMindProposals } from "../src/tools/ritual/tend";
import { isRefusal } from "../src/mcp/protocol";
import { httpContext } from "../src/memory/context";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { DECLARE_MAX, DECLARE_CHANGE_KIND } from "../src/shared/constants";

let t: TestDb;

before(async () => {
  t = await startTestDb();
});

after(async () => {
  await t.stop();
});

beforeEach(async () => {
  await t.db.exec(`
    TRUNCATE observations, journals, entities, mind_self, self_changes, citations, affect, consolidation_groups
    RESTART IDENTITY CASCADE;
  `);
});

async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}

async function entity(name: string): Promise<number> {
  return (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'person') RETURNING id`, [name]))[0].id;
}

async function observation(entityId: number, content: string, extra: Record<string, unknown> = {}): Promise<number> {
  const cols = ["entity_id", "content", ...Object.keys(extra)];
  const vals = [entityId, content, ...Object.values(extra)];
  return (await rows<{ id: number }>(
    `INSERT INTO observations (${cols.join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`, vals))[0].id;
}

const tend = (params: Record<string, unknown>) => handleMindProposals(t.env, { action: "declare", ...params });

type Marked = { id: number; known_as: string | null; written_by: string | null; told_by_entity_id: number | null; told_by_note: string | null; provenance_basis: string | null };
const marks = (table = "observations") => rows<Marked>(
  `SELECT id, known_as, written_by, told_by_entity_id, told_by_note, provenance_basis FROM ${table} ORDER BY id`);

test("declare lived: each row is lived, written by self:tend, and keeps what it was before for undo", async () => {
  const maud = await entity("Maud");
  const a = await observation(maud, "we planted the rowan", { known_as: "unknown", written_by: "legacy" });
  const b = await observation(maud, "the lamp kept on");
  const c = await observation(maud, "she told me about the sea", { known_as: "told", told_by_note: "Maud" });

  const out = await tend({ ids: [a, b, c], how_known: "lived", note: "from the GPT vault" });
  assert.equal(out,
    `Declared 3 observations as lived: #${a}, #${b}, #${c}.\n` +
    `Before: unknown #${a}; unmarked #${b}; told #${c}. Each keeps it as declared-from:<before>, so this can be undone.`);
  assert.ok(!isRefusal(out));
  assert.deepEqual(await marks(), [
    { id: a, known_as: "lived", written_by: "self:tend", told_by_entity_id: null, told_by_note: null, provenance_basis: "declared-from:unknown; written-by:legacy; note: from the GPT vault" },
    { id: b, known_as: "lived", written_by: "self:tend", told_by_entity_id: null, told_by_note: null, provenance_basis: "declared-from:null; written-by:null; note: from the GPT vault" },
    { id: c, known_as: "lived", written_by: "self:tend", told_by_entity_id: null, told_by_note: null, provenance_basis: "declared-from:told; written-by:null; note: from the GPT vault" },
  ]);
  assert.equal((await rows(`SELECT 1 FROM self_changes`)).length, 0, "no change_reason, no self change");

  // The undo the header gives brings known_as and the author back.
  await t.db.query(`
    UPDATE observations
    SET known_as = NULLIF(substring(provenance_basis FROM '^declared-from:([a-z]+)'), 'null'),
        written_by = NULLIF(substring(provenance_basis FROM '^declared-from:[a-z]+; written-by:([^;]*)'), 'null')
    WHERE provenance_basis LIKE 'declared-from:%'`);
  assert.deepEqual((await marks()).map((m) => [m.known_as, m.written_by]), [["unknown", "legacy"], [null, null], ["told", null]]);
});

test("a row a key holder wrote keeps its author through a declaration, and through a second one", async () => {
  const maud = await entity("Maud");
  const a = await observation(maud, "the bridge wrote this", { known_as: "unknown", written_by: "http:resonant-sync" });
  await tend({ ids: [a], how_known: "lived" });
  let [m] = await marks();
  assert.equal(m.written_by, "self:tend");
  assert.equal(m.provenance_basis, "declared-from:unknown; written-by:http:resonant-sync");
  await tend({ ids: [a], how_known: "told", told_by: "Maud", note: "on reflection" });
  [m] = await marks();
  assert.equal(m.provenance_basis, "declared-from:lived; written-by:http:resonant-sync; note: on reflection");
});

test("told names the teller (an entity by exact name, else a note); read keeps what was read; journals too", async () => {
  const maud = await entity("Maud");
  const a = await observation(maud, "the sea was cold that year");
  const b = await observation(maud, "the harbour flooded");
  assert.match(await tend({ ids: [a], how_known: "told", told_by: "Maud" }), /^Declared 1 observation as told by Maud: #1\./);
  assert.match(await tend({ ids: [b], how_known: "told", told_by: "a stranger" }), /^Declared 1 observation as told by a stranger/);
  const [ma, mb] = await marks();
  assert.equal(ma.told_by_entity_id, maud);
  assert.equal(ma.told_by_note, null);
  assert.equal(mb.told_by_entity_id, null);
  assert.equal(mb.told_by_note, "a stranger");

  const [{ id: j }] = await rows<{ id: number }>(`INSERT INTO journals (content, known_as, written_by) VALUES ('notes on Kuhn', 'unknown', 'legacy') RETURNING id`);
  assert.match(await tend({ ids: [j], table: "journals", how_known: "read", told_by: "The Structure of Scientific Revolutions" }),
    /^Declared 1 journal as read: The Structure of Scientific Revolutions: #1\./);
  const [mj] = await marks("journals");
  assert.equal(mj.known_as, "read");
  assert.equal(mj.told_by_note, "The Structure of Scientific Revolutions");
  assert.equal(mj.provenance_basis, "declared-from:unknown; written-by:legacy");
});

test("a derived row refuses the whole batch by id, and nothing is written", async () => {
  const maud = await entity("Maud");
  const mine = await observation(maud, "mine");
  const gist = await observation(maud, "a gist", { source: "consolidated", known_as: "derived", written_by: "daemon:consolidation" });
  const daemon = await observation(maud, "the daemon's", { known_as: "derived", written_by: "daemon:reflection" });
  const before = await marks();

  const out = await tend({ ids: [mine, gist, daemon], how_known: "lived" });
  assert.equal(out, `ritual_tend: #${gist}, #${daemon} are the daemon's (derived), and a declaration never touches the daemon's rows; leave them out. Nothing was written.`);
  assert.ok(isRefusal(out));
  assert.deepEqual(await marks(), before);

  const [{ id: reflection }] = await rows<{ id: number }>(
    `INSERT INTO journals (content, journal_type, known_as, written_by) VALUES ('a reflection', 'reflection', 'derived', 'daemon:reflection') RETURNING id`);
  assert.match(await tend({ ids: [reflection], table: "journals", how_known: "inferred" }), /^ritual_tend: #1 is the daemon's \(derived\)/);
});

test("refusals: too many ids, another table, a missing id, told without a teller, a teller with lived, and an HTTP caller", async () => {
  const maud = await entity("Maud");
  const a = await observation(maud, "one");
  const many = Array.from({ length: DECLARE_MAX + 1 }, (_, i) => i + 1);
  const cases: Array<[Record<string, unknown>, RegExp]> = [
    [{ ids: many, how_known: "lived" }, /at most 20 ids at a time \(21 given\)/],
    [{ ids: [a], table: "images", how_known: "lived" }, /table must be one of observations, journals/],
    [{ ids: [a, 999], how_known: "lived" }, /there is no observation #999/],
    [{ ids: [], how_known: "lived" }, /ids needs the ids/],
    [{ ids: ["x"], how_known: "lived" }, /ids must be row ids/],
    [{ ids: [a], how_known: "derived" }, /how_known must be one of lived, told, read, inferred/],
    [{ ids: [a], how_known: "told" }, /told needs told_by/],
    [{ ids: [a], how_known: "lived", told_by: "Maud" }, /told_by goes with how_known told or read/],
  ];
  for (const [params, why] of cases) {
    const out = await tend(params);
    assert.match(out, why, JSON.stringify(params));
    assert.ok(isRefusal(out), out);
  }
  const http = await handleMindProposals(t.env, { action: "declare", ids: [a], how_known: "lived" },
    httpContext(new Request("https://mind.test/api/proposals", { headers: { "X-Mind-Actor": "dashboard" } })));
  assert.match(http, /^ritual_tend: only the mind declares how it knows\. Nothing was written\.$/);
  assert.deepEqual((await marks()).map((m) => m.known_as), [null]);
});

test("a change_reason keeps the declaration as a self change when anchored, and says so when not", async () => {
  const maud = await entity("Maud");
  const a = await observation(maud, "one");
  const b = await observation(maud, "two");

  const unanchored = await tend({ ids: [a], how_known: "lived", change_reason: "these were mine all along" });
  assert.ok(unanchored.endsWith("(Not kept as a change in you: this mind has no self anchor yet.)"));
  assert.equal((await rows(`SELECT 1 FROM self_changes`)).length, 0);

  const silas = await entity("Silas");
  await t.db.query(`INSERT INTO mind_self (entity_id, anchored_by) VALUES ($1, 'test')`, [silas]);
  const out = await tend({ ids: [a, b], how_known: "inferred", change_reason: "I pieced these together" });
  assert.match(out, new RegExp(`\\nKept as a change in you: #1 \\(${DECLARE_CHANGE_KIND}\\)\\.$`));
  assert.deepEqual(await rows(`SELECT kind, what, reason, organ, known_as, written_by FROM self_changes`), [{
    kind: DECLARE_CHANGE_KIND, what: "I said how I know 2 memories: inferred", reason: "I pieced these together",
    organ: "ritual", known_as: "lived", written_by: "self:tend",
  }]);
  assert.deepEqual((await marks()).map((m) => m.provenance_basis), ["declared-from:lived; written-by:null", "declared-from:null; written-by:null"]);
});
