// One resolveEntity (Phase 2 D1, item 8). The observation write, the entity
// write, the search's entity filter and the thread tags each decided which
// entity a name means; each policy is kept below as it was, and resolveEntity
// with that policy as its options must answer the same for every name.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { mergedInto, type MergedName } from "../src/memory/aliases";
import { resolveEntity } from "../src/memory/entity-resolve";
import { resolveEntityNames } from "../src/shared/thread-entities";
import { startTestDb, type TestDb } from "./helpers/test-db";
import { dbOf } from "../src/db";

let t: TestDb;
const ids: Record<string, number> = {};

before(async () => {
  t = await startTestDb();
  const mk = async (name: string) => {
    ids[name] = (await t.db.query<{ id: number }>(`INSERT INTO entities (name, entity_type) VALUES ($1, 'person') RETURNING id`, [name])).rows[0].id;
  };
  for (const n of ["Tova Lusk", "Tova", "tova", "Sorrel", "SORREL", "Ann Lee", "AnnLee", "Dan Poole", "Café"]) await mk(n);
  const alias = (name: string, to: string) =>
    t.db.query(`INSERT INTO entity_aliases (name, entity_id, made_by) VALUES ($1, $2, 'self:test')`, [name, ids[to]]);
  await alias("Old Tova", "Tova Lusk");
  await alias("Tova V", "Tova Lusk");
  await alias("Dan", "Dan Poole");
  await alias("Sorrel", "Dan Poole"); // an alias a live entity also has exactly: the live name wins
});
after(async () => { await t.stop(); });

const NAMES = [
  "Tova Lusk", "tova lusk", "TOVA LUSK", "Tova  Lusk", "TovaLusk", "Tova", "tova", "TOVA", "Sorrel", "sorrel", "SORREL", "Sorrel ",
  "Ann Lee", "annlee", "ANN LEE", "AnnLee", "ann  lee", "Dan Poole", "dan poole", "Dan", "dan", "DAN", "Old Tova", "old tova",
  "OldTova", "Tova V", "tova v", "Marv", "Nobody", "", " ", "Café", "café", "CAFÉ", "Cafe",
];

// ---- the policies, as they were ----

/** memory/observations.ts addObservations: exact; else the one apart from case and spaces; else merged. */
async function oldObservationPolicy(name: string): Promise<{ id: number; name: string; attachedTo: string | null; merged: MergedName | null } | null> {
  const exact = await dbOf(t.env).one(`SELECT id FROM entities WHERE name = $1`, [name]);
  if (exact) return { id: Number(exact.id), name, attachedTo: null, merged: null };
  const rows = await dbOf(t.env).many(`
    SELECT id, name FROM entities
    WHERE name <> $1
      AND lower(regexp_replace(name, '[[:space:]]+', '', 'g')) = lower(regexp_replace($2, '[[:space:]]+', '', 'g'))
    ORDER BY id
    LIMIT 2
  `, [name, name]);
  const found = rows as Array<Record<string, unknown>>;
  if (found.length === 1) return { id: Number(found[0].id), name: String(found[0].name), attachedTo: String(found[0].name), merged: null };
  const merged = await mergedInto(t.env, name);
  return merged ? { id: merged.id, name: merged.name, attachedTo: null, merged } : null;
}

/** memory/entities.ts writeEntity: the merge, and nothing else (the upsert is by exact name). */
const oldEntityWritePolicy = (name: string) => mergedInto(t.env, name);

/** tools/mind/search.ts entityFilterMerged: a live name in any case ends it; else the merge. */
async function oldFilterPolicy(name: string): Promise<MergedName | null> {
  const live = await dbOf(t.env).one(`SELECT 1 FROM entities WHERE lower(name) = lower($1) LIMIT 1`, [name]);
  return live ? null : mergedInto(t.env, name);
}

/** shared/thread-entities.ts resolveEntityNames, the whole function as it was. */
async function oldThreadPolicy(names: string[]): Promise<{ ids: number[]; unknown: string[] }> {
  const out: number[] = [];
  const unknown: string[] = [];
  const wanted = names.map((raw) => raw.trim()).filter(Boolean);
  if (!wanted.length) return { ids: out, unknown };
  const found = (await dbOf(t.env).many(`SELECT e.id FROM unnest($1::text[]) WITH ORDINALITY AS u(name, ord)
     LEFT JOIN LATERAL (SELECT id FROM entities WHERE lower(name) = lower(u.name) ORDER BY id LIMIT 1) e ON true
     ORDER BY u.ord`, [wanted]));
  wanted.forEach((name, i) => {
    const id = found[i]?.id;
    if (id === null || id === undefined) { unknown.push(name); return; }
    if (!out.includes(Number(id))) out.push(Number(id));
  });
  return { ids: out, unknown };
}

test("the observation write's policy: exact, then apart from case and spaces, then merged", async () => {
  for (const name of NAMES) {
    const was = await oldObservationPolicy(name);
    const now = await resolveEntity(t.env, name, { live: ["exact", "case-and-space"], alias: true });
    const mapped = now && { id: now.id, name: now.name, attachedTo: now.via === "case-and-space" ? now.name : null, merged: now.merged };
    assert.deepEqual(mapped, was, JSON.stringify(name));
  }
});

test("the entity write's policy: only the merge", async () => {
  for (const name of NAMES) {
    const was = await oldEntityWritePolicy(name);
    const now = await resolveEntity(t.env, name, { live: [], alias: true });
    assert.deepEqual(now?.merged ?? null, was, JSON.stringify(name));
    assert.equal(now === null, was === null, JSON.stringify(name));
  }
});

test("the search filter's policy: a live name in any case ends it, else the merge", async () => {
  for (const name of NAMES) {
    const was = await oldFilterPolicy(name);
    const now = (await resolveEntity(t.env, name, { live: ["case"], alias: true }))?.merged ?? null;
    assert.deepEqual(now, was, JSON.stringify(name));
  }
});

test("the thread tags' policy: apart from case, the lowest id, many at once, no alias", async () => {
  const groups = [NAMES, ["Tova", "TOVA", "Sorrel", "Nobody"], ["  Ann Lee  ", "ann lee", ""], [], ["Old Tova", "Dan"]];
  for (const g of groups) assert.deepEqual(await resolveEntityNames(dbOf(t.env), g), await oldThreadPolicy(g), JSON.stringify(g));
});

test("the steps, one at a time", async () => {
  const via = async (name: string, live: Array<"exact" | "case" | "case-and-space">, alias = false) => {
    const r = await resolveEntity(t.env, name, { live, alias });
    return r && `${r.via}:${r.name}`;
  };
  assert.equal(await via("Tova", ["exact"]), "exact:Tova");
  assert.equal(await via("TOVA", ["exact"]), null);
  assert.equal(await via("TOVA", ["case"]), "case:Tova", "the lowest id among Tova and tova");
  assert.equal(await via("Tova  Lusk", ["exact", "case"]), null, "two spaces is not a case difference");
  assert.equal(await via("Tova  Lusk", ["case-and-space"]), "case-and-space:Tova Lusk");
  assert.equal(await via("ann lee", ["case-and-space"]), null, "Ann Lee and AnnLee both fit: ambiguous, so neither");
  assert.equal(await via("Dan  Poole", ["case-and-space"]), "case-and-space:Dan Poole");
  assert.equal(await via("Old Tova", ["exact", "case", "case-and-space"]), null);
  assert.equal(await via("Old Tova", ["exact", "case", "case-and-space"], true), "merged:Tova Lusk");
  assert.equal(await via("Sorrel", [], true), null, "a live entity has the name exactly, so the alias is not asked");
});
