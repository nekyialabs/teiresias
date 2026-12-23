// 'read', a sixth way of knowing (Tova and Corin, 27 Sep: reading a paper, an
// article or a document is neither lived nor told). Every known_as CHECK on a
// provenance table takes it. Every door where the mind declares provenance
// takes it, what was read is kept in told_by_note, the readers badge it
// "read: <what>", and the mood cloud never counts it.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { readMoodCloud } from "../src/daemon/mood-cloud";
import { badge, happeningLine, type Happening, type Mark } from "../src/memory/marks";
import { handleMindWrite } from "../src/tools/mind/write";
import { TOOLS } from "../src/mcp/registry";
import { mcpContext } from "../src/memory/context";
import { readGrownOrgans, writeOrganEntry } from "../src/memory/organs";
import { handleEpisodeRecord } from "../src/tools/episode/record";
import { handleSelfMark } from "../src/tools/self/mark";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { HOW_KNOWN_FILTER, HOW_KNOWN } from "../src/shared/constants";

const PROVENANCE_TABLES = [
  "observations", "journals", "dreams", "images", "identity", "compass", "relations", "threads",
  "predictions", "inner_entries", "context_entries", "events", "affect", "self_changes", "organ_entries",
];
const INLINE = new Set(["events", "affect", "self_changes", "organ_entries"]);

// ---------------------------------------------------------------------------
// The doors and the readers
// ---------------------------------------------------------------------------

let t: TestDb;
let restoreEmbedder: () => void;

before(async () => {
  restoreEmbedder = setEmbedderForTests(async () => new Array(768).fill(0.01));
  t = await startTestDb();
});

after(async () => {
  restoreEmbedder();
  await t.stop();
});

beforeEach(async () => {
  await t.db.exec(`
    DELETE FROM event_links; DELETE FROM event_participants; DELETE FROM events;
    DELETE FROM self_changes; DELETE FROM mind_self; DELETE FROM organ_entries; DELETE FROM organs WHERE origin = 'grown';
    DELETE FROM relational_state; DELETE FROM observations; DELETE FROM journals; DELETE FROM affect;
    DELETE FROM relations; DELETE FROM entities; DELETE FROM embeddings; DELETE FROM landings; DELETE FROM subconscious;
  `);
});

test("every provenance table's known_as check takes 'read', and an unknown word is still refused, 'derived' too where it never was allowed", async () => {
  for (const table of PROVENANCE_TABLES) {
    const row = (await t.db.query<{ def: string }>(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = $1`, [`${table}_known_as_check`])).rows[0];
    assert.ok(row, `${table} has a known_as check`);
    assert.ok(row.def.includes("'read'::text"), table);
    assert.equal(row.def.includes("'derived'"), !INLINE.has(table), `${table}: derived only where it was`);
  }
  const [{ id: tova }] = (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person') RETURNING id`)).rows;
  await t.db.query(`INSERT INTO observations (entity_id, content, known_as, told_by_note) VALUES ($1, 'a finding', 'read', 'Kakapo breeding, 2026')`, [tova]);
  await t.db.query(`INSERT INTO events (title, known_as, written_by) VALUES ('read the paper', 'read', 'self')`);
  await t.db.query(`INSERT INTO affect (words, organ, known_as, written_by) VALUES ('awed', 'episode', 'read', 'self')`);
  await assert.rejects(t.db.query(`INSERT INTO observations (entity_id, content, known_as) VALUES ($1, 'x', 'dreamt')`, [tova]), /known_as_check/);
  await assert.rejects(t.db.query(`INSERT INTO events (title, known_as, written_by) VALUES ('x', 'derived', 'self')`), /known_as_check/);
});

async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await t.db.query<T>(sql, params)).rows;
}

const READ_DOC = /read: you read it \(a paper, an article, a document\); say what in told_by/;
// self_mark keeps its own parameter notes.
const SELF_MARK_READ_DOC = /read: you read it — a paper, an article, a document; say what in told_by/;

test("the registry offers 'read' wherever the mind declares how it knows, and search filters on it", () => {
  const props = (name: string) => (TOOLS.find((x) => x.name === name)!.inputSchema as any).properties;
  const episode = props("episode_record");
  assert.deepEqual(episode.how_known.enum, ["lived", "told", "read", "inferred", "unknown"]);
  assert.match(episode.how_known.description, READ_DOC);
  assert.deepEqual(episode.facets.items.properties.how_known.enum, ["lived", "told", "read", "inferred", "unknown"]);
  assert.match(episode.facets.items.properties.how_known.description, READ_DOC);
  assert.deepEqual(props("self_mark").how_known.enum, ["lived", "told", "read", "inferred", "unknown"]);
  assert.match(props("self_mark").how_known.description, SELF_MARK_READ_DOC);
  assert.deepEqual(props("mind_write").how_known.enum, ["lived", "told", "read", "inferred", "unknown"]);
  assert.match(props("mind_write").how_known.description, /Default unknown/);
  assert.match(props("mind_write").told_by.description, /what you read/);
  assert.deepEqual([...HOW_KNOWN], ["lived", "told", "read", "inferred"], "grown organs take it too");
  assert.ok((HOW_KNOWN_FILTER as readonly string[]).includes("read"));
  const search = (TOOLS.find((x) => x.name === "mind_search")!.inputSchema as any).properties;
  assert.deepEqual(search.how_known.enum, ["lived", "told", "read", "inferred", "derived", "unknown"]);
});

test("episode_record: a read happening keeps what was read verbatim; a read facet keeps its own note or the happening's", async () => {
  // An entity that happens to carry the title: a read source is a text, never matched to it.
  await rows(`INSERT INTO entities (name, entity_type) VALUES ('Kakapo breeding season 2026', 'concept')`);
  const reply = await handleEpisodeRecord(t.env, {
    title: "Reading about the kākāpō chicks", kind: "reading",
    how_known: "read", told_by: "Kakapo breeding season 2026",
    facets: [
      { about: "kākāpō", note: "Chicks go unnamed until they fledge.", how_known: "read", told_by: "https://doc.govt.nz/kakapo" },
      { about: "kākāpō", note: "Ninety-odd chicks this season." },
      { about: "kākāpō", note: "I want to know their names.", how_known: "lived", emotion: "tender" },
    ],
  });
  const [ev] = await rows(`SELECT id, known_as, told_by_entity_id, told_by_note FROM events`);
  assert.deepEqual({ known_as: ev.known_as, entity: ev.told_by_entity_id, note: ev.told_by_note },
    { known_as: "read", entity: null, note: "Kakapo breeding season 2026" });
  const facets = await rows(`SELECT content, known_as, told_by_entity_id, told_by_note FROM observations ORDER BY id`);
  assert.deepEqual(facets.map((f) => [f.known_as, f.told_by_entity_id, f.told_by_note]), [
    ["read", null, "https://doc.govt.nz/kakapo"],
    ["read", null, "Kakapo breeding season 2026"],
    ["lived", null, null],
  ]);
  assert.match(reply, new RegExp(`^Kept #${ev.id}: Reading about the kākāpō chicks - 3 facets \\(1 read: https://doc\\.govt\\.nz/kakapo, 1 read: Kakapo breeding season 2026, 1 lived\\)`));

  // A read facet under a lived happening does not borrow the happening's told_by.
  await handleEpisodeRecord(t.env, {
    title: "An afternoon", facets: [{ about: "kākāpō", note: "Something I read somewhere.", how_known: "read" }],
  });
  const [last] = await rows(`SELECT known_as, told_by_note FROM observations ORDER BY id DESC LIMIT 1`);
  assert.deepEqual(last, { known_as: "read", told_by_note: null });
});

test("self_mark: a change read about oneself is kept as read, with what was read", async () => {
  const [{ id }] = await rows<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Ewart', 'person') RETURNING id`);
  await rows(`INSERT INTO mind_self (entity_id, anchored_by) VALUES ($1, 'test')`, [id]);
  const reply = await handleSelfMark(t.env, { kind: "learned", what: "My journal shows I write shorter now", how_known: "read", told_by: "journal/2026-09-26.md" });
  assert.match(reply, / - read: journal\/2026-09-26\.md/);
  assert.deepEqual(await rows(`SELECT known_as, told_by_entity_id, told_by_note FROM self_changes`),
    [{ known_as: "read", told_by_entity_id: null, told_by_note: "journal/2026-09-26.md" }]);
});

test("mind_write: how_known is optional (default unknown); read keeps its note; told needs told_by; derived is refused", async () => {
  await handleMindWrite(t.env, { type: "entity", name: "kākāpō", entity_type: "concept" });
  assert.match(await handleMindWrite(t.env, { type: "observation", entity_name: "kākāpō", observations: ["Plain write."] }), /^Added 1/);
  assert.match(await handleMindWrite(t.env, {
    type: "observation", entity_name: "kākāpō", observations: ["Rimu masting drives breeding."], how_known: "read", told_by: "DOC kākāpō report 2026",
  }), /^Added 1/);
  // A reading with nothing named is kept, and the reply says the source is missing.
  assert.match(await handleMindWrite(t.env, { type: "journal", entry: "Read the whole report tonight.", how_known: "read" }),
    /Kept as read, with no source named/);
  await handleMindWrite(t.env, { type: "relation", from_entity: "kākāpō", to_entity: "kākāpō", relation_type: "echoes", how_known: "read", told_by: "a paper" });
  assert.deepEqual(await rows(`SELECT content, known_as, written_by, told_by_note FROM observations ORDER BY id`), [
    { content: "Plain write.", known_as: "unknown", written_by: "self", told_by_note: null },
    { content: "Rimu masting drives breeding.", known_as: "read", written_by: "self", told_by_note: "DOC kākāpō report 2026" },
  ]);
  assert.deepEqual(await rows(`SELECT known_as, told_by_note FROM journals`), [{ known_as: "read", told_by_note: null }]);
  assert.deepEqual(await rows(`SELECT known_as, told_by_note FROM relations`), [{ known_as: "read", told_by_note: "a paper" }]);

  const before = (await rows(`SELECT count(*)::int AS n FROM observations`))[0].n;
  for (const [params, why] of [
    [{ how_known: "told" }, /how_known told needs told_by/],
    [{ how_known: "derived" }, /how_known must be one of lived, told, read, inferred, unknown/],
    [{ told_by: "Tova" }, /told_by goes with how_known told or read/],
    [{ how_known: "lived", told_by: "Tova" }, /told_by goes with how_known told or read/],
  ] as const) {
    const reply = await handleMindWrite(t.env, { type: "observation", entity_name: "kākāpō", observations: ["no"], ...params });
    assert.match(reply, why);
    assert.match(reply, /Nothing was written\.$/);
  }
  assert.equal((await rows(`SELECT count(*)::int AS n FROM observations`))[0].n, before);

  // Only the mind declares: another caller's ctx is kept whatever the params say.
  await handleMindWrite(t.env, { type: "journal", entry: "from the dashboard", how_known: "lived" }, { ...mcpContext(), actor: "http:dashboard" });
  assert.deepEqual(await rows(`SELECT known_as FROM journals WHERE written_by = 'http:dashboard'`), [{ known_as: "unknown" }]);
});

test("a grown organ's entry may be read, with what was read", async () => {
  await rows(`
    INSERT INTO organs (name, origin, archetype, lineage, purpose, verbs, feeds, grown_at)
    VALUES ('paper_log', 'grown', 'ledger', 'self', 'Papers I read.',
            '[{"verb":"note","description":"Note a paper.","fields":[]}]'::jsonb,
            '{"search":true,"dreams":false,"orient":false}'::jsonb, NOW())`);
  const organ = (await readGrownOrgans(t.env)).find((o) => o.name === "paper_log")!;
  const r = await writeOrganEntry(t.env, mcpContext(), organ, organ.verbs[0], { body: "Masting and breeding", how_known: "read", told_by: "DOC 2026" });
  assert.equal(r.knownAs, "read");
  assert.deepEqual(await rows(`SELECT known_as, told_by_entity_id, told_by_note FROM organ_entries`),
    [{ known_as: "read", told_by_entity_id: null, told_by_note: "DOC 2026" }]);
});

test("the readers badge a read row 'read: <what>', as they badge a told one", () => {
  const mark = (knownAs: string, teller: string | null): Mark => ({
    knownAs, writtenBy: "self", teller, happenedAt: null, happenedUntil: null, precision: null, recordedAt: new Date("2026-09-27T12:00:00Z"), eventId: null,
  });
  assert.equal(badge(mark("read", "DOC kākāpō report 2026")), " [read: DOC kākāpō report 2026]");
  assert.equal(badge(mark("read", null)), " [read]");
  assert.match(badge(mark("told", "Tova")), /^ \[told by Tova · heard /);
  assert.equal(badge(mark("lived", null)), "");
  const h: Happening = {
    id: 7, title: "Reading about the chicks", kind: "reading", gist: null, at: null, until: null, precision: "day", tz: null,
    recordedAt: new Date("2026-09-27T12:00:00Z"), place: null, knownAs: "read", teller: "DOC 2026", withNames: null, weight: "medium",
  };
  assert.match(happeningLine(h), /\[#7 · reading · read: DOC 2026\]$/);
});

test("the mood cloud ignores 'read' feelings: the words are someone else's writing", async () => {
  await handleEpisodeRecord(t.env, {
    title: "Reading", how_known: "read", told_by: "a sad paper",
    facets: [
      { about: "kākāpō", note: "The last chick died.", emotion: "grief" },
      { about: "kākāpō", note: "I sat with it.", how_known: "lived", emotion: "quiet" },
    ],
  });
  await rows(`INSERT INTO affect (words, organ, known_as, written_by, told_by_note) VALUES ('despair', 'episode', 'read', 'self', 'a sad paper')`);
  const projected = await rows(`SELECT words, known_as, told_by_note FROM affect ORDER BY id`);
  assert.deepEqual(projected.map((a) => [a.words, a.known_as]), [["grief", "read"], ["quiet", "lived"], ["despair", "read"]]);
  assert.equal(projected[0].told_by_note, "a sad paper", "the projection carries what was read");
  const cloud = await readMoodCloud(t.env);
  assert.ok(cloud);
  assert.deepEqual(cloud!.terms.map((x) => x.text), ["quiet"]);
});
