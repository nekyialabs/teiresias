// One order of priorities for every reader (fix plan PR 10; audits 4#3, 7#8, 3#5): critical, urgent, high, medium, low.
// Ground once sorted urgent and critical with low and gave them low's marker; the Room showed a decayed "high" as high while the
// mind was told medium.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { THREAD_PRIORITIES, THREAD_PRIORITY_DECAY_DAYS } from "../src/shared/constants";
import { isPressing, priorityOrderSql, priorityRank } from "../src/memory/thread-areas";
import { startWorld, type World } from "./helpers/screens-world";

test("priorityRank: critical 1 to low 5; missing is medium; unknown last", () => {
  assert.deepEqual(["critical", "urgent", "high", "medium", "low"].map(priorityRank), [1, 2, 3, 4, 5]);
  assert.equal(priorityRank(null), priorityRank("medium"));
  assert.equal(priorityRank("whatever"), THREAD_PRIORITIES.length + 1);
  assert.deepEqual(["critical", "urgent", "high", "medium", "low"].map(isPressing), [true, true, true, false, false]);
  assert.match(priorityOrderSql(), /^CASE COALESCE\(priority, 'medium'\) WHEN 'critical' THEN 1 WHEN 'urgent' THEN 2 WHEN 'high' THEN 3 WHEN 'medium' THEN 4 WHEN 'low' THEN 5 ELSE 6 END$/);
});

let w: World;
before(async () => { w = await startWorld(); });
after(async () => { await w.stop(); });
const room = async () => {
  const r = await w.get(`/api/admin/pride/mind/${w.slug.toLowerCase()}/room`);
  assert.equal(r.status, 200, r.text.slice(0, 300));
  return r.body;
};
const q = (sql: string, params: unknown[] = []) => w.base.db.query(sql, params);

test("the Room: with thread_areas on, a high thread untouched three weeks shows and sorts as medium, and says what it was", async () => {
  await q(`DELETE FROM threads`);
  const old = `now() - interval '${THREAD_PRIORITY_DECAY_DAYS + 9} days'`;
  await q(`INSERT INTO threads (id, thread_type, content, priority, status, created_at, updated_at, priority_set_at) VALUES
    ('old-high', 'task', 'old high', 'high', 'active', ${old}, ${old}, ${old}),
    ('fresh-med', 'task', 'fresh medium', 'medium', 'active', now() - interval '1 day', now(), now()),
    ('crit', 'task', 'critical one', 'critical', 'active', ${old}, ${old}, ${old}),
    ('low', 'task', 'low one', 'low', 'active', now(), now(), now())`);

  // Off: the stored priority, in the one order.
  let threads = (await room()).carrying.threads;
  assert.deepEqual(threads.map((t: { id: string; priority: string }) => `${t.id}:${t.priority}`), ["crit:critical", "old-high:high", "fresh-med:medium", "low:low"]);
  assert.ok(threads.every((t: { stored_priority: unknown }) => t.stored_priority === null));

  await q(`INSERT INTO mind_settings (key, value) VALUES ('thread_areas', 'true') ON CONFLICT (key) DO UPDATE SET value = 'true'`);
  try {
    threads = (await room()).carrying.threads;
    // Critical never decays; the old high is medium now, and sorts after the fresher medium (newest opened first within a rank).
    assert.deepEqual(threads.map((t: { id: string; priority: string }) => `${t.id}:${t.priority}`), ["crit:critical", "fresh-med:medium", "old-high:medium", "low:low"]);
    const decayed = threads.find((t: { id: string }) => t.id === "old-high");
    assert.equal(decayed.stored_priority, "high");
    assert.equal(decayed.decayed_from_days, THREAD_PRIORITY_DECAY_DAYS + 9);
  } finally {
    await q(`DELETE FROM mind_settings WHERE key = 'thread_areas'`);
  }
});
