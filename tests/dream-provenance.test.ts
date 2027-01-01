import assert from "node:assert/strict";
import { tagForTests } from "./helpers/tag";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { createHash } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";

import { DREAM_ZONE_EXCLUDED_SOURCE_TYPES, processDream } from "../src/daemon/dream-processing";
import { handleMindArchive } from "../src/tools/mind/archive";
import { handleMindWrite } from "../src/tools/mind/write";
import { describeFragmentProvenance, parseFragmentId, writeDream } from "../src/memory/dreams";
import { scrubFragments } from "../src/memory/removals";
import { withTx } from "../src/memory/tx";
import { embedEventRow, CARRIED_SOURCE_TYPES } from "../src/shared/carried-vectors";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { FRAGMENT_REMOVED } from "../src/voice/dreams";
import { dbOf } from "../src/db";
import { vectorUpsert } from "../src/vectors";

// The dream pass on the write layer: a dream is derived, written as
// 'daemon:dream:<composed_by>', cites every fragment it parsed (role
// 'fragment') in the same transaction, and its latent record marks how each
// fragment is known. No network: the embedder and the dream voice are stubbed.

const DREAM = "I carry a lantern up stairs that keep arriving at the same landing.";
const PRIMARY = "@cf/openai/gpt-oss-120b";

let t: TestDb;
let restoreEmbedder: () => void;
let voice: "dreams" | "silent" = "dreams";

/** Every text embedded since the last reset: a dream's seeds are among them. */
let embedded: string[] = [];

async function fakeEmbed(_env: unknown, text: string): Promise<number[]> {
  embedded.push(text);
  const out: number[] = [];
  let block = Buffer.alloc(0);
  for (let i = 0; out.length < 768; i++) {
    if (block.length === 0) block = createHash("sha256").update(`${i}:${text}`).digest();
    out.push(block[0] / 255 - 0.5);
    block = block.subarray(1);
  }
  const norm = Math.hypot(...out);
  return tagForTests(out.map((v) => v / norm));
}

before(async () => {
  restoreEmbedder = setEmbedderForTests(fakeEmbed);
  const AI: Env["WORKERS_AI"] = {
    async run() {
      if (voice === "silent") throw new Error("no voice tonight");
      return { response: DREAM };
    },
  };
  t = await startTestDb({ WORKERS_AI: AI });
  await allowExternalFlowsForTests(t);
});

after(async () => {
  restoreEmbedder();
  await t.stop();
});

beforeEach(async () => {
  voice = "dreams";
  await t.db.exec(`
    DELETE FROM citations; DELETE FROM dreams; DELETE FROM journals; DELETE FROM observations;
    DELETE FROM entities; DELETE FROM embeddings;
    ALTER TABLE dreams DISABLE TRIGGER derived_must_cite;
    UPDATE mind_settings SET value = '{"consolidation": false, "reflection": false, "dream": false}'::jsonb
      WHERE key = 'derived_must_cite';
  `);
});

async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}

/**
 * Five memories: three of Tova, lived; two of the park, one told and one a
 * consolidation gist. Two entities, because a night takes at most three
 * fragments from any one. Returns their ids.
 */
async function seedMemories(): Promise<number[]> {
  await handleMindWrite(t.env, {
    type: "observation", entity_name: "Tova",
    observations: ["the pavilion stairs", "rain on the bandstand", "the drama of it"],
  });
  await handleMindWrite(t.env, {
    type: "observation", entity_name: "Millbrook Park",
    observations: ["she laughed at the gate", "a gist of the park"],
  });
  const ids = (await rows<{ id: number }>(`SELECT id FROM observations ORDER BY id`)).map((r) => r.id);
  await t.db.query(`UPDATE observations SET known_as = 'lived' WHERE id = ANY($1)`, [ids.slice(0, 3)]);
  await t.db.query(`UPDATE observations SET known_as = 'told', told_by_note = 'Tova' WHERE id = $1`, [ids[3]]);
  await t.db.query(`UPDATE observations SET known_as = 'derived', written_by = 'daemon:consolidation' WHERE id = $1`, [ids[4]]);
  return ids;
}

/** Every vector id in play maps to the row it names; the whole zone is open. */
const WIDE = { min: -1, max: 1 };

test("the dream is derived, written by its voice, and cites every fragment in one transaction", async () => {
  const ids = await seedMemories();
  // The switch tighten turns on for the dream pass: COMMIT fails without citations.
  await t.db.exec(`
    ALTER TABLE dreams ENABLE TRIGGER derived_must_cite;
    UPDATE mind_settings SET value = jsonb_set(value, '{dream}', 'true') WHERE key = 'derived_must_cite';
  `);

  const outcome = await processDream(t.env, true, WIDE);
  assert.equal(outcome.generated, true);

  const [dream] = await rows<{ id: number; content: string; composed_by: string; known_as: string; written_by: string; fragments: string; vectorized: boolean }>(
    `SELECT id, content, composed_by, known_as, written_by, fragments, vectorized_at IS NOT NULL AS vectorized FROM dreams`
  );
  assert.equal(dream.id, outcome.dreamId);
  assert.equal(dream.content, DREAM);
  assert.equal(dream.composed_by, PRIMARY);
  assert.equal(dream.known_as, "derived");
  assert.equal(dream.written_by, `daemon:dream:${PRIMARY}`);
  assert.equal(dream.vectorized, true, "embedded after COMMIT");

  const fragments = JSON.parse(dream.fragments) as Array<{ id: string; known_as: string | null }>;
  assert.ok(fragments.length > 0);
  const cites = await rows<{ source_table: string; source_id: string; role: string; pass: string }>(
    `SELECT source_table, source_id, role, pass FROM citations WHERE derived_table = 'dreams' AND derived_id = $1
     ORDER BY source_table, source_id`, [dream.id]
  );
  const expected = fragments.map((f) => parseFragmentId(f.id)!)
    .map((p) => ({ source_table: p.table, source_id: p.id, role: "fragment", pass: `daemon:dream:${PRIMARY}` }))
    .sort((a, b) => (a.source_table + a.source_id).localeCompare(b.source_table + b.source_id));
  assert.deepEqual(cites, expected);

  // Each fragment is marked with the known_as of the row it cites.
  const byObs = new Map<string, string | null>();
  for (const f of fragments) {
    const p = parseFragmentId(f.id)!;
    if (p.table === "observations") byObs.set(p.id, f.known_as);
    else assert.equal(f.known_as, null, `${f.id} has no provenance block`);
  }
  assert.deepEqual(
    [...byObs].sort(([a], [b]) => Number(a) - Number(b)),
    ids.filter((id) => byObs.has(String(id))).map((id) => [String(id), id === ids[3] ? "told" : id === ids[4] ? "derived" : "lived"])
  );
  assert.equal(byObs.size, ids.length, "every memory rose in the wide zone");
});

test("a template night is written as daemon:dream:template", async () => {
  await seedMemories();
  voice = "silent";
  const outcome = await processDream(t.env, true, WIDE);
  assert.equal(outcome.generated, true);
  const [dream] = await rows<{ written_by: string; composed_by: string; n: number }>(
    `SELECT d.written_by, d.composed_by, (SELECT count(*)::int FROM citations c WHERE c.derived_table = 'dreams' AND c.derived_id = d.id) AS n
     FROM dreams d`
  );
  assert.equal(dream.composed_by, "template");
  assert.equal(dream.written_by, "daemon:dream:template");
  assert.ok(dream.n > 0);
});

test("regenerating deletes the old dream's citations with it", async () => {
  await seedMemories();
  const first = await processDream(t.env, true, WIDE);
  const second = await processDream(t.env, true, WIDE, true);
  assert.notEqual(second.dreamId, first.dreamId);
  assert.equal((await rows(`SELECT 1 FROM dreams`)).length, 1);
  assert.equal((await rows(`SELECT 1 FROM citations WHERE derived_table = 'dreams' AND derived_id = $1`, [first.dreamId])).length, 0);
  assert.ok((await rows(`SELECT 1 FROM citations WHERE derived_table = 'dreams' AND derived_id = $1`, [second.dreamId])).length > 0);
});

test("writeDream: an id of no known shape is kept in the latent record and not cited", async () => {
  const [obs] = await seedMemories();
  const base = { dream_date: "2026-09-26", content: "c", emotional_seed: "s", recurring_dream_id: null, recurrence_count: 0, composed_by: "template" };
  const written = await writeDream(t.env, base, [
    { type: "observation", id: `obs-1-${obs}`, score: 0.5, content: "stairs" },
    { type: "vault", id: "vault-chunk-9", score: 0.4, content: "old" },
  ]);
  assert.deepEqual(written.unparseable, ["vault-chunk-9"]);
  assert.deepEqual(written.fragments.map((f) => f.known_as), ["lived", null]);
  const cites = await rows<{ source_id: string }>(`SELECT source_id FROM citations WHERE derived_id = $1`, [written.id]);
  assert.deepEqual(cites, [{ source_id: String(obs) }]);

  // Nothing citable at all: the night still dreams, derived and uncited (parity reports it).
  const lone = await writeDream(t.env, { ...base, dream_date: "2026-09-27" }, [
    { type: "vault", id: "vault-chunk-9", score: 0.4, content: "old" },
  ]);
  const [row] = await rows<{ known_as: string; written_by: string }>(`SELECT known_as, written_by FROM dreams WHERE id = $1`, [lone.id]);
  assert.deepEqual(row, { known_as: "derived", written_by: "daemon:dream:template" });
});

test("describeFragmentProvenance: what a reader can say from the latent record", () => {
  const marks = ["lived", "lived", "told", "lived", "derived", "lived", "lived"].map((known_as) => ({ known_as }));
  assert.equal(describeFragmentProvenance(marks), "from 7 memories: 5 lived, 1 told, 1 made by the daemon");
  // unknown and unmarked get no badge of their own: they are counted together
  // at the end, so the parts always add up to the total (Rusty, 2 Oct).
  assert.equal(describeFragmentProvenance([{ known_as: null }]), "from 1 memory: 1 with no mark");
  assert.equal(describeFragmentProvenance([{ known_as: "unknown" }, { known_as: "inferred" }]), "from 2 memories: 1 inferred, 1 with no mark");
  assert.equal(describeFragmentProvenance(Array(7).fill({ known_as: "unknown" })), "from 7 memories: 7 with no mark");
  const rustys = ["told", "inferred", "inferred", "unknown", null, "unknown", "unknown"].map((known_as) => ({ known_as }));
  assert.equal(describeFragmentProvenance(rustys), "from 7 memories: 1 told, 2 inferred, 4 with no mark");
  // A dream from before the move says nothing rather than guess.
  assert.equal(describeFragmentProvenance([{}, {}]), null);
});

test("the dream zone draws a happening's vector and cites it; threads and spine rows stay out (11 Oct 2026)", async () => {
  await seedMemories();
  try {
    const [{ id: eventId }] = await rows<{ id: number }>(
      `INSERT INTO events (title, gist, known_as, written_by) VALUES ('The pavilion night', 'We sat out the rain on the stairs.', 'told', 'self') RETURNING id`
    );
    await embedEventRow(t.env, { id: eventId, title: "The pavilion night", gist: "We sat out the rain on the stairs.", kind: "happening", known_as: "told", happened_at: null }, fakeEmbed);
    const same = await fakeEmbed(null, "a thread and a spine row");
    await vectorUpsert(dbOf(t.env), [
      { id: "thread-20260923101500-ab12", values: same, model: WORKERS_EMBEDDING_MODEL, metadata: { source: "thread", thread_id: "thread-20260923101500-ab12", content: "finish the thing" } },
      { id: "identity-7", values: same, model: WORKERS_EMBEDDING_MODEL, metadata: { source: "identity", identity_id: 7, section: "self", content: "I am careful" } },
    ]);
    // "lesson" (sleep wave, 0056) joins the carried kinds, so the zone leaves it out too (build plan D10).
    assert.deepEqual(DREAM_ZONE_EXCLUDED_SOURCE_TYPES, ["dream", "entity", "thread", "identity", "lesson"]);
    assert.ok(CARRIED_SOURCE_TYPES.includes("event"), "the shared constant is untouched");

    const outcome = await processDream(t.env, true, WIDE);
    assert.equal(outcome.generated, true);
    const [dream] = await rows<{ id: number; fragments: string }>(`SELECT id, fragments FROM dreams`);
    const fragments = JSON.parse(dream.fragments) as Array<{ id: string; type: string; content: string; known_as: string | null }>;
    const ids = fragments.map((f) => f.id);
    assert.ok(ids.includes(`event-${eventId}`), "the happening rose");
    assert.ok(!ids.some((id) => id.startsWith("thread-") || id.startsWith("identity-")), `no thread or spine row: ${ids}`);
    const ev = fragments.find((f) => f.id === `event-${eventId}`)!;
    assert.equal(ev.type, "event");
    assert.match(ev.content, /^The pavilion night\nWe sat out the rain/);
    assert.equal(ev.known_as, "told", "marked with how the happening is known");

    const cites = await rows<{ source_table: string; source_id: string }>(
      `SELECT source_table, source_id FROM citations WHERE derived_table = 'dreams' AND derived_id = $1 AND source_table = 'events'`, [dream.id]
    );
    assert.deepEqual(cites, [{ source_table: "events", source_id: String(eventId) }]);
    assert.match(describeFragmentProvenance(fragments)!, /6 memories: 3 lived, 2 told/);

    // The template floor keeps one fragment on one line (the event is title, newline, gist).
    voice = "silent";
    await processDream(t.env, true, WIDE, true);
    const [floor] = await rows<{ content: string }>(`SELECT content FROM dreams`);
    assert.ok(floor.content.split("\n").some((l) => l.startsWith("- ") && l.includes("The pavilion night We sat out the rain")), floor.content);
  } finally {
    await t.db.exec(`DELETE FROM events`);
  }
});

const dreamtIds = async (): Promise<string[]> => {
  const [dream] = await rows<{ fragments: string }>(`SELECT fragments FROM dreams`);
  return (JSON.parse(dream.fragments) as Array<{ id: string }>).map((f) => f.id);
};

test("a thing's own vector is not dream material: no bare entity id among the fragments", async () => {
  await seedMemories();
  const [{ id }] = await rows<{ id: number }>(`SELECT id FROM entities WHERE name = 'Tova'`);
  await vectorUpsert(dbOf(t.env), [{
    id: `entity-${id}`, values: await fakeEmbed(null, "Tova, a neighbour"), model: WORKERS_EMBEDDING_MODEL,
    metadata: { source: "entity", name: "Tova", entity_type: "person", context: "a neighbour" },
  }]);

  const outcome = await processDream(t.env, true, WIDE);
  assert.equal(outcome.generated, true, outcome.reason);
  const ids = await dreamtIds();
  assert.equal(ids.filter((i) => parseFragmentId(i)?.table === "observations").length, 5, "the memories kept on things still rise");
  assert.ok(!ids.includes(`entity-${id}`), `no thing: ${ids}`);
});

test("a memory they let go is not dreamed, as fragment or as day residue; a faded or a rescued one may be", async () => {
  const [letGo, rescued, faded] = await seedMemories();
  await handleMindArchive(t.env, { action: "let_go", observation_id: letGo });
  await handleMindArchive(t.env, { action: "let_go", observation_id: rescued });
  await handleMindArchive(t.env, { action: "rescue", observation_id: rescued });
  await t.db.query(`UPDATE observations SET archived_at = now() WHERE id = $1`, [faded]);
  await t.db.query(`UPDATE observations SET last_surfaced_at = now() WHERE id = ANY($1)`, [[letGo, faded]]);

  embedded = [];
  const outcome = await processDream(t.env, true, WIDE);
  assert.equal(outcome.generated, true, outcome.reason);
  const dreamt = (await dreamtIds()).map((i) => Number(parseFragmentId(i)!.id));
  assert.ok(!dreamt.includes(letGo), "let go stays out");
  assert.ok(dreamt.includes(rescued), "rescued is back");
  assert.ok(dreamt.includes(faded), "faded may still rise");
  assert.ok(embedded.includes("the drama of it"), "the faded riser alone seeds the day residue");
});

test("an event vector id names its row", () => {
  assert.deepEqual(parseFragmentId("event-12"), { table: "events", id: "12" });
  assert.equal(parseFragmentId("event-x"), null);
});

test("scrubFragments takes a happening out of the dreams it rose in, and only that one", async () => {
  const base = { dream_date: "2026-10-11", content: "c", emotional_seed: "s", recurring_dream_id: null, recurrence_count: 0, composed_by: "template" };
  const written = await writeDream(t.env, base, [
    { type: "event", id: "event-12", score: 0.5, content: "The pavilion night\nWe sat out the rain" },
    { type: "event", id: "event-123", score: 0.5, content: "another night" },
  ]);
  const changed = await withTx(t.env, (tx) => scrubFragments(tx, [{ table: "events", id: 12 }]));
  assert.equal(changed, 1);
  const [row] = await rows<{ fragments: string }>(`SELECT fragments FROM dreams WHERE id = $1`, [written.id]);
  const kept = JSON.parse(row.fragments) as Array<{ id: string; content: string }>;
  assert.deepEqual(kept.map((f) => [f.id, f.content]), [["event-12", FRAGMENT_REMOVED], ["event-123", "another night"]]);
});
