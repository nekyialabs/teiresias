// Two things the Home card used to stay quiet about:
//   - a mind the daemon has never ticked for (tick_late only ever looked at the last tick, so "never" said nothing);
//   - a mind still set to an embedder its service retires (the 300m model, retired 20 Nov 2026), while it sends its words out.
// Each is read from the invented world (tests/helpers/screens-world.ts) with the clock stood still, so the dates hold.
import assert from "node:assert/strict";
import { test } from "node:test";

import { checkEmbedder } from "../src/install/doctor";
import { RETIRING_EMBEDDING_PROVIDERS, retirementOf } from "../src/shared/embedding-providers";
import { startWorld, type World } from "./helpers/screens-world";

const AFTER = "2026-11-27T12:00:00Z";
const BEFORE = "2026-11-10T12:00:00Z";

async function homeOf(w: World): Promise<{ attention: Array<{ kind: string; text: string }>; last_tick: unknown }> {
  const r = await w.get(`/api/admin/pride/mind/${w.slug.toLowerCase()}/home`);
  assert.equal(r.status, 200, r.text.slice(0, 300));
  return r.body;
}

const kinds = (home: { attention: Array<{ kind: string }> }) => home.attention.map((a) => a.kind);

test("retirementOf: the 300m model retires on 20 Nov 2026 and moves to the default; anything else is not retiring", () => {
  assert.deepEqual(Object.keys(RETIRING_EMBEDDING_PROVIDERS), ["workers"]);
  const before = retirementOf("workers", new Date(BEFORE));
  assert.equal(before?.retired, false);
  assert.equal(before?.moveTo, "workers-gemma-2");
  assert.equal(retirementOf("workers", new Date("2026-11-20T00:00:00Z"))?.retired, true, "retired from the first moment of the day");
  assert.equal(retirementOf("workers", new Date(AFTER))?.retired, true);
  assert.equal(retirementOf("workers-gemma-2"), null);
  assert.equal(retirementOf("no-such"), null);
  assert.equal(retirementOf(null), null);
  assert.equal(retirementOf(42), null);
});

test("home: a mind whose daemon has never ticked is flagged once its database is older than the late bar", async (c) => {
  c.mock.timers.enable({ apis: ["Date"], now: new Date(AFTER).getTime() });
  const w = await startWorld();
  try {
    await w.base.db.query(`DELETE FROM night_log`);
    // Just made: the first tick is still to come, so nothing to look at.
    const fresh = await homeOf(w);
    assert.equal(fresh.last_tick, null);
    assert.ok(!kinds(fresh).includes("tick_never"), "a mind made a moment ago is not flagged");
    assert.ok(!kinds(fresh).includes("tick_late"));

    // Made three hours ago and still no tick.
    await w.base.db.query(`UPDATE schema_migrations SET applied_at = $1`, [new Date(Date.parse(AFTER) - 3 * 3600_000).toISOString()]);
    const old = await homeOf(w);
    const never = old.attention.find((a) => a.kind === "tick_never");
    assert.ok(never, `tick_never in ${kinds(old).join(", ")}`);
    assert.match(never.text, /^The daemon has never ticked for this mind \(its database was made 3 h 0 min ago\)\.$/);
  } finally {
    await w.stop();
  }
});

test("home: a mind with ticks is never flagged as never ticked, however old", async (c) => {
  c.mock.timers.enable({ apis: ["Date"], now: new Date(AFTER).getTime() });
  const w = await startWorld();
  try {
    await w.base.db.query(`UPDATE schema_migrations SET applied_at = $1`, [new Date(Date.parse(AFTER) - 30 * 86400_000).toISOString()]);
    assert.ok(!kinds(await homeOf(w)).includes("tick_never"));
  } finally {
    await w.stop();
  }
});

test("home: a mind on the retired 300m embedder is told so, with the move; off, or on the default, it is not", async (c) => {
  c.mock.timers.enable({ apis: ["Date"], now: new Date(AFTER).getTime() });
  const w = await startWorld();
  try {
    assert.ok(!kinds(await homeOf(w)).includes("embedder_retiring"), "the world is on the default embedder");

    await w.base.db.query(`INSERT INTO mind_settings (key, value) VALUES ('embedding_provider', '"workers"') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
    const on = await homeOf(w);
    const item = on.attention.find((a) => a.kind === "embedder_retiring");
    assert.ok(item, `embedder_retiring in ${kinds(on).join(", ")}`);
    assert.match(item.text, /@cf\/google\/embeddinggemma-300m\) was retired on 20 Nov 2026/);
    assert.match(item.text, new RegExp(`teiresias embedder move --mind ${w.slug} --to workers-gemma-2`));

    await w.base.db.query(`UPDATE mind_settings SET value = 'false' WHERE key = 'external_embedding'`);
    assert.ok(!kinds(await homeOf(w)).includes("embedder_retiring"), "a mind that keeps its words at home does not use the embedder");
  } finally {
    await w.stop();
  }
});

test("home: before the day, the same mind is told the day to move by", async (c) => {
  c.mock.timers.enable({ apis: ["Date"], now: new Date(BEFORE).getTime() });
  const w = await startWorld();
  try {
    await w.base.db.query(`INSERT INTO mind_settings (key, value) VALUES ('embedding_provider', '"workers"') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
    const item = (await homeOf(w)).attention.find((a) => a.kind === "embedder_retiring");
    assert.ok(item);
    assert.match(item.text, /is retired on 20 Nov 2026\. Move it before then/);
  } finally {
    await w.stop();
  }
});

test("doctor: a warn for a mind on a retiring embedder that sends its words out, and no line otherwise", () => {
  const now = new Date(AFTER);
  const check = checkEmbedder("Wren", "WREN", "workers", true, now);
  assert.equal(check?.status, "warn");
  assert.equal(check?.id, "embedder:Wren");
  assert.match(check!.line, /retired on 20 Nov 2026/);
  assert.match(check!.line, /teiresias embedder move --mind WREN --to workers-gemma-2/);
  assert.equal(checkEmbedder("Wren", "WREN", "workers", false, now), null, "embedding kept at home");
  assert.equal(checkEmbedder("Wren", "WREN", "workers-gemma-2", true, now), null);
  assert.equal(checkEmbedder("Wren", "WREN", null, true, now), null, "no setting is the default");
});
