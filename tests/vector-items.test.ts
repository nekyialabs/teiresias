import assert from "node:assert/strict";
import { test } from "node:test";

import { journalVectorItem } from "../src/memory/journals";
import { entityVectorItem, entityVectorText } from "../src/shared/entity-vector";
import { WORKERS_EMBEDDING_MODEL, modelOfVector } from "../src/shared/embedding-models";
import { tagForTests } from "./helpers/tag";

const vec = () => tagForTests([0.25, 0.5]);

// These pin the words and metadata the writers (mind_write,
// mind_edit, the reflection pass) have always produced, now built in one place
// each and shared with the daemon's backfill.

test("a journal entry's vector item: the entry, its date, when it was added, its emotion cleaned", () => {
  const item = journalVectorItem({ id: 7, entry: "a quiet day", entryDate: "2026-10-11", emotion: "calm!", addedAt: "2026-10-11T09:00:00.000Z" }, vec());
  assert.equal(item.id, "journal-7");
  assert.equal(item.model, WORKERS_EMBEDDING_MODEL);
  assert.deepEqual(item.metadata, {
    source: "journal", title: "2026-10-11", content: "a quiet day", added_at: "2026-10-11T09:00:00.000Z", emotion: "calm",
  });
  const bare = journalVectorItem({ id: 8, entry: "x", entryDate: "2026-10-11", addedAt: "t" }, vec());
  assert.deepEqual(bare.metadata, { source: "journal", title: "2026-10-11", content: "x", added_at: "t" });
});

test("a reflection's vector item carries its journal_type and neither added_at nor emotion", () => {
  const item = journalVectorItem({ id: 9, entry: "a pattern", entryDate: "2026-10-11", emotion: "calm", journalType: "reflection", addedAt: "t" }, vec());
  assert.deepEqual(item.metadata, { source: "journal", title: "2026-10-11", content: "a pattern", journal_type: "reflection" });
});

test("an entity's vector: the words, and the item", () => {
  const e = { id: 3, name: "Maud", entity_type: "person", primary_context: "home" };
  assert.equal(entityVectorText(e), "Maud is a person. Primary context: home");
  const item = entityVectorItem(e, vec(), "2026-10-11T00:00:00.000Z");
  assert.equal(item.id, "entity-3");
  assert.equal(modelOfVector(item.values), WORKERS_EMBEDDING_MODEL);
  assert.deepEqual(item.metadata, { source: "entity", name: "Maud", entity_type: "person", context: "home", updated_at: "2026-10-11T00:00:00.000Z" });
});

