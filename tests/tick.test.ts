/**
 * The tick: the passes it runs, in the order it runs them, and the night_log
 * rows, snapshot, dream and proposals it writes, by night and by day, asserted
 * directly (the first tests); the dream seeds; and the proposal caps the
 * night passes share.
 *
 * No network: the embedder and the dream voice are stubbed. The embedder
 * gives every text one shared direction plus its own, so two different
 * texts sit about 0.5 apart (inside the dream zone) and the same text is the
 * same vector (a cue raises its archived twin). The mind's zone is chosen so
 * that it is 02:00 there (night, dreaming hours) or 14:00 (day).
 */

import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";

import { processSubconscious } from "../src/daemon/index";
import { dreamSeeds } from "../src/daemon/dream-processing";
import { runIdentityHunt } from "../src/daemon/identity-hunt";
import { runLexiconProposals } from "../src/daemon/lexicon-proposals";
import { identifyOrphans } from "../src/daemon/orphans";
import { handleMindProposals } from "../src/tools/ritual/tend";
import { PROPOSAL_PENDING_CAP } from "../src/shared/constants";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { holdBaselineBarsForTests } from "./helpers/bars";
import { TEND_REJECTED_PAIR_RETURNS, TEND_REJECTED_OTHER, TEND_DECLARE_ACTION } from "../src/voice/tend";
import { dbOf } from "../src/db";
import { vectorUpsert } from "../src/vectors";

// These fixtures craft their cosines against the baseline bars, not the Workers bars.
holdBaselineBarsForTests();

const DREAM = "I carry a lantern up stairs that keep arriving at the same landing.";
/** The archived memory a fresh cue raises. */
const LAMP = "the lamp she kept on in the old flat";

// ---------------------------------------------------------------------------
// The embedder and the voice
// ---------------------------------------------------------------------------

function hashUnit(text: string): number[] {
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

const SHARED = hashUnit("what every memory of this mind has in common");
let embedded: string[] = [];

/**
 * Case and punctuation do not move a vector, so a cue written "The lamp…."
 * raises its archived twin "the lamp…", and the two are still told apart in
 * `embedded` (the query cache is keyed by the exact text).
 */
async function fakeEmbed(_env: unknown, text: string): Promise<number[]> {
  embedded.push(text);
  const own = hashUnit(text.toLowerCase().replace(/[^\p{L}\s]/gu, "").replace(/\s+/g, " ").trim());
  const v = own.map((x, i) => x + SHARED[i]);
  const norm = Math.hypot(...v);
  return v.map((x) => x / norm);
}

/** A voice that dreams DREAM and keeps what it was asked. */
function voice(prompts: string[]): Env["WORKERS_AI"] {
  return {
    async run(_model: string, input: unknown) {
      prompts.push(JSON.stringify(input));
      return { response: DREAM };
    },
  } as unknown as Env["WORKERS_AI"];
}

/** A zone where it is `hour` o'clock now (whole-hour offsets: the minute is UTC's). */
function zoneAt(hour: number): string {
  const off = ((((hour - new Date().getUTCHours()) % 24) + 24 + 12) % 24) - 12;
  return off === 0 ? "Etc/GMT" : off > 0 ? `Etc/GMT-${off}` : `Etc/GMT+${-off}`;
}

// ---------------------------------------------------------------------------
// Two minds, seeded the same
// ---------------------------------------------------------------------------

let restoreEmbedder: () => void;
/** The mind under test, on its own database. */
let now: TestDb;
const prompts = { now: [] as string[] };

before(async () => {
  restoreEmbedder = setEmbedderForTests(fakeEmbed);
  now = await startTestDb({ WORKERS_AI: voice(prompts.now) });
  await allowExternalFlowsForTests(now);
});

after(async () => {
  restoreEmbedder();
  await now.stop();
});

const TABLES = [
  "risen", "night_log", "deep_moves", "citations", "dreams", "daemon_proposals", "co_surfacing",
  "orphan_observations", "drive_states", "mood_log", "migration_reports", "threads",
  "journals", "embeddings", "observations", "relations", "entities", "subconscious", "mind_settings",
];

beforeEach(async () => {
  for (const table of TABLES) await now.db.exec(`DELETE FROM ${table}`);
  await allowExternalFlowsForTests(now);
  // Dreams are cited, and every tick writes them the same way; the guard
  // is the dream pass's own test (dream-provenance).
  await now.db.exec(`ALTER TABLE dreams DISABLE TRIGGER derived_must_cite`);
  prompts.now.length = 0;
});

async function rows<T = Record<string, unknown>>(t: TestDb, sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}

async function one<T = Record<string, unknown>>(t: TestDb, sql: string, params: unknown[] = []): Promise<T> {
  return (await rows<T>(t, sql, params))[0];
}

/** The snapshot an earlier tick left: what the dream read, until N1, for its mood and drives. */
const EARLIER = {
  processed_at: "2026-10-05T00:30:00.000Z",
  mood: { dominant: "wistful", confidence: 0.5, valence: -0.1, arousal: 0.3, texture: "level, quiet", coverage: 0.5 },
  living_surface: {
    drives: {
      updated_at: "2026-10-05T00:30:00.000Z",
      drives: [{ drive: "zoo", display_name: "The Zoo", level: 0.82, resting_toward: 0.5, feel: "mischief pressure", panksepp_system: "PLAY" }],
      open_wants: 0,
    },
    failed_passes: [],
  },
};

interface Seeded {
  tova: number;
  park: number;
  /** The archived memory the fresh cue smells of. */
  deep: number;
  cue: number;
  orphan: number;
}

/**
 * One mind's material: feeling words from the last days (one of them,
 * "glimmery", three times and in no lexicon), an archived memory and a
 * fresh cue with its very words, a light memory old enough for the deep, a
 * co-surfacing pair, a thread gone still for 40 days and a memory 100 days
 * in the orphan queue (kept, so the deep leaves it). Fewer than 5 memories
 * in the last 35 minutes and 10 on an entity: reflection and consolidation
 * run and find nothing to send.
 */
async function seed(t: TestDb): Promise<Seeded> {
  await t.db.query(`INSERT INTO subconscious (id, state_type, data, updated_at) VALUES (1, 'daemon', $1, NOW() - interval '30 minutes')`,
    [JSON.stringify(EARLIER)]);
  const entity = async (name: string, type: string) =>
    (await one<{ id: number }>(t, `INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`, [name, type])).id;
  const tova = await entity("Tova", "person");
  const park = await entity("Millbrook Park", "place");
  const names: Record<number, string> = { [tova]: "Tova", [park]: "Millbrook Park" };

  const obs = async (entityId: number, content: string, o: {
    emotion?: string; weight?: string; age?: string; archived?: string; vector?: "content" | "named" | "none";
  } = {}) => {
    const id = (await one<{ id: number }>(t, `
      INSERT INTO observations (entity_id, content, emotion, weight, added_at, archived_at)
      VALUES ($1, $2, $3, $4, NOW() - $5::interval, NOW() - $6::interval) RETURNING id`,
    [entityId, content, o.emotion ?? null, o.weight ?? "medium", o.age ?? "0 minutes", o.archived ?? null])).id;
    if (o.archived === undefined) await t.db.query(`UPDATE observations SET archived_at = NULL WHERE id = $1`, [id]);
    const how = o.vector ?? "named";
    if (how !== "none") {
      const text = how === "content" ? content : `${names[entityId]}: ${content}`;
      await vectorUpsert(dbOf(t.env), [{
        id: `obs-${entityId}-${id}`,
        values: await fakeEmbed(null, text),
        model: WORKERS_EMBEDDING_MODEL, metadata: { source: "observation", entity: names[entityId], content, weight: o.weight ?? "medium" },
      }]);
    }
    return id;
  };

  const stairs = await obs(tova, "the pavilion stairs in the rain", { emotion: "glimmery, warm", age: "2 days" });
  await obs(tova, "she laughed at the gate", { emotion: "glimmery", age: "3 days" });
  await obs(tova, "the bandstand after dark", { emotion: "glimmery, tender", weight: "heavy", age: "4 days" });
  const roof = await obs(park, "rain on the bandstand roof", { emotion: "quiet", age: "6 days" });
  await obs(park, "a crisp packet in the fountain", { weight: "light", age: "60 days" });
  const deep = await obs(tova, LAMP, { emotion: "tender", weight: "heavy", age: "400 days", archived: "30 days", vector: "content" });
  const cue = await obs(tova, "The lamp she kept on, in the old flat.", { age: "5 minutes" });
  const orphan = await obs(park, "the gate that sticks in winter", { age: "200 days" });
  await t.db.query(`UPDATE observations SET kept_at = NOW() - interval '1 day', kept_reason = 'mine' WHERE id = $1`, [orphan]);
  await t.db.query(`INSERT INTO orphan_observations (observation_id, first_marked) VALUES ($1, NOW() - interval '100 days')`, [orphan]);
  await t.db.query(`INSERT INTO co_surfacing (obs_a_id, obs_b_id, co_count) VALUES ($1, $2, 3)`, [Math.min(stairs, roof), Math.max(stairs, roof)]);
  await t.db.query(`
    INSERT INTO threads (id, thread_type, content, status, created_at, updated_at)
    VALUES ('t-council', 'intention', 'write to the council about the bandstand', 'active', NOW() - interval '60 days', NOW() - interval '40 days')`);
  return { tova, park, deep, cue, orphan };
}

async function setFlag(t: TestDb, key: string, on: boolean): Promise<void> {
  await t.db.query(`
    INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb)
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, JSON.stringify(on)]);
}

function at(t: TestDb, hour: number): void {
  (t.env as unknown as { MIND_TIMEZONE?: string }).MIND_TIMEZONE = zoneAt(hour);
}

// ---------------------------------------------------------------------------
// What a tick did, read back
// ---------------------------------------------------------------------------

const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;

/**
 * The moments taken out, and every number to 4 places: the two minds were
 * seeded, and tick, a second or so apart, and a clock-driven score (novelty)
 * moves in its 8th place in that second. A pass's time (ms) is its own.
 */
function timeless(v: unknown): unknown {
  return JSON.parse(JSON.stringify(v), (k, x) => {
    if (k === "ms") return "<ms>";
    if (typeof x === "string" && ISO.test(x)) return "<time>";
    if (typeof x === "number" && !Number.isInteger(x)) return Math.round(x * 1e4) / 1e4;
    return x;
  });
}

/** Everything a tick leaves, but the times. */
async function effects(t: TestDb): Promise<Record<string, Array<Record<string, unknown>>>> {
  return timeless({
    nightLog: await rows(t, `SELECT night, pass, ok, n, ref_id FROM night_log ORDER BY id`),
    snapshot: JSON.parse((await one<{ data: string }>(t, `SELECT data FROM subconscious WHERE id = 1`)).data),
    dreams: await rows(t, `SELECT id, dream_date::text AS dream_date, content, emotional_seed, fragments, recurring_dream_id, recurrence_count, composed_by, written_by FROM dreams ORDER BY id`),
    proposals: await rows(t, `SELECT id, proposal_type, from_obs_id, to_obs_id, from_entity_id, to_entity_id, reason, confidence, status, lexicon_term, detail FROM daemon_proposals ORDER BY id`),
    risen: await rows(t, `SELECT source_type, source_id, cue_id, score, shown_at IS NULL AS unshown, touched_at IS NULL AS untouched FROM risen ORDER BY id`),
    deep: await rows(t, `SELECT id, archived_at IS NOT NULL AS archived, last_surfaced_at IS NOT NULL AS surfaced, surface_count, novelty_score, charge FROM observations ORDER BY id`),
    ledger: await rows(t, `SELECT observation_id, move, by, rule FROM deep_moves ORDER BY id`),
    orphans: await rows(t, `SELECT observation_id FROM orphan_observations ORDER BY observation_id`),
    drives: await rows(t, `SELECT state_type, source FROM drive_states ORDER BY id`),
    moods: await rows(t, `SELECT dominant, valence, arousal, signals FROM mood_log ORDER BY id`),
    reports: await rows(t, `SELECT step, item, detail FROM migration_reports ORDER BY id`),
  }) as Record<string, Array<Record<string, unknown>>>;
}

/** One tick on t, with a fresh embedder cache; the texts it sent to be embedded. */
async function tickOn(t: TestDb): Promise<string[]> {
  restoreEmbedder();
  restoreEmbedder = setEmbedderForTests(fakeEmbed);
  embedded = [];
  assert.deepEqual(await processSubconscious(t.env), { ran: true });
  return embedded;
}

const passesOf = (log: Array<Record<string, unknown>>) => log.map((r) => String(r.pass));

/** The passes that counted something, as [pass, n, ref]. */
const countedOf = (log: Array<Record<string, unknown>>) => log.filter((r) => r.n !== null).map((r) => [r.pass, r.n, r.ref_id]);

// ---------------------------------------------------------------------------
// The tick, pass for pass
// ---------------------------------------------------------------------------

/** The passes of a tick, in the order they run and are recorded, by night. */
const OFF_NIGHT = [
  "Mood read", "mood_log insert", "Weather front", "Dormancy", "Proposals", "Orphans", "Novelty",
  "Deep archive", "Embedding backfill", "Retention", "Consolidation", "Reflection",
  "Dream processing", "Bond warmth", "Somatic markers",
  "Drive tick", "Redolence", "Risen record", "Risen prune",
  "Parity check", "Ledger audit", "Identity-hunt", "Lexicon proposals", "Event gathering", "Stale-threads", "Compass-exercise",
];
/** By day: no deep pass, no retention, no prune, no parity or ledger audit, no lexicon or event pass. */
const OFF_DAY = [
  "Mood read", "mood_log insert", "Weather front", "Dormancy", "Proposals", "Orphans", "Novelty",
  "Embedding backfill", "Consolidation", "Reflection",
  "Dream processing", "Bond warmth", "Somatic markers",
  "Drive tick", "Redolence", "Risen record",
  "Identity-hunt", "Stale-threads", "Compass-exercise",
];

for (const [when, hour] of [["night", 2], ["day", 14]] as const) {
  {
    test(`the tick, by ${when}: the passes in their order, what they counted, what went out to be embedded, the dream, the proposals and the snapshot`, async () => {
      const s = await seed(now);
      at(now, hour);
      const night = when === "night";
      // A second tick too: the first's snapshot is what the second reads.
      const sentBy: string[][] = [];
      for (let tick = 0; tick < 2; tick++) {
        sentBy.push(await tickOn(now));
      }

      // The passes, in order, tick after tick, and what they counted.
      const e = await effects(now);
      const expected = night ? OFF_NIGHT : OFF_DAY;
      // The second tick finds no cue to walk (item 17: a cue walks once), so nothing rises and nothing is recorded.
      const secondTick = expected.filter((p) => p !== "Risen record");
      assert.deepEqual(passesOf(e.nightLog), [...expected, ...secondTick]);
      assert.ok(e.nightLog.every((r) => r.ok === true && r.night === night));
      const [first, second] = [e.nightLog.slice(0, expected.length), e.nightLog.slice(expected.length)];
      assert.equal(second.length, secondTick.length);
      assert.deepEqual(countedOf(first), night
        ? [["Proposals", 1, null], ["Deep archive", 1, null], ["Embedding backfill", 3, null], ["Consolidation", 0, null], ["Reflection", 0, null],
          ["Dream processing", 1, e.dreams[0].id], ["Redolence", 1, null], ["Risen prune", 0, null], ["Parity check", 1, null], ["Ledger audit", 0, null]]
        : [["Proposals", 1, null], ["Embedding backfill", 3, null], ["Consolidation", 0, null], ["Reflection", 0, null],
          ["Dream processing", 0, null], ["Redolence", 1, null]]);
      assert.deepEqual(countedOf(second), night
        ? [["Proposals", 0, null], ["Deep archive", 0, null], ["Embedding backfill", 0, null], ["Consolidation", 0, null], ["Reflection", 0, null],
          ["Dream processing", 0, null], ["Redolence", 0, null], ["Risen prune", 0, null]]
        : [["Proposals", 0, null], ["Embedding backfill", 0, null], ["Consolidation", 0, null], ["Reflection", 0, null],
          ["Dream processing", 0, null], ["Redolence", 0, null]]);

      // What went out to be embedded: the first tick's own texts, then nothing: the cue was walked once.
      const cue = "The lamp she kept on, in the old flat.";
      assert.deepEqual(sentBy[0], night
        ? ["write to the council about the bandstand", "Tova is a person. Primary context: default", "Millbrook Park is a place. Primary context: default",
          "glimmery, tender, warm, quiet", `glimmery, tender, warm, quiet\n${DREAM}`, cue]
        : ["write to the council about the bandstand", "Tova is a person. Primary context: default", "Millbrook Park is a place. Primary context: default", cue]);
      assert.deepEqual(sentBy[1], []);

      // The dream: by night one, from the snapshot's drives (the tick's own
      // are not walked in yet when it dreams); by day none.
      assert.deepEqual(e.dreams.map((d) => [d.emotional_seed, d.written_by]),
        night ? [["glimmery, tender, warm, quiet", "daemon:dream:@cf/openai/gpt-oss-120b"]] : []);
      if (night) {
        assert.equal(prompts.now.length, 1);
        assert.match(prompts.now[0], /The Zoo 0\.82/);
        assert.match(prompts.now[0], /appetites \(drive levels at sleep\)/);
      } else {
        assert.equal(prompts.now.length, 0);
      }

      // The rest of what the tick writes: a relation proposed (and, by night, the word it found), the deep pass's one move,
      // the lamp risen and kept untouched for a landing to show, the orphan kept, a drive state a tick.
      assert.deepEqual(e.proposals.map((p) => [p.proposal_type, p.status, p.lexicon_term]),
        night ? [["relation", "pending", null], ["lexicon_addition", "pending", "glimmery"]] : [["relation", "pending", null]]);
      assert.deepEqual(e.risen, [{ source_type: "observation", source_id: s.deep, cue_id: s.cue, score: 1, unshown: true, untouched: true }]);
      assert.deepEqual(e.deep.find((o) => o.id === s.deep), { id: s.deep, archived: true, surfaced: false, surface_count: 0, novelty_score: 1, charge: "fresh" },
        "risen, not touched, and still archived");
      assert.deepEqual(e.ledger, night ? [{ observation_id: s.deep - 1, move: "to_deep", by: "daemon:archive", rule: "light" }] : []);
      assert.deepEqual(e.orphans, [{ observation_id: s.orphan }]);
      assert.deepEqual(e.drives, [{ state_type: "environment", source: "tick" }, { state_type: "environment", source: "tick" }]);
      assert.deepEqual(e.reports.map((r) => r.step), night ? ["4:parity", "n2:ledger-audit"] : []);

      // The snapshot is the last tick's: the lamp rose on the first, and the cue was used up, so the second tick raised nothing.
      // (The risen table, above, is what keeps the riser for a landing to show, once.)
      const surface = (e.snapshot as unknown as { living_surface: Record<string, unknown> }).living_surface;
      assert.equal((surface.risen_from_the_deep as unknown[]).length, 0);
      assert.deepEqual(Object.keys(surface), [
        "pending_proposals", "orphan_count", "novelty_distribution", "strongest_co_surface", "bond_warmth", "identity_hunt_proposed", "stale_threads",
        "compass_exercise", "risen_from_the_deep", "weather_front", "weather_front_left_out", "modulation", "unacked_startles", "drives",
        ...(night ? ["retention"] : []), "failed_passes",
      ]);
    });
  }
}

// ---------------------------------------------------------------------------
// dreamSeeds: pure
// ---------------------------------------------------------------------------

/** A small seeded generator, so a failure names its case and comes back. */
function prng(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = ["rain", "the", "stairs", "Tova", "lamp", "gate", "warm", "quiet", "bandstand", "night", "old", "flat", "she", "laughed"];
const EMOTIONS = [null, "", "warm", "Warm, tender", " moved , warm,,witnessed", "a, b, c, d, e, f, g, h, i, j", "quiet", "WARM"];
const MOODS = ["", "quiet", "insufficient data", "wistful"];

test("dreamSeeds: the emotional seed, the unresolved, the last journal, then the day's residue, each cut as it is cut", () => {
  const long = "w".repeat(300);
  const base = { emotional: [], unresolved: [], dominantMood: "", journal: null, residue: [] };

  // Emotions: split on commas, trimmed, deduped without regard to case (first casing and order kept), at most 8.
  assert.deepEqual(dreamSeeds({
    emotional: [{ content: "x", emotion: "Warm, tender" }, { content: "y", emotion: " moved , warm,,witnessed" }, { content: "z", emotion: null }],
    unresolved: [{ content: "u1" }, { content: "u2" }],
    dominantMood: "quiet",
    journal: "the journal",
    residue: [{ id: 1, content: "r1" }, { id: 2, content: "r2" }],
  }), { emotionSeed: "Warm, tender, moved, witnessed", seeds: ["Warm, tender, moved, witnessed", "u1. u2", "the journal", "r1. r2"] });
  assert.equal(dreamSeeds({ ...base, emotional: [{ content: "x", emotion: "a, b, c, d, e, f, g, h, i, j" }] }).emotionSeed, "a, b, c, d, e, f, g, h");

  // No emotion on record: the mood the daemon read, unless it had too little to read (dreamMoodOf gives '' then).
  assert.deepEqual(dreamSeeds({ ...base, dominantMood: "wistful" }), { emotionSeed: "wistful", seeds: ["wistful"] });
  // Then the words of the recent and the unresolved, 80 characters each.
  assert.deepEqual(dreamSeeds({ ...base, dominantMood: "", emotional: [{ content: long }], unresolved: [{ content: "bbb" }] }), {
    emotionSeed: `${"w".repeat(80)}. bbb`,
    seeds: [`${"w".repeat(80)}. bbb`, "bbb"],
  });
  // Then the journal, 150 characters for the emotional seed and 200 for its own seed.
  assert.deepEqual(dreamSeeds({ ...base, journal: long }), { emotionSeed: "w".repeat(150), seeds: ["w".repeat(150), "w".repeat(200)] });
  // Then stillness.
  assert.deepEqual(dreamSeeds(base), { emotionSeed: "quiet stillness", seeds: ["quiet stillness"] });
  assert.deepEqual(dreamSeeds({ ...base, journal: "" }), { emotionSeed: "quiet stillness", seeds: ["quiet stillness"] });

  // The unresolved and the residue are cut at 100 each; no unresolved, no seed of theirs.
  assert.deepEqual(dreamSeeds({ ...base, dominantMood: "quiet", residue: [{ id: 1, content: long }, { id: 2, content: "r2" }] }).seeds, ["quiet", `${"w".repeat(100)}. r2`]);
  assert.deepEqual(dreamSeeds({ ...base, dominantMood: "quiet", unresolved: [{ content: long }] }).seeds, ["quiet", "w".repeat(100)]);
});

test("dreamSeeds: the first seed is the emotional seed, for any material", () => {
  for (let c = 0; c < 400; c++) {
    const r = prng(c + 1);
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)];
    const text = (max: number) => Array.from({ length: Math.floor(r() * max) }, () => pick(WORDS)).join(" ");
    const emotional = Array.from({ length: Math.floor(r() * 6) }, () => ({ content: text(40), emotion: pick(EMOTIONS) }));
    const unresolved = Array.from({ length: Math.floor(r() * 6) }, () => ({ content: text(40) }));
    const dominantMood = pick(MOODS);
    const lastJournal = pick([null, { content: null }, { content: "" }, { content: text(80) }]);
    const residue = Array.from({ length: Math.floor(r() * 4) }, (_, i) => ({ id: 100 + i, content: text(40), entity_name: "Tova" }));
    const material = { emotional, unresolved, dominantMood, journal: lastJournal?.content, residue };
    const seeds = dreamSeeds(material);
    assert.equal(seeds.seeds[0], seeds.emotionSeed, `case ${c}`);
  }
});

test("ritual_tend lists the daemon's proposals and orphans", async () => {
  await seed(now);
  at(now, 2);
  await tickOn(now);
  await identifyOrphans(now.env);
  const shown = await handleMindProposals(now.env, { action: "list" });
  // Proposal and memory ids, and the days an orphan has waited, are the run's.
  const normalised = shown.replace(/\*\*#\d+\*\*/g, "**#N**").replace(/listed \d+ days ago/, "listed N days ago");
  assert.equal(normalised, [
    "## Waiting for your answer (2)",
    "",
    "*What the daemon offers. Accept or reject each.*",
    "",
    "### Between two things (1)",
    "*Pairs on different things that keep surfacing together*",
    "",
    "**#N** Tova (person) ↔ Millbrook Park (place)",
    '  "the pavilion stairs in the rain..."',
    '  "rain on the bandstand roof..."',
    '  *Co-surfaced 3x: "the pavilion stairs in the rain..." ↔ "rain on the bandstand roof..."*',
    "",
    "### Feeling words offered (1)",
    "*Feeling words you keep using that the house can't read. Say how each feels to teach it; it counts toward your mood from then on.*",
    "",
    '**#N** "glimmery"',
    `  *"glimmery" came up 3 times in your emotion words over the last 14 days, and the affect lexicon can't read it.*`,
    "",
    "### Not surfaced in 30+ days (1 total, showing 1)",
    "*Medium and heavy observations that haven't surfaced in 30+ days. Worth another look?*",
    "",
    "**#N** ◼ [medium] listed N days ago",
    "**Millbrook Park** (place): the gate that sticks in winter...",
    "",
    "---",
    "**What you can do (tend):**",
    "  {action:'accept', proposal_id, relation_type} → makes the relation (between two things, within one, or two that may be related)",
    "  {action:'accept', proposal_id, kind, content?} → names it as a value (kind: value, belief, ideology, boundary or commitment)",
    "  {action:'accept', proposal_id, section, content?} → adds it to your spine, in that section",
    "  {action:'accept', proposal_id, valence, arousal, note?} → teaches the house the word (valence -1 to 1, arousal 0 to 1)",
    "  {action:'accept', proposal_id} → grows the organ",
    `  {action:'reject', proposal_id} → turns it down; ${TEND_REJECTED_PAIR_RETURNS} ${TEND_REJECTED_OTHER}`,
    "  {action:'rescue', observation_id} → brings a memory on the not-surfaced list back to the surface, and off the list",
    "  {action:'archive', observation_id} → lets a not-surfaced memory go to the deep (edit {action: \"bring_back\"} brings it back)",
    TEND_DECLARE_ACTION,
  ].join("\n"));
});

test("the shared pending cap counts what runProposals counts: commitment, link and lesson offers take no place under it, in the lexicon pass and the identity hunt; the cap itself still holds", async () => {
  await seed(now);
  await now.db.exec(`DELETE FROM daemon_proposals`);
  // One short of the cap, and the offers with caps of their own beside it.
  await now.db.query(`
    INSERT INTO daemon_proposals (proposal_type, reason, confidence)
    SELECT 'resonance', 'r', 0.5 FROM generate_series(1, $1::int)`, [PROPOSAL_PENDING_CAP - 1]);
  await now.db.exec(`
    INSERT INTO daemon_proposals (proposal_type, reason, confidence) VALUES
      ('commitment', 'said', 0.5), ('commitment', 'said', 0.5), ('lesson', 'learned', 0.5);
  `);
  assert.equal((await rows(now, `SELECT 1 FROM daemon_proposals WHERE status = 'pending'`)).length, PROPOSAL_PENDING_CAP + 2);
  assert.deepEqual(await runIdentityHunt(now.env), { proposed: 0, skipped: false }, "not held back by the offers");
  assert.deepEqual(await runLexiconProposals(now.env), { proposed: 1 }, "room for one, as without them");
  // At the cap without them: neither adds anything.
  await now.db.exec(`DELETE FROM daemon_proposals WHERE proposal_type = 'lexicon_addition'`);
  await now.db.exec(`INSERT INTO daemon_proposals (proposal_type, reason, confidence) VALUES ('resonance', 'r', 0.5)`);
  assert.deepEqual(await runIdentityHunt(now.env), { proposed: 0, skipped: true });
  assert.deepEqual(await runLexiconProposals(now.env), { proposed: 0 });
});
