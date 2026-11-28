/**
 * The Meaning projection on the placeholder world (scripts/demo): Wren's memories sit in five themes by
 * construction (scripts/demo/embedder.ts places a memory by its entity's theme), so the picture should find
 * those five, leave out the three memories whose vector never arrived, and name each from Wren's own words.
 * No network; the embedder is the fixture's.
 */

import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { runMeaningProjection } from "../src/daemon/meaning";
import { quietly, seedWorld } from "../scripts/demo/seed";
import { WREN } from "../scripts/demo/world";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
before(async () => {
  t = await startTestDb();
  const zone = t.env as unknown as { MIND_TIMEZONE: string; MIND_NAME: string; MIND_PRONOUNS: string };
  zone.MIND_TIMEZONE = WREN.timezone;
  zone.MIND_NAME = WREN.name;
  zone.MIND_PRONOUNS = WREN.pronouns;
  await quietly(() => seedWorld(t.env, WREN, { embedder: "fake", withFlows: true, ticks: 0 }));
});
after(async () => { await t.stop(); });

test("Wren's memories fall into her five themes, the unembedded three are left out, and each theme is named from her words", async () => {
  const result = await runMeaningProjection(t.env, new Date());
  const live = (await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM observations WHERE archived_at IS NULL AND superseded_by IS NULL`)).rows[0].n;
  assert.equal(result.total, live);
  assert.equal(result.unembedded, 3, "the three written while the embedder failed");
  assert.equal(result.placed, live - 3);
  assert.equal(result.themes, 5);

  // Each memory's cluster against the theme of its entity in the world.
  const themeOfEntity = new Map(WREN.entities.map((e) => [e.name, e.theme]));
  const rows = (await t.db.query<{ cluster: number; entity: string }>(
    `SELECT p.cluster, e.name AS entity FROM meaning_points p JOIN observations o ON o.id = p.memory_id JOIN entities e ON e.id = o.entity_id`,
  )).rows;
  assert.equal(rows.length, result.placed);
  const together = new Map<string, Map<number, number>>();
  for (const r of rows) {
    const theme = themeOfEntity.get(r.entity)!;
    if (!together.has(theme)) together.set(theme, new Map());
    together.get(theme)!.set(r.cluster, (together.get(theme)!.get(r.cluster) ?? 0) + 1);
  }
  assert.equal(together.size, 5);
  const home = new Set<number>();
  for (const [theme, byCluster] of together) {
    const [cluster, most] = [...byCluster].sort((a, b) => b[1] - a[1])[0];
    const all = [...byCluster.values()].reduce((s, v) => s + v, 0);
    assert.ok(most / all >= 0.9, `${theme}: ${most} of ${all} in one cluster`);
    home.add(cluster);
  }
  assert.equal(home.size, 5, "five themes, five clusters");

  // Named from her entities and words: every label is one of her own, none is empty or "mixed".
  const labels = (await t.db.query<{ label: string; size: number }>(`SELECT label, size FROM meaning_clusters ORDER BY size DESC`)).rows;
  assert.equal(labels.length, 5);
  const wren = (await t.db.query<{ content: string }>(`SELECT content FROM observations`)).rows.map((r) => r.content.toLowerCase()).join("\n");
  const entities = new Set(WREN.entities.map((e) => e.name.toLowerCase()));
  for (const { label } of labels) {
    assert.ok(label && label !== "mixed memories");
    for (const part of label.split(", ")) assert.ok(entities.has(part.toLowerCase()) || wren.includes(part.toLowerCase()), `"${part}" is not hers`);
  }
});
