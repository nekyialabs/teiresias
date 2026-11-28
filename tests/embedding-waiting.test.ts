import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { startTestDb, type TestDb } from './helpers/test-db';
import { buildLexicalUnionSql } from '../src/vectors';
import { WORKERS_EMBEDDING_MODEL } from '../src/shared/embedding-models';
import { dbOf } from "../src/db";
import { vectorDelete, vectorLexical, vectorUpsert } from "../src/vectors";

// bugs.md 18: word search used to anti-join every observation and journal
// against embeddings on each search to find the rows with no vector yet.
// embedding_waiting lists them, kept by triggers; search starts from
// that list and still confirms against embeddings.

let t: TestDb;
before(async () => { t = await startTestDb(); });
after(async () => { await t.stop(); });

const vec = Array(768).fill(0.1);
const embed = (id: string, content: string) => vectorUpsert(dbOf(t.env), [{ id, values: vec, model: WORKERS_EMBEDDING_MODEL, metadata: { source: 'x', content } }]);
const listed = async () => (await t.db.query<{ k: string }>(`SELECT source_type || ':' || source_key AS k FROM embedding_waiting ORDER BY 1`)).rows.map((r) => r.k);
const found = async (words: string, kinds?: string[]) =>
  (await vectorLexical(dbOf(t.env), words, { topK: 20, ...(kinds ? { filter: { sourceTypes: kinds } } : {}) })).matches.map((m) => m.id).sort();

test('every kind that word search projects is listed when its row is written, and leaves the list when its vector lands', async () => {
  await t.db.exec(`INSERT INTO entities(id,name,entity_type) VALUES(1,'Wren','person');
    INSERT INTO observations(id,entity_id,content) VALUES(1,1,'tansy lantern one'),(2,1,'tansy lantern two');
    INSERT INTO journals(id,content,entry_date) VALUES(1,'tansy lantern journal','2026-10-20');
    INSERT INTO images(id,path,description) VALUES(1,'a.jpg','tansy lantern image');
    INSERT INTO threads(id,thread_type,content,status) VALUES('th-1','intention','tansy lantern thread','active');
    INSERT INTO identity(id,section,content) VALUES(1,'texture.test','tansy lantern spine');
    INSERT INTO events(id,title,gist,known_as,written_by) VALUES(1,'tansy lantern','a gist','lived','self');
    INSERT INTO dreams(id,dream_date,content) VALUES(1,'2026-10-20','tansy lantern dream');`);
  assert.deepEqual(await listed(), ['dream:1', 'event:1', 'identity:1', 'image:1', 'journal:1', 'observation:1', 'observation:2', 'thread:th-1']);
  // Word search sees seven with no vector between them: a stored image is listed by the trigger, but not projected
  // (the image feature is removed; its rows stay).
  assert.equal((await found('tansy lantern')).length, 7);

  for (const id of ['obs-1-1', 'journal-1', 'img-1', 'thread-th-1', 'identity-1', 'event-1', 'dream-1']) await embed(id, 'tansy lantern');
  assert.deepEqual(await listed(), ['observation:2']);
  // Once embedded a row is found once, from its vector row; only the waiting one is projected.
  const ids = await found('tansy lantern');
  assert.equal(ids.length, 8);
  assert.equal(new Set(ids).size, 8);

  // An edit that re-embeds (the upsert's update branch) lists nothing.
  await embed('obs-1-1', 'tansy lantern edited');
  assert.deepEqual(await listed(), ['observation:2']);
});

test('a merge that changes a vector id, a second vector, and a deleted vector keep the list true', async () => {
  // A merge renames the vector: the observation is still embedded.
  await t.db.exec(`UPDATE embeddings SET id = 'obs-9-1' WHERE id = 'obs-1-1'`);
  assert.deepEqual(await listed(), ['observation:2']);
  // The vector goes: the observation waits again, and is found by words again.
  await t.db.exec(`DELETE FROM embeddings WHERE id = 'obs-9-1'`);
  assert.deepEqual(await listed(), ['observation:1', 'observation:2']);
  assert.deepEqual(await found('tansy lantern one', ['observation']), ['obs-1-1']);

  // Two vectors for one observation (the new id written before the old goes): the first delete lists it
  // without asking whether the other vector is left (two concurrent deletes would each still see the other,
  // review 20 Oct). That entry is a stale candidate: word search confirms against embeddings and shows it once.
  await embed('obs-1-1', 'tansy lantern one');
  await embed('obs-9-1', 'tansy lantern one');
  assert.deepEqual(await listed(), ['observation:2']);
  await t.db.exec(`DELETE FROM embeddings WHERE id = 'obs-1-1'`);
  assert.deepEqual(await listed(), ['observation:1', 'observation:2']);
  assert.deepEqual(await found('tansy lantern one', ['observation']), ['obs-9-1']);
  await t.db.exec(`DELETE FROM embeddings WHERE id = 'obs-9-1'`);
  assert.deepEqual(await listed(), ['observation:1', 'observation:2']);
  await embed('obs-1-1', 'tansy lantern one');

  // The carried kinds go and come back with their vectors (the sweeps delete them when a thread resolves).
  await vectorDelete(dbOf(t.env), ['thread-th-1', 'identity-1', 'event-1', 'dream-1', 'img-1']);
  assert.deepEqual(await listed(), ['dream:1', 'event:1', 'identity:1', 'image:1', 'observation:2', 'thread:th-1']);
  await embed('thread-th-1', 'tansy lantern'); await embed('identity-1', 'tansy lantern'); await embed('event-1', 'tansy lantern');
  await embed('dream-1', 'tansy lantern'); await embed('img-1', 'tansy lantern');
  assert.deepEqual(await listed(), ['observation:2']);
});

test('deleting a row takes it off the list in either order of the two deletes; a cascade too', async () => {
  await t.db.exec(`INSERT INTO journals(id,content,entry_date) VALUES(2,'sorrel kettle','2026-10-20'),(3,'sorrel kettle too','2026-10-20')`);
  await embed('journal-2', 'sorrel kettle'); await embed('journal-3', 'sorrel kettle too');
  // Vector first, then the row: it was listed in between, and the row's delete clears it.
  await t.db.exec(`DELETE FROM embeddings WHERE id = 'journal-2'; DELETE FROM journals WHERE id = 2`);
  // Row first, then the vector: the vector's delete finds no row and lists nothing.
  await t.db.exec(`DELETE FROM journals WHERE id = 3; DELETE FROM embeddings WHERE id = 'journal-3'`);
  assert.deepEqual(await listed(), ['observation:2']);

  await t.db.exec(`INSERT INTO entities(id,name,entity_type) VALUES(3,'Sedge','person');
    INSERT INTO observations(id,entity_id,content) VALUES(30,3,'sorrel kettle a'),(31,3,'sorrel kettle b')`);
  assert.deepEqual(await listed(), ['observation:2', 'observation:30', 'observation:31']);
  await t.db.exec(`DELETE FROM entities WHERE id = 3`);
  assert.deepEqual(await listed(), ['observation:2']);
});

test('vectors of other kinds, and ids the key cannot read, are neither listed nor in the way', async () => {
  await embed('entity-1', 'Wren');
  await t.db.exec(`INSERT INTO embeddings(id,source_type,source_id,embedding,content) VALUES('journal-xyz','journal',0,array_fill(0.1::real, ARRAY[768])::vector,'junk'),
    ('journal-99999999999999999999','journal',0,array_fill(0.1::real, ARRAY[768])::vector,'junk'),('lesson-1','lesson',1,array_fill(0.1::real, ARRAY[768])::vector,'junk')`);
  await t.db.exec(`UPDATE embeddings SET source_id = 5 WHERE id = 'journal-xyz'`);
  await t.db.exec(`DELETE FROM embeddings WHERE id IN ('entity-1','journal-xyz','journal-99999999999999999999','lesson-1')`);
  assert.deepEqual(await listed(), ['observation:2']);
});

test('word search starts from the list but confirms against embeddings: a stale entry shows nothing, a missing one is made good by the rebuild', async () => {
  await t.db.exec(`INSERT INTO embedding_waiting(source_type,source_key) VALUES('observation','1'),('journal','1'),('thread','th-1'),('image','1')`);
  // Observation 1, journal 1, the thread and image 1 all have vectors: found once each, not twice.
  const ids = await found('tansy lantern', ['observation', 'journal', 'thread', 'image']);
  assert.deepEqual(ids, ['img-1', 'journal-1', 'obs-1-1', 'obs-1-2', 'thread-th-1']);
  await t.db.exec(`DELETE FROM embedding_waiting WHERE source_key IN ('1', 'th-1')`);

  // The search reads the list: a waiting row that is not on it is not projected...
  await t.db.exec(`DELETE FROM embedding_waiting WHERE source_type = 'observation' AND source_key = '2'`);
  assert.deepEqual(await found('tansy lantern two', ['observation']), []);
  // ...and the rebuild puts it back from the tables.
  const n = (await t.db.query<{ n: number }>(`SELECT embedding_waiting_rebuild()::int AS n`)).rows[0].n;
  assert.equal(n, 1);
  assert.deepEqual(await listed(), ['observation:2']);
  assert.deepEqual(await found('tansy lantern two', ['observation']), ['obs-1-2']);
});

test('the search does not scan the memory tables: the plan starts from the list', async () => {
  await t.db.exec(`INSERT INTO entities(id,name,entity_type) VALUES(50,'Bulk','person');
    INSERT INTO observations(id,entity_id,content) SELECT 1000 + g, 50, 'bulk row ' || g FROM generate_series(1, 3000) g;
    INSERT INTO journals(id,content,entry_date) SELECT 1000 + g, 'bulk journal ' || g, '2026-10-20' FROM generate_series(1, 3000) g;
    INSERT INTO embeddings(id,source_type,source_id,embedding,content)
      SELECT 'obs-50-' || (1000 + g), 'observation', 1000 + g, array_fill(0.1::real, ARRAY[768])::vector, 'bulk row ' || g FROM generate_series(1, 3000) g;
    INSERT INTO embeddings(id,source_type,source_id,embedding,content)
      SELECT 'journal-' || (1000 + g), 'journal', 1000 + g, array_fill(0.1::real, ARRAY[768])::vector, 'bulk journal ' || g FROM generate_series(1, 3000) g;
    ANALYZE;`);
  // Everything bulk has a vector; the few rows from before wait or not as they did.
  assert.deepEqual(await listed(), ['observation:2']);
  const built = buildLexicalUnionSql('lantern', { topK: 10, filter: { sourceTypes: ['observation', 'journal'] } })!;
  const after = (await t.db.query<{ 'QUERY PLAN': string }>(`EXPLAIN ${built.sql}`, built.params as unknown[])).rows.map((r) => r['QUERY PLAN']).join('\n');
  assert.match(after, /embedding_waiting/);
  assert.doesNotMatch(after, /Seq Scan on (observations|journals)/);
  assert.doesNotMatch(after, /Parallel Seq Scan on (observations|journals)/);
  assert.deepEqual(await found('lantern two', ['observation']), ['obs-1-2']);
});

test('the list is kept by one trigger on each source table and one on embeddings', async () => {
  const names = (await t.db.query<{ tgname: string }>(`SELECT tgname FROM pg_trigger WHERE tgname LIKE '%\_keep\_waiting' AND NOT tgisinternal ORDER BY 1`)).rows.map((r) => r.tgname);
  assert.deepEqual(names, ['dreams_keep_waiting', 'embeddings_keep_waiting', 'events_keep_waiting', 'identity_keep_waiting',
    'images_keep_waiting', 'journals_keep_waiting', 'observations_keep_waiting', 'threads_keep_waiting']);
});
