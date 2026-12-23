// Passages for the cue (src/shared/passages.ts, src/daemon/cue-passages.ts, src/shared/passage-hits.ts, the dry run of POST /api/cue).
// The splitter is pure. The night pass and the cue run against a real (PGlite) database with the real migrations and a fake embedder:
// a text with "[c=0.60]" in it is at cosine 0.60 from every question (the first marker in the text counts), as in tests/cue-cast.test.ts.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test, { after, before, beforeEach } from "node:test";

import { dbOf } from "../src/db";
import { runCuePassages } from "../src/daemon/cue-passages";
import { appHandlers, fetchWith } from "../src/index";
import { cueFor, forgetCueCounts } from "../src/shared/cue";
import { cueTalliesSettled } from "../src/shared/cue-days";
import { CUE_PASSAGES, CUE_PASSAGES_ON, cuePassagesOn, CUE_PASSAGE_BATCH, CUE_PASSAGE_ROWS_PER_NIGHT, CUE_PASSAGE_TICK_MS, setCuePassagesOnForTests } from "../src/shared/cue-defaults";
import { forgetAllSeen } from "../src/shared/cue-seen";
import { workersProvider } from "../src/shared/embedding-providers";
import { getEmbeddings, setEmbeddingProvidersForTests } from "../src/shared/mind-helpers";
import { observationVectorItem, observationVectorText } from "../src/shared/observation-vector";
import { journalVectorItem } from "../src/memory/journals";
import { charCount, passageSizesVersion, passageText, splitPassages } from "../src/shared/passages";
import { EmbedBudgetExhausted } from "../src/shared/embed-budget";
import { vectorUpsert } from "../src/vectors";
import type { Env } from "../src/types";
import { tapDb } from "./helpers/spy-db";
import { startTestDb, type TestDb } from "./helpers/test-db";

const KEY = "cue-passages-test-key";
const DIM = 768;
const ASK = "what did Mara say about it back then in the spring";

let t: TestDb;
let env: Env;
let entityId = 0;
let restore: () => void = () => undefined;
let queryCalls = 0;
let documentCalls = 0;
let documentTexts: string[] = [];
/** Texts containing this word make the fake embedder throw (a text the provider refuses). */
let poison: string | null = null;
/** Called on every document call: a test may do something while the embedder is "away". */
let duringEmbed: (() => Promise<void>) | null = null;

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
  entityId = (await dbOf(env).one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Mara', 'person') RETURNING id`))!.id;
});
after(async () => { restore(); setCuePassagesOnForTests(undefined); await t.stop(); });

function installFake(): void {
  restore();
  restore = setEmbeddingProvidersForTests({
    workers: {
      model: workersProvider.model,
      async embed(_e, texts, task) {
        if (task === "query") queryCalls += texts.length;
        else {
          documentCalls++;
          documentTexts.push(...texts);
          if (duringEmbed) await duringEmbed();
          if (poison && texts.some((x) => x.includes(poison!))) throw new Error("the provider refused that text");
        }
        return texts.map((x) => fakeVector(x, task));
      },
    },
  });
}

beforeEach(async () => {
  setEmbeddingProvidersForTests({})();
  // The house has passages off (CUE_PASSAGES_ON). These tests are of the machinery, so it is turned on here; the tests of the default turn it back.
  setCuePassagesOnForTests(true);
  queryCalls = 0; documentCalls = 0; documentTexts = []; poison = null; duringEmbed = null;
  forgetAllSeen();
  forgetCueCounts();
  await cueTalliesSettled();
  await t.db.exec(`DELETE FROM cue_days; DELETE FROM hub_run; DELETE FROM passage_run; DELETE FROM embeddings; DELETE FROM observations; DELETE FROM journals; DELETE FROM mind_settings WHERE key IN ('cue', 'external_embedding', 'cue_journals')`);
  await setting("cue", true);
  await setting("external_embedding", true);
  installFake();
});

async function setting(key: string, value: unknown): Promise<void> {
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, JSON.stringify(value)]);
}

async function remember(content: string, extra: { archived?: boolean; supersededBy?: number; source?: string } = {}): Promise<{ vectorId: string; id: number }> {
  const row = await dbOf(env).one<{ id: number; added_at: string }>(
    `INSERT INTO observations (entity_id, content, weight, added_at, archived_at, source) VALUES ($1, $2, 'medium', now() - interval '3 days', ${extra.archived ? "now()" : "NULL"}, $3) RETURNING id, added_at`,
    [entityId, content, extra.source ?? "conversation"],
  );
  const [vector] = await getEmbeddings(env, [observationVectorText({ entityName: "Mara", content })]);
  await vectorUpsert(dbOf(env), [observationVectorItem({
    entityId, observationId: row!.id, entityName: "Mara", content, context: "default", weight: "medium", certainty: "believed",
    source: "conversation", addedAt: new Date(row!.added_at).toISOString(),
  }, vector)]);
  return { vectorId: `obs-${entityId}-${row!.id}`, id: row!.id };
}

async function journal(content: string, extra: { type?: string } = {}): Promise<{ vectorId: string; id: number }> {
  const row = await dbOf(env).one<{ id: number }>(
    `INSERT INTO journals (entry_date, content, created_at, journal_type) VALUES ('2026-10-04', $1, now() - interval '5 days', $2) RETURNING id`, [content, extra.type ?? null]);
  const [vector] = await getEmbeddings(env, [content]);
  await vectorUpsert(dbOf(env), [journalVectorItem({ id: row!.id, entry: content, entryDate: "2026-10-04", addedAt: new Date().toISOString() }, vector)]);
  return { vectorId: `journal-${row!.id}`, id: row!.id };
}

/** Twelve plain sentences of about 85 characters, with markers in the ones asked for: a journal of about a thousand characters. */
function longText(markers: Record<number, string> = {}, sentences = 12): string {
  return Array.from({ length: sentences }, (_, i) =>
    `Sentence number ${i + 1} wanders off about the garden fence and the old kettle, nothing more.${markers[i + 1] ? ` ${markers[i + 1]}` : ""}`).join(" ");
}

const passagesOf = async (vectorId: string): Promise<Array<{ ordinal: number; start_char: number; end_char: number; embedding_model: string | null; text_hash: string }>> =>
  (await t.db.query<{ ordinal: number; start_char: number; end_char: number; embedding_model: string | null; text_hash: string }>(
    `SELECT ordinal, start_char, end_char, embedding_model, text_hash FROM embedding_passages WHERE embedding_id = $1 ORDER BY ordinal`, [vectorId])).rows;
const passageCount = async (): Promise<number> => Number((await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM embedding_passages`)).rows[0].n);

function post(body: unknown): Promise<Response> {
  return fetchWith(new Request("http://localhost/api/cue", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${KEY}` }, body: JSON.stringify(body) }), env, appHandlers);
}

interface DryBody {
  reason: string; would_show: string[];
  passages: { on: boolean; with_passages: number } | null;
  candidates: Array<{ id: string; verdict: string; reason: string; cosine: number | null; passage_cosine: number | null;
    passage: { ordinal: number; start: number; end: number; compared: number } | null; score: number | null; decided_by: string | null;
    commonness: number | null; adjusted: number | null }>;
}
const dry = async (extra: Record<string, unknown> = {}, message = ASK): Promise<DryBody> => {
  const response = await post({ message, dry: true, ...extra });
  assert.equal(response.status, 200);
  return await response.json() as DryBody;
};

// ---------------------------------------------------------------------------
// The splitter
// ---------------------------------------------------------------------------

/** Every property a set of passages must have, whatever the text. */
function checkPassages(text: string, label: string): ReturnType<typeof splitPassages> {
  const passages = splitPassages(text);
  passages.forEach((p, i) => {
    assert.equal(p.ordinal, i, `${label}: ordinals count from 0`);
    assert.ok(p.start >= 0 && p.end > p.start && p.end <= text.length, `${label}: ${i} lies in the text`);
    const slice = text.slice(p.start, p.end);
    assert.equal(slice, slice.trim(), `${label}: ${i} has no white space at either end`);
    assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(slice), `${label}: ${i} is cut inside no surrogate pair`);
    assert.ok(/[\p{L}\p{N}]/u.test(slice), `${label}: ${i} has a letter or a digit`);
    if (p.kind === "window") assert.ok(slice.length <= CUE_PASSAGES.windowChars, `${label}: window ${i} is ${slice.length} characters`);
    else assert.ok(slice.length <= CUE_PASSAGES.headChars, `${label}: the head is ${slice.length} characters`);
  });
  const windows = passages.filter((p) => p.kind === "window");
  for (let i = 1; i < windows.length; i++) assert.ok(windows[i].start >= windows[i - 1].end, `${label}: windows do not overlap`);
  assert.deepEqual(splitPassages(text), passages, `${label}: the same text gives the same passages`);
  return passages;
}

test("passages: the sizes are the house's, and a text of 300 characters or fewer has none", () => {
  assert.deepEqual({ ...CUE_PASSAGES }, { minChars: 300, headChars: 700, windowChars: 300, maxPerRow: 30, maxScanChars: 9000 });
  assert.deepEqual(splitPassages(""), []);
  assert.deepEqual(splitPassages("A short note."), []);
  assert.deepEqual(splitPassages("word ".repeat(60).trim()), [], "exactly 299 characters");
  assert.deepEqual(splitPassages("x".repeat(300)), [], "exactly 300 characters is not longer than 300");
  assert.notDeepEqual(splitPassages(`${"word ".repeat(60)}more`), [], "and 305 is");
});

test("passages: windows of whole sentences of at most 300 characters, a head of the first 700, in order, covering the text", () => {
  const text = longText();
  const passages = checkPassages(text, "twelve sentences");
  assert.equal(passages[0].kind, "head");
  assert.equal(passages[0].start, 0);
  assert.ok(passages[0].end <= 700 && passages[0].end > 600, `the head ends at a sentence end near 700, not at ${passages[0].end}`);
  assert.ok(text.slice(0, passages[0].end).endsWith("nothing more."), "and that is the end of a sentence");
  const windows = passages.filter((p) => p.kind === "window");
  assert.ok(windows.length >= 4);
  for (const w of windows) assert.ok(text.slice(w.start, w.end).endsWith("nothing more."), "a window ends where a sentence does");
  assert.equal(windows[0].start, 0);
  assert.equal(windows[windows.length - 1].end, text.length, "together they reach the end of the text");
  // A sentence is never split between two windows: every sentence lies wholly inside one window.
  for (let n = 1; n <= 12; n++) {
    const at = text.indexOf(`Sentence number ${n} `);
    const end = text.indexOf("nothing more.", at) + "nothing more.".length;
    assert.ok(windows.some((w) => w.start <= at && end <= w.end), `sentence ${n} is whole inside a window`);
  }
});

test("passages: a text of 300 to 700 characters has windows and no head (it would be the whole text)", () => {
  const text = longText({}, 5);
  assert.ok(text.length > 300 && text.length < 700);
  const passages = checkPassages(text, "five sentences");
  assert.ok(passages.length >= 2);
  assert.ok(passages.every((p) => p.kind === "window"));
});

test("passages: a text that is one window longer than 300 has a head only when it is not the same as the first window", () => {
  const text = longText({}, 4);
  const passages = checkPassages(text, "four sentences");
  assert.ok(passages.filter((p) => p.kind === "head").length === 0, "the head would be the whole text");
});

test("passages: one very long sentence is cut at word boundaries, none longer than a window", () => {
  const text = Array.from({ length: 160 }, (_, i) => `word${i}`).join(" ");
  assert.ok(text.length > 900 && !/[.!?]/.test(text));
  const passages = checkPassages(text, "no punctuation");
  const windows = passages.filter((p) => p.kind === "window");
  assert.ok(windows.length >= 4);
  for (const w of windows) {
    const piece = text.slice(w.start, w.end);
    assert.match(piece, /^word\d+/, "begins at a word");
    assert.match(piece, /word\d+$/, "ends at a word");
  }
  assert.equal(windows[0].start, 0);
  assert.equal(windows[windows.length - 1].end, text.length);
});

test("passages: a run with no break at all (a URL, a long token) is cut by characters, never inside a surrogate pair", () => {
  const url = `https://example.test/${"segment".repeat(150)}`;
  const a = checkPassages(url, "url");
  assert.ok(a.length >= 3);
  const astral = "\u{20000}".repeat(500); // CJK extension B: a letter, two UTF-16 units each
  const b = checkPassages(astral, "astral");
  assert.ok(b.length >= 3);
  assert.equal(charCount(astral), 500);
  assert.equal(astral.length, 1000);
});

test("passages: the cutting always advances, even with a window of one unit and a surrogate pair at the cut", () => {
  const astral = `${"\u{20000}".repeat(8)} ${"a".repeat(8)}.${"\u{20000}".repeat(6)}`;
  for (const windowChars of [1, 2, 3]) {
    const passages = splitPassages(astral, { minChars: 1, headChars: 20, windowChars, maxPerRow: 100, maxScanChars: 1000 });
    assert.ok(passages.length > 0 && passages.length <= 100, `window ${windowChars} ended with ${passages.length} passages`);
    for (const p of passages) assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(astral.slice(p.start, p.end)));
  }
});

test("passages: other scripts end a sentence where their own marks do, and scripts without spaces are cut at word boundaries", () => {
  const japanese = "今日は雨でした。私は家にいました。".repeat(40);
  const ja = checkPassages(japanese, "japanese");
  assert.ok(ja.length >= 3);
  for (const p of ja.filter((x) => x.kind === "window")) assert.ok(japanese.slice(p.start, p.end).endsWith("。"), "a window ends at the ideographic full stop");
  const russian = "Привет, это длинный день. Как дела у тебя сегодня? Всё хорошо, спасибо! ".repeat(12);
  const ru = checkPassages(russian, "russian");
  for (const p of ru.filter((x) => x.kind === "window")) assert.match(russian.slice(p.start, p.end), /[.?!]$/);
  const arabic = "مرحبا بك في بيتنا الصغير. كيف حالك اليوم؟ أنا بخير والحمد لله. ".repeat(10);
  const ar = checkPassages(arabic, "arabic");
  for (const p of ar.filter((x) => x.kind === "window")) assert.match(arabic.slice(p.start, p.end), /[.؟]$/);
  const thai = "วันนี้ฝนตกหนักมากและฉันอยู่บ้านทั้งวันพรุ่งนี้อากาศน่าจะดีขึ้น".repeat(20);
  const th = checkPassages(thai, "thai");
  assert.ok(th.length >= 3, "an unspaced script with no full stops is still cut");
  const chinese = "我们今天去了很远的地方看了一座很老的桥".repeat(70); // no punctuation, no spaces
  assert.ok(checkPassages(chinese, "chinese").length >= 3);
});

test("passages: Markdown is not parsed; a heading, a list item and a paragraph each end at their line, and a rule or a fence is no passage", () => {
  const body = [
    "# A heading about the week", "", "- first item that says something plain about the garden gate and the hinge", "- second item about the kettle and the cups on the shelf",
    "", "---", "", "```", "const x = 1;", "```", "", "A paragraph follows. It has two sentences, both ordinary and unremarkable in every way.",
    "", "> A quoted line that someone said once, long ago, about the sea and the boat.", "",
    "1. Numbered point one is here for the sake of the test and nothing else at all.", "2. Numbered point two is here as well, as plain as the first one was, and as short.",
  ].join("\n");
  assert.ok(body.length > 300);
  const passages = checkPassages(body, "markdown");
  for (const p of passages) {
    const slice = body.slice(p.start, p.end);
    assert.ok(slice.length > 0 && slice !== "---" && !/^```$/.test(slice), "no empty passage, no bare rule or fence");
  }
  // Offsets are into the text as given, markers and all.
  const first = passages.find((p) => p.kind === "window")!;
  assert.equal(body.slice(first.start, first.start + 1), "#");
  // The embedded words are the slice with its white space collapsed, markers kept.
  assert.equal(passageText("a\n\n  b   c", { start: 0, end: 10 }), "a b c");
});

test("passages: at most the maximum per row, and only the first 9000 characters are read", () => {
  const long = longText({}, 400);
  assert.ok(long.length > 30_000);
  const passages = checkPassages(long, "four hundred sentences");
  assert.equal(passages.length, CUE_PASSAGES.maxPerRow);
  assert.ok(passages.every((p) => p.end <= CUE_PASSAGES.maxScanChars));
  const small = splitPassages(long, { ...CUE_PASSAGES, maxPerRow: 3 });
  assert.equal(small.length, 3);
});

// ---------------------------------------------------------------------------
// The night pass
// ---------------------------------------------------------------------------

test("the night pass makes passages for the mind's own live long rows, and for no other", async () => {
  const wanted = await journal(longText({ 7: "[c=0.72]" }));
  const wantedObs = await remember(longText({}, 6));
  await journal("A short note that is not long enough.");
  await remember("A short observation that is not long enough either.");
  await remember(longText({}, 6).replace("Sentence", "Archived"), { archived: true });
  await remember(longText({}, 6).replace("Sentence", "Consolidated"), { source: "consolidated" });
  await journal(longText({}, 6).replace("Sentence", "Reflected"), { type: "reflection" });
  const first = await remember(longText({}, 6).replace("Sentence", "Replaced"));
  const second = await remember(longText({}, 6).replace("Sentence", "Newer"));
  await t.db.query(`UPDATE observations SET superseded_by = $2 WHERE id = $1`, [first.id, second.id]);
  await t.db.query(`UPDATE observations SET valid_until = now() - interval '1 day' WHERE content LIKE 'Expired%'`);
  await remember(longText({}, 6).replace("Sentence", "Expired"));
  await t.db.query(`UPDATE observations SET valid_until = now() - interval '1 day' WHERE content LIKE 'Expired%'`);

  documentTexts = [];
  const result = await runCuePassages(env);
  assert.equal(result.stoppedBy, "done");
  assert.equal(result.rows, 3, "the journal, the observation, and the newer observation");
  assert.ok(result.passages >= 3 * 3);
  const owners = (await t.db.query<{ embedding_id: string }>(`SELECT DISTINCT embedding_id FROM embedding_passages ORDER BY 1`)).rows.map((r) => r.embedding_id);
  assert.deepEqual(owners, [wanted.vectorId, wantedObs.vectorId, `obs-${entityId}-${second.id}`].sort());

  const mine = await passagesOf(wanted.vectorId);
  const text = (await t.db.query<{ content: string }>(`SELECT content FROM journals WHERE id = $1`, [wanted.id])).rows[0].content;
  assert.deepEqual(mine.map((p) => [p.ordinal, p.start_char, p.end_char]), splitPassages(text).map((p) => [p.ordinal, p.start, p.end]), "the offsets are the splitter's, into the row's text");
  assert.ok(mine.every((p) => p.embedding_model === workersProvider.model), "each passage names the model that made it");
  assert.equal(new Set(mine.map((p) => p.text_hash)).size, 1);
  // Every passage text went to the embedder as a document, once, and nothing else did.
  assert.equal(documentTexts.length, (await passageCount()));
  assert.ok(documentTexts.every((x) => !x.includes("\n")));
});

test("the night pass never calls the embedder when external_embedding is off, and says why it did nothing", async () => {
  await journal(longText());
  await remember(longText({}, 6));
  await setting("external_embedding", false);
  documentCalls = 0;
  const result = await runCuePassages(env);
  assert.equal(result.stoppedBy, "kept-home");
  assert.equal(result.rows, 0);
  assert.equal(documentCalls, 0, "the embedder was not reached");
  assert.equal(queryCalls, 0);
  assert.equal(await passageCount(), 0);
  // No row of the night's progress either: nothing was started.
  assert.equal((await t.db.query(`SELECT 1 FROM passage_run`)).rows.length, 0);
  // A missing row is off too.
  await t.db.exec(`DELETE FROM mind_settings WHERE key = 'external_embedding'`);
  assert.equal((await runCuePassages(env)).stoppedBy, "kept-home");
  assert.equal(documentCalls, 0);
});

test("the night pass stops when the switch is turned off while it works, and does not spend the night's count on rows it did not embed", async () => {
  for (let i = 0; i < 6; i++) await journal(longText({}, 6).replace("Sentence", `Entry${i}`));
  let calls = 0;
  documentCalls = 0;
  duringEmbed = async () => { if (++calls === 1) await setting("external_embedding", false); };
  const result = await runCuePassages(env, new Date(), { batch: 2 });
  // The first batch was already on its way when the switch went off; the second is refused by the embed call itself.
  assert.equal(result.stoppedBy, "kept-home");
  assert.equal(documentCalls, 1, "the second batch never reached the provider");
  assert.equal(result.rows, 2);
  assert.equal(result.tonight, 2);
  assert.equal((await t.db.query<{ n: number }>(`SELECT night_rows AS n FROM passage_run`)).rows[0].n, 2);
});

test("the night pass is bounded and resumable: a cap per night, batches, a time budget, and the next tick or night carries on", async () => {
  assert.equal(CUE_PASSAGE_ROWS_PER_NIGHT, 300);
  assert.equal(CUE_PASSAGE_TICK_MS, 45_000, "the hub pass's time budget");
  assert.ok(CUE_PASSAGE_BATCH >= 1);
  for (let i = 0; i < 7; i++) await journal(longText({}, 6).replace("Sentence", `Entry${i}`));
  const night1 = new Date("2026-11-02T02:00:00Z");
  documentCalls = 0;
  const a = await runCuePassages(env, night1, { perNight: 3, batch: 2 });
  assert.equal(a.stoppedBy, "nightly-cap");
  assert.equal(a.rows, 3);
  assert.equal(a.tonight, 3);
  assert.equal(documentCalls, 2, "batches of two rows: two provider calls for three rows");
  const owners = async (): Promise<number> => Number((await t.db.query<{ n: number }>(`SELECT count(DISTINCT embedding_id)::int AS n FROM embedding_passages`)).rows[0].n);
  assert.equal(await owners(), 3);
  // Another tick the same night: the cap is the night's, not the tick's.
  const same = await runCuePassages(env, new Date("2026-11-02T03:30:00Z"), { perNight: 3, batch: 2 });
  assert.equal(same.rows, 0);
  assert.equal(same.stoppedBy, "nightly-cap");
  assert.equal(await owners(), 3);
  // The next night carries on with the rows that are still missing, and leaves the finished ones alone.
  const callsBefore = documentCalls;
  const b = await runCuePassages(env, new Date("2026-11-03T02:00:00Z"), { perNight: 3, batch: 2 });
  assert.equal(b.rows, 3);
  assert.equal(await owners(), 6);
  const c = await runCuePassages(env, new Date("2026-11-04T02:00:00Z"), { perNight: 3, batch: 2 });
  assert.equal(c.rows, 1);
  assert.equal(c.stoppedBy, "done");
  assert.equal(await owners(), 7);
  assert.ok(documentCalls > callsBefore);
  // Nothing left: a run embeds nothing.
  const calls = documentCalls;
  const d = await runCuePassages(env, new Date("2026-11-05T02:00:00Z"), { perNight: 3, batch: 2 });
  assert.equal(d.rows, 0);
  assert.equal(documentCalls, calls);
  // A tick with no time left stops at once.
  await journal(longText({}, 6).replace("Sentence", "Late"));
  const quick = await runCuePassages(env, new Date("2026-11-06T02:00:00Z"), { tickMs: 0 });
  assert.equal(quick.stoppedBy, "tick-time");
  assert.equal(quick.rows, 0);
});

test("the night pass does missing rows first, then stale ones", async () => {
  const old = await journal(longText({}, 6).replace("Sentence", "Old"));
  // The night before the one below, named: run at the clock's own time, after 22:00 it was the same night as
  // 02:00 on the 30th (nightDateFor), and the night's one row was already spent.
  await runCuePassages(env, new Date("2026-11-29T02:00:00Z"));
  await t.db.query(`UPDATE journals SET content = content || ' An added sentence, long enough to count as a change.' WHERE id = $1`, [old.id]);
  const fresh = await journal(longText({}, 6).replace("Sentence", "Fresh"));
  const result = await runCuePassages(env, new Date("2026-11-30T02:00:00Z"), { perNight: 1, batch: 1 });
  assert.equal(result.rows, 1);
  assert.ok((await passagesOf(fresh.vectorId)).length > 0, "the row with none came first");
  assert.equal(new Set((await passagesOf(old.vectorId)).map((p) => p.text_hash)).size, 1);
  const stillOld = (await passagesOf(old.vectorId))[0].text_hash;
  const now = (await t.db.query<{ h: string }>(`SELECT md5(content) AS h FROM journals WHERE id = $1`, [old.id])).rows[0].h;
  assert.notEqual(stillOld, now, "the stale one waits its turn");
  await runCuePassages(env, new Date("2026-12-01T02:00:00Z"), { perNight: 5 });
  assert.equal((await passagesOf(old.vectorId))[0].text_hash, now);
});

test("an edit is followed: the passages are rebuilt from the new text, and dropped when the row is edited short, archived or superseded", async () => {
  const row = await journal(longText({}, 8));
  await runCuePassages(env, new Date("2026-12-01T02:00:00Z"));
  const before = await passagesOf(row.vectorId);
  assert.ok(before.length >= 3);

  const edited = `${longText({ 2: "[c=0.5]" }, 8)} And then this was added at the end, which changes the row.`;
  await t.db.query(`UPDATE journals SET content = $2 WHERE id = $1`, [row.id, edited]);
  documentTexts = [];
  const rebuilt = await runCuePassages(env, new Date("2026-12-02T02:00:00Z"));
  assert.equal(rebuilt.rows, 1);
  const after = await passagesOf(row.vectorId);
  assert.deepEqual(after.map((p) => [p.ordinal, p.start_char, p.end_char]), splitPassages(edited).map((p) => [p.ordinal, p.start, p.end]));
  assert.equal(after[0].text_hash, (await t.db.query<{ h: string }>(`SELECT md5(content) AS h FROM journals WHERE id = $1`, [row.id])).rows[0].h);
  assert.equal(documentTexts.length, after.length, "only this row was embedded again");

  // Edited short: no longer a long row, its passages go (no embedding needed).
  await t.db.query(`UPDATE journals SET content = 'Now just a line.' WHERE id = $1`, [row.id]);
  documentCalls = 0;
  const swept = await runCuePassages(env, new Date("2026-12-03T02:00:00Z"));
  assert.equal(swept.swept, 1);
  assert.equal((await passagesOf(row.vectorId)).length, 0);
  assert.equal(documentCalls, 0);

  // Archived or superseded: the same.
  const obs = await remember(longText({}, 6).replace("Sentence", "Obs"));
  const newer = await remember("The newer, shorter fact.");
  await runCuePassages(env, new Date("2026-12-04T02:00:00Z"));
  assert.ok((await passagesOf(obs.vectorId)).length > 0);
  await t.db.query(`UPDATE observations SET archived_at = now() WHERE id = $1`, [obs.id]);
  assert.equal((await runCuePassages(env, new Date("2026-12-05T02:00:00Z"))).swept, 1);
  assert.equal((await passagesOf(obs.vectorId)).length, 0);
  const second = await remember(longText({}, 6).replace("Sentence", "Second"));
  await runCuePassages(env, new Date("2026-12-06T02:00:00Z"));
  await t.db.query(`UPDATE observations SET superseded_by = $2 WHERE id = $1`, [second.id, newer.id]);
  assert.equal((await runCuePassages(env, new Date("2026-12-07T02:00:00Z"))).swept, 1);
  assert.equal((await passagesOf(second.vectorId)).length, 0);
});

test("a row edited while the embedder works is not written with passages of its old text", async () => {
  const row = await journal(longText({}, 8));
  duringEmbed = async () => { await t.db.query(`UPDATE journals SET content = content || ' Changed while the embedder worked on the old words.' WHERE id = $1`, [row.id]); };
  const result = await runCuePassages(env, new Date("2026-12-07T02:00:00Z"));
  assert.equal(result.rows, 0);
  assert.equal(result.skipped, 1);
  assert.equal((await passagesOf(row.vectorId)).length, 0, "nothing of the old text was kept");
  duringEmbed = null;
  assert.equal((await runCuePassages(env, new Date("2026-12-08T02:00:00Z"))).rows, 1, "and it is picked up again with its new text");
});

test("passages are of the row's model only: a passage of another model is rebuilt, and a row whose own vector is of another model waits", async () => {
  const row = await journal(longText({}, 8));
  await runCuePassages(env, new Date("2026-12-01T02:00:00Z"));
  const made = (await passagesOf(row.vectorId)).length;
  await t.db.query(`UPDATE embedding_passages SET embedding_model = 'some/older-model' WHERE embedding_id = $1`, [row.vectorId]);
  const rebuilt = await runCuePassages(env, new Date("2026-12-02T02:00:00Z"));
  assert.equal(rebuilt.rows, 1);
  const now = await passagesOf(row.vectorId);
  assert.equal(now.length, made);
  assert.ok(now.every((p) => p.embedding_model === workersProvider.model), "rebuilt in the current model");

  // A row whose own vector is of another model (the mind moved providers; the backfill has not re-embedded it yet) is left alone.
  await t.db.query(`UPDATE embeddings SET embedding_model = 'some/older-model' WHERE id = $1`, [row.vectorId]);
  const calls = documentCalls;
  const waiting = await runCuePassages(env, new Date("2026-12-03T02:00:00Z"));
  assert.equal(waiting.rows, 0);
  assert.equal(documentCalls, calls, "nothing was embedded for it");
  // And its old passages (now of a model other than the row's vector) are not used by the cue: see the cue tests below.
});

test("a text the embedder refuses leaves that row for another time and the rest are made", async () => {
  const bad = await journal(longText({}, 8).replace("Sentence", "POISONED"));
  const good = await journal(longText({}, 8).replace("Sentence", "Fine"));
  poison = "POISONED";
  const quiet = console.error;
  console.error = () => {};
  let result: Awaited<ReturnType<typeof runCuePassages>>;
  try { result = await runCuePassages(env, new Date("2026-12-01T02:00:00Z"), { batch: 10 }); } finally { console.error = quiet; }
  assert.equal(result.rows, 1);
  assert.equal(result.checked, 1, "the refused row is marked, not left to be picked at every tick");
  assert.equal((await passagesOf(bad.vectorId)).length, 0, "a row is written whole or not at all");
  assert.ok((await passagesOf(good.vectorId)).length > 0);
  poison = null;
  // Marked: the next night does not pick it again...
  documentCalls = 0;
  assert.equal((await runCuePassages(env, new Date("2026-12-02T02:00:00Z"))).rows, 0);
  assert.equal(documentCalls, 0);
  // ...until a week has gone, or its text changes.
  await t.db.query(`UPDATE passage_checked SET checked_at = now() - interval '8 days'`);
  assert.equal((await runCuePassages(env, new Date("2026-12-03T02:00:00Z"))).rows, 1, "it comes round again after a week");
});

test("rows that can never get passages do not starve the real ones: 400 emoji-only long rows and 5 real, on the first night", async () => {
  const emoji = "\u{1F600}\u{1F389} ".repeat(150); // 450 characters, no letter or digit
  for (let i = 0; i < 400; i++) {
    const row = await dbOf(env).one<{ id: number }>(`INSERT INTO journals (entry_date, content, created_at) VALUES ('2026-10-04', $1, now() - interval '5 days') RETURNING id`, [`${emoji}${i}`.replace(/\d/g, "\u{1F600}")]);
    await t.db.query(
      `INSERT INTO embeddings (id, source_type, source_id, embedding, content, embedding_model) VALUES ($1, 'journal', $2, $3::vector, 'x', $4)`,
      [`journal-${row!.id}`, row!.id, `[${axis(5).join(",")}]`, workersProvider.model]);
  }
  const real: string[] = [];
  for (let i = 0; i < 5; i++) real.push((await journal(longText({}, 6).replace("Sentence", `Real${i}`))).vectorId);
  documentTexts = [];
  const night = new Date("2026-12-10T02:00:00Z");
  const first = await runCuePassages(env, night, { perNight: 300, batch: 10 });
  assert.equal(first.rows, 5, "the real rows were made on the first night");
  assert.equal(first.checked, 400, "and the others marked");
  assert.equal(first.tonight, 5, "only rows sent to the embedder count against the cap");
  for (const id of real) assert.ok((await passagesOf(id)).length > 0);
  assert.equal(first.stoppedBy, "done");
  // Marked rows are not picked again, even on another night.
  documentCalls = 0;
  const again = await runCuePassages(env, new Date("2026-12-11T02:00:00Z"));
  assert.equal(again.rows + again.checked, 0);
  assert.equal(documentCalls, 0);
  // An edit to a marked row makes it eligible again.
  const some = (await t.db.query<{ source_id: number }>(`SELECT source_id FROM passage_checked c JOIN embeddings e ON e.id = c.embedding_id LIMIT 1`)).rows[0].source_id;
  await t.db.query(`UPDATE journals SET content = $2 WHERE id = $1`, [some, longText({}, 6).replace("Sentence", "Edited")]);
  assert.equal((await runCuePassages(env, new Date("2026-12-12T02:00:00Z"))).rows, 1);
});

test("a night with nothing waiting is not scanned again until the date changes", async () => {
  await journal(longText({}, 6));
  const night = new Date("2026-12-20T02:00:00Z");
  const a = await runCuePassages(env, night);
  assert.equal(a.rows, 1);
  const b = await runCuePassages(env, new Date("2026-12-20T03:30:00Z"));
  assert.deepEqual([a.idle, b.idle, b.rows], [false, true, 0], "the first run drained the queue and said so; later ticks that date do nothing");
  const seen: string[] = [];
  const spied = { ...env, DB_OVERRIDE: tapDb(dbOf(env), (sql) => { seen.push(sql); }) } as unknown as Env;
  const c = await runCuePassages(spied, new Date("2026-12-20T05:00:00Z"));
  assert.equal(c.idle, true);
  assert.ok(!seen.some((s) => /md5|char_length/.test(s)), "no scan of the rows' text at all");
  const d = await runCuePassages(env, new Date("2026-12-21T02:00:00Z"));
  assert.equal(d.idle, false, "the next date looks again");
});

test("passages are rebuilt when the cutting sizes change, over the following nights", async () => {
  const row = await journal(longText({}, 8));
  const wide = { ...CUE_PASSAGES, windowChars: 300 };
  await runCuePassages(env, new Date("2026-12-22T02:00:00Z"), { sizes: wide });
  const before = await passagesOf(row.vectorId);
  assert.equal((await runCuePassages(env, new Date("2026-12-23T02:00:00Z"), { sizes: wide })).rows, 0, "the same sizes: nothing to do");
  assert.notEqual(passageSizesVersion(wide), passageSizesVersion({ ...wide, windowChars: 200 }));
  assert.notEqual(passageSizesVersion(wide), passageSizesVersion({ ...wide, maxScanChars: 5000 }));
  const narrow = { ...wide, windowChars: 200 };
  const rebuilt = await runCuePassages(env, new Date("2026-12-24T02:00:00Z"), { sizes: narrow });
  assert.equal(rebuilt.rows, 1);
  const after = await passagesOf(row.vectorId);
  assert.ok(after.length > before.length, "narrower windows, more of them");
  const stamp = (await t.db.query<{ v: string }>(`SELECT DISTINCT sizes_version AS v FROM embedding_passages WHERE embedding_id = $1`, [row.vectorId])).rows;
  assert.deepEqual(stamp.map((r) => r.v), [passageSizesVersion(narrow)]);
});

test("the pass uses the same minimum length everywhere: sweep, waiting and the write", async () => {
  const small = { ...CUE_PASSAGES, minChars: 100 };
  const text = "A short entry that has a few sentences. It is not quite a long row. Yet it is over a hundred characters in all, give or take.";
  assert.ok(text.length > 100 && text.length < 300);
  const row = await journal(text);
  const r = await runCuePassages(env, new Date("2026-12-25T02:00:00Z"), { sizes: small });
  assert.equal(r.rows, 1, "eligible at 100 and written at 100");
  assert.ok((await passagesOf(row.vectorId)).length > 0);
  assert.equal(r.swept, 0);
  const swept = await runCuePassages(env, new Date("2026-12-26T02:00:00Z"));
  assert.equal(swept.swept, 1, "at the house's 300 it is not a long row, and its passages go");
});

test("the embedding budget ending is its own stop, not 'embedder down'", async () => {
  await journal(longText({}, 6));
  duringEmbed = async () => { throw new EmbedBudgetExhausted(); };
  const r = await runCuePassages(env, new Date("2026-12-27T02:00:00Z"));
  assert.equal(r.stoppedBy, "budget");
  assert.equal(r.tonight, 0, "the count was not spent");
});

test("a test here that names a night names every night it runs, so the real calendar never decides its outcome", () => {
  // The pass keeps "nothing waiting this night" (passage_run.idle_night). Tests that ran once on the real clock and then on a named
  // night failed on the one day the real night was the named one (#24). So a test either names all its nights or none.
  const source = readFileSync(path.join("tests", "cue-passages.test.ts"), "utf8");
  const named = /runCuePassages\(\w+, (?:new Date\("|night)/;
  const realClock = /runCuePassages\(\w+(?:\)|, new Date\(\))/;
  const mixed = source.split(/\ntest\(/).slice(1)
    .filter((block) => named.test(block) && realClock.test(block))
    .map((block) => block.slice(0, block.indexOf("\n")));
  assert.deepEqual(mixed, []);
});

test("two cues with the same message at once both answer; the one that finds the vector already taken reads its rows as before", async () => {
  const row = await fairJournal();
  await runCuePassages(env);
  forgetAllSeen();
  queryCalls = 0;
  const [a, b] = await Promise.all([cueFor(env, { message: ASK, session: "a" }), cueFor(env, { message: ASK, session: "b" })]);
  assert.ok(["cued", "nothing-passed"].includes(a.reason) && ["cued", "nothing-passed"].includes(b.reason));
  assert.ok([a, b].some((x) => x.lines.some((l) => l.vectorId === row.vectorId)), "at least one had the vector and the passage");
  assert.ok(queryCalls <= 2, `no extra embedder call for the passages (${queryCalls})`);
});

test("passages follow their row's deletion (cascade), and the migration's foreign key says so", async () => {
  const row = await journal(longText({}, 8));
  const other = await journal(longText({}, 8).replace("Sentence", "Other"));
  await runCuePassages(env);
  assert.ok((await passagesOf(row.vectorId)).length > 0);
  await t.db.query(`DELETE FROM embeddings WHERE id = $1`, [row.vectorId]);
  assert.equal((await passagesOf(row.vectorId)).length, 0);
  assert.ok((await passagesOf(other.vectorId)).length > 0, "another row's are untouched");
  // Deleting the memory the way the mind does (its vector goes with it) leaves none behind.
  await t.db.query(`DELETE FROM embeddings WHERE source_type = 'journal' AND source_id = $1`, [other.id]);
  assert.equal(await passageCount(), 0);
});

test("nothing is made on the write path: no writer imports the passages", () => {
  const offenders: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (full.endsWith(".ts") && /cue-passages|shared\/passages|embedding_passages/.test(readFileSync(full, "utf8"))) offenders.push(full.replace(/\\/g, "/"));
    }
  };
  walk("src");
  const allowed = new Set([
    "src/daemon/cue-passages.ts", "src/daemon/stages/meaning.ts", "src/shared/passages.ts", "src/shared/passage-hits.ts", "src/shared/cue.ts",
    "src/shared/cue-defaults.ts", "src/daemon/night-log.ts", "src/http/handlers/cue.ts",
  ]);
  assert.deepEqual(offenders.filter((f) => !allowed.has(f)), [], "only the night pass, the cue and their settings name the passages");
  for (const writer of ["src/memory/journals.ts", "src/memory/observations.ts", "src/shared/observation-vector.ts", "src/vectors.ts"]) {
    assert.ok(!/passage/i.test(readFileSync(writer, "utf8")), `${writer} knows nothing of passages`);
  }
});

// ---------------------------------------------------------------------------
// The cue
// ---------------------------------------------------------------------------

/** A long journal whose own vector is at 0.35 from the question and whose seventh sentence is at 0.72. */
async function fairJournal(): Promise<{ vectorId: string; id: number; text: string }> {
  const text = longText({ 1: "[c=0.35]", 7: "[c=0.72]" });
  return { ...(await journal(text)), text };
}

test("a long row whose best window clears a bar speaks once its passages are made, and not before", async () => {
  const row = await fairJournal();
  const before = await dry();
  const was = before.candidates.find((c) => c.id === row.vectorId)!;
  assert.equal(was.verdict, "silent", "by its whole row it is under the bars");
  assert.ok(Math.abs(was.cosine! - 0.35) < 1e-3);
  assert.equal(was.passage_cosine, null);
  assert.equal(was.decided_by, "row");
  assert.deepEqual(before.would_show, []);
  assert.equal((await cueFor(env, { message: ASK, session: "s1" })).lines.length, 0);

  const result = await runCuePassages(env);
  assert.equal(result.rows, 1);
  forgetAllSeen();
  documentCalls = 0;
  queryCalls = 0;

  const after = await dry();
  const c = after.candidates.find((x) => x.id === row.vectorId)!;
  assert.equal(c.verdict, "line");
  assert.equal(c.reason, "cosine-strong");
  assert.deepEqual(after.would_show, [row.vectorId]);
  assert.ok(Math.abs(c.cosine! - 0.35) < 1e-3, "the row's own cosine is shown as it was");
  assert.ok(Math.abs(c.passage_cosine! - 0.72) < 1e-3, "the best window's cosine");
  assert.ok(Math.abs(c.score! - 0.72) < 1e-3, "the bars read the better of the two");
  assert.equal(c.decided_by, "passage");
  assert.ok(c.passage!.compared >= 4);
  const chosen = row.text.slice(c.passage!.start, c.passage!.end);
  assert.ok(chosen.includes("[c=0.72]"), "and it names which passage, by where it lies in the row's text");
  assert.equal(c.passage!.ordinal, splitPassages(row.text).findIndex((p) => p.start === c.passage!.start && p.end === c.passage!.end));
  assert.deepEqual(after.passages, { on: true, with_passages: 1 });
  assert.equal(queryCalls, 1, "the message was embedded once, as before; the passages cost the embedder nothing");
  assert.equal(documentCalls, 0);

  // The live cue speaks, and shows the row.
  forgetAllSeen();
  const live = await cueFor(env, { message: ASK, session: "s2" });
  assert.equal(live.reason, "cued");
  assert.deepEqual(live.lines.map((l) => l.vectorId), [row.vectorId]);
});

test("passages: false is the cue as it was, to compare", async () => {
  const row = await fairJournal();
  await runCuePassages(env);
  const withOut = await dry({ passages: false });
  const c = withOut.candidates.find((x) => x.id === row.vectorId)!;
  assert.equal(c.verdict, "silent");
  assert.equal(c.passage_cosine, null);
  assert.equal(c.passage, null);
  assert.equal(c.decided_by, "row");
  assert.ok(Math.abs(c.score! - 0.35) < 1e-3);
  assert.deepEqual(withOut.passages, { on: false, with_passages: 0 });
  assert.deepEqual(withOut.would_show, []);
  const bad = await post({ message: ASK, dry: true, passages: "no" });
  assert.equal(bad.status, 400);
  // A live cue ignores the option: with passages on for the house, they are on.
  const live = await post({ message: ASK, session: "x", passages: false });
  assert.equal(((await live.json()) as { lines: unknown[] }).lines.length, 1);
});

test("a row with no passages behaves exactly as it did: short rows, and long rows the night has not reached", async () => {
  await remember("Mara kept the green tin of buttons [c=0.90]");
  await remember("Mara mentioned the kettle once, a long time ago [c=0.50]");
  const long = await journal(longText({ 1: "[c=0.34]" }));
  const plain = await dry({ passages: false });
  const withReader = await dry();
  assert.deepEqual(withReader.passages, { on: true, with_passages: 0 });
  const strip = (b: DryBody): unknown => b.candidates.map(({ passage_cosine, passage, ...rest }) => ({ ...rest, extra: [passage_cosine, passage] }));
  assert.deepEqual(strip(withReader), strip(plain), "the same candidates, scores, verdicts and reasons");
  assert.deepEqual(withReader.would_show, plain.would_show);
  assert.ok(withReader.candidates.some((c) => c.id === long.vectorId));
  for (const c of withReader.candidates) {
    assert.equal(c.passage_cosine, null);
    assert.equal(c.passage, null);
    assert.equal(c.decided_by, "row");
    assert.equal(c.score, c.cosine);
  }
});

test("the hub weighing and the lowers-only rule apply to the passage's score as they did to the row's", async () => {
  const row = await fairJournal();
  await runCuePassages(env);
  // A common row: its hub is well above the median, so the weighed number is under the strong bar.
  await t.db.query(`INSERT INTO embedding_hubs (embedding_id, hub, neighbours) VALUES ($1, 0.6, 10)`, [row.vectorId]);
  await t.db.query(`INSERT INTO hub_run (id, median, hubs, computed_at) VALUES (1, 0.3, 1, now())`);
  const generic = await dry();
  const g = generic.candidates.find((x) => x.id === row.vectorId)!;
  assert.ok(Math.abs(g.score! - 0.72) < 1e-3);
  assert.ok(Math.abs(g.adjusted! - (0.72 - 1.0 * (0.6 - 0.3))) < 1e-3, "adjusted = score - lambda * (hub - median)");
  assert.equal(g.verdict, "silent");
  assert.equal(g.reason, "below-bars-adjusted");
  // At the median it is not lowered and speaks; with hub: false the number is the score itself.
  await t.db.query(`UPDATE embedding_hubs SET hub = 0.3`);
  assert.equal((await dry()).candidates.find((x) => x.id === row.vectorId)!.verdict, "line");
  // A specific row (hub under the median) is not lifted over a bar its score did not reach (lowers-only), whichever decided the score.
  await t.db.query(`UPDATE embedding_hubs SET hub = 0.1`);
  const specific = (await dry()).candidates.find((x) => x.id === row.vectorId)!;
  assert.ok(specific.adjusted! > specific.score!);
  assert.equal(specific.verdict, "line");
  assert.equal((await dry({ lowers_only: false })).candidates.find((x) => x.id === row.vectorId)!.verdict, "line");
});

test("passages that no longer describe the row are ignored at once: an edit, and a model other than the row's or the message's", async () => {
  const row = await fairJournal();
  await runCuePassages(env, new Date("2026-12-08T02:00:00Z"));
  assert.equal((await dry()).candidates.find((c) => c.id === row.vectorId)!.decided_by, "passage");

  // Another model's passages: ignored.
  await t.db.query(`UPDATE embedding_passages SET embedding_model = 'some/older-model' WHERE embedding_id = $1`, [row.vectorId]);
  let c = (await dry()).candidates.find((x) => x.id === row.vectorId)!;
  assert.equal(c.passage_cosine, null);
  assert.equal(c.verdict, "silent");
  await t.db.query(`UPDATE embedding_passages SET embedding_model = $2 WHERE embedding_id = $1`, [row.vectorId, workersProvider.model]);
  assert.equal((await dry()).candidates.find((x) => x.id === row.vectorId)!.decided_by, "passage");

  // The row's own vector of another model: its passages are not compared with the message either.
  await t.db.query(`UPDATE embeddings SET embedding_model = 'some/older-model' WHERE id = $1`, [row.vectorId]);
  const gone = await dry();
  assert.ok(!gone.candidates.some((x) => x.id === row.vectorId), "(and the search itself no longer returns a row of another space)");
  await t.db.query(`UPDATE embeddings SET embedding_model = $2 WHERE id = $1`, [row.vectorId, workersProvider.model]);

  // An edit: the text is not the one the passages were cut from.
  await t.db.query(`UPDATE journals SET content = content || ' An edit since the night.' WHERE id = $1`, [row.id]);
  c = (await dry()).candidates.find((x) => x.id === row.vectorId)!;
  assert.equal(c.passage_cosine, null, "the old passages are not read against the new text");
  assert.equal(c.decided_by, "row");
  // The next night rebuilds them.
  await runCuePassages(env, new Date("2026-12-09T02:00:00Z"));
  const rebuilt = (await dry()).candidates.find((x) => x.id === row.vectorId)!;
  assert.equal(rebuilt.decided_by, "passage", "and the rebuilt ones, of the new text, are read again");
  assert.ok(row.text.length < (await t.db.query<{ c: string }>(`SELECT content AS c FROM journals WHERE id = $1`, [row.id])).rows[0].c.length);
});

test("with external_embedding off the cue is words-only and reads no passage, and nothing is embedded", async () => {
  const row = await fairJournal();
  await runCuePassages(env);
  await setting("external_embedding", false);
  queryCalls = 0; documentCalls = 0;
  const body = await dry();
  assert.deepEqual(body.passages, { on: false, with_passages: 0 });
  assert.ok(body.candidates.every((c) => c.passage_cosine === null && c.cosine === null));
  assert.equal(queryCalls + documentCalls, 0, "no text left the box");
  assert.equal((await cueFor(env, { message: ASK, session: "off" })).lines.length, 0);
  assert.ok(row.vectorId);
});

test("a cue that cannot read the passages table answers as it did before, and a cue writes nothing but its count", async () => {
  const row = await fairJournal();
  await runCuePassages(env);
  const snapshot = async (): Promise<string> => {
    const tables = (await t.db.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name <> 'cue_days' ORDER BY table_name`)).rows.map((r) => r.table_name);
    const out: string[] = [];
    for (const name of tables) out.push(`${name}\n${(await t.db.query<{ r: string }>(`SELECT t::text AS r FROM "${name}" t ORDER BY 1`)).rows.map((r) => r.r).join("\n")}`);
    return out.join("\n--\n");
  };
  const was = await snapshot();
  assert.equal((await cueFor(env, { message: ASK, session: "w" })).lines.length, 1);
  await dry();
  await cueTalliesSettled();
  assert.equal(await snapshot(), was, "no table but the daily count changed");

  const down = readFileSync("migrations/postgres/down/0010.down.sql", "utf8");
  const up = readFileSync("migrations/postgres/0010_cue_passages.sql", "utf8");
  await t.db.exec(down);
  const quiet = console.error;
  console.error = () => {};
  try {
    forgetAllSeen();
    const body = await dry();
    assert.equal(body.candidates.find((c) => c.id === row.vectorId)!.verdict, "silent", "read by its own vector, as before");
    assert.equal((await cueFor(env, { message: ASK, session: "gone" })).reason, "nothing-passed");
  } finally {
    console.error = quiet;
    await t.db.exec(up);
    await t.db.exec(`INSERT INTO schema_migrations (version, checksum) VALUES ('0010', 'test') ON CONFLICT DO NOTHING`);
  }
});

// ---------------------------------------------------------------------------
// The migration
// ---------------------------------------------------------------------------

test("migration 0010: up, down, then up again", async () => {
  const present = async (): Promise<string[]> => (await t.db.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables WHERE table_name IN ('embedding_passages', 'passage_checked', 'passage_run') ORDER BY 1`)).rows.map((r) => r.table_name);
  const down = readFileSync("migrations/postgres/down/0010.down.sql", "utf8");
  const up = readFileSync("migrations/postgres/0010_cue_passages.sql", "utf8");
  assert.deepEqual(await present(), ["embedding_passages", "passage_checked", "passage_run"]);
  const fk = await t.db.query<{ confdeltype: string }>(
    `SELECT confdeltype FROM pg_constraint WHERE conrelid = 'embedding_passages'::regclass AND contype = 'f'`);
  assert.deepEqual(fk.rows.map((r) => r.confdeltype), ["c"], "the foreign key to the parent embedding cascades");
  try {
    await t.db.exec(down);
    assert.deepEqual(await present(), [], "down takes both tables back");
    assert.equal((await t.db.query(`SELECT 1 FROM schema_migrations WHERE version = '0010'`)).rows.length, 0);
    await t.db.exec(down); // safe to run twice
    await t.db.exec(up);
    assert.deepEqual(await present(), ["embedding_passages", "passage_checked", "passage_run"], "and up again puts them back");
    await t.db.exec(down);
    await t.db.exec(up);
  } finally {
    if ((await present()).length < 2) await t.db.exec(up);
    await t.db.exec(`INSERT INTO schema_migrations (version, checksum) VALUES ('0010', 'test') ON CONFLICT DO NOTHING`);
  }
});

// ---------------------------------------------------------------------------
// The house default: passages off (CUE_PASSAGES_ON = false)
// ---------------------------------------------------------------------------

test("the house default is passages off", () => {
  assert.equal(CUE_PASSAGES_ON, false);
  const put = setCuePassagesOnForTests(undefined);
  try {
    assert.equal(cuePassagesOn(), false, "with no seam the house value stands");
    setCuePassagesOnForTests(true);
    assert.equal(cuePassagesOn(), true, "and the seam can turn it on");
  } finally { put(); setCuePassagesOnForTests(true); }
});

test("by default the live cue scores a row by its own cosine, even when passages exist, and takes no vector for them", async () => {
  const row = await fairJournal();
  await runCuePassages(env);
  assert.ok(await passageCount() > 0, "passages exist (made by the machinery, on)");
  setCuePassagesOnForTests(undefined);
  forgetAllSeen();
  const live = await cueFor(env, { message: ASK, session: "default" });
  assert.equal(live.lines.length, 0, "the row's own cosine (0.35) is under the bars; its good passage is not read");
  assert.notEqual(live.reason, "cued");
  // And the dry run, left to the default, says the same.
  const body = await dry({ passages: false });
  assert.deepEqual(body.passages, { on: false, with_passages: 0 });
  assert.ok(Math.abs(body.candidates.find((c) => c.id === row.vectorId)!.score! - 0.35) < 1e-3);
});

test("by default the dry run reports passages.on false, and passages: true reads the ones that exist", async () => {
  const row = await fairJournal();
  await runCuePassages(env);
  setCuePassagesOnForTests(undefined);
  forgetAllSeen();
  for (const extra of [{}, { passages: false }]) {
    const off = await dry(extra);
    assert.deepEqual(off.passages, { on: false, with_passages: 0 }, JSON.stringify(extra));
    const c = off.candidates.find((x) => x.id === row.vectorId)!;
    assert.equal(c.passage_cosine, null);
    assert.equal(c.decided_by, "row");
    assert.equal(c.verdict, "silent");
    assert.ok(Math.abs(c.score! - c.cosine!) < 1e-9, "scored by the row's own cosine");
  }
  const on = await dry({ passages: true });
  assert.deepEqual(on.passages, { on: true, with_passages: 1 });
  const c = on.candidates.find((x) => x.id === row.vectorId)!;
  assert.equal(c.decided_by, "passage");
  assert.ok(Math.abs(c.passage_cosine! - 0.72) < 1e-3);
  assert.equal(c.verdict, "line");
  assert.deepEqual(on.would_show, [row.vectorId]);
});
