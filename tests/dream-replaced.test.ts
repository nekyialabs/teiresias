/**
 * A memory that was replaced (superseded, or past its valid_until) is not dreamed: not as a fragment, not as day residue.
 * One corrected in place is dreamed in the words it holds now.
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { processDream } from "../src/daemon/dream-processing";
import { dbOf } from "../src/db";
import { parseFragmentId } from "../src/memory/dreams";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import type { Env } from "../src/types";
import { vectorUpsert } from "../src/vectors";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

function at(degrees: number): number[] {
  const v = Array.from({ length: 768 }, () => 0);
  v[0] = Math.cos((degrees * Math.PI) / 180);
  v[1] = Math.sin((degrees * Math.PI) / 180);
  return v;
}

/** The whole zone is open: what is left out is left out on purpose, not by its score. */
const WIDE = { min: -1, max: 1 };

let t: TestDb;
let restoreEmbedder: () => void;
let pier = 0;
/** What the night asked the embedder for: its seeds are among them. */
let asked: string[] = [];

before(async () => {
  const WORKERS_AI: Env["WORKERS_AI"] = { async run() { return { response: "I carry a lantern along the pier." }; } };
  t = await startTestDb({ WORKERS_AI });
  await allowExternalFlowsForTests(t);
  restoreEmbedder = setEmbedderForTests(async (_env, text) => { asked.push(text); return at(0); });
});
after(async () => {
  restoreEmbedder();
  await t.stop();
});
beforeEach(async () => {
  asked = [];
  await t.db.exec(`TRUNCATE observations, journals, entities, embeddings, dreams, citations RESTART IDENTITY CASCADE`);
  pier = (await dbOf(t.env).one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('The pier', 'place') RETURNING id`))!.id;
});

/** An observation, and its vector at `angle` from every seed. `vectorSays`: the words its vector holds, where they are not its own. */
async function obs(content: string, angle: number, vectorSays = content): Promise<number> {
  const { id } = (await dbOf(t.env).one<{ id: number }>(`INSERT INTO observations (entity_id, content) VALUES ($1, $2) RETURNING id`, [pier, content]))!;
  await vectorUpsert(dbOf(t.env), [{
    id: `obs-${pier}-${id}`, values: at(angle), model: WORKERS_EMBEDDING_MODEL,
    metadata: { source: "observation", entity: "The pier", content: vectorSays },
  }]);
  return id;
}
const supersede = (older: number, newer: number) => t.db.query(`UPDATE observations SET superseded_by = $2, valid_until = now() WHERE id = $1`, [older, newer]);
const expire = (id: number) => t.db.query(`UPDATE observations SET valid_until = now() - interval '1 day' WHERE id = $1`, [id]);

async function dreamt(): Promise<Array<{ table: string; id: number; content: string }>> {
  const outcome = await processDream(t.env, true, WIDE);
  assert.equal(outcome.generated, true, outcome.reason);
  const { fragments } = (await dbOf(t.env).one<{ fragments: string }>(`SELECT fragments FROM dreams`))!;
  return (JSON.parse(fragments) as Array<{ id: string; content: string }>).map((f) => {
    const { table, id } = parseFragmentId(f.id)!;
    return { table, id: Number(id), content: f.content };
  });
}

test("a replaced memory is no fragment, and takes no current one's place in the search", async () => {
  // Ten replaced, each nearer every seed than the three that hold: as many as one seed's search brings back.
  const replaced: number[] = [];
  for (let i = 0; i < 10; i++) replaced.push(await obs(`the kiosk opens at ${i}`, 0));
  const current = [await obs("the kiosk opens at noon", 40), await obs("the pier is long", 40), await obs("gulls on the rail", 40)];
  for (const id of replaced.slice(0, 5)) await supersede(id, current[0]);
  for (const id of replaced.slice(5)) await expire(id);

  assert.deepEqual((await dreamt()).map((f) => f.id).sort((a, b) => a - b), current);
});

test("a memory that rose from the deep today and was replaced since is not in the day's residue", async () => {
  const older = await obs("the ferry left from the north steps", 0);
  const riser = await obs("rain on the ferry glass", 0);
  const newer = await obs("the ferry leaves from the south steps", 0);
  await supersede(older, newer);
  await t.db.query(`UPDATE observations SET archived_at = now() - interval '9 days', last_surfaced_at = now() WHERE id = ANY($1)`, [[older, riser]]);

  const ids = (await dreamt()).map((f) => f.id);
  assert.ok(asked.includes("rain on the ferry glass"), `the other riser alone is the residue: ${asked.join(" | ")}`);
  assert.ok(!asked.some((text) => text.includes("north steps")));
  assert.ok(!ids.includes(older));
  assert.ok(ids.includes(riser), "one that only faded may still be dreamed");
});

test("a memory corrected in place is dreamed as it now reads, whatever its vector still says", async () => {
  await obs("the lamp is green", 0, "the lamp is red");
  const { id } = (await dbOf(t.env).one<{ id: number }>(`INSERT INTO journals (content) VALUES ('we walked home by the canal') RETURNING id`))!;
  await vectorUpsert(dbOf(t.env), [{
    id: `journal-${id}`, values: at(0), model: WORKERS_EMBEDDING_MODEL, metadata: { source: "journal", content: "we walked home by the road" },
  }]);

  assert.deepEqual((await dreamt()).map((f) => f.content).sort(), ["the lamp is green", "we walked home by the canal"]);
});
