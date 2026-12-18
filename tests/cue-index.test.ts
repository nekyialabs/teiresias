// The cue's index (docs/cue.md, "The index"; src/daemon/cue-index.ts, src/shared/cue-index.ts): a map of what a mind keeps, made at night
// behind the `cue_index` switch, shown at landing, and its topics' words added to the name hint's tripwires. With the switch off nothing
// of it runs, shows or changes. A PGlite database with the real migrations; memories, things and words are invented.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test, { after, before, beforeEach } from "node:test";

import { dbOf } from "../src/db";
import { appHandlers, fetchWith } from "../src/index";
import { indexTermsOf, mergeSameLabel, runCueIndex, topicCount, tripWords, type MadeTopic } from "../src/daemon/cue-index";
import { termsOf } from "../src/daemon/meaning-labels";
import { cueFor, forgetCueCounts } from "../src/shared/cue";
import { cueTalliesSettled } from "../src/shared/cue-days";
import {
  CUE_INDEX_LANDING_CHARS, CUE_INDEX_MIN_MEMORIES, CUE_INDEX_THINGS_SHOWN, CUE_INDEX_TOPICS_MAX, CUE_INDEX_TRIP_WORDS,
} from "../src/shared/cue-defaults";
import { hintFor, hintLogsSettled, hintText } from "../src/shared/cue-hint";
import {
  clearCueIndex, dropTopicsTouching, indexText, isNameWord, messageForms, nameWordsOf, readCueIndex, topicHoldsName, topicKey, topicsIn,
  type CueIndex, type IndexTopic,
} from "../src/shared/cue-index";
import { commonEnglish } from "../src/shared/common-english";
import { handleMindDelete } from "../src/tools/mind/delete";
import { forgetAllSeen } from "../src/shared/cue-seen";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { previewOrient } from "../src/tools/ritual/orient";
import { CUE_HINT_HEADER, CUE_HINT_INDEX_HEADER, INDEX_HEADING } from "../src/voice/cue";
import type { Env } from "../src/types";
import { startTestDb, type TestDb } from "./helpers/test-db";

const KEY = "cue-index-key";
let t: TestDb;
let env: Env;

before(async () => {
  t = await startTestDb();
  env = { ...t.env, MIND_API_KEY: KEY, MIND_TIMEZONE: "Europe/London" } as unknown as Env;
});
after(async () => { await t.stop(); });

beforeEach(async () => {
  forgetAllSeen();
  forgetCueCounts();
  await cueTalliesSettled();
  await hintLogsSettled();
  await t.db.exec(`DELETE FROM cue_index_topics; DELETE FROM cue_index_things; DELETE FROM cue_index_run; DELETE FROM cue_hint_shown; DELETE FROM cue_days;
    DELETE FROM embeddings; DELETE FROM mind_self; DELETE FROM memory_entities; DELETE FROM entity_aliases; DELETE FROM observations; DELETE FROM journals;
    DELETE FROM entities; DELETE FROM mind_settings WHERE key IN ('cue', 'cue_mode', 'cue_index', 'cue_hint_always_here', 'links')`);
});

async function setting(key: string, value: unknown): Promise<void> {
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, JSON.stringify(value)]);
}

// ---------------------------------------------------------------------------
// An invented mind in three topics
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

/** A topic's direction plus a little of the memory's own. */
function vectorFor(topic: string, text: string): number[] {
  const base = hashUnit(`topic:${topic}`);
  const own = hashUnit(text);
  const v = base.map((x, i) => x + 0.4 * own[i]);
  const norm = Math.hypot(...v);
  return v.map((x) => x / norm);
}

const TOPICS: Record<string, { thing: string; type: string; words: string[] }> = {
  kiln: { thing: "Brackwater", type: "place", words: ["kiln", "glaze", "crackle", "porcelain", "slip"] },
  harbour: { thing: "Tollin", type: "person", words: ["dinghy", "mooring", "gulls", "outboard", "slipway"] },
  orchard: { thing: "Quarrow", type: "project", words: ["quince", "pruning", "grafting", "rootstock", "cider"] },
};
const FILLER = ["morning", "evening", "again", "quietly", "slowly", "later"];
const id: Record<string, number> = {};

async function thing(name: string, type: string): Promise<number> {
  return (await dbOf(env).one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`, [name, type]))!.id;
}

async function embed(kind: "observation" | "journal", rowId: number, vid: string, topic: string, text: string): Promise<void> {
  await dbOf(env).exec(
    `INSERT INTO embeddings (id, source_type, source_id, embedding, content, embedding_model) VALUES ($1, $2, $3, $4::vector, $5, $6)`,
    [vid, kind, rowId, `[${vectorFor(topic, text).join(",")}]`, text, WORKERS_EMBEDDING_MODEL]);
}

/**
 * Per topic: `obs` observations filed on its thing and `jour` journals, each naming two of its words and some filler, on days from
 * 2026-03-0X to 2026-11-1X. Plus, if asked, the rows that must never count: an archived observation, a reflection, a derived row.
 */
async function seedMind(options: { obs?: number; jour?: number; strays?: boolean; self?: boolean; names?: boolean } = {}): Promise<void> {
  const { obs = 12, jour = 6, strays = true, self = true, names = false } = options;
  for (const def of Object.values(TOPICS)) id[def.thing] = await thing(def.thing, def.type);
  id.Self = await thing("Ilvane", "self");
  if (self) await dbOf(env).exec(`INSERT INTO mind_self (entity_id, anchored_by) VALUES ($1, 'test')`, [id.Self]);
  for (const [topic, def] of Object.entries(TOPICS)) {
    for (let i = 0; i < obs + jour; i++) {
      const w = def.words;
      const text = `I worked the ${w[i % w.length]} and the ${w[(i + 1) % w.length]} ${FILLER[i % FILLER.length]}, as before (${i}).` +
        (names ? ` ${i % 2 ? def.thing : def.thing.toLowerCase()} was there.` : "");
      const month = 3 + (i % 9);
      const at = `2026-${String(month).padStart(2, "0")}-1${i % 9}T10:00:00Z`;
      if (i < obs) {
        const row = (await dbOf(env).one<{ id: number }>(
          `INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1, $2, 'medium', $3) RETURNING id`, [id[def.thing], text, at]))!.id;
        await embed("observation", row, `obs-${id[def.thing]}-${row}`, topic, text);
      } else {
        const row = (await dbOf(env).one<{ id: number }>(`INSERT INTO journals (content, created_at) VALUES ($1, $2) RETURNING id`, [text, at]))!.id;
        await embed("journal", row, `journal-${row}`, topic, text);
      }
    }
  }
  // Two on the self, which is never among the busiest things.
  for (let i = 0; i < 40; i++) await dbOf(env).exec(`INSERT INTO observations (entity_id, content, weight) VALUES ($1, 'a note on myself, unembedded', 'light')`, [id.Self]);
  if (strays) {
    const archived = (await dbOf(env).one<{ id: number }>(
      `INSERT INTO observations (entity_id, content, weight, archived_at) VALUES ($1, 'kiln glaze archived', 'medium', NOW()) RETURNING id`, [id.Brackwater]))!.id;
    await embed("observation", archived, `obs-${id.Brackwater}-${archived}`, "kiln", "kiln glaze archived");
    const reflection = (await dbOf(env).one<{ id: number }>(`INSERT INTO journals (content, journal_type) VALUES ('a reflection on the kiln glaze', 'reflection') RETURNING id`))!.id;
    await embed("journal", reflection, `journal-${reflection}`, "kiln", "a reflection on the kiln glaze");
    const derived = (await dbOf(env).one<{ id: number }>(
      `INSERT INTO observations (entity_id, content, weight, known_as) VALUES ($1, 'derived dinghy mooring', 'medium', 'derived') RETURNING id`, [id.Tollin]))!.id;
    await embed("observation", derived, `obs-${id.Tollin}-${derived}`, "harbour", "derived dinghy mooring");
  }
}

const NIGHT = new Date("2026-11-30T23:00:00Z");

// ---------------------------------------------------------------------------
// Pure parts
// ---------------------------------------------------------------------------

test("topicCount: none under the minimum, about one per hundred, within the bounds and never more than a fifth of the memories", () => {
  assert.equal(topicCount(CUE_INDEX_MIN_MEMORIES - 1), 0);
  assert.equal(topicCount(CUE_INDEX_MIN_MEMORIES), 3);
  assert.equal(topicCount(54), 3);
  assert.equal(topicCount(4_112), 40);
  assert.equal(topicCount(1_800), 18);
  assert.equal(topicCount(100_000), CUE_INDEX_TOPICS_MAX);
});

test("tripWords: distinctive words of the topic, never a thing's name, never short, never one memory's alone, plurals once", () => {
  const terms = [
    termsOf("Brackwater", "kiln glaze crackle and the kilns"),
    termsOf("Brackwater", "kiln glaze porcelain"),
    termsOf(null, "kiln crackle slip"),
    termsOf(null, "the dinghy at the mooring and the kiln"),
    termsOf(null, "dinghy mooring gulls"),
    termsOf(null, "dinghy mooring outboard"),
  ];
  const words = tripWords(terms, [0, 0, 0, 1, 1, 1], 2);
  assert.ok(words[0].includes("glaze") && words[0].includes("crackle"), "held by two or more of the topic's memories");
  assert.ok(words[0].includes("kiln"), "kiln: in three of its three, and once elsewhere (purity 3/4)");
  assert.ok(!words[0].includes("brackwater"), "a thing's name is the scanner's, not a trip word");
  assert.ok(!words[0].includes("porcelain") && !words[0].includes("slip"), "held by one memory alone: no word of one memory");
  assert.ok(!words[0].includes("kilns"), "a plural of a word taken is not taken again");
  assert.deepEqual(words[1].slice(0, 2).sort(), ["dinghy", "mooring"]);
  assert.ok(!words[1].includes("kiln"), "used more by another topic: not this one's");
  for (const w of words.flat()) assert.ok(w.length >= 4, w);
  assert.ok(words.every((ws) => ws.length <= CUE_INDEX_TRIP_WORDS));
});

test("messageForms: the words as the topics took them, with and without a plural ending", () => {
  const forms = messageForms("The Kilns’ glaze, Boxes and the potter's wheel");
  for (const w of ["kilns", "kiln", "glaze", "glazes", "boxes", "box", "potter", "wheel"]) assert.ok(forms.has(w), w);
});

const topic = (n: number, label: string, words: string[], memories = 10): IndexTopic =>
  ({ id: n, label, words, memories, journals: 2, firstDay: "2026-03-01", lastDay: "2026-11-12" });

test("topicsIn: two of a topic's words, one not common English; most shared first", () => {
  const common = new Set(["garden", "house", "morning", "glaze"]);
  const topics = [topic(1, "garden, house", ["garden", "house", "morning"], 50), topic(2, "kiln, glaze", ["kiln", "glaze", "crackle"], 12), topic(3, "quince", ["quince", "pruning"], 9)];
  assert.deepEqual(topicsIn("the garden and the house this morning", topics, common).map((x) => x.topic.id), [], "every shared word common: no trip");
  assert.deepEqual(topicsIn("the garden and the house this morning", topics, common, { needsUncommon: false }).map((x) => x.topic.id), [1]);
  assert.deepEqual(topicsIn("the kiln", topics, common), [], "one word is not enough");
  const both = topicsIn("the kilns cracked the glaze, a crackle; pruning the quince after", topics, common);
  assert.deepEqual(both.map((x) => x.topic.id), [2, 3], "three shared before two");
  assert.deepEqual(both[0].shared, ["kiln", "glaze", "crackle"]);
});

test("indexText: things then topics, the always-here left out, the smallest topics cut for room, and nothing when empty", () => {
  const big: CueIndex = {
    computedAt: null, night: "2026-12-01", madeOn: "2026-11-30", memories: 4000, live: 4112,
    topics: Array.from({ length: 40 }, (_, i) => topic(i + 1, `word${i}, other${i}, third${i}`, [], 400 - i * 5)),
    things: Array.from({ length: 20 }, (_, i) => ({ id: i + 1, name: `Thing ${i + 1}`, type: "place", kept: 100 - i, lastDay: "2026-11-30" })),
  };
  const shown = indexText(big, (th) => th.id === 1);
  assert.ok(shown.text.startsWith(INDEX_HEADING));
  assert.ok(shown.text.length <= CUE_INDEX_LANDING_CHARS);
  assert.equal(shown.things.length, CUE_INDEX_THINGS_SHOWN);
  assert.ok(!shown.things.some((th) => th.id === 1), "on the always-here list");
  assert.ok(shown.text.includes("4,112 live memories"));
  assert.equal(shown.topics.length + shown.topicsLeftOut, 40);
  assert.deepEqual(shown.topics.map((x) => x.id), shown.topics.map((_, i) => i + 1), "the largest kept, in order");
  assert.equal(indexText({ ...big, topics: [], things: [] }).text, "");
});

test("nameWordsOf: a one-word name is its word, a longer name its uncommon words; the night leaves a common one-word name to the topics", () => {
  const common = commonEnglish();
  const night = nameWordsOf(["Orrin", "Hollowfield House", "Rose", "Mary-Ann's"], common, false);
  assert.ok(night.has("orrin") && night.has("hollowfield") && night.has("mary-ann"));
  assert.ok(!night.has("house"), "a common word of a longer name is not a name word");
  assert.ok(!night.has("rose"), "a common one-word name: the scanner does not find it either, so the night leaves the word to the topics");
  assert.ok(nameWordsOf(["Rose"], common, true).has("rose"), "on the always-here list it counts, whatever it is");
  assert.ok(isNameWord("Orrins", night) && isNameWord("orrin's", night) && !isNameWord("harbour", night));
  assert.equal(topicHoldsName({ label: "kiln, orrin, glaze", words: [] }, night), true, "in the label");
  assert.equal(topicHoldsName({ label: "kiln, glaze", words: ["hollowfield"] }, night), true, "in the trip words");
  assert.equal(topicHoldsName({ label: "kiln, glaze", words: ["crackle"] }, night), false);
});

test("indexTermsOf: a memory's words and never a name: no thing's term, and no word that is a thing's name", () => {
  const names = nameWordsOf(["Brackwater"], commonEnglish(), false);
  const terms = indexTermsOf("Brackwater's kiln, and brackwater again with the glaze", names);
  assert.ok(terms.includes("w:kiln") && terms.includes("w:glaze"));
  assert.ok(!terms.some((x) => x.startsWith("e:")), "no thing's term");
  assert.ok(!terms.includes("w:brackwater"), "a name written in the text is not a word of the topic");
});

test("mergeSameLabel: two topics with one label are one, their counts added, their days spanned (a missing day never 1970), their words once", () => {
  const made = (label: string, words: string[], memories: number, first: string | null, last: string | null): MadeTopic => ({
    label, words, memories, journals: 1, first: first ? new Date(first) : null, last: last ? new Date(last) : null,
  });
  const merged = mergeSameLabel([
    made("kiln, glaze", ["kiln", "glaze"], 10, "2026-03-01T00:00:00Z", "2026-05-01T00:00:00Z"),
    made("dinghy, mooring", ["dinghy"], 8, null, null),
    made("kiln, glaze", ["kilns", "crackle"], 20, null, "2026-09-01T00:00:00Z"),
  ]);
  assert.equal(merged.length, 2);
  assert.deepEqual([merged[0].label, merged[0].memories, merged[0].journals], ["kiln, glaze", 30, 2]);
  assert.deepEqual(merged[0].words, ["kilns", "crackle", "glaze"], "the larger's first, a plural of a word taken not taken again");
  assert.equal(merged[0].first!.toISOString(), "2026-03-01T00:00:00.000Z", "the day one of them has, not 1970");
  assert.equal(merged[0].last!.toISOString(), "2026-09-01T00:00:00.000Z");
  assert.deepEqual([merged[1].first, merged[1].last], [null, null], "no day at all stays none");
});

// ---------------------------------------------------------------------------
// The night pass
// ---------------------------------------------------------------------------

test("the night makes topics from live observations and journals, labelled by their own words, and the busiest things", async () => {
  await seedMind();
  const r = await runCueIndex(env, NIGHT);
  assert.equal(r.ran, true);
  assert.equal(r.memories, 54, "18 a topic, embedded and live: never the archived row, the reflection or the derived row");
  assert.equal(r.live, 54 + 40, "every live memory, embedded or not (the self's notes have no vector)");
  assert.equal(r.topics, 3);
  assert.equal(r.model, WORKERS_EMBEDDING_MODEL);

  const index = (await readCueIndex(env))!;
  assert.equal(index.night, "2026-12-01", "keyed as a dream is: 23:00 is the next date's night");
  assert.equal(index.madeOn, "2026-11-30", "and the day it was made, in the mind's own zone");
  assert.equal(index.topics.reduce((s, x) => s + x.memories, 0), 54);
  assert.equal(index.topics.reduce((s, x) => s + x.journals, 0), 18);
  for (const def of Object.values(TOPICS)) {
    const found = index.topics.find((x) => def.words.some((w) => x.label.includes(w)));
    assert.ok(found, `a topic labelled by ${def.words.join("/")}`);
    assert.equal(found!.memories, 18);
    assert.ok(found!.words.length >= 2 && found!.words.every((w) => def.words.includes(w)), `its trip words are its own: ${found!.words}`);
    assert.equal(found!.firstDay, "2026-03-10");
    assert.equal(found!.lastDay, "2026-11-18");
  }
  assert.deepEqual(index.things.map((x) => x.name).sort(), ["Brackwater", "Quarrow", "Tollin"], "the self is never among them");
  assert.ok(index.things.every((x) => x.kept === 12));
});

test("a thing's name written in the memories is never a topic's label or trip word (Ghost's review of #22, items 1 and 2)", async () => {
  await seedMind({ strays: false, names: true });
  await runCueIndex(env, NIGHT);
  const index = (await readCueIndex(env))!;
  assert.equal(index.topics.length, 3);
  for (const topic of index.topics) {
    for (const name of ["brackwater", "tollin", "quarrow"]) {
      assert.ok(!topic.label.toLowerCase().includes(name), `label ${topic.label}`);
      assert.ok(!topic.words.includes(name), `trip words ${topic.words}`);
    }
  }
});

test("once a night: a second run the same night is skipped, force makes it again, the next night makes it again", async () => {
  await seedMind({ strays: false });
  assert.equal((await runCueIndex(env, NIGHT)).ran, true);
  const again = await runCueIndex(env, new Date(NIGHT.getTime() + 3_600_000));
  assert.equal(again.ran, false);
  assert.equal(again.skipped, "tonight");
  assert.equal(again.topics, 3, "and says what is stored");
  assert.equal((await runCueIndex(env, NIGHT, { force: true })).ran, true);
  assert.equal((await runCueIndex(env, new Date(NIGHT.getTime() + 24 * 3_600_000))).ran, true);
});

test("the cap reads the newest memories only and counts the rest; too few memories make no topics but still list things", async () => {
  await seedMind({ strays: false });
  const capped = await runCueIndex(env, NIGHT, { cap: 30 });
  assert.equal(capped.memories, 30);
  assert.equal(capped.overCap, 24);
  await t.db.exec(`DELETE FROM embeddings`);
  const bare = await runCueIndex(env, NIGHT, { force: true });
  assert.equal(bare.memories, 0);
  assert.equal(bare.topics, 0);
  assert.equal(bare.things, 3);
  assert.equal((await readCueIndex(env))!.topics.length, 0, "last night's topics are gone");
});

test("the night writes only the index's three tables, and a deleted thing takes its row with it", async () => {
  await seedMind({ strays: false });
  const counts = async (): Promise<Record<string, number>> => {
    const out: Record<string, number> = {};
    for (const table of ["observations", "journals", "entities", "embeddings", "memory_entities", "mind_settings", "cue_days", "cue_hint_shown"]) {
      out[table] = Number((await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n);
    }
    return out;
  };
  const before = await counts();
  await runCueIndex(env, NIGHT);
  assert.deepEqual(await counts(), before);
  await t.db.query(`DELETE FROM observations WHERE entity_id = $1`, [id.Quarrow]);
  await t.db.query(`DELETE FROM entities WHERE id = $1`, [id.Quarrow]);
  assert.ok(!(await readCueIndex(env))!.things.some((x) => x.name === "Quarrow"));
});

// ---------------------------------------------------------------------------
// The landing
// ---------------------------------------------------------------------------

test("the landing shows 'What you keep' only with cue_index on and an index made; the always-here list is honoured", async () => {
  await seedMind({ strays: false });
  await runCueIndex(env, NIGHT);
  const off = await previewOrient(env);
  assert.ok(!off.text.includes(INDEX_HEADING), "off: no block");
  assert.ok(!off.sections.some((s) => s.key === "index"));

  await setting("cue_index", true);
  const on = await previewOrient(env);
  assert.ok(on.text.includes(INDEX_HEADING), "on: the block");
  assert.ok(on.text.includes("made at night on 2026-11-30: 94 live memories"));
  assert.match(on.text, /Things you keep most on: .*Brackwater \(place\) 12/);
  assert.match(on.text, /Topics, largest first:\n· [^\n]+: 18 memories \(6 journals\), 2026-03-10 to 2026-11-18\n/);
  assert.ok(!on.text.includes("Ilvane"), "never the self");
  const section = on.sections.find((s) => s.key === "index");
  assert.ok(section);
  assert.equal(section!.shown, 3);
  assert.ok(on.text.indexOf(INDEX_HEADING) < on.text.indexOf("**Land here first.**"), "before the closing line");

  await setting("cue_hint_always_here", ["Brackwater"]);
  assert.ok(!(await previewOrient(env)).text.includes("Brackwater (place)"));

  await t.db.exec(`DELETE FROM cue_index_run`);
  assert.ok(!(await previewOrient(env)).text.includes(INDEX_HEADING), "on but never made: no block");
});

// ---------------------------------------------------------------------------
// The hint's tripwires
// ---------------------------------------------------------------------------

function post(body: unknown): Promise<Response> {
  return fetchWith(new Request("http://localhost/api/cue", {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${KEY}` }, body: JSON.stringify(body),
  }), env, appHandlers);
}

test("in hint mode, a message that holds a topic's words points at the topic, once a session, after the things it names", async () => {
  await seedMind({ strays: false });
  await runCueIndex(env, NIGHT);
  await setting("cue", true);
  await setting("cue_mode", "hint");
  const message = "the glaze went cloudy in the kiln again, no idea why";

  // Off: exactly the hint as it was (nothing names a thing here, so nothing).
  const off = await cueFor(env, { message, session: "s-off" });
  assert.equal(off.reason, "nothing-passed");
  assert.equal(off.text, "");

  await setting("cue_index", true);
  const on = await cueFor(env, { message, session: "s1" });
  assert.equal(on.reason, "cued");
  assert.ok(on.text.startsWith(CUE_HINT_INDEX_HEADER));
  assert.equal(on.lines.length, 1);
  assert.equal(on.lines[0].kind, "topic");
  assert.match(on.lines[0].text, /^topic "[^"]+", 18 kept, last touched 2026-11-18$/);
  assert.ok(on.lines[0].topic!.words.includes("kiln") && on.lines[0].topic!.words.includes("glaze"));
  assert.equal((await cueFor(env, { message, session: "s1" })).reason, "nothing-passed", "once a session");

  // With a thing named too: the thing's line first, the topic's after, and the shown log holds the thing only.
  const both = await cueFor(env, { message: "Tollin says the glaze went cloudy in the kiln", session: "s2" });
  assert.deepEqual(both.lines.map((l) => l.kind), ["hint", "topic"]);
  assert.match(both.text, /^Things and topics[^\n]*\n· Tollin \(person\), 12 kept[^\n]*\n· topic "[^"]+"[^\n]*\n$/);
  await hintLogsSettled();
  assert.deepEqual((await t.db.query<{ thing_id: number }>(`SELECT thing_id FROM cue_hint_shown`)).rows.map((r) => Number(r.thing_id)), [id.Tollin]);

  // Common words alone point at nothing.
  assert.equal((await cueFor(env, { message: "a quiet morning again, slowly, later", session: "s3" })).reason, "nothing-passed");
});

test("with the index off, a hint that names things is exactly what it was", async () => {
  await seedMind({ strays: false });
  await runCueIndex(env, NIGHT);
  const message = "Tollin says the glaze went cloudy in the kiln";
  const offResult = await hintFor(env, { message, index: false });
  assert.equal(offResult.topics, undefined);
  assert.ok(offResult.text.startsWith(CUE_HINT_HEADER));
  assert.equal(offResult.text, hintText(offResult.things));
  const onResult = await hintFor(env, { message, index: true });
  assert.equal(onResult.topics!.length, 1);
  assert.deepEqual(onResult.things, offResult.things, "the things are the same either way");
});

test("the topics fill only the room the names leave, and what is left out is said", async () => {
  await seedMind({ strays: false });
  await runCueIndex(env, NIGHT);
  const message = "Tollin and Brackwater and Quarrow: the glaze in the kiln, the dinghy at its mooring, pruning the quince";
  const full = await hintFor(env, { message, index: true });
  assert.equal(full.things.length, 3);
  assert.deepEqual(full.topics, [], "no room left");
  assert.equal(full.skipped.filter((s) => s.topic && s.reason === "beyond-max").length, 3);
  const seen = new Set([topicKey((await readCueIndex(env))!.topics[0].label)]);
  const later = await hintFor(env, { message: "the glaze in the kiln, the dinghy at its mooring, pruning the quince", index: true, seen });
  assert.equal(later.topics!.length, 2, "at most two topics under one message");
  assert.ok(later.skipped.some((s) => s.topic && s.reason === "already-shown"));
});

test("the dry run of the hint says the topics only with the index on, and writes nothing", async () => {
  await seedMind({ strays: false });
  await runCueIndex(env, NIGHT);
  const message = "the glaze went cloudy in the kiln again";
  const off = await (await post({ message, dry: true, mode: "hint" })).json() as Record<string, unknown>;
  assert.equal("topics" in off, false, "off: the answer is as it was");
  await setting("cue_index", true);
  const on = await (await post({ message, dry: true, mode: "hint" })).json() as { topics: Array<{ label: string; kept: number; words: string[] }>; would_show: string[] };
  assert.equal(on.topics.length, 1);
  assert.equal(on.topics[0].kept, 18);
  assert.ok(on.topics[0].words.includes("kiln"));
  assert.deepEqual(on.would_show, [topicKey(on.topics[0].label)]);
  assert.equal(Number((await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM cue_hint_shown`)).rows[0].n), 0);
});

test("a live cue line for a topic carries its label and words through the route", async () => {
  await seedMind({ strays: false });
  await runCueIndex(env, NIGHT);
  await setting("cue", true);
  await setting("cue_mode", "hint");
  await setting("cue_index", true);
  const body = await (await post({ message: "the glaze went cloudy in the kiln again", session: "route" })).json() as {
    reason: string; lines: Array<{ kind: string; topic?: { label: string; kept: number; words: string[] } }>;
  };
  assert.equal(body.reason, "cued");
  assert.equal(body.lines[0].kind, "topic");
  assert.equal(body.lines[0].topic!.kept, 18);
});

// ---------------------------------------------------------------------------
// Ghost's review of #22: the always-here list, deletes, the switch off, one key a label, the hint's copy of the topics
// ---------------------------------------------------------------------------

/** A topic written straight into the index, as a night might have left it before a name was added: label, trip words, place. */
async function storeTopic(place: number, label: string, words: string[], memories = 30): Promise<void> {
  await t.db.query(
    `INSERT INTO cue_index_topics (id, label, words, memories, journals, first_day, last_day, computed_at)
     VALUES ($1, $2, $3::text[], $4, 0, '2026-03-01', '2026-11-01', NOW())`,
    [place, label, words, memories]);
}
async function bumpVersion(): Promise<void> {
  await t.db.exec(`UPDATE cue_index_run SET version = md5(random()::text)`);
}

test("a topic that holds an always-here name is shown nowhere: not at landing, not in the hint (item 1)", async () => {
  await seedMind({ strays: false });
  await runCueIndex(env, NIGHT);
  await setting("cue_index", true);
  const alex = await thing("Alex", "person");
  await dbOf(env).exec(`INSERT INTO entity_aliases (entity_id, name, made_by) VALUES ($1, 'Lexie', 'test')`, [alex]);
  await storeTopic(9, "lexie, mortar, trowel", ["mortar", "trowel"]);
  await bumpVersion();
  const message = "the mortar and the trowel by the wall";

  assert.match((await previewOrient(env)).text, /lexie, mortar, trowel/, "not on the list: shown");
  assert.equal((await hintFor(env, { message })).topics!.length, 1);

  // On the list by its id: the topic holds its alias, so it is shown nowhere, and the hint says why.
  await setting("cue_hint_always_here", [alex]);
  assert.doesNotMatch((await previewOrient(env)).text, /lexie/);
  const hint = await hintFor(env, { message });
  assert.deepEqual(hint.topics, []);
  assert.deepEqual(hint.skipped.filter((x) => x.topic), [{ name: "lexie, mortar, trowel", reason: "always-here", topic: true }]);

  // By its name: the same.
  await setting("cue_hint_always_here", ["alex"]);
  assert.deepEqual((await hintFor(env, { message })).topics, []);
  // A name on the list with no thing at all: its word still hides the topic.
  await storeTopic(10, "wren, ladder, gutter", ["ladder", "gutter"]);
  await bumpVersion();
  await setting("cue_hint_always_here", ["Wren"]);
  assert.deepEqual((await hintFor(env, { message: "the ladder and the gutter" })).topics, []);
  assert.doesNotMatch((await previewOrient(env)).text, /wren, ladder/);
});

test("a hard delete drops at once every topic whose words it held, and the hint stops pointing at it (item 5)", async () => {
  await seedMind({ strays: false });
  await runCueIndex(env, NIGHT);
  await setting("cue_index", true);
  const message = "the glaze went cloudy in the kiln again";
  const before = await hintFor(env, { message });
  assert.equal(before.topics!.length, 1, "the hint has read the topics (and keeps a copy)");
  const kilnTopic = before.topics![0].label;
  const version = (await t.db.query<{ version: string }>(`SELECT version FROM cue_index_run`)).rows[0].version;

  // A journal about something else entirely: nothing goes.
  const other = (await dbOf(env).one<{ id: number }>(`INSERT INTO journals (content) VALUES ('nothing to do with any of it') RETURNING id`))!.id;
  await handleMindDelete(env, { journal_id: other });
  assert.equal((await readCueIndex(env))!.topics.length, 3);

  // A journal that holds the kiln topic's words: that topic goes, the others stay, and the version moves so no copy of it is read.
  const kiln = (await dbOf(env).one<{ id: number }>(`SELECT id FROM journals WHERE content LIKE '%kiln%' ORDER BY id LIMIT 1`))!.id;
  await handleMindDelete(env, { journal_id: kiln });
  const after = (await readCueIndex(env))!;
  assert.deepEqual(after.topics.map((x) => x.label).includes(kilnTopic), false);
  assert.equal(after.topics.length, 2);
  assert.notEqual((await t.db.query<{ version: string }>(`SELECT version FROM cue_index_run`)).rows[0].version, version);
  assert.deepEqual((await hintFor(env, { message })).topics, [], "the hint's copy is not read again");

  // A thing deleted: its row of the busiest things goes with it, and a topic that held its name.
  await storeTopic(9, "quarrow, ladder, gutter", ["ladder", "gutter"]);
  await handleMindDelete(env, { entity_name: "Quarrow", confirm: true });
  const gone = (await readCueIndex(env))!;
  assert.ok(!gone.things.some((x) => x.name === "Quarrow"));
  assert.ok(!gone.topics.some((x) => x.label.startsWith("quarrow")));
});

test("dropTopicsTouching and clearCueIndex: words a deleted text holds, with plurals; and the index emptied, the night's row too", async () => {
  await storeTopic(1, "kiln, glaze", ["kiln", "glaze"]);
  await storeTopic(2, "dinghy, mooring", ["dinghy", "mooring"]);
  await t.db.exec(`INSERT INTO cue_index_run (id, night, version, topics) VALUES (1, '2026-12-01', 'v1', 2)`);
  assert.equal(await dropTopicsTouching(dbOf(env), ["two kilns fired"]), 1, "a plural in the text meets the topic's word");
  assert.deepEqual((await t.db.query<{ id: number; topics: number }>(`SELECT topics FROM cue_index_run`)).rows[0], { topics: 1 });
  assert.equal(await dropTopicsTouching(dbOf(env), ["nothing here"]), 0);

  // Only a text's words that are not common English count (Ghost's re-review): an everyday word shared with a topic drops nothing.
  await storeTopic(3, "ladder, gutter, quince", ["ladder", "gutter", "quince"]);
  assert.equal(await dropTopicsTouching(dbOf(env), ["the ladder against the wall, the gutters full"]), 0, "ladder and gutter are common English");
  // A deleted thing's own name counts by every word of it, common or not.
  assert.equal(await dropTopicsTouching(dbOf(env), [], ["Ladder"]), 1, "a thing called Ladder, deleted: its name goes from the map");
  assert.equal(await clearCueIndex(dbOf(env)), true);
  assert.equal(await readCueIndex(env), null);
  assert.equal(await clearCueIndex(dbOf(env)), false, "nothing left: nothing written");
});

test("two topics with one label are one line in the hint, and the hint reads its copy of the topics until the version moves (items 6, 8)", async () => {
  await seedMind({ strays: false });
  await setting("cue_index", true);
  await t.db.exec(`INSERT INTO cue_index_run (id, night, version, topics) VALUES (1, '2026-12-01', 'v-one', 2)`);
  await storeTopic(1, "mortar, trowel", ["mortar", "trowel"]);
  await storeTopic(2, "mortar, trowel", ["mortar", "trowel", "wall"]);
  const first = await hintFor(env, { message: "the mortar and the trowel by the wall" });
  assert.equal(first.topics!.length, 1, "one key, one line");

  // Changed underneath without a new version: the hint still reads its copy (the night and every delete move the version).
  await t.db.exec(`UPDATE cue_index_topics SET label = 'brick, trowel'`);
  assert.equal((await hintFor(env, { message: "the mortar and the trowel" })).topics![0].label, "mortar, trowel");
  await t.db.exec(`UPDATE cue_index_run SET version = 'v-two'`);
  assert.equal((await hintFor(env, { message: "the mortar and the trowel" })).topics![0].label, "brick, trowel");
});
