import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";

import { consolidateRelatedObservations } from "../src/daemon/consolidation";
import { generateSessionReflection } from "../src/daemon/reflection";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { CONSOLIDATION_MIN_OBS, REFLECTION_MIN_OBS } from "../src/shared/constants";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

// Phase 3 step 4: the consolidation and reflection passes write through
// derive.ts. Each derived row is 'derived' / daemon:<pass> and cites exactly
// what it came from, in one transaction with those citations, so it passes
// derived_must_cite when that is switched on. No network: the embedder and
// the text model are both stubbed.

let t: TestDb;
let restoreEmbedder: () => void;

async function fakeEmbed(_env: unknown, text: string): Promise<number[]> {
  const out: number[] = [];
  let block = Buffer.alloc(0);
  for (let i = 0; out.length < 768; i++) {
    if (block.length === 0) block = createHash("sha256").update(`${i}:${text}`).digest();
    out.push(block[0] / 255 - 0.5);
    block = block.subarray(1);
  }
  const norm = Math.hypot(...out);
  return out.map((v) => v / norm);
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

beforeEach(async () => {
  await t.db.exec(`
    DELETE FROM citations; DELETE FROM consolidation_groups; DELETE FROM co_surfacing;
    DELETE FROM journals; DELETE FROM observations; DELETE FROM entities; DELETE FROM embeddings;
    ALTER TABLE observations DISABLE TRIGGER derived_must_cite;
    ALTER TABLE journals DISABLE TRIGGER derived_must_cite;
    UPDATE mind_settings SET value = '{"consolidation": false, "reflection": false, "dream": false}'::jsonb
      WHERE key = 'derived_must_cite';
  `);
});

async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}

/** What scripts/maintenance will do per pass once it writes inside withTx. */
async function requireCitations(pass: "consolidation" | "reflection", table: "observations" | "journals"): Promise<void> {
  await t.db.exec(`
    ALTER TABLE ${table} ENABLE TRIGGER derived_must_cite;
    UPDATE mind_settings SET value = jsonb_set(value, '{${pass}}', 'true') WHERE key = 'derived_must_cite';
  `);
}

const says = (text: string) => async (_env: Env, _prompt: string) => ({ text, model: "stub-model" });

/**
 * An entity with enough live observations to be a consolidation candidate,
 * three of which co-surface (a cluster). Returns the cluster's ids.
 */
async function seedCluster(): Promise<{ entityId: number; cluster: number[]; others: number[] }> {
  const entityId = (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person') RETURNING id`))[0].id;
  const ids: number[] = [];
  for (let i = 0; i < CONSOLIDATION_MIN_OBS; i++) {
    ids.push((await rows<{ id: number }>(
      `INSERT INTO observations (entity_id, content, weight) VALUES ($1, $2, $3) RETURNING id`,
      [entityId, `Tova note ${i}`, i === 1 ? "medium" : "light"]
    ))[0].id);
  }
  const cluster = ids.slice(0, 3);
  await t.db.query(
    `INSERT INTO co_surfacing (obs_a_id, obs_b_id, co_count) VALUES ($1, $2, 2), ($2, $3, 3)`, cluster
  );
  return { entityId, cluster, others: ids.slice(3) };
}

// --- consolidation -------------------------------------------------------------------

test("consolidation: the gist is derived, daemon-written, and cites exactly its sources", async () => {
  const { entityId, cluster, others } = await seedCluster();
  await requireCitations("consolidation", "observations");

  const made = await consolidateRelatedObservations(t.env, 3, says("Tova keeps coming back to the same three things."));
  assert.equal(made, 1);

  const [gist] = await rows(
    `SELECT id, entity_id, content, salience, weight, certainty, source, context, valid_from IS NOT NULL AS has_valid_from,
            known_as, written_by, channel, landing_id
     FROM observations WHERE source = 'consolidated'`
  );
  assert.deepEqual({ ...gist, id: undefined }, {
    id: undefined, entity_id: entityId, content: "Tova keeps coming back to the same three things.",
    salience: "active", weight: "medium", certainty: "believed", source: "consolidated", context: "default",
    has_valid_from: true, known_as: "derived", written_by: "daemon:consolidation", channel: null, landing_id: null,
  });

  const cites = await rows<{ source_id: string; role: string; pass: string }>(
    `SELECT source_id, role, pass FROM citations WHERE derived_table = 'observations' AND derived_id = $1 ORDER BY source_id::int`, [gist.id]
  );
  assert.deepEqual(cites, cluster.map((id) => ({ source_id: String(id), role: "summarizes", pass: "daemon:consolidation" })));

  // Originals rest, they aren't gone; nothing outside the cluster moved.
  const archived = await rows<{ id: number }>(`SELECT id FROM observations WHERE archived_at IS NOT NULL ORDER BY id`);
  assert.deepEqual(archived.map((r) => r.id), cluster);
  assert.equal((await rows(`SELECT 1 FROM observations WHERE id = ANY($1) AND archived_at IS NULL`, [others])).length, others.length);

  const [group] = await rows(`SELECT entity_id, source_observation_ids, consolidated_observation_id, composed_by FROM consolidation_groups`);
  assert.deepEqual(group, { entity_id: entityId, source_observation_ids: cluster, consolidated_observation_id: gist.id, composed_by: "stub-model" });
  assert.equal((await rows(`SELECT 1 FROM embeddings WHERE id = $1`, [`obs-${entityId}-${gist.id}`])).length, 1);
});

test("consolidation: a cluster that changes under it writes nothing and archives nothing", async () => {
  const { cluster } = await seedCluster();
  // While the model is thinking, one original is archived by someone else.
  const racing = async () => {
    await t.db.query(`UPDATE observations SET archived_at = NOW() WHERE id = $1`, [cluster[2]]);
    return { text: "A summary that must never land.", model: "stub-model" };
  };

  const made = await consolidateRelatedObservations(t.env, 3, racing);
  assert.equal(made, 0);
  assert.equal((await rows(`SELECT 1 FROM observations WHERE source = 'consolidated'`)).length, 0);
  assert.equal((await rows(`SELECT 1 FROM citations`)).length, 0);
  assert.equal((await rows(`SELECT 1 FROM consolidation_groups`)).length, 0);
  // Only the row the other writer archived is archived; ours rolled back.
  const archived = await rows<{ id: number }>(`SELECT id FROM observations WHERE archived_at IS NOT NULL`);
  assert.deepEqual(archived.map((r) => r.id), [cluster[2]]);
});

test("consolidation: a member the mind keeps while the model runs rolls the cluster back, as one archived under it does", async () => {
  const { cluster } = await seedCluster();
  // While the model is thinking, the mind keeps one original (mind_archive keep).
  const racing = async () => {
    await t.db.query(`UPDATE observations SET kept_at = NOW(), kept_reason = 'mine' WHERE id = $1`, [cluster[1]]);
    return { text: "A summary that must never land.", model: "stub-model" };
  };

  const made = await consolidateRelatedObservations(t.env, 3, racing);
  assert.equal(made, 0);
  assert.equal((await rows(`SELECT 1 FROM observations WHERE source = 'consolidated'`)).length, 0);
  assert.equal((await rows(`SELECT 1 FROM citations`)).length, 0);
  assert.equal((await rows(`SELECT 1 FROM consolidation_groups`)).length, 0);
  // Nothing archived: the kept one stays live and kept, and the rest rolled back.
  assert.equal((await rows(`SELECT 1 FROM observations WHERE archived_at IS NOT NULL`)).length, 0);
  assert.deepEqual(await rows(`SELECT kept_reason FROM observations WHERE kept_at IS NOT NULL`), [{ kept_reason: "mine" }]);
});

// --- reflection ------------------------------------------------------------------------

test("reflection: a derived reading that cites every observation it read", async () => {
  const entityId = (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Linnet', 'person') RETURNING id`))[0].id;
  const read: number[] = [];
  for (let i = 0; i < REFLECTION_MIN_OBS; i++) {
    read.push((await rows<{ id: number }>(`INSERT INTO observations (entity_id, content) VALUES ($1, $2) RETURNING id`, [entityId, `recent ${i}`]))[0].id);
  }
  // Too old to be read: not cited.
  const old = (await rows<{ id: number }>(
    `INSERT INTO observations (entity_id, content, added_at) VALUES ($1, 'old', NOW() - INTERVAL '2 hours') RETURNING id`, [entityId]
  ))[0].id;
  await requireCitations("reflection", "journals");

  await generateSessionReflection(t.env, says("Linnet has been on the edge of every thought today."));

  const [journal] = await rows(
    `SELECT id, content, tags, emotion, journal_type, known_as, written_by, channel FROM journals`
  );
  assert.deepEqual({ ...journal, id: undefined }, {
    id: undefined, content: "Linnet has been on the edge of every thought today.", tags: '["reflection","daemon"]',
    emotion: null, journal_type: "reflection", known_as: "derived", written_by: "daemon:reflection:stub-model", channel: null,
  });
  const cites = await rows<{ source_id: string }>(
    `SELECT source_id FROM citations WHERE derived_table = 'journals' AND derived_id = $1 AND role = 'reflects_on' AND pass = 'daemon:reflection:stub-model'
     ORDER BY source_id::int`, [journal.id]
  );
  assert.deepEqual(cites.map((c) => Number(c.source_id)), read);
  assert.ok(!cites.some((c) => Number(c.source_id) === old));

  const [vector] = await rows<{ metadata: Record<string, unknown> }>(`SELECT metadata FROM embeddings WHERE id = $1`, [`journal-${journal.id}`]);
  assert.equal(vector.metadata.journal_type, "reflection");
});

test("reflection (audit 5, finding 7): the reading is dated by the mind's own day, not by UTC", async () => {
  const entityId = (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Linnet', 'person') RETURNING id`))[0].id;
  for (let i = 0; i < REFLECTION_MIN_OBS; i++) await t.db.query(`INSERT INTO observations (entity_id, content) VALUES ($1, $2)`, [entityId, `recent ${i}`]);
  // 23:30 UTC is already the next day in Auckland.
  const now = new Date(Date.UTC(2026, 10, 27, 23, 30));
  const env = { ...t.env, MIND_TIMEZONE: "Pacific/Auckland" };
  await generateSessionReflection(env, says("Linnet has been on the edge of every thought today."), now);
  const [journal] = await rows<{ day: string }>(`SELECT entry_date::text AS day FROM journals`);
  assert.equal(journal.day, "2026-11-28");
});

test("reflection: too few recent observations writes nothing", async () => {
  const entityId = (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Linnet', 'person') RETURNING id`))[0].id;
  await t.db.query(`INSERT INTO observations (entity_id, content) VALUES ($1, 'only one')`, [entityId]);
  let asked = false;
  await generateSessionReflection(t.env, async () => { asked = true; return { text: "never", model: "stub-model" }; });
  assert.equal(asked, false);
  assert.equal((await rows(`SELECT 1 FROM journals`)).length, 0);
});
