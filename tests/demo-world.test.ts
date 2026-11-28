/**
 * The placeholder world (scripts/demo): Wren and Orrin, invented, written into
 * a mind's database through the real tool handlers. These tests hold its shape,
 * so that every later slice and the dashboard are built against the same
 * numbers; and the guard: it seeds only an empty or a marked demo mind, and
 * --remove clears only a marked one.
 *
 * No network: the embedder is the fixture's own (scripts/demo/embedder.ts).
 */

import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { processSubconscious } from "../src/daemon/index";
import { dbOf, type Conn } from "../src/db";
import type { SessionTimeouts } from "../src/pool";
import { handleMindWrite } from "../src/tools/mind/write";
import { fixtureFor } from "../scripts/demo/embedder";
import { fingerprint, fingerprintDiff, SEEDER_KEYS } from "../scripts/demo/guard";
import {
  checkTarget, parseArgs, quietly, readShape, removeWorld, resolveAt, scrub, seedWorld, SeedRefused, SEED_VERSION, worldProblems,
  zonedInstant,
} from "../scripts/demo/seed";
import { ORRIN, WREN, type World } from "../scripts/demo/world";
import { startBareTestDb, startTestDb, type TestDb } from "./helpers/test-db";

const NOW = new Date();

function envFor(world: World): Record<string, string> {
  return { MIND_TIMEZONE: world.timezone, MIND_NAME: world.name, MIND_PRONOUNS: world.pronouns };
}

const cosine = (a: number[], b: number[]): number => a.reduce((s, x, i) => s + x * b[i], 0) / (Math.hypot(...a) * Math.hypot(...b));

// ---------------------------------------------------------------------------
// The world as data
// ---------------------------------------------------------------------------

test("both worlds are sound data, and Wren is the size the dashboard needs", () => {
  assert.deepEqual(worldProblems(WREN, NOW), []);
  assert.deepEqual(worldProblems(ORRIN, NOW), []);
  assert.equal(WREN.entities.length, 30);
  const wrenMemories = WREN.memories.length + WREN.episodes.reduce((n, e) => n + (e.facets?.length ?? 0), 0);
  assert.ok(wrenMemories >= 150 && wrenMemories <= 170, `Wren has ${wrenMemories} memories`);
  assert.equal(ORRIN.entities.length, 10);
  assert.equal(ORRIN.memories.length, 40);
  assert.deepEqual([...WREN.alone].sort(), ["Fog", "Mrs Pell", "Origami", "Trains"]);
  // Orrin keeps every outward flow off; Wren embeds and nothing else leaves.
  assert.ok(Object.values(ORRIN.flows).every((on) => on === false));
  assert.equal(WREN.flows.external_embedding, true);
  assert.equal(WREN.memories.filter((x) => x.unembedded).length, 3);
  // Written in the mind's voice, not placeholder text.
  for (const x of WREN.memories) assert.ok(x.text.length > 20 && !/lorem|ipsum/i.test(x.text), x.text);
});

test("a bad world is named, not seeded: an unrelated entity, a link the wrong way round, a light memory the daemon would archive", () => {
  const bad: World = {
    ...ORRIN,
    alone: ["Maps"],
    crossLinks: [{ from: "ferryTalk", to: "choice", kind: "resonates" }],
    memories: [...ORRIN.memories, { entity: "Snow", when: { days: 40, clock: "10:00" }, weight: "light", emotion: "calm", text: "Snow, a long time ago.", arc: "snow" }],
  };
  const problems = worldProblems(bad, NOW).join("\n");
  assert.match(problems, /no relation are \[.*\], the world says \[Maps\]/);
  assert.match(problems, /a link points from the later memory to the earlier: ferryTalk -> choice/);
  assert.match(problems, /a light memory older than 28 days is not let go/);
});

test("days are counted in the mind's own zone, across a change of the clocks", () => {
  // London on 26 Oct 2026: the clocks went back on the 25th, so 10:00 that day is 10:00 UTC; on the 20th it was 09:00 UTC.
  assert.equal(zonedInstant("Europe/London", "2026-10-26", "10:00").toISOString(), "2026-10-26T10:00:00.000Z");
  assert.equal(zonedInstant("Europe/London", "2026-10-20", "10:00").toISOString(), "2026-10-20T09:00:00.000Z");
  assert.equal(zonedInstant("America/Toronto", "2026-10-20", "10:00").toISOString(), "2026-10-20T14:00:00.000Z");
  const now = new Date("2026-10-26T20:00:00Z");
  assert.equal(resolveAt({ days: 3, clock: "02:20" }, now, "Europe/London").toISOString(), "2026-10-23T01:20:00.000Z");
  assert.equal(resolveAt({ hours: 2 }, now, "Europe/London").toISOString(), "2026-10-26T18:00:00.000Z");
  // Never later than a couple of minutes before now.
  assert.ok(resolveAt({ days: 0, clock: "23:59" }, now, "Europe/London").getTime() < now.getTime());
});

// ---------------------------------------------------------------------------
// The embedder: five themes, a restatement, a refusal
// ---------------------------------------------------------------------------

test("the fixture embedder puts a theme's memories together, apart from the others", () => {
  const fixture = fixtureFor(WREN);
  const themes = [...new Set(WREN.entities.map((e) => e.theme))];
  assert.equal(themes.length, 5);
  const vectorOf = (entity: string, text: string): number[] => fixture.vector(`${entity}: ${text}`);
  const byTheme = new Map(themes.map((t) => [t, WREN.memories.filter((x) => WREN.entities.find((e) => e.name === x.entity)!.theme === t && !x.echoes).slice(0, 12)]));
  let within = 0, withinN = 0, across = 0, acrossN = 0;
  for (const [ta, as] of byTheme) {
    for (const [tb, bs] of byTheme) {
      for (const a of as) for (const b of bs) {
        if (a === b) continue;
        const c = cosine(vectorOf(a.entity, a.text), vectorOf(b.entity, b.text));
        if (ta === tb) { within += c; withinN++; } else { across += c; acrossN++; }
      }
    }
  }
  assert.ok(within / withinN > 0.4, `within a theme: ${within / withinN}`);
  assert.ok(Math.abs(across / acrossN) < 0.1, `across themes: ${across / acrossN}`);
  // Deterministic.
  const a = WREN.memories[0];
  assert.deepEqual(vectorOf(a.entity, a.text), fixtureFor(WREN).vector(`${a.entity}: ${a.text}`));
  assert.equal(vectorOf(a.entity, a.text).length, 768);
});

test("the fixture embedder keeps a restatement close enough to supersede and refuses the unembedded", () => {
  const fixture = fixtureFor(WREN);
  const pond1 = WREN.memories.find((x) => x.key === "pond1")!;
  const pond2 = WREN.memories.find((x) => x.key === "pond2")!;
  assert.ok(cosine(fixture.vector(`The pond: ${pond1.text}`), fixture.vector(`The pond: ${pond2.text}`)) > 0.9);
  for (const x of WREN.memories.filter((y) => y.unembedded)) assert.equal(fixture.refuses(`${x.entity}: ${x.text}`), true);
  assert.equal(fixture.refuses(`The pond: ${pond1.text}`), false);
});

// ---------------------------------------------------------------------------
// The command line never leaks
// ---------------------------------------------------------------------------

test("the command line refuses what it cannot read, and never prints an address or a configured secret", () => {
  assert.throws(() => parseArgs(["--world", "wren"]), /--mind is required/);
  assert.throws(() => parseArgs(["--mind", "wren"]), /--world is required/);
  assert.throws(() => parseArgs(["--mind", "wren", "--world", "ada"]), /unknown world/);
  assert.throws(() => parseArgs(["--mind", "wren", "--world", "wren", "--ticks", "99"]), /--ticks/);
  const args = parseArgs(["--mind", "wren", "--world", "orrin", "--ticks", "2", "--fake-embedder"]);
  assert.deepEqual([args.mind, args.world, args.ticks, args.real, args.withFlows, args.remove], ["WREN", "orrin", 2, false, false, false]);
  // The real provider and the world's flows are each an opt-in.
  const optIn = parseArgs(["--mind", "wren", "--world", "wren", "--real-embedder", "--with-flows", "--force"]);
  assert.deepEqual([optIn.real, optIn.withFlows, optIn.force], [true, true, true]);
  assert.throws(() => parseArgs(["--mind", "wren", "--world", "wren", "--fake-embedder", "--real-embedder"]), /cannot be given together/);
  // --remove goes alone: nothing is removed on a guess.
  assert.throws(() => parseArgs(["--mind", "wren", "--world", "wren", "--remove"]), /--remove goes alone: --world/);
  assert.throws(() => parseArgs(["--mind", "wren", "--remove", "--with-flows"]), /--remove goes alone/);
  assert.equal(parseArgs(["--mind", "wren", "--remove", "--force"]).force, true);
  assert.equal(parseArgs(["--mind", "wren", "--remove"]).remove, true);

  const said = scrub("connect ECONNREFUSED postgresql://wren:hunter2hunter2@127.0.0.1:5432/wren_db and hunter2hunter2 again", { WREN_PASSWORD: "hunter2hunter2" });
  assert.doesNotMatch(said, /postgresql|hunter2|:\/\//);
});

// ---------------------------------------------------------------------------
// Wren, seeded through the handlers
// ---------------------------------------------------------------------------

let wren: TestDb;
let report: Awaited<ReturnType<typeof seedWorld>>;

before(async () => {
  wren = await startTestDb(envFor(WREN));
  report = await quietly(() => seedWorld(wren.env, WREN, { embedder: "fake", withFlows: true, ticks: 2 }));
});
after(async () => {
  await wren?.stop();
});

test("Wren: the shape the dashboard is built against", async () => {
  const s = report.shape;
  assert.equal(s.demo, true);
  assert.equal(s.entities, 30);
  assert.ok(s.memories >= 150 && s.memories <= 170, `${s.memories} memories`);
  assert.deepEqual(s.aloneEntities, ["Fog", "Mrs Pell", "Origami", "Trains"]);
  assert.ok(s.relations >= 30, `${s.relations} relations`);
  assert.equal(s.unlinked, 5);
  assert.ok(s.links > s.memories * 0.7, `${s.links} links`);
  assert.equal(s.unembedded, 3);
  assert.ok(s.superseded >= 1);
  assert.ok(s.withVersions >= 1);
  assert.ok(s.archived >= 5, `${s.archived} archived`);
  assert.equal(s.openThreads, 2);
  assert.ok(s.resolvedThreads >= 3);
  assert.equal(s.journals, 6);
  assert.ok(s.events >= 2);
  // Seeded, then the daemon ran: a mood reading and the snapshot exist.
  assert.equal(report.ticksRan, 2);
  assert.ok(s.moodReadings >= 1, "a mood reading");
  assert.ok(s.snapshots >= 1, "the daemon's snapshot");
  const mood = await dbOf(wren.env).one(`SELECT dominant, valence FROM mood_log ORDER BY id DESC LIMIT 1`);
  assert.ok(mood?.dominant && Number.isFinite(Number(mood.valence)), "the mood reading says something");
  assert.deepEqual(await readShape(wren.env), s, "reading the shape back gives the same numbers");
});

test("Wren: marked as a demo, anchored, with her flows as the world says", async () => {
  const db = dbOf(wren.env);
  const settings = new Map(((await db.many(`SELECT key, value FROM mind_settings`)) as Array<{ key: string; value: unknown }>).map((r) => [r.key, r.value]));
  assert.equal(settings.get("demo_world"), true);
  assert.equal(settings.get("demo_world_version"), SEED_VERSION);
  assert.deepEqual(settings.get("demo_world_profile"), { world: "wren", name: "Wren", pronouns: "she/her", timezone: "Europe/London", flows: "world" });
  assert.deepEqual(settings.get("demo_world_keys"), SEEDER_KEYS, "the keys the seeder wrote are recorded");
  assert.equal(settings.get("links"), true);
  assert.ok(settings.get("demo_world_fingerprint"), "the fingerprint is sealed");
  assert.equal(settings.has("demo_world_seeding"), false, "the seeding stamp is gone: the seed finished");
  assert.equal(settings.get("external_embedding"), true);
  for (const flow of ["external_reflection", "external_consolidation", "external_dreams", "external_judgment"]) assert.equal(settings.get(flow), false, flow);
  const self = await db.one(`SELECT e.name, s.pronouns FROM mind_self s JOIN entities e ON e.id = s.entity_id`);
  assert.deepEqual([self?.name, self?.pronouns], ["herself", "she/her"]);
  const kinds = await db.many(`SELECT entity_type, COUNT(*)::int AS n FROM entities GROUP BY 1`);
  assert.ok((kinds as unknown[]).length >= 6, "a spread of entity kinds");
});

test("Wren: the supersede, the version and the unembedded are the write path's own work", async () => {
  const db = dbOf(wren.env);
  const pond = (await db.one(`SELECT o.id, o.superseded_by, o.valid_until, n.content AS later, n.supersedes, n.valid_until AS later_until
      FROM observations o JOIN observations n ON n.id = o.superseded_by WHERE o.content = $1`, ["The pond can wait until next year."]))!;
  assert.match(String(pond.later), /can't wait until next year/);
  assert.equal(Number(pond.supersedes), Number(pond.id));
  assert.ok(pond.valid_until && !pond.later_until, "the old one expired, the new one stands");
  const tea = await db.one(`SELECT superseded_by FROM observations WHERE content = 'Ada takes two sugars in her tea.'`);
  assert.ok(tea?.superseded_by);

  const bricks = (await db.one(`SELECT o.content, v.content AS was, v.version_num FROM observations o JOIN observation_versions v ON v.observation_id = o.id WHERE v.content LIKE 'Forty bricks%'`))!;
  assert.match(String(bricks.content), /^Thirty-eight bricks/);
  assert.equal(Number(bricks.version_num), 1);

  // The three unembedded are live memories with no vector; every other live memory has one.
  const without = await db.many(`SELECT left(o.content, 30) AS c FROM observations o WHERE o.archived_at IS NULL AND NOT EXISTS (
    SELECT 1 FROM embeddings em WHERE em.source_type = 'observation' AND em.source_id = o.id) ORDER BY o.id`);
  assert.equal((without as unknown[]).length, 3);
  // Even after the daemon's backfill ran twice, the three are still without.
  const embedded = await db.one(`SELECT COUNT(*)::int AS n FROM embeddings WHERE source_type = 'observation'`);
  assert.equal(Number(embedded?.n), report.shape.memories - 3);
});

test("Wren: spread over eight weeks, in her own voice, with the threads she carries", async () => {
  const db = dbOf(wren.env);
  const span = (await db.one(`SELECT MIN(added_at) AS first, MAX(added_at) AS last FROM observations`))!;
  const days = (new Date(String(span.last)).getTime() - new Date(String(span.first)).getTime()) / 86_400_000;
  assert.ok(days > 50 && days < 60, `${days} days`);
  assert.ok(Date.now() - new Date(String(span.last)).getTime() < 36 * 3_600_000, "something from the last day and a half");
  const weights = await db.many(`SELECT weight, COUNT(*)::int AS n FROM observations GROUP BY 1`);
  assert.deepEqual((weights as Array<{ weight: string }>).map((w) => w.weight).sort(), ["heavy", "light", "medium"]);
  const noFeeling = await db.one(`SELECT COUNT(*)::int AS n FROM observations WHERE emotion IS NULL OR emotion = ''`);
  assert.equal(Number(noFeeling?.n), 0);
  for (const sentence of [
    "Ada laughed when the kettle whistled through her whole sentence; it felt warm, easy.",
    "Frost took the last courgettes; Ada was sad and so was I, a little.",
    "I like unfinished things that are still wanted.",
  ]) {
    assert.ok(await db.one(`SELECT 1 AS found FROM observations WHERE content = $1`, [sentence]), sentence);
  }
  const open = await db.many(`SELECT content, thread_type, priority FROM threads WHERE status = 'active' ORDER BY content`);
  assert.deepEqual(open, [
    { content: "Ask Ada how Ines is, after the storm by the sea.", thread_type: "relational", priority: "high" },
    { content: "Buy the pond liner before spring (Ada keeps forgetting; so do I).", thread_type: "task", priority: "medium" },
  ]);
  const resolved = await db.one(`SELECT COUNT(*)::int AS n FROM threads WHERE status = 'resolved' AND resolution IS NOT NULL AND resolved_at IS NOT NULL`);
  assert.equal(Number(resolved?.n), report.shape.resolvedThreads);
  const journals = await db.one(`SELECT COUNT(*)::int AS n FROM journals WHERE entry_date IS NOT NULL AND length(content) > 80`);
  assert.equal(Number(journals?.n), 6);
  const episode = await db.one(`SELECT COUNT(*)::int AS n FROM events e JOIN event_participants p ON p.event_id = e.id WHERE p.role = 'with'`);
  assert.ok(Number(episode?.n) >= 3);
  // An alone entity can still be remembered about; it just has no relation.
  const pell = await db.one(`SELECT COUNT(*)::int AS n FROM observations o JOIN entities e ON e.id = o.entity_id WHERE e.name = 'Mrs Pell'`);
  assert.equal(Number(pell?.n), 3);
});

// ---------------------------------------------------------------------------
// Orrin: words only, by choice
// ---------------------------------------------------------------------------

test("Orrin: every outward flow off, so nothing is embedded, on purpose; seeding a demo mind again clears it first", async () => {
  const t = await startTestDb(envFor(ORRIN));
  try {
    const first = await quietly(() => seedWorld(t.env, ORRIN, { embedder: "fake", ticks: 1 }));
    const s = first.shape;
    assert.equal(s.entities, 10);
    assert.equal(s.memories, 40);
    assert.equal(s.unembedded, 40 - s.archived);
    assert.equal(Number((await dbOf(t.env).one(`SELECT COUNT(*)::int AS n FROM embeddings WHERE source_type = 'observation'`))?.n), 0);
    const flows = (await dbOf(t.env).many(`SELECT key, value FROM mind_settings WHERE key LIKE 'external_%'`)) as Array<{ key: string; value: unknown }>;
    assert.equal(flows.length, 5);
    assert.ok(flows.every((f) => f.value === false));
    assert.equal(s.openThreads, 1);
    assert.equal(s.resolvedThreads, 1);
    assert.ok(s.moodReadings >= 1);

    const again = await quietly(() => seedWorld(t.env, ORRIN, { embedder: "fake", ticks: 1 }));
    assert.deepEqual(again.shape, s, "seeded again, it is the same mind, not twice as many");
  } finally {
    await t.stop();
  }
});

// ---------------------------------------------------------------------------
// The guard
// ---------------------------------------------------------------------------

test("the guard: a mind that holds something real, and is not marked, is refused, and nothing is written", async () => {
  const real = await startTestDb();
  try {
    const wrote = await quietly(() => handleMindWrite(real.env, { type: "entity", name: "A real person", entity_type: "person", observations: ["Something that happened."] }));
    assert.match(wrote, /A real person/);
    const before = await readShape(real.env);
    assert.equal(before.demo, false);

    const target = await checkTarget(real.env);
    assert.equal(target.kind, "refused");
    await assert.rejects(() => seedWorld(real.env, WREN, { embedder: "fake", ticks: 0 }), (e: unknown) => {
      assert.ok(e instanceof SeedRefused);
      assert.match(e.message, /not marked as a demo world/);
      assert.match(e.message, /nothing was written/);
      assert.doesNotMatch(e.message, /:\/\//);
      return true;
    });
    await assert.rejects(() => removeWorld(real.env), /not marked as a demo world, so nothing was removed/);

    assert.deepEqual(await readShape(real.env), before, "the mind is as it was");
    const mark = await dbOf(real.env).one(`SELECT 1 AS found FROM mind_settings WHERE key IN ('demo_world', 'links')`);
    assert.equal(mark, null, "no mark, no switch was written");
    const entities = await dbOf(real.env).many(`SELECT name FROM entities`);
    assert.deepEqual(entities, [{ name: "A real person" }]);
  } finally {
    await real.stop();
  }
});

test("the guard: a database with no mind schema is refused, and an empty one is not", async () => {
  const bare = await startBareTestDb();
  try {
    const target = await checkTarget(bare.env).catch((e: Error) => ({ kind: "refused", reason: e.message }));
    assert.equal(target.kind, "refused");
  } finally {
    await bare.stop();
  }
  const empty = await startTestDb();
  try {
    assert.deepEqual(await checkTarget(empty.env), { kind: "empty" });
    await assert.rejects(() => removeWorld(empty.env), /empty and not marked/);
  } finally {
    await empty.stop();
  }
});

test("--remove: a marked demo mind is emptied of everything the seeder made, the switches go, the schema stays", async () => {
  assert.equal((await checkTarget(wren.env)).kind, "demo");
  await quietly(() => removeWorld(wren.env));

  assert.deepEqual(await checkTarget(wren.env), { kind: "empty" }, "empty, and not marked");
  const db = dbOf(wren.env);
  const tables = (await db.many(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`)) as Array<{ tablename: string }>;
  for (const { tablename } of tables) {
    if (["schema_migrations", "migration_reports", "mind_settings", "organs"].includes(tablename)) continue;
    const row = await db.one(`SELECT COUNT(*)::int AS n FROM "${tablename}"`);
    assert.equal(Number(row?.n), 0, `${tablename} is empty`);
  }
  const keys = ((await db.many(`SELECT key FROM mind_settings ORDER BY key`)) as Array<{ key: string }>).map((r) => r.key);
  assert.deepEqual(keys, ["derived_must_cite", "event_gather", "mood_cloud"]);
  assert.equal(Number((await db.one(`SELECT COUNT(*)::int AS n FROM organs WHERE origin = 'builtin'`))?.n) > 0, true, "the built-in organs stay");
  const zero = await readShape(wren.env);
  assert.deepEqual([zero.demo, zero.entities, zero.memories, zero.moodReadings], [false, 0, 0, 0]);
});

// ---------------------------------------------------------------------------
// Consent, the real mind that is merely empty, a demo that has been used, the race
// ---------------------------------------------------------------------------

const settingsOf = async (t: TestDb): Promise<Array<{ key: string; value: unknown }>> =>
  (await dbOf(t.env).many(`SELECT key, value FROM mind_settings ORDER BY key`)) as Array<{ key: string; value: unknown }>;

test("a real mind that is only empty of memories (it has its own settings) is refused and left exactly as it was", async () => {
  const t = await startTestDb();
  try {
    // An onboarded mind: no memories yet, but it has made its choices.
    await dbOf(t.env).exec(`INSERT INTO mind_settings (key, value) VALUES ('embedding_provider', '"workers"'::jsonb), ('external_embedding', 'false'::jsonb), ('pride_visible', 'false'::jsonb)`);
    const before = await settingsOf(t);
    const target = await checkTarget(t.env);
    assert.equal(target.kind, "refused");
    for (const world of [WREN, ORRIN]) {
      await assert.rejects(() => seedWorld(t.env, world, { embedder: "fake", withFlows: true, ticks: 0 }), (e: unknown) => {
        assert.ok(e instanceof SeedRefused);
        assert.match(e.message, /already has its own settings \(/);
        assert.match(e.message, /nothing was written/);
        return true;
      });
    }
    await assert.rejects(() => removeWorld(t.env, { force: true }), /not marked as a demo world/);
    assert.deepEqual(await settingsOf(t), before, "not one settings row was added, changed or taken");
    assert.deepEqual(await readShape(t.env).then((s) => [s.demo, s.entities, s.memories]), [false, 0, 0]);
  } finally {
    await t.stop();
  }
});

test("a migrated mind whose seeded switches were changed is a mind with choices, and is refused; a fresh one is empty", async () => {
  const t = await startTestDb();
  try {
    assert.deepEqual(await checkTarget(t.env), { kind: "empty" });
    await dbOf(t.env).exec(`UPDATE mind_settings SET value = 'true'::jsonb WHERE key = 'mood_cloud'`);
    const target = await checkTarget(t.env);
    assert.equal(target.kind, "refused");
    assert.match(target.kind === "refused" ? target.reason : "", /mood_cloud/);
  } finally {
    await t.stop();
  }
});

test("outward flows stay off unless --with-flows asks for the world's own; links is a feature switch and is recorded", async () => {
  const t = await startTestDb(envFor(WREN));
  try {
    const seeded = await quietly(() => seedWorld(t.env, WREN, { embedder: "fake", ticks: 0 }));
    assert.equal(seeded.flows, "off");
    const settings = new Map((await settingsOf(t)).map((r) => [r.key, r.value]));
    for (const flow of ["external_embedding", "external_reflection", "external_consolidation", "external_dreams", "external_judgment"]) {
      assert.equal(settings.get(flow), false, `${flow} stays off`);
    }
    assert.equal(settings.get("links"), true);
    assert.ok((settings.get("demo_world_keys") as string[]).includes("links"), "links is among the keys recorded");
    assert.equal((settings.get("demo_world_profile") as { flows: string }).flows, "off");
    // With the flow off nothing is embedded, whatever embedder was asked for: words only.
    const vectors = await dbOf(t.env).one(`SELECT COUNT(*)::int AS n FROM embeddings WHERE source_type = 'observation'`);
    assert.equal(Number(vectors?.n), 0);
    assert.equal(seeded.shape.unembedded, seeded.shape.memories - seeded.shape.archived);
  } finally {
    await t.stop();
  }
});

test("a demo mind used for real after it was seeded is not wiped or reseeded without --force; the daemon alone does not make it look used", async () => {
  const t = await startTestDb(envFor(ORRIN));
  try {
    await quietly(() => seedWorld(t.env, ORRIN, { embedder: "fake", ticks: 1 }));
    // The live daemon goes on ticking: that is not use.
    await quietly(() => processSubconscious(t.env));
    const stored = (await settingsOf(t)).find((r) => r.key === "demo_world_fingerprint")!.value as Awaited<ReturnType<typeof fingerprint>>;
    assert.deepEqual(fingerprintDiff(stored, await fingerprint(dbOf(t.env))), []);

    // Settings of its own, written by someone else after the seed.
    await dbOf(t.env).exec(`INSERT INTO mind_settings (key, value) VALUES ('ageing', 'true'::jsonb), ('my_own_switch', '"yes"'::jsonb)`);
    // And a memory of its own.
    await quietly(() => handleMindWrite(t.env, { type: "entity", name: "A real afterthought", entity_type: "concept", observations: ["Written by hand, after the seed."] }));

    const refusals = [
      () => removeWorld(t.env),
      () => seedWorld(t.env, ORRIN, { embedder: "fake", ticks: 0 }),
    ];
    for (const run of refusals) {
      await assert.rejects(run, (e: unknown) => {
        assert.ok(e instanceof SeedRefused);
        assert.match(e.message, /looks used/);
        assert.match(e.message, /entities: 10 rows when seeded, 11 now/);
        assert.match(e.message, /observations: 40 rows when seeded, 41 now/);
        assert.match(e.message, /--force/);
        assert.doesNotMatch(e.message, /afterthought|Written by hand/, "counts only, no words");
        return true;
      });
    }
    assert.equal((await readShape(t.env)).entities, 11, "nothing was cleared");

    assert.equal((await readShape(t.env)).memories, 41, "and nothing was cleared by the refusals");
  } finally {
    await t.stop();
  }
});

test("--force clears and reseeds a used demo mind whose settings are all the seeder's; removal then deletes exactly the seeder's keys", async () => {
  const t = await startTestDb(envFor(ORRIN));
  try {
    const seeded = await quietly(() => seedWorld(t.env, ORRIN, { embedder: "fake", ticks: 0 }));
    await quietly(() => handleMindWrite(t.env, { type: "entity", name: "A real afterthought", entity_type: "concept", observations: ["Written by hand."] }));
    await assert.rejects(() => seedWorld(t.env, ORRIN, { embedder: "fake", ticks: 0 }), /looks used/);

    const again = await quietly(() => seedWorld(t.env, ORRIN, { embedder: "fake", ticks: 0, force: true }));
    assert.equal(again.shape.entities, 10);
    assert.equal(again.shape.memories, seeded.shape.memories);

    // Settings written by someone else, and not recorded: they are not the seeder's to delete.
    await dbOf(t.env).exec(`INSERT INTO mind_settings (key, value) VALUES ('ageing', 'true'::jsonb), ('my_own_switch', '"yes"'::jsonb)`);
    await quietly(() => removeWorld(t.env));
    const rows = await settingsOf(t);
    assert.deepEqual(rows.map((r) => r.key), ["ageing", "derived_must_cite", "event_gather", "mood_cloud", "my_own_switch"]);
    assert.equal(rows.find((r) => r.key === "ageing")?.value, true, "a row that is not the seeder's keeps its value");
    // The mind has no memories now, but it has settings of its own: it is not "empty", and is not seeded over.
    assert.equal((await checkTarget(t.env)).kind, "refused");
    assert.equal((await readShape(t.env)).memories, 0);
  } finally {
    await t.stop();
  }
});

test("a used demo mind can be removed with --force", async () => {
  const t = await startTestDb(envFor(ORRIN));
  try {
    await quietly(() => seedWorld(t.env, ORRIN, { embedder: "fake", ticks: 0 }));
    await quietly(() => handleMindWrite(t.env, { type: "entity", name: "Added by hand", entity_type: "concept", observations: ["Not the seeder's."] }));
    await assert.rejects(() => removeWorld(t.env), /looks used/);
    await quietly(() => removeWorld(t.env, { force: true }));
    assert.deepEqual(await checkTarget(t.env), { kind: "empty" });
  } finally {
    await t.stop();
  }
});

test("a seed that may still be running is not cleared out from under itself", async () => {
  const t = await startTestDb(envFor(ORRIN));
  try {
    await quietly(() => seedWorld(t.env, ORRIN, { embedder: "fake", ticks: 0 }));
    await dbOf(t.env).exec(`INSERT INTO mind_settings (key, value) VALUES ('demo_world_seeding', to_jsonb($1::text))`, [new Date().toISOString()]);
    await assert.rejects(() => removeWorld(t.env), /has not finished/);
    await assert.rejects(() => seedWorld(t.env, ORRIN, { embedder: "fake", ticks: 0 }), /has not finished/);
    // A stamp from long ago is a seed that stopped.
    await dbOf(t.env).exec(`UPDATE mind_settings SET value = to_jsonb($1::text) WHERE key = 'demo_world_seeding'`, [new Date(Date.now() - 3 * 3_600_000).toISOString()]);
    await quietly(() => removeWorld(t.env));
    assert.deepEqual(await checkTarget(t.env), { kind: "empty" });
  } finally {
    await t.stop();
  }
});

test("two seeders at once: one claims the empty mind, the other is refused", async () => {
  const t = await startTestDb(envFor(ORRIN));
  try {
    const results = await quietly(() => Promise.allSettled([
      seedWorld(t.env, ORRIN, { embedder: "fake", ticks: 0 }),
      seedWorld(t.env, ORRIN, { embedder: "fake", ticks: 0 }),
    ]));
    const won = results.filter((r) => r.status === "fulfilled");
    const lost = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    assert.equal(won.length, 1);
    assert.equal(lost.length, 1);
    assert.ok(lost[0].reason instanceof SeedRefused, String(lost[0].reason));
    assert.equal((await readShape(t.env)).entities, 10, "the mind holds one world, not two mixed");
  } finally {
    await t.stop();
  }
});

test("data that appears between the check and the mark makes the claim fail, and rolls the mark back", async () => {
  const t = await startTestDb(envFor(ORRIN));
  try {
    const real = dbOf(t.env);
    let sneaked = false;
    // A real write lands just after the first mark is written, while the claim holds its transaction. (PGlite serves one
    // session at a time, so it is made on the claim's own connection: what matters is that the claim's second look sees it.)
    const env = {
      ...t.env,
      DB_OVERRIDE: {
        ...real,
        connection: <T>(work: (conn: Conn) => Promise<T>, session?: SessionTimeouts): Promise<T> => real.connection((conn) => work({
          ...conn,
          exec: async (sql: string, params?: readonly unknown[]) => {
            const changed = await conn.exec(sql, params);
            if (!sneaked && /INSERT INTO mind_settings/.test(sql)) {
              sneaked = true;
              await conn.exec(`INSERT INTO entities (name, entity_type) VALUES ('Sneaked in', 'concept')`);
            }
            return changed;
          },
        }), session),
      },
    };
    await assert.rejects(() => seedWorld(env, ORRIN, { embedder: "fake", ticks: 0 }), (e: unknown) => {
      assert.ok(e instanceof SeedRefused, String(e));
      assert.match(e.message, /data appeared in entities while the mind was being marked/);
      return true;
    });
    assert.equal(sneaked, true);
    assert.deepEqual((await settingsOf(t)).map((r) => r.key), ["derived_must_cite", "event_gather", "mood_cloud"], "no mark was left behind");
    assert.deepEqual(await real.many(`SELECT name FROM entities`), [], "the claim and everything in it was rolled back; nothing else was written");
  } finally {
    await t.stop();
  }
});

test("the mark reads the same everywhere: JSON true or the text 'true'", async () => {
  const t = await startTestDb();
  try {
    await dbOf(t.env).exec(`INSERT INTO mind_settings (key, value) VALUES ('demo_world', to_jsonb('true'::text))`);
    assert.equal((await checkTarget(t.env)).kind, "demo");
    assert.equal((await readShape(t.env)).demo, true);
  } finally {
    await t.stop();
  }
});

test("what the handlers log is hidden but counted, so a failure is never wholly out of sight", async () => {
  const hidden = { lines: 0, failures: 0 };
  const shown: string[] = [];
  await quietly(async () => {
    console.log("Failed to vectorize observation obs-1-1: Error: no embedding");
    console.log("Startle: obs 4 (valence -0.5, arousal 0.6)");
    console.error("could not reach postgresql://u:p@host/db");
  }, (line) => shown.push(line), hidden);
  assert.deepEqual(hidden, { lines: 3, failures: 2 });
  assert.equal(shown.length, 3);
  assert.doesNotMatch(shown.join("\n"), /postgresql:/, "forwarded lines are scrubbed");
});
