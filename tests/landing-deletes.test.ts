// A landing in the log is a copy of what the mind was shown, so a delete is a delete there too: deleting a row a
// landing cites deletes the landing, in the same transaction; archiving or superseding does not (the row is there).
// Each test makes the rows it deletes, so none depends on another.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { dbOf } from "../src/db";
import { deleteDream } from "../src/memory/dreams";
import { LANDING_LOG_KEEP, LANDING_TEXT_MAX, purgeLandingsCiting, recordLandingLog } from "../src/memory/landing-log";
import { withTx } from "../src/memory/tx";
import { deleteEntity, deleteObservation } from "../src/shared/surgery";
import { handleMindDelete } from "../src/tools/mind/delete";
import { handleMindGround } from "../src/tools/ritual/ground";
import { handleMindOrient } from "../src/tools/ritual/orient";
import type { Env } from "../src/types";
import { startWorld, type World } from "./helpers/screens-world";
import { failWhen } from "./helpers/spy-db";

let w: World;
before(async () => { w = await startWorld(); });
after(async () => { await w.stop(); });

const q = (sql: string, params: unknown[] = []) => w.base.db.query<any>(sql, params);
const logged = async () => (await q(`SELECT id, tool, cited FROM landing_log ORDER BY id`)).rows as Array<{ id: string; tool: string; cited: string[] }>;
const tools = async () => (await logged()).map((r) => r.tool);

beforeEach(async () => {
  await w.base.db.exec(`DELETE FROM landing_log; DELETE FROM landings; DELETE FROM risen`);
});

/** A memory that a landing will quote: archived, and risen from the deep (so "Since you last landed" shows it). */
async function shownMemory(entityName: string): Promise<{ entityId: number; id: number }> {
  const entityId = Number((await q(`INSERT INTO entities (name, entity_type) VALUES ($1, 'concept') RETURNING id`, [entityName])).rows[0].id);
  const id = Number((await q(`INSERT INTO observations (entity_id, content, archived_at) VALUES ($1, $2, now()) RETURNING id`, [entityId, `A thing about ${entityName}.`])).rows[0].id);
  await q(`INSERT INTO risen (source_type, source_id, score) VALUES ('observation', $1, 0.8)`, [id]);
  return { entityId, id };
}

/** Land an orient and a ground: the two rows in the log. */
async function land(): Promise<void> {
  await handleMindOrient(w.env, {});
  await handleMindGround(w.env);
  assert.deepEqual(await tools(), ["ritual_orient", "ritual_ground"]);
}

test("a landing cites the rows its text names: the journal, the happening, the threads, the riser, the dream", async () => {
  const m = await shownMemory("Cited thing");
  await land();
  const [orient, ground] = await logged();
  const first = async (sql: string) => Number(((await q(sql)).rows[0] as { id: string }).id);
  const journal = await first(`SELECT id FROM journals WHERE journal_type = 'entry'`);
  const event = await first(`SELECT id FROM events`);
  const dream = await first(`SELECT id FROM dreams ORDER BY id DESC LIMIT 1`);
  assert.ok(orient.cited.includes(`journals:${journal}`), orient.cited.join());
  assert.ok(orient.cited.includes(`events:${event}`));
  assert.ok(orient.cited.includes(`observations:${m.id}`), "the riser the text quotes");
  assert.ok(orient.cited.includes(`dreams:${dream}`));
  for (const id of ["thr-ines", "thr-liner", "thr-old", "thr-done"]) assert.ok(ground.cited.includes(`threads:${id}`), id);
  assert.ok(ground.cited.includes(`journals:${journal}`));
  assert.ok(ground.cited.includes(`events:${event}`));
  assert.ok(!orient.cited.some((c) => c.startsWith("threads:")), "an orient shows no thread");
});

test("deleting a thread a grounding showed deletes that grounding, and no other landing", async () => {
  await q(`INSERT INTO threads (id, thread_type, content) VALUES ('thr-temp', 'task', 'A thread to delete')`);
  await land();
  assert.match(await handleMindDelete(w.env, { thread_id: "thr-temp" }), /thr-temp/);
  assert.deepEqual(await tools(), ["ritual_orient"]);
});

test("deleting a memory an orient showed deletes that orient (mind_delete), and the grounding stays", async () => {
  const m = await shownMemory("Memory to delete");
  await land();
  assert.doesNotMatch(await handleMindDelete(w.env, { observation_id: m.id }), /not found/i);
  assert.deepEqual(await tools(), ["ritual_ground"]);
});

test("deleting a journal both showed deletes both", async () => {
  const id = Number((await q(`INSERT INTO journals (entry_date, content, created_at) VALUES ('today', 'A journal to delete.', now()) RETURNING id`)).rows[0].id);
  await land();
  assert.ok((await logged()).every((r) => r.cited.includes(`journals:${id}`)));
  await handleMindDelete(w.env, { journal_id: id });
  assert.deepEqual(await tools(), []);
});

test("deleting an entity deletes the landings that showed any of its memories; deleting a memory no landing showed deletes none", async () => {
  const m = await shownMemory("Entity to delete");
  await land();
  await deleteObservation(w.env, w.ids.m7, "http:test");
  assert.equal((await logged()).length, 2, "m7 was not shown at these landings");
  await deleteEntity(w.env, { entityId: m.entityId, actor: "self" });
  assert.deepEqual(await tools(), ["ritual_ground"]);
});

test("a dream that is discarded takes the landing that quoted it", async () => {
  const id = Number((await q(`INSERT INTO dreams (dream_date, content, known_as, created_at) VALUES ($1, 'A dream to discard.', 'derived', now() + interval '1 minute') RETURNING id`, [w.dreamDate])).rows[0].id);
  await land();
  assert.ok((await logged())[0].cited.includes(`dreams:${id}`));
  await deleteDream(w.env, id);
  assert.deepEqual(await tools(), ["ritual_ground"]);
});

test("archiving or superseding a shown memory does not purge: it still exists", async () => {
  const m = await shownMemory("Memory to keep");
  await land();
  await q(`UPDATE observations SET archived_at = now() WHERE id = $1`, [w.ids.m5]);
  await q(`UPDATE observations SET superseded_by = $2 WHERE id = $1`, [m.id, w.ids.m1]);
  assert.deepEqual(await tools(), ["ritual_orient", "ritual_ground"]);
});

test("the purge is the delete's own: if the delete is rolled back, the landings stay", async () => {
  await land();
  await assert.rejects(withTx(w.env, async (tx) => {
    assert.equal(await purgeLandingsCiting(tx, [{ table: "threads", id: "thr-old" }]), 1);
    throw new Error("the delete failed after the purge");
  }), /failed after/);
  assert.deepEqual(await tools(), ["ritual_orient", "ritual_ground"]);
  assert.equal(await purgeLandingsCiting(dbOf(w.env), []), 0);
});

test("a text over the cap is kept cut, with the whole length and a flag; the id is returned even if the prune fails", async () => {
  const text = "x".repeat(LANDING_TEXT_MAX + 1000);
  const id = await recordLandingLog(w.env, { tool: "ritual_ground", client: null, text, sections: [], notShown: [] });
  assert.ok(id);
  const row = (await q(`SELECT chars, truncated, length(text) AS stored FROM landing_log WHERE id = $1`, [id])).rows[0] as { chars: string; truncated: boolean; stored: string };
  assert.deepEqual({ chars: Number(row.chars), truncated: row.truncated, stored: Number(row.stored) }, { chars: LANDING_TEXT_MAX + 1000, truncated: true, stored: LANDING_TEXT_MAX });
  const view = (await w.get(`/api/admin/pride/mind/${w.slug.toLowerCase()}/landing?id=${id}`)).body.entry;
  assert.equal(view.truncated, true);
  assert.equal(view.chars, LANDING_TEXT_MAX + 1000);

  const realError = console.error;
  const said: string[] = [];
  console.error = (...a: unknown[]) => void said.push(a.map(String).join(" "));
  try {
    const broken = { ...w.env, DB_OVERRIDE: failWhen(dbOf(w.env), /DELETE FROM landing_log/, () => Object.assign(new Error("boom"), { code: "57014" }), { later: true }) } as unknown as Env;
    const kept = await recordLandingLog(broken, { tool: "ritual_ground", client: null, text: "short", sections: [], notShown: [] });
    assert.ok(kept, "the row was kept, so its id is returned");
    assert.ok(said.some((l) => /was not pruned \(57014\)/.test(l)), said.join("\n"));
  } finally {
    console.error = realError;
  }
  assert.ok((await logged()).length <= LANDING_LOG_KEEP + 1);
});
