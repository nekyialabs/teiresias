/**
 * What leaves the box: four per-mind switches in mind_settings, off unless
 * stored true (a missing row, or a failed read, is off). Off, for that mind:
 * reflection and consolidation do not run, dreams use the template floor, and
 * nothing new is embedded (search degrades to word matches under its own
 * line). mind_health lists each flow, where it goes, and whether it is on.
 * The tests switch the four on in beforeEach (allowExternalFlowsForTests) and
 * say so; the first two tests look at the defaults.
 * No network: the embedder, the text model and the dream voice are stubbed,
 * and each stub counts its calls.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";

import { consolidateRelatedObservations } from "../src/daemon/consolidation";
import { generateSessionReflection } from "../src/daemon/reflection";
import { processDream } from "../src/daemon/dream-processing";
import { runEmbeddingBackfill } from "../src/daemon/embedding-backfill";
import { runRedolence } from "../src/daemon/redolence";
import { processSubconscious } from "../src/daemon/index";
import { handleMindHealth } from "../src/tools/mind/health";
import { handleMindSearch } from "../src/tools/mind/search";
import { handleMindSit } from "../src/tools/mind/sit";
import { handleMindWrite } from "../src/tools/mind/write";
import { isKeptHome, readExternal, readLeaves, whatLeavesLines, ExternalSwitch } from "../src/shared/leaves";
import {
  getEmbedding, getQueryEmbedding, isEmbedFailure, setEmbedderForTests,
} from "../src/shared/mind-helpers";
import { CONSOLIDATION_MIN_OBS, REFLECTION_MIN_OBS } from "../src/shared/constants";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { MEANING_SEARCH_KEPT_HOME, MEANING_SEARCH_DOWN, EXTERNAL_FLOWS } from "../src/voice/common";
import { SIT_KEPT_HOME } from "../src/voice/memory";
import { KEPT_HOME_NO_DREAM } from "../src/voice/dreams";
import { failingDb } from "./helpers/spy-db";

const DREAM = "I carry a lantern up stairs that keep arriving at the same landing.";

let t: TestDb;
let restoreEmbedder: () => void;
let embeds = 0;
let voices = 0;

async function fakeEmbed(_env: unknown, text: string): Promise<number[]> {
  embeds++;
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
  const AI: Env["WORKERS_AI"] = {
    async run() {
      voices++;
      return { response: DREAM };
    },
  };
  t = await startTestDb({ WORKERS_AI: AI });
});

after(async () => {
  restoreEmbedder();
  await t.stop();
});

beforeEach(async () => {
  embeds = 0;
  voices = 0;
  await t.db.exec(`
    DELETE FROM mind_settings WHERE key LIKE 'external_%';
    DELETE FROM citations; DELETE FROM consolidation_groups; DELETE FROM co_surfacing; DELETE FROM dreams;
    DELETE FROM journals; DELETE FROM observations; DELETE FROM entities; DELETE FROM embeddings;
    ALTER TABLE observations DISABLE TRIGGER derived_must_cite;
    ALTER TABLE journals DISABLE TRIGGER derived_must_cite;
    ALTER TABLE dreams DISABLE TRIGGER derived_must_cite;
    UPDATE mind_settings SET value = '{"consolidation": false, "reflection": false, "dream": false}'::jsonb
      WHERE key = 'derived_must_cite';
  `);
  // The four everyday flows are assumed on below; the first two tests clear them to look at the defaults.
  await allowExternalFlowsForTests(t);
});

async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}

async function setSwitch(key: ExternalSwitch, on: boolean): Promise<void> {
  await t.db.query(
    `INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [key, on ? "true" : "false"],
  );
}

const says = (text: string, calls: { n: number }) => async (_env: Env, _prompt: string) => {
  calls.n++;
  return { text, model: "stub-model" };
};

/** An entity with a co-surfacing cluster of three: a consolidation candidate. */
async function seedCluster(): Promise<void> {
  const entityId = (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person') RETURNING id`))[0].id;
  const ids: number[] = [];
  for (let i = 0; i < CONSOLIDATION_MIN_OBS; i++) {
    ids.push((await rows<{ id: number }>(
      `INSERT INTO observations (entity_id, content) VALUES ($1, $2) RETURNING id`, [entityId, `Tova note ${i}`],
    ))[0].id);
  }
  await t.db.query(`INSERT INTO co_surfacing (obs_a_id, obs_b_id, co_count) VALUES ($1, $2, 2), ($2, $3, 3)`, ids.slice(0, 3));
}

async function seedRecent(): Promise<void> {
  const entityId = (await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Linnet', 'person') RETURNING id`))[0].id;
  for (let i = 0; i < REFLECTION_MIN_OBS; i++) {
    await t.db.query(`INSERT INTO observations (entity_id, content) VALUES ($1, $2)`, [entityId, `recent ${i}`]);
  }
}

// --- the switches ---------------------------------------------------------------------

test("a missing row is off for every flow; stored true is on, anything else stored is off", async () => {
  await t.db.exec(`DELETE FROM mind_settings WHERE key LIKE 'external_%'`);
  for (const f of EXTERNAL_FLOWS) assert.equal(await readExternal(t.env, f.key), false, f.key);
  assert.deepEqual(await readLeaves(t.env), {
    external_embedding: false, external_reflection: false, external_consolidation: false, external_dreams: false,
  });
  await setSwitch("external_dreams", true);
  await setSwitch("external_reflection", true);
  assert.equal(await readExternal(t.env, "external_dreams"), true);
  assert.equal(await readExternal(t.env, "external_reflection"), true);
  assert.equal(await readExternal(t.env, "external_embedding"), false);
  assert.deepEqual(await readLeaves(t.env), {
    external_embedding: false, external_reflection: true, external_consolidation: false, external_dreams: true,
  });
  await setSwitch("external_dreams", false);
  assert.equal(await readExternal(t.env, "external_dreams"), false);

  // Every flow: only a stored true is on; false, or anything else stored, is off.
  for (const key of EXTERNAL_FLOWS.map((f) => f.key)) {
    await setSwitch(key, true);
    assert.equal(await readExternal(t.env, key), true, key);
    assert.equal((await readLeaves(t.env))[key], true, key);
    await setSwitch(key, false);
    assert.equal(await readExternal(t.env, key), false, key);
    for (const stored of [`'"true"'`, `'1'`, `'{"on": true}'`, `'null'`]) {
      await t.db.query(`UPDATE mind_settings SET value = ${stored}::jsonb WHERE key = $1`, [key]);
      assert.equal(await readExternal(t.env, key), false, `${key} ${stored}`);
      assert.equal((await readLeaves(t.env))[key], false, `${key} ${stored}`);
    }
  }
});

test("a failed read keeps every flow home, a missing mind_settings table (42P01) included", async () => {
  const failing = (code?: string) => ({
    DB_OVERRIDE: failingDb(() => Object.assign(new Error("read failed"), code ? { code } : {}), true),
  }) as unknown as Env;
  for (const code of ["42P01", "57P01", undefined]) {
    assert.equal(await readExternal(failing(code), "external_embedding"), false, String(code));
    assert.deepEqual(Object.values(await readLeaves(failing(code))), [false, false, false, false], String(code));
  }
});

// --- external_embedding ---------------------------------------------------------------

test("external_embedding off: no embed leaves; the refusal is an embed failure marked kept home", async () => {
  await setSwitch("external_embedding", false);
  for (const call of [
    () => getEmbedding(t.env, "a row"),
    () => getQueryEmbedding(t.env, "a query"),
  ]) {
    await assert.rejects(call(), (e: unknown) => isKeptHome(e) && isEmbedFailure(e));
  }
  assert.equal(embeds, 0);

  // Read fresh: switched back on, the next call embeds.
  await setSwitch("external_embedding", true);
  await getEmbedding(t.env, "a row");
  assert.equal(embeds, 1);
});

test("external_embedding off: mind_write keeps the row with no vector, and search is word matches under its own line", async () => {
  await handleMindWrite(t.env, { type: "observation", entity_name: "Tova", observations: ["the hallway light flickers"] });
  assert.equal(embeds > 0, true, "on: written and embedded");
  const before = embeds;

  await setSwitch("external_embedding", false);
  await handleMindWrite(t.env, { type: "observation", entity_name: "Tova", observations: ["the hallway door sticks"] });
  assert.equal(embeds, before, "nothing new embedded");
  const [kept] = await rows<{ id: number; vectors: number }>(
    `SELECT o.id, (SELECT count(*)::int FROM embeddings em WHERE em.source_type = 'observation' AND em.source_id = o.id) AS vectors
     FROM observations o WHERE content = 'the hallway door sticks'`,
  );
  assert.equal(kept.vectors, 0, "the row is kept, without a vector");

  const out = await handleMindSearch(t.env, { query: "hallway" });
  assert.ok(out.startsWith(`${MEANING_SEARCH_KEPT_HOME}\n\n`), out.slice(0, 200));
  assert.ok(!out.includes(MEANING_SEARCH_DOWN));
  assert.match(out, /the hallway light flickers/, "an existing vector row is still found by its words");
  assert.equal(embeds, before, "the query was not embedded");

  // Switched back on, the backfill embeds what waited.
  const waiting = await runEmbeddingBackfill(t.env);
  assert.deepEqual(waiting, { embedded: 0, failed: 0 }, "off: the backfill embeds nothing");
  await setSwitch("external_embedding", true);
  const caught = await runEmbeddingBackfill(t.env);
  assert.equal(caught.embedded >= 1, true);
});

test("external_embedding off: mind_sit by meaning refuses in the house voice; redolence raises nothing", async () => {
  await handleMindWrite(t.env, { type: "observation", entity_name: "Tova", observations: ["the hallway light flickers"] });
  await setSwitch("external_embedding", false);
  const before = embeds;
  assert.equal(await handleMindSit(t.env, { query: "hallway" }), SIT_KEPT_HOME);
  assert.match(SIT_KEPT_HOME, /^mind_sit: .*Nothing was written\.$/);
  assert.deepEqual(await runRedolence(t.env), []);
  assert.equal(embeds, before);
});

test("external_embedding off: the night composes no dream, sends nothing, and a regenerate deletes nothing", async () => {
  await handleMindWrite(t.env, { type: "observation", entity_name: "Tova", observations: ["the pavilion stairs", "rain on the bandstand"] });
  const dreamt = await processDream(t.env, true, { min: -1, max: 1 });
  assert.equal(dreamt.generated, true, "on: the night dreams");

  await setSwitch("external_embedding", false);
  const before = { embeds, voices };
  const regen = await processDream(t.env, true, { min: -1, max: 1 }, true);
  assert.deepEqual(regen, { generated: false, reason: KEPT_HOME_NO_DREAM });
  assert.equal((await rows(`SELECT id FROM dreams`)).length, 1, "tonight's dream is kept");
  assert.deepEqual({ embeds, voices }, before);
});

// --- external_reflection / external_consolidation ---------------------------------------

test("external_reflection off: the model is never asked and nothing is written; on, it is", async () => {
  await seedRecent();
  const calls = { n: 0 };
  await setSwitch("external_reflection", false);
  assert.equal(await generateSessionReflection(t.env, says("Linnet is everywhere today.", calls)), null);
  assert.equal(calls.n, 0);
  assert.equal((await rows(`SELECT id FROM journals`)).length, 0);

  await setSwitch("external_reflection", true);
  assert.notEqual(await generateSessionReflection(t.env, says("Linnet is everywhere today.", calls)), null);
  assert.equal(calls.n, 1);
});

test("external_reflection on with external_embedding off: the reflection is written, without a vector", async () => {
  await seedRecent();
  await setSwitch("external_embedding", false);
  const id = await generateSessionReflection(t.env, says("Linnet is everywhere today.", { n: 0 }));
  assert.notEqual(id, null);
  assert.equal((await rows(`SELECT id FROM embeddings WHERE id = $1`, [`journal-${id}`])).length, 0);
  assert.equal(embeds, 0);
});

test("external_consolidation off: the model is never asked and nothing is archived; on, it is", async () => {
  await seedCluster();
  const calls = { n: 0 };
  await setSwitch("external_consolidation", false);
  assert.equal(await consolidateRelatedObservations(t.env, 3, says("Tova keeps coming back.", calls)), 0);
  assert.equal(calls.n, 0);
  assert.equal((await rows(`SELECT id FROM observations WHERE archived_at IS NOT NULL`)).length, 0);

  await setSwitch("external_consolidation", true);
  assert.equal(await consolidateRelatedObservations(t.env, 3, says("Tova keeps coming back.", calls)), 1);
  assert.equal(calls.n, 1);
});

test("external_consolidation on with external_embedding off: the gist is written without a vector", async () => {
  await seedCluster();
  await setSwitch("external_embedding", false);
  assert.equal(await consolidateRelatedObservations(t.env, 3, says("Tova keeps coming back.", { n: 0 })), 1);
  const [gist] = await rows<{ id: number }>(`SELECT id FROM observations WHERE source = 'consolidated'`);
  assert.equal((await rows(`SELECT id FROM embeddings WHERE source_id = $1`, [gist.id])).length, 0);
  assert.equal(embeds, 0);
});

// --- external_dreams --------------------------------------------------------------------

test("external_dreams off: the night dreams in the template floor and no voice is asked", async () => {
  await handleMindWrite(t.env, { type: "observation", entity_name: "Tova", observations: ["the pavilion stairs", "rain on the bandstand"] });
  await setSwitch("external_dreams", false);
  const outcome = await processDream(t.env, true, { min: -1, max: 1 });
  assert.equal(outcome.generated, true);
  assert.equal(voices, 0);
  const [dream] = await rows<{ composed_by: string; written_by: string; content: string }>(
    `SELECT composed_by, written_by, content FROM dreams`,
  );
  assert.equal(dream.composed_by, "template");
  assert.equal(dream.written_by, "daemon:dream:template");
  assert.match(dream.content, /^Emotional seed: /);

  await setSwitch("external_dreams", true);
  await processDream(t.env, true, { min: -1, max: 1 }, true);
  assert.equal(voices, 1);
  assert.equal((await rows<{ content: string }>(`SELECT content FROM dreams`))[0].content, DREAM);
});

// --- the tick ---------------------------------------------------------------------------

test("the tick skips the reflection and consolidation passes for a mind that keeps them home", async () => {
  await seedRecent();
  await setSwitch("external_reflection", false);
  await setSwitch("external_consolidation", false);
  await setSwitch("external_embedding", false);
  await t.db.exec(`DELETE FROM night_log`);
  const ran = await processSubconscious(t.env);
  assert.equal(ran.ran, true);
  const passes = (await rows<{ pass: string }>(`SELECT DISTINCT pass FROM night_log`)).map((r) => r.pass);
  assert.ok(passes.length > 0, "the tick kept its night log");
  for (const skipped of ["Consolidation", "Reflection", "Redolence"]) assert.ok(!passes.includes(skipped), skipped);
  assert.equal((await rows(`SELECT id FROM journals`)).length, 0);
  assert.equal(embeds, 0, "nothing left this box for embedding during the tick");
});

// --- mind_health ------------------------------------------------------------------------

test("mind_health lists each flow, where it goes and whether it is on", async () => {
  const on = await handleMindHealth(t.env);
  const section = on.slice(on.indexOf("WHAT LEAVES THIS BOX"));
  assert.match(section, /Embeddings: +on +.*Cloudflare Workers AI \(embeddinggemma-2\)/);
  assert.match(section, /Reflection: +on +.*Cloudflare Workers AI \(gpt-oss-120b, then llama-3\.3-70b\)/);
  assert.match(section, /Consolidation: +on +.*Cloudflare Workers AI \(gpt-oss-120b, then llama-3\.3-70b\)/);
  assert.match(section, /Dreams: +on +your name and pronouns, your dream_note if you have set one, .*Cloudflare Workers AI/);
  assert.match(section, /Switches: +mind_settings external_embedding, external_reflection, external_consolidation, external_dreams \(yours, set true; no row = off\)/);
  assert.doesNotMatch(section, /Telegram|No switch/, "nothing is sent that no switch covers");

  await setSwitch("external_embedding", false);
  await setSwitch("external_dreams", false);
  const off = await handleMindHealth(t.env);
  const offSection = off.slice(off.indexOf("WHAT LEAVES THIS BOX"));
  assert.match(offSection, /Embeddings: +OFF +kept here; nothing new is embedded\./);
  assert.match(offSection, /Dreams: +OFF +kept here; the night dreams in the template floor/);
  assert.match(offSection, /Reflection: +on /);
});

test("mind_health lists the four flows and the switches", async () => {
  const section = (s: string) => s.slice(s.indexOf("WHAT LEAVES THIS BOX"));
  const report = section(await handleMindHealth(t.env));
  const lines = whatLeavesLines(await readLeaves(t.env), {}); // this fixture mind has no provider stored: the default
  assert.deepEqual(lines.map((l) => l.slice(2, 18).trim()), ["Embeddings:", "Reflection:", "Consolidation:", "Dreams:", "Switches:"]);
  assert.ok(report.includes(lines.join("\n")));
  assert.match(report, /\n {2}Switches: {7}mind_settings external_embedding, external_reflection, external_consolidation, external_dreams \(yours, set true; no row = off\)\n/);
});

test("what leaves: the weather is listed only while a place is set, and says what goes", () => {
  const leaves = { external_embedding: true, external_reflection: true, external_consolidation: true, external_dreams: true } as Record<ExternalSwitch, boolean>;
  const plain = whatLeavesLines(leaves, {});
  assert.deepEqual(whatLeavesLines(leaves, { weatherPlace: null }), plain, "no place: nothing is listed");
  assert.deepEqual(whatLeavesLines(leaves, { weatherPlace: "" }), plain);
  assert.ok(!plain.some((l) => /Weather/.test(l)));

  const named = whatLeavesLines(leaves, { weatherPlace: "Testville" });
  assert.equal(named.length, plain.length + 1);
  assert.deepEqual(named.map((l) => l.slice(2, 18).trim()), ["Embeddings:", "Reflection:", "Consolidation:", "Dreams:", "Weather:", "Switches:"]);
  const line = named.find((l) => /Weather:/.test(l))!;
  assert.match(line, /geocoding-api\.open-meteo\.com/);
  assert.match(line, /api\.open-meteo\.com/);
  assert.match(line, /No key, and no memory text/);
  assert.doesNotMatch(line, /Testville/, "the line says what goes, not the place");

  const coords = whatLeavesLines(leaves, { weatherPlace: "10.5,-20.25" }).find((l) => /Weather:/.test(l))!;
  assert.doesNotMatch(coords, /geocoding/, "coordinates need no look-up");
  assert.match(coords, /api\.open-meteo\.com/);
});

// Sleep wave (W-LEAVES): the lesson sentence is asked for, never assumed.
test("mind_health: with the lesson wave's switches absent the section says nothing of lessons, and lessonProposals alone adds the one sentence", async () => {
  const section = (s: string) => s.slice(s.indexOf("WHAT LEAVES THIS BOX"));
  const report = section(await handleMindHealth(t.env));
  assert.doesNotMatch(report, /lesson/i);
  const leaves = await readLeaves(t.env);
  const plain = whatLeavesLines(leaves, {});
  assert.deepEqual(whatLeavesLines(leaves, { lessonProposals: false }), plain);
  assert.ok(report.includes(plain.join("\n")), "what the report shows is the function's plain lines");
  const lesson = whatLeavesLines(leaves, { lessonProposals: true });
  assert.equal(lesson.length, plain.length, "one sentence added to a line, no line added");
  assert.deepEqual(lesson.filter((l, i) => l !== plain[i]).length, 1);
});
