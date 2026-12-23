/**
 * The "Closest" block of mind_search (search plan 2026-10-11, step 5).
 */

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { handleMindSearch } from "../src/tools/mind/search";
import {
  CLOSEST_ARCHIVED_GAP, SEARCH_CLOSEST_SHOWN, closestBlock, ClosestCandidate,
} from "../src/tools/mind/search-closest";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { OTHER_EMBEDDING_MODEL } from "./helpers/tag";
import { setEmbedderForTests, setEmbeddingProvidersForTests } from "../src/shared/mind-helpers";
import { resetEmbeddingProviderCacheForTests } from "../src/shared/mind-settings";
import { ageingKey, quietFoundLine, readAgeingLens } from "../src/memory/ageing";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { SEARCH_CLOSEST_HEADER, SEARCH_CLOSEST_SCALE, SEARCH_CLOSEST_KIND } from "../src/voice/memory";
import { dbOf } from "../src/db";
import { vectorUpsert } from "../src/vectors";

// Unit vector along axis 0, tipped towards axis 1 by `tilt`: the smaller the
// tilt, the closer to the query (which sits on axis 0). cosine = 1/sqrt(1+tilt^2).
const vec = (tilt: number) => {
  const v = Array.from({ length: 768 }, () => 0);
  v[0] = 1;
  v[1] = tilt;
  const m = Math.hypot(1, tilt);
  return v.map((x) => x / m);
};

const HEADER = `**${SEARCH_CLOSEST_HEADER}:**`;

let t: TestDb;
let restoreEmbedder: () => void;

before(async () => {
  t = await startTestDb({ MIND_API_KEY: "test-key" });
  await allowExternalFlowsForTests(t);
  restoreEmbedder = setEmbedderForTests(async () => vec(0));
});
after(async () => {
  restoreEmbedder();
  await t.stop();
});
beforeEach(async () => {
  await t.db.exec(`
    TRUNCATE observations, journals, entities, events, event_participants, identity, threads, embeddings, dreams,
             subconscious, citations, memory_links, ageing_armed
    RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key IN ('embedding_provider', 'ageing');
  `);
  resetEmbeddingProviderCacheForTests();
  rowModel = WORKERS_EMBEDDING_MODEL;
});
afterEach(() => {
  restoreLocal?.();
  restoreLocal = undefined;
});

// A mind on the local embedder sees only rows stamped with the local model as
// vectors; a row of another model is found by its words alone, with no cosine.
let rowModel = WORKERS_EMBEDDING_MODEL;
let restoreLocal: (() => void) | undefined;
async function localMind() {
  restoreLocal = setEmbeddingProvidersForTests({ local: { model: OTHER_EMBEDDING_MODEL, embed: async (_env, texts) => texts.map(() => vec(0)) } });
  await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('embedding_provider', '"local"'::jsonb)
                    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`);
  resetEmbeddingProviderCacheForTests();
  rowModel = OTHER_EMBEDDING_MODEL;
}

async function setFlag(key: string, on: boolean) {
  await t.db.query(
    `INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [key, JSON.stringify(on)],
  );
}

async function one<T>(sql: string, params: unknown[] = []): Promise<T> {
  return (await t.db.query<T>(sql, params)).rows[0];
}

async function vector(id: string, tilt: number, metadata: Record<string, unknown>, model = rowModel) {
  await vectorUpsert(dbOf(t.env), [{ id, values: vec(tilt), model, metadata }]);
}

async function entity(name: string): Promise<number> {
  return (await one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'person') RETURNING id`, [name])).id;
}

async function observation(
  entityId: number, entityName: string, content: string, tilt: number,
  o: { weight?: string; addedAt?: string; happenedAt?: string; supersededBy?: number; archived?: boolean; knownAs?: string; toldBy?: string; source?: string; writtenBy?: string } = {},
): Promise<number> {
  const id = (await one<{ id: number }>(
    `INSERT INTO observations (entity_id, content, weight, added_at, happened_at, superseded_by)
     VALUES ($1, $2, $3, ${o.addedAt ?? "NOW()"}, ${o.happenedAt ?? "NULL"}, $4) RETURNING id`,
    [entityId, content, o.weight ?? "medium", o.supersededBy ?? null])).id;
  // Provenance only where asked for, so a plain row is the row the other tests have always had.
  if (o.archived) await t.db.query(`UPDATE observations SET archived_at = NOW() WHERE id = $1`, [id]);
  if (o.knownAs) await t.db.query(`UPDATE observations SET known_as = $2, told_by_note = $3, source = COALESCE($4, source), written_by = $5 WHERE id = $1`, [id, o.knownAs, o.toldBy ?? null, o.source ?? null, o.writtenBy ?? null]);
  else if (o.source) await t.db.query(`UPDATE observations SET source = $2 WHERE id = $1`, [id, o.source]);
  await vector(`obs-${entityId}-${id}`, tilt, { source: "observation", entity: entityName, content });
  return id;
}

async function journal(title: string, content: string, tilt: number, createdAt = "NOW() - interval '400 days'"): Promise<number> {
  const id = (await one<{ id: number }>(
    `INSERT INTO journals (entry_date, content, created_at) VALUES ($1, $2, ${createdAt}) RETURNING id`, [title, content])).id;
  await vector(`journal-${id}`, tilt, { source: "journal", title, content });
  return id;
}

async function thread(id: string, content: string, tilt: number) {
  await t.db.query(`INSERT INTO threads (id, thread_type, content, status) VALUES ($1, 'task', $2, 'active')`, [id, content]);
  await vector(`thread-${id}`, tilt, { source: "thread", thread_id: id, thread_type: "task", content });
}

interface World {
  tovaId: number;
  otherId: number;
  obsA: number;
  obsB: number;
  journalId: number;
}

/**
 * Cosines: thread 99.9%, journal 99.5%, obsA 98.1% (heavy, now: the best
 * composite by far), obsB 95.8%, dream 91.2%, spine row 85.7%.
 */
async function seedWorld(): Promise<World> {
  const tovaId = await entity("Tova");
  const otherId = await entity("Bram");
  const obsA = await observation(tovaId, "Tova", "the gateway fix was promised on Friday", 0.2, { weight: "heavy" });
  const obsB = await observation(otherId, "Bram", "Bram asked about the gateway again", 0.3);
  const journalId = await journal("2025-09-01", "an old journal entry about the gateway", 0.1);
  await thread("thread-owe-1", "I owe Bram the gateway fix by the weekend", 0.05);
  await vector("dream-3", 0.45, { source: "dream", content: "a gateway made of water", dream_date: "2026-09-20", recurring: "no" });
  await vector("identity-7", 0.6, { source: "identity", section: "texture.hare", content: "I keep what I promise." });
  return { tovaId, otherId, obsA, obsB, journalId };
}

/** Access tracking is fire-and-forget; let it land and undo it, so two calls meet one state. */
async function settle(): Promise<void> {
  await new Promise((r) => setTimeout(r, 60));
  await t.db.exec(`UPDATE observations SET access_count = 0, last_accessed_at = NULL`);
}

async function search(params: Record<string, unknown>): Promise<string> {
  const out = await handleMindSearch(t.env, params);
  await settle();
  return out;
}

/** The Closest block of a text, or "" when it has none. */
function blockOf(text: string): string {
  const at = text.indexOf(HEADER);
  if (at < 0) return "";
  const end = text.indexOf("\n\n", at);
  return text.slice(at, end + 2);
}

const lines = (block: string) => block.split("\n").filter((l) => l.startsWith("- "));

// ---- the block itself ----

test("closestBlock: the three nearest by cosine, with the kind, the reference, the percentage and a one-line preview", () => {
  const c = (kind: ClosestCandidate["kind"], ref: string, cosine: number, preview = "p"): ClosestCandidate => ({ kind, ref, vectorId: `x-${ref}`, cosine, preview });
  const out = closestBlock([
    c("observation", "obs #1", 0.7), c("thread", "th-1", 0.9, "line one\n   line two"), c("journal", "#4", 0.8),
    c("image", "img-2", 0.75), c("entity", "Tova", 0.71),
  ]);
  assert.equal(out, [
    HEADER,
    "- [thread] th-1 (90.0%): line one line two",
    "- [journal] #4 (80.0%): p",
    "- [image] img-2 (75.0%): p",
    // Its scale said under it (bugs 15): a section's % is the composite.
    SEARCH_CLOSEST_SCALE,
    "",
    "",
  ].join("\n"));
  assert.equal(lines(out).length, SEARCH_CLOSEST_SHOWN);
  // Equal cosines keep the order given; a long preview is cut.
  const tie = closestBlock([c("dream", "#1", 0.5), c("event", "event #2", 0.5, "x".repeat(400))]);
  assert.ok(tie.indexOf("[dream]") < tie.indexOf("[happening]"));
  assert.match(tie, /x{160}\.\.\./);
  assert.equal(Object.keys(SEARCH_CLOSEST_KIND).length, 9);
});

test("closestBlock: a candidate ranked down as archived ranks by its cosine less the gap the composite's demotion is worth (0.30), and shows its own cosine", () => {
  const c = (ref: string, cosine: number, demoted = false): ClosestCandidate => ({ kind: "observation", ref, vectorId: `x-${ref}`, cosine, preview: "p", ...(demoted ? { demoted: true as const, tags: " [in the deep, ranked down]" } : {}) });
  assert.equal(CLOSEST_ARCHIVED_GAP, 0.3);
  const out = closestBlock([c("obs #1", 0.80, true), c("obs #2", 0.55), c("obs #3", 0.52), c("obs #4", 0.40)]);
  // 0.80 - 0.30 = 0.50: below 0.55 and 0.52, above 0.40.
  assert.deepEqual(lines(out).map((l) => l.split(" ")[3]), ["#2", "#3", "#1"]);
  // The reviewer's case: archived 0.70 against lived 0.50 (a gap the old 0.15 would not close).
  assert.ok(lines(closestBlock([c("obs #1", 0.70, true), c("obs #2", 0.50)]))[0].includes("obs #2"));
  assert.match(out, /obs #1 \(80\.0%\) \[in the deep, ranked down\]/);
  // Not marked, it ranks by its cosine as always.
  assert.ok(lines(closestBlock([c("obs #1", 0.64), c("obs #2", 0.55)]))[0].includes("obs #1"));
});

test("closestBlock: fewer than two candidates, no block", () => {
  assert.equal(closestBlock([]), "");
  assert.equal(closestBlock([{ kind: "thread", ref: "t", vectorId: "thread-t", cosine: 0.9, preview: "x" }]), "");
});

// ---- the block in a search ----

test(`a thread with the top cosine is first in Closest, and still in its own section`, async () => {
  await seedWorld();
  const out = await search({ query: "gateway" });

  const block = blockOf(out);
  assert.ok(block, out);
  const ls = lines(block);
  assert.equal(ls.length, 3);
  assert.match(ls[0], /^- \[thread\] thread-owe-1 \(99\.9%\): I owe Bram the gateway fix by the weekend$/);
  assert.match(ls[1], /^- \[journal\] 2025-09-01 \(journal_id 1\) \(99\.5%\): an old journal entry about the gateway$/);
  assert.match(ls[2], /^- \[memory\] obs #1 \(98\.1%\): the gateway fix was promised on Friday$/);

  // It heads the text, above every section...
  const body = out.slice(out.indexOf("## Search results"));
  assert.ok(body.indexOf(HEADER) < body.indexOf("**Memories:**"));
  assert.ok(body.indexOf(HEADER) < body.indexOf("**Open threads:**"));
  // ... and nothing was taken out of them.
  const open = out.slice(out.indexOf("**Open threads:**"));
  assert.match(open, /\*\*\[thread\] thread-owe-1\*\* \[task\] \(99\.9%\)\nI owe Bram the gateway fix/);
  assert.match(open, /\*\*Spine:\*\*\n\*\*\[identity\] texture\.hare\*\* \(85.7%\)/);
  const memories = out.slice(out.indexOf("**Memories:**"), out.indexOf("**Open threads:**"));
  assert.match(memories, /the gateway fix was promised on Friday/);
  assert.match(memories, /an old journal entry about the gateway/);
});

test(`mixed kinds are ranked by their own cosine, not the composite`, async () => {
  await seedWorld();
  const out = await search({ query: "gateway", n_results: 10 });
  // The composite puts the heavy, recent memory above the old journal in the Memories section...
  const memories = out.slice(out.indexOf("**Memories:**"));
  assert.ok(memories.indexOf("the gateway fix was promised") < memories.indexOf("an old journal entry"), "composite order below");
  // ... while the journal's cosine is the nearer, so Closest has it first.
  const ls = lines(blockOf(out));
  assert.ok(ls.findIndex((l) => l.includes("[journal]")) < ls.findIndex((l) => l.includes("[memory]")), ls.join("\n"));
  // Its percentage is the cosine, not the composite shown below.
  assert.match(ls.find((l) => l.includes("[memory]"))!, /\(98\.1%\)/);
  assert.doesNotMatch(memories.slice(0, memories.indexOf("an old journal entry")), /98\.1%/);
});

test(`spine rows and entities take part, a stored image never does, and a dream does not while lived rows can make a block; a spine row is named as the section names it`, async () => {
  await seedWorld();
  // Close enough to lead: an entity (above the Entities bar), a stored image (kept, never searched: the image feature is removed), and a dream.
  await vector("entity-9", 0.01, { source: "entity", name: "Gateway", entity_type: "thing" });
  await vector("img-4", 0.02, { source: "image", description: "a photo of the gateway", entity: "Tova" });
  await vector("dream-5", 0.03, { source: "dream", content: "the gateway opens", dream_date: "2026-09-21", recurring: "no" });
  const ls = lines(blockOf(await search({ query: "gateway" })));
  assert.match(ls[0], /^- \[thing\] Gateway \(100\.0%\): thing$/);
  assert.doesNotMatch(ls.join("\n"), /image|img-4/);
  // The dream is the nearest of the rest but the daemon's reading: record first leaves it out of the top three.
  assert.match(ls[1], /^- \[thread\] thread-owe-1 \(99\.9%\)/);
  assert.doesNotMatch(blockOf(await search({ query: "gateway" })), /dream/);
  // The spine row, when it makes it.
  await t.db.exec(`DELETE FROM embeddings WHERE id IN ('entity-9', 'img-4', 'dream-5', 'dream-3', 'journal-1') OR id LIKE 'obs-%' OR id LIKE 'thread-%'`);
  await vector("identity-8", 0.02, { source: "identity", section: "voice.plain", content: "Say it plainly." });
  await vector("identity-9", 0.03, { source: "identity", section: "voice.warm", content: "Say it warmly." });
  const spine = lines(blockOf(await search({ query: "gateway" })));
  assert.match(spine[0], /^- \[spine\] voice\.plain \(100\.0%\): Say it plainly\.$/);
});

test(`a word-only hit, with no cosine of its own, is not in Closest (and is still a word match below)`, async () => {
  await localMind();
  await seedWorld();
  // Another model's vector, found only by its words: no similarity to show.
  await vector("journal-77", 0, { source: "journal", title: "zzz", content: "gateway gateway gateway, the whole entry" }, "some-other-model");
  const out = await search({ query: "gateway" });
  assert.match(out, /\(word match\)/);
  const block = blockOf(out);
  assert.ok(block);
  assert.doesNotMatch(block, /the whole entry|word match|journal-77|#77/);
  assert.equal(lines(block).length, 3);
});

test(`with fewer than two candidates that have a cosine, there is no block`, async () => {
  await localMind();
  const tova = await entity("Tova");
  await observation(tova, "Tova", "the gateway fix", 0.2);
  assert.doesNotMatch(await search({ query: "gateway" }), /Closest/);
  // One with a cosine and one found only by its words is still one.
  await vector("journal-77", 0, { source: "journal", title: "zzz", content: "gateway gateway, whole entry" }, "some-other-model");
  const out = await search({ query: "gateway" });
  assert.match(out, /word match/);
  assert.doesNotMatch(out, /Closest/);
  // A second with a cosine, and it shows.
  await observation(tova, "Tova", "the gateway again", 0.3);
  assert.match(await search({ query: "gateway" }), /Closest/);
});

test(`type filter - Closest draws only from that type`, async () => {
  await seedWorld();
  await journal("2025-10-01", "a second journal about the gateway", 0.3);
  const ls = lines(blockOf(await search({ query: "gateway", type: "journal" })));
  assert.equal(ls.length, 2);
  assert.ok(ls.every((l) => l.startsWith("- [journal]")), ls.join("\n"));
  // The thread type is a filter too.
  await thread("thread-owe-2", "the second gateway thing", 0.1);
  const threads = lines(blockOf(await search({ query: "gateway", type: "thread" })));
  assert.ok(threads.length === 2 && threads.every((l) => l.startsWith("- [thread]")), threads.join("\n"));
});

test(`a memory filter keeps Closest to the memories that passed it`, async () => {
  const w = await seedWorld();
  await observation(w.tovaId, "Tova", "Tova mentioned the gateway too", 0.25);
  const out = await search({ query: "gateway", entity: "Tova" });
  const block = blockOf(out);
  assert.ok(block, out);
  const ls = lines(block);
  // Journals and dreams pass an observation filter, as they do in the Memories section; the other observation
  // sits with Bram, and threads, spine rows, images and entities cannot meet the filter at all.
  assert.ok(ls.length >= 2 && ls.every((l) => /^- \[(memory|journal|dream)\]/.test(l)), ls.join("\n"));
  assert.equal(ls.filter((l) => l.startsWith("- [memory]")).length, 2);
  assert.doesNotMatch(block, /Bram asked|\[thread\]|\[spine\]|\[image\]|\[entity\]/);
  assert.match(out, /Open threads/, "the sections still show them");
  // Every line is in the Memories section as well.
  for (const l of ls) assert.ok(out.includes(l.split("): ")[1].slice(0, 20)), l);
});

test(`superseded memories are out of Closest unless include_expired brings them in`, async () => {
  const w = await seedWorld();
  await observation(w.tovaId, "Tova", "an old belief about the gateway", 0.001, { supersededBy: w.obsA });
  assert.doesNotMatch(await search({ query: "gateway" }), /an old belief about the gateway/);
  const withExpired = await search({ query: "gateway", include_expired: true });
  assert.match(blockOf(withExpired), /\[memory\] obs #\d+ \(100\.0%\) \[replaced\]: an old belief about the gateway/);
});

test("a happening is in Closest by its own vector, never by its members' cosines, and date filters hold it", async () => {
  const w = await seedWorld();
  const event = (await one<{ id: number }>(
    `INSERT INTO events (title, gist, happened_at, happened_precision, tz, known_as, written_by)
     VALUES ('The gateway night', 'we fixed it together', NOW() - interval '2 days', 'minute', 'Europe/London', 'lived', 'self') RETURNING id`)).id;
  await vector(`event-${event}`, 0.07, { source: "event", event_id: event, title: "The gateway night", content: "The gateway night" });

  const out = await search({ query: "gateway" });
  const ls = lines(blockOf(out));
  assert.match(ls[0], /^- \[thread\] thread-owe-1 \(99\.9%\)/);
  assert.match(ls[1], new RegExp(`^- \\[happening\\] event #${event} \\(99\\.8%\\): The gateway night: we fixed it together$`));
  // In the Happenings section its own cosine is put on its members' scale (audit 1#8): 0.5 x 0.998 + recency (2 days) + a
  // medium weight, about 82%, not the bare 100% Closest gives by likeness alone.
  assert.match(out, /\*\*Happenings:\*\*\n- .*"The gateway night" \[#\d+ · 8\d%\]/);

  // A memory kept with the happening does not lend it its cosine.
  await t.db.query(`UPDATE observations SET event_id = $1 WHERE id = $2`, [event, w.obsB]);
  await t.db.exec(`DELETE FROM embeddings WHERE id = 'event-${event}'`);
  const members = await search({ query: "gateway" });
  assert.match(members, /\*\*Happenings:\*\*/);
  assert.doesNotMatch(blockOf(members), /\[happening\]/);
  await vector(`event-${event}`, 0.07, { source: "event", event_id: event, title: "The gateway night", content: "The gateway night" });

  // date_to: the happening was two days ago, so it is out of Closest even though a memory kept with it (dated
  // 300 days ago) passed and holds it in the Happenings section; a thread, which a date cannot be tested on, is out too.
  await t.db.query(`UPDATE observations SET happened_at = NOW() - interval '300 days' WHERE id IN ($1, $2)`, [w.obsA, w.obsB]);
  const old = await search({ query: "gateway", date_to: new Date(Date.now() - 100 * 86_400_000).toISOString().slice(0, 10) });
  assert.match(old, /\*\*Happenings:\*\*/);
  const oldLines = lines(blockOf(old));
  assert.equal(oldLines.length, 3, old);
  assert.ok(oldLines.every((l) => /^- \[(memory|journal)\]/.test(l)), oldLines.join("\n"));
  assert.doesNotMatch(blockOf(old), /happening|thread/);
  // date_from: the happening is in; the memories dated 300 days ago are out.
  const recent = await search({ query: "gateway", date_from: new Date(Date.now() - 10 * 86_400_000).toISOString().slice(0, 10) });
  assert.match(recent, /\*\*Happenings:\*\*/);
  assert.doesNotMatch(blockOf(recent), /\[memory\]/);
});

// ---- ageing: a quiet belief Closest shows alone ----

test("a quiet belief shown only in Closest gets its overturn line", async () => {
  const tova = await entity("Tova");
  // The belief is the nearest of all, but old and light: the composite leaves it out of the two places the Memories section has.
  const belief = await observation(tova, "Tova", "the old promise stood", 0.01, { weight: "light", addedAt: "NOW() - interval '300 days'" });
  const by = await observation(tova, "Tova", "that promise was overturned", 0.9, { addedAt: "NOW() - interval '2 days'" });
  await observation(tova, "Tova", "the gateway fix, done", 0.02, { weight: "heavy" });
  await observation(tova, "Tova", "gateway notes, the first", 0.5, { weight: "heavy" });
  await observation(tova, "Tova", "gateway notes, the second", 0.55, { weight: "heavy" });
  await t.db.query(
    `INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by, shadow, created_at)
     VALUES ('observations', $1, 'observations', $2, 'history', 'overturned', 'confirmed', 'lived', 'self', false, NOW() - interval '2 days')`,
    [String(by), String(belief)]);
  await t.db.query(`INSERT INTO ageing_armed (id, armed_at, links) VALUES (1, NOW() - interval '10 days', 31)`);
  await setFlag("ageing", true);
  await t.db.query(`UPDATE mind_settings SET updated_at = (SELECT armed_at FROM ageing_armed) - interval '1 minute' WHERE key = 'ageing'`);
  const lens = (await readAgeingLens(t.env))!;
  const line = quietFoundLine(lens, [ageingKey("observations", belief)])!;
  assert.ok(line, "the belief is quiet");

  const on = await search({ query: "gateway", n_results: 2 });
  const block = blockOf(on);
  assert.match(block, /the old promise stood/, "Closest shows it");
  assert.doesNotMatch(on.replace(block, ""), /old promise/, "and only Closest does");
  assert.equal(on.trimEnd().endsWith(line), true, "and the line naming its overturn follows");
});

// ---- provenance on the lines ----

test("Closest carries the section's tags: told, archived and ranked down, and the daemon's reading left out beside lived rows", async () => {
  const tova = await entity("Tova");
  await observation(tova, "Tova", "an archived gateway thought", 0.01, { archived: true });
  await observation(tova, "Tova", "Tova said the gateway was fine", 0.05, { knownAs: "told", toldBy: "Tova", writtenBy: "self" });
  await observation(tova, "Tova", "a gist about the gateway", 0.1, { source: "consolidated", knownAs: "derived", writtenBy: "daemon:consolidation" });
  await observation(tova, "Tova", "a plain lived gateway memory", 0.2);
  const out = await search({ query: "gateway" });
  const ls = lines(blockOf(out));
  assert.match(ls[0], /^- \[memory\] obs #2 \(99\.9%\) \[told by Tova · heard \d+ \w+ \d{4}\]: Tova said the gateway was fine$/);
  assert.match(ls[1], /^- \[memory\] obs #4 \(98\.1%\): a plain lived gateway memory$/);
  assert.match(ls[2], /^- \[memory\] obs #1 \(100\.0%\) \[in the deep, ranked down\]: an archived gateway thought$/);
  assert.doesNotMatch(blockOf(out), /a gist/, "the daemon's reading stays in its section");
  assert.match(out, /a gist about the gateway/);
});

test("when only the daemon's readings qualify, Closest shows them as such, never as memories", async () => {
  const tova = await entity("Tova");
  await observation(tova, "Tova", "a gist about the gateway", 0.1, { source: "consolidated", knownAs: "derived", writtenBy: "daemon:consolidation" });
  await observation(tova, "Tova", "another gist of the gateway", 0.2, { source: "consolidated", knownAs: "derived", writtenBy: "daemon:consolidation" });
  await vector("dream-5", 0.03, { source: "dream", content: "the gateway opens", dream_date: "2026-09-21", recurring: "no" });
  const ls = lines(blockOf(await search({ query: "gateway" })));
  assert.equal(ls.length, 3);
  // A dream is named by its date. It is the daemon's reading, and says so.
  assert.match(ls[0], /^- \[daemon's reading\] dream 2026-09-21 \(100\.0%\): the gateway opens$/);
  assert.match(ls[1], /^- \[daemon's reading\] obs #1 \(99\.5%\): a gist about the gateway$/);
  assert.ok(!ls.some((l) => l.startsWith("- [memory]")), "never labelled a memory");
});

test("the daemon's reading in Closest is held to its section's cap", async () => {
  const tova = await entity("Tova");
  const derived = { source: "consolidated", knownAs: "derived", writtenBy: "daemon:consolidation" };
  // Six recent, heavy gists fill the five places of the daemon's reading; a seventh, old and light, is the nearest of all
  // but has no place there.
  for (let i = 0; i < 6; i++) await observation(tova, "Tova", `a recent gist ${i} of the gateway`, 0.3 + i * 0.01, { weight: "heavy", ...derived });
  await observation(tova, "Tova", "an old gist that is nearest", 0.001, { weight: "light", addedAt: "NOW() - interval '400 days'", ...derived });
  const out = await search({ query: "gateway" });
  assert.doesNotMatch(out, /an old gist that is nearest/, "not in the section, so not in Closest");
  const ls = lines(blockOf(out));
  assert.equal(ls.length, 3);
  assert.ok(ls.every((l) => l.startsWith("- [daemon's reading]")), ls.join("\n"));
  assert.equal(out.split("a recent gist").length - 1, 5 + ls.filter((l) => l.includes("a recent gist")).length, "five in the section, plus the ones Closest repeats");
});

// Closest names an archived row the way its section does: [in the deep, ranked down] under the archived demotion.
// Its percentage is the row's own cosine, which no demotion touches, so it is also the score from before it.
test("Closest and the archived demotion agree: an archived row is ranked down, below a lived memory of nearly the same cosine", async () => {
  const tova = await entity("Tova");
  await observation(tova, "Tova", "an archived gateway thought", 0.01, { archived: true });
  await observation(tova, "Tova", "a plain lived gateway memory", 0.2);

  const on = await search({ query: "gateway" });
  // Corin, 11 Oct 2026: an archived row headed Closest on a "right now" question.
  // Ranked by its cosine less CLOSEST_ARCHIVED_GAP, it sits below the lived memory (98.1%), still showing its own 100.0%.
  assert.match(lines(blockOf(on))[0], /^- \[memory\] obs #2 \(98\.1%\): a plain lived gateway memory$/);
  assert.match(lines(blockOf(on))[1], /^- \[memory\] obs #1 \(100\.0%\) \[in the deep, ranked down\]: an archived gateway thought$/);
  const sectionTag = (on.slice(on.indexOf(HEADER) + blockOf(on).length).match(/\[in the deep[^\]]*\]/) ?? [])[0];
  assert.equal(sectionTag, "[in the deep, ranked down]", "the section says the same");
});

test("yields: an older line goes below the newer one that overtook it, in the same three lines", () => {
  const c = (n: number, cosine: number): ClosestCandidate => ({ kind: "observation", ref: `obs #${n}`, vectorId: `obs-1-${n}`, cosine, preview: `line ${n}` });
  const pool = [c(1, 0.9), c(2, 0.8), c(3, 0.7), c(4, 0.6)];
  const plain = closestBlock(pool);
  assert.ok(plain.indexOf("obs #1") < plain.indexOf("obs #2"));
  const settled = closestBlock(pool, { yields: new Map([["obs-1-1", ["obs-1-2"]]]) });
  assert.ok(settled.indexOf("obs #2") < settled.indexOf("obs #1"), "the stale line is below the current one");
  for (const n of [1, 2, 3]) assert.ok(settled.includes(`obs #${n}`), "the same three lines");
  assert.ok(!settled.includes("obs #4"));
  // A newer line outside the three leaves the order alone: the block never reaches for a fourth line.
  const outside = closestBlock(pool, { yields: new Map([["obs-1-1", ["obs-1-4"]]]) });
  assert.equal(outside, plain);
});
