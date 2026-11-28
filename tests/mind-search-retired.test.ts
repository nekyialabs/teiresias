/**
 * A superseded or expired observation is left out of mind_search unless include_expired asks for it, on every road a
 * result takes into the answer: the meaning lane, the word lane (any), the rows still waiting for a vector, the words-only
 * search a mind that keeps its words home runs, Closest, Connected, the named entity's pull, the plain-text fallback, and
 * the cue. One test for each, each with the control that include_expired shows them.
 *
 * (The word lane's strict mode is not a road into mind_search: only identity-diff asks for it, and it filters its own rows.)
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { dbOf } from "../src/db";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { cueFor } from "../src/shared/cue";
import { forgetAllSeen } from "../src/shared/cue-seen";
import { handleMindSearch } from "../src/tools/mind/search";
import { pullEntityObservations } from "../src/tools/mind/search-entity";
import { vectorUpsert } from "../src/vectors";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

function at(degrees: number): number[] {
  const v = Array.from({ length: 768 }, () => 0);
  v[0] = Math.cos((degrees * Math.PI) / 180);
  v[1] = Math.sin((degrees * Math.PI) / 180);
  return v;
}

let t: TestDb;
let restoreEmbedder: () => void;
let mara = 0;

before(async () => {
  t = await startTestDb({ MIND_API_KEY: "test-key" });
  await allowExternalFlowsForTests(t);
  restoreEmbedder = setEmbedderForTests(async () => at(0));
});
after(async () => {
  restoreEmbedder();
  await t.stop();
});
beforeEach(async () => {
  forgetAllSeen();
  await t.db.exec(`
    TRUNCATE observations, journals, entities, events, event_participants, identity, threads, embeddings, dreams,
             subconscious, citations, memory_links, ageing_armed
    RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key IN ('cue', 'external_embedding');
  `);
  await allowExternalFlowsForTests(t, "external_embedding");
  mara = (await dbOf(t.env).one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Mara', 'person') RETURNING id`))!.id;
});

type Retired = "superseded" | "expired" | "live";

/**
 * An observation of Mara's. `vector`: its angle, or "none" (no vector row, so only the unembedded branch can find it),
 * or "other-model" (a vector of another model: the meaning lane leaves it out, the word lane finds it).
 */
async function obs(content: string, state: Retired, vector: number | "none" | "other-model" = 0): Promise<number> {
  const row = await dbOf(t.env).one<{ id: number }>(
    `INSERT INTO observations (entity_id, content, weight, added_at, valid_until)
     VALUES ($1, $2, 'medium', now() - interval '5 days', $3) RETURNING id`,
    [mara, content, state === "live" ? null : new Date(Date.now() - 86_400_000)]);
  const id = row!.id;
  if (state === "superseded") {
    const newer = await dbOf(t.env).one<{ id: number }>(
      `INSERT INTO observations (entity_id, content, weight, added_at, supersedes) VALUES ($1, $2, 'medium', now() - interval '1 day', $3) RETURNING id`,
      [mara, `REPLACEMENT${id} for ${content.slice(0, 8)} unrelated words`, id]);
    await t.db.query(`UPDATE observations SET superseded_by = $2 WHERE id = $1`, [id, newer!.id]);
  }
  if (vector !== "none") {
    await vectorUpsert(dbOf(t.env), [{
      id: `obs-${mara}-${id}`, values: at(vector === "other-model" ? 0 : vector), model: vector === "other-model" ? "some-other-model" : WORKERS_EMBEDDING_MODEL,
      metadata: { source: "observation", entity: "Mara", content },
    }]);
  }
  return id;
}

const search = (extra: Record<string, unknown> = {}, query = "the quartz lantern"): Promise<string> =>
  handleMindSearch(t.env, { query, n_results: 10, ...extra });

/** Neither retired row appears anywhere in the answer by default; both do with include_expired. */
async function bothWays(query?: string): Promise<void> {
  const by = await search({}, query);
  for (const token of ["SUPERSEDED", "EXPIRED"]) assert.ok(!by.includes(token), `${token} is left out by default:\n${by}`);
  const asked = await search({ include_expired: true }, query);
  for (const token of ["SUPERSEDED", "EXPIRED"]) assert.ok(asked.includes(token), `${token} is shown with include_expired:\n${asked}`);
}

test("the meaning lane: a superseded and an expired observation found by their vector are left out", async () => {
  await obs("LIVEONE a plain note", "live", 5);
  await obs("SUPERSEDED a note about nothing in particular", "superseded", 2);
  await obs("EXPIRED another note about nothing in particular", "expired", 3);
  await bothWays();
});

test("the word lane (any): rows found only by their words, with a vector of another model, are left out", async () => {
  await obs("LIVEONE the quartz lantern hangs in the hall", "live", "other-model");
  await obs("SUPERSEDED the quartz lantern hangs in the shed", "superseded", "other-model");
  await obs("EXPIRED the quartz lantern hangs in the barn", "expired", "other-model");
  await bothWays();
});

test("the unembedded branch: rows still waiting for a vector are left out", async () => {
  await obs("LIVEONE the quartz lantern hangs in the hall", "live", "none");
  await obs("SUPERSEDED the quartz lantern hangs in the shed", "superseded", "none");
  await obs("EXPIRED the quartz lantern hangs in the barn", "expired", "none");
  await bothWays();
});

test("words only (a mind that keeps its words home): the same rows are left out", async () => {
  await obs("LIVEONE the quartz lantern hangs in the hall", "live", 5);
  await obs("SUPERSEDED the quartz lantern hangs in the shed", "superseded", 2);
  await obs("EXPIRED the quartz lantern hangs in the barn", "expired", 3);
  await t.db.exec(`INSERT INTO mind_settings (key, value) VALUES ('external_embedding', 'false'::jsonb) ON CONFLICT (key) DO UPDATE SET value = 'false'::jsonb`);
  const by = await search();
  assert.ok(by.includes("LIVEONE"));
  assert.ok(!by.includes("SUPERSEDED") && !by.includes("EXPIRED"), by);
  const asked = await search({ include_expired: true });
  assert.ok(asked.includes("SUPERSEDED") && asked.includes("EXPIRED"));
});

test("Closest: neither retired row takes a line of the block", async () => {
  await obs("LIVEONE a plain note", "live", 20);
  await obs("LIVETWO another plain note", "live", 25);
  await obs("SUPERSEDED the nearest of all", "superseded", 0);
  await obs("EXPIRED the second nearest of all", "expired", 1);
  const by = await search();
  assert.ok(by.includes("LIVEONE") && by.includes("LIVETWO"));
  assert.ok(!by.includes("SUPERSEDED") && !by.includes("EXPIRED"), by);
  const asked = await search({ include_expired: true });
  const closest = asked.slice(asked.indexOf("Closest"), asked.indexOf("Memories"));
  assert.ok(closest.includes("SUPERSEDED") && closest.includes("EXPIRED"), closest);
});

test("Connected: a superseded predecessor the mind linked to a live memory is shown, said to be replaced, and never ranked; one that only ran out stays hidden", async () => {
  const live = await obs("LIVEONE the quartz lantern hangs in the hall", "live", 0);
  const linked = await obs("LIVELINKED bought in spring", "live", "none");
  const superseded = await obs("SUPERSEDED was a loan", "superseded", "none");
  const expired = await obs("EXPIRED lit for a week", "expired", "none");
  for (const other of [linked, superseded, expired]) {
    await t.db.query(
      `INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by)
       VALUES ('observations', $1, 'observations', $2, 'history', 'continues', 'confirmed', 'lived', 'self')`, [String(live), String(other)]);
  }
  const by = await search({}, "quartz lantern hangs");
  assert.ok(by.includes("LIVELINKED"), "a live linked memory is still connected");
  assert.ok(by.includes("Connected"), by);
  const connectedBy = by.slice(by.indexOf("Connected"));
  const replacement = await dbOf(t.env).one<{ superseded_by: number }>(`SELECT superseded_by FROM observations WHERE id = $1`, [superseded]);
  assert.match(connectedBy, new RegExp(`SUPERSEDED was a loan"\\ \\(replaced by obs #${replacement!.superseded_by}\\)`), "linked history, labelled as replaced");
  assert.ok(!by.slice(0, by.indexOf("Connected")).includes("SUPERSEDED"), "never among the results or Closest: it is not an answer");
  assert.ok(!by.includes("EXPIRED"), "a line that only ran out stays hidden");
  const asked = await search({ include_expired: true }, "quartz lantern hangs");
  const connected = asked.slice(asked.indexOf("Connected"));
  assert.ok(connected.includes("SUPERSEDED") && connected.includes("EXPIRED"), connected);
  assert.match(connected, /SUPERSEDED was a loan"\ \(replaced by obs #/);
});

test("a superseded row reached any other way (not linked to something shown) stays hidden", async () => {
  await obs("LIVEONE the quartz lantern hangs in the hall", "live", 0);
  await obs("SUPERSEDED the quartz lantern hung in the shed", "superseded", 1);
  const by = await search({}, "quartz lantern hangs");
  assert.ok(by.includes("LIVEONE") && !by.includes("SUPERSEDED"), by);
});

test("nothing current matches but older lines do: one line says so and how to see them", async () => {
  await obs("SUPERSEDED the quartz lantern hung in the shed", "superseded", 0);
  await obs("EXPIRED the quartz lantern hung in the barn", "expired", 1);
  const by = await search({}, "quartz lantern hung");
  assert.ok(by.includes("Nothing current matches; 2 older lines do: include_expired shows them."), by);
  assert.ok(!by.includes("SUPERSEDED") && !by.includes("EXPIRED"), "the older lines themselves stay out");
  assert.ok(!by.includes("**Memories"), "no empty list under it");
  const asked = await search({ include_expired: true }, "quartz lantern hung");
  assert.ok(!asked.includes("Nothing current matches") && asked.includes("SUPERSEDED"));
  // Singular, and a current line makes the line go away.
  await t.db.query(`DELETE FROM observations WHERE content LIKE 'EXPIRED%'`);
  await t.db.query(`DELETE FROM embeddings WHERE content LIKE 'EXPIRED%'`);
  assert.ok((await search({}, "quartz lantern hung")).includes("Nothing current matches; 1 older line does: include_expired shows it."));
  await obs("LIVEONE the quartz lantern hung in the hall", "live", 2);
  assert.ok(!(await search({}, "quartz lantern hung")).includes("Nothing current matches"));
});

test("the plain-text fallback says the same when only older lines match", async () => {
  await obs("SUPERSEDED the quartz lantern hangs in the shed", "superseded", "none");
  const by = await search({}, "lanter");
  assert.ok(by.includes("Nothing current matches; 1 older line does: include_expired shows it."), by);
  assert.ok((await search({}, "zzzzzz")).includes("No results found."), "no match at all is still the plain empty answer");
});

test("a named entity's pull brings in a retired observation only with include_expired", async () => {
  await obs("LIVEONE a plain note", "live", 40);
  await obs("SUPERSEDED a note", "superseded", 0);
  await obs("EXPIRED a note", "expired", 0);
  const without = await pullEntityObservations(t.env, at(0), mara, new Set(), false);
  assert.deepEqual(without.map((m) => (m.metadata as { content: string }).content), ["LIVEONE a plain note"]);
  const withThem = await pullEntityObservations(t.env, at(0), mara, new Set(), true);
  assert.equal(withThem.length, 3);
});

test("the plain-text fallback (nothing found by vector or words) leaves them out too", async () => {
  // No vectors at all, and a query that is only part of a word: the word lane finds nothing, so the text search runs.
  await obs("LIVEONE the quartz lantern hangs in the hall", "live", "none");
  await obs("SUPERSEDED the quartz lantern hangs in the shed", "superseded", "none");
  await obs("EXPIRED the quartz lantern hangs in the barn", "expired", "none");
  const by = await search({}, "lanter");
  assert.ok(by.includes("LIVEONE"), by);
  assert.ok(!by.includes("SUPERSEDED") && !by.includes("EXPIRED"), by);
  const asked = await search({ include_expired: true }, "lanter");
  assert.ok(asked.includes("SUPERSEDED") && asked.includes("EXPIRED"), asked);
});

test("the cue never cues a retired observation", async () => {
  await t.db.exec(`INSERT INTO mind_settings (key, value) VALUES ('cue', 'true'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
  await obs("LIVEONE the quartz lantern hangs in the hall", "live", 30);
  await obs("SUPERSEDED the quartz lantern hangs in the shed", "superseded", 0);
  await obs("EXPIRED the quartz lantern hangs in the barn", "expired", 1);
  const answer = await cueFor(t.env, { message: "where does the quartz lantern hang these days", session: "retired" });
  assert.equal(answer.reason, "cued");
  const said = answer.lines.map((l) => l.text).join("\n");
  assert.ok(said.includes("LIVEONE"));
  assert.ok(!said.includes("SUPERSEDED") && !said.includes("EXPIRED"), said);
});
