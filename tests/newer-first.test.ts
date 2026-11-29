/**
 * The current fact before the one it replaced (src/shared/newer-first.ts).
 *
 * Vectors are placed by hand on a plane (an angle each), so every cosine in a test is known: the question sits at one
 * angle, and a memory's cosine to it, to the fact it restates and to the fact that replaced it are cosines of the angles
 * between them. Real database, real migrations, the real search.
 */

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { dbOf } from "../src/db";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { CHAIN_DEPTH, MAX_TRIPLES, ranksWithin, readYields, settleBelow } from "../src/shared/newer-first";
import { ageingKey, quietOf, standingOverturns, type EndFacts, type OwnLink } from "../src/memory/ageing";
import { failWhen, tapConnections, tapDb } from "./helpers/spy-db";
import { cueFor } from "../src/shared/cue";
import { forgetAllSeen } from "../src/shared/cue-seen";
import { handleMindSearch } from "../src/tools/mind/search";
import { vectorUpsert } from "../src/vectors";
import { SEARCH_CLOSEST_HEADING, SEARCH_CLOSEST_SCALE, SEARCH_MEMORIES_HEADING } from "../src/voice/memory";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

/** A unit vector at `degrees` in the plane of axes 0 and 1. */
function at(degrees: number): number[] {
  const v = Array.from({ length: 768 }, () => 0);
  v[0] = Math.cos((degrees * Math.PI) / 180);
  v[1] = Math.sin((degrees * Math.PI) / 180);
  return v;
}

/** Where the question sits. */
let questionAt = 15;

let t: TestDb;
let restoreEmbedder: () => void;

before(async () => {
  t = await startTestDb({ MIND_API_KEY: "test-key" });
  await allowExternalFlowsForTests(t);
  await t.db.exec(`INSERT INTO mind_settings (key, value) VALUES ('cue', 'true'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
  restoreEmbedder = setEmbedderForTests(async () => at(questionAt));
});
after(async () => {
  restoreEmbedder();
  await t.stop();
});
beforeEach(async () => {
  questionAt = 15;
  forgetAllSeen();
  await t.db.exec(`
    TRUNCATE observations, journals, entities, events, event_participants, identity, threads, embeddings, dreams,
             subconscious, citations, memory_links, ageing_armed
    RESTART IDENTITY CASCADE;
  `);
  entities.clear();
});
afterEach(() => forgetAllSeen());

const entities = new Map<string, number>();
async function entity(name: string): Promise<number> {
  const known = entities.get(name);
  if (known) return known;
  const row = await dbOf(t.env).one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'person') RETURNING id`, [name]);
  entities.set(name, row!.id);
  return row!.id;
}

interface ObsIn {
  who?: string;
  angle: number;
  daysAgo: number;
  /** The observation it was replaced by (set after both exist, by supersede()). */
  expired?: boolean;
  archived?: boolean;
}
async function obs(content: string, o: ObsIn): Promise<number> {
  const who = o.who ?? "Mara";
  const entityId = await entity(who);
  const row = await dbOf(t.env).one<{ id: number }>(
    `INSERT INTO observations (entity_id, content, weight, added_at, valid_until, archived_at)
     VALUES ($1, $2, 'medium', now() - make_interval(days => $3::int), $4, $5) RETURNING id`,
    [entityId, content, o.daysAgo, o.expired ? new Date(Date.now() - 86_400_000) : null, o.archived ? new Date() : null]);
  await vectorUpsert(dbOf(t.env), [{
    id: `obs-${entityId}-${row!.id}`, values: at(o.angle), model: WORKERS_EMBEDDING_MODEL,
    metadata: { source: "observation", entity: who, content },
  }]);
  return row!.id;
}

async function journal(content: string, o: { angle: number; daysAgo: number; day?: string }): Promise<number> {
  const day = o.day ?? "2026-10-01";
  const row = await dbOf(t.env).one<{ id: number }>(
    `INSERT INTO journals (entry_date, content, created_at) VALUES ($1, $2, now() - make_interval(days => $3::int)) RETURNING id`,
    [day, content, o.daysAgo]);
  await vectorUpsert(dbOf(t.env), [{
    id: `journal-${row!.id}`, values: at(o.angle), model: WORKERS_EMBEDDING_MODEL,
    metadata: { source: "journal", title: day, content },
  }]);
  return row!.id;
}

/** `oldId` was replaced by `newId`, as the write path records it. */
async function supersede(oldId: number, newId: number): Promise<void> {
  await t.db.query(`UPDATE observations SET superseded_by = $2, valid_until = now() - interval '1 day' WHERE id = $1`, [oldId, newId]);
  await t.db.query(`UPDATE observations SET supersedes = $1 WHERE id = $2`, [oldId, newId]);
}

async function link(from: [string, number], to: [string, number], kind: string, o: { status?: string; shadow?: boolean; daemon?: boolean } = {}): Promise<void> {
  // A daemon's offer the mind confirmed ("self:tend") with no reason of its own: confirmed, but not the mind's own link.
  await t.db.query(
    `INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by, confirmed_by, judgment, shadow, resolved_at)
     VALUES ($1, $2, $3, $4, 'history', $5, $6, $8, $9, $10, $11, $7, CASE WHEN $6 IN ('declined', 'retracted') THEN now() END)`,
    [from[0], String(from[1]), to[0], String(to[1]), kind, o.status ?? "confirmed", o.shadow ?? false,
     o.daemon ? "derived" : "lived", o.daemon ? "daemon:nightlinks" : "self", o.daemon ? "self:tend" : null, o.daemon ? "baseline score 0.71" : null]);
}

const vid = {
  obs: async (id: number): Promise<string> => {
    const r = await dbOf(t.env).one<{ entity_id: number }>(`SELECT entity_id FROM observations WHERE id = $1`, [id]);
    return `obs-${r!.entity_id}-${id}`;
  },
  journal: (id: number): string => `journal-${id}`,
};

/** The Memories section of an answer, and the Closest block, as text. */
function sections(text: string): { memories: string; closest: string } {
  const memAt = text.indexOf(SEARCH_MEMORIES_HEADING(""));
  const cloAt = text.indexOf(SEARCH_CLOSEST_HEADING);
  const closest = cloAt < 0 ? "" : text.slice(cloAt, text.indexOf(SEARCH_CLOSEST_SCALE, cloAt) < 0 ? undefined : text.indexOf(SEARCH_CLOSEST_SCALE, cloAt));
  return { memories: memAt < 0 ? "" : text.slice(memAt), closest };
}
/** The tokens that appear in `section`, in the order they appear. */
const orderOf = (section: string, tokens: string[]): string[] =>
  tokens.filter((x) => section.includes(x)).sort((a, b) => section.indexOf(a) - section.indexOf(b));

const ASK = "moved elsewhere recently";
const search = (extra: Record<string, unknown> = {}): Promise<string> => handleMindSearch(t.env, { query: ASK, n_results: 10, ...extra });

/**
 * The scene most tests share. The fact (P, at 0 degrees) was replaced by N (70 degrees, two days ago). A journal J from ten
 * days ago restates P (20 degrees: cosine .94 to P, .64 to N). The question sits at 15 degrees, so J is far nearer to it
 * than N is and, without the rule, ranks above N.
 */
async function scene(o: { journalDaysAgo?: number } = {}): Promise<{ p: number; n: number; j: number }> {
  const p = await obs("PLATE the kiln is kept at the harbour for now", { angle: 0, daysAgo: 30 });
  const n = await obs("NEWEST the kiln was moved to the shed last week", { angle: 70, daysAgo: 2 });
  await supersede(p, n);
  const j = await journal("JOURNAL left the kiln at the harbour, as before", { angle: 20, daysAgo: o.journalDaysAgo ?? 10 });
  return { p, n, j };
}

// ---------------------------------------------------------------------------
// The rule, in mind_search
// ---------------------------------------------------------------------------

test("control: with nothing recorded about a change, the nearer journal ranks above the newer observation", async () => {
  await obs("NEWEST the kiln was moved to the shed last week", { angle: 70, daysAgo: 2 });
  await journal("JOURNAL left the kiln at the harbour, as before", { angle: 20, daysAgo: 10 });
  const { memories } = sections(await search());
  assert.deepEqual(orderOf(memories, ["JOURNAL", "NEWEST"]), ["JOURNAL", "NEWEST"]);
});

test("a newer observation ranks above the older journal that restates the fact it replaced; the journal is still there, dated", async () => {
  await scene();
  const text = await search();
  const { memories, closest } = sections(text);
  assert.deepEqual(orderOf(memories, ["JOURNAL", "NEWEST"]), ["NEWEST", "JOURNAL"], "the current fact first");
  assert.ok(memories.includes("JOURNAL"), "the journal is still in the results");
  assert.ok(memories.includes("2026-10-01"), "and still carries its date");
  assert.ok(!memories.includes("PLATE") && !text.includes("PLATE"), "the superseded observation itself stays out, as before");
  assert.deepEqual(orderOf(closest, ["JOURNAL", "NEWEST"]), ["NEWEST", "JOURNAL"], "Closest follows");
});

test("every line is still shown: the rule moves a line, it never removes one", async () => {
  await scene();
  const filler = [] as number[];
  for (let i = 0; i < 4; i++) filler.push(await journal(`FILLER${i} an unrelated afternoon`, { angle: 25 + i * 3, daysAgo: 20 + i }));
  const { memories } = sections(await search());
  for (const tok of ["JOURNAL", "NEWEST", "FILLER0", "FILLER1", "FILLER2", "FILLER3"]) assert.ok(memories.includes(tok), tok);
});

test("not across different things: a journal about something else stays where it ranks", async () => {
  const { n } = await scene();
  // About a different matter: far from the replaced fact (cosine to P about .5, under the bar), and nearer the question than N.
  await journal("ELSEWHERE the allotment gate needs a new hinge", { angle: 60, daysAgo: 10 });
  await journal("ELSEWHERE2 the allotment shed roof leaks", { angle: 50, daysAgo: 10 });
  const ys = await readYields(t.env, [vid.journal(1), vid.journal(2), vid.journal(3), await vid.obs(n)]);
  assert.deepEqual([...ys.keys()], [vid.journal(1)], "only the journal that restates the replaced fact yields");
  const { memories } = sections(await search());
  const order = orderOf(memories, ["ELSEWHERE2", "NEWEST"]);
  assert.deepEqual(order, ["ELSEWHERE2", "NEWEST"], "the other matter keeps its place above N");
});

test("not across different entities: an older observation of another entity near the replaced fact is not moved", async () => {
  const { n } = await scene();
  // Same words as the old fact, but Rusty's: it was never replaced by anything, and an observation is not judged by the vector bar.
  const other = await obs("OTHERS Rusty keeps the kiln at the harbour", { who: "Rusty", angle: 20, daysAgo: 10 });
  const ys = await readYields(t.env, [await vid.obs(other), await vid.obs(n)]);
  assert.equal(ys.size, 0);
  const { memories } = sections(await search());
  assert.deepEqual(orderOf(memories, ["OTHERS", "NEWEST"]), ["OTHERS", "NEWEST"]);
});

test("a journal recorded after the newer observation is a newer claim and is not moved", async () => {
  const { n, j } = await scene({ journalDaysAgo: 1 });
  const ys = await readYields(t.env, [vid.journal(j), await vid.obs(n)]);
  assert.equal(ys.size, 0);
  const { memories } = sections(await search());
  assert.deepEqual(orderOf(memories, ["JOURNAL", "NEWEST"]), ["JOURNAL", "NEWEST"]);
});

test("when it happened decides, where the journal says: an old entry written late is still older", async () => {
  const { n, j } = await scene({ journalDaysAgo: 1 });
  // Written yesterday, but about a day before the fact changed.
  await t.db.query(`UPDATE journals SET happened_at = now() - interval '12 days' WHERE id = $1`, [j]);
  const ys = await readYields(t.env, [vid.journal(j), await vid.obs(n)]);
  assert.deepEqual([...ys.keys()], [vid.journal(j)]);
});

test("a journal nearer the new fact than the old one is not a restatement of the old", async () => {
  const { n } = await scene();
  const near = await journal("NEARNEW moved the kiln to the shed", { angle: 62, daysAgo: 8 });
  const ys = await readYields(t.env, [vid.journal(near), await vid.obs(n)]);
  assert.equal(ys.size, 0);
});

test("include_expired asks for the history: the superseded row is shown, tagged, and the order is left as ranked", async () => {
  await scene();
  const text = await search({ include_expired: true });
  const { memories } = sections(text);
  assert.ok(memories.includes("PLATE"), "the superseded observation is shown");
  assert.ok(memories.includes("[superseded]"), "tagged as superseded");
  assert.deepEqual(orderOf(memories, ["JOURNAL", "NEWEST"]), ["JOURNAL", "NEWEST"], "not reordered");
});

test("a chain of replacements: the oldest fact's restatement goes below the newest line, and the middle fact is not shown", async () => {
  const first = await obs("FIRST the kiln is at the harbour", { angle: 0, daysAgo: 60 });
  const second = await obs("SECOND the kiln is at the shed", { angle: 40, daysAgo: 30 });
  const third = await obs("THIRD the kiln is at the barn", { angle: 80, daysAgo: 3 });
  await supersede(first, second);
  await supersede(second, third);
  const j = await journal("JOURNAL the kiln sits at the harbour", { angle: 18, daysAgo: 45 });
  const ids = [vid.journal(j), await vid.obs(third), await vid.obs(second), await vid.obs(first)];
  const ys = await readYields(t.env, ids);
  assert.deepEqual([...ys], [[vid.journal(j), [await vid.obs(third)]]], "a search or the cue never has a replaced row to place: only the journal yields");
  const raw = await readYields(t.env, ids, { replaced: true });
  assert.deepEqual(raw.get(await vid.obs(second)), [await vid.obs(third)], "the harness's raw list: a replaced fact goes below what replaced it");
  assert.deepEqual(raw.get(await vid.obs(first)), [await vid.obs(third)]);
  const { memories } = sections(await search());
  assert.deepEqual(orderOf(memories, ["JOURNAL", "THIRD"]), ["THIRD", "JOURNAL"]);
  assert.ok(!memories.includes("FIRST") && !memories.includes("SECOND"));
});

test("an archived newer observation is not a reason to move anything", async () => {
  const { n } = await scene();
  await t.db.query(`UPDATE observations SET archived_at = now() WHERE id = $1`, [n]);
  const ys = await readYields(t.env, [vid.journal(1), await vid.obs(n)]);
  assert.equal(ys.size, 0);
});

// ---------------------------------------------------------------------------
// The mind's own words: overturned, changed_mind
// ---------------------------------------------------------------------------

test("a confirmed overturned link puts the older observation below the one that overturned it", async () => {
  const older = await obs("OLDER I believe the plan will hold", { angle: 18, daysAgo: 20 });
  const newer = await obs("NEWER the plan did not hold", { angle: 70, daysAgo: 3 });
  await link(["observations", newer], ["observations", older], "overturned");
  const ys = await readYields(t.env, [await vid.obs(older), await vid.obs(newer)]);
  assert.deepEqual(ys.get(await vid.obs(older)), [await vid.obs(newer)]);
  const { memories } = sections(await search());
  assert.deepEqual(orderOf(memories, ["OLDER", "NEWER"]), ["NEWER", "OLDER"]);
  assert.ok(memories.includes("OLDER"), "still there");
});

test("a confirmed changed_mind link from a journal to an older journal does the same", async () => {
  const older = await journal("OLDERJ I will stay", { angle: 18, daysAgo: 20 });
  const newer = await journal("NEWERJ I changed my mind and will go", { angle: 70, daysAgo: 3 });
  await link(["journals", newer], ["journals", older], "changed_mind");
  const ys = await readYields(t.env, [vid.journal(older), vid.journal(newer)]);
  assert.deepEqual(ys.get(vid.journal(older)), [vid.journal(newer)]);
});

test("kept_despite: the mind keeps what it overturned, so it is not moved", async () => {
  const older = await obs("OLDER I believe the plan will hold", { angle: 18, daysAgo: 20 });
  const newer = await obs("NEWER the plan did not hold", { angle: 70, daysAgo: 3 });
  await link(["observations", newer], ["observations", older], "overturned");
  const keeper = await journal("KEEPER I keep believing it anyway", { angle: 90, daysAgo: 1 });
  await link(["journals", keeper], ["observations", older], "kept_despite");
  const ys = await readYields(t.env, [await vid.obs(older), await vid.obs(newer)]);
  assert.equal(ys.size, 0);
});

test("a link the mind has not confirmed, one it declined, and a kind that is not a change say nothing", async () => {
  const older = await obs("OLDER I believe the plan will hold", { angle: 18, daysAgo: 20 });
  const newer = await obs("NEWER the plan did not hold", { angle: 70, daysAgo: 3 });
  await link(["observations", newer], ["observations", older], "overturned", { status: "proposed" });
  await link(["observations", newer], ["observations", older], "changed_mind", { status: "declined" });
  await link(["observations", newer], ["observations", older], "continues");
  await link(["observations", newer], ["observations", older], "resonates");
  assert.equal((await readYields(t.env, [await vid.obs(older), await vid.obs(newer)])).size, 0);
});

test("a link to a line that is not among the results moves nothing", async () => {
  const older = await obs("OLDER I believe the plan will hold", { angle: 18, daysAgo: 20 });
  const newer = await obs("NEWER the plan did not hold", { angle: 70, daysAgo: 3 });
  await link(["observations", newer], ["observations", older], "overturned");
  const other = await journal("OTHER something else", { angle: 30, daysAgo: 5 });
  assert.equal((await readYields(t.env, [await vid.obs(older), vid.journal(other)])).size, 0);
});

// ---------------------------------------------------------------------------
// The cue
// ---------------------------------------------------------------------------

const CUE_MESSAGE = "where did I leave the kiln named Wynorick these days";

test("the cue's top line is the current fact, and the older journal is still its second line", async () => {
  questionAt = 0;
  const p = await obs("PLATE the kiln named Wynorick is kept at the harbour for now", { angle: 0, daysAgo: 30 });
  const n = await obs("NEWEST the kiln named Wynorick was moved to the shed last week", { angle: 45, daysAgo: 2 });
  await supersede(p, n);
  await journal("JOURNAL left the kiln named Wynorick at the harbour, as before", { angle: 10, daysAgo: 10 });
  const answer = await cueFor(t.env, { message: CUE_MESSAGE, session: "newer" });
  assert.equal(answer.reason, "cued");
  assert.equal(answer.lines.length, 2);
  assert.match(answer.lines[0].text, /NEWEST/);
  assert.match(answer.lines[1].text, /JOURNAL/);
  assert.ok(answer.lines[1].day, "the older line keeps its date");
});

test("the cue, control: with no change recorded the nearer journal is the top line", async () => {
  questionAt = 0;
  await obs("NEWEST the kiln named Wynorick was moved to the shed last week", { angle: 45, daysAgo: 2 });
  await journal("JOURNAL left the kiln named Wynorick at the harbour, as before", { angle: 10, daysAgo: 10 });
  const answer = await cueFor(t.env, { message: CUE_MESSAGE, session: "control" });
  assert.match(answer.lines[0].text, /JOURNAL/);
});

// ---------------------------------------------------------------------------
// settleBelow
// ---------------------------------------------------------------------------

test("settleBelow puts a line just below the last newer line it yields to, and leaves the rest alone", () => {
  const ys = new Map([["a", ["c"]]]);
  assert.deepEqual(settleBelow(["a", "b", "c", "d"], (x) => x, ys), ["b", "c", "a", "d"]);
  assert.deepEqual(settleBelow(["c", "a", "b"], (x) => x, ys), ["c", "a", "b"], "already below");
  assert.deepEqual(settleBelow(["a", "b"], (x) => x, ys), ["a", "b"], "the newer line is not in the list");
  assert.deepEqual(settleBelow(["a", "b", "c"], (x) => x, new Map()), ["a", "b", "c"]);
});

test("settleBelow with two newer lines goes below the later of them; the same lines always come back", () => {
  const ys = new Map([["a", ["b", "d"]]]);
  const out = settleBelow(["a", "b", "c", "d", "e"], (x) => x, ys);
  assert.deepEqual(out, ["b", "c", "d", "a", "e"]);
  assert.deepEqual([...out].sort(), ["a", "b", "c", "d", "e"]);
});

test("settleBelow settles a chain, and ends on data that cycles", () => {
  const chain = new Map([["a", ["b"]], ["b", ["c"]]]);
  assert.deepEqual(settleBelow(["a", "b", "c"], (x) => x, chain), ["c", "b", "a"]);
  // Lines that wait on each other keep their original order, at the end, after everything that can be placed.
  const cycle = new Map([["a", ["b"]], ["b", ["a"]]]);
  assert.deepEqual(settleBelow(["a", "b"], (x) => x, cycle), ["a", "b"]);
  assert.deepEqual(settleBelow(["b", "a"], (x) => x, cycle), ["b", "a"]);
  assert.deepEqual(settleBelow(["a", "x", "b", "y"], (x) => x, cycle), ["x", "y", "a", "b"]);
  assert.deepEqual(settleBelow(["a", "b"], (x) => x, new Map([["a", ["a"]]])), ["a", "b"], "a line cannot wait on itself");
});

// ---------------------------------------------------------------------------
// The cue's window
// ---------------------------------------------------------------------------

test("ranksWithin: the swap stays inside the window; a stale line at rank 1 and a current one at rank 11 change nothing", () => {
  const line = (id: string, rank: number) => ({ id, rank });
  const lines = [line("stale", 1), ...Array.from({ length: 9 }, (_, i) => line(`f${i}`, i + 2)), line("current", 11)];
  const out = ranksWithin(lines, (l) => l.id, new Map([["stale", ["current"]]]), 10);
  assert.deepEqual([...out], lines.map((l) => [l.id, l.rank]), "every rank as it was");
  // The window holds the same ten ranks, and the current line did not enter it.
  assert.equal(out.get("current"), 11);
  assert.equal(out.get("stale"), 1);
});

test("ranksWithin: inside the window the pair swaps ranks, and the lines outside keep theirs", () => {
  const lines = [{ id: "stale", rank: 1 }, { id: "b", rank: 2 }, { id: "current", rank: 3 }, { id: "far", rank: 14 }];
  const out = ranksWithin(lines, (l) => l.id, new Map([["stale", ["current"]]]), 10);
  assert.equal(out.get("b"), 1);
  assert.equal(out.get("current"), 2);
  assert.equal(out.get("stale"), 3);
  assert.equal(out.get("far"), 14);
  assert.deepEqual([...out.values()].sort((a, b) => a - b), [1, 2, 3, 14], "the same ranks are handed out");
});

// ---------------------------------------------------------------------------
// A failed read never mutes a search or the cue
// ---------------------------------------------------------------------------

async function withLoggedErrors<T>(work: () => Promise<T>): Promise<{ value: T; logged: string[] }> {
  const logged: string[] = [];
  const was = console.error;
  console.error = (...a: unknown[]) => { logged.push(a.map(String).join(" ")); };
  try {
    return { value: await work(), logged };
  } finally {
    console.error = was;
  }
}

test("search: if the order cannot be read, the results come back as ranked and the log holds an error class, not the words", async () => {
  await scene();
  const broken = { ...t.env, DB_OVERRIDE: failWhen(dbOf(t.env), /has_pred/, () => Object.assign(new Error("SECRETWORDS the kiln at the harbour"), { code: "57014" })) } as typeof t.env;
  const { value, logged } = await withLoggedErrors(() => handleMindSearch(broken, { query: ASK, n_results: 10 }));
  assert.deepEqual(orderOf(sections(value).memories, ["JOURNAL", "NEWEST"]), ["JOURNAL", "NEWEST"], "ranked as before");
  const said = logged.filter((l) => l.includes("newer-first"));
  assert.equal(said.length, 1);
  assert.match(said[0], /57014/);
  assert.ok(!logged.join("\n").includes("SECRETWORDS"), "the message is never logged");
});

test("the cue: if the order cannot be read, it still speaks, in fused order, on its own bounded connection", async () => {
  questionAt = 0;
  const p = await obs("PLATE the kiln named Wynorick is kept at the harbour for now", { angle: 0, daysAgo: 30 });
  const n = await obs("NEWEST the kiln named Wynorick was moved to the shed last week", { angle: 45, daysAgo: 2 });
  await supersede(p, n);
  await journal("JOURNAL left the kiln named Wynorick at the harbour, as before", { angle: 10, daysAgo: 10 });
  const seen: string[] = [];
  const broken = { ...t.env, DB_OVERRIDE: tapConnections(dbOf(t.env), (sql) => {
    seen.push(sql);
    if (/has_pred/.test(sql)) throw Object.assign(new Error("SECRETWORDS"), { code: "57014" });
  }) } as typeof t.env;
  const { value: answer, logged } = await withLoggedErrors(() => cueFor(broken, { message: CUE_MESSAGE, session: "broken" }));
  assert.equal(answer.reason, "cued");
  assert.match(answer.lines[0].text, /JOURNAL/, "fused order, since the read failed");
  assert.ok(seen.some((s) => /has_pred/.test(s)), "the read ran on the cue's connection (the tap on connections saw it)");
  assert.ok(seen.some((s) => /statement_timeout/.test(s)), "under the cue's statement timeout");
  assert.ok(logged.some((l) => /newer-first/.test(l) && /57014/.test(l)));
  assert.ok(!logged.join("\n").includes("SECRETWORDS"));
});

// ---------------------------------------------------------------------------
// The cap, the chain, the house's reading of kept_despite
// ---------------------------------------------------------------------------

test("the cap trims the least-seen pairs, and says so once, with counts and no words", async () => {
  // A chain of seven (six replaced facts), and more journals than the cap allows pairs for.
  const chain: number[] = [];
  for (let i = 0; i < 6; i++) chain.push(await obs(`ANCESTOR${i} kiln fact`, { angle: 0, daysAgo: 60 - i }));
  const newest = await obs("NEWEST kiln fact", { angle: 80, daysAgo: 2 });
  for (let i = 0; i < 6; i++) await supersede(chain[i], i === 5 ? newest : chain[i + 1]);
  const js: number[] = [];
  const count = Math.floor(MAX_TRIPLES / 6) + 1;
  for (let i = 0; i < count; i++) js.push(await journal(`JOURNAL${i} left the kiln`, { angle: 10, daysAgo: 20 }));
  const ids = [await vid.obs(newest), ...js.map(vid.journal)];
  const { value: ys, logged } = await withLoggedErrors(() => readYields(t.env, ids));
  assert.deepEqual(ys.get(vid.journal(js[0])), [await vid.obs(newest)], "the top-ranked journal was compared");
  assert.equal(ys.has(vid.journal(js[count - 1])), false, "the lowest-ranked journal's pairs were trimmed");
  assert.equal(ys.size, count - 1);
  const said = logged.filter((l) => l.includes("newer-first"));
  assert.equal(said.length, 1, "once");
  assert.ok(said[0].includes(String(count * 6)) && said[0].includes(String(MAX_TRIPLES)));
  assert.ok(!logged.join("\n").includes("JOURNAL"), "no content");
});

test("below the cap nothing is logged", async () => {
  const { n, j } = await scene();
  const { value, logged } = await withLoggedErrors(() => readYields(t.env, [vid.journal(j), `obs-${entities.get("Mara")}-${n}`]));
  assert.equal(value.size, 1);
  assert.equal(logged.length, 0);
});

test("a chain is followed CHAIN_DEPTH replacements back, and no further", async () => {
  // A restatement of the oldest fact, in chains one short of the depth and one past it. Only the oldest fact is near the journal.
  async function chainOf(length: number): Promise<{ journalId: number; newest: number }> {
    const ids: number[] = [];
    for (let i = 0; i < length; i++) ids.push(await obs(`LINK${length}_${i} kiln fact`, { angle: i === 0 ? 0 : 70, daysAgo: 100 - i }));
    const newest = await obs(`NEWEST${length} kiln fact`, { angle: 70, daysAgo: 2 });
    for (let i = 0; i < length; i++) await supersede(ids[i], i === length - 1 ? newest : ids[i + 1]);
    const journalId = await journal(`JOURNAL${length} left the kiln`, { angle: 8, daysAgo: 50 });
    return { journalId, newest };
  }
  assert.ok(CHAIN_DEPTH >= 2);
  const reachable = await chainOf(CHAIN_DEPTH);
  const tooFar = await chainOf(CHAIN_DEPTH + 1);
  const a = await readYields(t.env, [await vid.obs(reachable.newest), vid.journal(reachable.journalId)]);
  assert.deepEqual(a.get(vid.journal(reachable.journalId)), [await vid.obs(reachable.newest)], "the oldest fact is CHAIN_DEPTH back: reached");
  const b = await readYields(t.env, [await vid.obs(tooFar.newest), vid.journal(tooFar.journalId)]);
  assert.equal(b.size, 0, "one further back: not reached");
});

test("a journal has no entity: it goes below a replacement of another entity's fact that it sounds like, by design", async () => {
  const p = await obs("PLATE Rusty keeps the kiln at the harbour", { who: "Rusty", angle: 0, daysAgo: 30 });
  const n = await obs("NEWEST Rusty moved the kiln to the shed", { who: "Rusty", angle: 70, daysAgo: 2 });
  await supersede(p, n);
  // Written of Mara's kiln, but a journal says nothing of whose it is: as near to the replaced fact as the bar says, it is a restatement.
  const j = await journal("JOURNAL Mara left her kiln at the harbour, as before", { angle: 20, daysAgo: 10 });
  const ys = await readYields(t.env, [vid.journal(j), await vid.obs(n)]);
  assert.deepEqual(ys.get(vid.journal(j)), [await vid.obs(n)]);
  // Still shown, still dated: it is moved, not hidden.
  const { memories } = sections(await search());
  assert.ok(memories.includes("JOURNAL") && memories.includes("2026-10-01"));
});

function ownLink(id: number, kind: string, from: number, to: number, at: number): OwnLink {
  return { id, from: { table: "observations", id: String(from) }, to: { table: "observations", id: String(to) }, kind, actAt: new Date(at) };
}

test("standingOverturns is the house reading: a kept_despite later than the latest overturn ends it, an earlier one does not", () => {
  const key = ageingKey("observations", 1);
  assert.equal(standingOverturns([ownLink(1, "overturned", 2, 1, 100)]).get(key)?.id, 1);
  assert.equal(standingOverturns([ownLink(1, "overturned", 2, 1, 100), ownLink(2, "kept_despite", 3, 1, 200)]).has(key), false, "kept later");
  assert.equal(standingOverturns([ownLink(1, "kept_despite", 3, 1, 50), ownLink(2, "overturned", 2, 1, 100)]).has(key), true, "kept earlier: the overturn stands");
  // A later overturn after the kept_despite stands again, by its latest.
  assert.equal(standingOverturns([ownLink(1, "overturned", 2, 1, 100), ownLink(2, "kept_despite", 3, 1, 200), ownLink(3, "overturned", 4, 1, 300)]).get(key)?.id, 3);
  // Ageing's quiet reading is the same one.
  const ends = new Map([[key, {} as EndFacts]]);
  assert.deepEqual([...quietOf([ownLink(1, "overturned", 2, 1, 100), ownLink(2, "kept_despite", 3, 1, 200)], ends).keys()], []);
  assert.deepEqual([...quietOf([ownLink(1, "overturned", 2, 1, 100)], ends).keys()], [key]);
});

test("kept_despite earlier than the overturn does not save the older line; one later does", async () => {
  const older = await obs("OLDER I believe the plan will hold", { angle: 18, daysAgo: 20 });
  const newer = await obs("NEWER the plan did not hold", { angle: 70, daysAgo: 3 });
  const keeper = await journal("KEEPER I keep believing it anyway", { angle: 90, daysAgo: 1 });
  await link(["journals", keeper], ["observations", older], "kept_despite");
  await link(["observations", newer], ["observations", older], "overturned");
  const ids = [await vid.obs(older), await vid.obs(newer)];
  assert.deepEqual((await readYields(t.env, ids)).get(ids[0]), [ids[1]], "the overturn came after: it stands");
  const keeperAgain = await journal("KEEPER2 I keep it still", { angle: 95, daysAgo: 0 });
  await link(["journals", keeperAgain], ["observations", older], "kept_despite");
  assert.equal((await readYields(t.env, ids)).size, 0, "a kept_despite after the overturn: it does not");
});

test("only the mind's own kept_despite counts: a daemon's offer confirmed without a reason of its own keeps nothing", async () => {
  const older = await obs("OLDER I believe the plan will hold", { angle: 18, daysAgo: 20 });
  const newer = await obs("NEWER the plan did not hold", { angle: 70, daysAgo: 3 });
  const keeper = await journal("KEEPER I keep believing it anyway", { angle: 90, daysAgo: 1 });
  await link(["observations", newer], ["observations", older], "overturned");
  await link(["journals", keeper], ["observations", older], "kept_despite", { daemon: true });
  const ids = [await vid.obs(older), await vid.obs(newer)];
  assert.deepEqual((await readYields(t.env, ids)).get(ids[0]), [ids[1]]);
  // And an overturn that is only the daemon's offer is not the mind's word either.
  await t.db.exec(`DELETE FROM memory_links`);
  await link(["observations", newer], ["observations", older], "overturned", { daemon: true });
  assert.equal((await readYields(t.env, ids)).size, 0);
});

test("changed_mind reorders even where a later kept_despite exists: it is the mind saying it changed its mind", async () => {
  const older = await obs("OLDER I will stay", { angle: 18, daysAgo: 20 });
  const newer = await obs("NEWER I changed my mind and will go", { angle: 70, daysAgo: 3 });
  const keeper = await journal("KEEPER still", { angle: 90, daysAgo: 1 });
  await link(["observations", newer], ["observations", older], "changed_mind");
  await link(["journals", keeper], ["observations", older], "kept_despite");
  const ids = [await vid.obs(older), await vid.obs(newer)];
  assert.deepEqual((await readYields(t.env, ids)).get(ids[0]), [ids[1]]);
});

// ---------------------------------------------------------------------------
// What the order costs
// ---------------------------------------------------------------------------

const NEWER_FIRST_SQL = [/has_pred/, /RECURSIVE chain/, /unnest\(\$1::text\[\], \$2::text\[\], \$3::int\[\]\)/, /to_table = 'observations' AND to_id = ANY/];

async function statementsOfOrder(work: (env: typeof t.env) => Promise<unknown>): Promise<string[]> {
  const kinds: string[] = [];
  const env = { ...t.env, DB_OVERRIDE: tapDb(dbOf(t.env), (sql) => {
    const i = NEWER_FIRST_SQL.findIndex((re) => re.test(sql));
    if (i >= 0) kinds.push(["facts", "chain", "compare", "links"][i]);
  }) } as typeof t.env;
  await work(env);
  return kinds;
}

test("cost: a search where nothing is retired reads two statements for the order; observations alone, still two", async () => {
  for (let i = 0; i < 4; i++) await obs(`PLAIN${i} kiln fact`, { angle: 10 + i * 5, daysAgo: 5 + i });
  for (let i = 0; i < 4; i++) await journal(`PLAINJ${i} kiln day`, { angle: 12 + i * 5, daysAgo: 8 + i });
  assert.deepEqual(await statementsOfOrder((env) => handleMindSearch(env, { query: ASK, n_results: 10 })), ["facts", "links"]);
});

test("cost: with a supersession and a journal, four statements; the comparison only when a pair exists", async () => {
  await scene();
  assert.deepEqual(await statementsOfOrder((env) => handleMindSearch(env, { query: ASK, n_results: 10 })), ["facts", "chain", "compare", "links"]);
  // A supersession but no journal in the list: no chain, no comparison.
  await t.db.exec(`DELETE FROM journals; DELETE FROM embeddings WHERE source_type = 'journal'`);
  await obs("PLAIN kiln fact", { angle: 25, daysAgo: 9 });
  assert.deepEqual(await statementsOfOrder((env) => handleMindSearch(env, { query: ASK, n_results: 10 })), ["facts", "links"]);
});

test("cost: the order is read for the lines that will be shown, not for the whole pool", async () => {
  const seenIds: string[][] = [];
  for (let i = 0; i < 12; i++) await journal(`POOL${i} kiln day`, { angle: 10 + i, daysAgo: 8 + i });
  const env = { ...t.env, DB_OVERRIDE: tapDb(dbOf(t.env), (sql, params) => {
    if (/has_pred/.test(sql)) seenIds.push([...(params?.[1] as number[] ?? [])].map(String));
  }) } as typeof t.env;
  await handleMindSearch(env, { query: ASK, n_results: 3 });
  assert.equal(seenIds.length, 1);
  assert.ok(seenIds[0].length <= 6, `at most the three shown and Closest's three, not twelve: ${seenIds[0].length}`);
});

test("readYields with fewer than two lines, or lines that are not memories, reads nothing", async () => {
  assert.equal((await readYields(t.env, [])).size, 0);
  assert.equal((await readYields(t.env, ["journal-1"])).size, 0);
  assert.equal((await readYields(t.env, ["img-1", "thread-x", "dream-3"])).size, 0);
});
