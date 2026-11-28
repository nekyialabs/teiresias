// The cue's rare words must be uncommon in English too (src/shared/common-english.ts, cue-gate.ts), and the gate reads the weighed
// cosine when a candidate has one. The pure parts first (hand-made cases), then the real cue and the route on a PGlite database
// with the fake embedder of tests/cue.test.ts: a memory with "[c=0.60]" in its text is at cosine 0.60 from every question.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test, { after, before, beforeEach } from "node:test";

import { dbOf } from "../src/db";
import { appHandlers, fetchWith } from "../src/index";
import { commonEnglish, parseWordList } from "../src/shared/common-english";
import { cueFor, forgetCueCounts } from "../src/shared/cue";
import { cueTalliesSettled } from "../src/shared/cue-days";
import { CUE_GATE_HOUSE, CUE_RARE_NEEDS_UNCOMMON, CUE_WEIGHED_LOWERS_ONLY } from "../src/shared/cue-defaults";
import { barScore, CUE_GATE_DEFAULTS, corpusOf, judgeCue, nameIn, sharedRareWords, type CueCandidate } from "../src/shared/cue-gate";
import { forgetAllSeen } from "../src/shared/cue-seen";
import { workersProvider } from "../src/shared/embedding-providers";
import { getEmbeddings, setEmbeddingProvidersForTests } from "../src/shared/mind-helpers";
import { observationVectorItem, observationVectorText } from "../src/shared/observation-vector";
import { vectorUpsert } from "../src/vectors";
import type { Env } from "../src/types";
import { startTestDb, type TestDb } from "./helpers/test-db";

// ---------------------------------------------------------------------------
// The list, and the rule
// ---------------------------------------------------------------------------

/** A mind of 60 memories in a reporting voice: "hey", "help", a made-up name and a number are each in exactly one. */
const FILLER = Array.from({ length: 56 }, (_, i) => `An ordinary report about the harbour wall on day ${i}`);
const MEMORIES = [
  "Mara said hey at the gate and went in",
  "Mara asked for help with the ledger",
  "The marrowby ledger was misfiled again",
  "Invoice 4417 was paid on the second",
  ...FILLER,
];
const corpus = corpusOf(MEMORIES);
/** A mind of the filler and just these memories. */
const corpusWith = (...texts: string[]) => corpusOf([...texts, ...FILLER]);
const HOUSE = CUE_GATE_HOUSE;
const OLD = { ...CUE_GATE_HOUSE, rareNeedsUncommon: false };
const NEW = { ...CUE_GATE_HOUSE, rareNeedsUncommon: true };
const cand = (id: string, rank: number, cosine: number | null, text: string, adjusted?: number | null): CueCandidate => ({ id, rank, cosine, text, ...(adjusted !== undefined ? { adjusted } : {}) });
const verdictOf = (message: string, c: CueCandidate, gate = NEW, commonWords?: ReadonlySet<string>) =>
  judgeCue(message, [c], corpus, { ...gate, ...(commonWords ? { commonWords } : {}) })[0];

test("the list loader ignores comments and blank lines, trims, and folds case", () => {
  const words = parseWordList("# a comment\n\nHey\r\n  help  \n#another\n\n   \nTHANKS\nhey\n");
  assert.deepEqual([...words].sort(), ["help", "hey", "thanks"]);
  assert.equal(parseWordList("").size, 0);
  assert.equal(parseWordList("# only a comment\n").size, 0);
});

test("the list in the repository is SCOWL's with its notice kept in the header, which the loader skips; it holds the words a real test found, and no specific word", () => {
  const file = readFileSync(path.join(__dirname, "..", "src", "shared", "data", "common-english.txt"), "utf8");
  const header = file.split(/\r?\n/).filter((l) => l.startsWith("#")).join("\n");
  assert.match(header, /SCOWL/);
  assert.match(header, /Kevin Atkinson/);
  assert.match(header, /Permission to use, copy, modify, distribute and sell/);
  assert.ok(file.split(/\r?\n/).some((l) => l === ""), "the file has blank lines too");
  const words = commonEnglish();
  assert.ok(words.size > 10_000, `${words.size} words`);
  assert.ok(![...words].some((w) => w.startsWith("#") || w === "" || /\s/.test(w)), "no comment or blank line became a word");
  assert.deepEqual([...words], [...parseWordList(file)], "the loader reads exactly what the parser reads");
  for (const w of ["hey", "help", "different", "nothing", "refreshed", "thanks", "today", "tonight", "really", "maybe", "great", "good", "because", "remember", "yes"]) {
    assert.ok(words.has(w), `"${w}" is on the list`);
  }
  for (const w of ["marrowby", "greenhouse", "ledger", "zeppelin", "kiln", "binoculars", "calibration"]) assert.ok(!words.has(w), `"${w}" is not`);
  assert.ok([...words].every((w) => w === w.toLowerCase() && w === w.trim() && !w.startsWith("#")));
});

test("the house turns the rule on; the gate's own defaults leave it off", () => {
  assert.equal(CUE_RARE_NEEDS_UNCOMMON, true);
  assert.equal(CUE_GATE_HOUSE.rareNeedsUncommon, true);
  assert.equal(CUE_GATE_DEFAULTS.rareNeedsUncommon, undefined);
  assert.equal(CUE_WEIGHED_LOWERS_ONLY, true);
  assert.equal(CUE_GATE_HOUSE.weighedLowersOnly, true);
  assert.equal(CUE_GATE_DEFAULTS.weighedLowersOnly, undefined);
});

test("an everyday word that is rare in the memories no longer passes the weak route", () => {
  const message = "hey could you tell me about the harbour wall today";
  const c = cand("a", 1, 0.40, MEMORIES[0]); // between the bars, shares "hey" (and is the only memory that holds it)
  assert.deepEqual(sharedRareWords(message, c.text, corpus, OLD), ["hey"]);
  assert.deepEqual(sharedRareWords(message, c.text, corpus, NEW), []);
  assert.equal(verdictOf(message, c, OLD).verdict, "line");
  assert.equal(verdictOf(message, c, OLD).reason, "cosine-weak-rare");
  const silent = verdictOf(message, c, NEW);
  assert.deepEqual([silent.verdict, silent.reason], ["silent", "below-bars"]);
  // The strong bar needs no rare word, so the rule does not touch it.
  assert.equal(verdictOf(message, cand("a", 1, 0.60, MEMORIES[0]), NEW).reason, "cosine-strong");
  // Without the rule left in (the rule off) the verdict is today's.
  assert.deepEqual(judgeCue(message, [c], corpus, { ...HOUSE, rareNeedsUncommon: false }), judgeCue(message, [c], corpus, { ...CUE_GATE_HOUSE, rareNeedsUncommon: undefined }));
});

test("a true rare word, a made-up name and a number, still passes", () => {
  const name = verdictOf("could you look at the marrowby ledger this week", cand("n", 1, 0.40, MEMORIES[2]));
  assert.deepEqual([name.verdict, name.reason, name.sharedRare], ["line", "cosine-weak-rare", ["marrowby"]]); // "ledger" is in two memories
  const number = verdictOf("what was invoice 4417 about exactly then in March", cand("i", 1, 0.40, MEMORIES[3]));
  assert.deepEqual([number.verdict, number.sharedRare], ["line", ["invoice", "4417"]]);
  // A number counts even if the list had it.
  const listed = verdictOf("what was invoice 4417 about exactly then in March", cand("i", 1, 0.40, MEMORIES[3]), NEW, new Set(["4417", "invoice"]));
  assert.deepEqual([listed.verdict, listed.sharedRare], ["line", ["4417"]]);
});

test("a capitalised name passes even if it is on the list; a capital at the start of a sentence does not", () => {
  const list = new Set(["grace", "hey"]);
  const message = "did anyone ask grace about it lately";
  const asked = "We asked Grace about it";
  const mid = judgeCue(message, [cand("m", 1, 0.40, asked)], corpusWith(asked), { ...NEW, commonWords: list })[0];
  assert.deepEqual([mid.verdict, mid.sharedRare], ["line", ["grace"]]);
  const lateText = "Grace was late for it";
  const start = judgeCue(message, [cand("s", 1, 0.40, lateText)], corpusWith(lateText), { ...NEW, commonWords: list })[0];
  assert.deepEqual([start.verdict, start.reason, start.sharedRare], ["silent", "below-bars", []]);
  // The same word in the same place, but not on the list, is rare as it always was.
  const unlisted = judgeCue(message, [cand("s", 1, 0.40, lateText)], corpusWith(lateText), { ...NEW, commonWords: new Set() })[0];
  assert.deepEqual([unlisted.verdict, unlisted.sharedRare], ["line", ["grace"]]);
});

test("nameIn: mid-sentence capitals are names; the start of the text, a sentence, a line, a quote or a list item are not; neither is shouting", () => {
  assert.equal(nameIn("grace", "We asked Grace about it"), true);
  assert.equal(nameIn("grace", "Grace asked about it"), false);
  assert.equal(nameIn("grace", "It rained. Grace left"), false);
  assert.equal(nameIn("grace", "Really? Grace left"), false);
  assert.equal(nameIn("grace", "It rained!  Grace left"), false);
  assert.equal(nameIn("grace", "Notes:\nGrace left"), false);
  assert.equal(nameIn("grace", "Notes: Grace left"), false);
  assert.equal(nameIn("grace", "- Grace left\n- Pat stayed"), false);
  assert.equal(nameIn("grace", "She said \"Grace left\""), false);
  assert.equal(nameIn("grace", "(Grace left)"), false);
  assert.equal(nameIn("help", "I shouted HELP at the pier"), false);
  assert.equal(nameIn("help", "I told Help to wait"), true);
  assert.equal(nameIn("grace", "we asked grace about it"), false, "lower case is not a name");
  // After a comma is still the middle of a sentence.
  assert.equal(nameIn("grace", "Later, we asked Grace to stay"), true);
  // A word capitalised everywhere it appears, one of which opens a line, is capitalised by layout: held back (fails safe).
  assert.equal(nameIn("grace", "Grace left. Later we asked Grace to stay"), false);
  // But one lower-case use elsewhere does not matter to a name written mid-sentence on another line.
  assert.equal(nameIn("grace", "Notes about it\nWe asked Grace to stay"), true);
  assert.equal(nameIn("mira", "told Mira-Jane"), false, "a different token is a different word");
  assert.equal(nameIn("o'neil", "we met O'Neil there"), true);
  // A period is always a sentence end, so an abbreviation's next word is not a name (fails safe: the word stays held back).
  assert.equal(nameIn("hope", "We asked Dr. Hope about it"), false);
  assert.equal(nameIn("help", "Use it, e.g. Help from the desk"), false);
});

test("nameIn: a Markdown heading and a title-cased line are layout, not names", () => {
  assert.equal(nameIn("help", "## Things to Help With Daily Life"), false);
  assert.equal(nameIn("help", "Notes\n# Where to Get Help Today\nplain text"), false);
  assert.equal(nameIn("help", "Help Desk / Different Plans"), false);
  assert.equal(nameIn("different", "Help Desk / Different Plans"), false);
  assert.equal(nameIn("help", "Useful Places: Visit the Help Desk Early"), false, "title case after a colon too");
  // An ordinary sentence with one capitalised word is not title case.
  assert.equal(nameIn("help", "we told Help to wait by the old gate"), true);
  assert.equal(nameIn("help", "## Notes\nwe told Help to wait by the old gate"), true, "a heading elsewhere does not matter");
  // Under three content words is not a title.
  assert.equal(nameIn("grace", "We asked Grace"), true);
  // The same through the gate: neither everyday word of the title comes back as rare.
  const title = "Help Desk / Different Plans";
  assert.deepEqual(sharedRareWords("help with different things today", title, corpusWith(title), { ...NEW, commonWords: new Set(["help", "different"]) }), []);
  const heading = "## Things to Help With Daily Life";
  assert.deepEqual(sharedRareWords("any help with daily life", heading, corpusWith(heading), { ...NEW, commonWords: new Set(["help", "daily", "life"]) }), []);
});

test("the gate matches the list on the token's plain form: curly apostrophes, accents, possessives and hyphenated words", () => {
  const memory = "Mara said the café was closed for the day-to-day jobs, and the dad's shed too";
  const c = corpusWith(memory);
  // The entries are plain: "cafe" for the token "café", "dad" for "dad's", and the parts of "day-to-day".
  const list = new Set(["cafe", "day", "to", "dad"]);
  const message = "is the café open for day-to-day jobs, or dad's shed";
  const old = sharedRareWords(message, memory, c, { ...OLD });
  assert.ok(["café", "day-to-day", "dad's"].every((w) => old.includes(w)), old.join(","));
  const now = sharedRareWords(message, memory, c, { ...NEW, commonWords: list });
  assert.ok(["café", "day-to-day", "dad's"].every((w) => !now.includes(w)), now.join(","));
  assert.ok(now.includes("jobs") && now.includes("shed"), "words that are not on the list stay rare");
});

test("the word-only route reads the same rule: two shared everyday words are not two rare words; two true rare ones are", () => {
  const message = "hey could you help with the marrowby ledger today";
  const both = "Mara said hey at the gate and then asked for help with the form"; // "hey" and "help", each held by this memory alone
  const c = corpusWith(both);
  const old = judgeCue(message, [cand("e", 1, null, both)], c, OLD)[0];
  assert.deepEqual([old.verdict, old.reason, old.sharedRare], ["line", "word-match-rare", ["hey", "help"]]);
  const now = judgeCue(message, [cand("e", 1, null, both)], c, NEW)[0];
  assert.deepEqual([now.verdict, now.reason, now.sharedRare], ["silent", "word-match-weak", []]);
  // Two true rare words pass by the same route; so does a quoted phrase (a phrase is not a rare word, and is not held back).
  const named = "the marrowby ledger was misfiled";
  const real = judgeCue(message, [cand("r", 1, null, named)], corpusWith(named), NEW)[0];
  assert.deepEqual([real.verdict, real.reason], ["line", "word-match-rare"]);
  const quoted = judgeCue('you called "hey at the gate" to me that evening, remember the harbour', [cand("q", 1, null, both)], c, NEW)[0];
  assert.deepEqual([quoted.verdict, quoted.reason], ["line", "word-match-phrase"]);
});

// ---------------------------------------------------------------------------
// The gate reads the weighed cosine
// ---------------------------------------------------------------------------

test("a generic row whose raw cosine is at the strong bar but whose weighed cosine is under it is silent; the reason names which number decided", () => {
  const message = "could you look at the marrowby ledger this week";
  const generic = cand("g", 1, 0.60, "a list of tins and jars", 0.50);
  const verdict = judgeCue(message, [generic], corpus, NEW)[0];
  assert.deepEqual([verdict.verdict, verdict.reason], ["silent", "below-bars-adjusted"]);
  // The same row with no hub (adjusted null or left out), or with a weighed number equal to the raw one, is as it was.
  for (const c of [cand("g", 1, 0.60, "a list of tins and jars"), cand("g", 1, 0.60, "a list of tins and jars", null), cand("g", 1, 0.60, "a list of tins and jars", 0.60)]) {
    const v = judgeCue(message, [c], corpus, NEW)[0];
    assert.deepEqual([v.verdict, v.reason], ["line", "cosine-strong"]);
  }
  // Between the bars the weak route reads the weighed number too, with a rare word shared.
  const weak = judgeCue(message, [cand("w", 1, 0.60, MEMORIES[2], 0.40)], corpus, NEW)[0];
  assert.deepEqual([weak.verdict, weak.reason], ["line", "adjusted-weak-rare"]);
  const under = judgeCue(message, [cand("w", 1, 0.60, MEMORIES[2], 0.30)], corpus, NEW)[0];
  assert.deepEqual([under.verdict, under.reason], ["silent", "below-bars-adjusted"]);
  // The house's weighing only lowers: a specific row weighed up over the strong bar is not lifted, and is judged by its own cosine.
  const lifted = cand("s", 1, 0.45, "a specific note", 0.58);
  const held = judgeCue(message, [lifted], corpus, NEW)[0];
  assert.deepEqual([held.verdict, held.reason], ["silent", "below-bars"]);
  assert.deepEqual(barScore(lifted, NEW), { score: 0.45, weighed: false });
  assert.equal(judgeCue(message, [cand("g", 1, 0.60, "x", 0.50)], corpus, NEW)[0].verdict, "silent", "and still lowers");
  // Both ways (the dry run's lowers_only: false) is the first version: the row passes, and the reason says the weighed number did it.
  const both = judgeCue(message, [lifted], corpus, { ...NEW, weighedLowersOnly: false })[0];
  assert.deepEqual([both.verdict, both.reason], ["line", "adjusted-strong"]);
  assert.deepEqual(barScore(lifted, { weighedLowersOnly: false }), { score: 0.58, weighed: true });
  assert.deepEqual(barScore(cand("n", 1, null, "x", 0.5), {}), null);
});

// ---------------------------------------------------------------------------
// The real cue, and the dry run
// ---------------------------------------------------------------------------

const KEY = "cue-rare-test-key";
const DIM = 768;

let t: TestDb;
let env: Env;
let entityId = 0;
let restore: () => void = () => undefined;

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
    workers: { model: workersProvider.model, async embed(_e, texts, task) { return texts.map((x) => fakeVector(x, task)); } },
  });
  entityId = (await dbOf(env).one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Mara', 'person') RETURNING id`))!.id;
});
after(async () => { restore(); await t.stop(); });

beforeEach(async () => {
  forgetAllSeen();
  forgetCueCounts();
  await cueTalliesSettled();
  await t.db.exec(`DELETE FROM cue_days; DELETE FROM hub_run; DELETE FROM embedding_hubs; DELETE FROM embeddings; DELETE FROM observations; DELETE FROM journals; DELETE FROM mind_settings WHERE key IN ('cue', 'external_embedding', 'cue_journals')`);
  await setting("cue", true);
  await setting("external_embedding", true);
});

async function setting(key: string, value: unknown): Promise<void> {
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, JSON.stringify(value)]);
}

async function remember(content: string): Promise<string> {
  const row = await dbOf(env).one<{ id: number; added_at: string }>(
    `INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1, $2, 'medium', now() - interval '3 days') RETURNING id, added_at`,
    [entityId, content],
  );
  const [vector] = await getEmbeddings(env, [observationVectorText({ entityName: "Mara", content })]);
  await vectorUpsert(dbOf(env), [observationVectorItem({
    entityId, observationId: row!.id, entityName: "Mara", content, context: "default", weight: "medium", certainty: "believed",
    source: "conversation", addedAt: new Date(row!.added_at).toISOString(),
  }, vector)]);
  return `obs-${entityId}-${row!.id}`;
}

async function setHubs(hubs: Map<string, number>, median: number): Promise<void> {
  for (const [id, hub] of hubs) await t.db.query(`INSERT INTO embedding_hubs (embedding_id, hub, neighbours) VALUES ($1, $2, 10) ON CONFLICT (embedding_id) DO UPDATE SET hub = EXCLUDED.hub`, [id, hub]);
  await t.db.query(`INSERT INTO hub_run (id, median, hubs, computed_at) VALUES (1, $1, $2, now()) ON CONFLICT (id) DO UPDATE SET median = EXCLUDED.median, hubs = EXCLUDED.hubs, computed_at = EXCLUDED.computed_at`, [median, hubs.size]);
}

function post(body: unknown): Promise<Response> {
  return fetchWith(new Request("http://localhost/api/cue", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${KEY}` }, body: JSON.stringify(body) }), env, appHandlers);
}

interface DryBody {
  reason: string; would_show: string[]; rare_uncommon: boolean | null;
  candidates: Array<{ id: string; cosine: number | null; adjusted: number | null; shared_rare: string[]; verdict: string; reason: string }>;
}
const dry = async (message: string, extra: Record<string, unknown> = {}): Promise<DryBody> => {
  const response = await post({ message, dry: true, ...extra });
  assert.equal(response.status, 200);
  return await response.json() as DryBody;
};

test("dry: rare_uncommon true and false give the new and the old rare-word behaviour on the same memories, and the live cue follows the house", async () => {
  // One memory shares only "help" with the message, one shares a made-up name; both at cosine 0.40, between the bars.
  const help = await remember("Mara asked for help at the gate [c=0.40]");
  const named = await remember("The marrowby ledger was misfiled [c=0.40]");
  const message = "I wonder whether you could help with the marrowby question";
  const on = await dry(message, { rare_uncommon: true });
  assert.equal(on.rare_uncommon, true);
  assert.deepEqual(on.would_show, [named]);
  const byId = (b: DryBody, id: string) => b.candidates.find((c) => c.id === id)!;
  assert.deepEqual([byId(on, help).verdict, byId(on, help).reason, byId(on, help).shared_rare], ["silent", "below-bars", []]);
  assert.deepEqual([byId(on, named).verdict, byId(on, named).reason, byId(on, named).shared_rare], ["line", "cosine-weak-rare", ["marrowby"]]);
  const off = await dry(message, { rare_uncommon: false });
  assert.equal(off.rare_uncommon, false);
  assert.deepEqual(new Set(off.would_show), new Set([help, named]));
  assert.deepEqual([byId(off, help).verdict, byId(off, help).reason, byId(off, help).shared_rare], ["line", "cosine-weak-rare", ["help"]]);
  // Left out: the house's, which is on. A mistake in it is a 400.
  const left = await dry(message);
  assert.equal(left.rare_uncommon, CUE_RARE_NEEDS_UNCOMMON);
  assert.deepEqual(left.would_show, [named]);
  assert.equal((await post({ message, dry: true, rare_uncommon: "no" })).status, 400);
  // The live cue takes nothing from the request and follows the house.
  const real = await cueFor(env, { message, session: "rare", ...{ rare_uncommon: false } as object });
  assert.deepEqual(real.lines.map((l) => l.vectorId), [named]);
});

test("the cue: a generic row of raw cosine at the strong bar but weighed under it is silent, and with the weighing off it shows", async () => {
  const generic = await remember("Mara keeps a list of tins and jars and policies [c=0.60]");
  const specific = await remember("Mara sorted the buttons by colour on Tuesday [c=0.58]");
  await setHubs(new Map([[generic, 0.9], [specific, 0.3]]), 0.3);
  const message = "what did Mara say about it back then in the spring";
  const body = await dry(message);
  const g = body.candidates.find((c) => c.id === generic)!;
  assert.ok(Math.abs(g.cosine! - 0.6) < 1e-3);
  assert.ok(Math.abs(g.adjusted! - 0.0) < 1e-6, "0.60 - 1.0 * (0.9 - 0.3)");
  assert.deepEqual([g.verdict, g.reason], ["silent", "below-bars-adjusted"]);
  assert.deepEqual(body.would_show, [specific]);
  assert.equal(body.candidates.find((c) => c.id === specific)!.reason, "cosine-strong", "a hub at the median leaves the cosine as it was");
  const real = await cueFor(env, { message, session: "weighed" });
  assert.deepEqual(real.lines.map((l) => l.vectorId), [specific]);
  // Without hubs (the route's hub:false) the gate reads the raw cosine, as today.
  forgetAllSeen();
  const plain = await dry(message, { hub: false });
  assert.deepEqual(new Set(plain.would_show), new Set([generic, specific]));
  assert.equal(plain.candidates.find((c) => c.id === generic)!.reason, "cosine-strong");
  // The harness's switch for the comparison.
  const raw = await cueFor(env, { message, session: "raw" }, { cast: { gateReadsWeighed: false } });
  assert.deepEqual(new Set(raw.lines.map((l) => l.vectorId)), new Set([generic, specific]));
});

test("the floor stays on the raw cosine: a weighed cosine under the floor does not empty the cast, it only changes what the gate says", async () => {
  const generic = await remember("Mara keeps a list of tins and jars and policies [c=0.60]");
  await setHubs(new Map([[generic, 0.95]]), 0.3);
  const body = await dry("what did Mara say about it back then in the spring");
  const g = body.candidates.find((c) => c.id === generic);
  assert.ok(g, "the candidate is still in the cast, though its weighed cosine is negative");
  assert.ok(g!.adjusted! < 0);
  assert.equal(g!.verdict, "silent");
});

test("dry: the weighing only lowers by default; lowers_only false lets a specific row be lifted over a bar, for the call alone", async () => {
  // Raw 0.33 is over the floor but under the weak bar, so nothing helps it; a hub of 0.0 against a median of 0.3 weighs it to 0.63.
  const specific = await remember("Mara sorted the buttons by colour on Tuesday [c=0.33]");
  await setHubs(new Map([[specific, 0.0]]), 0.3);
  const message = "what did Mara say about it back then in the spring";
  const house = await dry(message) as DryBody & { lowers_only: boolean | null };
  assert.equal(house.lowers_only, true);
  assert.ok(Math.abs(house.candidates[0].adjusted! - 0.63) < 1e-3, "the weighed number is shown either way");
  assert.deepEqual([house.candidates[0].verdict, house.candidates[0].reason], ["silent", "below-bars"]);
  const both = await dry(message, { lowers_only: false }) as DryBody & { lowers_only: boolean | null };
  assert.equal(both.lowers_only, false);
  assert.deepEqual([both.candidates[0].verdict, both.candidates[0].reason], ["line", "adjusted-strong"]);
  assert.equal((await dry(message)).candidates[0].verdict, "silent", "the next call is the house's again");
  assert.equal((await post({ message, dry: true, lowers_only: "no" })).status, 400);
  const real = await cueFor(env, { message, session: "lowers", ...{ lowers_only: false } as object });
  assert.deepEqual(real.lines, [], "the live cue takes nothing from the request");
});
