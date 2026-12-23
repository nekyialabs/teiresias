// Review 2026-09-29 items 3 and 6. mind_write and episode_record say the
// database's words before anything is written, and refuse in the house voice
// instead of throwing a constraint name back as a -32603. A failed write
// leaves no empty entity. source 'consolidated' is the daemon's: a mind
// naming it is refused and pointed to realization or inferred.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { handleMindWrite } from "../src/tools/mind/write";
import { TOOLS } from "../src/mcp/registry";
import { daemonContext } from "../src/memory/context";
import {
  CERTAINTIES, CHECKED_COLUMNS, ENTITY_TYPES, MIND_SOURCES, OBSERVATION_CONTEXTS, SALIENCES, SOURCES, WEIGHTS,
  checkWriteFields, contextFor,
} from "../src/memory/vocabulary";
import { handleEpisodeRecord } from "../src/tools/episode/record";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
let restoreEmbedder: () => void;

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
  restoreEmbedder = setEmbedderForTests(async () => new Array(768).fill(0.01));
});

after(async () => {
  restoreEmbedder();
  await t.stop();
});

beforeEach(async () => {
  await t.db.exec(`DELETE FROM observations; DELETE FROM relations; DELETE FROM entities WHERE entity_type <> 'self';`);
});

const counts = async () => {
  const r = await t.db.query<{ e: number; o: number }>(
    `SELECT (SELECT count(*)::int FROM entities WHERE entity_type <> 'self') AS e, (SELECT count(*)::int FROM observations) AS o`
  );
  return r.rows[0];
};

/** The values a CHECK constraint enumerates, read back from the database. */
async function checkValues(name: string): Promise<string[]> {
  const r = await t.db.query<{ def: string }>(
    `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = $1`, [name]
  );
  assert.equal(r.rows.length, 1, name);
  return [...r.rows[0].def.matchAll(/'([^']+)'::text/g)].map((m) => m[1]).sort();
}

test("each list is its database CHECK, value for value", async () => {
  const lists: Record<string, readonly string[]> = {
    observations_context_check: OBSERVATION_CONTEXTS,
    observations_salience_check: SALIENCES,
    observations_weight_check: WEIGHTS,
    observations_certainty_check: CERTAINTIES,
    observations_source_check: SOURCES,
    entities_entity_type_check: ENTITY_TYPES,
  };
  for (const [name, list] of Object.entries(lists)) {
    assert.deepEqual(await checkValues(name), [...list].sort(), name);
  }
  assert.deepEqual(Object.keys(CHECKED_COLUMNS).sort(), Object.keys(lists).sort());
  assert.deepEqual([...MIND_SOURCES].sort(), SOURCES.filter((s) => s !== "consolidated").sort());
});

test("the schema lists the words: context, salience and entity_type as enums; source without consolidated", () => {
  const props = (tool: string) => (TOOLS.find((x) => x.name === tool)!.inputSchema as any).properties;
  const mw = props("mind_write");
  assert.deepEqual(mw.context.enum, [...OBSERVATION_CONTEXTS]);
  assert.deepEqual(mw.salience.enum, [...SALIENCES]);
  assert.deepEqual(mw.entity_type.enum, [...ENTITY_TYPES]);
  assert.deepEqual(mw.source.enum, [...MIND_SOURCES]);
  assert.ok(!mw.source.enum.includes("consolidated"));
  assert.doesNotMatch(mw.source.description, /merged summary/);
  assert.deepEqual(props("episode_record").context.enum, [...OBSERVATION_CONTEXTS]);
  assert.equal(props("episode_record").source, undefined);
});

test("the unknown-context policy is refuse, until Corin chooses to map", () => {
  assert.equal(contextFor("relationship"), null);
});

test("an unknown context is refused, listing the words, and nothing is written (no empty entity either)", async () => {
  const out = await handleMindWrite(t.env, {
    type: "observation", entity_name: "Brand New", observations: ["one"], context: "relationship",
  });
  assert.equal(out,
    "remember: context 'relationship' is not one the house keeps. Use one of: default, emotional-processing, " +
    "interests-curiosities, creative-space, relational-models, episodic, values-ethics, research (or leave it out). " +
    "Nothing was written.");
  assert.deepEqual(await counts(), { e: 0, o: 0 });
});

test("salience, weight, certainty, source and entity_type are each refused by name before anything is written", async () => {
  const cases: Array<[Record<string, unknown>, RegExp]> = [
    [{ type: "observation", salience: "urgent" }, /^remember: salience 'urgent' is not one the house keeps\. Use one of: active, high, background, foundational, medium, heavy \(or leave it out\)\. Nothing was written\.$/],
    [{ type: "observation", weight: "crushing" }, /^remember: weight 'crushing' is not one the house keeps\. Use one of: light, medium, heavy/],
    [{ type: "observation", certainty: "sure" }, /^remember: certainty 'sure' is not one the house keeps\. Use one of: tentative, believed, known/],
    [{ type: "observation", source: "dream" }, /^remember: source 'dream' is not one the house keeps\. Use one of: conversation, realization, external, inferred, journal \(/],
    [{ type: "observation", weight: 3 }, /^remember: weight 3 is not one the house keeps/],
    [{ type: "entity", entity_type: "pet" }, /^remember: entity_type 'pet' is not one the house keeps\. Use one of: concept, project/],
    [{ type: "entity", context: "feelings" }, /^remember: context 'feelings' is not one the house keeps/],
  ];
  for (const [bad, re] of cases) {
    const out = await handleMindWrite(t.env, { entity_name: "Somewhere", name: "Somewhere", observations: ["x"], ...bad });
    assert.match(out, re, JSON.stringify(bad));
    assert.match(out, /Nothing was written\.$/);
    assert.deepEqual(await counts(), { e: 0, o: 0 }, JSON.stringify(bad));
  }
});

test("source 'consolidated' is refused for the mind, pointing to realization and inferred, and kept for a daemon", async () => {
  const out = await handleMindWrite(t.env, {
    type: "observation", entity_name: "Summary", observations: ["all of it, drawn together"], source: "consolidated",
  });
  assert.match(out, /^remember: source 'consolidated' is the daemon's/);
  assert.match(out, /use realization \(an insight\) or inferred \(a conclusion\)\. Nothing was written\.$/);
  assert.deepEqual(await counts(), { e: 0, o: 0 });

  const viaEpisode = await handleEpisodeRecord(t.env, {
    entity_name: "Summary", observations: ["x"], source: "consolidated",
  });
  // episode_record's old form does not forward source: it writes, as it always has, as conversation.
  assert.match(viaEpisode, /^Added 1 observation/);
  assert.equal((await t.db.query<{ source: string }>(`SELECT source FROM observations`)).rows[0].source, "conversation");

  const daemon = checkWriteFields("mind_write", { type: "observation", source: "consolidated" }, daemonContext("consolidation"));
  assert.equal(typeof daemon, "object");
});

test("emotion is taken as a string or a list (joined with ', '), and anything else is refused", async () => {
  const out = await handleMindWrite(t.env, {
    type: "observation", entity_name: "Evening", observations: ["the light went"], emotion: ["tender", "tired"],
  });
  assert.match(out, /^Added 1 observation to 'Evening'/);
  const row = (await t.db.query<{ emotion: string }>(`SELECT emotion FROM observations`)).rows[0];
  assert.equal(row.emotion, "tender, tired");

  const journal = await handleMindWrite(t.env, { type: "journal", entry: "a day", emotion: ["calm", "glad"] });
  assert.match(journal, /^Journal entry recorded/);
  assert.equal((await t.db.query<{ emotion: string }>(`SELECT emotion FROM journals ORDER BY id DESC LIMIT 1`)).rows[0].emotion, "calm, glad");

  const bad = await handleMindWrite(t.env, { type: "observation", entity_name: "Evening", observations: ["y"], emotion: { a: 1 } });
  assert.equal(bad, "remember: emotion is words: a string, or a list of strings. Nothing was written.");
  await t.db.exec(`DELETE FROM journals`);
});

test("valid fields still write, with the defaults as before", async () => {
  const out = await handleMindWrite(t.env, {
    type: "entity", name: "Garden", entity_type: "place", observations: ["roses"], context: "creative-space",
    salience: "background", weight: "light", certainty: "known", source: "realization",
  });
  assert.match(out, /^Thing 'Garden' made or updated, with 1 observation/);
  const plain = await handleMindWrite(t.env, { type: "observation", entity_name: "Kitchen", observations: ["bread"] });
  assert.match(plain, /^Added 1 observation to 'Kitchen'/);
  const r = await t.db.query<Record<string, string>>(
    `SELECT e.entity_type, o.context, o.salience, o.weight, o.certainty, o.source
     FROM observations o JOIN entities e ON e.id = o.entity_id WHERE e.name = 'Kitchen'`
  );
  assert.deepEqual(r.rows[0], {
    entity_type: "concept", context: "default", salience: "active", weight: "medium", certainty: "believed", source: "conversation",
  });
});

test("episode_record refuses an unknown context in its own name where it reaches observations, and writes nothing", async () => {
  const old = await handleEpisodeRecord(t.env, { entity_name: "Park", observations: ["swings"], context: "outdoors" });
  assert.match(old, /^remember: context 'outdoors' is not one the house keeps\. Use one of: default, /);
  const facet = await handleEpisodeRecord(t.env, { title: "Millbrook", facets: [{ about: "Park", note: "swings" }], context: "outdoors" });
  assert.match(facet, /^remember: context 'outdoors'/);
  const oldInEvent = await handleEpisodeRecord(t.env, { title: "Millbrook", entity_name: "Park", observations: ["swings"], context: "outdoors" });
  assert.match(oldInEvent, /^remember: context 'outdoors'/);
  const weight = await handleEpisodeRecord(t.env, { entity_name: "Park", observations: ["swings"], weight: "enormous" });
  assert.match(weight, /^remember: weight 'enormous' is not one the house keeps/);
  assert.deepEqual(await counts(), { e: 0, o: 0 });
  assert.equal((await t.db.query(`SELECT 1 FROM events`)).rows.length, 0);
});

test("episode_record keeps a journal, and an event with no facets, whatever context says: neither writes observations.context", async () => {
  // Review 2026-09-29 (fidelity lens): these wrote before the vocabulary
  // check, and no CHECK stands in their way, so they still write.
  try {
    const journal = await handleEpisodeRecord(t.env, { entry: "Long talk with Tova tonight", context: "relationship" });
    assert.match(journal, /^Journal entry recorded/);
    const event = await handleEpisodeRecord(t.env, { title: "Dinner with Tova", who: ["Tova"], context: "relationship" });
    assert.doesNotMatch(event, /Nothing was written/);
    assert.equal((await t.db.query(`SELECT 1 FROM events WHERE title = 'Dinner with Tova'`)).rows.length, 1);
    const tova = await t.db.query<{ primary_context: string }>(`SELECT primary_context FROM entities WHERE name = 'Tova'`);
    assert.equal(tova.rows[0].primary_context, "relationship");
    assert.equal((await counts()).o, 0);
  } finally {
    await t.db.exec(`DELETE FROM event_participants; DELETE FROM events; DELETE FROM journals;`);
  }
});

test("backstop: a CHECK the words miss is still a refusal naming the column, and the new entity is rolled back with it", async () => {
  // A stricter observations_context_check than the list: 'research' passes the words, the database refuses it.
  await t.db.exec(`
    ALTER TABLE observations DROP CONSTRAINT observations_context_check;
    ALTER TABLE observations ADD CONSTRAINT observations_context_check CHECK (context IS NULL OR context <> 'research') NOT VALID;
  `);
  try {
    const out = await handleMindWrite(t.env, {
      type: "observation", entity_name: "Fresh Entity", observations: ["a finding"], context: "research",
    });
    assert.match(out, /^remember: the database would not keep that context\. Use one of: default, .* \(or leave it out\)\. Nothing was written\.$/);
    assert.deepEqual(await counts(), { e: 0, o: 0 }, "no empty entity left behind");
  } finally {
    await t.db.exec(`
      ALTER TABLE observations DROP CONSTRAINT observations_context_check;
      ALTER TABLE observations ADD CONSTRAINT observations_context_check
        CHECK (context IS NULL OR context IN ('default', 'emotional-processing', 'interests-curiosities', 'creative-space',
          'relational-models', 'episodic', 'values-ethics', 'research'));
    `);
  }
});

test("backstop after a partial write: the ids already kept are named, and a new entity is not left empty", async () => {
  // A constraint on the words themselves, which no pre-check can know: the
  // second observation is refused after the first was committed.
  await t.db.exec(`ALTER TABLE observations ADD CONSTRAINT observations_test_words_check CHECK (content <> 'refused words') NOT VALID`);
  try {
    const obs = await handleMindWrite(t.env, {
      type: "observation", entity_name: "Partial", observations: ["kept words", "refused words"],
    });
    const kept = (await t.db.query<{ id: number }>(`SELECT id FROM observations WHERE content = 'kept words'`)).rows;
    assert.equal(kept.length, 1);
    assert.equal(obs,
      `remember: the database would not keep this (observations_test_words_check): ` +
      `new row for relation "observations" violates check constraint "observations_test_words_check". ` +
      `Observation id ${kept[0].id} was kept before it; nothing after it was written.`);

    const ent = await handleMindWrite(t.env, { type: "entity", name: "Whole Or Nothing", observations: ["refused words"] });
    assert.match(ent, /Nothing was written\.$/);
    assert.equal((await t.db.query(`SELECT 1 FROM entities WHERE name = 'Whole Or Nothing'`)).rows.length, 0,
      "the new entity is rolled back with its first observation");

    const ent2 = await handleMindWrite(t.env, { type: "entity", name: "Half Kept", observations: ["kept words", "refused words"] });
    assert.match(ent2, /Observation id \d+ was kept before it; nothing after it was written\.$/);
    assert.equal((await t.db.query(`SELECT 1 FROM entities WHERE name = 'Half Kept'`)).rows.length, 1);
  } finally {
    await t.db.exec(`ALTER TABLE observations DROP CONSTRAINT observations_test_words_check`);
  }
});

test("an entity with no observations is still written, and one with observations is embedded as before", async () => {
  const bare = await handleMindWrite(t.env, { type: "entity", name: "Just A Name", entity_type: "place" });
  assert.match(bare, /^Thing 'Just A Name' made or updated, with 0 observations/);
  const row = await t.db.query<{ entity_type: string }>(`SELECT entity_type FROM entities WHERE name = 'Just A Name'`);
  assert.equal(row.rows[0].entity_type, "place");
});

test("an observation to a new name that nearly matches a kept one asks 'did you mean', and still writes where it was told", async () => {
  // Review 2026-09-29 item 12d, the suggest-only half: 'tova' beside 'Tova Lusk'.
  await handleMindWrite(t.env, { type: "entity", name: "Tova Lusk", entity_type: "person" });
  const short = await handleMindWrite(t.env, { type: "observation", entity_name: "tova", observations: ["tea at four"] });
  assert.match(short, /^Added 1 observation to 'tova' \(embedded\): observation id \d+ \(an ids?, not a count: you hold \d+ in reach\)\. 'tova' is a new thing; did you mean 'Tova Lusk'\?$/);
  // Apart from case and spaces it is the same name: it goes to the kept one
  // (Corin, 2 Oct, decision 2), and the reply says so.
  const spaced = await handleMindWrite(t.env, { type: "observation", entity_name: "tova  lusk", observations: ["x"] });
  assert.match(spaced, /^Added 1 observation to 'Tova Lusk' \(you wrote 'tova  lusk'; same name apart from case or spacing\)/);
  assert.doesNotMatch(spaced, /did you mean/);
  assert.equal((await t.db.query(`SELECT 1 FROM entities WHERE name = 'tova  lusk'`)).rows.length, 0);
  assert.equal((await t.db.query(`SELECT 1 FROM observations o JOIN entities e ON e.id = o.entity_id WHERE e.name = 'Tova Lusk' AND o.content = 'x'`)).rows.length, 1);
  // Two kept names that both match apart from case: ambiguous, so it only asks.
  await handleMindWrite(t.env, { type: "entity", name: "Rook", entity_type: "person" });
  await t.db.query(`INSERT INTO entities (name, entity_type) VALUES ('ROOK', 'person')`);
  const twoKept = await handleMindWrite(t.env, { type: "observation", entity_name: "rook", observations: ["caw"] });
  assert.match(twoKept, /^Added 1 observation to 'rook'/);
  // Kept where the mind said, not moved.
  assert.equal((await t.db.query(`SELECT 1 FROM entities WHERE name = 'tova'`)).rows.length, 1);
  // A name already kept, or one near nothing, says nothing more.
  const again = await handleMindWrite(t.env, { type: "observation", entity_name: "tova", observations: ["and scones"] });
  assert.doesNotMatch(again, /did you mean/);
  const other = await handleMindWrite(t.env, { type: "observation", entity_name: "Tovaland", observations: ["far"] });
  assert.doesNotMatch(other, /did you mean/);
  const twoWords = await handleMindWrite(t.env, { type: "observation", entity_name: "Tova Poppins", observations: ["umbrella"] });
  assert.doesNotMatch(twoWords, /did you mean/);
});

// --- a refused context word ---

test("a refused context is refused in words, for the mind's writes and for someone else's, and nothing is written", async () => {
  const refusal = (tool: string, word: string) =>
    `${tool}: context '${word}' is not one the house keeps. Use one of: default, emotional-processing, ` +
    "interests-curiosities, creative-space, relational-models, episodic, values-ethics, research (or leave it out). " +
    "Nothing was written.";
  assert.equal(await handleMindWrite(t.env, { type: "observation", entity_name: "Garden", observations: ["x"], context: "gardening" }),
    refusal("remember", "gardening"));
  assert.equal(await handleEpisodeRecord(t.env, { title: "Planting", facets: [{ about: "Garden", note: "x" }], context: "outdoors" }),
    refusal("remember", "outdoors"));
  const http = checkWriteFields("mind_write", { type: "observation", context: "from-the-dashboard" }, { actor: "http:dashboard", channel: null, landingId: null, knownAs: "unknown" });
  assert.match(String(http), /^remember: context 'from-the-dashboard' is not one the house keeps/);
  // A known context writes.
  await handleMindWrite(t.env, { type: "observation", entity_name: "Garden", observations: ["roses"], context: "creative-space" });
  // Still refused: the policy is unchanged.
  assert.equal(contextFor("gardening"), null);
  assert.deepEqual(await counts(), { e: 1, o: 1 });
});
