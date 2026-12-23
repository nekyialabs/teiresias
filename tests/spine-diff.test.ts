/**
 * spine_diff (identity_diff): the spine set beside what the mind has lived. Read-only.
 *
 * A seeded fixture mind with: a supported row, a row in tension, a stale row, a line with nothing at all, a
 * theme the mind lives and no row names, and the daemon's own readings that must not count as lived.
 * It shows: embedding off works by words alone and never calls the embedder; the switch off does nothing;
 * nothing is written (row counts before and after); the switch is in the house's list of switches.
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { handleSpineDiff } from "../src/tools/spine/diff";
import { readIdentityDiff, keywordsOf, orQuery, readMemory, stemOf, tokens } from "../src/memory/identity-diff";
import { knownToolNames, listTools, resetToolSurfaceForTests, resolveTool } from "../src/mcp/surface";
import { readSwitches, setSwitch, switchDef } from "../src/minds/switches";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { dbOf } from "../src/db";
import { vectorUpsert } from "../src/vectors";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { SPINE_DIFF_OFF } from "../src/voice/identity-diff";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
let restoreEmbedder: () => void;
let embedCalls = 0;
const ONE_HOT = Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0));

before(async () => {
  restoreEmbedder = setEmbedderForTests(async () => { embedCalls++; return ONE_HOT; });
  t = await startTestDb();
  await seed();
});

after(async () => {
  restoreEmbedder();
  resetToolSurfaceForTests();
  await t.stop();
});

const days = (n: number) => `NOW() - INTERVAL '${n} days'`;

async function setting(key: string, on: boolean | null): Promise<void> {
  if (on === null) await t.db.query(`DELETE FROM mind_settings WHERE key = $1`, [key]);
  else await t.db.query(
    `INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [key, JSON.stringify(on)]);
  resetToolSurfaceForTests();
}

async function obs(content: string, ago: number, who = "self", extra: { known?: string; source?: string } = {}): Promise<number> {
  const r = await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content, added_at, written_by, known_as, source)
     VALUES (1, $1, ${days(ago)}, $2, $3, $4) RETURNING id`,
    [content, who, extra.known ?? (who.startsWith("daemon:") ? "derived" : "lived"), extra.source ?? "conversation"]);
  return r.rows[0].id;
}

async function journal(content: string, ago: number, who = "self", type = "entry"): Promise<number> {
  const r = await t.db.query<{ id: number }>(
    `INSERT INTO journals (content, entry_date, created_at, written_by, known_as, journal_type)
     VALUES ($1, '2026-01-01', ${days(ago)}, $2, $3, $4) RETURNING id`,
    [content, who, who.startsWith("daemon:") ? "derived" : "lived", type]);
  return r.rows[0].id;
}

async function spine(section: string, content: string, ago: number): Promise<void> {
  await t.db.query(`INSERT INTO identity (section, content, weight, "timestamp", written_by, known_as) VALUES ($1, $2, 0.7, ${days(ago)}, 'self', 'lived')`, [section, content]);
}

const SUPPORTED = "I keep my promises to Tova and the garden";
const TENSION = "I answer honestly, even when it is uncomfortable";
const STALE = "I tend the greenhouse seeds every morning";
const BARE = "I am";
const NEWLINE = "I mend broken instruments in the workshop";

/** The fixture mind. Wren is the only entity, so no theme word is an entity name. */
async function seed(): Promise<void> {
  await t.db.exec(`
    TRUNCATE self_changes, identity, observations, journals, entities, embeddings, daemon_proposals, memory_links, citations
    RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key IN ('identity_diff', 'external_embedding');
    INSERT INTO entities (id, name, entity_type) VALUES (1, 'Wren', 'person');
  `);
  await spine("core.identity", SUPPORTED, 200);
  await spine("core.essence", TENSION, 200);
  await spine("texture.habits", STALE, 300);
  await spine("texture.bare", BARE, 300);
  await spine("texture.new", NEWLINE, 10);

  // supported: lately, and long ago
  await obs("Kept my promise to Tova about the garden fence, finished it today", 3);
  await obs("The garden promise to Tova was kept once more", 40);
  // tension: honest answers, and a memory that turns away from the line
  await obs("Answered honestly about the budget, though it was uncomfortable", 12);
  const pulled = await obs("I never answered honestly when Tova asked about the delay; I avoided it", 20);
  assert.ok(pulled);
  // stale: only an old memory bears on it
  await obs("Tended the greenhouse seeds this morning before the rain", 200);
  // the daemon's own writings that touch the stale line must not count as lived
  await obs("Consolidated: greenhouse seeds are tended every morning", 2, "daemon:consolidation", { known: "derived", source: "consolidated" });
  await journal("Reflection: tending greenhouse seeds each morning keeps recurring", 1, "daemon:reflection", "reflection");

  // a theme the mind lives and no row names: 10 memories of 34 over 10 days
  for (let i = 0; i < 10; i++) await obs(`The lantern on the landing again, ${["red", "dim", "warm", "low", "bright", "slow", "pale", "soft", "odd", "late"][i]} tonight`, 2 + i * 3);
  // filler, each with its own words, and a few generic ones in all of them (excluded as too common)
  const fillers = ["tea", "stairs", "harbour", "kettle", "ladder", "puzzle", "ferry", "orchard", "bridge", "thunder", "cobbles", "violin",
    "compost", "sparrow", "almanac", "blanket", "chimney", "pebble", "meadow", "anchor", "marble", "teapot"];
  for (const [i, w] of fillers.entries()) await obs(`Small note number ${i}: only ${w} today`, 1 + i);
  resetToolSurfaceForTests();
  embedCalls = 0;
}

beforeEach(async () => { embedCalls = 0; });

async function tableCounts(): Promise<Record<string, number | string>> {
  const hash = async (sql: string) => (await t.db.query<{ h: string }>(sql)).rows[0].h;
  const tables = ["observations", "journals", "identity", "self_changes", "daemon_proposals", "memory_links", "citations", "embeddings",
    "entities", "threads", "events", "mind_settings", "write_receipts", "landings", "night_log", "compass", "predictions"];
  const out: Record<string, number | string> = {};
  for (const name of tables) out[name] = (await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${name}`)).rows[0].n;
  out.observationsHash = await hash(`SELECT md5(string_agg(o::text, '|' ORDER BY id)) AS h FROM observations o`);
  out.journalsHash = await hash(`SELECT md5(coalesce(string_agg(j::text, '|' ORDER BY id), '')) AS h FROM journals j`);
  out.settingsHash = await hash(`SELECT md5(string_agg(m::text, '|' ORDER BY key)) AS h FROM mind_settings m`);
  out.spineHash = (await t.db.query<{ h: string }>(`SELECT md5(string_agg(section || content || weight || coalesce(archived_at::text, ''), '|' ORDER BY id)) AS h FROM identity`)).rows[0].h;
  return out;
}

test("the words: stems meet, keywords are the distinctive ones, the query is letters and 'or' only", () => {
  assert.equal(stemOf("promises"), stemOf("promised"));
  assert.equal(stemOf("honestly"), stemOf("honest"));
  assert.deepEqual(keywordsOf("I keep my promises to Tova and the garden").slice(0, 2), ["promises", "garden"]);
  assert.match(orQuery(["promises"]), /^[a-z0-9 ]+$/);
  assert.match(orQuery(["promises", "garden"]), / or /);
  // A turning word the line uses itself does not turn a memory against it.
  const kw = keywordsOf("I do not abandon the garden");
  assert.equal(readMemory(kw, ["i", "do", "not", "abandon", "the", "garden"], "I did not abandon the garden today").turns, false);
  assert.equal(readMemory(["garden", "promises"], ["garden", "promises"], "I never kept the garden promises").turns, true);
  assert.equal(readMemory(["garden", "promises"], ["garden", "promises"], "Kept the garden promises. The plum tree is not ready.").turns, false);
});

test("switch off: it says so and can be turned on, reads nothing, writes nothing", async () => {
  await setting("identity_diff", false);
  const before = await tableCounts();
  const reply = await handleSpineDiff(t.env, {});
  assert.equal(reply, SPINE_DIFF_OFF);
  assert.match(reply, /turn on/);
  assert.match(reply, /Nothing was read now, and nothing was written/);
  assert.equal(await handleSpineDiff(t.env, {}), SPINE_DIFF_OFF);
  assert.equal(embedCalls, 0);
  assert.deepEqual(await tableCounts(), before);
});

test("it is switch-gated: unlisted and unknown with the switch off, listed after spine_read and answered with it on", async () => {
  const names = async () => (await listTools(t.env)).map((x) => x.name);
  for (const off of [null, false]) {
    await setting("identity_diff", off);
    assert.equal((await names()).includes("spine_diff"), false);
    assert.equal(await resolveTool(t.env, "spine_diff"), undefined);
    assert.ok((await knownToolNames(t.env)).has("spine_diff"), "the name is kept from grown verbs");
  }
  const base = await names();
  await setting("identity_diff", true);
  const on = await names();
  assert.equal(on.length, base.length + 1);
  assert.equal(on[on.indexOf("spine_read") + 1], "spine_diff");
  assert.deepEqual(on.filter((n) => n !== "spine_diff"), base);
  const handler = await resolveTool(t.env, "spine_diff");
  assert.ok(handler);
  assert.notEqual(await handler!(t.env, {}), SPINE_DIFF_OFF);
  // The handler also guards itself if it is somehow called while off.
  await setting("identity_diff", false);
  assert.equal(await handleSpineDiff(t.env, {}), SPINE_DIFF_OFF);
});

test("on, by words alone: support, tension, stale, a line with no words, and a theme no row names", async () => {
  await setting("identity_diff", true);
  const diff = await readIdentityDiff(t.env);
  assert.equal(diff.mode, "words");
  assert.equal(diff.totalRows, 5);
  const row = (text: string) => diff.rows.find((r) => r.content === text)!;

  // A supported row: the strongest support is the recent one or the stronger-worded; the newest is 3 days old.
  const s = row(SUPPORTED);
  assert.ok(s.support, "supported row has support");
  assert.equal(s.supportCount, 2);
  assert.equal(s.lastBearingDays, 3);
  assert.equal(s.tension, null);
  assert.equal(s.stale, false);

  // A row in tension: the memory that never answered honestly, and a supporting one.
  const tension = row(TENSION);
  assert.match(tension.tension!.text, /never answered honestly/);
  assert.match(tension.support!.text, /Answered honestly about the budget/);
  assert.equal(tension.stale, false);

  // A stale row: only a 200-day-old memory of its own bears; the daemon's writings do not.
  const stale = row(STALE);
  assert.equal(stale.stale, true);
  assert.equal(stale.lastBearingDays, 200);
  assert.match(stale.support!.text, /Tended the greenhouse seeds/);
  assert.doesNotMatch(JSON.stringify(stale), /Consolidated|Reflection/);

  // A line with no distinctive word is not read, and is not called stale.
  assert.equal(row(BARE).noWords, true);
  assert.equal(row(BARE).stale, false);
  // A new line is too new to call.
  assert.equal(row(NEWLINE).tooNew, true);
  assert.equal(row(NEWLINE).stale, false);

  // The daemon's two writings that bear on the stale line are set aside, counted, not lived.
  assert.ok(diff.setAside >= 2, `set aside: ${diff.setAside}`);

  // An unnamed theme: lantern, in 10 memories over 10 days, in no row; generic words are too common to count.
  assert.equal(diff.themes.length, 1);
  // The words that live in the same ten memories are one theme: one leads, the others ride with it.
  assert.deepEqual([diff.themes[0].word, ...diff.themes[0].with].sort(), ["landing", "lantern", "tonight"]);
  assert.equal(diff.themes[0].memories, 10);
  assert.ok(diff.themes[0].days >= 4);

  assert.equal(embedCalls, 0, "the embedder was never called");
});

test("the reply: says words alone in one line, names what supports and pulls against, stale and unnamed, and says the mind decides", async () => {
  await setting("identity_diff", true);
  const reply = await handleSpineDiff(t.env, {});
  assert.match(reply, /Found by words alone: meaning search is off for you \(external_embedding\), so nothing was sent out/);
  assert.ok(reply.includes('    supports: "Kept my promise to Tova about the garden fence, finished it today" (observation #1, 3 days ago) (+1 more)\n'));
  assert.match(reply, /pulls against: "I never answered honestly/);
  assert.match(reply, /\*\*Stated, not lately lived \(1\)\*\*\n· \[texture\.habits\] last bore on it 200 days ago\n/);
  assert.match(reply, /\*\*Lived, not stated \(1\)\*\*\n· "landing" \(with "lantern", "tonight"\) is in 10 of your memories over 10 days \(last 2 days ago\) and in no line of your spine or your values\./);
  assert.match(reply, /^2 memories that touch these lines were not written by you \(the daemon's readings and consolidations, imports\) and are left out/m);
  assert.match(reply, /no distinctive word to look for/);
  assert.match(reply, /too new to call/);
  assert.match(reply, /a comparison, not a verdict/);
  assert.match(reply, /spine is the way/);
  assert.ok(reply.length < 6000, `bounded: ${reply.length}`);
  assert.equal(embedCalls, 0);
});

test("a section narrows it; quiet_days moves the line", async () => {
  await setting("identity_diff", true);
  const one = await handleSpineDiff(t.env, { section: "texture.habits" });
  assert.match(one, /^All 1 spine rows read against your own observations and journals\./m);
  assert.doesNotMatch(one, /promises to Tova/);
  assert.equal((await handleSpineDiff(t.env, { section: "nothing.here" })).startsWith("Your spine has no rows under"), true);
  // 365 quiet days: the 200-day-old support is lately enough.
  const wide = await readIdentityDiff(t.env, { quietDays: 365 });
  assert.equal(wide.rows.find((r) => r.content === STALE)!.stale, false);
  // The floor holds: 1 is read as 14.
  assert.equal((await readIdentityDiff(t.env, { quietDays: 1 })).quietDays, 14);
});

test("a mind that wrote nothing of its own lately is not told its lines are stale", async () => {
  await setting("identity_diff", true);
  await t.db.exec(`UPDATE observations SET added_at = added_at - INTERVAL '400 days'; UPDATE journals SET created_at = created_at - INTERVAL '400 days'`);
  try {
    const diff = await readIdentityDiff(t.env);
    assert.equal(diff.quietMind, true);
    assert.equal(diff.rows.some((r) => r.stale), false);
    assert.match(await handleSpineDiff(t.env, {}), /the record is quiet, not the lines/);
  } finally {
    await seed();
  }
});

test("the time budget stops it and says so; the cap says how many rows there are", async () => {
  await setting("identity_diff", true);
  const diff = await readIdentityDiff(t.env, { budgetMs: -1 });
  assert.equal(diff.stoppedAfter, 0);
  assert.equal(diff.rows.length, 0);
});

test("with external_embedding on it also looks by meaning, and says so; a memory close in meaning supports a line", async () => {
  await setting("identity_diff", true);
  await setting("external_embedding", true);
  try {
    // A memory that shares none of the line's words, but sits where the line sits in meaning.
    const id = await obs("The fence went up and the beds are turned over for spring", 5);
    await vectorUpsert(dbOf(t.env), [{ id: `obs-1-${id}`, values: ONE_HOT, model: WORKERS_EMBEDDING_MODEL, metadata: { source: "observation", content: "fence beds spring" } }]);
    embedCalls = 0;
    const diff = await readIdentityDiff(t.env);
    assert.equal(diff.mode, "words+meaning");
    assert.ok(embedCalls > 0, "the embedder was used for the lines");
    const s = diff.rows.find((r) => r.content === SUPPORTED)!;
    assert.ok(s.supportCount >= 3, `support by meaning counted: ${s.supportCount}`);
    assert.match(await handleSpineDiff(t.env, {}), /Found by words and by meaning/);
    // The tension and the stale line are still by words: meaning alone never makes a tension.
    assert.equal(diff.rows.find((r) => r.content === TENSION)!.tensionCount, 1);
  } finally {
    await setting("external_embedding", null);
    await seed();
  }
});

test("nothing is written, with meaning off and with meaning on: counts and the content of observations, journals, the spine and settings are the same", async () => {
  for (const meaning of [false, true]) {
    await setting("identity_diff", true);
    await setting("external_embedding", meaning ? true : null);
    try {
      await handleSpineDiff(t.env, {}); // warm anything lazy
      const before = await tableCounts();
      embedCalls = 0;
      for (const params of [{}, { section: "core" }, { quiet_days: 30 }]) await handleSpineDiff(t.env, params);
      if (meaning) assert.match(await handleSpineDiff(t.env, {}), /Found by words and by meaning/);
      else assert.equal(embedCalls, 0, "meaning off never calls the embedder");
      assert.deepEqual(await tableCounts(), before, `meaning ${meaning ? "on" : "off"}`);
    } finally {
      await setting("external_embedding", null);
    }
  }
});

test("a row whose only recent memories pull against it is being lived: not stale, and never 'none found'", async () => {
  await setting("identity_diff", true);
  const ROW = "I always share my lunch with the neighbour";
  try {
    await spine("texture.lunch", ROW, 300);
    await obs("I never shared my lunch with the neighbour today", 5);
    const diff = await readIdentityDiff(t.env);
    const r = diff.rows.find((x) => x.content === ROW)!;
    assert.equal(r.tensionCount, 1);
    assert.equal(r.support, null);
    assert.equal(r.lastBearingDays, 5);
    assert.equal(r.stale, false);
    const reply = await handleSpineDiff(t.env, { section: "texture.lunch" });
    assert.match(reply, /supports: nothing of yours found that supports it\n/);
    assert.match(reply, /pulls against: "I never shared my lunch with the neighbour today"/);
    assert.doesNotMatch(reply, /not lately lived:|no memory of yours found/);
    // An old tension alone is stale, and says the last memory bearing on it, not "none found".
    await t.db.exec(`UPDATE observations SET added_at = NOW() - INTERVAL '150 days' WHERE content LIKE 'I never shared my lunch%'`);
    const old = await handleSpineDiff(t.env, { section: "texture.lunch" });
    assert.match(old, /not lately lived: the last memory of yours that bears on it, for or against, is 150 days old \(more than 90\)\n/);
    assert.doesNotMatch(old, /no memory of yours found/);
  } finally {
    await seed();
  }
});

test("the daemon's rows cannot crowd the mind's own out of the candidates; a search that came back full says so on every line it could change", async () => {
  await setting("identity_diff", true);
  const ROW = "I water the orchard saplings patiently";
  const FLOOD = "I polish the lanterns carefully";
  try {
    await spine("texture.orchard", ROW, 300);
    await spine("texture.lanterns", FLOOD, 300);
    // 60 daemon rows that repeat the line's words more than the mind's own do, and two of its own, older.
    await t.db.exec(`INSERT INTO observations (entity_id, content, written_by, known_as, source, added_at)
      SELECT 1, 'Orchard saplings watered patiently: water the orchard saplings patiently, ' || g, 'daemon:consolidation', 'derived', 'consolidated', NOW() - INTERVAL '1 day'
      FROM generate_series(1, 60) g`);
    await obs("Watered the orchard saplings again", 150);
    await obs("Watered the orchard saplings patiently this morning", 30);
    // 210 more (past the fetch) for the other line, and one of the mind's own, older than the quiet time.
    await t.db.exec(`INSERT INTO observations (entity_id, content, written_by, known_as, source, added_at)
      SELECT 1, 'Polish the lanterns carefully, polish lanterns carefully, carefully polish the lanterns ' || g, 'daemon:reflection', 'derived', 'consolidated', NOW() - INTERVAL '1 day'
      FROM generate_series(1, 210) g`);
    await obs("Polished the lanterns", 120);

    const diff = await readIdentityDiff(t.env);
    const orchard = diff.rows.find((r) => r.content === ROW)!;
    assert.equal(orchard.supportCount, 2, "both of the mind's own are found past 60 daemon rows");
    assert.equal(orchard.lastBearingDays, 30);
    assert.equal(orchard.stale, false);
    assert.ok(diff.setAside >= 60, `the daemon's rows are counted, not lived: ${diff.setAside}`);

    const lanterns = diff.rows.find((r) => r.content === FLOOD)!;
    assert.equal(lanterns.searchFull, true);
    const reply = await handleSpineDiff(t.env, {});
    const caveat = "the search was full, so a recent memory could be hiding behind older matches";
    // Wherever the verdict on that line could be affected: its own lines and the stale summary.
    const block = reply.slice(reply.indexOf("[texture.lanterns]"));
    assert.ok(block.split("\n").filter((l) => l.includes(caveat)).length >= 2, block);
    assert.match(reply, /\*\*Stated, not lately lived \(\d\)\*\*[\s\S]*\[texture\.lanterns\][^\n]*the search was full/);
  } finally {
    await seed();
  }
});

test("a negation turns a memory against a line only if it stands just before the line's own word", () => {
  const line = "I keep my promises to the garden";
  const kw = keywordsOf(line);
  const lw = tokens(line);
  const turns = (memory: string) => readMemory(kw, lw, memory).turns;
  assert.equal(turns("Never once broke a promise to the garden"), false);
  assert.equal(turns("Kept the garden promise, not the fence"), false);
  assert.equal(turns("I never failed to keep a promise to the garden"), false, "a double negative turns nothing");
  assert.equal(turns("Rather than leave the garden, I kept my promises"), false);
  assert.equal(turns("I never kept the garden promises"), true);
  assert.equal(turns("I no longer keep promises to the garden"), true);
  assert.equal(turns("I stopped all the garden promises"), true);
  assert.equal(turns("I stopped tending the garden promises"), false, "a verb between the turning word and the line's word: too far to say");
  assert.equal(turns("The plum tree is not ready, and the garden promises can wait"), false);
});

test("the cap: only the first 25 rows are read, and the reply says so", async () => {
  await setting("identity_diff", true);
  try {
    for (let i = 0; i < 27; i++) await spine(`texture.many${String(i).padStart(2, "0")}`, `I observe the ${["tide", "moon", "swell", "ripple"][i % 4]} number ${i}`, 300);
    const diff = await readIdentityDiff(t.env);
    assert.equal(diff.totalRows, 32);
    assert.equal(diff.rows.length, 25);
    assert.equal(diff.capped, true);
    const reply = await handleSpineDiff(t.env, {});
    assert.match(reply, /^Only the first 25 of 32 rows are read at a time \(heaviest first\)\. Call again with section to read others\.$/m);
    assert.match(reply, /^25 of 32 spine rows read against/m);
  } finally {
    await seed();
  }
});

test("a % or _ in the section is itself, not a pattern", async () => {
  await setting("identity_diff", true);
  assert.match(await handleSpineDiff(t.env, { section: "%" }), /^Your spine has no rows under "%"/);
  assert.match(await handleSpineDiff(t.env, { section: "texture_habits" }), /^Your spine has no rows under/);
});


test("the switch: in the house's list, a feature switch, default off, editable, with words; setting it moves it", async () => {
  await setting("identity_diff", null);
  const def = switchDef("identity_diff")!;
  assert.equal(def.kind, "feature");
  assert.equal(def.defaultOn, false);
  assert.equal(def.editable, true);
  const listed = (await readSwitches(t.env)).find((s) => s.key === "identity_diff")!;
  assert.equal(listed.on, false);
  assert.equal(listed.default, false);
  assert.equal(listed.label, "Spine against the record");
  assert.match(listed.description, /Read-only/);
  assert.equal((await setSwitch(t.env, def, true)).state.on, true);
  assert.equal((await readSwitches(t.env)).find((s) => s.key === "identity_diff")!.on, true);
  assert.notEqual(await handleSpineDiff(t.env, {}), SPINE_DIFF_OFF);
  await setSwitch(t.env, def, false);
  assert.equal(await handleSpineDiff(t.env, {}), SPINE_DIFF_OFF);
});

test("the reading never has two statements in flight on its one connection (a pg client takes one at a time)", async () => {
  const base = dbOf(t.env);
  let inFlight = 0;
  let most = 0;
  const watch = <A extends unknown[], R>(fn: (...a: A) => Promise<R>) => async (...a: A): Promise<R> => {
    most = Math.max(most, ++inFlight);
    try { return await fn(...a); } finally { inFlight--; }
  };
  // The reading checks one connection out (withLongScan) and runs on it: watch that connection's statements.
  const watched = {
    ...base,
    connection: (work: (conn: any) => Promise<any>, opts?: any) => (base.connection as any)((conn: any) =>
      work({ ...conn, one: watch(conn.one.bind(conn)), many: watch(conn.many.bind(conn)), exec: watch(conn.exec.bind(conn)) }), opts),
  };
  const env = { ...t.env, DB_OVERRIDE: watched } as typeof t.env;
  await readIdentityDiff(env, {});
  assert.ok(most >= 1, "it ran statements");
  assert.equal(most, 1, "never two at once");
});
