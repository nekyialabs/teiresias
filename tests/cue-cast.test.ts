// The cue's cast (src/shared/cue-cast.ts, src/daemon/cue-hubs.ts, the dry run of POST /api/cue): which candidates the gate is
// shown and in what order. A real (PGlite) database with the real migrations, and the same fake embedder as tests/cue.test.ts:
// a memory with "[c=0.60]" in its text is at cosine 0.60 from every question.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after, before, beforeEach } from "node:test";

import { dbOf } from "../src/db";
import { runCueHubs } from "../src/daemon/cue-hubs";
import { appHandlers, fetchWith } from "../src/index";
import { cueFor, forgetCueCounts } from "../src/shared/cue";
import { capJournals, parseAsOf, parseJournalsMode, readCueJournals, rerankByHub, type HubReading } from "../src/shared/cue-cast";
import { ranksWithin } from "../src/shared/newer-first";
import { cueTalliesSettled } from "../src/shared/cue-days";
import { CUE_JOURNALS_DEFAULT, CUE_JOURNALS_PER_WINDOW, CUE_JOURNALS_WINDOW, CUE_HUB_LAMBDA } from "../src/shared/cue-defaults";
import { cueGate, judgeCue, type CueCandidate } from "../src/shared/cue-gate";
import { forgetAllSeen, seenSessionCount } from "../src/shared/cue-seen";
import { workersProvider } from "../src/shared/embedding-providers";
import { getEmbeddings, setEmbeddingProvidersForTests } from "../src/shared/mind-helpers";
import { observationVectorItem, observationVectorText } from "../src/shared/observation-vector";
import { journalVectorItem } from "../src/memory/journals";
import { vectorUpsert } from "../src/vectors";
import type { Env } from "../src/types";
import { failWhen, tapConnections } from "./helpers/spy-db";
import { startTestDb, type TestDb } from "./helpers/test-db";

const KEY = "cue-cast-test-key";
const DIM = 768;
const ASK = "what did Mara say about it back then in the spring";

let t: TestDb;
let env: Env;
let entityId = 0;
let restore: () => void = () => undefined;
let embedCalls = 0;

const axis = (k: number): number[] => { const v = new Array<number>(DIM).fill(0); v[k % DIM] = 1; return v; };
function hash(text: string): number {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return h;
}
function fakeVector(text: string, task: string): number[] {
  if (task === "query") return axis(0);
  const m = /\[c=([0-9.]+)\]/.exec(text);
  const k = 1 + (hash(text) % (DIM - 1));
  if (!m) return axis(k);
  const c = Number(m[1]);
  const v = axis(k).map((x) => x * Math.sqrt(1 - c * c));
  v[0] = c;
  return v;
}

before(async () => {
  t = await startTestDb();
  env = { ...t.env, MIND_API_KEY: KEY } as unknown as Env;
  restore = setEmbeddingProvidersForTests({
    workers: { model: workersProvider.model, async embed(_e, texts, task) { embedCalls += task === "query" ? texts.length : 0; return texts.map((x) => fakeVector(x, task)); } },
  });
  entityId = (await dbOf(env).one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Mara', 'person') RETURNING id`))!.id;
});
after(async () => { restore(); await t.stop(); });

beforeEach(async () => {
  setEmbeddingProvidersForTests({})();
  embedCalls = 0;
  forgetAllSeen();
  forgetCueCounts();
  await cueTalliesSettled();
  await t.db.exec(`DELETE FROM cue_days; DELETE FROM hub_run; DELETE FROM embeddings; DELETE FROM observations; DELETE FROM journals; DELETE FROM mind_settings WHERE key IN ('cue', 'external_embedding', 'cue_journals')`);
  await setting("cue", true);
  await setting("external_embedding", true);
});

async function setting(key: string, value: unknown): Promise<void> {
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, JSON.stringify(value)]);
}

async function remember(content: string, daysAgo = 3): Promise<string> {
  const row = await dbOf(env).one<{ id: number; added_at: string }>(
    `INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1, $2, 'medium', now() - make_interval(days => $3::int)) RETURNING id, added_at`,
    [entityId, content, daysAgo],
  );
  const [vector] = await getEmbeddings(env, [observationVectorText({ entityName: "Mara", content })]);
  await vectorUpsert(dbOf(env), [observationVectorItem({
    entityId, observationId: row!.id, entityName: "Mara", content, context: "default", weight: "medium", certainty: "believed",
    source: "conversation", addedAt: new Date(row!.added_at).toISOString(),
  }, vector)]);
  return `obs-${entityId}-${row!.id}`;
}

async function journal(content: string, daysAgo = 5): Promise<string> {
  const row = await dbOf(env).one<{ id: number }>(
    `INSERT INTO journals (entry_date, content, created_at) VALUES ('2026-10-04', $1, now() - make_interval(days => $2::int)) RETURNING id`, [content, daysAgo]);
  const [vector] = await getEmbeddings(env, [content]);
  await vectorUpsert(dbOf(env), [journalVectorItem({ id: row!.id, entry: content, entryDate: "2026-10-04", addedAt: new Date().toISOString() }, vector)]);
  return `journal-${row!.id}`;
}

function post(body: unknown, headers: Record<string, string> = { Authorization: `Bearer ${KEY}` }): Promise<Response> {
  return fetchWith(new Request("http://localhost/api/cue", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) }), env, appHandlers);
}

interface DryBody {
  dry: boolean; reason: string; would_show: string[]; as_of: string | null; cue_journals: string | null; below_floor: number; not_live: number;
  hub: { on: boolean; median: number | null; lambda: number } | null;
  candidates: Array<{ id: string; kind: string; row: number; day: string | null; rank: number | null; search_rank: number; cosine: number | null; word_lane: boolean;
    shared_rare: string[]; commonness: number | null; adjusted: number | null; text: string; line: string; verdict: string; reason: string }>;
}
const dry = async (extra: Record<string, unknown> = {}, message = ASK): Promise<DryBody> => {
  const response = await post({ message, dry: true, ...extra });
  assert.equal(response.status, 200);
  return await response.json() as DryBody;
};

// ---------------------------------------------------------------------------
// The pure parts
// ---------------------------------------------------------------------------

test("cue_journals: capped is the default, a junk value is the default, and the three words are the three modes", () => {
  assert.equal(CUE_JOURNALS_DEFAULT, "capped");
  for (const junk of [undefined, null, "", "Capped", "some", 3, true, {}, ["all"]]) assert.equal(parseJournalsMode(junk), "capped", String(junk));
  for (const mode of ["capped", "all", "none"] as const) assert.equal(parseJournalsMode(mode), mode);
});

test("capJournals: all keeps everything, none keeps observations only, capped holds one journal in every four, best first", () => {
  type C = { rank: number; kind: "observation" | "journal" };
  const kindOf = (c: C): "observation" | "journal" => c.kind;
  // A list that is mostly journals, in a scrambled order: ranks decide.
  const list: C[] = Array.from({ length: 12 }, (_, i) => ({ rank: i + 1, kind: i % 5 === 4 ? "observation" : "journal" }));
  const scrambled = [...list].reverse();
  assert.deepEqual(capJournals(scrambled, kindOf, "all").kept.map((c) => c.rank), list.map((c) => c.rank));
  const none = capJournals(scrambled, kindOf, "none");
  assert.ok(none.kept.every((c) => c.kind === "observation") && none.dropped.every((c) => c.kind === "journal"));
  assert.equal(none.kept.length + none.dropped.length, 12);
  const capped = capJournals(scrambled, kindOf, "capped");
  assert.equal(capped.kept.length + capped.dropped.length, 12, "nothing is lost, only sorted");
  assert.ok(capped.kept.every((c, i, all) => i === 0 || all[i - 1].rank < c.rank), "kept in rank order");
  assert.ok(capped.dropped.every((c) => c.kind === "journal"), "an observation is never dropped");
  assert.equal(capped.kept[0].rank, 1, "the best journal stays");
  // The cap holds across the window: among any four candidates in a row, at most one journal.
  for (let i = 0; i + CUE_JOURNALS_WINDOW <= capped.kept.length; i++) {
    const journals = capped.kept.slice(i, i + CUE_JOURNALS_WINDOW).filter((c) => c.kind === "journal").length;
    assert.ok(journals <= CUE_JOURNALS_PER_WINDOW, `window at ${i} holds ${journals} journals`);
  }
});

test("capJournals: holds at one in four over many shapes", () => {
  let seed = 7;
  const next = (): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let round = 0; round < 200; round++) {
    const list = Array.from({ length: 10 }, (_, i) => ({ rank: i + 1, kind: (next() < 0.6 ? "journal" : "observation") as "journal" | "observation" }));
    const kept = capJournals(list, (c) => c.kind, "capped").kept;
    for (let i = 0; i + 4 <= kept.length; i++) assert.ok(kept.slice(i, i + 4).filter((c) => c.kind === "journal").length <= 1);
    // And it is not stingier than it must be: a journal is dropped only when one of the three before it was kept as a journal.
    const droppedRanks = new Set(list.map((c) => c.rank).filter((r) => !kept.some((k) => k.rank === r)));
    for (const r of droppedRanks) {
      const before = kept.filter((k) => k.rank < r).slice(-3);
      assert.ok(before.some((k) => k.kind === "journal"), `rank ${r} was dropped with no journal among the three before it`);
    }
  }
});

test("rerankByHub: a generic row goes below a specific one of the same cosine; a missing hub is the median; no median, no change", () => {
  const items = [
    { vectorId: "generic", rank: 1, cosine: 0.6 },
    { vectorId: "specific", rank: 2, cosine: 0.6 },
    { vectorId: "unseen", rank: 3, cosine: 0.6 },
    { vectorId: "words", rank: 4, cosine: null },
  ];
  const reading: HubReading = { median: 0.3, hubs: new Map([["generic", 0.5], ["specific", 0.2]]) };
  const rankOf = (w: ReturnType<typeof rerankByHub>, id: string): number => w.find((x) => x.item.vectorId === id)!.rank;
  const weighed = rerankByHub(items, reading, 1);
  // specific (hub 0.2, below the median) lifts, unseen (counted as the median) is neutral, generic (0.5) sinks.
  assert.deepEqual(["specific", "unseen", "generic"].map((id) => rankOf(weighed, id)), [1, 2, 3]);
  assert.equal(rankOf(weighed, "words"), 4, "a word match keeps its own place");
  const unseen = weighed.find((w) => w.item.vectorId === "unseen")!;
  assert.equal(unseen.commonness, 0.3, "a missing hub counts as the median");
  assert.ok(Math.abs(unseen.adjusted! - 0.6) < 1e-9, "and is not penalised");
  assert.ok(Math.abs(weighed.find((w) => w.item.vectorId === "generic")!.adjusted! - (0.6 - 1 * (0.5 - 0.3))) < 1e-9);
  // No median yet (no hub computed): nothing moves and nothing is claimed.
  const none = rerankByHub(items, { median: null, hubs: new Map() }, 1);
  assert.deepEqual(none.map((w) => w.rank), [1, 2, 3, 4]);
  assert.ok(none.every((w) => w.commonness === null));
  // Lambda 0 is no effect.
  assert.deepEqual(rerankByHub(items, reading, 0).map((w) => w.rank), [1, 2, 3, 4]);
  // A tie with equal hubs keeps the search's order.
  assert.deepEqual(rerankByHub(items.slice(0, 3), { median: 0.3, hubs: new Map() }, 1).map((w) => w.rank), [1, 2, 3]);
  assert.ok(CUE_HUB_LAMBDA > 0);
});

test("rerankByHub: the search's order stands except where commonness decides; a word-lane hit with a lower cosine is not buried by a cosine order", () => {
  const items = [
    { vectorId: "words-first", rank: 1, cosine: 0.4 },
    { vectorId: "closer", rank: 2, cosine: 0.7 },
    { vectorId: "generic", rank: 3, cosine: 0.7 },
    { vectorId: "plain", rank: 4, cosine: 0.7 },
  ];
  const rankOf = (w: ReturnType<typeof rerankByHub>, id: string): number => w.find((x) => x.item.vectorId === id)!.rank;
  // Every hub at the median: nothing moves, though a pure cosine order would put "words-first" last.
  const level = rerankByHub(items, { median: 0.5, hubs: new Map([["generic", 0.5]]) }, 1);
  assert.deepEqual(items.map((i) => rankOf(level, i.vectorId)), [1, 2, 3, 4]);
  // A generic row with a hub above the median goes below the one behind it with the same cosine, and nothing else moves.
  const weighed = rerankByHub(items, { median: 0.5, hubs: new Map([["generic", 0.7]]) }, 1);
  assert.deepEqual(["words-first", "closer", "plain", "generic"].map((id) => rankOf(weighed, id)), [1, 2, 3, 4]);
  // A lower cosine never overtakes a higher one by its hub alone being lower: that is the search's call, not commonness's.
  const lowerHub = rerankByHub(items, { median: 0.5, hubs: new Map([["words-first", 0.1]]) }, 1);
  assert.deepEqual(items.map((i) => rankOf(lowerHub, i.vectorId)), [1, 2, 3, 4]);
});

test("judgeCue and cueGate cannot disagree: the lines are the candidates judged \"line\"", () => {
  const corpus = { docFreq: new Map([["zeppelin", 1], ["bicycle", 30]]), total: 100 };
  let seed = 11;
  const next = (): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const words = ["zeppelin", "bicycle", "harmonica", "garden", "ferry", "felt"];
  for (let round = 0; round < 300; round++) {
    const candidates: CueCandidate[] = Array.from({ length: 1 + Math.floor(next() * 12) }, (_, i) => ({
      id: `c${i}`, rank: 1 + Math.floor(next() * 14), cosine: next() < 0.2 ? null : 0.2 + next() * 0.5,
      text: `Mara ${words[Math.floor(next() * words.length)]} ${words[Math.floor(next() * words.length)]} again`,
    }));
    const message = `Mara and the ${words[Math.floor(next() * words.length)]} with a ${words[Math.floor(next() * words.length)]} and "zeppelin ferry" today`;
    const params = { wordMatchSharedRare: 1 + Math.floor(next() * 2), maxLines: 1 + Math.floor(next() * 3) };
    const decision = cueGate(message, candidates, corpus, params);
    const judged = judgeCue(message, candidates, corpus, params);
    assert.deepEqual(judged.filter((v) => v.verdict === "line").map((v) => v.candidate.id), decision.lines.map((l) => l.id));
    assert.equal(judged.length, candidates.length, "every candidate is judged");
    assert.ok(judged.every((v) => v.reason.length > 0));
  }
});

// ---------------------------------------------------------------------------
// The dry run
// ---------------------------------------------------------------------------

test("dry: the cast before the gate, every field, and the gate's verdict and reason on each candidate", async () => {
  const strong = await remember("Mara lined the drawer with green felt [c=0.60]");
  const weakRare = await remember("Mara kept a zeppelin ticket from the fair [c=0.40]");
  const under = await remember("Mara taught nobody the banjo [c=0.34]");
  const low = await remember("Mara ate toast [c=0.20]");
  const third = await remember("Mara waved at the ferry [c=0.58]");
  const body = await dry({}, "Mara zeppelin ticket and the drawer felt on the ferry");
  assert.equal(body.dry, true);
  assert.equal(body.reason, "cued");
  assert.deepEqual(body.hub, { on: false, median: null, lambda: CUE_HUB_LAMBDA }, "no hubs yet: the order is the search's");
  assert.equal(body.cue_journals, "capped");
  assert.equal(body.as_of, null);
  assert.equal(body.below_floor, 1, "the 0.20 is under the floor");
  const byId = new Map(body.candidates.map((c) => [c.id, c]));
  assert.ok(!byId.has(`obs-${entityId}-0`));
  const c = byId.get(strong)!;
  assert.deepEqual(Object.keys(c).sort(), ["about", "adjusted", "commonness", "cosine", "day", "decided_by", "id", "kind", "line", "passage", "passage_cosine", "rank", "reason", "row", "score", "search_rank", "shared_rare", "text", "verdict", "word_lane", "words"]);
  assert.match(c.line, /^· observation \d+, \d{4}-\d{2}-\d{2}: Mara lined the drawer with green felt \[c=0\.60\]$/, "the line as the cue would print it");
  assert.equal(c.kind, "observation");
  assert.ok(Math.abs(c.cosine! - 0.6) < 1e-3);
  assert.equal(c.verdict, "line");
  assert.equal(c.reason, "cosine-strong");
  assert.equal(c.commonness, null);
  assert.equal(c.adjusted, null);
  assert.match(c.text, /green felt/);
  assert.equal(byId.get(weakRare)!.verdict, "line");
  assert.equal(byId.get(weakRare)!.reason, "cosine-weak-rare");
  assert.ok(byId.get(weakRare)!.shared_rare.includes("zeppelin"));
  assert.equal(byId.get(under)!.verdict, "silent");
  assert.equal(byId.get(under)!.reason, "below-bars");
  assert.equal(byId.get(third)!.verdict, "silent");
  assert.equal(byId.get(third)!.reason, "beyond-max-lines", "it passes the bar, but two lines were taken");
  assert.deepEqual(body.would_show, body.candidates.filter((x) => x.verdict === "line").map((x) => x.id));
  assert.equal(body.would_show.length, 2);
  // The words are cut to about 300 characters.
  const long = await remember(`Mara ${"wrote a very long line about the harbour and the lamp ".repeat(20)} [c=0.70]`);
  const cutBody = await dry({}, "Mara wrote a very long line about the harbour");
  const longRow = cutBody.candidates.find((x) => x.id === long)!;
  assert.ok(longRow.text.length <= 310 && longRow.text.length > 200, `cut to ${longRow.text.length}`);
});

test("dry: the word lane is shown, and a word match with no cosine has no adjusted number", async () => {
  // With the embedder off a candidate has no cosine of its own: it is a word match, and the floor does not apply to it.
  const id = await remember("Mara rehearsed the quixotic marmalade expedition");
  await setting("external_embedding", false);
  const body = await dry({}, "quixotic marmalade expedition planning with Mara");
  const row = body.candidates.find((c) => c.id === id)!;
  assert.equal(row.word_lane, true);
  assert.equal(row.adjusted, null);
});

test("dry: marks nothing seen, counts nothing in cue_days, writes nothing at all", async () => {
  await remember("Mara kept the green tin of buttons [c=0.90]");
  const before = await everything();
  const body = await dry({ session: "s-dry" });
  assert.equal(body.reason, "cued");
  // The structure lane (lanes: "structure") is a dry run's too: the same message, as of a moment, writes nothing either (Mara is a thing of this mind, a person, and her observation is strongly like the message).
  const lane = await dry({ session: "s-dry", lanes: "structure", as_of: new Date().toISOString() }) as DryBody & { structure?: { anchors: unknown[]; candidates: unknown[] } };
  assert.ok(lane.structure && lane.structure.anchors.length === 1 && lane.structure.candidates.length === 1, "the lane ran and found Mara's row");
  await cueTalliesSettled();
  assert.equal(await everything(), before, "no table changed, cue_days included");
  assert.equal(seenSessionCount(), 0, "no session was remembered");
  // So the real cue after it still shows the memory, once, and then counts.
  const real = await cueFor(env, { message: ASK, session: "s-dry" });
  assert.equal(real.lines.length, 1);
  await cueTalliesSettled();
  assert.equal(Number((await t.db.query<{ c: number }>(`SELECT coalesce(sum(cued), 0)::int AS c FROM cue_days`)).rows[0].c), 1, "only the real cue was counted");
});

test("dry: needs the mind's own token and no cue switch; the real cue still needs the switch", async () => {
  await remember("Mara kept the green tin of buttons [c=0.90]");
  await t.db.exec(`DELETE FROM mind_settings WHERE key = 'cue'`);
  const body = await dry();
  assert.equal(body.reason, "cued", "the switch off does not stop a mind looking at its own memory");
  assert.equal(body.candidates.length, 1);
  const real = await post({ message: ASK });
  assert.equal((await real.json() as { reason: string }).reason, "off");
  // Another mind's token, or none: refused, and nothing was embedded for it.
  embedCalls = 0;
  assert.equal((await post({ message: ASK, dry: true }, { Authorization: "Bearer another-minds-key" })).status, 401);
  assert.equal((await post({ message: ASK, dry: true }, {})).status, 401);
  assert.equal(embedCalls, 0);
});

test("dry: as_of leaves out what was written later, from the search and from the rare-word counts", async () => {
  const early = await remember("Mara kept a zeppelin ticket from the fair [c=0.40]", 40);
  // Older memories that hold the common words but not the rare one, so only "zeppelin" can be rare as of then.
  await remember("Mara bought a ticket at the fair", 45);
  await remember("Mara went to the fair with a ticket", 44);
  const later = await remember("Mara sold the zeppelin ticket at the fair [c=0.58]", 5);
  const laterJournal = await journal("Mara remembered the zeppelin fair [c=0.57]", 4);
  const message = "Mara zeppelin ticket fair visit";
  const now = await dry({}, message);
  // Today the word is held by three memories, so it is not rare and the 0.40 does not pass by it.
  assert.deepEqual(now.candidates.map((c) => c.id).sort(), [early, later, laterJournal].sort());
  assert.deepEqual(now.candidates.find((c) => c.id === early)!.shared_rare, []);
  assert.equal(now.candidates.find((c) => c.id === early)!.verdict, "silent");
  const asOf = new Date(Date.now() - 20 * 86_400_000).toISOString();
  const then = await dry({ as_of: asOf }, message);
  assert.equal(then.as_of, asOf);
  assert.deepEqual(then.candidates.map((c) => c.id), [early], "the later rows are not candidates");
  assert.deepEqual(then.candidates[0].shared_rare, ["zeppelin"], "and not in the counts: then it was held by one memory, so it was rare");
  assert.equal(then.candidates[0].verdict, "line");
  assert.equal(then.candidates[0].reason, "cosine-weak-rare");
  // A date alone works too; a mistake is a 400.
  assert.equal((await dry({ as_of: asOf.slice(0, 10) }, message)).candidates.length >= 1, true);
  assert.equal((await post({ message, dry: true, as_of: "last spring" })).status, 400);
  assert.equal((await post({ message, dry: true, as_of: 5 })).status, 400);
  // The live cue ignores as_of: it is a dry run's.
  const real = await post({ message, as_of: asOf });
  assert.ok((await real.json() as { lines: unknown[] }).lines.length >= 1);
});

test("dry: as_of's rare-word counts also cover memories that have no vector yet", async () => {
  const early = await remember("Mara kept a zeppelin ticket from the fair [c=0.40]", 40);
  await remember("Mara bought a ticket at the fair", 45);
  await remember("Mara went to the fair with a ticket", 44);
  await dbOf(env).exec(`INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1, 'The zeppelin hangar was shut', 'medium', now() - interval '2 days')`, [entityId]);
  const asOf = new Date(Date.now() - 20 * 86_400_000).toISOString();
  const then = await dry({ as_of: asOf }, "Mara zeppelin ticket fair visit");
  assert.deepEqual(then.candidates.map((c) => c.id), [early]);
  assert.deepEqual(then.candidates[0].shared_rare, ["zeppelin"]);
});

test("dry: hub:false and cue_journals are for the call alone, and a mistake in them is a 400", async () => {
  const specific = await remember("Mara sorted the buttons by colour [c=0.60]");
  const generic = await remember("Mara keeps a list of tins and jars [c=0.60]");
  const j = await journal("Morning grounding: Mara and the buttons [c=0.62]");
  await setHubs(new Map([[generic, 0.8], [specific, 0.2], [j, 0.3]]), 0.3);
  const weighed = await dry({});
  assert.equal(weighed.hub!.on, true);
  assert.equal(weighed.hub!.median, 0.3);
  const rank = (b: DryBody, id: string): number => b.candidates.find((c) => c.id === id)!.rank!;
  assert.ok(rank(weighed, specific) < rank(weighed, generic), "the generic row sits below the specific one of the same cosine");
  assert.equal(weighed.candidates.find((c) => c.id === generic)!.commonness, 0.8);
  assert.equal(weighed.candidates.find((c) => c.id === j)!.commonness, 0.3);
  const plain = await dry({ hub: false });
  assert.equal(plain.hub!.on, false);
  assert.ok(plain.candidates.every((c) => c.commonness === null && c.adjusted === null));
  assert.ok(plain.candidates.every((c) => c.rank === c.search_rank), "without the weighing the search's order stands");
  assert.ok(rank(plain, generic) !== rank(plain, specific));
  // cue_journals for this call: none leaves the journal out, and says why; the stored setting is not changed.
  const none = await dry({ cue_journals: "none" });
  assert.equal(none.cue_journals, "none");
  const dropped = none.candidates.find((c) => c.id === j)!;
  assert.deepEqual([dropped.verdict, dropped.reason, dropped.rank], ["dropped", "journals-none", null]);
  assert.equal((await dry({})).cue_journals, "capped");
  assert.equal((await t.db.query(`SELECT 1 FROM mind_settings WHERE key = 'cue_journals'`)).rows.length, 0);
  for (const bad of [{ hub: "no" }, { cue_journals: "most" }, { cue_journals: 2 }, { dry: "yes" }]) {
    assert.equal((await post({ message: ASK, ...(bad.dry ? {} : { dry: true }), ...bad })).status, 400, JSON.stringify(bad));
  }
  // The live cue takes neither from the request.
  const real = await cueFor(env, { message: ASK, session: "x", ...{ hub: false, cue_journals: "none" } as object });
  assert.ok(real.lines.length >= 1);
});

// ---------------------------------------------------------------------------
// cue_journals
// ---------------------------------------------------------------------------

test("cue_journals: capped by default; all and none as stored; the cap holds in what the gate is shown", async () => {
  // Six journals closer than three observations, so uncapped they would fill the top of the list.
  const journals: string[] = [];
  for (let i = 0; i < 6; i++) journals.push(await journal(`Morning grounding number ${i} for Mara and the buttons [c=0.${70 - i}]`));
  const observations: string[] = [];
  for (let i = 0; i < 3; i++) observations.push(await remember(`Mara sorted the buttons into tin number ${i} [c=0.${55 - i}]`));

  const kinds = (b: DryBody): string[] => b.candidates.filter((c) => c.rank !== null).map((c) => c.kind);
  const capped = await dry({});
  assert.equal(capped.cue_journals, "capped", "no row is capped");
  const keptKinds = kinds(capped);
  for (let i = 0; i + 4 <= keptKinds.length; i++) assert.ok(keptKinds.slice(i, i + 4).filter((k) => k === "journal").length <= 1);
  assert.equal(keptKinds.filter((k) => k === "observation").length, 3, "every observation stays");
  assert.ok(capped.candidates.filter((c) => c.verdict === "dropped").every((c) => c.reason === "journal-cap" && c.kind === "journal"));
  assert.equal(capped.candidates.filter((c) => c.kind === "journal" && c.verdict !== "dropped").length >= 1, true);

  await setting("cue_journals", "all");
  const all = await dry({});
  assert.equal(all.cue_journals, "all");
  assert.equal(all.candidates.filter((c) => c.kind === "journal" && c.rank !== null).length, 6);

  await setting("cue_journals", "none");
  const none = await dry({});
  assert.equal(none.cue_journals, "none");
  assert.deepEqual(kinds(none), ["observation", "observation", "observation"]);
  // The real cue reads the same setting: with none, its lines are observations.
  const real = await cueFor(env, { message: ASK, session: "j" });
  assert.ok(real.lines.length > 0 && real.lines.every((l) => l.kind === "observation"));
  assert.ok(observations.length === 3);

  await setting("cue_journals", "everything");
  assert.equal((await dry({})).cue_journals, "capped", "a junk value is the default");
});

test("cue_journals: journals are not filtered by their tags, a routine journal with a lived moment is a candidate", async () => {
  const id = await journal("Morning grounding: the green tin of buttons was on the sill, Mara laughed [c=0.80]");
  await t.db.exec(`UPDATE journals SET tags = '["routine","grounding"]', journal_type = 'entry'`);
  const body = await dry({});
  assert.equal(body.candidates.find((c) => c.id === id)!.verdict, "line");
});

// ---------------------------------------------------------------------------
// Commonness (hubs): the measure, the night pass, the ranking
// ---------------------------------------------------------------------------

async function setHubs(hubs: Map<string, number>, median: number): Promise<void> {
  for (const [id, hub] of hubs) await t.db.query(`INSERT INTO embedding_hubs (embedding_id, hub, neighbours) VALUES ($1, $2, 10) ON CONFLICT (embedding_id) DO UPDATE SET hub = EXCLUDED.hub`, [id, hub]);
  await t.db.query(`INSERT INTO hub_run (id, median, hubs, computed_at) VALUES (1, $1, $2, now()) ON CONFLICT (id) DO UPDATE SET median = EXCLUDED.median, hubs = EXCLUDED.hubs, computed_at = EXCLUDED.computed_at`, [median, hubs.size]);
}

/** Memories whose vectors are known exactly, so the hub can be worked out by hand. */
async function fixture(n: number): Promise<Array<{ id: string; vector: number[] }>> {
  const made: Array<{ id: string; vector: number[] }> = [];
  for (let i = 0; i < n; i++) {
    // A shared direction of different strength in each: the stronger the share, the closer to the others.
    const share = 0.2 + 0.7 * (i / Math.max(1, n - 1));
    const id = await remember(`Mara fixture note number ${i} [c=${share.toFixed(2)}]`);
    const [vector] = await getEmbeddings(env, [observationVectorText({ entityName: "Mara", content: `Mara fixture note number ${i} [c=${share.toFixed(2)}]` })]);
    made.push({ id, vector });
  }
  return made;
}
const cosine = (a: number[], b: number[]): number => a.reduce((s, x, i) => s + x * b[i], 0) / (Math.hypot(...a) * Math.hypot(...b));

test("the hub is the mean cosine to the k nearest neighbours, worked out by hand on a small fixture", async () => {
  const made = await fixture(12);
  const k = 3;
  const result = await runCueHubs(env, new Date(), { k, batch: 5 });
  assert.equal(result.computed, 12);
  assert.equal(result.stoppedBy, "done");
  const stored = new Map((await t.db.query<{ embedding_id: string; hub: number; neighbours: number }>(`SELECT embedding_id, hub, neighbours FROM embedding_hubs`)).rows.map((r) => [r.embedding_id, r]));
  assert.equal(stored.size, 12);
  for (const m of made) {
    const sims = made.filter((o) => o.id !== m.id).map((o) => cosine(m.vector, o.vector)).sort((a, b) => b - a).slice(0, k);
    const expected = sims.reduce((s, x) => s + x, 0) / k;
    assert.ok(Math.abs(stored.get(m.id)!.hub - expected) < 1e-4, `${m.id}: ${stored.get(m.id)!.hub} against ${expected}`);
    assert.equal(stored.get(m.id)!.neighbours, k);
  }
  const hubs = [...stored.values()].map((r) => r.hub).sort((a, b) => a - b);
  const median = (hubs[5] + hubs[6]) / 2;
  assert.ok(Math.abs(result.median! - median) < 1e-4);
  const run = (await t.db.query<{ median: number; hubs: number }>(`SELECT median, hubs FROM hub_run WHERE id = 1`)).rows[0];
  assert.ok(Math.abs(run.median - median) < 1e-4);
  assert.equal(run.hubs, 12);
  // The generic memory (the strongest shared direction) has the highest hub.
  const top = [...stored.values()].sort((a, b) => b.hub - a.hub)[0];
  assert.equal(top.embedding_id, made[11].id);
});

test("the night pass is bounded: a cap per night, a time cap per tick, and the next night carries on", async () => {
  await fixture(12);
  const at = new Date("2026-11-08T23:00:00Z");
  const first = await runCueHubs(env, at, { perNight: 5, batch: 2, k: 3 });
  assert.deepEqual([first.computed, first.stoppedBy, first.tonight], [5, "nightly-cap", 5]);
  // Another tick the same night: the cap is spent, nothing is computed.
  const same = await runCueHubs(env, new Date(at.getTime() + 30 * 60_000), { perNight: 5, batch: 2, k: 3 });
  assert.deepEqual([same.computed, same.stoppedBy], [0, "nightly-cap"]);
  assert.equal(Number((await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM embedding_hubs`)).rows[0].n), 5);
  // The next night: five more, and only the ones still missing.
  const before = (await t.db.query<{ embedding_id: string; computed_at: string }>(`SELECT embedding_id, computed_at::text FROM embedding_hubs`)).rows;
  const next = await runCueHubs(env, new Date(at.getTime() + 24 * 3_600_000), { perNight: 5, batch: 2, k: 3 });
  assert.deepEqual([next.computed, next.stoppedBy], [5, "nightly-cap"]);
  const after = (await t.db.query<{ embedding_id: string; computed_at: string }>(`SELECT embedding_id, computed_at::text FROM embedding_hubs`)).rows;
  assert.equal(after.length, 10);
  for (const b of before) assert.equal(after.find((a) => a.embedding_id === b.embedding_id)!.computed_at, b.computed_at, "a row already done was not recomputed");
  const last = await runCueHubs(env, new Date(at.getTime() + 48 * 3_600_000), { perNight: 5, batch: 2, k: 3 });
  assert.deepEqual([last.computed, last.stoppedBy], [2, "done"]);
  assert.equal(last.tonight, 2);
  // Everything done: a run finds nothing to do and says done.
  const idle = await runCueHubs(env, new Date(at.getTime() + 49 * 3_600_000), { perNight: 5, batch: 2, k: 3 });
  assert.deepEqual([idle.computed, idle.stoppedBy], [0, "done"]);
  // A tick with no time computes nothing and says so; the work is not lost.
  await t.db.exec(`DELETE FROM embedding_hubs; UPDATE hub_run SET night_rows = 0`);
  const hurried = await runCueHubs(env, new Date(at.getTime() + 49 * 3_600_000), { tickMs: 0, k: 3 });
  assert.deepEqual([hurried.computed, hurried.stoppedBy], [0, "tick-time"]);
});

test("the night pass refreshes old hubs once none is missing, oldest first, and a new memory gets one", async () => {
  await fixture(6);
  await runCueHubs(env, new Date(), { k: 3 });
  await t.db.exec(`UPDATE embedding_hubs SET computed_at = now() - interval '40 days' WHERE embedding_id = (SELECT embedding_id FROM embedding_hubs ORDER BY embedding_id LIMIT 1)`);
  const fresh = await remember("Mara added a seventh note [c=0.5]");
  const run = await runCueHubs(env, new Date(Date.now() + 86_400_000), { k: 3 });
  assert.equal(run.computed, 2, "the new memory and the old hub");
  const old = (await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM embedding_hubs WHERE computed_at < now() - interval '30 days'`)).rows[0].n;
  assert.equal(old, 0);
  assert.equal((await t.db.query(`SELECT 1 FROM embedding_hubs WHERE embedding_id = $1`, [fresh])).rows.length, 1);
});

test("a memory with no vector has no hub, and a vector that goes takes its hub with it", async () => {
  const made = await fixture(4);
  await runCueHubs(env, new Date(), { k: 3 });
  await t.db.query(`DELETE FROM embeddings WHERE id = $1`, [made[0].id]);
  assert.equal((await t.db.query(`SELECT 1 FROM embedding_hubs WHERE embedding_id = $1`, [made[0].id])).rows.length, 0);
});

test("a hub is only of the memories: the night pass keeps nothing of any message, and a cue changes none of the new tables", async () => {
  await remember("Mara kept the green tin of buttons [c=0.90]");
  await remember("Mara kept a list of tins [c=0.50]");
  await runCueHubs(env, new Date(), { k: 1 });
  const columns = (await t.db.query<{ table_name: string; column_name: string }>(
    `SELECT table_name, column_name FROM information_schema.columns WHERE table_name IN ('embedding_hubs', 'hub_run') ORDER BY 1, 2`)).rows;
  assert.deepEqual(columns.filter((c) => c.table_name === "embedding_hubs").map((c) => c.column_name), ["computed_at", "embedding_id", "hub", "neighbours"]);
  assert.deepEqual(columns.filter((c) => c.table_name === "hub_run").map((c) => c.column_name), ["computed_at", "hubs", "id", "median", "night", "night_rows"]);
  const message = "quixotic marmalade vexillology expedition with Mara";
  const before = await everything("cue_days");
  const spoken: string[] = [];
  const was = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  console.log = console.error = console.warn = console.info = (...a: unknown[]) => { spoken.push(a.map(String).join(" ")); };
  try {
    await cueFor(env, { message, session: "quiet" });
    await dry({}, message);
    await cueTalliesSettled();
  } finally {
    Object.assign(console, was);
  }
  // cue_days may have its one count; every other table, the hub tables included, is as it was.
  assert.equal(await everything("cue_days"), before);
  assert.ok(!(await everything()).toLowerCase().includes("marmalade"));
  assert.ok(!spoken.join("\n").toLowerCase().includes("marmalade"));
});

test("the ranking change: with hubs stored, a generic row falls below a specific one of equal cosine in the real cue", async () => {
  const generic = await remember("Mara keeps a list of tins and jars and policies [c=0.70]");
  const specific = await remember("Mara sorted the buttons by colour on Tuesday [c=0.70]");
  await setHubs(new Map([[generic, 0.9], [specific, 0.2]]), 0.4);
  const real = await cueFor(env, { message: ASK, session: "rank" });
  // The generic row (hub 0.9 against a median of 0.4) is weighed to 0.70 - 0.5 = 0.20: below the order, and now under the bars too
  // (the gate reads the weighed cosine; tests/cue-rare.test.ts). The specific row is at the median's side and stays at its cosine.
  assert.deepEqual(real.lines.map((l) => l.vectorId), [specific]);
  forgetAllSeen();
  const order = await dry({});
  assert.deepEqual(order.candidates.map((c) => [c.id, c.verdict]), [[specific, "line"], [generic, "silent"]]);
  assert.equal(order.candidates[1].reason, "below-bars-adjusted");
  forgetAllSeen();
  // The missing hub of a new row counts as the median: it is not pushed below the generic one by being new.
  const fresh = await remember("Mara wrote the new note on Wednesday [c=0.70]");
  forgetAllSeen();
  const again = await dry({});
  const rank = (id: string): number => again.candidates.find((c) => c.id === id)!.rank!;
  assert.ok(rank(specific) < rank(fresh) && rank(fresh) < rank(generic));
  assert.equal(again.candidates.find((c) => c.id === fresh)!.commonness, 0.4);
  // Without the weighing the search's order stands (which is by id on a tie).
  const plain = await dry({ hub: false });
  assert.ok(plain.candidates.every((c) => c.commonness === null));
});

test("a cue for a mind with no hubs yet is the cue it was: no median, no reorder", async () => {
  const a = await remember("Mara sorted the buttons by colour [c=0.70]");
  const b = await remember("Mara kept a list of tins [c=0.69]");
  const body = await dry({});
  assert.equal(body.hub!.on, false);
  assert.deepEqual(body.candidates.map((c) => c.id), [a, b]);
});

// ---------------------------------------------------------------------------
// The review's fixes
// ---------------------------------------------------------------------------

test("ranksWithin does not depend on the order its lines come in: hub order B, A, C with B below C is A, C, B", () => {
  const settled = [{ vectorId: "A", rank: 2 }, { vectorId: "B", rank: 1 }, { vectorId: "C", rank: 3 }];
  const order = (ranks: Map<string, number>): string => [...ranks.entries()].sort((a, b) => a[1] - b[1]).map(([k]) => k).join("");
  const yields = new Map([["B", ["C"]]]);
  assert.equal(order(ranksWithin(settled, (c) => c.vectorId, yields, 10)), "ACB");
  assert.equal(order(ranksWithin([...settled].reverse(), (c) => c.vectorId, yields, 10)), "ACB");
});

test("commonness and newer-first together, end to end: the hub reorder puts B first, and newer-first still puts the older B below C", async () => {
  const a = await remember("Mara sorted the buttons by colour on Monday [c=0.70]", 10);
  const b = await remember("Mara believed the plan would hold [c=0.60]", 20);
  const c = await remember("Mara learned the plan did not hold [c=0.50]", 3);
  const rowOf = (id: string): string => id.split("-")[2];
  await t.db.query(
    `INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by) VALUES ('observations', $1, 'observations', $2, 'history', 'overturned', 'confirmed', 'lived', 'self')`,
    [rowOf(c), rowOf(b)],
  );
  // A is the most generic: it yields to B on the weighed number (a hub order of B, A, C), and C yields to nobody.
  await setHubs(new Map([[a, 0.6], [b, 0.4], [c, 0.5]]), 0.5);
  const body = await dry({});
  const order = body.candidates.filter((x) => x.rank !== null).sort((x, y) => x.rank! - y.rank!).map((x) => x.id);
  assert.deepEqual(order, [a, c, b], "A, then C, then the older B below the newer C");
  assert.deepEqual(body.candidates.map((x) => x.rank).sort(), [1, 2, 3]);
});

test("capJournals: only a journal that could be shown counts toward the cap, and the strongest is never the one dropped", () => {
  type C = { rank: number; kind: "observation" | "journal"; fits: boolean; name: string };
  const kindOf = (c: C): "observation" | "journal" => c.kind;
  const mk = (name: string, rank: number, kind: C["kind"], fits: boolean): C => ({ name, rank, kind, fits });
  // J1 (0.32) never passes the bars, O2 (0.45), J3 (0.80): J3 used to be dropped because J1 used up the cap.
  const [j1, o2, j3] = [mk("J1", 1, "journal", false), mk("O2", 2, "observation", false), mk("J3", 3, "journal", true)];
  const first = capJournals([j1, o2, j3], kindOf, "capped", { fits: (c) => c.fits, strongest: j3 });
  assert.deepEqual(first.kept.map((c) => c.name), ["J1", "O2", "J3"]);
  assert.deepEqual(first.dropped, []);
  // Two journals that could both be shown: the cap holds, and the strongest stays even when it stands second.
  const [a, b, c] = [mk("Ja", 1, "journal", true), mk("O", 2, "observation", true), mk("Jc", 3, "journal", true)];
  const second = capJournals([a, b, c], kindOf, "capped", { fits: (x) => x.fits, strongest: c });
  assert.deepEqual(second.kept.map((x) => x.name), ["O", "Jc"], "the weaker journal before the strongest gives way");
  assert.deepEqual(second.dropped.map((x) => x.name), ["Ja"]);
  const third = capJournals([a, b, c], kindOf, "capped", { fits: (x) => x.fits, strongest: a });
  assert.deepEqual(third.kept.map((x) => x.name), ["Ja", "O"], "the strongest first: the later one is the one dropped, as before");
  // A weak journal is kept, not dropped, and does not count: a fitting journal beside it stays.
  const weak = mk("Jw", 2, "journal", false);
  const fourth = capJournals([a, weak, c], kindOf, "capped", { fits: (x) => x.fits, strongest: a });
  assert.deepEqual(fourth.kept.map((x) => x.name), ["Ja", "Jw"]);
  assert.deepEqual(fourth.dropped.map((x) => x.name), ["Jc"]);
  // "none" is the mind's own choice and drops every journal, the strongest too.
  assert.deepEqual(capJournals([a, b, c], kindOf, "none", { fits: (x) => x.fits, strongest: a }).kept.map((x) => x.name), ["O"]);
  // Whatever the shape, with the strongest named, no four in a row hold two journals that fit.
  let seed = 3;
  const next = (): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let round = 0; round < 300; round++) {
    const list = Array.from({ length: 10 }, (_, i) => mk(`x${i}`, i + 1, next() < 0.6 ? "journal" : "observation", next() < 0.6));
    const fitting = list.filter((x) => x.fits);
    const strongest = fitting.length ? fitting[Math.floor(next() * fitting.length)] : null;
    const { kept } = capJournals(list, kindOf, "capped", { fits: (x) => x.fits, strongest });
    if (strongest) assert.ok(kept.includes(strongest), "the strongest is kept");
    for (let i = 0; i + 4 <= kept.length; i++) assert.ok(kept.slice(i, i + 4).filter((x) => x.kind === "journal" && x.fits).length <= 1);
  }
});

test("the cap in the cue: a journal that cannot be shown is not dropped by it and does not count, one that can be is held to one in four", async () => {
  const strongJournal = await journal("Morning grounding: Mara and the green tin of buttons [c=0.80]");
  const secondJournal = await journal("Evening check-in: Mara sorted the buttons [c=0.70]");
  const weakJournal = await journal("Morning grounding: Mara thought about tins [c=0.33]");
  const observation = await remember("Mara kept the buttons in the green tin [c=0.60]");
  const body = await dry({});
  const by = new Map(body.candidates.map((c) => [c.id, c]));
  assert.equal(by.get(strongJournal)!.verdict, "line");
  assert.deepEqual([by.get(secondJournal)!.verdict, by.get(secondJournal)!.reason], ["dropped", "journal-cap"]);
  assert.equal(by.get(weakJournal)!.verdict, "silent", "kept for the gate, which says no as it always did");
  assert.equal(by.get(weakJournal)!.reason, "below-bars");
  assert.equal(by.get(observation)!.verdict, "line");
});

test("cue_journals unreadable: the cue goes on with the default and says only the class of the error", async () => {
  const broken = { ...env, DB_OVERRIDE: failWhen(dbOf(env), /mind_settings/, () => Object.assign(new Error("private words in the message"), { code: "57P01" })) } as unknown as Env;
  const spoken: string[] = [];
  const was = console.error;
  console.error = (...a: unknown[]) => { spoken.push(a.map(String).join(" ")); };
  try {
    assert.equal(await readCueJournals(broken), "capped");
  } finally {
    console.error = was;
  }
  assert.match(spoken.join("\n"), /cue_journals not read \(57P01\)/);
  assert.ok(!spoken.join("\n").includes("private words"));
  // And a stored value still wins when the read works.
  await setting("cue_journals", "none");
  assert.equal(await readCueJournals(env), "none");
});

test("as_of is strict: an ISO 8601 date or timestamp with a real day and a year from 1 to 9999, else a 400 with a plain sentence", async () => {
  assert.equal(parseAsOf("2026-10-14"), "2026-10-14T00:00:00.000Z");
  assert.equal(parseAsOf("2026-10-14T09:30:00Z"), "2026-10-14T09:30:00.000Z");
  assert.equal(parseAsOf("2026-10-14T09:30:00.250+01:00"), "2026-10-14T08:30:00.250Z");
  assert.equal(parseAsOf("2026-10-14 09:30"), "2026-10-14T09:30:00.000Z");
  assert.equal(parseAsOf("2024-02-29"), "2024-02-29T00:00:00.000Z");
  assert.equal(parseAsOf("0001-01-01"), "0001-01-01T00:00:00.000Z");
  assert.equal(parseAsOf("9999-12-31T23:59:59Z"), "9999-12-31T23:59:59.000Z");
  for (const bad of ["2026-02-30", "2025-02-29", "2026-13-01", "2026-00-10", "2026-10-00", "0000-01-01", "10000-01-01", "99999-01-01", "2026-10-14T24:00:00Z",
    "2026-10-14T09:60:00Z", "2026-10-14T09:30:61Z", "2026-10-14T09:30:00+24:00", "0001-01-01T00:00:00+05:00", "9999-12-31T23:59:59-05:00",
    "last spring", "", "10/14/2026", "2026-10", "2026", "2026-10-14T", "  ", "2026-10-14junk", 20261014, null, {}]) {
    assert.equal(parseAsOf(bad), null, JSON.stringify(bad));
  }
  await remember("Mara kept the green tin of buttons [c=0.90]");
  for (const bad of ["2026-02-30", "junk", "0000-01-01", "99999-01-01", 5, ""]) {
    const response = await post({ message: ASK, dry: true, as_of: bad });
    assert.equal(response.status, 400, JSON.stringify(bad));
    assert.match((await response.json() as { error: string }).error, /ISO 8601/);
  }
  const ok = await post({ message: ASK, dry: true, as_of: "0001-01-01" });
  assert.equal(ok.status, 200);
  const body = await ok.json() as DryBody;
  assert.notEqual(body.reason, "error");
  assert.deepEqual(body.candidates, [], "nothing was written in year 1");
});

test("the dry report says when the hubs were computed, and that is not rewound by as_of", async () => {
  const id = await remember("Mara sorted the buttons by colour [c=0.70]", 200);
  assert.equal((await dry({}) as DryBody & { hub_computed_at: string | null }).hub_computed_at, null, "no hubs yet");
  await setHubs(new Map([[id, 0.4]]), 0.4);
  const stamp = (await t.db.query<{ at: string }>(`SELECT computed_at::text AS at FROM hub_run`)).rows[0].at;
  const body = await dry({}) as DryBody & { hub_computed_at: string | null };
  assert.equal(new Date(body.hub_computed_at!).getTime(), new Date(stamp).getTime());
  const then = await dry({ as_of: new Date(Date.now() - 86_400_000 * 100).toISOString() }) as DryBody & { hub_computed_at: string | null };
  assert.equal(new Date(then.hub_computed_at!).getTime(), new Date(stamp).getTime(), "as_of leaves the hubs as of the last night");
});

test("the night pass: a memory with no neighbour of its own model is recorded as checked, not picked again every tick, and rechecked when stale", async () => {
  const made = await fixture(5);
  await t.db.query(`UPDATE embeddings SET embedding_model = 'lonely-model' WHERE id = $1`, [made[2].id]);
  const day = new Date("2026-11-08T23:00:00Z");
  const first = await runCueHubs(env, day, { k: 3 });
  assert.equal(first.computed, 5);
  const lonely = (await t.db.query<{ hub: number | null; neighbours: number; computed_at: string }>(`SELECT hub, neighbours, computed_at::text FROM embedding_hubs WHERE embedding_id = $1`, [made[2].id])).rows[0];
  assert.deepEqual([lonely.hub, lonely.neighbours], [null, 0], "checked: a null hub and no neighbours");
  const run = (await t.db.query<{ hubs: number }>(`SELECT hubs FROM hub_run`)).rows[0];
  assert.equal(run.hubs, 4, "the count and the median are of real hubs");
  const again = await runCueHubs(env, new Date(day.getTime() + 24 * 3_600_000), { k: 3 });
  assert.equal(again.computed, 0, "nothing is missing, so nothing is looked at again");
  assert.equal((await t.db.query<{ at: string }>(`SELECT computed_at::text AS at FROM embedding_hubs WHERE embedding_id = $1`, [made[2].id])).rows[0].at, lonely.computed_at);
  // Its hub is not read by the cue as a number.
  const reading = await (await import("../src/shared/cue-cast")).readHubs(env, [made[2].id, made[0].id]);
  assert.ok(!reading.hubs.has(made[2].id) && reading.hubs.has(made[0].id));
  // Stale by the time it was checked: looked at again.
  await t.db.query(`UPDATE embedding_hubs SET computed_at = now() - interval '40 days' WHERE embedding_id = $1`, [made[2].id]);
  const stale = await runCueHubs(env, new Date(day.getTime() + 48 * 3_600_000), { k: 3 });
  assert.equal(stale.computed, 1);
  assert.ok(Date.now() - new Date((await t.db.query<{ at: string }>(`SELECT computed_at::text AS at FROM embedding_hubs WHERE embedding_id = $1`, [made[2].id])).rows[0].at).getTime() < 60_000);
});

test("the night pass takes neighbours of the same embedding model only", async () => {
  const made = await fixture(8);
  const others = made.slice(4);
  await t.db.query(`UPDATE embeddings SET embedding_model = 'other-model' WHERE id = ANY($1::text[])`, [others.map((m) => m.id)]);
  await runCueHubs(env, new Date(), { k: 3 });
  const stored = new Map((await t.db.query<{ embedding_id: string; hub: number }>(`SELECT embedding_id, hub FROM embedding_hubs`)).rows.map((r) => [r.embedding_id, r.hub]));
  for (const group of [made.slice(0, 4), others]) {
    for (const m of group) {
      const sims = group.filter((o) => o.id !== m.id).map((o) => cosine(m.vector, o.vector));
      const expected = sims.reduce((s, x) => s + x, 0) / sims.length;
      assert.ok(Math.abs(stored.get(m.id)! - expected) < 1e-4, `${m.id}: ${stored.get(m.id)} against ${expected} over its own model`);
    }
  }
});

test("the night pass: a memory deleted while a batch is written does not stop the batch, and the others get their hubs", async () => {
  const made = await fixture(6);
  const victim = made[2].id;
  const fkMiss = (): Error => Object.assign(new Error("insert or update on table embedding_hubs violates foreign key constraint"), { code: "23503" });
  let refused = 0;
  const withTap = { ...env, DB_OVERRIDE: tapConnections(dbOf(env), (sql, params) => {
    if (!sql.trim().startsWith("INSERT INTO embedding_hubs")) return;
    const ids = (params?.[0] ?? []) as string[];
    if (ids.includes(victim)) { refused++; throw fkMiss(); }
  }) } as unknown as Env;
  const result = await runCueHubs(withTap, new Date(), { k: 3, batch: 6 });
  assert.equal(result.computed, 5, "five written, the one that went skipped");
  assert.ok(refused >= 2, "the batch was refused, then the memory alone");
  const have = (await t.db.query<{ embedding_id: string }>(`SELECT embedding_id FROM embedding_hubs ORDER BY 1`)).rows.map((r) => r.embedding_id);
  assert.deepEqual(have, made.filter((m) => m.id !== victim).map((m) => m.id).sort());
  // Another error is still an error: it is not swallowed as a missing memory.
  await t.db.exec(`DELETE FROM embedding_hubs; DELETE FROM hub_run`);
  const broken = { ...env, DB_OVERRIDE: tapConnections(dbOf(env), (sql) => { if (sql.trim().startsWith("INSERT INTO embedding_hubs")) throw Object.assign(new Error("disk"), { code: "53100" }); }) } as unknown as Env;
  await assert.rejects(runCueHubs(broken, new Date(), { k: 3 }), /disk/);
});

// ---------------------------------------------------------------------------
// The migration
// ---------------------------------------------------------------------------

test("migration 0009: up, down, then up again", async () => {
  const present = async (): Promise<string[]> => (await t.db.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables WHERE table_name IN ('embedding_hubs', 'hub_run') ORDER BY 1`)).rows.map((r) => r.table_name);
  const down = readFileSync("migrations/postgres/down/0009.down.sql", "utf8");
  const up = readFileSync("migrations/postgres/0009_cue_hubs.sql", "utf8");
  assert.deepEqual(await present(), ["embedding_hubs", "hub_run"]);
  try {
    await t.db.exec(down);
    assert.deepEqual(await present(), [], "down takes both tables back");
    assert.equal((await t.db.query(`SELECT 1 FROM schema_migrations WHERE version = '0009'`)).rows.length, 0);
    await t.db.exec(down); // safe to run twice
    await t.db.exec(up);
    assert.deepEqual(await present(), ["embedding_hubs", "hub_run"], "and up again puts them back");
    // With the tables gone the cue still answers (the reorder is skipped and said, by class, in the log).
    await t.db.exec(down);
    await remember("Mara kept the green tin of buttons [c=0.90]");
    const quiet = console.error;
    console.error = () => {};
    try {
      assert.equal((await cueFor(env, { message: ASK, session: "gone" })).reason, "cued");
    } finally {
      console.error = quiet;
    }
  } finally {
    await t.db.exec(up);
    await t.db.exec(`INSERT INTO schema_migrations (version, checksum) VALUES ('0009', 'test') ON CONFLICT DO NOTHING`);
  }
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Every table's rows as text. `except` leaves one table out (the one a cue may count in). */
async function everything(except?: string): Promise<string> {
  const tables = (await t.db.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`)).rows
    .map((r) => r.table_name).filter((n) => n !== except);
  const out: string[] = [];
  for (const name of tables) {
    const rows = (await t.db.query<{ r: string }>(`SELECT t::text AS r FROM "${name}" t ORDER BY 1`)).rows.map((r) => r.r);
    out.push(`${name}\n${rows.join("\n")}`);
  }
  return out.join("\n--\n");
}
