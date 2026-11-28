/**
 * putAboutMany (the set-based writer the night name pass uses) writes exactly the rows putAbout writes one at a time.
 * The same sample, run through each path from the same starting rows, must leave identical memory_entities rows and the same
 * outcome for every item.
 */

import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { putAbout, putAboutMany, NAME_PASS_ACTOR, type PutAbout } from "../src/memory/memory-entities";
import { withTx } from "../src/memory/tx";
import { ABOUT_DERIVED_MENTION_WEIGHT } from "../src/shared/constants";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
before(async () => { t = await startTestDb(); });
after(async () => { await t.stop(); });

const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> => (await t.db.query<T>(sql, params)).rows;

const A = 1, B = 2, C = 3, D = 4;

/** The starting state: six journals, a thread, four things, and a row of each shape for the first thing. */
async function reset(): Promise<void> {
  console.log = () => {};
  await t.db.exec(`TRUNCATE memory_entities, journals, entities, threads RESTART IDENTITY CASCADE`);
  for (const n of ["A", "B", "C", "D"]) await q(`INSERT INTO entities (name, entity_type) VALUES ($1, 'person')`, [n]);
  for (let i = 1; i <= 7; i++) await q(`INSERT INTO journals (entry_date, content) VALUES ('2026-11-0${i}', $1)`, [`Journal ${i}.`]);
  await q(`INSERT INTO threads (id, thread_type, content) VALUES ('thread-1', 'intention', 'A thread.')`);
  const row = (mem: string, role: string, status: string, knownAs: string, by: string, confirmedBy: string | null, weight: number) =>
    q(`INSERT INTO memory_entities (mem_table, mem_id, entity_id, role, weight, status, known_as, written_by, confirmed_by, resolved_at)
       VALUES ('journals', $1, $2, $3, $4, $5, $6, $7, $8, CASE WHEN $5 = 'proposed' THEN NULL ELSE now() END)`,
    [mem, A, role, weight, status, knownAs, by, confirmedBy]);
  await row("1", "about", "confirmed", "lived", "self", null, 1);                 // existing confirmed, the mind's
  await row("2", "mentions", "declined", "derived", NAME_PASS_ACTOR, null, 0.2);  // existing declined
  await row("3", "mentions", "proposed", "derived", "daemon:other", null, 0.4);   // existing proposed
  await row("4", "about", "confirmed", "lived", "self", null, 0.9);               // an about where a mention is offered
  await row("5", "mentions", "confirmed", "derived", NAME_PASS_ACTOR, null, 0.2); // an existing standing row
}

const mem = (id: string, table: PutAbout["mem"]["table"] = "journals") => ({ table, id });
const standing = (id: string, entityId: number, table: PutAbout["mem"]["table"] = "journals"): PutAbout => (
  { mem: mem(id, table), entityId, weight: 0.9, explicit: false, actor: NAME_PASS_ACTOR, standing: true });
const proposal = (id: string, entityId: number, over: Partial<PutAbout> = {}): PutAbout => (
  { mem: mem(id), entityId, weight: 0.3, explicit: false, actor: "daemon:other", ...over });

/** The sample: what the name pass sends, and what another daemon pass proposes. */
const SAMPLE: PutAbout[] = [
  standing("6", A), standing("6", B), standing("1", B), standing("6", A),   // new rows; the repeat of the first
  standing("1", A), standing("2", A), standing("3", A), standing("4", A), standing("5", A), // every row that is already there
  standing("99", A),                                                        // a memory that is gone
  standing("thread-1", C, "threads"),                                       // a memory whose id is text
  standing("1", D), standing("1", D),                                       // new, and the same again
  proposal("6", C), proposal("6", C, { role: "about", weight: 0.5 }),       // a proposal, and the same thing in the other role
  proposal("5", B, { role: "about", weight: 0.5 }),                         // a proposal with a role of its own
  proposal("2", A), proposal("3", A, { role: "about" }),                    // over a declined row and a proposed one
  standing("6", C),                                                         // standing over a proposal made earlier in the same call
  standing("007", A), standing("07", B), standing("007", A),                // a number written with leading zeros is memory 7, as putAbout reads it
];

/** Every column of every row, in id order, with the times reduced to whether they are set. */
async function rows(): Promise<Array<Record<string, unknown>>> {
  return q(`SELECT id, mem_table, mem_id, entity_id, role, round(weight::numeric, 4)::float AS weight, status, known_as, written_by, confirmed_by,
                   (resolved_at IS NOT NULL) AS resolved, (created_at IS NOT NULL) AS created
            FROM memory_entities ORDER BY id`);
}

async function slow(items: PutAbout[]): Promise<string[]> {
  return withTx(t.env, async (tx) => { const out: string[] = []; for (const p of items) out.push(await putAbout(tx, p)); return out; });
}
const batch = (items: PutAbout[]): Promise<string[]> => withTx(t.env, (tx) => putAboutMany(tx, items));

test("the same sample through putAbout and putAboutMany leaves identical rows and gives identical outcomes", async () => {
  await reset();
  const before = await rows();
  const slowOutcomes = await slow(SAMPLE);
  const slowRows = await rows();
  await reset();
  assert.deepEqual(await rows(), before, "both start from the same rows");
  const batchOutcomes = await batch(SAMPLE);
  const batchRows = await rows();

  assert.deepEqual(batchOutcomes, slowOutcomes);
  assert.deepEqual(batchRows, slowRows);

  // And the sample did what it was meant to: rows written, rows left alone.
  assert.ok(slowOutcomes.includes("added") && slowOutcomes.includes("already"));
  assert.equal(slowOutcomes[9], "already", "a memory that is gone gets no row");
  assert.equal(batchRows.length, before.length + slowOutcomes.filter((o) => o === "added").length);
  const find = (id: string, entityId: number, table = "journals") => batchRows.filter((r) => r.mem_table === table && r.mem_id === id && r.entity_id === entityId);
  assert.deepEqual(find("2", A).map((r) => [r.status, r.written_by]), [["declined", NAME_PASS_ACTOR]], "a declined row stays declined and is not written again");
  assert.deepEqual(find("3", A).map((r) => [r.status, r.written_by, r.weight]), [["proposed", "daemon:other", 0.4]], "a proposal is left as it was");
  assert.deepEqual(find("4", A).map((r) => [r.role, r.known_as, r.weight]), [["about", "lived", 0.9]], "an about stays, and no mention is added beside it");
  assert.deepEqual(find("1", A).map((r) => [r.role, r.status]), [["about", "confirmed"]]);
  const made = find("6", B)[0];
  assert.deepEqual([made.role, made.weight, made.status, made.known_as, made.written_by, made.confirmed_by, made.resolved],
    ["mentions", ABOUT_DERIVED_MENTION_WEIGHT, "confirmed", "derived", NAME_PASS_ACTOR, null, true], "a standing row, whatever weight was asked");
  assert.equal(find("6", A).length, 1, "the same memory and thing twice is one row");
  assert.equal(find("thread-1", C, "threads").length, 1, "a text id works");
  assert.deepEqual(find("007", A).length + find("07", B).length, 2, "leading zeros: the memory is found, and a row is written under the id as given");
  const offered = find("5", B)[0];
  assert.deepEqual([offered.role, offered.status, offered.known_as, offered.written_by, offered.resolved], ["about", "proposed", "derived", "daemon:other", false], "a proposal waits for an answer");
});

test("a batch with a memory of the mind's own writing in it goes through putAbout and gives what putAbout gives", async () => {
  const mind: PutAbout[] = [
    { mem: mem("6"), entityId: B, role: "about", weight: 1, explicit: true, actor: "self" },
    { mem: mem("3"), entityId: A, weight: 0.8, explicit: false, actor: "self" },       // turns the daemon's proposal into the mind's own
    standing("6", C),
    { mem: mem("5"), entityId: A, role: "about", weight: 0.9, explicit: true, actor: "self:door" },
  ];
  await reset();
  const slowOutcomes = await slow(mind);
  const slowRows = await rows();
  await reset();
  assert.deepEqual(await batch(mind), slowOutcomes);
  assert.deepEqual(await rows(), slowRows);
  assert.ok(slowOutcomes.includes("set"), "the mind's write turned a row");
});

test("an empty batch writes nothing, and a standing row for any actor but the name pass is refused before anything is written", async () => {
  await reset();
  assert.deepEqual(await batch([]), []);
  const before = await rows();
  await assert.rejects(batch([standing("6", B), { ...standing("6", C), actor: "daemon:other" }]), /only daemon:names writes a standing row/);
  await assert.rejects(batch([standing("6", B), { ...standing("6", C), actor: "http:x" }]), /not 'http:x'/);
  assert.deepEqual(await rows(), before);
});

test("a memory that is gone gets no row, and deleting one that has a batch's row takes the row along", async () => {
  await reset();
  await t.db.exec(`DELETE FROM journals WHERE id = 6`);
  assert.deepEqual(await batch([standing("6", B), standing("5", B)]), ["already", "added"]);
  assert.equal((await q(`SELECT 1 FROM memory_entities WHERE mem_table = 'journals' AND mem_id = '6'`)).length, 0);
  await t.db.exec(`DELETE FROM journals WHERE id = 5`);
  assert.equal((await q(`SELECT 1 FROM memory_entities WHERE mem_table = 'journals' AND mem_id = '5' AND entity_id = ${B}`)).length, 0, "the delete's trigger takes the new row");
});

test("one statement for each step, not for each hit: a hundred hits cost a handful of statements", async () => {
  await reset();
  for (let i = 8; i <= 107; i++) await q(`INSERT INTO journals (entry_date, content) VALUES ('2026-12-01', $1)`, [`Journal ${i}.`]);
  const items = Array.from({ length: 100 }, (_, i) => standing(String(7 + i), A));
  let statements = 0;
  const out = await withTx(t.env, (tx) => {
    const counting = new Proxy(tx, {
      get(target, prop, receiver) {
        const v = Reflect.get(target, prop, receiver);
        return typeof v === "function" ? (...a: unknown[]) => { statements++; return (v as (...x: unknown[]) => unknown).apply(target, a); } : v;
      },
    });
    return putAboutMany(counting, items);
  });
  assert.equal(out.filter((o) => o === "added").length, 100);
  assert.equal(statements, 3, "the locks, the memories held, the insert");
});
