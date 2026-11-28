import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { startTestDb, type TestDb } from './helpers/test-db';
import { upsertObservationVector } from '../src/shared/observation-vector';
import { handleMindSearch } from '../src/tools/mind/search';
import { searchHybrid } from '../src/shared/mind-helpers';
import { WORKERS_EMBEDDING_MODEL } from '../src/shared/embedding-models';
import { ANALYSIS_CHANNEL_OPENING, leakedDreamSql } from '../src/shared/leaked-dream';
import { dbOf } from "../src/db";
import { vectorLexical, vectorUpsert } from "../src/vectors";

const isLeakedDream = (content: string): boolean => ANALYSIS_CHANNEL_OPENING.test(content);

let t: TestDb;
before(async () => { t = await startTestDb({MIND_API_KEY:'test-image-signing-key'}); });
after(async () => { await t.stop(); });

test('a committed observation whose embed failed is word searchable without a vector', async () => {
  await t.db.exec("INSERT INTO entities(id,name,entity_type) VALUES(101,'Maud','person'); INSERT INTO observations(id,entity_id,content) VALUES(101,101,'quartz lantern');");
  await assert.rejects(upsertObservationVector(t.env, { entityId:101, observationId:101, entityName:'Maud', content:'quartz lantern', context:'default', weight:'medium', certainty:'believed', source:'conversation', addedAt:new Date().toISOString() }, async () => { throw new Error('embedding service down'); }));
  assert.equal((await t.db.query<{n:number}>('SELECT count(*)::int n FROM embeddings')).rows[0].n, 0);
  const hits = await vectorLexical(dbOf(t.env), 'quartz lantern', {topK:10, embedding: Array(768).fill(0.1), embeddingModel:WORKERS_EMBEDDING_MODEL});
  assert.equal(hits.matches.length, 1);
  assert.equal(hits.matches[0].id, 'obs-101-101');
  assert.equal(hits.matches[0].similarity, undefined);
  assert.equal(hits.matches[0].metadata.entity, 'Maud');
});

test('kept-home hybrid search marks an unembedded hit as words, and later embedding does not duplicate it', async () => {
  await t.db.exec("INSERT INTO mind_settings(key,value) VALUES('external_embedding','false') ON CONFLICT(key) DO UPDATE SET value='false';");
  const result = await searchHybrid(t.env, 'quartz lantern', 10, {sourceTypes:['observation']});
  assert.equal(result.matches.length, 1);
  assert.equal(result.matches[0].wordMatch, true);
  assert.equal(result.keptHome, true);
  await vectorUpsert(dbOf(t.env), [{id:'obs-101-101',values:Array(768).fill(0.1),model:WORKERS_EMBEDDING_MODEL,metadata:{source:'observation',entity:'Maud',content:'quartz lantern'}}]);
  const indexed = await vectorLexical(dbOf(t.env), 'quartz lantern', {topK:10});
  assert.equal(indexed.matches.length,1);
});

test('unembedded records retain filters, reflection provenance and carried-row eligibility', async () => {
  await t.db.exec(`INSERT INTO journals(content,entry_date,journal_type) VALUES('opal compass','2026-10-13','reflection');
    INSERT INTO threads(id,thread_type,content,status) VALUES('test-open','intention','opal compass','active'),('test-resolved','intention','opal compass','resolved');
    INSERT INTO identity(section,content) VALUES('fears.test','opal compass'),('core.values.test','opal compass');
    INSERT INTO observations(entity_id,content,archived_at) VALUES(101,'opal compass',NOW());`);
  const hits = await vectorLexical(dbOf(t.env), 'opal compass',{topK:20});
  assert.equal(hits.matches.length,4);
  const reflection = hits.matches.find(m=>m.metadata.source==='journal')!;
  assert.equal(reflection.metadata.journal_type,'reflection');
  assert.deepEqual((await vectorLexical(dbOf(t.env), 'opal compass',{topK:20,filter:{sourceTypes:['thread']}})).matches.map(m=>m.id),['thread-test-open']);
  const archived = await vectorLexical(dbOf(t.env), 'opal compass',{topK:20,filter:{archivedObservationsOnly:true}});
  assert.equal(archived.matches.length,1);
  assert.equal(archived.matches[0].metadata.source,'observation');
});

test('remaining content-bearing vector kinds are visible with matching IDs and metadata', async () => {
  await t.db.exec(`INSERT INTO entities(id,name,entity_type) VALUES(102,'sapphire','concept');
    INSERT INTO images(id,path,description,entity_id) VALUES(102,'test.jpg','sapphire',102);
    INSERT INTO dreams(id,dream_date,content) VALUES(102,'2026-10-13','sapphire');
    INSERT INTO events(id,title,gist,known_as,written_by) VALUES(102,'sapphire','silent river','lived','self');`);
  const hits = await vectorLexical(dbOf(t.env), 'sapphire',{topK:10});
  // A stored image is kept but not projected: the image feature is removed until it is rebuilt.
  assert.deepEqual(hits.matches.map(m=>m.id).sort(),['dream-102','event-102']);
  assert.equal(hits.matches.find(m=>m.id==='event-102')!.metadata.content,'sapphire\nsilent river');
  assert.equal((await vectorLexical(dbOf(t.env), 'silent river',{topK:10,filter:{sourceTypes:['event']}})).matches.length,1);
  const rendered = await handleMindSearch(t.env, {query:'sapphire'});
  assert.doesNotMatch(rendered, /img-102/);
});

test('dreams follow the sweep and the leak check: flagged-done and leaked ones are not projected', async () => {
  const leaks = ['analysisWe need to compose a dream about heliotrope', '<|start|>assistant<|channel|>analysis<|message|>heliotrope plan', '  analysis\nheliotrope notes'];
  const fine = 'Analysis of the heliotrope tide';
  for (const c of leaks) assert.equal(isLeakedDream(c), true);
  assert.equal(isLeakedDream(fine), false);
  for (const [i, c] of [...leaks, fine].entries()) await t.db.query("INSERT INTO dreams(id,dream_date,content) VALUES($1,'2026-10-13',$2)", [200 + i, c]);
  await t.db.exec("INSERT INTO dreams(id,dream_date,content,vectorized_at) VALUES(210,'2026-10-13','heliotrope done',NOW())");
  const hits = await vectorLexical(dbOf(t.env), 'heliotrope', {topK: 10});
  assert.deepEqual(hits.matches.map(m => m.id), ['dream-203']);
  // The SQL leak test agrees with the JS one on every shape, and is case sensitive like it.
  for (const c of [...leaks, fine, 'analysiswe lower case', 'Analysis\nupper']) {
    const row = (await t.db.query<{leaked: boolean}>(`SELECT ${leakedDreamSql('$1::text')} AS leaked`, [c])).rows[0];
    assert.equal(row.leaked, isLeakedDream(c), c);
  }
});

test('stored images are not projected, archived or not, whatever words are asked', async () => {
  await t.db.exec(`INSERT INTO entities(id,name,entity_type) VALUES(220,'Marigold','person');
    INSERT INTO images(id,path,description,context,emotion,entity_id) VALUES(220,'a.jpg','a quiet lake','wintering','serene',220);
    INSERT INTO images(id,path,description,entity_id,archived_at) VALUES(221,'b.jpg','a quiet lake',220,NOW());
    INSERT INTO images(id,path,description) VALUES(222,'c.jpg','   ');`);
  const ids = async (word: string) => (await vectorLexical(dbOf(t.env), word, {topK: 10, filter: {sourceTypes: ['image']}})).matches.map(m => m.id);
  for (const word of ['quiet lake', 'marigold', 'wintering', 'serene']) assert.deepEqual(await ids(word), [], word);
});

test('superseded and expired observations are dropped from mind_search as embedded ones are; include_expired brings them back', async () => {
  await t.db.exec(`INSERT INTO entities(id,name,entity_type) VALUES(230,'Wren','person');
    INSERT INTO observations(id,entity_id,content) VALUES(230,230,'cobalt kettle live'),(231,230,'cobalt kettle replaced'),(232,230,'cobalt kettle lapsed'),(233,230,'cobalt kettle embedded replaced'),(234,230,'cobalt kettle embedded lapsed');
    UPDATE observations SET superseded_by=230 WHERE id IN (231,233);
    UPDATE observations SET valid_until=NOW() - interval '1 day' WHERE id IN (232,234);`);
  for (const id of [233, 234]) {
    await vectorUpsert(dbOf(t.env), [{id: `obs-230-${id}`, values: Array(768).fill(0.1), model: WORKERS_EMBEDDING_MODEL, metadata: {source: 'observation', entity: 'Wren', content: `cobalt kettle embedded ${id}`}}]);
  }
  const shown = await handleMindSearch(t.env, {query: 'cobalt kettle'});
  assert.match(shown, /cobalt kettle live/);
  assert.doesNotMatch(shown, /replaced|lapsed/);
  const all = await handleMindSearch(t.env, {query: 'cobalt kettle', include_expired: true});
  assert.match(all, /cobalt kettle replaced/);
  assert.match(all, /cobalt kettle lapsed/);
});
