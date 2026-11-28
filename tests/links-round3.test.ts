/**
 * Links round 3: memory to memory for every kind of memory.
 *
 * Both ends of a link can be any memory (lessons, predictions, threads, wants, tensions and images beside the observations, journals,
 * events, spine and compass of before); two new kinds say what a memory is to another (`taught`: from a memory to the lesson it taught;
 * `part_of`: from a memory to the larger one it belongs to), as derivation links with no order of time; a lesson's evidence is carried
 * into taught links (the lesson_keep that writes it, and a backfill that is idempotent and skips what is gone); a delete takes the links of
 * every kind of memory; and a mind with `links` off is shown, and written to, exactly what it was.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { mcpContext } from "../src/memory/context";
import {
  dropLinksOf, endpointOf, FROM_TABLES, LinkRefused, writeBecause, writeEvidenceLinks, writeOwnLink, type Endpoint, type FromTable,
} from "../src/memory/links";
import { withTx } from "../src/memory/tx";
import { keepLesson } from "../src/memory/lessons";
import { handleMindDelete } from "../src/tools/mind/delete";
import { handleMindLink } from "../src/tools/mind/link";
import { listTools, resetToolSurfaceForTests, resolveTool } from "../src/mcp/surface";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { ALL_LINK_KINDS, LINK_KINDS, LINK_TABLES, STRUCTURE_LINK_KINDS } from "../src/shared/constants";
import { backfillLessonEvidence, renderEvidenceBackfill } from "../scripts/maintenance/lib/link-lesson-evidence";
import { LINK_ITSELF, LINK_PART_OF_BOTH_WAYS, LINK_TAUGHT_TO_LESSON, LINK_DERIVED, LINK_NO_SUCH, LINK_REFUSED } from "../src/voice/links";
import type { Env } from "../src/types";
import { dbOf } from "../src/db";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { pgSkip } from "./helpers/real-pg";

let t: TestDb;
let restoreEmbedder: () => void;
const real = { log: console.log, error: console.error };

before(async () => {
  t = await startTestDb();
  await allowExternalFlowsForTests(t);
  restoreEmbedder = setEmbedderForTests(async () => Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)));
});

after(async () => {
  restoreEmbedder();
  resetToolSurfaceForTests();
  await t.stop();
});

beforeEach(async () => {
  console.log = () => {};
  console.error = () => {};
  await t.db.exec(`
    TRUNCATE memory_links, memory_entities, observations, entities, journals, events, identity, compass, threads, tensions, inner_entries,
             relational_state, lessons, predictions, images, removals, embeddings, daemon_proposals
    RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key IN ('links', 'lessons', 'forgetting');
  `);
  resetToolSurfaceForTests();
  entityId = 0;
});

afterEach(() => {
  console.log = real.log;
  console.error = real.error;
});

const self = () => mcpContext({ knownAs: "lived" });
const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> => (await t.db.query<T>(sql, params)).rows;
const count = async (sql: string, params: unknown[] = []): Promise<number> => Number((await q<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, params))[0].n);

async function linksOn(on = true): Promise<void> {
  await q(`INSERT INTO mind_settings (key, value) VALUES ('links', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`, [JSON.stringify(on)]);
  resetToolSurfaceForTests();
}

async function call(name: string, params: Record<string, unknown> = {}, env: Env = t.env): Promise<string> {
  const handler = await resolveTool(env, name);
  if (!handler) throw new Error(`Unknown tool: ${name}`);
  return handler(env, params);
}

// The memories of every kind, each made the plainest way. Ids that are text (thread, tension) are given.
let entityId = 0;
async function ent(): Promise<number> {
  if (!entityId) entityId = Number((await q<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Maud', 'person') RETURNING id`))[0].id);
  return entityId;
}
const make = {
  async observations(days = 0, extra = "lived"): Promise<Endpoint> {
    const id = (await q<{ id: number }>(`INSERT INTO observations (entity_id, content, added_at, known_as, written_by) VALUES ($1, 'a thing happened', NOW() - $2::interval, $3, 'self') RETURNING id`,
      [await ent(), `${days} days`, extra]))[0].id;
    return { table: "observations", id: String(id) };
  },
  async journals(days = 0): Promise<Endpoint> {
    const id = (await q<{ id: number }>(`INSERT INTO journals (entry_date, content, created_at) VALUES (CURRENT_DATE, 'a long day', NOW() - $1::interval) RETURNING id`, [`${days} days`]))[0].id;
    return { table: "journals", id: String(id) };
  },
  async events(days = 0): Promise<Endpoint> {
    const id = (await q<{ id: number }>(`INSERT INTO events (title, known_as, written_by, recorded_at) VALUES ('the picnic', 'lived', 'self', NOW() - $1::interval) RETURNING id`, [`${days} days`]))[0].id;
    return { table: "events", id: String(id) };
  },
  async identity(): Promise<Endpoint> {
    const id = (await q<{ id: number }>(`INSERT INTO identity (section, content) VALUES ('texture.garden', 'I tend things') RETURNING id`))[0].id;
    return { table: "identity", id: String(id) };
  },
  async compass(): Promise<Endpoint> {
    const id = (await q<{ id: number }>(`INSERT INTO compass (kind, content) VALUES ('value', 'tend what grows') RETURNING id`))[0].id;
    return { table: "compass", id: String(id) };
  },
  async lessons(days = 0, o: { evidence?: unknown[]; writtenBy?: string; knownAs?: string; confirmedBy?: string | null } = {}): Promise<Endpoint> {
    const writtenBy = o.writtenBy ?? "self";
    const knownAs = o.knownAs ?? (writtenBy.startsWith("daemon:") ? "derived" : "inferred");
    const evidence = o.evidence ?? [];
    const id = (await q<{ id: number }>(`
      INSERT INTO lessons (text, cue_text, evidence, source, known_as, written_by, confirmed_by, created_at)
      VALUES ('check the kettle', 'check the kettle', $1::jsonb, 'self', $2, $3, $4, NOW() - $5::interval) RETURNING id`,
      [JSON.stringify(evidence), knownAs, writtenBy, o.confirmedBy === undefined ? (writtenBy.startsWith("daemon:") ? null : writtenBy) : o.confirmedBy, `${days} days`]))[0].id;
    return { table: "lessons", id: String(id) };
  },
  async predictions(days = 0): Promise<Endpoint> {
    const id = (await q<{ id: number }>(`INSERT INTO predictions (claim, made_at, known_as, written_by) VALUES ('it will rain', NOW() - $1::interval, 'lived', 'self') RETURNING id`, [`${days} days`]))[0].id;
    return { table: "predictions", id: String(id) };
  },
  async threads(id = "thread-1"): Promise<Endpoint> {
    await q(`INSERT INTO threads (id, thread_type, content) VALUES ($1, 'project', 'the garden plan')`, [id]);
    return { table: "threads", id };
  },
  async tensions(id = "tension-1"): Promise<Endpoint> {
    await q(`INSERT INTO tensions (id, pole_a, pole_b) VALUES ($1, 'rest', 'work')`, [id]);
    return { table: "tensions", id };
  },
  async inner_entries(days = 0): Promise<Endpoint> {
    const id = (await q<{ id: number }>(`INSERT INTO inner_entries (kind, body, created_at, known_as, written_by) VALUES ('quiet_want', 'to see the sea', NOW() - $1::interval, 'lived', 'self') RETURNING id`, [`${days} days`]))[0].id;
    return { table: "inner_entries", id: String(id) };
  },
  async images(): Promise<Endpoint> {
    const id = (await q<{ id: number }>(`INSERT INTO images (path, description, known_as, written_by) VALUES ('a.jpg', 'the stairs', 'lived', 'self') RETURNING id`))[0].id;
    return { table: "images", id: String(id) };
  },
  async relational_state(): Promise<Endpoint> {
    const id = (await q<{ id: number }>(`INSERT INTO relational_state (person, feeling, intensity) VALUES ('Garden', 'fond', 'present') RETURNING id`))[0].id;
    return { table: "relational_state", id: String(id) };
  },
};
const makeOf = (table: FromTable, days = 0): Promise<Endpoint> => (make as Record<string, (d?: number) => Promise<Endpoint>>)[table](days);

const wire = (e: Endpoint) => ({ t: e.table, id: e.table === "threads" || e.table === "tensions" ? e.id : Number(e.id) });
const linkRows = () => q(`SELECT id, from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by, confirmed_by, judgment FROM memory_links ORDER BY id`);

async function linkOf(from: Endpoint, to: Endpoint, kind?: string): Promise<string> {
  return call("mind_link", { action: "link", from: wire(from), to: wire(to), ...(kind ? { kind } : {}) });
}

// ---------------------------------------------------------------------------
// The ends
// ---------------------------------------------------------------------------

test("every kind of memory is an end of a link, as the end it comes from and the end it points to", async () => {
  await linksOn();
  assert.deepEqual([...LINK_TABLES].slice(0, 5), ["observations", "journals", "events", "identity", "compass"], "the five of before keep their place");
  for (const table of ["lessons", "predictions", "threads", "tensions", "inner_entries", "images"] as const) {
    const o = await make.observations(0);
    const m = await makeOf(table);
    const out = await linkOf(o, m);
    assert.match(out, /^Linked: /, `${table} as the end pointed to: ${out}`);
    const back = await linkOf(m, o);
    assert.match(back, /^Linked: /, `${table} as the end it comes from: ${back}`);
  }
  assert.equal(await count("memory_links"), 12);
  const rows = await linkRows();
  assert.ok(rows.every((r) => r.family === "derivation" && r.kind === null && r.status === "confirmed" && r.written_by === "self"));
});

test("a want is also named as want or wants, and every endpoint name in the schema is read back", async () => {
  await linksOn();
  const o = await make.observations();
  const w = await make.inner_entries();
  assert.match(await call("mind_link", { action: "link", from: { t: "want", id: Number(w.id) }, to: { t: "observation", id: Number(o.id) } }), /^Linked: want #1 → observation #1/);
  assert.deepEqual(endpointOf({ t: "wants", id: 4 }), { table: "inner_entries", id: "4" });
  const spec = (await listTools(t.env)).find((x) => x.name === "mind_link")!.inputSchema.properties as Record<string, { properties?: { t?: { enum?: string[] } }; enum?: string[] }>;
  assert.deepEqual(spec.from.properties!.t!.enum, [...LINK_TABLES]);
  assert.deepEqual(spec.to.properties!.t!.enum, [...LINK_TABLES]);
  assert.deepEqual(spec.kind.enum, [...ALL_LINK_KINDS]);
  for (const table of LINK_TABLES) assert.deepEqual(endpointOf({ t: table, id: 3 }), { table, id: "3" }, table);
});

test("a thread, a tension, a want, a prediction or an image can be linked to by a history kind from a later memory", async () => {
  await linksOn();
  const earlier = await make.predictions(10);
  const later = await make.observations(0);
  assert.match(await linkOf(later, earlier, "continues"), /^Linked: observation #1 → prediction #1 \(continues\)/);
  // The direction of time is still held for a history kind, now for the new ends too.
  const out = await linkOf(earlier, later, "resonates");
  assert.match(out, /was written before/);
});

test("a memory that is not there, or the daemon's reading of it, is refused as an end of any kind", async () => {
  await linksOn();
  const o = await make.observations();
  assert.equal(await linkOf(o, { table: "lessons", id: "99" }), LINK_REFUSED(LINK_NO_SUCH({ table: "lessons", id: "99" })));
  // A lesson the daemon drafted and the mind has not accepted is the daemon's reading; once the mind accepted it, it is a memory a link may name.
  const draft = await make.lessons(0, { writtenBy: "daemon:lessons", evidence: [{ t: "observations", id: Number(o.id) }] });
  assert.equal(await linkOf(o, draft), LINK_REFUSED(LINK_DERIVED(draft)));
  await q(`UPDATE lessons SET confirmed_by = 'self:tend' WHERE id = $1`, [Number(draft.id)]);
  assert.match(await linkOf(o, draft), /^Linked: /);
  const derivedPrediction = (await q<{ id: number }>(`INSERT INTO predictions (claim, known_as, written_by) VALUES ('x', 'derived', 'daemon:dreams') RETURNING id`))[0].id;
  assert.match(await linkOf(o, { table: "predictions", id: String(derivedPrediction) }), /is the daemon's reading/);
  const derivedImage = (await q<{ id: number }>(`INSERT INTO images (path, description, known_as, written_by) VALUES ('b.jpg', 'x', 'derived', 'daemon:x') RETURNING id`))[0].id;
  assert.match(await linkOf(o, { table: "images", id: String(derivedImage) }), /is the daemon's reading/);
});

// ---------------------------------------------------------------------------
// taught
// ---------------------------------------------------------------------------

test("taught goes from any memory to a lesson, written as a derivation link, and is never held to the order of time", async () => {
  await linksOn();
  const lesson = await make.lessons(0);       // the lesson is newer than what taught it
  for (const table of ["observations", "journals", "events", "predictions", "threads", "inner_entries"] as const) {
    const m = await makeOf(table, 30);
    const out = await linkOf(m, lesson, "taught");
    assert.match(out, new RegExp(`^Linked: .* → lesson #${lesson.id} \\(taught\\), link #`), `${table}: ${out}`);
  }
  const rows = await linkRows();
  assert.equal(rows.length, 6);
  assert.ok(rows.every((r) => r.kind === "taught" && r.family === "derivation" && r.status === "confirmed" && r.to_table === "lessons" && r.written_by === "self" && r.known_as === "lived"));
  // Said again: already linked, no second row.
  const again = await linkOf(await makeOf("observations", 30), lesson, "taught");
  assert.match(again, /^Linked: /);
  assert.equal(await count("memory_links"), 7);
  const dup = await call("mind_link", { action: "link", from: wire({ table: "observations", id: "1" }), to: wire(lesson), kind: "taught" });
  assert.match(dup, /^Already linked: /);
});

test("taught to anything that is not a lesson is refused, and nothing is written", async () => {
  await linksOn();
  const o = await make.observations();
  const j = await make.journals();
  const out = await linkOf(o, j, "taught");
  assert.equal(out, LINK_REFUSED(LINK_TAUGHT_TO_LESSON(j)));
  assert.equal(await count("memory_links"), 0);
});

test("taught as a because: a verb that writes names the lesson it taught, and the link is kept", async () => {
  await linksOn();
  const lesson = await make.lessons();
  const o = await make.observations();
  const out = await withTx(t.env, (tx) => writeBecause(tx, self(), [o], { items: [{ to: lesson, kind: "taught" }], reason: "it did" }));
  assert.equal(out.kept.length, 1);
  assert.equal(out.notKept.length, 0);
  const [row] = await linkRows();
  assert.equal(row.kind, "taught");
  assert.equal(row.family, "derivation");
  // A because cannot name a taught to something that is not a lesson.
  const j = await make.journals();
  const refused = await withTx(t.env, (tx) => writeBecause(tx, self(), [o], { items: [{ to: j, kind: "taught" }], reason: null }));
  assert.deepEqual(refused.notKept.map((n) => n.why), [LINK_TAUGHT_TO_LESSON(j)]);
});

test("a taught link is a link of the mind's by hand, so it touches the observation (linked_at) as any link of its own does", async () => {
  await linksOn();
  const o = await make.observations(5);
  const lesson = await make.lessons();
  await linkOf(o, lesson, "taught");
  assert.ok((await q<{ linked_at: Date | null }>(`SELECT linked_at FROM observations WHERE id = $1`, [Number(o.id)]))[0].linked_at);
});

// ---------------------------------------------------------------------------
// part_of
// ---------------------------------------------------------------------------

test("part_of: an observation is part of an event, a want of a thread, a journal of an event; no order of time is asked", async () => {
  await linksOn();
  const event = await make.events(0);
  const thread = await make.threads();
  const obs = await make.observations(40);
  const want = await make.inner_entries(40);
  const journal = await make.journals(40);
  for (const [from, to] of [[obs, event], [want, thread], [journal, event]] as const) {
    const out = await linkOf(from, to, "part_of");
    assert.match(out, /\(part_of\), link #/, out);
  }
  const rows = await linkRows();
  assert.ok(rows.every((r) => r.kind === "part_of" && r.family === "derivation" && r.status === "confirmed"));
  assert.equal(rows.length, 3);
});

test("part_of cannot also be held the other way round, and nothing is part of itself", async () => {
  await linksOn();
  const event = await make.events();
  const obs = await make.observations();
  await linkOf(obs, event, "part_of");
  assert.equal(await linkOf(event, obs, "part_of"), LINK_REFUSED(LINK_PART_OF_BOTH_WAYS(event, obs)));
  assert.equal(await linkOf(obs, obs, "part_of"), LINK_REFUSED(LINK_ITSELF(obs)));
  assert.equal(await count("memory_links"), 1);
  // A retracted part_of frees the pair to be held the other way.
  await call("mind_link", { action: "retract", link_id: 1 });
  assert.match(await linkOf(event, obs, "part_of"), /^Linked: /);
});

test("the structure kinds are in the schema and the refusal, beside the seven that were; the pair kinds the daemon offers are unchanged", async () => {
  assert.deepEqual([...STRUCTURE_LINK_KINDS], ["taught", "part_of"]);
  assert.deepEqual([...ALL_LINK_KINDS], [...LINK_KINDS, "taught", "part_of"]);
  assert.equal(LINK_KINDS.length, 7, "the daemon's night links and the tend accept still read these seven");
  await linksOn();
  const o = await make.observations();
  const e = await make.events();
  const out = await call("mind_link", { action: "link", from: wire(o), to: wire(e), kind: "partof" });
  assert.match(out, /kind must be one of continues, resolves, overturned, restates, resonates, changed_mind, kept_despite, taught, part_of/);
});

// ---------------------------------------------------------------------------
// lesson evidence: lesson_keep
// ---------------------------------------------------------------------------

test("lesson_keep with evidence also writes the taught links, for a mind with links on, and no more than one for each memory", async () => {
  await linksOn();
  await q(`INSERT INTO mind_settings (key, value) VALUES ('lessons', 'true'::jsonb)`);
  resetToolSurfaceForTests();
  const a = await make.observations(3);
  const b = await make.observations(2);
  const j = await make.journals(1);
  const out = await call("lesson_keep", {
    text: "Look before the kettle boils.",
    evidence: [{ t: "observations", id: Number(a.id) }, { t: "observations", id: Number(b.id) }, { t: "journals", id: Number(j.id) }, { t: "observations", id: Number(a.id) }],
  });
  assert.match(out, /#1/);
  const rows = await linkRows();
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((r) => `${r.from_table}:${r.from_id}`).sort(), ["journals:1", "observations:1", "observations:2"]);
  assert.ok(rows.every((r) => r.to_table === "lessons" && r.to_id === "1" && r.kind === "taught" && r.family === "derivation" && r.status === "confirmed"
    && r.written_by === "self:evidence" && r.known_as === "inferred" && r.confirmed_by === null && r.judgment === null));
  // The column stays as it was written, the read cache.
  assert.equal((await q<{ n: number }>(`SELECT jsonb_array_length(evidence)::int AS n FROM lessons WHERE id = 1`))[0].n, 4, "the evidence column is as the mind gave it");
  // This keeps no touch: citing is not linking by hand.
  assert.equal((await q<{ linked_at: Date | null }>(`SELECT linked_at FROM observations WHERE id = $1`, [Number(a.id)]))[0].linked_at, null);
});

test("keepLesson carries the evidence in the caller's transaction (a lesson the daemon drafted and the mind accepted) and for a lesson from a resolved prediction", async () => {
  await linksOn();
  const a = await make.observations(3);
  const p = await make.predictions(2);
  // Accepted in tend: kept inside the accept's own transaction, by the daemon's writer, confirmed by the mind's door.
  const { id } = await withTx(t.env, (tx) => keepLesson(t.env, mcpContext({ knownAs: "inferred" }), {
    text: "Check the kettle first.", evidence: [{ t: "observations", id: Number(a.id) }], source: "tend", knownAs: "derived",
    writtenBy: "daemon:lessons", confirmedBy: "self:tend",
  }, undefined, tx));
  let rows = await linkRows();
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].written_by, rows[0].known_as, rows[0].confirmed_by, rows[0].to_id, String(id)], ["daemon:lessons", "derived", "self:tend", String(id), String(id)]);
  // A lesson from a resolved prediction cites the prediction and what it was checked against, kept on its own.
  const kept = await keepLesson(t.env, mcpContext({ knownAs: "inferred" }), {
    text: "Rain comes from the west.", evidence: [{ t: "predictions", id: Number(p.id) }, { t: "observations", id: Number(a.id) }], source: "prediction", knownAs: "inferred",
  });
  rows = (await linkRows()).filter((r) => r.to_id === String(kept.id));
  assert.deepEqual(rows.map((r) => `${r.from_table}:${r.from_id}`).sort(), [`observations:${a.id}`, `predictions:${p.id}`]);
  assert.ok(rows.every((r) => r.written_by === "self:evidence"));
});

test("an evidence link that cannot be written does not take the lesson with it", async () => {
  await linksOn();
  const a = await make.observations(3);
  // An observation that is the daemon's reading cannot be cited as a link: the lesson is kept, the link is skipped, and nothing throws.
  const derived = await make.observations(2, "derived");
  const kept = await keepLesson(t.env, mcpContext({ knownAs: "inferred" }), {
    text: "Look twice.", evidence: [{ t: "observations", id: Number(derived.id) }, { t: "observations", id: Number(a.id) }], source: "self",
  });
  assert.equal(await count("lessons WHERE id = $1", [kept.id]), 1);
  assert.equal(await count("memory_links"), 1);
});

test("lesson_keep with links off writes no link at all", async () => {
  await q(`INSERT INTO mind_settings (key, value) VALUES ('lessons', 'true'::jsonb)`);
  resetToolSurfaceForTests();
  const a = await make.observations(3);
  await call("lesson_keep", { text: "Look before the kettle boils.", evidence: [{ t: "observations", id: Number(a.id) }] });
  assert.equal(await count("lessons"), 1);
  assert.equal(await count("memory_links"), 0);
});

// ---------------------------------------------------------------------------
// lesson evidence: the backfill
// ---------------------------------------------------------------------------

async function seedEvidence(): Promise<{ mine: Endpoint; accepted: Endpoint; draft: Endpoint; obs: Endpoint[]; journal: Endpoint }> {
  const o1 = await make.observations(9);
  const o2 = await make.observations(8);
  const o3 = await make.observations(7);
  const j = await make.journals(6);
  const ev = (...e: Endpoint[]) => e.map((x) => ({ t: x.table, id: Number(x.id) }));
  const mine = await make.lessons(5, { evidence: [...ev(o1, o2, j), { t: "observations", id: 9999 }, { t: "observations", id: Number(o1.id) }] });
  const accepted = await make.lessons(4, { writtenBy: "daemon:lessons", confirmedBy: "self:tend", evidence: ev(o3) });
  const draft = await make.lessons(3, { writtenBy: "daemon:lessons", confirmedBy: null, evidence: ev(o3) });
  return { mine, accepted, draft, obs: [o1, o2, o3], journal: j };
}

test("the backfill: a dry run counts exactly and writes nothing; a real run writes one taught link for each evidence memory; the column is untouched", async () => {
  await linksOn();
  const s = await seedEvidence();
  const columns = async () => JSON.stringify(await q(`SELECT id, evidence FROM lessons ORDER BY id`));
  const before = await columns();

  const dry = await backfillLessonEvidence(t.env, false);
  assert.equal(dry.refused, null);
  assert.deepEqual([dry.lessons, dry.cited, dry.notCarried, dry.written, dry.existing, dry.gone, dry.derived, dry.declined, dry.failed], [3, 3, 1, 4, 0, 1, 0, 0, 0]);
  assert.equal(await count("memory_links"), 0, "a dry run writes nothing");
  assert.match(renderEvidenceBackfill("MIND", dry, false), /would write: 4.*nothing was written/s);

  const done = await backfillLessonEvidence(t.env, true);
  assert.deepEqual([done.written, done.existing, done.gone, done.notCarried], [4, 0, 1, 1]);
  assert.equal(await columns(), before, "the JSON column stays as it was");
  const rows = await linkRows();
  assert.equal(rows.length, 4);
  assert.ok(rows.every((r) => r.kind === "taught" && r.family === "derivation" && r.status === "confirmed"));
  const own = rows.filter((r) => r.to_id === s.mine.id);
  assert.deepEqual(own.map((r) => `${r.from_table}:${r.from_id}`).sort(), ["journals:1", "observations:1", "observations:2"]);
  assert.ok(own.every((r) => r.written_by === "self:evidence" && r.known_as === "inferred" && r.confirmed_by === null && r.judgment === null));
  // The accepted daemon lesson: the daemon's own row, derived, confirmed by the mind's door, with a judgment that holds no word of a memory.
  const acc = rows.filter((r) => r.to_id === s.accepted.id);
  assert.equal(acc.length, 1);
  assert.equal(acc[0].written_by, "daemon:lessons");
  assert.equal(acc[0].known_as, "derived");
  assert.equal(acc[0].confirmed_by, "self:tend");
  assert.match(String(acc[0].judgment), /cited as evidence/);
  // The draft the mind never accepted is nobody's to carry.
  assert.equal(rows.filter((r) => r.to_id === s.draft.id).length, 0);
  // It touched no observation.
  assert.equal(await count("observations WHERE linked_at IS NOT NULL"), 0);
});

test("the backfill is idempotent: a second run writes nothing and says how many were there", async () => {
  await linksOn();
  await seedEvidence();
  const first = await backfillLessonEvidence(t.env, true);
  const rows = JSON.stringify(await linkRows());
  const second = await backfillLessonEvidence(t.env, true);
  assert.equal(second.written, 0);
  assert.equal(second.existing, first.written);
  assert.equal(JSON.stringify(await linkRows()), rows);
});

test("the backfill skips evidence that no longer exists, evidence that is the daemon's reading, and a link the mind took back", async () => {
  await linksOn();
  const gone = await make.observations();
  const derived = await make.observations(1, "derived");
  const kept = await make.observations(2);
  const lesson = await make.lessons(0, { evidence: [{ t: "observations", id: Number(gone.id) }, { t: "observations", id: Number(derived.id) }, { t: "observations", id: Number(kept.id) }, { t: "events", id: 77 }] });
  await q(`DELETE FROM observations WHERE id = $1`, [Number(gone.id)]);
  const r = await backfillLessonEvidence(t.env, true);
  assert.deepEqual([r.written, r.gone, r.derived, r.declined], [1, 2, 1, 0]);
  const [link] = await linkRows();
  assert.equal(link.from_id, kept.id);
  // The mind takes it back; a later run does not write it again.
  await call("mind_link", { action: "retract", link_id: Number(link.id), reason: "not what taught it" });
  const again = await backfillLessonEvidence(t.env, true);
  assert.deepEqual([again.written, again.declined], [0, 1]);
  assert.equal(await count("memory_links WHERE status = 'confirmed'"), 0);
  assert.equal(lesson.table, "lessons");
});

test("the backfill refuses a mind whose links are off and writes nothing", async () => {
  await seedEvidence();
  const r = await backfillLessonEvidence(t.env, true);
  assert.match(String(r.refused), /links switch is off/);
  assert.equal(await count("memory_links"), 0);
  assert.match(renderEvidenceBackfill("MIND", r, true), /links switch is off/);
});

test("a lesson written by anyone but the mind, or by a daemon the mind has not accepted, has no evidence carried", async () => {
  await linksOn();
  const o = await make.observations();
  const lesson = await make.lessons(0, { evidence: [{ t: "observations", id: Number(o.id) }] });
  const carry = (writtenBy: string, confirmedBy: string | null) => withTx(t.env, (tx) =>
    writeEvidenceLinks(tx, { id: Number(lesson.id), writtenBy, confirmedBy }, [{ t: "observations", id: Number(o.id) }]));
  assert.equal((await carry("http:console", null)).notCarried, true);
  assert.equal((await carry("daemon:lessons", null)).notCarried, true);
  assert.equal((await carry("daemon:lessons", "daemon:lessons")).notCarried, true, "only the mind confirms");
  assert.equal(await count("memory_links"), 0);
  assert.equal((await carry("self:tend", "self:tend")).written, 1);
});

// ---------------------------------------------------------------------------
// deleting a memory takes its links, of every kind
// ---------------------------------------------------------------------------

test("dropLinksOf takes the links of every kind of memory, from it and to it, every status, and records them", async () => {
  await linksOn();
  for (const table of FROM_TABLES) {
    const m = await makeOf(table);
    const other = await make.observations();
    const stray = await make.observations();
    const kept = await make.observations();
    // from it, to it, a retracted one, and a link between two memories that stay.
    await q(`INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, status, known_as, written_by) VALUES ($1, $2, 'observations', $3, 'derivation', 'confirmed', 'lived', 'self')`, [m.table, m.id, other.id]);
    if (table !== "relational_state") {
      await q(`INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, status, known_as, written_by) VALUES ('observations', $1, $2, $3, 'derivation', 'confirmed', 'lived', 'self')`, [stray.id, m.table, m.id]);
      await q(`INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, status, resolved_at, known_as, written_by) VALUES ('observations', $1, $2, $3, 'derivation', 'retracted', NOW(), 'lived', 'self')`, [kept.id, m.table, m.id]);
    }
    await q(`INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, status, known_as, written_by) VALUES ('observations', $1, 'observations', $2, 'derivation', 'confirmed', 'lived', 'self')`, [other.id, kept.id]);
    const before = await count("memory_links");
    const went = await withTx(t.env, (tx) => dropLinksOf(tx, table, [m.id], "self"));
    assert.equal(went, table === "relational_state" ? 1 : 3, `${table}: links that went`);
    assert.equal(await count("memory_links"), before - went, `${table}: only its own went`);
    assert.equal(await count("memory_links WHERE (from_table = $1 AND from_id = $2) OR (to_table = $1 AND to_id = $2)", [table, m.id]), 0, table);
    assert.ok(await count("removals WHERE table_name = 'memory_links'") > 0, `${table}: recorded in the ledger`);
  }
});

test("the deletes there are take the links of every kind of memory they can delete: an observation, a journal, a thread, a tension", async () => {
  await linksOn();
  const cases: Array<[FromTable, Record<string, unknown>]> = [];
  const o = await make.observations();
  cases.push(["observations", { observation_id: Number(o.id) }]);
  const j = await make.journals();
  cases.push(["journals", { journal_id: Number(j.id) }]);
  const th = await make.threads("thread-d");
  cases.push(["threads", { thread_id: th.id }]);
  const te = await make.tensions("tension-d");
  cases.push(["tensions", { tension_id: te.id }]);
  const lesson = await make.lessons();
  const mates = [await make.observations(), await make.observations()];
  for (const [table, params] of cases) {
    const m = ({ observations: o, journals: j, threads: th, tensions: te } as Record<string, Endpoint>)[table];
    await q(`INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by) VALUES ($1, $2, 'lessons', $3, 'derivation', 'taught', 'confirmed', 'lived', 'self')`, [m.table, m.id, lesson.id]);
    await q(`INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by) VALUES ('observations', $1, $2, $3, 'derivation', 'part_of', 'confirmed', 'lived', 'self')`, [mates[0].id, m.table, m.id]);
    const out = await handleMindDelete(t.env, params);
    assert.ok(out.length > 0, `${table}: ${out}`);
    assert.equal(await count("memory_links WHERE (from_table = $1 AND from_id = $2) OR (to_table = $1 AND to_id = $2)", [table, m.id]), 0, `${table} left a link`);
  }
  assert.equal(await count("memory_links"), 0);
  assert.equal(await count("lessons"), 1, "the lesson they taught stays");
});

test("deleting an observation takes its taught link and still takes it out of the lesson's evidence column", async () => {
  await linksOn();
  const o = await make.observations();
  const keep = await make.observations();
  const lesson = await make.lessons(0, { evidence: [{ t: "observations", id: Number(o.id) }, { t: "observations", id: Number(keep.id) }] });
  await backfillLessonEvidence(t.env, true);
  assert.equal(await count("memory_links WHERE kind = 'taught'"), 2);
  await handleMindDelete(t.env, { observation_id: Number(o.id) });
  assert.equal(await count("memory_links WHERE kind = 'taught'"), 1);
  assert.deepEqual((await q<{ evidence: unknown }>(`SELECT evidence FROM lessons WHERE id = $1`, [Number(lesson.id)]))[0].evidence, [{ t: "observations", id: Number(keep.id) }]);
});

// ---------------------------------------------------------------------------
// the schema (0019)
// ---------------------------------------------------------------------------

test("migration 0019: the database holds the new ends and kinds, and down refuses while any is there", async () => {
  const up = readFileSync("migrations/postgres/0019_links_round3.sql", "utf8");
  const down = readFileSync("migrations/postgres/down/0019.down.sql", "utf8");
  const had = (await q<{ version: string; applied_at: Date; checksum: string }>(`SELECT version, applied_at, checksum FROM schema_migrations WHERE version = '0019'`))[0];
  assert.ok(had, "applied through the runner");
  const insert = (from: string, to: string, kind: string | null) => q(
    `INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by) VALUES ($1, '1', $2, '2', 'derivation', $3, 'confirmed', 'lived', 'self')`, [from, to, kind]);
  try {
    // Up: every end and both kinds.
    for (const table of ["lessons", "predictions", "images", "threads", "tensions", "inner_entries"]) await insert("observations", table, null);
    await insert("lessons", "observations", null);
    await insert("observations", "events", "taught");
    await insert("observations", "events", "part_of");
    // relational_state stays a from end only.
    await assert.rejects(insert("observations", "relational_state", null), /check/i);
    await assert.rejects(insert("observations", "events", "partof"), /check/i);
    // Down refuses while a row of the new shape is there, and leaves everything as it was.
    await assert.rejects(t.db.exec(down), /refusing to take back/);
    assert.ok(await count("schema_migrations WHERE version = '0019'"));
    await q(`DELETE FROM memory_links`);
    await insert("observations", "journals", "continues");
    await t.db.exec(down);
    assert.equal(await count("schema_migrations WHERE version = '0019'"), 0);
    await assert.rejects(insert("observations", "lessons", null), /check/i, "down takes the ends back");
    await assert.rejects(insert("observations", "events", "taught"), /check/i, "and the kinds");
    assert.equal(await count("memory_links"), 1, "an old link is untouched");
    await t.db.exec(down); // safe to run twice
    await t.db.exec(up);
    await insert("observations", "lessons", "taught");
  } finally {
    await q(`DELETE FROM memory_links`);
    await q(`INSERT INTO schema_migrations (version, applied_at, checksum) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [had.version, had.applied_at, had.checksum]);
  }
});

// ---------------------------------------------------------------------------
// the switch
// ---------------------------------------------------------------------------

test("with links off the surface and the writes are what they were: no mind_link, no because, no evidence link, no new end", async () => {
  const listed = await listTools(t.env);
  assert.equal(listed.some((x) => x.name === "mind_link"), false);
  const write = listed.find((x) => x.name === "mind_write")!;
  assert.equal("because" in (write.inputSchema.properties as Record<string, unknown>), false);
  // Called directly, a link is not refused here, but the surface does not offer it and a because is ignored by every verb (becauseOf).
  const o = await make.observations();
  const lesson = await make.lessons(0, { evidence: [{ t: "observations", id: Number(o.id) }] });
  await assert.rejects(call("mind_link", { action: "list" }), /Unknown tool/);
  const r = await backfillLessonEvidence(t.env, true);
  assert.ok(r.refused);
  assert.equal(await count("memory_links"), 0);
  assert.equal(lesson.table, "lessons");
});

test("with links on the because and mind_link descriptions and enums name the new ends and kinds", async () => {
  await linksOn();
  const listed = await listTools(t.env);
  const link = listed.find((x) => x.name === "mind_link")!;
  for (const table of LINK_TABLES) assert.ok(link.description.includes(table), `mind_link says ${table}`);
  assert.match(link.description, /taught/);
  assert.match(link.description, /part_of/);
  const write = listed.find((x) => x.name === "mind_write")!;
  const because = (write.inputSchema.properties as Record<string, { description: string; items: { properties: { t: { enum: string[] }; kind: { enum: string[] } } } }>).because;
  assert.deepEqual(because.items.properties.t.enum, [...LINK_TABLES]);
  assert.deepEqual(because.items.properties.kind.enum, [...ALL_LINK_KINDS]);
  assert.match(because.description, /taught/);
});

test("a history link still has to point back in time, and the old five ends and seven kinds read as before", async () => {
  await linksOn();
  const older = await make.observations(10);
  const newer = await make.observations(0);
  assert.match(await linkOf(newer, older, "continues"), /^Linked: observation #2 → observation #1 \(continues\)/);
  assert.match(await linkOf(older, newer, "resonates"), /was written before/);
  assert.match(await linkOf(newer, older), /^Linked: observation #2 → observation #1, link/);
  await assert.rejects(
    withTx(t.env, (tx) => writeOwnLink(tx, self(), { from: { table: "observations", id: "1" }, to: { table: "observations", id: "2" }, kind: "resonates" })),
    (e: unknown) => e instanceof LinkRefused);
  void handleMindLink;
});

// ---------------------------------------------------------------------------
// On a real Postgres
// ---------------------------------------------------------------------------

test("on a real Postgres: the migration, an end of every kind, taught and part_of, the backfill twice, and the down", { skip: pgSkip() }, async () => {
  const { startRealPostgres } = await import("../scripts/recall/backend");
  const real = await startRealPostgres(process.env.TEIRESIAS_PG_BIN!);
  const realEnv = { ...real.env, MIND_API_KEY: "real-key", MIND_TIMEZONE: "Europe/London" } as unknown as Env;
  const rq = dbOf(realEnv);
  try {
    assert.ok((await rq.one<{ n: number }>(`SELECT count(*)::int AS n FROM schema_migrations WHERE version = '0019'`))!.n === 1, "the migration ran");
    await rq.exec(`INSERT INTO mind_settings (key, value) VALUES ('links', 'true'::jsonb)`);
    const e = (await rq.one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Maud', 'person') RETURNING id`))!.id;
    const o1 = (await rq.one<{ id: number }>(`INSERT INTO observations (entity_id, content, known_as, written_by) VALUES ($1, 'one', 'lived', 'self') RETURNING id`, [e]))!.id;
    const o2 = (await rq.one<{ id: number }>(`INSERT INTO observations (entity_id, content, known_as, written_by) VALUES ($1, 'two', 'lived', 'self') RETURNING id`, [e]))!.id;
    const ev = (await rq.one<{ id: number }>(`INSERT INTO events (title, known_as, written_by) VALUES ('the picnic', 'lived', 'self') RETURNING id`))!.id;
    await rq.exec(`INSERT INTO threads (id, thread_type, content) VALUES ('thread-r', 'project', 'plan')`);
    const lesson = (await rq.one<{ id: number }>(`INSERT INTO lessons (text, cue_text, evidence, source, known_as, written_by, confirmed_by)
      VALUES ('L', 'L', $1::jsonb, 'self', 'inferred', 'self', 'self') RETURNING id`, [JSON.stringify([{ t: "observations", id: o1 }, { t: "observations", id: o2 }, { t: "observations", id: 99999 }])]))!.id;
    // A by-hand link of each new kind, through the write layer.
    await withTx(realEnv, async (tx) => {
      await writeOwnLink(tx, self(), { from: { table: "observations", id: String(o1) }, to: { table: "events", id: String(ev) }, kind: "part_of" });
      await writeOwnLink(tx, self(), { from: { table: "observations", id: String(o1) }, to: { table: "threads", id: "thread-r" }, kind: null });
    });
    // The backfill: a dry run counts, a run writes, a second run writes nothing.
    const dry = await backfillLessonEvidence(realEnv, false);
    assert.deepEqual([dry.written, dry.gone], [2, 1]);
    assert.equal(Number((await rq.one<{ n: string }>(`SELECT count(*) AS n FROM memory_links WHERE kind = 'taught'`))!.n), 0);
    assert.equal((await backfillLessonEvidence(realEnv, true)).written, 2);
    const again = await backfillLessonEvidence(realEnv, true);
    assert.deepEqual([again.written, again.existing], [0, 2]);
    // A delete takes the links of an observation, the taught one included.
    await handleMindDelete(realEnv, { observation_id: o1 });
    assert.equal(Number((await rq.one<{ n: string }>(`SELECT count(*) AS n FROM memory_links WHERE (from_table = 'observations' AND from_id = $1) OR (to_table = 'observations' AND to_id = $1)`, [String(o1)]))!.n), 0);
    assert.equal(Number((await rq.one<{ n: string }>(`SELECT count(*) AS n FROM memory_links WHERE to_table = 'lessons' AND to_id = $1`, [String(lesson)]))!.n), 1);
    // The down refuses while a link of the new shape stands, and takes the CHECKs back when none does.
    const down = readFileSync("migrations/postgres/down/0019.down.sql", "utf8");
    await assert.rejects(rq.exec(down), /refusing to take back/);
    await rq.exec(`DELETE FROM memory_links`);
    await rq.exec(down);
    await assert.rejects(rq.exec(`INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by)
      VALUES ('observations', '1', 'lessons', '1', 'derivation', 'taught', 'confirmed', 'lived', 'self')`), /check/i);
    await rq.exec(down);
  } finally {
    await real.stop();
  }
});
