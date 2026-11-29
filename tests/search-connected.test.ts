/**
 * The Connected block of mind_search (sleep wave P3).
 *
 * Links are written straight into memory_links, so each status and writer is
 * exactly the row the rule meets. touchLinks (P2's, src/memory/link-fade.ts) is
 * not in this branch: the tests inject it, as the integrator will.
 */

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { handleMindSearch } from "../src/tools/mind/search";
import { configureSearchExtras, searchExtras, shownEndpoints } from "../src/tools/mind/search-connected";
import { CONNECTED_MAX } from "../src/shared/constants";
import { WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";
import { CONNECTED_HEADING } from "../src/voice/memory";
import { dbOf, marks } from "../src/db";
import { vectorUpsert } from "../src/vectors";
import { tapDb } from "./helpers/spy-db";

const vec = (tilt: number) => {
  const v = Array.from({ length: 768 }, () => 0);
  v[0] = 1;
  v[1] = tilt;
  const m = Math.hypot(1, tilt);
  return v.map((x) => x / m);
};

const HEADING = `**${CONNECTED_HEADING}:**`;

let t: TestDb;
let restoreEmbedder: () => void;
let restoreDeps: (() => void) | undefined;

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
    DELETE FROM mind_settings WHERE key IN ('lessons', 'embedding_provider', 'ageing');
  `);
  tova = 0;
});
afterEach(() => {
  restoreDeps?.();
  restoreDeps = undefined;
});

const one = async <T>(sql: string, params: unknown[] = []): Promise<T> => (await t.db.query<T>(sql, params)).rows[0];

let tova = 0;
async function observation(content: string, o: { tilt?: number; source?: string; knownAs?: string } = {}): Promise<number> {
  if (!tova) tova = (await one<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ('Tova', 'person') RETURNING id`)).id;
  const id = (await one<{ id: number }>(
    `INSERT INTO observations (entity_id, content, weight, added_at) VALUES ($1, $2, 'medium', NOW() - interval '3 days') RETURNING id`, [tova, content])).id;
  if (o.source) await t.db.query(`UPDATE observations SET source = $2 WHERE id = $1`, [id, o.source]);
  if (o.knownAs) await t.db.query(`UPDATE observations SET known_as = $2, written_by = 'daemon:consolidation' WHERE id = $1`, [id, o.knownAs]);
  // A memory with no tilt has no vector: a search cannot find it, but a link can name it.
  if (o.tilt !== undefined) {
    await vectorUpsert(dbOf(t.env), [{ id: `obs-${tova}-${id}`, values: vec(o.tilt), model: WORKERS_EMBEDDING_MODEL, metadata: { source: "observation", entity: "Tova", content } }]);
  }
  return id;
}

async function journal(title: string, content: string, tilt?: number): Promise<number> {
  const id = (await one<{ id: number }>(`INSERT INTO journals (entry_date, content, created_at) VALUES ($1, $2, NOW() - interval '3 days') RETURNING id`, [title, content])).id;
  if (tilt !== undefined) await vectorUpsert(dbOf(t.env), [{ id: `journal-${id}`, values: vec(tilt), model: WORKERS_EMBEDDING_MODEL, metadata: { source: "journal", title, content } }]);
  return id;
}

interface LinkIn {
  from: [string, number];
  to: [string, number];
  kind?: string | null;
  status?: "confirmed" | "proposed" | "declined" | "retracted";
  by?: "self" | "daemon";
  shadow?: boolean;
  strength?: number;
  followedDaysAgo?: number;
  /** Days ago it was made; later (smaller) is newer. */
  madeDaysAgo?: number;
}
async function link(l: LinkIn): Promise<number> {
  const status = l.status ?? "confirmed";
  const daemon = l.by === "daemon";
  return (await one<{ id: number }>(`
    INSERT INTO memory_links (from_table, from_id, to_table, to_id, family, kind, status, known_as, written_by, confirmed_by, judgment,
                              shadow, resolved_at, strength, last_followed_at, created_at)
    VALUES ($1, $2, $3, $4, 'history', $5, $6, $7, $8, $9, $10, $11,
            $12::timestamptz, $13, ${l.followedDaysAgo === undefined ? "NULL" : `NOW() - interval '${l.followedDaysAgo} days'`}, NOW() - interval '${l.madeDaysAgo ?? 1} days')
    RETURNING id`,
    [l.from[0], String(l.from[1]), l.to[0], String(l.to[1]), l.kind === undefined ? "continues" : l.kind, status,
     daemon ? "derived" : "lived", daemon ? "daemon:nightlinks" : "self",
     // The mind confirms what the daemon offered; a shadow row is never confirmed.
     daemon && status === "confirmed" ? "self:tend" : null, daemon ? "baseline score 0.71" : null,
     l.shadow ?? false, status === "declined" || status === "retracted" ? new Date().toISOString() : null, l.strength ?? 1])).id;
}
const obsLink = (from: number, to: number, o: Partial<LinkIn> = {}) => link({ from: ["observations", from], to: ["observations", to], ...o });

async function settle(): Promise<void> {
  await new Promise((r) => setTimeout(r, 60));
  await t.db.exec(`UPDATE observations SET access_count = 0, last_accessed_at = NULL`);
}
async function search(params: Record<string, unknown>, env: Env = t.env): Promise<string> {
  const out = await handleMindSearch(env, params);
  await settle();
  return out;
}
const blockOf = (out: string): string => {
  const i = out.indexOf(HEADING);
  return i < 0 ? "" : out.slice(i);
};
const linesOf = (block: string): string[] => block.split("\n").filter((l) => l.startsWith("→ "));

/** The same env, keeping every statement sent, and every value bound to one. */
function recording(env: Env): { env: Env; sql: string[]; binds: unknown[] } {
  const sql: string[] = [];
  const binds: unknown[] = [];
  const db = tapDb(dbOf(env), (s, values) => { sql.push(s); binds.push(...(values ?? [])); });
  return { env: { ...env, DB_OVERRIDE: db } as unknown as Env, sql, binds };
}

/** One shown memory (obs #1, found by "gateway"), and room for the memories it is linked to. */
async function seedShown(): Promise<number> {
  return observation("the gateway fix was promised on Friday", { tilt: 0.1 });
}

test(`nothing linked around the shown rows: no Connected block`, async () => {
  await seedShown();
  const out = await search({ query: "gateway" });
  assert.match(out, /the gateway fix was promised on Friday/);
  assert.doesNotMatch(out, /Connected/);
});

// ---- the block ----

test(`only confirmed, non-shadow links count; the wording follows who made it and which way it points`, async () => {
  const a = await seedShown();
  const c = await observation("Bram asked about the gateway again", { tilt: 0.2 }); // shown too
  const toB = await observation("the harbour wall was repainted");           // a is the from-end
  const fromB = await observation("the bakery moved to Mill Lane");          // a is the to-end
  const shadow = await observation("a shadow neighbour");
  const proposed = await observation("a proposed neighbour");
  const declined = await observation("a declined neighbour");
  const retracted = await observation("a retracted neighbour");
  const derived = await observation("a derived neighbour", { source: "consolidated" });
  const gone = await observation("soon deleted");

  await obsLink(a, toB, { by: "self", kind: "continues", madeDaysAgo: 5 });
  await obsLink(fromB, a, { by: "daemon", kind: "restates", madeDaysAgo: 6 });
  await obsLink(a, shadow, { by: "daemon", status: "proposed", shadow: true });
  await obsLink(a, proposed, { by: "daemon", status: "proposed" });
  await obsLink(a, declined, { by: "daemon", status: "declined" });
  await obsLink(a, retracted, { by: "self", status: "retracted" });
  await obsLink(a, derived, { by: "self" });
  await obsLink(a, c, { by: "self" }); // c is already shown
  await obsLink(a, gone, { by: "self", madeDaysAgo: 7 });
  await t.db.query(`DELETE FROM observations WHERE id = $1`, [gone]);

  const out = await search({ query: "gateway" });
  const block = blockOf(out);
  assert.ok(block, out);
  const ls = linesOf(block);
  assert.deepEqual(ls, [
    `→ observation #${toB} "the harbour wall was repainted" — observation #${a} continues it, you linked these.`,
    `→ observation #${fromB} "the bakery moved to Mill Lane" — restates observation #${a}, you accepted this link in tend.`,
  ]);
  // Connected is last, after every section, so Closest and the sections keep the top.
  assert.ok(out.indexOf("**Memories:**") < out.indexOf(HEADING));
  assert.ok(out.endsWith("\n\n") && out.trimEnd().endsWith(ls[1]));
});

test(`at most ${CONNECTED_MAX}, by strength then newest; a faded link is tagged, ranked below, and still shown when there is room`, async () => {
  const a = await seedShown();
  const names = ["alder", "birch", "cedar", "dogwood", "elm"];
  const ids: number[] = [];
  for (const n of names) ids.push(await observation(`the ${n} was pruned`));
  const [alder, birch, cedar, dogwood, elm] = ids;
  await obsLink(a, alder, { strength: 1, madeDaysAgo: 10 });
  await obsLink(a, birch, { strength: 1, madeDaysAgo: 2 });          // newer than alder, same strength
  await obsLink(a, cedar, { strength: 0.5, madeDaysAgo: 1, followedDaysAgo: 70 });
  await obsLink(a, dogwood, { strength: 0.3, madeDaysAgo: 1, followedDaysAgo: 90 });
  await obsLink(a, elm, { strength: 1, madeDaysAgo: 4 });

  const ls = linesOf(blockOf(await search({ query: "gateway" })));
  assert.equal(ls.length, CONNECTED_MAX);
  // The three at full strength, newest first; both faded links lost their places to the cap.
  assert.deepEqual(ls.map((l) => /the (\w+) was pruned/.exec(l)![1]), ["birch", "elm", "alder"]);
  assert.ok(ls.every((l) => !/not followed/.test(l)));

  // With room, the faded ones are there, in order of strength, tagged with how long they have gone unfollowed.
  await t.db.query(`DELETE FROM memory_links WHERE to_id = ANY($1)`, [[alder, birch].map(String)]);
  const room = linesOf(blockOf(await search({ query: "gateway" })));
  assert.deepEqual(room.map((l) => /the (\w+) was pruned/.exec(l)![1]), ["elm", "cedar", "dogwood"]);
  assert.doesNotMatch(room[0], /not followed/);
  assert.match(room[1], /, you linked these\. \(not followed in 70 days\)$/);
  assert.match(room[2], /, you linked these\. \(not followed in 90 days\)$/);
});

test(`a link made but never followed fades from the day it was made`, async () => {
  const a = await seedShown();
  const b = await observation("the harbour wall was repainted");
  await obsLink(a, b, { strength: 0.8, madeDaysAgo: 75 }); // last_followed_at is null
  assert.match(await search({ query: "gateway" }), /\(not followed in 75 days\)/);
});

test(`a journal that is shown is looked around too, and a journal can be what is found`, async () => {
  const j = await journal("2026-10-01", "the gateway day, written down", 0.1);
  const b = await observation("the harbour wall was repainted");
  const k = await journal("2026-10-02", "the day after, in the rain");
  await link({ from: ["journals", j], to: ["observations", b], by: "self", madeDaysAgo: 5 });
  await link({ from: ["journals", k], to: ["journals", j], by: "self", kind: "resonates", madeDaysAgo: 2 });
  const ls = linesOf(blockOf(await search({ query: "gateway" })));
  assert.deepEqual(ls, [
    `→ journal #${k} "the day after, in the rain" — resonates journal #${j}, you linked these.`,
    `→ observation #${b} "the harbour wall was repainted" — journal #${j} continues it, you linked these.`,
  ]);
});

test(`with a filter that narrows the pool (entity, source, weight, date, keyword), nothing is shown and nothing is read`, async () => {
  const a = await seedShown();
  const b = await observation("the harbour wall was repainted");
  await obsLink(a, b);
  assert.match(await search({ query: "gateway" }), /Connected/);
  for (const filter of [{ entity: "Tova" }, { weight: "medium" }, { keyword: "gateway" }, { date_from: "2020-01-01" }]) {
    const rec = recording(t.env);
    const out = await search({ query: "gateway", ...filter }, rec.env);
    assert.doesNotMatch(out, /Connected/, JSON.stringify(filter));
    assert.ok(rec.sql.every((s) => !/memory_links/.test(s)), `${JSON.stringify(filter)}: no read of links`);
  }
});

test(`showing a link follows it (touchLinks gets exactly the links shown), and a restored link is no longer tagged`, async () => {
  const a = await seedShown();
  const b = await observation("the harbour wall was repainted");
  const c = await observation("the bakery moved to Mill Lane");
  const lb = await obsLink(a, b, { strength: 0.4, madeDaysAgo: 80, followedDaysAgo: 80 });
  const lc = await obsLink(a, c, { strength: 1 });
  const called: number[][] = [];
  // P2's touchLinks restores strength to 1 and stamps last_followed_at; the same, in SQL.
  restoreDeps = configureSearchExtras({
    touchLinks: async (env, ids) => {
      called.push(ids);
      await dbOf(env).exec(`UPDATE memory_links SET strength = 1, last_followed_at = NOW() WHERE id IN (${marks(ids.length)})`, ids);
    },
  });
  const first = await search({ query: "gateway" });
  assert.match(first, /\(not followed in 80 days\)/);
  assert.deepEqual(called.map((ids) => [...ids].sort((x, y) => x - y)), [[lb, lc].sort((x, y) => x - y)]);
  assert.equal(Number((await one<{ strength: number }>(`SELECT strength FROM memory_links WHERE id = $1`, [lb])).strength), 1);
  assert.doesNotMatch(await search({ query: "gateway" }), /not followed/);
});

test(`nothing is touched when nothing is shown`, async () => {
  const a = await seedShown();
  const b = await observation("the harbour wall was repainted");
  await obsLink(a, b);
  let calls = 0;
  restoreDeps = configureSearchExtras({ touchLinks: async () => { calls++; } });
  await search({ query: "gateway", date_from: "2020-01-01" });
  assert.equal(calls, 0);
  await search({ query: "gateway" });
  assert.equal(calls, 1);
});

test(`a touch that fails never breaks the search`, async () => {
  const a = await seedShown();
  const b = await observation("the harbour wall was repainted");
  await obsLink(a, b);
  restoreDeps = configureSearchExtras({ touchLinks: async () => { throw new Error("link-fade is down"); } });
  assert.match(await search({ query: "gateway" }), /harbour wall/);
});

// ---- the pieces ----

test("shownEndpoints: lived observations and journals only, in order, the first eight", () => {
  const m = (id: string, kind: string, derived?: boolean) => ({ id, kind, ...(derived ? { derived } : {}) });
  assert.deepEqual(
    shownEndpoints([m("obs-1-5", "observation"), m("dream-3", "dream"), m("journal-9", "journal"), m("obs-1-6", "observation", true), m("event-4", "observation"), m("obs-2-7", "observation")]),
    [{ table: "observations", id: "5" }, { table: "journals", id: "9" }, { table: "observations", id: "7" }],
  );
  const many = Array.from({ length: 12 }, (_, i) => m(`obs-1-${i + 1}`, "observation"));
  assert.equal(shownEndpoints(many).length, 8);
  assert.equal(shownEndpoints(many)[7].id, "8");
});

test("searchExtras: onlyMemories false is empty, and so is nothing shown", async () => {
  const a = await seedShown();
  const b = await observation("the harbour wall was repainted");
  await obsLink(a, b);
  const shown = [{ table: "observations" as const, id: String(a) }];
  assert.deepEqual(await searchExtras(t.env, { query: "gateway", shown, onlyMemories: false }), { lessonLines: "", connected: "" });
  const on = await searchExtras(t.env, { query: "gateway", shown, onlyMemories: true });
  assert.equal(on.lessonLines, "");
  assert.match(on.connected, /^\*\*Connected \(links from what is shown above, not searched for\):\*\*\n→ observation #\d+ "the harbour wall was repainted" — /);
  assert.deepEqual(await searchExtras(t.env, { query: "gateway", shown: [], onlyMemories: true }), { lessonLines: "", connected: "" });
});

test("a database without the sleep columns (0057 not applied) leaves Connected out and the search whole", async () => {
  const a = await seedShown();
  const b = await observation("the harbour wall was repainted");
  await obsLink(a, b);
  await t.db.exec(`ALTER TABLE memory_links RENAME COLUMN strength TO strength_gone`);
  try {
    const out = await search({ query: "gateway" });
    assert.match(out, /the gateway fix was promised on Friday/);
    assert.doesNotMatch(out, /Connected/);
  } finally {
    await t.db.exec(`ALTER TABLE memory_links RENAME COLUMN strength_gone TO strength`);
  }
});

test(`a linked memory in the deep is tagged as the results list tags it (round 2, links #11)`, async () => {
  const a = await seedShown();
  const deep = await observation("the old door, before the mend");
  await t.db.query(`UPDATE observations SET archived_at = NOW() - interval '1 day' WHERE id = $1`, [deep]);
  await obsLink(deep, a);
  const out = await search({ query: "gateway" });
  const lines = linesOf(blockOf(out));
  assert.equal(lines.length, 1, out);
  assert.match(lines[0], /"the old door, before the mend" \[archived\]/, lines[0]);
});
