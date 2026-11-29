// The mind's own feelings shape its body map and seed its dreams (round 2 plan, phase 4, fix 14; daemon M5, 29 Nov
// 2026). While mood_own_feelings is on, as it is by default, the somatic markers and the dream's emotional seed read
// only what the mind lived (or older rows with no telling on record), as mood and the mood cloud do; the dream's seed
// also leaves out the deep and the replaced. The first test inverts the audit's probe H. Names and memories are invented.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { readSomaticMarkers } from "../src/daemon/somatic";
import { readDreamSeedRows } from "../src/daemon/dream-processing";
import type { Env } from "../src/types";
import { startTestDb, type TestDb } from "./helpers/test-db";

const DAY = 24 * 3_600_000;
let t: TestDb;
const utc = (): Env => ({ ...t.env, MIND_TIMEZONE: "UTC" }) as Env;

before(async () => { t = await startTestDb(); });
after(async () => { await t.stop(); });
beforeEach(async () => {
  await t.db.exec(`TRUNCATE observations, entities, affect RESTART IDENTITY CASCADE`);
  await t.db.exec(`DELETE FROM mind_settings WHERE key = 'mood_own_feelings'`);
});

async function entity(name: string): Promise<number> {
  return (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'person') RETURNING id`, [name])).rows[0].id;
}
async function memory(entityId: number, content: string, emotion: string, extra: Record<string, unknown> = {}): Promise<number> {
  const cols = { entity_id: entityId, content, emotion, weight: "medium", added_at: new Date(Date.now() - 2 * DAY).toISOString(), ...extra };
  const keys = Object.keys(cols);
  return (await t.db.query<{ id: number }>(
    `INSERT INTO observations (${keys.join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
    Object.values(cols))).rows[0].id;
}
const switchOff = () => t.db.exec(`INSERT INTO mind_settings (key, value) VALUES ('mood_own_feelings', 'false')`);

test("probe H: what someone told the mind they felt does not make them sit heavy in the mind", async () => {
  const odile = await entity("Odile");
  // Two memories of what Odile said she felt. The mind's own feeling about it is not recorded.
  await memory(odile, "Odile said the move left her devastated", "grief, heavy", { known_as: "told", told_by_note: "Odile" });
  await memory(odile, "Odile told me she feels hopeless about the flat", "grief, heavy", { known_as: "told", told_by_note: "Odile" });
  assert.equal((await readSomaticMarkers(utc()))?.get(odile), undefined, "no marker from feelings that were hers");

  // Nor from what the mind read; the mind's own two memories of her are a marker.
  await memory(odile, "A letter about the flat, in Odile's hand", "grief", { known_as: "read", provenance_basis: "a letter" });
  assert.equal((await readSomaticMarkers(utc()))?.get(odile), undefined);
  await memory(odile, "Odile brought soup when I was ill", "warm, fond", { known_as: "lived" });
  await memory(odile, "Tea with Odile by the window", "calm");
  const m = (await readSomaticMarkers(utc()))?.get(odile);
  assert.ok(m && m.valence > 0.5 && m.n === 2, `she sits warm, from the mind's own two memories: ${JSON.stringify(m)}`);

  // With the switch off, every feeling counts again, as for mood.
  await switchOff();
  assert.equal((await readSomaticMarkers(utc()))?.get(odile)?.n, 5);
});

test("the dream's seed is the week's own feelings of live memories: never told, read, a gist, the deep or the replaced", async () => {
  const wren = await entity("Wren");
  const told = await memory(wren, "Tova said the storm frightened her", "afraid", { known_as: "told", told_by_note: "Tova", weight: "heavy" });
  await memory(wren, "A story about a flood, read aloud", "afraid", { known_as: "read", provenance_basis: "a book", weight: "heavy" });
  await memory(wren, "The night's gist of the storm week", "afraid", { known_as: "derived", source: "consolidated", weight: "heavy" });
  await memory(wren, "The cellar flooded and I bailed it out", "afraid", { weight: "heavy", archived_at: new Date().toISOString() });
  const now = await memory(wren, "The cellar is dry now", "relieved", { known_as: "lived" });
  await memory(wren, "The cellar is still wet", "worried", { known_as: "lived", weight: "heavy", superseded_by: now });
  await memory(wren, "Watched the rain from the window", "calm");
  const seed = await readDreamSeedRows(utc());
  assert.deepEqual(seed.emotional.map((r) => r.content).sort(), ["The cellar is dry now", "Watched the rain from the window"]);

  // Unresolved: live ones only, as before, and now never a replaced one.
  await t.db.query(`UPDATE observations SET charge = 'active'`);
  assert.deepEqual((await readDreamSeedRows(utc())).unresolved.map((r) => r.content).sort(),
    ["A story about a flood, read aloud", "The cellar is dry now", "The night's gist of the storm week", "Tova said the storm frightened her", "Watched the rain from the window"]);

  // With the switch off, a told feeling seeds the dream again (the deep and the replaced still do not).
  await switchOff();
  const off = (await readDreamSeedRows(utc())).emotional.map((r) => r.content);
  assert.ok(off.includes("Tova said the storm frightened her"), JSON.stringify(off));
  assert.ok(!off.includes("The cellar flooded and I bailed it out") && !off.includes("The cellar is still wet"));
  assert.ok(told > 0);
});
