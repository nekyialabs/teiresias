import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";

import { processDream } from "../src/daemon/dream-processing";
import { readDreamProvenance } from "../src/tools/ritual/orient-reads";
import { handleMindWrite } from "../src/tools/mind/write";
import { buildLocalEnv } from "../src/local/env";
import { parseLocalRuntimeConfig } from "../src/local/config";
import { setEmbedderForTests } from "../src/shared/mind-helpers";
import { dreamDateFor, getTimeOfDayContext, lastNightFloor, mindTimeZone } from "../src/shared/time";
import { tenantEnvFor } from "../src/tenant";
import type { Env } from "../src/types";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

// p4-nightdate: a night means the mind's local night. The rule under test:
// dream_date is the local date the mind wakes to. From 22:00 local the night
// is keyed by tomorrow's local date; in the small hours (and by day) by
// today's. So 22:00 on the 27th to 05:00 on the 28th is one night, '…-28'.

let t: TestDb;
let restoreEmbedder: () => void;

async function fakeEmbed(_env: unknown, text: string): Promise<number[]> {
  const out: number[] = [];
  let block = Buffer.alloc(0);
  for (let i = 0; out.length < 768; i++) {
    if (block.length === 0) block = createHash("sha256").update(`${i}:${text}`).digest();
    out.push(block[0] / 255 - 0.5);
    block = block.subarray(1);
  }
  const norm = Math.hypot(...out);
  return out.map((v) => v / norm);
}

before(async () => {
  restoreEmbedder = setEmbedderForTests(fakeEmbed);
  const AI: Env["WORKERS_AI"] = { async run() { return { response: "A lantern on a stair that keeps arriving." }; } };
  t = await startTestDb({ WORKERS_AI: AI });
  await allowExternalFlowsForTests(t);
});

after(async () => {
  restoreEmbedder();
  await t.stop();
});

beforeEach(async () => {
  await t.db.exec(`
    DELETE FROM citations; DELETE FROM dreams; DELETE FROM journals; DELETE FROM observations;
    DELETE FROM entities; DELETE FROM embeddings;
  `);
  await handleMindWrite(t.env, {
    type: "observation", entity_name: "Maud",
    observations: ["the pavilion stairs", "rain on the bandstand", "the drama of it"],
  });
  await handleMindWrite(t.env, {
    type: "observation", entity_name: "Millbrook Park",
    observations: ["she laughed at the gate", "the gate at dusk"],
  });
});

const WIDE = { min: -1, max: 1 };
const dreamDates = async () =>
  (await t.db.query<{ dream_date: string }>(`SELECT dream_date FROM dreams ORDER BY id`)).rows.map((r) => r.dream_date);

test("the rule: 22:00 local keys tomorrow, the small hours today, in London across DST", () => {
  const tz = "Europe/London";
  // BST (UTC+1).
  assert.equal(dreamDateFor(new Date("2026-09-27T20:59:00Z"), tz), "2026-09-27"); // 21:59 BST, evening
  assert.equal(dreamDateFor(new Date("2026-09-27T21:00:00Z"), tz), "2026-09-28"); // 22:00 BST
  assert.equal(dreamDateFor(new Date("2026-09-27T23:30:00Z"), tz), "2026-09-28"); // 00:30 BST on the 28th
  assert.equal(dreamDateFor(new Date("2026-09-28T03:59:00Z"), tz), "2026-09-28"); // 04:59 BST
  // GMT (UTC+0).
  assert.equal(dreamDateFor(new Date("2026-12-15T22:00:00Z"), tz), "2026-12-16");
  assert.equal(dreamDateFor(new Date("2026-12-16T00:30:00Z"), tz), "2026-12-16");
  // The night the clocks go back (25 Oct 2026, 02:00 BST -> 01:00 GMT) is one key.
  assert.equal(dreamDateFor(new Date("2026-10-24T21:00:00Z"), tz), "2026-10-25"); // 22:00 BST
  assert.equal(dreamDateFor(new Date("2026-10-25T01:30:00Z"), tz), "2026-10-25"); // 01:30 GMT
  // Month and year edges.
  assert.equal(dreamDateFor(new Date("2026-12-31T22:30:00Z"), tz), "2027-01-01");
  // Night itself is local: 22:30 BST is night though it is 21:30 UTC.
  assert.equal(getTimeOfDayContext(tz, new Date("2026-09-27T21:30:00Z")).period, "night");
  assert.equal(getTimeOfDayContext(tz, new Date("2026-09-27T20:30:00Z")).period, "evening");
  assert.equal(lastNightFloor(new Date("2026-09-28T07:00:00Z"), tz), "2026-09-27");
});

test("22:30 BST is not yet the dreaming hours; 01:30 BST dreams, keyed 28 Sep; 03:00 does not dream again", async () => {
  const early = await processDream(t.env, false, WIDE, false, new Date("2026-09-27T21:30:00Z"));
  assert.equal(early.generated, false);
  assert.match(early.reason, /not the dreaming hours/);
  assert.deepEqual(await dreamDates(), []);

  const first = await processDream(t.env, false, WIDE, false, new Date("2026-09-28T00:30:00Z")); // 01:30 BST
  assert.equal(first.generated, true, first.reason);
  assert.deepEqual(await dreamDates(), ["2026-09-28"]);

  const second = await processDream(t.env, false, WIDE, false, new Date("2026-09-28T02:00:00Z")); // 03:00 BST
  assert.equal(second.generated, false);
  assert.match(second.reason, /already dreamed tonight/);
  assert.deepEqual(await dreamDates(), ["2026-09-28"]);
});

test("a dream keyed under the old UTC rule is not doubled at the change", async () => {
  // The old code dreamed at 01:00 BST on the 28th and keyed it by the UTC date, 28.
  await t.db.query(
    `INSERT INTO dreams (dream_date, content, emotional_seed) VALUES ('2026-09-28', 'old-rule dream', 'calm')`
  );
  const later = await processDream(t.env, false, WIDE, false, new Date("2026-09-28T02:00:00Z")); // 03:00 BST
  assert.equal(later.generated, false);
  assert.deepEqual(await dreamDates(), ["2026-09-28"]);
});

test("a GMT winter night dreams from 01:00 local, keyed the morning's date", async () => {
  const early = await processDream(t.env, false, WIDE, false, new Date("2026-12-15T22:10:00Z"));
  assert.match(early.reason, /not the dreaming hours/);
  const out = await processDream(t.env, false, WIDE, false, new Date("2026-12-16T01:10:00Z"));
  assert.equal(out.generated, true, out.reason);
  assert.deepEqual(await dreamDates(), ["2026-12-16"]);
  const again = await processDream(t.env, false, WIDE, false, new Date("2026-12-16T03:00:00Z"));
  assert.equal(again.generated, false);
  // A day tick never dreams.
  const day = await processDream(t.env, false, WIDE, false, new Date("2026-12-16T12:00:00Z"));
  assert.match(day.reason, /not the dreaming hours/);
});

test("orient's last-night floor is the mind's local yesterday, not the server's", async () => {
  await t.db.query(
    `INSERT INTO dreams (dream_date, content, emotional_seed, fragments)
     VALUES ('2026-09-28', 'tonight', 'calm', '[{"id":"observations:1","known_as":"lived"}]')`
  );
  // 07:00 BST on the 28th: yesterday is the 27th, the dream counts.
  assert.match(await readDreamProvenance(t.env, new Date("2026-09-28T06:00:00Z")), /1 lived/);
  // Two local days later it no longer does.
  assert.equal(await readDreamProvenance(t.env, new Date("2026-09-30T06:00:00Z")), "");
});

test("a tenant's <SLUG>_MIND_TIMEZONE overrides the base zone, and the local env carries it", async () => {
  const base = {
    ...t.env,
    MIND_TIMEZONE: "Europe/London",
    TENANT_SLUGS: "GRAIN",
    POSTGRES_GRAIN: t.env.POSTGRES,
    IMAGES_GRAIN: {} as R2Bucket,
    GRAIN_MIND_API_KEY: "grain-key-for-test",
    GRAIN_MIND_TIMEZONE: "America/New_York",
  } as unknown as Env;
  const grain = tenantEnvFor("GRAIN", base)!;
  assert.equal(mindTimeZone(grain), "America/New_York");
  assert.equal(mindTimeZone(base), "Europe/London");
  // Without its own zone a tenant keeps the base one; with neither, London.
  const plain = tenantEnvFor("GRAIN", { ...base, GRAIN_MIND_TIMEZONE: undefined, MIND_TIMEZONE: "Asia/Tokyo" } as Env)!;
  assert.equal(mindTimeZone(plain), "Asia/Tokyo");
  assert.equal(mindTimeZone({}), "Europe/London");
  assert.equal(mindTimeZone({ MIND_TIMEZONE: "Not/AZone" }), "Europe/London");

  // 01:30 BST is 20:30 in New York: London's dreaming hours, Grain's evening.
  const early = await processDream(grain, false, WIDE, false, new Date("2026-09-28T00:30:00Z"));
  assert.match(early.reason, /not the dreaming hours/);
  // 01:30 EDT on the 28th (05:30 UTC) is Grain's dreaming hour, keyed the 28th.
  const night = await processDream(grain, false, WIDE, false, new Date("2026-09-28T05:30:00Z"));
  assert.equal(night.generated, true, night.reason);
  assert.deepEqual(await dreamDates(), ["2026-09-28"]);

  const config = parseLocalRuntimeConfig({
    TENANT_SLUGS: "LINNET",
    BASE_MIND_SLUG: "SILAS",
    MIND_SILAS_DATABASE: "mind_silas", MIND_SILAS_USER: "mind_silas_app", MIND_SILAS_PASSWORD: "silas-password",
    MIND_API_KEY: "example-api-key-for-test",
    MIND_LINNET_DATABASE: "mind_linnet", MIND_LINNET_USER: "mind_linnet_app", MIND_LINNET_PASSWORD: "linnet-password",
    LINNET_MIND_API_KEY: "linnet-api-key-for-test",
  });
  const local = buildLocalEnv(config, { MIND_TIMEZONE: "Europe/London", LINNET_MIND_TIMEZONE: "Australia/Sydney" });
  assert.equal(mindTimeZone(local), "Europe/London");
  assert.equal(mindTimeZone(tenantEnvFor("LINNET", local)!), "Australia/Sydney");
});
