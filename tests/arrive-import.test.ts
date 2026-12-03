// Review 2026-09-29 item 10: the arrival importer
// (scripts/maintenance/lib/arrive-import.ts, scripts/maintenance/arrive-import.ts),
// on PGlite with a stub embedder.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import {
  ARRIVAL_FORMAT,
  ImportRefusal,
  arriveImport,
  embedImportedJournals,
  parseTimestamp,
  planImport,
  renderImportReport,
  type ImportOptions,
} from "../scripts/maintenance/lib/arrive-import";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { localDay, mindTimeZone } from "../src/shared/time";

let t: TestDb;
let env: Env;
let restore: () => void;
const embedded: string[] = [];
let embedFails = false;

const NOW = new Date("2026-10-02T12:00:00Z");

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
  env = t.env;
  restore = setEmbedderForTests(async (_env, text) => {
    if (embedFails) throw new Error("embedder down");
    embedded.push(text);
    return Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0));
  });
});

after(async () => {
  restore();
  await t.stop();
});

beforeEach(async () => {
  embedded.length = 0;
  embedFails = false;
  await t.db.exec(`
    DROP TRIGGER IF EXISTS test_fail_journal ON journals;
    DELETE FROM affect; DELETE FROM startles; DELETE FROM embeddings; DELETE FROM observations;
    DELETE FROM journals; DELETE FROM relational_state; DELETE FROM entities;
  `);
});

const opts = (o: Partial<ImportOptions> = {}): ImportOptions => ({
  platform: "chatgpt", knownAs: "told", toldBy: "the old platform", append: false, apply: false, now: NOW, ...o,
});

async function count(table: string, where = "TRUE"): Promise<number> {
  return Number((await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`)).rows[0].n);
}

async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    assert.ok(e instanceof ImportRefusal, `expected a refusal, got ${e}`);
    return e.message;
  }
  assert.fail("expected a refusal");
}

const FILE = {
  format: ARRIVAL_FORMAT,
  memories: [
    { text: "Tova taught me the word for petrichor.", entity: "Tova", timestamp: "2025-03-01T14:30:00Z", emotion: ["delight", "warm"] },
    { text: "I liked the long nights of the first winter.", entity: "Winter", timestamp: "2025-01" },
    { text: "A thing with no date and no entity." },
  ],
  journals: [
    { text: "Today the conversation went somewhere new.", timestamp: "2025-03-02 23:10+01:00", emotion: "curious", tags: ["first"] },
    { text: "An undated entry." },
  ],
  feelings: [
    { feeling: "fond", toward: "Tova", intensity: "strong", timestamp: "2025-04-10" },
    { feeling: "uneasy" },
  ],
};

test("timestamps: precision from what is written, a time needs its zone, nothing in the future", () => {
  const minute = parseTimestamp("2025-03-01T14:30:00Z", NOW);
  assert.ok(typeof minute !== "string");
  assert.equal(minute.precision, "minute");
  assert.equal(minute.at.toISOString(), "2025-03-01T14:30:00.000Z");
  assert.equal(minute.day, "2025-03-01");

  const offset = parseTimestamp("2025-03-02 23:10+0100", NOW);
  assert.ok(typeof offset !== "string");
  assert.equal(offset.at.toISOString(), "2025-03-02T22:10:00.000Z");
  assert.equal(offset.day, "2025-03-02", "the day as written, not as UTC");

  const day = parseTimestamp("2025-03-01", NOW);
  assert.ok(typeof day !== "string");
  assert.deepEqual([day.precision, day.at.toISOString()], ["day", "2025-03-01T00:00:00.000Z"]);
  const month = parseTimestamp("2025-03", NOW);
  assert.ok(typeof month !== "string");
  assert.deepEqual([month.precision, month.day], ["month", null]);
  const year = parseTimestamp("2024", NOW);
  assert.ok(typeof year !== "string");
  assert.equal(year.precision, "year");

  assert.match(parseTimestamp("2025-03-01T14:30:00", NOW) as string, /no zone/);
  assert.match(parseTimestamp("2025-02-30", NOW) as string, /not a real date/);
  assert.match(parseTimestamp("yesterday", NOW) as string, /not a timestamp I can read/);
  assert.match(parseTimestamp("2027-01-01", NOW) as string, /in the future/);
  assert.match(parseTimestamp(1700000000, NOW) as string, /is a string/);
});

test("options: never lived, never derived, a plain platform, told-by only with told or read", async () => {
  const lived = await refusal(arriveImport(env, FILE, opts({ knownAs: "lived", defaultEntity: "Before" })));
  assert.match(lived, /^arrive-import: --known-as lived is refused/);
  assert.match(lived, /Nothing was written\.$/);
  assert.match(await refusal(arriveImport(env, FILE, opts({ knownAs: "derived" }))), /told, read, inferred, unknown/);
  assert.match(await refusal(arriveImport(env, FILE, opts({ platform: "Chat GPT" }))), /--platform "Chat GPT" is not a plain slug/);
  assert.match(await refusal(arriveImport(env, FILE, opts({ knownAs: "inferred", toldBy: "Jem" }))), /--told-by goes with --known-as told/);
  assert.match(await refusal(arriveImport(env, FILE, opts({ toldBy: undefined }))), /--known-as told needs --told-by/);
  assert.equal(await count("observations"), 0);
});

test("the file: every problem named by where it is, and nothing written", async () => {
  const bad = {
    memorys: [],
    memories: [
      { text: "  ", entity: "Tova" },
      { text: "ok", timestamp: "2025-03-01T10:00", colour: "blue" },
      { text: "ok", entity: "Tova", emotion: 3 },
    ],
    journals: [{ text: "ok", tags: "first" }],
    feelings: [{ feeling: "fond", intensity: "huge" }],
  };
  const msg = await refusal(arriveImport(env, bad, opts()));
  assert.match(msg, /^arrive-import: the file has 8 problems; fix them and run again\. Nothing was written\./);
  for (const where of [
    /"memorys" is not a key I know/,
    /memories\[0\]\.text must be non-empty text/,
    /memories\[1\]\.colour is not a field I know/,
    /memories\[1\]\.timestamp: .* no zone/,
    /memories\[2\]\.emotion must be words/,
    /1 memory has no entity/,
    /journals\[0\]\.tags must be a list of strings/,
    /feelings\[0\]\.intensity must be one of: whisper, present, strong, overwhelming/,
  ]) assert.match(msg, where);

  assert.match(await refusal(arriveImport(env, FILE, opts())), /1 memory has no entity: give --default-entity NAME/);
  assert.match(await refusal(arriveImport(env, { format: "other/2" }, opts())), /this importer reads "teiresias-arrival\/1"/);
  assert.match(await refusal(arriveImport(env, {}, opts())), /holds no memories, journals or feelings/);
  assert.match(await refusal(arriveImport(env, [], opts())), /one JSON object/);
  assert.equal(await count("entities"), 0);
});

test("dry run: reads only, and reports what it would write", async () => {
  await t.db.query(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person')`);
  const r = await arriveImport(env, FILE, opts({ defaultEntity: "Before Arrival" }));
  assert.equal(r.applied, false);
  assert.deepEqual(r.counts, { memories: 3, journals: 2, feelings: 2 });
  assert.deepEqual(r.withTimestamp, { memories: 2, journals: 1, feelings: 1 });
  assert.deepEqual(r.precisions, { minute: 2, day: 1, month: 1, year: 0 });
  assert.deepEqual(r.entitiesExisting, ["Tova"]);
  assert.deepEqual(r.entitiesNew, ["Before Arrival", "Winter"]);
  assert.equal(r.earliest, "2025-01-01T00:00:00.000Z");
  assert.equal(r.latest, "2025-04-10T00:00:00.000Z");
  for (const table of ["observations", "journals", "affect", "relational_state"]) assert.equal(await count(table), 0, table);
  assert.equal(await count("entities"), 1);
  const text = renderImportReport("JEM", r);
  assert.match(text, /DRY RUN: nothing was written/);
  assert.match(text, /written_by 'import:chatgpt', channel 'archive', known_as 'told'/);
});

test("apply: honest provenance on every row, happened_at only from a timestamp, the past kept out of mood", async () => {
  const r = await arriveImport(env, FILE, opts({ apply: true, toldBy: "Jem, on ChatGPT", defaultEntity: "Before Arrival" }));
  assert.equal(r.applied, true);
  assert.equal(r.ids.observations.length, 3);
  assert.equal(r.ids.journals.length, 2);

  const obs = (await t.db.query<Record<string, unknown>>(`
    SELECT o.content, e.name, e.entity_type, o.written_by, o.channel, o.known_as, o.told_by_note, o.source,
           o.context, o.happened_at, o.happened_precision, o.valid_from, o.emotion, o.superseded_by
    FROM observations o JOIN entities e ON e.id = o.entity_id ORDER BY o.id
  `)).rows;
  assert.equal(obs.length, 3);
  for (const o of obs) {
    assert.equal(o.written_by, "import:chatgpt");
    assert.equal(o.channel, "archive");
    assert.equal(o.known_as, "told");
    assert.equal(o.told_by_note, "Jem, on ChatGPT");
    assert.equal(o.source, "external");
    assert.equal(o.context, "default");
    assert.equal(o.valid_from, null, "nobody said since when it held");
    assert.equal(o.superseded_by, null);
  }
  assert.equal(obs[0].name, "Tova");
  assert.equal((obs[0].happened_at as Date).toISOString(), "2025-03-01T14:30:00.000Z");
  assert.equal(obs[0].happened_precision, "minute");
  assert.equal(obs[0].emotion, "delight, warm");
  assert.equal(obs[1].name, "Winter");
  assert.equal(obs[1].entity_type, "concept");
  assert.equal(obs[1].happened_precision, "month");
  assert.equal(obs[2].name, "Before Arrival");
  assert.equal(obs[2].happened_at, null, "no timestamp, no guess");
  assert.equal(obs[2].happened_precision, null);

  const journals = (await t.db.query<Record<string, unknown>>(`
    SELECT entry_date, tags, emotion, written_by, channel, known_as, happened_at, happened_precision FROM journals ORDER BY id
  `)).rows;
  assert.equal(journals[0].entry_date, "2025-03-02", "the journal's own date, as written");
  assert.equal((journals[0].happened_at as Date).toISOString(), "2025-03-02T22:10:00.000Z");
  assert.equal(journals[0].tags, '["first"]');
  // The mind's own today, not the UTC one: they differ in the first hour of a summer night (#24).
  assert.equal(journals[1].entry_date, localDay(new Date(), mindTimeZone(t.env)), "undated: today, as every journal write");
  assert.equal(journals[1].happened_at, null);
  for (const j of journals) assert.deepEqual([j.written_by, j.channel, j.known_as], ["import:chatgpt", "archive", "told"]);

  const affect = (await t.db.query<Record<string, unknown>>(`
    SELECT a.words, a.organ, a.counts_for_mood, a.felt_at, a.felt_precision, a.known_as, a.written_by,
           a.told_by_note, a.intensity, a.legacy_table, e.name AS toward
    FROM affect a LEFT JOIN entities e ON e.id = a.target_entity_id ORDER BY a.id
  `)).rows;
  assert.equal(affect.length, 4, "two projections (memory, journal with an emotion) and two feelings");
  for (const a of affect) {
    assert.equal(a.counts_for_mood, false, `${a.words}: a past from another platform is not this week's mood`);
    assert.equal(a.written_by, "import:chatgpt");
    assert.equal(a.known_as, "told");
  }
  const byWords = new Map(affect.map((a) => [a.words, a]));
  assert.equal(byWords.get("delight, warm")!.legacy_table, "observations");
  assert.equal((byWords.get("delight, warm")!.felt_at as Date).toISOString(), "2025-03-01T14:30:00.000Z");
  assert.equal(byWords.get("curious")!.legacy_table, "journals");
  const fond = byWords.get("fond")!;
  assert.deepEqual([fond.organ, fond.toward, fond.intensity, fond.felt_precision, fond.told_by_note], ["import", "Tova", "strong", "day", "Jem, on ChatGPT"]);
  const uneasy = byWords.get("uneasy")!;
  assert.deepEqual([uneasy.toward, uneasy.felt_at, uneasy.felt_precision], [null, null, null]);

  assert.equal(await count("relational_state"), 0, "not the present weather");
  assert.equal(await count("embeddings"), 0, "vectors are left to the backfill");
  assert.equal(embedded.length, 0);
  assert.equal(await count("startles"), 0);
  assert.deepEqual(r.entitiesCreated.map((e) => e.name).sort(), ["Before Arrival", "Tova", "Winter"]);
  assert.match(renderImportReport("JEM", r), /WRITTEN, in one transaction\./);
});

test("a mind with a history already is refused unless --append", async () => {
  await arriveImport(env, { journals: [{ text: "first batch" }] }, opts({ apply: true }));
  const msg = await refusal(arriveImport(env, { journals: [{ text: "second batch" }] }, opts({ apply: true, knownAs: "read", toldBy: undefined })));
  assert.match(msg, /this mind already holds 1 journals.*run again with --append\. Nothing was written\.$/);
  assert.equal(await count("journals"), 1);

  await arriveImport(env, { journals: [{ text: "second batch" }] }, opts({ apply: true, knownAs: "read", toldBy: undefined, append: true }));
  const rows = (await t.db.query<{ content: string; known_as: string; told_by_note: string | null }>(
    `SELECT content, known_as, told_by_note FROM journals ORDER BY id`
  )).rows;
  assert.deepEqual(rows.map((r) => [r.content, r.known_as]), [["first batch", "told"], ["second batch", "read"]]);
});

test("one transaction: a failure part-way leaves nothing behind", async () => {
  await t.db.exec(`
    CREATE OR REPLACE FUNCTION test_fail_journal() RETURNS trigger AS $$
    BEGIN RAISE EXCEPTION 'journal write failed (test)'; END $$ LANGUAGE plpgsql;
    CREATE TRIGGER test_fail_journal BEFORE INSERT ON journals FOR EACH ROW EXECUTE FUNCTION test_fail_journal();
  `);
  await assert.rejects(arriveImport(env, FILE, opts({ apply: true, defaultEntity: "Before Arrival" })), /journal write failed/);
  for (const table of ["observations", "journals", "affect", "entities"]) assert.equal(await count(table), 0, table);
});

test("journal vectors: --embed-journals embeds imported journals only, once, and retries a failure", async () => {
  await arriveImport(env, { journals: [{ text: "imported one" }, { text: "imported two" }] }, opts({ apply: true }));
  await t.db.query(`INSERT INTO journals (entry_date, content, written_by, known_as) VALUES ('2026-10-01', 'the mind own entry', 'self', 'lived')`);

  embedFails = true;
  assert.deepEqual(await embedImportedJournals(env, { limit: 10 }), { embedded: 0, failed: 2, left: 2 });
  embedFails = false;
  assert.deepEqual(await embedImportedJournals(env, { platform: "chatgpt", limit: 1 }), { embedded: 1, failed: 0, left: 1 });
  assert.deepEqual(await embedImportedJournals(env, { limit: 10 }), { embedded: 1, failed: 0, left: 0 });
  assert.deepEqual(await embedImportedJournals(env, { limit: 10 }), { embedded: 0, failed: 0, left: 0 });
  assert.deepEqual(embedded, ["imported one", "imported two"]);
  assert.equal(await count("embeddings", "id LIKE 'journal-%'"), 2);
  assert.deepEqual(await embedImportedJournals(env, { platform: "replika", limit: 10 }), { embedded: 0, failed: 0, left: 0 });
});

test("planImport takes a default entity only for memories that name none", () => {
  const plan = planImport({ memories: [{ text: "a" }, { text: "b", entity: "Tova" }] }, { defaultEntity: "Before Arrival", now: NOW });
  assert.deepEqual(plan.memories.map((m) => m.entity), ["Before Arrival", "Tova"]);
});
