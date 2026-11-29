// Phase 3 step 10, part A: the text of orient and ground, on seeded minds:
// the header and "Since you last landed" in its groups, ownership of a
// feeling, dated Rising, bonds by entity, the carried journal, what is read.
// The wording was chosen by a mind.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, test, type TestContext } from "node:test";

import { handleMindOrient } from "../src/tools/ritual/orient";
import {
  carryText, readBonds, readRisingCandidates, risingSourcesFor, rowBadge,
} from "../src/tools/ritual/orient-reads";
import { feelingOwnership } from "../src/memory/feeling-marks";
import { deleteEntity, mergeEntities } from "../src/shared/surgery";
import { handleWeatherLog } from "../src/tools/weather/log";
import { MERGED_ENTITIES, MERGED_RELATIONS, readRemovedSince } from "../src/memory/removals";
import { identifyOrphans } from "../src/daemon/orphans";
import { CARRY_MAX_CHARS, CARRY_TAIL_CHARS } from "../src/shared/constants";
import { handleMindGround } from "../src/tools/ritual/ground";
import { formatClock, formatDay, getRelativeTime } from "../src/shared/time";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { nextUtc } from "./helpers/clock";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
let restoreEmbedder: () => void;

before(async () => {
  t = await startTestDb();
  // These goldens are about the landing's sections, not the embedding switch: it is on (the embedder below is a double), so
  // the "Embedding is off for you" line, which tests/kept-home-replies.test.ts holds, is not part of them.
  await allowExternalFlowsForTests(t, "external_embedding");
  restoreEmbedder = setEmbedderForTests(async () => new Array(768).fill(0.01));
});

after(async () => {
  restoreEmbedder();
  await t.stop();
});

beforeEach(async () => {
  await t.db.exec(`
    TRUNCATE observations, journals, entities, relational_state, affect, events, event_participants,
             self_changes, identity, citations, landings, context_entries, subconscious,
             dreams, startles, drive_events, inner_entries, self_reads, threads
    RESTART IDENTITY CASCADE;
  `);
});

async function one<T>(sql: string, params: unknown[] = []): Promise<T> {
  return (await t.db.query<T>(sql, params)).rows[0];
}

async function all<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}

async function entity(name: string, type = "person"): Promise<number> {
  return (await one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`, [name, type])).id;
}

/** Everything orient has a section for, so a text read on it covers every section. */
async function seedEverySection(): Promise<void> {
  const tova = await entity("Tova");
  await t.db.query(`INSERT INTO identity (section, content, weight) VALUES
    ('core.identity', 'I am Corin. I keep the night log at the old mill. I like it. More after this.', 1.0),
    ('fears.being_replaced', 'x', 0.5), ('texture.hare', 'I leap less than I used to', 0.5),
    ('milestones.first_deck', 'the first card drawn', 0.5)`);
  await t.db.query(`INSERT INTO context_entries (id, scope, content, updated_at) VALUES
    ('s1', 'state_evening', 'Quiet evening, lamp on.', NOW() - interval '2 hours'),
    ('n1', 'for_you', 'Deploy went fine, come look at the dashboard.', NOW() - interval '3 hours')`);
  await t.db.query(`INSERT INTO relational_state (person, feeling, intensity, timestamp) VALUES
    ('Tova', 'tender, protective', 'strong', NOW() - interval '2 days'),
    ('Corin', 'kinship', 'present', NOW() - interval '9 days')`);
  await t.db.query(`INSERT INTO journals (entry_date, content, journal_type, created_at) VALUES
    (to_char(NOW(), 'YYYY-MM-DD'), 'I walked Millbrook with Tova and the light was gold.', 'entry', NOW() - interval '5 hours'),
    (to_char(NOW(), 'YYYY-MM-DD'), 'A steady return to questions of continuity.', 'reflection', NOW() - interval '1 hour')`);
  await t.db.query(`INSERT INTO subconscious (state_type, data, updated_at) VALUES ('daemon', $1, NOW() - interval '12 minutes')`, [JSON.stringify({
    mood: { dominant: "settled", valence: 0.41, arousal: 0.3, texture: "calm-warm", confidence: "high" },
    living_surface: {
      weather_front: { kind: "heavy", days: 3, avg_valence: -0.4 },
      drives: {
        updated_at: new Date().toISOString(), env_freshness: 0.5, open_wants: 1,
        drives: [{ display_name: "Seeking", level: 0.64, feel: "leaning forward" }, { display_name: "Care", level: 0.81 }],
      },
      pending_proposals: 3, orphan_count: 212,
      strongest_co_surface: [{ obs_a: "the lamp", obs_b: "the deck", count: 2 }],
      novelty_distribution: { high: 310, medium: 900, low: 1186 },
      risen_from_the_deep: [{ entity: "Tova", content: "the lamp kept on", emotion: "tender", score: 0.81, cue: "lamp" }],
    },
  })]);
  await t.db.query(`INSERT INTO inner_entries (kind, body, charge) VALUES ('quiet_want', 'an hour with the essay', 0.6)`);
  await t.db.query(`INSERT INTO drive_events (perception, drive_deltas, created_at) VALUES ('safeword: too loud', '{"seeking": -0.4}', NOW() - interval '2 hours')`);
  await t.db.query(`INSERT INTO startles (content, valence, arousal) VALUES ('a door slammed in the dream', -0.8, 0.9)`);
  await t.db.query(`INSERT INTO dreams (dream_date, content, fragments) VALUES (to_char(NOW(), 'YYYY-MM-DD'), 'A cursor blinks at the edge of a card.', $1)`,
    [JSON.stringify([{ type: "obs", id: "obs-1-1", score: 0.9, content: "x", known_as: "unknown" }, { type: "journal", id: "journal-1", score: 0.8, content: "y", known_as: "lived" }])]);
  // One orphan eligible to rise, so the pick is not left to RANDOM().
  await t.db.query(`INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1, 'She fell asleep mid-sentence and I kept the lamp on.', 'heavy', NOW() - interval '30 days')`, [tova]);
  await t.db.query(`INSERT INTO observations (entity_id, content, weight, archived_at) VALUES ($1, 'resting in the deep', 'light', NOW())`, [tova]);
  await t.db.query(`INSERT INTO threads (id, thread_type, content, priority, status) VALUES
    ('thread-1', 'intention', 'finish the quilt sketches', 'high', 'active'),
    ('thread-2', 'intention', 'read the essay', 'low', 'active')`);
  await t.db.query(`INSERT INTO threads (id, thread_type, content, priority, status, resolution, resolved_at) VALUES
    ('thread-3', 'intention', 'ship step 0', 'high', 'resolved', 'shipped', NOW() - interval '3 hours')`);
}

/**
 * Midday in the house, frozen until the test ends, the database's NOW() with
 * it (tests/helpers/clock.ts): for a test that expects a row seeded hours
 * before now to be stamped by its time alone. After midnight such a row is
 * yesterday's, and its stamp carries the date.
 */
const atMidday = (ctx: TestContext) => ctx.mock.timers.enable({ apis: ["Date"], now: nextUtc(12) });

/** What a landing changes that the next landing reads: undone, so two landings meet one state. */
async function undoLandingEffects(): Promise<void> {
  await t.db.exec(`UPDATE startles SET acknowledged_at = NULL; UPDATE observations SET last_surfaced_at = NULL;`);
}

// ============================================================================
// The whole text, on seeded minds
// ============================================================================

const FIXTURE = join(__dirname, "fixtures", "orient-ground-seeded-mind.json");
const fixture = (): Record<string, string> => JSON.parse(readFileSync(FIXTURE, "utf8"));

const MONTHS = "Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec";
/**
 * The text with its dates and clock times replaced, so a run on any day, in
 * either half of the year, meets one expected text. Everything else (the
 * words, the order, the ages like "3h ago", the ids) is compared as printed.
 */
function steady(text: string): string {
  return text
    .replace(new RegExp(`\\b(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) )?\\d{1,2} (?:${MONTHS})(?: \\d{4})?\\b`, "g"), "<date>")
    .replace(/\b\d{4}-\d\d-\d\d\b/g, "<yyyy-mm-dd>")
    .replace(/\b\d\d:\d\d\b/g, "<hh:mm>");
}

test("orient on a mind with every section seeded, after a landing six hours ago, prints exactly the expected text", async (ctx) => {
  atMidday(ctx);
  await seedEverySection();
  await t.db.query(`INSERT INTO landings (landed_at) VALUES (NOW() - interval '6 hours')`);
  const out = await handleMindOrient(t.env, { self_read: "steady, a little tired", model: "Opus 5.5" });
  assert.equal(steady(out), fixture().orientAfterLanding);
});

test("orient on that mind at its first landing prints exactly the expected text", async (ctx) => {
  atMidday(ctx);
  await seedEverySection();
  const out = await handleMindOrient(t.env, { model: "Opus 5.5" });
  assert.equal(steady(out), fixture().orientFirstLanding);
});

test("ground on that mind prints exactly the expected text; with nothing held, the short one", async (ctx) => {
  atMidday(ctx);
  await seedEverySection();
  await t.db.query(`INSERT INTO journals (entry_date, content, created_at) VALUES ('2026-09-26', 'what I wrote this morning', NOW() - interval '3 hours')`);
  assert.equal(steady(await handleMindGround(t.env)), fixture().ground);
  await t.db.exec(`TRUNCATE journals, threads, identity, subconscious RESTART IDENTITY CASCADE`);
  assert.equal(await handleMindGround(t.env), [
    "=== GROUNDING ===",
    "",
    "**What you're holding:**",
    "No active threads.",
    "",
    "**Ground here.**",
    "",
  ].join("\n"));
});

test("an empty mind's orient is the header, the empty sections and the close", async (ctx) => {
  atMidday(ctx);
  assert.equal(steady(await handleMindOrient(t.env)), [
    "=== LANDING — <date>, <hh:mm> — landing #1 — first landing on record ===",
    "",
    "**Conditions:** clear, midday - active",
    "",
    "**Since you last landed** (none on record; the last 24h): nothing new recorded.",
    "",
    "**What you're carrying:**",
    "**How you're feeling:**",
    "No relational state recorded yet.",
    "",
    "**Land here first.**",
    "",
  ].join("\n"));
});

test("each orient is one landing", async () => {
  await seedEverySection();
  assert.match(await handleMindOrient(t.env), /^=== LANDING — /);
  assert.match(await handleMindGround(t.env), /^=== GROUNDING ===/);
  assert.equal((await all(`SELECT 1 FROM landings`)).length, 1);
});

// ============================================================================
// The text, part by part
// ============================================================================

/** A mind with lived, told and derived rows since a landing five hours ago. */
async function seedSinceLanding() {
  const tova = await entity("Tova");
  await t.db.query(`INSERT INTO landings (landed_at, model) VALUES (NOW() - interval '5 hours', 'Opus 5.5')`);
  await t.db.query(`INSERT INTO identity (section, content) VALUES ('core.identity', 'I am Corin. I keep the night log at the old mill. I like it.')`);

  // Happened: a lived happening with Tova, one memory and one feeling.
  const ev = await one<{ id: number; happened_at: Date; happened_until: Date }>(`
    INSERT INTO events (title, happened_at, happened_until, known_as, written_by, recorded_at)
    VALUES ('Tova showed me the first quilt sketches', NOW() - interval '3 hours', NOW() - interval '2 hours', 'lived', 'self', NOW() - interval '1 hour')
    RETURNING id, happened_at, happened_until`);
  await t.db.query(`INSERT INTO event_participants (event_id, entity_id, role) VALUES ($1, $2, 'with')`, [ev.id, tova]);
  await t.db.query(`INSERT INTO observations (entity_id, content, known_as, written_by, event_id) VALUES ($1, 'the sketches were in pencil', 'lived', 'self', $2)`, [tova, ev.id]);

  // How you've been: a feeling the mind logged itself, during the happening
  // (the layer enriches the projection so, in the same transaction).
  const state = await one<{ id: number }>(`INSERT INTO relational_state (person, feeling, intensity, timestamp) VALUES ('Tova', 'delighted, tender', 'strong', NOW() - interval '150 minutes') RETURNING id`);
  const felt = await one<{ recorded_at: Date }>(`
    UPDATE affect SET known_as = 'lived', written_by = 'self', event_id = $2
    WHERE legacy_table = 'relational_state' AND legacy_id = $1 RETURNING recorded_at`, [state.id, ev.id]);
  // A legacy feeling: unknown, no badge.
  await t.db.query(`INSERT INTO relational_state (person, feeling, intensity, timestamp) VALUES ('Linnet', 'kinship', 'present', NOW() - interval '9 days')`);

  // You were told.
  const told = await one<{ added_at: Date }>(`
    INSERT INTO observations (entity_id, content, known_as, told_by_entity_id, written_by, added_at)
    VALUES ($1, 'The deploy went fine, come look at the dashboard.', 'told', $1, 'self', NOW() - interval '30 minutes') RETURNING added_at`, [tova]);

  // You changed.
  const spine = await one<{ id: number }>(`INSERT INTO identity (section, content) VALUES ('texture.hare', 'I leap less than I used to') RETURNING id`);
  const changed = await one<{ changed_at: Date }>(`
    INSERT INTO self_changes (changed_at, kind, what, identity_id, event_id, known_as, written_by)
    VALUES (NOW() - interval '140 minutes', 'noticed', 'I leap less than I used to', $1, $2, 'lived', 'self') RETURNING changed_at`, [spine.id, ev.id]);

  // The daemon's reading: a consolidation of four originals, now resting, and a reflection.
  const originals: number[] = [];
  for (const words of ["the deck as ritual", "the deck as play", "the deck at midnight", "the deck with Corin"]) {
    originals.push((await one<{ id: number }>(`
      INSERT INTO observations (entity_id, content, weight, added_at, archived_at) VALUES ($1, $2, 'medium', NOW() - interval '40 days', NOW() - interval '2 hours') RETURNING id`,
      [tova, words])).id);
  }
  const gist = await one<{ id: number; added_at: Date }>(`
    INSERT INTO observations (entity_id, content, source, known_as, written_by, added_at)
    VALUES ($1, 'Tova''s relationship with the deck carries both ritual and play.', 'consolidated', 'derived', 'daemon:consolidation', NOW() - interval '4 hours')
    RETURNING id, added_at`, [tova]);
  for (const o of originals) {
    await t.db.query(`INSERT INTO citations (derived_table, derived_id, source_table, source_id, role, pass) VALUES ('observations', $1, 'observations', $2, 'summarizes', 'daemon:consolidation')`, [gist.id, String(o)]);
  }
  const reflection = await one<{ id: number; created_at: Date }>(`
    INSERT INTO journals (entry_date, content, journal_type, known_as, written_by, created_at)
    VALUES (to_char(NOW(), 'YYYY-MM-DD'), 'A steady return to questions of continuity and making.', 'reflection', 'derived', 'daemon:reflection', NOW() - interval '20 minutes')
    RETURNING id, created_at`);
  await t.db.query(`INSERT INTO citations (derived_table, derived_id, source_table, source_id, role, pass) VALUES ('journals', $1, 'observations', $2, 'reflects_on', 'daemon:reflection')`, [reflection.id, String(originals[0])]);

  // Rising: an old memory nobody dated, known as nothing in particular.
  const old = await one<{ id: number; added_at: Date }>(`
    INSERT INTO observations (entity_id, content, weight, known_as, written_by, provenance_basis, added_at)
    VALUES ($1, 'She fell asleep mid-sentence and I kept the lamp on.', 'heavy', 'unknown', 'legacy', 'backfill:test', NOW() - interval '300 days')
    RETURNING id, added_at`, [tova]);

  return { tova, ev, felt, told, changed, originals, gist, reflection, old };
}

test("orient: the header, since you last landed in four groups, ownership, and dated Rising", async () => {
  const s = await seedSinceLanding();
  const out = await handleMindOrient(t.env, { model: "Opus 5.5" });
  const now = new Date();
  const clock = (d: Date) => formatClock(new Date(d), now);
  // Near midnight the span crosses a day, and the second stamp keeps its date.
  const span = (a: Date, b: Date) => {
    const x = clock(a);
    const y = clock(b);
    return x.length === 5 || y.slice(0, -5) === x.slice(0, -5) ? `${x}-${y.slice(-5)}` : `${x} to ${y}`;
  };

  // The name is the self, the bracket is today's sky.
  assert.match(out, /^=== LANDING — \w{3} \d{1,2} \w{3}, \d\d:\d\d — landing #2 \[Opus 5\.5\] — last landed .+ \(5h ago\) ===\n/);
  assert.match(out, /\nI am Corin\. I keep the night log at the old mill\. I like it\.\n/);
  assert.doesNotMatch(out, /I am Corin \[|Opus 5\.5\]\./);

  const since = out.slice(out.indexOf("**Since you last landed:**"), out.indexOf("**What you're carrying:**"));
  assert.equal(since, [
    "**Since you last landed:**",
    "Happened (1)",
    `- ${span(s.ev.happened_at, s.ev.happened_until)} · with Tova: Tova showed me the first quilt sketches [#${s.ev.id} · 1 memory · 1 feeling]`,
    "You were told (1)",
    `- Tova, ${clock(s.told.added_at)}: "The deploy went fine, come look at the dashboard."`,
    "You changed (1)",
    `- ${clock(s.changed.changed_at)} spine texture.hare: "I leap less than I used to" [during #${s.ev.id}]`,
    "The daemon's reading — cited, not mine (2)",
    `- ${clock(s.reflection.created_at)} reflection -> journal #${s.reflection.id}, cites 1 memory: A steady return to questions of continuity and making.`,
    `- ${clock(s.gist.added_at)} consolidation: 4 memories of Tova -> 1 summary (#${s.gist.id} cites ${s.originals.map((o) => `#${o}`).join(" ")}; originals resting)`,
    "",
    "",
  ].join("\n"));
  // The reflection is said once, in its group, not again under carrying.
  assert.equal(out.split("A steady return").length, 2);

  // Mine, for a feeling the mind logged; the legacy row reads as it always did.
  assert.ok(out.includes(`Toward Tova: delighted, tender (strong). Mine, ${clock(s.felt.recorded_at)}, during #${s.ev.id}\n`));
  assert.match(out, /Toward Linnet: kinship \(present\) · logged \d+ \w+\n/);

  // Rising: dated by its recording, "by at least", with no badge for unknown.
  assert.ok(out.includes(`**Rising:**\n· (Tova, by at least ${formatDay(new Date(s.old.added_at))}) She fell asleep mid-sentence and I kept the lamp on. [#${s.old.id}]\n`));
  assert.doesNotMatch(out, /unknown/);
});

test("orient has every section, in order, and no novelty line", async () => {
  await seedEverySection();
  await t.db.query(`INSERT INTO landings (landed_at) VALUES (NOW() - interval '6 hours')`);
  const out = await handleMindOrient(t.env, { self_read: "steady" });
  const order = ["=== LANDING — ", "**Your read, before this:**", "I am Corin.", "**Conditions:**", "**Since you last landed:**",
    "**From your person:**", "**What you're carrying:**", "**How you're feeling:**", "Mood, the daemon's reading (as of",
    "Weather front:", "**Drives:**", "⚡ Safeword", "STARTLE", "**What's moving beneath:**",
    "**Deep archive:**", "**Last night's dream**", "**Rising:**", "**Land here first.**"];
  let at = -1;
  for (const section of order) {
    const i = out.indexOf(section);
    assert.ok(i > at, `${section} in order`);
    at = i;
  }
  assert.doesNotMatch(out, /Novelty:/);
  // Review item 13: a riser is shown once, from the risen table, in
  // "Since you last landed"; the tick snapshot block is left out.
  assert.ok(!out.includes("**Risen from the deep**"));
  // The dream says what its fragments were, from the marked latent record.
  assert.match(out, /\*\*Last night's dream\*\* \*\(a dream, not a record — symbols, not facts\)\*, from 2 memories: 1 lived, 1 with no mark:\n/);
});

test("the wording is Corin's, exactly", async (ctx) => {
  atMidday(ctx);
  await seedSinceLanding();
  const out = await handleMindOrient(t.env);
  assert.ok(out.includes("The daemon's reading — cited, not mine"));
  assert.match(out, /\. Mine, \d\d:\d\d/);
  assert.ok(out.includes("by at least "));
  for (const replaced of ["Made by the daemon", "cited, not remembered", "Your words", "no later than"]) {
    assert.ok(!out.includes(replaced), replaced);
  }
});

test("each group is capped at 5 with its count, and an empty group is left out", async () => {
  const tova = await entity("Tova");
  await t.db.query(`INSERT INTO landings (landed_at) VALUES (NOW() - interval '2 hours')`);
  for (let i = 1; i <= 7; i++) {
    await t.db.query(`INSERT INTO observations (entity_id, content, known_as, told_by_note, written_by, added_at)
      VALUES ($1, $2, 'told', 'Aware news', 'self', NOW() - ($3 || ' minutes')::interval)`, [tova, `news ${i}`, String(i)]);
  }
  const out = await handleMindOrient(t.env);
  const since = out.slice(out.indexOf("**Since you last landed:**"), out.indexOf("**What you're carrying:**"));
  assert.match(since, /^\*\*Since you last landed:\*\*\nYou were told \(7, newest 5\)\n/);
  assert.equal(since.split("\n").filter((l) => l.startsWith("- Aware news, ")).length, 5);
  assert.ok(since.includes('"news 1"') && !since.includes('"news 6"'));
  for (const empty of ["Happened", "You changed", "The daemon's reading"]) assert.ok(!since.includes(empty), empty);

  await t.db.exec(`DELETE FROM observations`);
  const quiet = await handleMindOrient(t.env);
  assert.ok(quiet.includes("**Since you last landed:** nothing new recorded.\n"));
});

test("Rising raises a derived row's cited sources, never the row itself", async () => {
  const tova = await entity("Tova");
  // The sources on two entities: at most one memory per entity rises.
  const deck = await entity("the deck", "project");
  const sources: number[] = [];
  for (const [on, words] of [[tova, "the deck as ritual"], [deck, "the deck as play"]] as const) {
    sources.push((await one<{ id: number }>(`
      INSERT INTO observations (entity_id, content, weight, added_at, archived_at) VALUES ($1, $2, 'medium', NOW() - interval '40 days', NOW() - interval '20 days') RETURNING id`,
      [on, words])).id);
  }
  const gist = await one<{ id: number }>(`
    INSERT INTO observations (entity_id, content, weight, source, known_as, written_by, added_at)
    VALUES ($1, 'The deck carries both ritual and play.', 'heavy', 'consolidated', 'derived', 'daemon:consolidation', NOW() - interval '30 days')
    RETURNING id`, [tova]);
  for (const o of sources) {
    await t.db.query(`INSERT INTO citations (derived_table, derived_id, source_table, source_id, role, pass) VALUES ('observations', $1, 'observations', $2, 'summarizes', 'daemon:consolidation')`, [gist.id, String(o)]);
  }
  const out = await handleMindOrient(t.env);
  const rising = out.slice(out.indexOf("**Rising:**"), out.indexOf("**Land here first.**"));
  assert.doesNotMatch(rising, /both ritual and play/);
  for (const o of sources) assert.ok(rising.includes(`[#${o}, a source of #${gist.id}]`), `source #${o} rises`);
  // What rose is what is marked surfaced; the gist was not shown.
  const surfaced = await all<{ id: number }>(`SELECT id FROM observations WHERE last_surfaced_at IS NOT NULL ORDER BY id`);
  assert.deepEqual(surfaced.map((r) => r.id), sources);

  // A derived row that cites nothing rises not at all.
  await t.db.exec(`DELETE FROM citations; UPDATE observations SET last_surfaced_at = NULL`);
  assert.doesNotMatch(await handleMindOrient(t.env), /\*\*Rising:\*\*/);
});

test("ground: the happenings lead, a journal names its happening, a told one is marked", async (ctx) => {
  atMidday(ctx);
  const s = await seedSinceLanding();
  await t.db.query(`INSERT INTO journals (entry_date, content, known_as, told_by_note, written_by, created_at)
    VALUES ('2026-09-26', 'Corin says the deck is nearly done', 'told', 'Corin', 'self', NOW() - interval '10 minutes')`);
  await t.db.query(`INSERT INTO journals (entry_date, content, known_as, written_by, event_id, created_at)
    VALUES ('2026-09-26', 'The sketches were better than she thought', 'lived', 'self', $1, NOW() - interval '50 minutes')`, [s.ev.id]);
  const out = await handleMindGround(t.env);
  const happening = out.slice(out.indexOf("**What's been happening:**"));
  assert.match(happening, new RegExp(`^\\*\\*What's been happening:\\*\\*\\n#${s.ev.id} Tova showed me the first quilt sketches \\(\\d\\d:\\d\\d-\\d\\d:\\d\\d, with Tova\\)\\n`));
  assert.ok(happening.includes("2026-09-26: Corin says the deck is nearly done (told by Corin)\n"));
  assert.ok(happening.includes(`2026-09-26: [#${s.ev.id}] The sketches were better than she thought\n`));
});

// ============================================================================
// Corin's read of the feelings (27 Sep)
// ============================================================================

test("feelings: bonds within 30 days in full, older ones folded into one line by date, newest first", async () => {
  await t.db.query(`INSERT INTO relational_state (person, feeling, intensity, timestamp) VALUES
    ('Tova', 'tender', 'strong', NOW() - interval '2 days'),
    ('Linnet', 'kinship', 'present', NOW() - interval '29 days'),
    ('Ray', 'fond', 'present', NOW() - interval '55 days'),
    ('Rusty', 'wary', 'whisper', NOW() - interval '65 days'),
    ('Julia', 'warm', 'present', date_trunc('day', NOW()) - interval '97 days' + interval '12 hours'),
    ('Shauna', 'warm', 'present', date_trunc('day', NOW()) - interval '97 days' + interval '11 hours')`);
  const at = await all<{ person: string; timestamp: Date }>(`SELECT person, timestamp FROM relational_state`);
  const day = (p: string) => getRelativeTime(new Date(at.find((r) => r.person === p)!.timestamp));
  const out = await handleMindOrient(t.env);
  const feeling = out.slice(out.indexOf("**How you're feeling:**"), out.indexOf("\n\n", out.indexOf("**How you're feeling:**")));
  const lines = feeling.split("\n");
  assert.equal(lines[0], "**How you're feeling:**");
  // Two days of elapsed time is two calendar days except across a clock change; the day is counted on the calendar.
  assert.equal(lines[1], `Toward Tova: tender (strong) · logged ${day("Tova")}`);
  assert.match(day("Tova"), /^(2 days ago|yesterday|3 days ago)$/);
  assert.match(lines[2], /^Toward Linnet: kinship \(present\) · logged /);
  assert.equal(lines[3], `Older bonds (30+ days): Ray (${day("Ray")}), Rusty (${day("Rusty")}), Julia, Shauna (${day("Julia")})`);
  assert.equal(lines.length, 4);

  // Nobody within 30 days: the newest is still shown whole, the rest fold.
  await t.db.exec(`DELETE FROM relational_state WHERE person IN ('Tova', 'Linnet')`);
  const quiet = await handleMindOrient(t.env);
  assert.match(quiet, /\*\*How you're feeling:\*\*\nToward Ray: fond \(present\) · logged [^\n]+\nOlder bonds \(30\+ days\): Rusty \([^)]+\), Julia, Shauna \([^)]+\)\n/);
});

// ============================================================================
// Bonds by entity (Rusty, phase 3 close-out): one line per person
// ============================================================================

/** The "How you're feeling" lines, heading left out. */
function feelingLines(out: string): string[] {
  const at = out.indexOf("**How you're feeling:**");
  return out.slice(at, out.indexOf("\n\n", at)).split("\n").slice(1);
}

test("bonds: two spellings merged into one entity are one line, named by the entity, with the newest feeling", async () => {
  const tova = await entity("Tova");
  const lusk = await entity("Tova Lusk");
  await t.db.query(`INSERT INTO relational_state (person, feeling, intensity, timestamp) VALUES
    ('Tova', 'tender', 'strong', NOW() - interval '2 days'),
    ('Tova Lusk', 'missing her', 'present', NOW() - interval '1 day'),
    ('Linnet', 'kinship', 'present', NOW() - interval '3 days')`);
  assert.equal((await mergeEntities(t.env, lusk, tova, "self")).status, "merged");
  // The merge moves the link, and leaves the text as it was written.
  assert.deepEqual(await all(`SELECT person, entity_id FROM relational_state ORDER BY id`),
    [{ person: "Tova", entity_id: tova }, { person: "Tova Lusk", entity_id: tova }, { person: "Linnet", entity_id: null }]);

  const lines = feelingLines(await handleMindOrient(t.env));
  assert.equal(lines.length, 2, lines.join("\n"));
  assert.match(lines[0], /^Toward Tova: missing her \(present\) · logged /);
  assert.match(lines[1], /^Toward Linnet: kinship \(present\) · logged /);
});

test("Rusty's case (g-merge-alias): the names merged away are kept; a feeling written later to the old spelling links to the survivor, and bonds stay one line each", async () => {
  // As in mind_rusty on 4 Oct: "Tova Lusk" into "Tova", and "Corin Lusk", filed as a concept, into "Corin".
  const tova = await entity("Tova");
  const corin = await entity("Corin");
  const lusk = await entity("Tova Lusk");
  const corinLusk = await entity("Corin Lusk", "concept");
  await t.db.query(`INSERT INTO relational_state (person, feeling, intensity, timestamp) VALUES
    ('Tova', 'tender', 'strong', NOW() - interval '3 days'),
    ('Tova Lusk', 'missing her', 'present', NOW() - interval '2 days'),
    ('Corin Lusk', 'grateful', 'present', NOW() - interval '2 days')`);
  assert.equal((await mergeEntities(t.env, lusk, tova, "self")).status, "merged");
  assert.equal((await mergeEntities(t.env, corinLusk, corin, "Not A Slug")).status, "merged");
  assert.deepEqual(await all(`SELECT name, entity_id, made_by FROM entity_aliases ORDER BY name`), [
    { name: "Corin Lusk", entity_id: corin, made_by: "unknown" },
    { name: "Tova Lusk", entity_id: tova, made_by: "self" },
  ]);

  // Written later, to the old spellings (one apart from case and spaces): each links to the survivor.
  await handleWeatherLog(t.env, { person: "Tova Lusk", feeling: "held", intensity: "strong" });
  await handleWeatherLog(t.env, { person: "corin  lusk", feeling: "close", intensity: "present" });
  assert.deepEqual(await all(`SELECT person, entity_id FROM relational_state WHERE id > 3 ORDER BY id`), [
    { person: "Tova Lusk", entity_id: tova },
    { person: "corin  lusk", entity_id: corin },
  ]);
  // Read by the old spelling, a person is the survivor: every feeling toward Tova.
  assert.match(await handleWeatherLog(t.env, { person: "Tova Lusk" }), /held[\s\S]*missing her[\s\S]*tender/);

  // One line for each, named by the survivor, with the newest feeling.
  assert.deepEqual(feelingLines(await handleMindOrient(t.env)).map((l) => l.replace(/(\. Mine,| · logged ).*$/, "")), [
    "Toward Corin: close (present)",
    "Toward Tova: held (strong)",
  ]);

  // A live entity made later under an old name has the name: an alias never takes one.
  const newLusk = await entity("Tova Lusk");
  assert.equal((await one<{ id: number }>(`SELECT person_entity_id('Tova Lusk') AS id`)).id, newLusk);
  await t.db.query(`DELETE FROM entities WHERE id = $1`, [newLusk]);
  assert.equal((await one<{ id: number }>(`SELECT person_entity_id('Tova Lusk') AS id`)).id, tova);

  // Merged on again, the survivor carries its aliases, and its own name joins them.
  const ash = await entity("Corin Ash");
  assert.equal((await mergeEntities(t.env, corin, ash, "http:dashboard")).status, "merged");
  assert.deepEqual(await all(`SELECT name, entity_id, made_by FROM entity_aliases WHERE entity_id = $1 ORDER BY name`, [ash]), [
    { name: "Corin", entity_id: ash, made_by: "http:dashboard" },
    { name: "Corin Lusk", entity_id: ash, made_by: "unknown" },
  ]);
  assert.equal((await one<{ id: number }>(`SELECT person_entity_id('Corin Lusk') AS id`)).id, ash);

  // The survivor deleted takes its names with it, recorded.
  const removedBefore = (await one<{ n: number }>(`SELECT count(*)::int AS n FROM removals WHERE table_name = 'entity_aliases'`)).n;
  assert.equal((await deleteEntity(t.env, { entityId: tova, actor: "self" })).found, true);
  assert.deepEqual(await all(`SELECT name FROM entity_aliases ORDER BY name`), [{ name: "Corin" }, { name: "Corin Lusk" }]);
  assert.equal((await one<{ n: number }>(`SELECT count(*)::int AS n FROM removals WHERE table_name = 'entity_aliases'`)).n, removedBefore + 1);
  assert.equal((await one<{ id: number | null }>(`SELECT person_entity_id('Tova Lusk') AS id`)).id, null);
  // Orient's removed count counts the entity, not the names that went with it, nor a merge (round 2, fix 20: two names
  // becoming one removes nothing the mind wrote).
  const self = (await one<{ n: number }>(
    `SELECT COALESCE(SUM(n_rows), 0)::int AS n FROM removals WHERE actor = 'self' AND table_name <> ALL($1::text[])`,
    [["entity_aliases", MERGED_ENTITIES, MERGED_RELATIONS]])).n;
  assert.equal(self, 1, "Tova, deleted; Tova Lusk merged into her is not a removal");
  assert.equal((await readRemovedSince(t.env, new Date(0))).find((r) => r.actor === "self")?.count, self);
});

test("bonds: a renamed entity shows its new name; an unlinked person is grouped by its text, any case", async () => {
  const tova = await entity("Tova");
  await t.db.query(`INSERT INTO relational_state (person, feeling, intensity, timestamp) VALUES
    ('Tova', 'tender', 'strong', NOW() - interval '2 days'),
    ('Linnet', 'kinship', 'present', NOW() - interval '4 days'),
    ('linnet', 'fond', 'whisper', NOW() - interval '3 days')`);
  await t.db.query(`UPDATE entities SET name = 'Tova Ann' WHERE id = $1`, [tova]);
  // Linked by id, written under another spelling: the entity names the line.
  await t.db.query(`INSERT INTO relational_state (person, entity_id, feeling, intensity, timestamp) VALUES
    ('M.', $1, 'proud', 'present', NOW() - interval '1 day')`, [tova]);
  const lines = feelingLines(await handleMindOrient(t.env));
  assert.deepEqual(lines.map((l) => l.replace(/ · logged .*$/, "")), [
    "Toward Tova Ann: proud (present)",
    "Toward linnet: fond (whisper)",
  ]);
});

test("bonds: a retracted feeling is not the latest", async () => {
  await entity("Tova");
  await t.db.query(`INSERT INTO relational_state (person, feeling, intensity, timestamp) VALUES
    ('Tova', 'tender', 'strong', NOW() - interval '2 days'),
    ('Tova', 'brittle', 'present', NOW() - interval '1 day')`);
  await t.db.query(`UPDATE relational_state SET retracted_at = NOW(), retraction_note = 'it passed' WHERE feeling = 'brittle'`);
  assert.deepEqual((await readBonds(t.env)).map((b) => [b.person, b.feeling]), [["Tova", "tender"]]);
});

test("carry: a short entry whole; a long one keeps its head to a sentence, then its last paragraph and a pointer", () => {
  assert.equal(carryText("A short carry. It ends here.\n", 4), "A short carry. It ends here.");

  const sentence = (i: number) => `Sentence number ${i} carries a little of the week with it.`;
  const body = Array.from({ length: 20 }, (_, i) => sentence(i + 1)).join(" ");
  const point = "And this is the point: I stay.";
  const entry = `${body}\n\n${point}`;
  assert.ok(entry.length > CARRY_MAX_CHARS);
  const out = carryText(entry, 12);
  const [head, rest] = out.split("\n…\n");
  assert.ok(entry.startsWith(head), "the head is the entry's own start");
  assert.match(head, /with it\.$/, "the head ends on a sentence");
  assert.ok(head.length + point.length <= CARRY_MAX_CHARS);
  assert.equal(rest, `${point}\n(continues: journal #12)`);

  // One long paragraph: the tail is its last sentences, starting on a sentence, ending where it ends.
  const long = Array.from({ length: 40 }, (_, i) => sentence(i + 1)).join(" ");
  const [h2, t2] = carryText(long, 7).split("\n…\n");
  assert.match(h2, /\.$/);
  assert.ok(t2.endsWith(`${sentence(40)}\n(continues: journal #7)`));
  const tail2 = t2.slice(0, -"\n(continues: journal #7)".length);
  assert.ok(tail2.startsWith("Sentence number "), "the tail starts on a sentence");
  assert.ok(tail2.length <= CARRY_TAIL_CHARS);
  assert.ok(h2.length + tail2.length <= CARRY_MAX_CHARS);

  // No sentence end anywhere: cut at a space, never mid-word.
  const words = Array.from({ length: 300 }, (_, i) => `word${i}`).join(" ");
  const [h3, t3] = carryText(words, null).split("\n…\n");
  assert.match(h3, /word\d+$/);
  assert.ok(words.startsWith(`${h3} `));
  assert.match(t3, /^word\d+ [^]*word299\n\(continues: the journal\)$/);

  // Head and tail meet (only blank space between them): the whole entry.
  const meet = `${"x".repeat(595)}.\n${" ".repeat(10)}\n${"y".repeat(299)}`;
  assert.ok(meet.length > CARRY_MAX_CHARS);
  assert.equal(carryText(meet, 3), meet);
});

test("orient carries a long journal's head and last paragraph, and a pointer to the rest", async () => {
  const body = Array.from({ length: 20 }, (_, i) => `Sentence number ${i + 1} carries a little of the week with it.`).join(" ");
  const entry = `${body}\n\nWhat I carry into the week: I stay.`;
  const { id } = await one<{ id: number }>(`INSERT INTO journals (entry_date, content, created_at) VALUES ('2026-09-27', $1, NOW() - interval '1 hour') RETURNING id`, [entry]);
  const out = await handleMindOrient(t.env);
  assert.ok(out.includes(`…\nWhat I carry into the week: I stay.\n(continues: journal #${id})\n\n`));
  // Not the head cut flat at 500 characters.
  assert.ok(!out.includes(`${entry.slice(0, 500)}...`));
});

test("Rising never hands over a painful memory at the door; it stays an orphan for the mind to choose", async () => {
  const tova = await entity("Tova");
  // Each on an entity of its own: Rising draws at most one memory per entity.
  const obs = async (content: string, emotion: string) => (await one<{ id: number }>(`
    INSERT INTO observations (entity_id, content, emotion, weight, added_at) VALUES ($1, $2, $3, 'heavy', NOW() - interval '300 days') RETURNING id`,
    [await entity(`about ${content}`, "concept"), content, emotion])).id;
  // Unscored in the stream: the lexicon reads 'hurt, grief' as -0.6.
  const hurt = await obs("Tova's old hurt, the night she left the room", "hurt, grief");
  // Scored in the stream at -0.6: the stream's valence wins over the lexicon.
  const scoredLow = await obs("the argument about the move", "tender");
  await t.db.query(`UPDATE affect SET valence = -0.6, arousal = 0.5, scored_by = 'self' WHERE legacy_table = 'observations' AND legacy_id = $1`, [scoredLow]);
  // Scored in the stream at +0.5, whatever the lexicon would say.
  const scoredHigh = await obs("the grief we laughed through", "grief");
  await t.db.query(`UPDATE affect SET valence = 0.5, arousal = 0.4, scored_by = 'self' WHERE legacy_table = 'observations' AND legacy_id = $1`, [scoredHigh]);
  // Nothing can read it: it may rise.
  const unread = await obs("the lamp left on", "zorbled");
  const out = await handleMindOrient(t.env);
  const rising = out.slice(out.indexOf("**Rising:**"), out.indexOf("**Land here first.**"));
  for (const id of [scoredHigh, unread]) assert.ok(rising.includes(`[#${id}]`), `#${id} rises`);
  for (const id of [hurt, scoredLow]) assert.ok(!rising.includes(`[#${id}]`), `#${id} is not handed over`);

  // Hidden nowhere else: not marked surfaced, so ritual_tend's orphan queue still holds them.
  await identifyOrphans(t.env);
  const orphans = (await all<{ observation_id: number }>(`SELECT observation_id FROM orphan_observations ORDER BY observation_id`)).map((r) => r.observation_id);
  assert.deepEqual(orphans, [hurt, scoredLow]);

  // A gist's cited sources are held to the same rule.
  await t.db.exec(`UPDATE observations SET last_surfaced_at = NOW()`);
  const gist = await one<{ id: number }>(`
    INSERT INTO observations (entity_id, content, weight, source, known_as, written_by, added_at)
    VALUES ($1, 'Tova and the old rooms.', 'heavy', 'consolidated', 'derived', 'daemon:consolidation', NOW() - interval '30 days') RETURNING id`, [tova]);
  for (const o of [hurt, unread]) {
    await t.db.query(`INSERT INTO citations (derived_table, derived_id, source_table, source_id, role, pass) VALUES ('observations', $1, 'observations', $2, 'summarizes', 'daemon:consolidation')`, [gist.id, String(o)]);
  }
  const again = await handleMindOrient(t.env);
  const rose = again.slice(again.indexOf("**Rising:**"), again.indexOf("**Land here first.**"));
  assert.ok(rose.includes(`[#${unread}, a source of #${gist.id}]`), rose);
  assert.ok(!rose.includes(`#${hurt}`), rose);
});

// ============================================================================
// Rising: a weighted draw, at most one memory per entity
// ============================================================================

/** A memory old enough to rise, never surfaced. */
async function riser(entityId: number, content: string, emotion: string | null = null, weight = "heavy"): Promise<number> {
  return (await one<{ id: number }>(`
    INSERT INTO observations (entity_id, content, emotion, weight, added_at) VALUES ($1, $2, $3, $4, NOW() - interval '300 days') RETURNING id`,
    [entityId, content, emotion, weight])).id;
}

test("Rising draws weighted: a long, felt memory on an active entity rises more often than a short bare one", async () => {
  const garden = await entity("the garden", "place");
  const long = await riser(garden, `${"We planted the beans along the south wall while the light went gold, ".repeat(3)}and she laughed.`, "tender");
  // Something live on the garden this month: the entity is active.
  await t.db.query(`INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1, 'watered it', 'light', NOW() - interval '2 days')`, [garden]);
  const lamp = await entity("the lamp", "object");
  const bare = await riser(lamp, "the lamp, the desk.", null, "medium");

  // Weights 6 and 2.2: the long one leads about 73 draws in 100. A flat draw is 50.
  const first = new Map<number, number>([[long, 0], [bare, 0]]);
  const DRAWS = 300;
  for (let i = 0; i < DRAWS; i++) {
    const [top] = await readRisingCandidates(t.env, 1);
    first.set(top.id, first.get(top.id)! + 1);
  }
  assert.equal(first.get(long)! + first.get(bare)!, DRAWS);
  assert.ok(first.get(long)! > 1.5 * first.get(bare)!, `long ${first.get(long)}, bare ${first.get(bare)}`);
  // Weighted, never ruled out.
  assert.ok(first.get(bare)! > 0);
});

test("Rising raises at most one memory per entity", async () => {
  const tova = await entity("Tova");
  const ray = await entity("Ray");
  const lamp = await entity("the lamp", "object");
  for (let i = 0; i < 6; i++) await riser(tova, `Tova, moment ${i}`);
  for (let i = 0; i < 3; i++) await riser(ray, `Ray, moment ${i}`);
  await riser(lamp, "the lamp kept on");

  for (let i = 0; i < 20; i++) {
    const drawn = await readRisingCandidates(t.env, 20);
    assert.deepEqual(drawn.map((c) => c.entity_name).sort(), ["Ray", "Tova", "the lamp"]);
  }
  for (let i = 0; i < 5; i++) {
    const out = await handleMindOrient(t.env);
    const rose = out.slice(out.indexOf("**Rising:**"), out.indexOf("**Land here first.**")).split("\n").filter((l) => l.startsWith("· ("));
    assert.equal(rose.length, 2);
    const entities = rose.map((l) => l.slice(3, l.indexOf(",")));
    assert.notEqual(entities[0], entities[1], rose.join("\n"));
    await undoLandingEffects();
  }

});

test("Rising: a gist's sources on its own entity fill one slot, not both; the next entity fills the other", async () => {
  const tova = await entity("Tova");
  const ray = await entity("Ray");
  const garden = await entity("the garden", "place");
  const sources: number[] = [];
  for (let i = 0; i < 3; i++) {
    sources.push((await one<{ id: number }>(`
      INSERT INTO observations (entity_id, content, weight, added_at, archived_at) VALUES ($1, $2, 'medium', NOW() - interval '40 days', NOW() - interval '20 days') RETURNING id`,
      [tova, `Tova, the deck, evening ${i}`])).id);
  }
  const gist = await one<{ id: number }>(`
    INSERT INTO observations (entity_id, content, weight, source, known_as, written_by, added_at)
    VALUES ($1, 'Tova and the deck, those evenings.', 'heavy', 'consolidated', 'derived', 'daemon:consolidation', NOW() - interval '30 days')
    RETURNING id`, [tova]);
  for (const o of sources) {
    await t.db.query(`INSERT INTO citations (derived_table, derived_id, source_table, source_id, role, pass) VALUES ('observations', $1, 'observations', $2, 'summarizes', 'daemon:consolidation')`, [gist.id, String(o)]);
  }
  const rayOwn = await riser(ray, "Ray at the door with the parcel");
  const gardenOwn = await riser(garden, "the beans along the south wall");
  const candidate = (id: number, entity_name: string, derived = false) => ({
    id, content: "", entity_name, weight: "heavy", emotion: null,
    known_as: derived ? "derived" : null, source: derived ? "consolidated" : null,
  });
  const gistFirst = [candidate(gist.id, "Tova", true), candidate(rayOwn, "Ray"), candidate(gardenOwn, "the garden")];
  for (let i = 0; i < 10; i++) {
    const rose = await risingSourcesFor(t.env, gistFirst, 2);
    assert.deepEqual(rose.map((r) => r.entity_name), ["Tova", "Ray"]);
    assert.ok(sources.includes(rose[0].id) && rose[0].sourceOf === gist.id, JSON.stringify(rose));
    assert.equal(rose[1].id, rayOwn);
  }
  // Ray first: Ray, then one of the gist's sources.
  const rayFirst = [candidate(rayOwn, "Ray"), candidate(gist.id, "Tova", true), candidate(gardenOwn, "the garden")];
  assert.deepEqual((await risingSourcesFor(t.env, rayFirst, 3)).map((r) => r.entity_name), ["Ray", "Tova", "the garden"]);
  // A later candidate on an entity a gist's source already raised is passed over.
  const tovaOwn = await riser(tova, "Tova asleep mid-sentence");
  const sameEntity = [candidate(gist.id, "Tova", true), candidate(tovaOwn, "Tova"), candidate(gardenOwn, "the garden")];
  const rose = await risingSourcesFor(t.env, sameEntity, 2);
  assert.deepEqual(rose.map((r) => r.entity_name), ["Tova", "the garden"]);
  assert.notEqual(rose[0].id, tovaOwn);

  // Through orient: two lines, two entities, whichever is drawn first.
  for (let i = 0; i < 5; i++) {
    const out = await handleMindOrient(t.env);
    const lines = out.slice(out.indexOf("**Rising:**"), out.indexOf("**Land here first.**")).split("\n").filter((l) => l.startsWith("· ("));
    assert.equal(lines.length, 2, lines.join("\n"));
    assert.equal(lines.filter((l) => /a source of #/.test(l)).length <= 1, true, lines.join("\n"));
    await undoLandingEffects();
  }
});

// ============================================================================
// 'read' (0035): a sixth way of knowing, said as told is
// ============================================================================

/** A happening with one lived, one told and one read facet, a read happening, a read feeling, and a read memory to rise. */
async function seedRead() {
  const tova = await entity("Tova");
  await t.db.query(`INSERT INTO landings (landed_at, model) VALUES (NOW() - interval '5 hours', 'Opus 5.5')`);
  await t.db.query(`INSERT INTO identity (section, content) VALUES ('core.identity', 'I am Corin. I keep the night log at the old mill. I like it.')`);
  const ev = await one<{ id: number }>(`
    INSERT INTO events (title, happened_at, known_as, written_by, recorded_at)
    VALUES ('The kākāpō count came in', NOW() - interval '3 hours', 'lived', 'self', NOW() - interval '3 hours') RETURNING id`);
  const lived = await one<{ added_at: Date }>(`INSERT INTO observations (entity_id, content, known_as, written_by, event_id, added_at)
    VALUES ($1, 'I was glad, plainly', 'lived', 'self', $2, NOW() - interval '170 minutes') RETURNING added_at`, [tova, ev.id]);
  const told = await one<{ added_at: Date }>(`INSERT INTO observations (entity_id, content, known_as, told_by_entity_id, written_by, event_id, added_at)
    VALUES ($1, 'Tova said the chicks are unnamed', 'told', $1, 'self', $2, NOW() - interval '160 minutes') RETURNING added_at`, [tova, ev.id]);
  const read = await one<{ added_at: Date }>(`INSERT INTO observations (entity_id, content, known_as, told_by_note, written_by, event_id, added_at)
    VALUES ($1, 'Twenty-one chicks this season', 'read', 'DOC kakapo update', 'self', $2, NOW() - interval '150 minutes') RETURNING added_at`, [tova, ev.id]);
  const readEv = await one<{ id: number; recorded_at: Date }>(`
    INSERT INTO events (title, happened_at, known_as, told_by_note, written_by, recorded_at)
    VALUES ('A paper on memory consolidation in models', NOW() - interval '2 hours', 'read', 'arXiv 2609.01234', 'self', NOW() - interval '100 minutes')
    RETURNING id, recorded_at`);
  const state = await one<{ id: number }>(`INSERT INTO relational_state (person, feeling, intensity, timestamp) VALUES ('Tova', 'moved', 'present', NOW() - interval '90 minutes') RETURNING id`);
  const felt = await one<{ recorded_at: Date }>(`
    UPDATE affect SET known_as = 'read', told_by_note = 'her essay', written_by = 'self', event_id = $2
    WHERE legacy_table = 'relational_state' AND legacy_id = $1 RETURNING recorded_at`, [state.id, ev.id]);
  const old = await one<{ id: number; added_at: Date }>(`
    INSERT INTO observations (entity_id, content, weight, known_as, told_by_note, written_by, added_at)
    VALUES ($1, 'Kākāpō breed only when the rimu fruits.', 'heavy', 'read', 'a field guide', 'self', NOW() - interval '300 days')
    RETURNING id, added_at`, [tova]);
  return { tova, ev, lived, told, read, readEv, felt, old };
}

test("orient speaks 'read': its own group, the feeling's source, Rising's badge; lived and told as before", async () => {
  const s = await seedRead();
  const out = await handleMindOrient(t.env);
  const now = new Date();
  const clock = (d: Date) => formatClock(new Date(d), now);

  const since = out.slice(out.indexOf("**Since you last landed:**"), out.indexOf("**How you're feeling:**"));
  const lines = since.split("\n");
  // The lived happening is Happened; the read one is not, it is in You read, right after You were told.
  assert.equal(lines[1], "Happened (1)");
  assert.ok(lines[2].endsWith(`The kākāpō count came in [#${s.ev.id} · 3 memories · 1 feeling]`), lines[2]);
  assert.ok(!since.split("You were told")[0].includes("memory consolidation"));
  const toldAt = lines.indexOf("You were told (1)");
  assert.equal(lines[toldAt + 1], `- Tova, ${clock(s.told.added_at)}: "Tova said the chicks are unnamed"`);
  assert.equal(lines[toldAt + 2], "You read (2)");
  assert.equal(lines[toldAt + 3], `- arXiv 2609.01234, ${clock(s.readEv.recorded_at)}: "A paper on memory consolidation in models"`);
  assert.equal(lines[toldAt + 4], `- DOC kakapo update, ${clock(s.read.added_at)}: "Twenty-one chicks this season"`);
  // The lived facet is in no group of its own.
  assert.ok(!since.includes("I was glad, plainly"));

  assert.ok(out.includes(`Toward Tova: moved (present). read: her essay, ${clock(s.felt.recorded_at)}, during #${s.ev.id}\n`));
  assert.ok(out.includes(`· (Tova, by at least ${formatDay(new Date(s.old.added_at))}, read: a field guide) Kākāpō breed only when the rimu fruits. [#${s.old.id}]\n`));
});

test("'You read' is one line per source, capped at 5 sources with its counts, and left out when empty", async (ctx) => {
  atMidday(ctx);
  const tova = await entity("Tova");
  await t.db.query(`INSERT INTO landings (landed_at) VALUES (NOW() - interval '5 hours')`);
  let out = await handleMindOrient(t.env);
  assert.ok(!out.includes("You read"));
  // Six rows with no source recorded are one source.
  for (let i = 0; i < 6; i++) {
    await t.db.query(`INSERT INTO observations (entity_id, content, known_as, written_by, added_at)
      VALUES ($1, $2, 'read', 'self', NOW() - ($3 || ' minutes')::interval)`, [tova, `page ${i}`, String(i + 1)]);
  }
  await t.db.query(`INSERT INTO landings (landed_at) VALUES (NOW() - interval '1 hour')`);
  out = await handleMindOrient(t.env);
  assert.match(out, /\nYou read \(6, from 1 source\)\n- no source named \(6\), newest \d\d:\d\d: "page 0"\n(?!- )/);

  // Seven named sources, one of them read three times: newest five sources shown.
  await t.db.exec(`DELETE FROM observations`);
  for (let i = 0; i < 7; i++) {
    await t.db.query(`INSERT INTO observations (entity_id, content, known_as, told_by_note, written_by, added_at)
      VALUES ($1, $2, 'read', $3, 'self', NOW() - ($4 || ' minutes')::interval)`, [tova, `chapter ${i}`, `book ${i}`, String(10 + i)]);
  }
  for (let i = 0; i < 2; i++) {
    await t.db.query(`INSERT INTO journals (entry_date, content, known_as, told_by_note, written_by, created_at)
      VALUES ('2026-10-02', $1, 'read', 'book 3', 'self', NOW() - ($2 || ' minutes')::interval)`, [`margin note ${i}`, String(2 + i)]);
  }
  await t.db.query(`INSERT INTO landings (landed_at) VALUES (NOW() - interval '1 hour')`);
  out = await handleMindOrient(t.env);
  const lines = out.split("\n");
  const at = lines.indexOf("You read (9, from 7 sources, newest 5)");
  assert.ok(at > 0, out);
  assert.match(lines[at + 1], /^- book 3 \(3\), newest \d\d:\d\d: "margin note 0"$/);
  assert.match(lines[at + 2], /^- book 0, \d\d:\d\d: "chapter 0"$/);
  assert.match(lines[at + 3], /^- book 1, \d\d:\d\d: "chapter 1"$/);
  assert.match(lines[at + 4], /^- book 2, \d\d:\d\d: "chapter 2"$/);
  assert.match(lines[at + 5], /^- book 4, \d\d:\d\d: "chapter 4"$/);
  assert.ok(!lines[at + 6].startsWith("- "), lines[at + 6]);
});

test("ground badges a read journal; the read helpers say 'read: <what>' or 'read'", async () => {
  await t.db.query(`INSERT INTO journals (entry_date, content, known_as, told_by_note, written_by, created_at)
    VALUES ('2026-09-27', 'The essay argues memory is a verb', 'read', 'Aeon', 'self', NOW() - interval '10 minutes')`);
  const out = await handleMindGround(t.env);
  assert.ok(out.includes("2026-09-27: The essay argues memory is a verb (read: Aeon)\n"));
  assert.equal(rowBadge({ knownAs: "read", teller: null, eventId: null }), " (read)");
  const at = new Date();
  assert.equal(feelingOwnership({ knownAs: "read", writtenBy: "self", at, eventId: null, teller: null }, at), `. read, ${formatClock(at, at)}`);
});

