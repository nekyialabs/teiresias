/**
 * The cue's dry run lists, for each candidate, the things it is linked to (memory_entities, 0011): entity, role and weight, strongest
 * first, declined links left out. Display only: the order and the verdicts are what they were with no links.
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { dbOf } from "../src/db";
import { appHandlers, fetchWith } from "../src/index";
import { forgetCueCounts } from "../src/shared/cue";
import { cueTalliesSettled } from "../src/shared/cue-days";
import { forgetAllSeen } from "../src/shared/cue-seen";
import { workersProvider } from "../src/shared/embedding-providers";
import { getEmbeddings, setEmbeddingProvidersForTests } from "../src/shared/mind-helpers";
import { observationVectorItem, observationVectorText } from "../src/shared/observation-vector";
import { journalVectorItem } from "../src/memory/journals";
import { vectorUpsert } from "../src/vectors";
import type { Env } from "../src/types";
import { startTestDb, type TestDb } from "./helpers/test-db";

const KEY = "memory-entities-cue-key";
const DIM = 768;
const ASK = "what did Mara say about the garden shed back then";

let t: TestDb;
let env: Env;
let mara = 0;
let restore: () => void = () => undefined;

const axis = (k: number): number[] => { const v = new Array<number>(DIM).fill(0); v[k % DIM] = 1; return v; };
function fakeVector(text: string, task: string): number[] {
  if (task === "query") return axis(0);
  const m = /\[c=([0-9.]+)\]/.exec(text);
  const k = 1 + (text.length % (DIM - 1));
  if (!m) return axis(k);
  const c = Number(m[1]);
  const v = axis(k).map((x) => x * Math.sqrt(1 - c * c));
  v[0] = c;
  return v;
}

before(async () => {
  t = await startTestDb();
  env = { ...t.env, MIND_API_KEY: KEY } as unknown as Env;
  mara = (await dbOf(env).one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Mara', 'person') RETURNING id`))!.id;
});
after(async () => { restore(); await t.stop(); });

beforeEach(async () => {
  forgetAllSeen();
  forgetCueCounts();
  await cueTalliesSettled();
  await t.db.exec(`DELETE FROM memory_entities; DELETE FROM entities WHERE name <> 'Mara'; DELETE FROM embeddings; DELETE FROM observations; DELETE FROM journals; DELETE FROM mind_settings WHERE key IN ('cue', 'external_embedding', 'links')`);
  for (const key of ["cue", "external_embedding", "links"]) {
    await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ($1, 'true'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key]);
  }
  restore();
  restore = setEmbeddingProvidersForTests({
    workers: { model: workersProvider.model, async embed(_e, texts, task) { return texts.map((x) => fakeVector(x, task)); } },
  });
});

async function remember(content: string): Promise<{ id: number; vectorId: string }> {
  const row = await dbOf(env).one<{ id: number; added_at: string }>(
    `INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1, $2, 'medium', now() - interval '3 days') RETURNING id, added_at`, [mara, content]);
  const [vector] = await getEmbeddings(env, [observationVectorText({ entityName: "Mara", content })]);
  await vectorUpsert(dbOf(env), [observationVectorItem({
    entityId: mara, observationId: row!.id, entityName: "Mara", content, context: "default", weight: "medium", certainty: "believed",
    source: "conversation", addedAt: new Date(row!.added_at).toISOString(),
  }, vector)]);
  return { id: row!.id, vectorId: `obs-${mara}-${row!.id}` };
}

async function journal(content: string): Promise<{ id: number; vectorId: string }> {
  const row = await dbOf(env).one<{ id: number }>(
    `INSERT INTO journals (entry_date, content, created_at) VALUES ('2026-10-04', $1, now() - interval '5 days') RETURNING id`, [content]);
  const [vector] = await getEmbeddings(env, [content]);
  await vectorUpsert(dbOf(env), [journalVectorItem({ id: row!.id, entry: content, entryDate: "2026-10-04", addedAt: new Date().toISOString() }, vector)]);
  return { id: row!.id, vectorId: `journal-${row!.id}` };
}

interface DryBody { would_show: string[]; candidates: Array<{ id: string; verdict: string; rank: number | null; about: Array<{ entity: string; role: string; weight: number }> }> }
async function dry(): Promise<DryBody> {
  const response = await fetchWith(new Request("http://localhost/api/cue", {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${KEY}` }, body: JSON.stringify({ message: ASK, dry: true }),
  }), env, appHandlers);
  assert.equal(response.status, 200);
  return await response.json() as DryBody;
}

test("each dry-run candidate lists the things it is linked to, strongest first, declined left out", async () => {
  const shed = (await dbOf(env).one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Garden shed', 'place') RETURNING id`))!.id;
  const kettle = (await dbOf(env).one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Kettle', 'concept') RETURNING id`))!.id;
  const o = await remember("Mara said the garden shed leaks in the spring. [c=0.9]");
  const j = await journal("A journal of the garden shed and the old kettle, long ago. [c=0.8]");
  const plain = await remember("Mara said something about the garden shed too. [c=0.85]");
  const put = (table: string, id: number, entity: number, role: string, weight: number, status = "confirmed") => t.db.query(
    `INSERT INTO memory_entities (mem_table, mem_id, entity_id, role, weight, status, written_by) VALUES ($1, $2, $3, $4, $5, $6, 'self')`,
    [table, String(id), entity, role, weight, status]);
  await put("observations", o.id, shed, "about", 1);
  await put("observations", o.id, kettle, "mentions", 0.3);
  await put("journals", j.id, kettle, "about", 0.6);
  await put("journals", j.id, shed, "mentions", 0.4);
  await put("journals", j.id, mara, "about", 0.9, "declined");

  const body = await dry();
  const by = Object.fromEntries(body.candidates.map((c) => [c.id, c]));
  assert.deepEqual(by[o.vectorId].about, [{ entity: "Garden shed", role: "about", weight: 1 }, { entity: "Kettle", role: "mentions", weight: 0.3 }]);
  assert.deepEqual(by[j.vectorId].about.map((a) => [a.entity, a.role]), [["Kettle", "about"], ["Garden shed", "mentions"]], "journals too; the declined one is not there");
  assert.deepEqual(by[plain.vectorId].about, [], "a candidate with no links lists none");
  assert.ok(body.candidates.length >= 3);

  // Display only: the same cast, order and verdicts with the links gone.
  const shape = (b: DryBody) => b.candidates.map((c) => [c.id, c.rank, c.verdict]);
  const withLinks = shape(body);
  await t.db.query(`DELETE FROM memory_entities`);
  assert.deepEqual(shape(await dry()), withLinks);
});

test("with the links switch off the dry run lists no about, though the rows are there; on, it does", async () => {
  const shed = (await dbOf(env).one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Garden shed', 'place') RETURNING id`))!.id;
  const o = await remember("Mara said the garden shed leaks in the spring. [c=0.9]");
  await t.db.query(`INSERT INTO memory_entities (mem_table, mem_id, entity_id, written_by) VALUES ('observations', $1, $2, 'self')`, [String(o.id), shed]);
  const on = (await dry()).candidates.find((c) => c.id === o.vectorId)!;
  assert.equal(on.about.length, 1);
  await t.db.query(`UPDATE mind_settings SET value = 'false'::jsonb WHERE key = 'links'`);
  const off = (await dry()).candidates.find((c) => c.id === o.vectorId)!;
  assert.deepEqual(off.about, []);
  assert.equal((await t.db.query(`SELECT 1 FROM memory_entities`)).rows.length, 1, "the row is still there");
});
