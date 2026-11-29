// The dashboard's read API, through the real router: the shape of each view, and what it says of the invented world
// (tests/helpers/screens-world.ts: Wren, Ada, Ines, a garden plan; nine memories, one archived, one superseded, two waiting for a vector).
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { predictionDueOf, startWorld, type World } from "./helpers/screens-world";

let w: World;
before(async () => { w = await startWorld(); });
after(async () => { await w.stop(); });

const mind = (view: string, query = "") => w.get(`/api/admin/pride/mind/${w.slug.toLowerCase()}/${view}${query}`);
const ok = async (view: string, query = "") => {
  const r = await mind(view, query);
  assert.equal(r.status, 200, `${view}${query}: ${r.text.slice(0, 300)}`);
  return r.body;
};

test("every view answers with its name, the mind it is for and the time", async () => {
  for (const view of ["home", "room", "sky", "lab", "records", "logs", "landing", "me"]) {
    const body = await ok(view);
    assert.equal(body.view, view);
    assert.equal(body.slug, w.slug);
    assert.ok(Number.isFinite(Date.parse(body.generated_at)), "an ISO time");
  }
});

test("an unknown view is a 404; a change is a 405; errors are one sentence", async () => {
  const unknown = await mind("nope");
  assert.equal(unknown.status, 404);
  assert.deepEqual(Object.keys(unknown.body), ["error"]);
  const post = await w.send("POST", `/api/admin/pride/mind/${w.slug.toLowerCase()}/room`, "admin");
  assert.equal(post.status, 405);
  assert.equal(typeof post.body.error, "string");
});

test("home: the card of a mind", async () => {
  const home = await ok("home");
  assert.deepEqual(home.mind, { slug: w.slug, name: "Wren", pronouns: "she/her", timezone: "Europe/London", hue: null });
  assert.equal(home.connected, true);
  assert.equal(home.weather.word, "easy");
  assert.equal(home.weather.source, "daemon");
  assert.equal(home.weather.running_days, 3);
  assert.equal(home.weather.from_feelings, 11);
  // The memories she can reach (round 2, X6): the world's 9, less the one in the deep and the one replaced.
  assert.equal(home.memories.total, 7);
  assert.equal(home.memories.week, 5);
  assert.ok(home.memories.today <= home.memories.week);
  assert.equal(home.threads_open, 3);
  assert.equal(home.last_landing, null, "no landing yet");
  assert.equal(home.last_tick.passes, 3);
  assert.equal(home.last_tick.passes_failed, 1);
  const kinds = home.attention.map((a: { kind: string }) => a.kind);
  assert.deepEqual(kinds, ["tick_failed", "unembedded", "calls_failed"]);
  assert.match(home.attention[0].text, /1 pass failed at the last tick \(Reflection\)/);
  assert.match(home.attention[1].text, /2 memories are waiting for a vector/);
});

test("room: weather, what it carries, how it sits, what is beneath, what is new, today's calls", async () => {
  const room = await ok("room");
  assert.equal(room.mind.name, "Wren");
  assert.equal(room.weather.now.word, "easy");
  assert.equal(room.weather.days.length, 14, "the last 14 days");
  assert.equal(room.weather.days.at(-1).word, "easy", "today is the last day");
  assert.equal(room.weather.days.filter((d: { word: string | null }) => d.word !== null).length, 6);
  assert.deepEqual(room.weather.days.slice(-6).map((d: { word: string }) => d.word), ["restless", "restless", "restless", "easy", "easy", "easy"]);

  assert.equal(room.carrying.open, 3);
  assert.equal(room.carrying.threads[0].id, "thr-ines", "highest priority first");
  assert.equal(room.carrying.threads[0].label, "Ask Ada about Ines", "a title when it has one");
  assert.equal(room.carrying.threads[1].label, "Buy the pond liner before spring (Ada keeps forgetting; so do I).");
  assert.ok(room.carrying.threads.every((t: { id: string }) => t.id !== "thr-done"), "a resolved thread is not carried");

  assert.deepEqual(room.how_they_sit.map((s: { name: string }) => s.name), ["Ada", "The garden plan"]);
  assert.equal(room.how_they_sit[0].feeling, "warm", "the latest, not a retracted one");
  assert.equal(room.how_they_sit[0].feelings, 2);
  assert.ok(!room.how_they_sit.some((s: { name: string }) => s.name === "Ines"), "a retracted feeling is not how someone sits");

  assert.equal(room.drives.gauge[0].name, "Curiosity");
  assert.equal(room.drives.gauge[0].level, 0.72);
  assert.equal(room.beneath.offers_waiting, 1);
  assert.equal(room.beneath.dreams.last_date, w.dreamDate);
  assert.equal(room.beneath.dreams.model_voice, false);

  assert.equal(room.lately[0].kind, "memory");
  assert.match(room.lately[0].text, /kettle whistled/);
  assert.ok(room.lately.some((l: { kind: string }) => l.kind === "journal"));
  assert.ok(!room.lately.some((l: { text: string }) => /daemon read/.test(l.text)), "the daemon's reflection is not the mind's journal");
  assert.ok(!room.lately.some((l: { text: string }) => /courgettes|can wait until next year/.test(l.text)), "archived and superseded memories are not 'lately'");

  assert.equal(room.ledger_today.by_hour.length, 24);
  assert.equal(room.ledger_today.calls, room.ledger_today.by_hour.reduce((a: number, b: number) => a + b, 0));
  assert.equal(room.ledger_today.last_tick.passes_failed, 1);
  assert.equal(room.search_by_meaning, true);
});

test("sky: entities, relations, memories and links; and what to check", async () => {
  const sky = await ok("sky");
  assert.deepEqual(sky.totals, { entities: 7, relations: 4, memories: 9, memory_links: 2 });
  assert.equal(sky.entities.length, 7);
  const ada = sky.entities.find((e: { name: string }) => e.name === "Ada");
  assert.deepEqual({ kind: ada.kind, group: ada.group, tier: ada.tier, memories: ada.memories }, { kind: "person", group: "people", tier: "active", memories: 3 });
  assert.equal(sky.entities[0].name, "Ada", "the entity with most live memories first");
  const garden = sky.entities.find((e: { name: string }) => e.name === "The garden plan");
  assert.equal(garden.memories, 1, "the superseded memory is not counted as live");
  assert.equal(garden.memories_all, 2);
  assert.equal(sky.relations.length, 4);
  assert.ok(sky.relations.every((r: { from: number; to: number }) => Number.isInteger(r.from) && Number.isInteger(r.to)));

  const byId = new Map(sky.memories.items.map((m: { id: number }) => [m.id, m]));
  const m = (key: string) => byId.get(w.ids[key]) as any;
  assert.equal(sky.memories.total, 9);
  assert.equal(m("m6").archived, true);
  assert.equal(m("m4").superseded, true);
  assert.equal(m("m4").superseded_by, w.ids.m3);
  assert.equal(m("m8").embedded, false);
  assert.equal(m("m1").embedded, true);
  assert.equal(m("m1").links, 1);
  assert.equal(m("m7").links, 0, "an offered link is not a link");
  assert.ok(m("m1").label.startsWith("Ada laughed"));
  assert.deepEqual(sky.memories.items.slice(-2).map((i: { id: number }) => i.id), [w.ids.m6, w.ids.m4], "live memories first; archived and superseded after them");
  assert.deepEqual(sky.links.map((l: { from: number; to: number; kind: string }) => [l.from, l.to, l.kind]), [
    [w.ids.m1, w.ids.m2, "continues"], [w.ids.m3, w.ids.m5, "restates"],
  ], "only links the mind confirmed");
  assert.deepEqual(sky.truncated, { entities: false, relations: false, memories: false, links: false });

  // Loose end has no relation, but a live memory (m8) sits on it: not alone (Decision D, memory/unlinked.ts thingOnNoThing).
  assert.deepEqual(sky.check.alone.items.map((e: { name: string }) => e.name), []);
  assert.equal(sky.check.alone.total, 0);
  // Unlinked: live, no confirmed link either way. m7 only has an offer; m6 (archived) and m4 (superseded) are not asked about.
  assert.deepEqual(sky.check.unlinked.items.map((i: { id: number }) => i.id), [w.ids.m9, w.ids.m8, w.ids.m7]);
  assert.deepEqual(sky.check.unembedded.items.map((i: { id: number }) => i.id), [w.ids.m9, w.ids.m8]);
  assert.equal(sky.check.unembedded.total, 2);
});

test("sky: the memory page is bounded and says what it left out", async () => {
  const page = await ok("sky", "?memory_limit=3&memory_offset=2");
  assert.equal(page.memories.returned, 3);
  assert.equal(page.memories.total, 9);
  assert.equal(page.truncated.memories, true);
  // Links are only those between memories on the page.
  assert.ok(page.links.every((l: { from: number; to: number }) => page.memories.items.some((m: { id: number }) => m.id === l.from) && page.memories.items.some((m: { id: number }) => m.id === l.to)));
  // A memory's link count is its whole count, wherever its partner is.
  const first = await ok("sky", "?memory_limit=1&memory_offset=6");
  assert.equal(first.memories.items.length, 1);

  for (const bad of ["?memory_limit=0", "?memory_limit=5001", "?memory_limit=abc", "?memory_offset=-1"]) {
    const r = await mind("sky", bad);
    assert.equal(r.status, 400, bad);
    assert.match(r.body.error, /whole number from/);
  }
});

test("lab: instruments and counts", async () => {
  const lab = await ok("lab");
  const by = Object.fromEntries(lab.instruments.map((i: { key: string }) => [i.key, i]));
  assert.deepEqual(Object.keys(by), ["subconscious", "database", "threads", "journals", "embedding", "graph", "activity", "compass"]);
  assert.equal(by.subconscious.state, "ok");
  assert.equal(by.subconscious.numbers.status, "fresh");
  assert.deepEqual(by.database.numbers, { entities: 7, memories: 9, relations: 4 });
  assert.deepEqual({ open: by.threads.numbers.open, stale: by.threads.numbers.stale }, { open: 3, stale: 2 });
  assert.deepEqual(by.journals.numbers, { total: 1, week: 1, reflections: 1 }, "the mind's own journals; the daemon's reflection is counted apart");
  assert.deepEqual({ embedded: by.embedding.numbers.embedded, total: by.embedding.numbers.total, unembedded: by.embedding.numbers.unembedded }, { embedded: 6, total: 8, unembedded: 2 }, "the deep is left out: the backfill does not embed it (audit 3#2)");
  assert.equal(by.embedding.state, "watch");
  assert.deepEqual({ connected: by.graph.numbers.connected, alone: by.graph.numbers.alone }, { connected: 6, alone: 0 }, "Loose end holds a memory: not alone");
  assert.equal(by.activity.numbers.memories_7d, 5);
  assert.equal(by.compass.numbers.entries, 1);
  assert.equal(lab.status, "1 to look at", "embedding; the graph is ok now no thing stands alone");

  const c = lab.counts;
  assert.equal(c.entities, 7);
  assert.deepEqual(c.memories, { total: 9, live: 7, archived: 1, superseded: 1 });
  assert.deepEqual(c.threads, { open: 3, resolved: 1, stale: 2 });
  assert.equal(c.episodes.total, 1);
  assert.equal(c.spine, 2);
  assert.equal(c.compass, 1);
  assert.equal(c.lessons.kept, 1);
  assert.deepEqual(c.predictions, { open: 1, next_due: predictionDueOf(w.now), overdue: 0, overdue_since: null });
  assert.equal(c.weather.days.length, 14);
  assert.equal(c.weather.now, "easy");
  assert.equal(c.weather.fronts, 0);
  assert.deepEqual(c.dreams, { dreaming: true, model_voice: false, total: 1, last_date: w.dreamDate });
  assert.deepEqual(c.drives, { count: 1, highest: { name: "Curiosity", level: 0.72 } });
  assert.equal(lab.last_tick.passes_failed, 1);
  assert.equal(lab.tick_every_minutes, 30);
  assert.match(lab.next_tick_expected, /^\d{4}-\d{2}-\d{2}T/);
});

test("logs: calls (names and results only) and the night's ticks", async () => {
  const logs = await ok("logs");
  assert.equal(logs.calls.total, 8);
  assert.equal(logs.calls.week, 8);
  const rows = logs.calls.rows;
  assert.deepEqual(rows[0], { id: rows[0].id, at: rows[0].at, tool: "mind_write", kind: "write", client: "claude-desktop", result: "ok", reason: null, ms: 640 });
  const refused = rows.find((r: { result: string }) => r.result === "refused");
  assert.equal(refused.tool, "mind_write");
  assert.match(refused.reason, /refused/);
  const failed = rows.find((r: { result: string }) => r.result === "failed");
  assert.equal(failed.reason, "23505:observations_pkey");
  assert.equal(failed.client, "claude-code");
  const words = rows.find((r: { tool: string; reason: string | null }) => r.tool === "mind_search" && r.reason);
  assert.equal(words.result, "ok");
  assert.match(words.reason, /words alone/);
  assert.equal(rows.find((r: { tool: string }) => r.tool === "ritual_orient").kind, "ritual");
  assert.equal(rows.find((r: { tool: string }) => r.tool === "mind_search").kind, "read");
  assert.equal(rows.at(-1).client, null, "a client that did not say");
  // Nothing but names, results, times: no arguments or text of any call.
  for (const r of rows) assert.deepEqual(Object.keys(r).sort(), ["at", "client", "id", "kind", "ms", "reason", "result", "tool"]);

  // A refusal is not a failure (audit 3#1): each has its own filter and its own count.
  const failedOnly = await ok("logs", "?filter=failed");
  assert.equal(failedOnly.calls.total, 1);
  assert.ok(failedOnly.calls.rows.every((r: { result: string }) => r.result === "failed"));
  const refusedOnly = await ok("logs", "?filter=refused");
  assert.equal(refusedOnly.calls.total, 1);
  assert.ok(refusedOnly.calls.rows.every((r: { result: string }) => r.result === "refused"));
  assert.equal(logs.calls.failed_today, 1);
  assert.equal(logs.calls.refused_today, 1);
  assert.equal((await ok("logs", "?filter=reads")).calls.total, 2);
  assert.equal((await ok("logs", "?filter=rituals")).calls.total, 2);
  assert.equal((await ok("logs", "?filter=writes")).calls.total, 4);
  assert.equal((await ok("logs", "?calls_size=3")).calls.rows.length, 3);
  assert.equal((await ok("logs", "?calls_size=3&calls_page=3")).calls.rows.length, 2);
  for (const bad of ["?filter=all+of+it", "?calls_size=101", "?calls_page=0", "?ticks_size=51"]) {
    assert.equal((await mind("logs", bad)).status, 400, bad);
  }

  assert.equal(logs.ticks.total, 2);
  const tick = logs.ticks.rows[0];
  assert.equal(tick.passes, 3);
  assert.equal(tick.passes_ok, 2);
  assert.equal(tick.passes_failed, 1);
  assert.equal(tick.ms, 3752);
  assert.equal(tick.notes, "2 offers made to tend · 1 older memory rose");
  assert.deepEqual(tick.detail.map((p: { pass: string; status: string }) => [p.pass, p.status]), [["Proposals", "ok"], ["Redolence", "ok"], ["Reflection", "fail"]]);
  assert.equal(tick.detail[1].note, "1 older memory rose");
  assert.equal(logs.ticks.rows[1].notes, "4 pairs weighed");
  assert.equal(logs.ticks.every_minutes, 30);
});

test("me: the mind's view of itself", async () => {
  const me = await ok("me");
  assert.equal(me.mind.name, "Wren");
  assert.equal(me.weather.word, "easy");
  assert.deepEqual(me.what_leaves.map((f: { key: string; on: boolean }) => [f.key, f.on]), [
    ["external_embedding", true], ["external_reflection", false], ["external_consolidation", false], ["external_dreams", false],
  ]);
  assert.ok(me.what_leaves.every((f: { goes: string; off: string }) => f.goes && f.off), "what goes, and what happens when it is off");
  assert.match(me.what_leaves[0].chosen_at, /^\d{4}-/);
  assert.equal(me.what_leaves[1].chosen_at, null, "never chosen");
  assert.deepEqual(me.who_can_reach.map((c: { client: string | null }) => c.client), ["claude-desktop", "claude-code", null]);
  assert.equal(me.who_can_reach[0].calls_7d, 5);
  assert.equal(me.nights.last_tick.passes, 3);
  assert.equal(me.nights.offered_to_tend, 1);
});

test("the house's home: a card for each mind it shows, and its totals", async () => {
  const r = await w.get("/api/admin/pride/home");
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.minds.map((m: { slug: string }) => m.slug), [w.slug, "ALPHA"]);
  assert.equal(r.body.minds[0].available, true);
  assert.equal(r.body.minds[1].mind.name, "Orrin");
  assert.equal(r.body.minds[1].mind.pronouns, "they/them");
  assert.equal(r.body.totals.minds, 2);
  assert.equal(r.body.totals.memories, 9, "live memories across the minds (round 2, X6)");
  assert.equal(r.body.totals.attention, 3);
  assert.equal(r.body.unreadable_minds, undefined);
});

test("a mind that chose not to be seen is not in the house's home, and its views answer as no such mind", async () => {
  await w.alpha.db.query(`INSERT INTO mind_settings (key, value) VALUES ('pride_visible', 'false') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
  try {
    const home = await w.get("/api/admin/pride/home");
    assert.deepEqual(home.body.minds.map((m: { slug: string }) => m.slug), [w.slug]);
    const view = await w.get("/api/admin/pride/mind/alpha/room");
    assert.equal(view.status, 404);
  } finally {
    await w.alpha.db.query(`DELETE FROM mind_settings WHERE key = 'pride_visible'`);
  }
});
