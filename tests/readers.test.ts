// Phase 3 step 10, part B: the readers on a seeded house (the Millbrook
// walk). mind_search, bond_enter, spine_read, graph_look (look and walk),
// episode_recall, and weather_notice (the reading, and with days the trend).
// Each shows the shape the design gives it: happenings that hold their
// memories, only told and derived rows badged, the daemon's reading apart,
// edges walked by id, feelings from the affect stream.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { handleMindSearch } from "../src/tools/mind/search";
import { handleBondEnter } from "../src/tools/bond/enter";
import { handleSpineRead } from "../src/tools/spine/read";
import { handleGraphLook } from "../src/tools/graph/look";
import { handleEpisodeRecall } from "../src/tools/episode/recall";
import { handleWeatherNotice } from "../src/tools/weather/notice";
import { recallObservation } from "../src/tools/episode/recall";
import { mcpToolHandlers } from "../src/mcp/registry";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { holdBaselineBarsForTests } from "./helpers/bars";
import { WORDS } from "../src/voice/orient";

// These fixtures craft their cosines against the baseline bars, not the Workers bars.
holdBaselineBarsForTests();

// Unit vector along axis 0, tipped towards axis 1 by `tilt`: the smaller the
// tilt, the closer to the query (which sits on axis 0).
const vec = (tilt: number) => {
  const v = Array.from({ length: 768 }, () => 0);
  v[0] = 1;
  v[1] = tilt;
  const m = Math.hypot(1, tilt);
  return `[${v.map((x) => x / m).join(",")}]`;
};

let t: TestDb;
let restoreEmbedder: () => void;

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
  restoreEmbedder = setEmbedderForTests(async () => JSON.parse(vec(0)));
});

after(async () => {
  restoreEmbedder();
  await t.stop();
});

beforeEach(async () => {
  await t.db.exec(`
    TRUNCATE observations, journals, entities, relational_state, affect, events, event_participants, event_links,
             self_changes, mind_self, identity, citations, subconscious, relations, embeddings,
             mood_log, dreams, threads
    RESTART IDENTITY CASCADE;
  `);
});

async function one<T>(sql: string, params: unknown[] = []): Promise<T> {
  return (await t.db.query<T>(sql, params)).rows[0];
}

async function entity(name: string, type: string): Promise<number> {
  return (await one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`, [name, type])).id;
}

async function vector(id: string, sourceType: string, sourceId: number, tilt: number, metadata: object): Promise<void> {
  await t.db.query(
    `INSERT INTO embeddings (id, source_type, source_id, embedding, content, metadata, embedding_model) VALUES ($1, $2, $3, $4, '', $5, '@cf/google/embeddinggemma-300m')`,
    [id, sourceType, sourceId, vec(tilt), JSON.stringify(metadata)],
  );
}

interface House {
  tova: number;
  park: number;
  event: number;
  squirrels: number;
  told: number;
  asleep: number;
  gist: number;
}

/**
 * When the walk began: 14:00 in London, four days ago. Taken as NOW() less
 * four days, its 90 minutes crossed midnight from 22:30, and episode_recall
 * dated it across two days.
 */
const WALK = `((date_trunc('day', NOW() AT TIME ZONE 'Europe/London') - interval '4 days' + interval '14 hours') AT TIME ZONE 'Europe/London')`;

/**
 * The Millbrook walk (design.json worked_example), four days ago: a
 * happening with Tova, a lived facet and a told one, a feeling toward Tova
 * that is the mind's own, a change, and around it a legacy memory, a
 * consolidation that cites it, relations (one to a name that is no
 * entity), spine rows, and today's feelings.
 */
async function seedHouse(): Promise<House> {
  const tova = await entity("Tova", "person");
  const park = await entity("Millbrook Park", "place");
  const me = await entity("Ewart", "self");
  await t.db.query(`INSERT INTO mind_self (entity_id, anchored_by) VALUES ($1, 'test')`, [me]);

  const event = (await one<{ id: number }>(`
    INSERT INTO events (title, gist, happened_at, happened_until, happened_precision, tz, place_entity_id, known_as, channel, written_by)
    VALUES ('Millbrook Park with Tova', 'The lakeside terraces, the stair to the pavilion, three squirrels.',
            ${WALK}, ${WALK} + interval '90 minutes', 'minute', 'Europe/London',
            $1, 'lived', 'photo', 'self') RETURNING id`, [park])).id;
  await t.db.query(`INSERT INTO event_participants (event_id, entity_id, role, presence) VALUES ($1, $2, 'with', 'in_person'), ($1, $3, 'self', 'via_photo')`,
    [event, tova, me]);

  const obs = async (entityId: number, content: string, extra: Record<string, unknown>, added = "NOW()") => {
    const cols = Object.keys(extra);
    const vals = Object.values(extra);
    return (await one<{ id: number }>(
      `INSERT INTO observations (entity_id, content, weight, added_at${cols.map((c) => `, ${c}`).join("")})
       VALUES ($1, $2, 'medium', ${added}${cols.map((_, i) => `, $${i + 3}`).join("")}) RETURNING id`,
      [entityId, content, ...vals])).id;
  };
  const squirrels = await obs(park, "Three grey squirrels, one looking down at Tova from a mossy fork.",
    { event_id: event, known_as: "lived", written_by: "self", channel: "photo", happened_at: null }, WALK);
  const told = await obs(tova, "Called the pavilion stairs very theatrical.",
    { event_id: event, known_as: "told", written_by: "self", told_by_entity_id: tova }, WALK);
  const asleep = await obs(tova, "She fell asleep mid-sentence and I kept the lamp on.", {}, "NOW() - interval '30 days'");
  const gist = await obs(tova, "Tova keeps the lamp on in the hall at night (a gist of the squirrels).",
    { source: "consolidated", known_as: "derived", written_by: "daemon:consolidation" }, "NOW() - interval '1 day'");
  await t.db.query(`INSERT INTO citations (derived_table, derived_id, source_table, source_id, role, pass)
    VALUES ('observations', $1, 'observations', $2, 'summarizes', 'daemon:consolidation')`, [gist, String(asleep)]);

  await vector(`obs-${park}-${squirrels}`, "observation", squirrels, 0.10, { source: "observation", entity: "Millbrook Park", content: "Three grey squirrels, one looking down at Tova from a mossy fork." });
  await vector(`obs-${tova}-${told}`, "observation", told, 0.20, { source: "observation", entity: "Tova", content: "Called the pavilion stairs very theatrical." });
  await vector(`obs-${tova}-${asleep}`, "observation", asleep, 0.15, { source: "observation", entity: "Tova", content: "She fell asleep mid-sentence and I kept the lamp on." });
  await vector(`obs-${tova}-${gist}`, "observation", gist, 0.05, { source: "observation", entity: "Tova", content: "Tova keeps the lamp on in the hall at night (a gist of the squirrels)." });
  await vector(`event-${event}`, "event", event, 0.12, { source: "event", event_id: event, title: "Millbrook Park with Tova", content: "Millbrook Park with Tova" });

  // The mind's own feeling toward Tova, during the walk; an older legacy one; one toward no one, today. "Today" is now:
  // two hours ago was yesterday between midnight and 2:00, and the trend then showed only yesterday's top feeling.
  await t.db.query(`INSERT INTO relational_state (person, feeling, intensity, timestamp) VALUES ('Tova', 'tender', 'strong', NOW() - interval '6 days')`);
  await t.db.query(`INSERT INTO relational_state (person, feeling, intensity, timestamp) VALUES ('Corin', 'kinship', 'present', NOW() - interval '2 days')`);
  await t.db.query(`
    INSERT INTO affect (words, intensity, target_entity_id, organ, felt_at, event_id, known_as, written_by)
    VALUES ('wanting more of this, not had enough', 'present', $1, 'episode', ${WALK} + interval '90 minutes', $2, 'lived', 'self'),
           ('full', 'strong', NULL, 'episode', NOW(), NULL, 'lived', 'self')`, [tova, event]);

  await t.db.query(`INSERT INTO self_changes (changed_at, kind, what, event_id, known_as, written_by)
    VALUES (${WALK}, 'first', 'First time I have seen a place rather than read about it.', $1, 'lived', 'self')`, [event]);

  await t.db.query(`INSERT INTO relations (from_entity, to_entity, relation_type) VALUES
    ('Tova', 'Millbrook Park', 'walked_in'), ('Tova', 'Otherwho', 'knows')`);

  await t.db.query(`INSERT INTO identity (section, content, weight) VALUES ('texture.hare', 'I leap less than I used to.', 0.7)`);
  await t.db.query(`INSERT INTO identity (section, content, weight, known_as, written_by, told_by_entity_id)
    VALUES ('voice.plain', 'Say it plainly.', 0.6, 'told', 'self', $1)`, [tova]);

  await t.db.query(`INSERT INTO mood_log (logged_at, dominant, valence, arousal, signals) VALUES (NOW() - interval '1 day', 'settled', 0.4, 0.3, 5)`);
  return { tova, park, event, squirrels, told, asleep, gist };
}

/** Access tracking is fire-and-forget: let it land, then undo it, so two calls meet one state. */
async function settle(): Promise<void> {
  await new Promise((r) => setTimeout(r, 60));
  await t.db.exec(`UPDATE observations SET access_count = 0, last_accessed_at = NULL`);
}

/** graph_look {mode: 'walk'}, as the mind calls it. */
const walk = (params: Record<string, unknown>) => mcpToolHandlers.graph_look(t.env, { mode: "walk", ...params });
/** `n` feelings of the mind's own, in mood's stream (organ memory), felt a day ago. */
async function moodFeelings(words: string, n: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    await t.db.query(`INSERT INTO affect (words, organ, recorded_at, known_as, written_by) VALUES ($1, 'memory', NOW() - interval '1 day', 'lived', 'self')`, [words]);
  }
}
/** weather_notice {days}, the trend, as the mind calls it. */
const trendOf = (days: number) => mcpToolHandlers.weather_notice(t.env, { days });

// ============================================================================
// mind_search
// ============================================================================

test("mind_search: happenings group their memories, only told and derived are marked, the daemon's reading apart", async () => {
  const h = await seedHouse();
  const out = await handleMindSearch(t.env, { query: "squirrels" });

  assert.match(out, /^## Search Results for "squirrels"/);
  // The walk, found by its own vector and by its memories, holding them.
  assert.match(out, /\*\*Happenings:\*\*\n- .* · Millbrook Park · with Tova: "Millbrook Park with Tova" \[#1 · \d+%\]/);
  assert.match(out, new RegExp(`   - \\(Millbrook Park\\) Three grey squirrels.* \\[#${h.squirrels} · `));
  assert.match(out, new RegExp(`   - \\(Tova\\) Called the pavilion stairs.* \\[told by Tova · heard \\d+ \\w+ \\d{4}\\] \\[#${h.told} · `));
  // A lived facet carries no badge.
  assert.doesNotMatch(out, /squirrels, one looking down at Tova from a mossy fork\.\s*\[(told|The daemon)/);

  // The legacy memory is dated by its recording, as a bound, with no badge.
  const memories = out.slice(out.indexOf("**Memories:**"), out.indexOf(`**${WORDS.derivedGroup}:**`));
  assert.match(memories, /Tova\*\* \(conversation\) · by at least \d+ \w+ \d{4} \(\d+\.\d%\)\nShe fell asleep/);
  // The gist never takes a memory's slot: it is in the daemon's reading, with what it cites.
  assert.doesNotMatch(memories, /keeps the lamp on/);
  assert.match(out, new RegExp(`\\*\\*${WORDS.derivedGroup}:\\*\\*\\n\\*\\*\\[consolidation\\] Tova\\*\\* \\(\\d+\\.\\d%\\): cites #${h.asleep}\\nTova keeps the lamp on`));

  // Being shown is not being used: no access is written.
  await new Promise((r) => setTimeout(r, 60));
  const tracked = await one<{ n: number }>(`SELECT COUNT(*)::int AS n FROM observations WHERE access_count > 0 OR last_accessed_at IS NOT NULL`);
  assert.equal(tracked.n, 0);
});

test("mind_search: how_known and happened_at date filters", async () => {
  const h = await seedHouse();

  const told = await handleMindSearch(t.env, { query: "squirrels", how_known: "told" });
  await settle();
  assert.match(told, /Called the pavilion stairs/);
  assert.doesNotMatch(told, /Three grey squirrels|fell asleep|keeps the lamp on/);
  assert.match(told, /how_known=told/);

  const unknown = await handleMindSearch(t.env, { query: "squirrels", how_known: "unknown" });
  await settle();
  assert.match(unknown, /fell asleep/);
  assert.doesNotMatch(unknown, /pavilion|Millbrook Park with Tova/);

  // Ten days ago and before: the walk (it happened four days ago) is out; the
  // legacy memory, recorded thirty days ago, happened by at least then, so it is in.
  const tenDaysAgo = new Date(Date.now() - 10 * 86_400_000).toISOString().slice(0, 10);
  const old = await handleMindSearch(t.env, { query: "squirrels", date_to: tenDaysAgo });
  await settle();
  assert.match(old, /fell asleep/);
  assert.doesNotMatch(old, /Millbrook Park with Tova|pavilion|keeps the lamp on/);
  assert.match(old, /dates are when it happened; one that does not say happened by at least its recorded day, so it can meet date_to, never date_from/);

  const recent = await handleMindSearch(t.env, { query: "squirrels", date_from: tenDaysAgo });
  await settle();
  assert.match(recent, /Millbrook Park with Tova/);
  assert.doesNotMatch(recent, /fell asleep/);
  assert.equal(h.event, 1);

  // Recorded thirty days ago is not happened thirty days ago: a date_from
  // before the recording still leaves out a memory that does not say when.
  const fortyDaysAgo = new Date(Date.now() - 40 * 86_400_000).toISOString().slice(0, 10);
  const since = await handleMindSearch(t.env, { query: "squirrels", date_from: fortyDaysAgo });
  await settle();
  assert.match(since, /Millbrook Park with Tova/);
  assert.doesNotMatch(since, /fell asleep/);
  assert.match(since, /never date_from/);

  assert.match(await handleMindSearch(t.env, { query: "x", how_known: "dreamt" }), /^how_known must be one of/);
});

test("mind_search: the entity and type filters narrow what is shown, and the filter line says so", async () => {
  await seedHouse();

  // entity: only Tova's own memories; the park's lived facet stays out.
  const tova = await handleMindSearch(t.env, { query: "squirrels", entity: "Tova" });
  await settle();
  assert.match(tova, /\*Filters: entity=Tova\*/);
  assert.match(tova, /Called the pavilion stairs/);
  assert.match(tova, /\*\*\[observation\] Tova\*\* \(conversation\) · by at least \d+ \w+ \d{4} \(\d+\.\d%\)\nShe fell asleep/);
  assert.match(tova, new RegExp(`\\*\\*${WORDS.derivedGroup}:\\*\\*\\n\\*\\*\\[consolidation\\] Tova\\*\\*`));
  assert.doesNotMatch(tova, /Three grey squirrels/);

  // type: observations only; the happening still holds the ones it was found by.
  const observations = await handleMindSearch(t.env, { query: "squirrels", type: "observation", n_results: 3 });
  await settle();
  assert.match(observations, /\*Filters: type=observation\*/);
  assert.match(observations, /Three grey squirrels, one looking down at Tova from a mossy fork\./);
  assert.match(observations, /Called the pavilion stairs/);
  assert.match(observations, /\*\*\[observation\] Tova\*\*/);
  assert.doesNotMatch(observations, /\*\*\[event\]/);
});

// ============================================================================
// bond_enter
// ============================================================================

test("bond_enter: the feeling from the stream, happenings together, relations by id", async () => {
  const h = await seedHouse();
  const sit = await handleBondEnter(t.env, { name: "Tova" });
  // A moment of last year carries its year (#24: in early January).
  assert.match(sit, /\*\*Feeling toward:\*\* wanting more of this, not had enough \(present\)\. Mine, \d+ \w+(?: \d{4})? \d\d:\d\d, during #1\n/);
  assert.match(sit, /\*\*Happenings together \(1\):\*\*\n· .*Millbrook Park · with Tova: "Millbrook Park with Tova" \[#1\]\n/);
  assert.match(sit, /Called the pavilion stairs very theatrical\. \[told by Tova · heard/);
  // The gist is the daemon's reading of her: not a recent moment.
  assert.doesNotMatch(sit, /keeps the lamp on/);
  assert.match(sit, /\*\*Related to:\*\* Otherwho \(by name only\), Millbrook Park\n/);

  const soak = await handleBondEnter(t.env, { name: "Tova", depth: "soak" });
  assert.match(soak, /Recent shifts:\n  → tender \(strong\) — 6d ago\n/);

  const glance = await handleBondEnter(t.env, { name: "Tova", depth: "glance" });
  assert.match(glance, /Feeling toward: wanting more of this, not had enough \(present\)\. Mine/);
  assert.match(glance, /Together: 1 happening, latest .*"Millbrook Park with Tova" \[#1\]/);

  // Each depth is a longer look than the one before.
  assert.ok(glance.length < sit.length && sit.length < soak.length, `${glance.length} < ${sit.length} < ${soak.length}`);

  // A renamed place is still related: the edge is walked by id.
  await t.db.query(`UPDATE entities SET name = 'Millbrook' WHERE id = $1`, [h.park]);
  assert.match(await handleBondEnter(t.env, { name: "Tova" }), /\*\*Related to:\*\* Otherwho \(by name only\), Millbrook\n/);

  // Where the stream has nothing toward someone, today's line stays.
  await entity("Corin", "person");
  await t.db.query(`DELETE FROM affect WHERE legacy_table = 'relational_state'`);
  assert.match(await handleBondEnter(t.env, { name: "Corin" }), /\*\*Feeling toward:\*\* kinship \(present\)\n/);

  // No one by that name.
  assert.equal(await handleBondEnter(t.env, { name: "Nobody" }),
    "No bond matched 'Nobody'. (search {view: \"person\"} reads from the people table; check spelling or use search {view: \"thing\"} to inspect names.)");
});

// ============================================================================
// spine_read
// ============================================================================

test("spine_read: told rows marked, and How you've changed with the happening behind it", async () => {
  await seedHouse();
  const out = await handleSpineRead(t.env, {});
  assert.match(out, /· \[voice\.plain\] Say it plainly\. \[told by Tova · heard \d+ \w+ \d{4}\] \[w0\.60\]/);
  assert.match(out, /· \[texture\.hare\] I leap less than I used to\. \[w0\.70\]/);
  assert.match(out, /\*\*How you've changed\*\* \(1\)\n· \d+ \w+ \d{4} · #\d+ first: First time I have seen a place rather than read about it\. \[during #1: Millbrook Park with Tova\]\n/);

  // A section prefix narrows it to that section.
  const voice = await handleSpineRead(t.env, { section: "voice" });
  assert.match(voice, /^=== SPINE ===\n\nWhat you're built around\.\n\n\*\*Voice\*\* \(1\)\n· \[voice\.plain\] Say it plainly\. \[told by Tova · heard \d+ \w+ \d{4}\] \[w0\.60\]\n\n$/);
  assert.equal(await handleSpineRead(t.env, { section: "nothing" }), "No spine entries matched section prefix 'nothing'.");

  // No ledger rows: the mind is told why.
  await t.db.exec(`DELETE FROM self_changes`);
  assert.match(await handleSpineRead(t.env, {}), /\*\*How you've changed:\*\* nothing marked yet\. remember \{as: "change"\} keeps a change in you\./);
  await t.db.exec(`DELETE FROM mind_self`);
  assert.match(await handleSpineRead(t.env, {}), /This mind has no self anchor/);
});

// ============================================================================
// graph_look
// ============================================================================

test("graph_look: edges walked by id, a name-only edge said so, a told observation marked", async () => {
  const h = await seedHouse();
  const connections = await walk({ view: "connections", name: "Tova" });
  // Each edge line ends with the relation's id, r#N (graph_shape relation_date takes it).
  assert.match(connections, /\*\*knows\*\* \(1\)\n  → Otherwho \(by name only\) r#\d+\n/);
  assert.match(connections, /\*\*walked_in\*\* \(1\)\n  → Millbrook Park r#\d+\n/);

  assert.match(await handleGraphLook(t.env, { name: "Tova" }), new RegExp([
    "^=== GRAPH SKELETON: Tova \\(person\\) ===",
    "",
    "Observations: 3",
    "Relations \\(2\\):",
    "  → \\[knows\\] Otherwho \\(by name only\\) r#\\d+",
    "  → \\[walked_in\\] Millbrook Park r#\\d+",
    "",
    `This is a person entity — search \\{view: "thing"\\} shows structure only\\. For the felt read \\(warmth, relational state\\), use search \\{view: "person", name: "Tova"\\}\\.`,
    "$",
  ].join("\n")));

  // A place with its one lived observation and the edge into it.
  assert.match(await handleGraphLook(t.env, { name: "Millbrook Park" }), new RegExp([
    "^## Millbrook Park",
    "\\*\\*Type:\\*\\* place \\| \\*\\*Context:\\*\\* default",
    "",
    "### Observations \\(1\\)",
    "- Three grey squirrels, one looking down at Tova from a mossy fork\\.",
    "",
    "### Relations",
    "\\*\\*Incoming:\\*\\*",
    "- <--\\[walked_in\\]-- Tova r#\\d+",
    "$",
  ].join("\n")));

  await t.db.query(`INSERT INTO observations (entity_id, content, known_as, written_by, told_by_note) VALUES ($1, 'The benches were painted in 1894.', 'told', 'self', 'a plaque')`, [h.park]);
  const park = await handleGraphLook(t.env, { name: "Millbrook Park" });
  assert.match(park, /- The benches were painted in 1894\. \[told by a plaque · heard/);
  assert.match(park, /- Three grey squirrels, one looking down at Tova from a mossy fork\.\n/);
  assert.match(park, /\*\*Incoming:\*\*\n- <--\[walked_in\]-- Tova r#\d+\n/);

  // An edge whose end names no entity is still walked, by its name.
  await t.db.query(`UPDATE relations SET from_entity = 'Tova (old name)' WHERE relation_type = 'walked_in'`);
  assert.match(await handleGraphLook(t.env, { name: "Millbrook Park" }), /<--\[walked_in\]-- Tova \(old name\) \(by name only\) r#\d+\n/);
  await settle();

  assert.equal(await handleGraphLook(t.env, { name: "Nobody" }), "Entity 'Nobody' not found.");
});

test("graph_look {mode: 'walk'}: the disconnected view, and the sparse-ripe view it opens with", async () => {
  await seedHouse();
  // Only the self entity touches no edge.
  assert.equal(await walk({ view: "disconnected" }), [
    "=== GRAPH: DISCONNECTED (1) ===",
    "",
    "Entities with 0 relations. Sorted by observation count — top of list are content-rich but graph-detached.",
    "",
    "**Ewart** (self) — obs:0 / rel:0",
    "",
    "",
  ].join("\n"));
  // No view: sparse-ripe, which nothing here is (it wants four memories and at most one edge).
  assert.equal(await walk({}), [
    "=== GRAPH: SPARSE-RIPE ===",
    "",
    "Entities with ≥4 active observations but ≤1 relation. Highest-leverage candidates for relation work.",
    "",
    "Nothing matched.",
  ].join("\n"));
});

// ============================================================================
// episode_recall
// ============================================================================

test("episode_recall {query}: start_date and end_date bound the thread by day, n_results keeps the newest", async () => {
  await seedHouse();
  const day = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10);
  const memories = (text: string) => Number(/— (\d+) memor/.exec(text)![1]);

  // Unbounded: the five of the thread (a 30-day-old memory, a gist, the walk's three).
  const all = await handleEpisodeRecall(t.env, { query: "squirrels" });
  assert.equal(memories(all), 5);
  assert.ok(all.includes("fell asleep"));

  // start_date: from that day on. The 30-day-old memory is left out, the rest stay.
  const from = await handleEpisodeRecall(t.env, { query: "squirrels", start_date: day(10) });
  assert.equal(memories(from), 4);
  assert.ok(!from.includes("fell asleep"));
  assert.ok(from.includes(`(${day(10)} to latest)`), from.split("\n")[0]);

  // end_date: up to that day. Only the 30-day-old memory is that old.
  const until = await handleEpisodeRecall(t.env, { query: "squirrels", end_date: day(10) });
  assert.equal(memories(until), 1);
  assert.ok(until.includes("fell asleep") && !until.includes("happening #1"));
  assert.ok(until.includes(`(earliest to ${day(10)})`), until.split("\n")[0]);

  // Both: a window with nothing in it says so.
  const empty = await handleEpisodeRecall(t.env, { query: "squirrels", start_date: day(20), end_date: day(15) });
  assert.equal(memories(empty), 0);
  assert.match(empty, /Nothing along this thread\./);

  // n_results: at most that many, the newest of them (the thread reads oldest first).
  const two = await handleEpisodeRecall(t.env, { query: "squirrels", n_results: 2 });
  assert.equal(memories(two), 2);
  assert.ok(!two.includes("fell asleep"), "the oldest is the one dropped");
  // A bound and a count together: the newest two of the window.
  const windowed = await handleEpisodeRecall(t.env, { query: "squirrels", start_date: day(10), n_results: 1 });
  assert.equal(memories(windowed), 1);
  assert.ok(!windowed.includes("fell asleep"));
  await settle();
});

test("episode_recall: a happening whole, the happenings with someone, a theme through time", async () => {
  const h = await seedHouse();

  const whole = await handleEpisodeRecall(t.env, { event_id: h.event });
  assert.match(whole, /^=== HAPPENING #1 ===\n.*"Millbrook Park with Tova" \[#1\]\nWho: Tova \(in person\); you \(via photo\)\nGist: The lakeside terraces/);
  assert.match(whole, /\*\*Memories \(2\):\*\*\n· \(Millbrook Park\) Three grey squirrels.* \(via photo\) \[#\d+\]\n· \(Tova\) Called the pavilion stairs.* \[told by Tova · heard .*\] \[#\d+\]\n/);
  assert.match(whole, /\*\*Feelings \(1\):\*\*\n· wanting more of this, not had enough \(present\), toward Tova\. Mine, /);
  assert.match(whole, /\*\*You changed:\*\*\n· first: First time I have seen a place/);
  assert.match(await handleEpisodeRecall(t.env, { event_id: 99 }), /^No happening #99\./);

  const withTova = await handleEpisodeRecall(t.env, { person: "tov" });
  assert.match(withTova, /^=== HAPPENINGS WITH Tova \(1\) ===\n- .*"Millbrook Park with Tova" \[#1 · 2 memories · 1 feeling\]\n/);
  assert.match(await handleEpisodeRecall(t.env, { place: "Millbrook" }), /=== HAPPENINGS AT Millbrook Park \(1\) ===/);
  assert.match(await handleEpisodeRecall(t.env, { person: "Nobody" }), /No one named 'Nobody'/);

  const thread = await handleEpisodeRecall(t.env, { query: "squirrels" });
  await settle();
  assert.match(thread, /^=== THREAD BACK: "squirrels" — 5 memories ===/);
  // Oldest first: the legacy memory, dated as a bound, then the walk.
  assert.ok(thread.indexOf("fell asleep") < thread.indexOf("happening #1"));
  assert.match(thread, /· by at least \d+ \w+ \d{4} · \(Tova\) She fell asleep/);
  assert.match(thread, /· \d+ \w+ \d{4} \d\d:\d\d-\d\d:\d\d · happening #1 "Millbrook Park with Tova", with Tova\n/);
  assert.match(thread, /keeps the lamp on.*\[The daemon's reading — cited, not mine\]/);

  const recent = JSON.parse(await handleEpisodeRecall(t.env, { hours: 24 * 7 }));
  assert.equal(recent.happenings.length, 1);
  assert.equal(recent.observation_count, 3);
  const toldRow = recent.observations.find((o: { id: number }) => o.id === h.told);
  assert.equal(toldRow.known, `told by Tova · heard ${toldRow.known.split("heard ")[1]}`);
  assert.equal(toldRow.event_id, h.event);
  assert.equal(recent.observations.find((o: { id: number }) => o.id === h.gist).known, WORDS.derivedGroup);
  assert.equal(recent.observations.find((o: { id: number }) => o.id === h.squirrels).known, undefined);

  // scope 'observation': the memory's JSON with how the row is known. (mind_read's
  // observation scope once failed on this schema, reading observation_versions
  // columns no migration makes; tests/recall-versions.test.ts has its edits.)
  const recalled = JSON.parse(await handleEpisodeRecall(t.env, { scope: "observation", observation_id: h.told }));
  await settle();
  assert.equal(recalled.error, undefined, recalled.error);
  assert.deepEqual(Object.keys(recalled), [
    "id", "entity", "content", "context", "emotion", "weight", "certainty", "source", "charge",
    "sit_count", "surface_count", "access_count", "novelty_score", "dates", "provenance",
  ]);
  assert.deepEqual(
    { id: recalled.id, entity: recalled.entity, content: recalled.content, context: recalled.context, emotion: recalled.emotion, weight: recalled.weight,
      certainty: recalled.certainty, source: recalled.source, charge: recalled.charge, sit_count: recalled.sit_count, surface_count: recalled.surface_count },
    { id: h.told, entity: { name: "Tova", type: "person", salience: "active" }, content: "Called the pavilion stairs very theatrical.",
      context: "default", emotion: null, weight: "medium", certainty: "believed", source: "conversation", charge: "fresh", sit_count: 0, surface_count: 0 },
  );
  assert.equal(recalled.provenance.how_known, "told");
  const single = JSON.parse(await recallObservation(t.env, JSON.stringify({ id: h.told, content: "x" }), h.told));
  assert.deepEqual(single.provenance, {
    how_known: "told", told_by: "Tova", happened: single.provenance.happened,
    happening: single.provenance.happening,
  });
  assert.match(single.provenance.happened, /^by at least /);
  assert.match(single.provenance.happening, /"Millbrook Park with Tova" \[#1\]$/);
  // A legacy memory, unmarked or backfilled unknown, carries no how_known at all.
  for (const mark of [null, "unknown"]) {
    await t.db.query(`UPDATE observations SET known_as = $1 WHERE id = $2`, [mark, h.asleep]);
    const legacy = JSON.parse(await recallObservation(t.env, JSON.stringify({ id: h.asleep, content: "x" }), h.asleep));
    assert.deepEqual(Object.keys(legacy.provenance), ["happened"], String(mark));
  }
});

test("episode_recall: with nothing asked, the last two days; scope context, the entities and relations of one context", async () => {
  const h = await seedHouse();

  const recent = JSON.parse(await handleEpisodeRecall(t.env, {}));
  await settle();
  assert.equal(recent.query, "Last 48 hours");
  assert.ok(Number.isFinite(Date.parse(recent.cutoff)), "the cutoff is the call's own clock");
  // The walk was four days ago, so the one memory in two days is the gist's.
  assert.equal(recent.observation_count, 1);
  assert.equal(recent.observations[0].id, h.gist);
  assert.equal(recent.observations[0].known, WORDS.derivedGroup);
  assert.equal(recent.journal_count, 0);

  const context = JSON.parse(await handleEpisodeRecall(t.env, { scope: "context", context: "default" }));
  assert.equal(context.context, "default");
  assert.deepEqual(context.entities.map((e: { name: string }) => e.name).sort(), ["Millbrook Park", "Tova"]);
  assert.deepEqual(context.relations.map((r: { from_entity: string; to_entity: string; relation_type: string }) => [r.from_entity, r.relation_type, r.to_entity]).sort(),
    [["Tova", "knows", "Otherwho"], ["Tova", "walked_in", "Millbrook Park"]]);
  assert.equal(context.entity_count, 2);
  assert.equal(context.relation_count, 2);
});

// ============================================================================
// weather_notice
// ============================================================================

test("weather_notice: the last day's feelings from the stream; with days, the trend from affect by felt day", async () => {
  await seedHouse();
  const notice = JSON.parse(await handleWeatherNotice(t.env));
  assert.equal(notice.feelings_last_day.count, 1);
  assert.deepEqual(
    { ...notice.feelings_last_day.newest[0], at: undefined },
    { words: "full", intensity: "strong", toward: "no one in particular", whose: "mine", at: undefined },
  );
  assert.ok(notice.conditions, "today's reading is kept");
  // The tool with no days gives this same reading.
  const viaTool = JSON.parse(await mcpToolHandlers.weather_notice(t.env, {}));
  assert.deepEqual(Object.keys(viaTool), Object.keys(notice));
  assert.deepEqual(viaTool.feelings_last_day.count, 1);

  // The curve is each day's own feelings (round 2, fix 13): the walk's feelings are episodes, so it needs three of mood's.
  assert.doesNotMatch(await trendOf(7), /Mood curve/, "one tick in mood_log is no day's weather");
  await moodFeelings("easy", 3);
  const trend = await trendOf(7);
  assert.match(trend, /^=== WEATHER \(last 7 days\) ===\n/);
  assert.match(trend, /\*\*Mood curve\*\* \(each day read from the feelings felt that day\):\n\d{4}-\d\d-\d\d: .+ — dominant: easy \[3 feeling words\]\n/);
  assert.match(trend, /\*\*Toward people\*\* \(by the day it was felt\):\n(.*\n)*\d{4}-\d\d-\d\d: wanting more of this, not had enough \(present\), toward Tova — 1x\n/);
  // Corin is no entity here: his weather_log row is still toward him, never toward no one.
  assert.match(trend, /\d{4}-\d\d-\d\d: kinship \(present\), toward Corin — 1x\n/);
  assert.doesNotMatch(trend.slice(trend.indexOf("Toward no one")), /kinship/);
  assert.match(trend, /\*\*Toward no one in particular:\*\*\n\d{4}-\d\d-\d\d: full \(strong\) — 1x\n/);
  // A retracted feeling is no longer read.
  await t.db.exec(`UPDATE affect SET retracted_at = NOW() WHERE words = 'wanting more of this, not had enough'`);
  assert.doesNotMatch(await trendOf(7), /wanting more/);
});

test("weather_notice {days}: the window is the days asked; a days that is no count reads the week", async () => {
  await seedHouse();
  // One day: only today's feeling toward no one (the others were felt two days ago and more).
  const day = await trendOf(1);
  assert.match(day, /^=== WEATHER \(last 1 days\) ===\n\n/);
  assert.match(day, /\*\*Toward no one in particular:\*\*\n\d{4}-\d\d-\d\d: full \(strong\) — 1x\n/);
  assert.doesNotMatch(day, /Toward people|toward Tova|toward Corin/);
  // Thirty days: all three toward people, newest felt first, and the day of mood's feelings.
  await moodFeelings("easy", 3);
  const month = await trendOf(30);
  assert.match(month, /^=== WEATHER \(last 30 days\) ===\n\n\*\*Mood curve\*\* \(each day read from the feelings felt that day\):\n\d{4}-\d\d-\d\d: .+ — dominant: easy \[3 feeling words\]\n/);
  const people = month.slice(month.indexOf("**Toward people**"), month.indexOf("**Toward no one"));
  assert.deepEqual(people.split("\n").slice(1, 4).map((l) => l.replace(/^\d{4}-\d\d-\d\d: /, "")), [
    "kinship (present), toward Corin — 1x",
    "wanting more of this, not had enough (present), toward Tova — 1x",
    "tender (strong), toward Tova — 1x",
  ]);
  // days of 0, negative or not a number: seven.
  const week = await trendOf(7);
  for (const days of [0, -3, Number.NaN]) assert.equal(await trendOf(days), week, String(days));
});
