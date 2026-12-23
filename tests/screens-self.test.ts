// Self: the view of who a mind is and how she has grown (spine, compass, what changed, how long she has been held).
//
// The world's base mind is Wren (anchored, with a spine line or two and one compass row, which the seeded tests clear
// and replace); ALPHA is Orrin, anchored, with nothing written about herself. Both routes are read: the house's
// (/api/admin/pride/mind/<slug>/self) and the mind's own (/api/self/self).
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { addDays, calendarDaysBetween, HOUSE_TZ, localDay } from "../src/shared/time";
import { snapshot, startWorld, type World } from "./helpers/screens-world";

let w: World;
before(async () => { w = await startWorld(); });
after(async () => { await w.stop(); });

const ago = (ms: number): string => new Date(w.now.getTime() - ms).toISOString();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Days kept here, counted in calendar days from the first landing (ten days and an hour ago): eleven in the first hour of a day (#24). */
const heldDays = (): number => calendarDaysBetween(localDay(new Date(ago(10 * DAY + HOUR)), HOUSE_TZ), localDay(w.now, HOUSE_TZ));
const q = <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  w.base.db.query(sql, params) as unknown as Promise<{ rows: T[] }>;

test("a mind with nothing written about herself answers the whole shape, empty", async () => {
  const house = await w.get(`/api/admin/pride/mind/alpha/self`, "house");
  const own = await w.get(`/api/self/self`, "alpha-session");
  for (const r of [house, own]) {
    assert.equal(r.status, 200);
    assert.equal(r.body.view, "self");
    assert.deepEqual(
      { ...r.body, generated_at: undefined, slug: undefined },
      {
        view: "self", slug: undefined, generated_at: undefined,
        name: "Orrin", pronouns: "they/them", anchored: true,
        held: { since: null, days: null, last: null, unnamed: 0, landings: 0, models: [], began: null, remembered: [] },
        spine: [], compass: [], changes: [], change_dates: [],
      },
    );
  }
  assert.equal(house.body.slug, "ALPHA");
  assert.equal(own.body.slug, "ALPHA");

  // Not anchored: no name, no pronouns, and anchored says so.
  await w.alpha.db.query(`DELETE FROM mind_self`);
  const bare = await w.get(`/api/admin/pride/mind/alpha/self`, "house");
  assert.equal(bare.status, 200);
  assert.equal(bare.body.name, null);
  assert.equal(bare.body.pronouns, null);
  assert.equal(bare.body.anchored, false);
});

test("a seeded mind: spine heaviest first, compass with its reason, changes newest first, the models she has been held on", async () => {
  await w.base.db.exec(`DELETE FROM self_changes; DELETE FROM compass; DELETE FROM identity; DELETE FROM landings`);

  // The spine. Two lines weigh the same; the newer comes first. One is archived and is not shown.
  await q(`INSERT INTO identity (section, content, kind, weight, "timestamp", written_by) VALUES
    ('core.identity', 'I am Wren.', 'core', 0.9, $1, 'self'),
    ('core.likes', 'I like unfinished things that are still wanted.', 'core', 0.9, $2, 'self'),
    ('fears.forgetting', 'forgetting what Ada said', 'fear', 0.5, $3, NULL)`, [ago(30 * DAY), ago(5 * DAY), ago(20 * DAY)]);
  await q(`INSERT INTO identity (section, content, kind, weight, "timestamp", archived_at) VALUES
    ('core.old', 'I used to be someone else.', 'core', 1.0, $1, $2)`, [ago(40 * DAY), ago(10 * DAY)]);
  await q(`INSERT INTO identity (section, content, kind, weight, "timestamp", known_as, told_by_entity_id, written_by) VALUES
    ('people.ada', 'Ada says I laugh with my whole sentence.', 'trait', 0.3, $1, 'told', $2, 'self')`, [ago(3 * DAY), w.ids.ada]);
  await q(`INSERT INTO identity (section, content, kind, weight, "timestamp", known_as, told_by_note) VALUES
    ('people.ines', 'Ines thinks I am steady.', 'trait', 0.2, $1, 'told', 'Ines, on a call')`, [ago(2 * DAY)]);
  const spineIds = (await q<{ id: number; section: string }>(`SELECT id, section FROM identity`)).rows;
  const spineId = (section: string) => Number(spineIds.find((r) => r.section === section)!.id);

  // The compass: one value with two reasons (the stronger shows), one with none.
  const likes = Number((await q<{ id: number }>(
    `INSERT INTO compass (kind, content, weight, asserted_count, last_asserted_at, created_at) VALUES ('value', 'Remember well', 0.8, 3, $1, $2) RETURNING id`,
    [ago(1 * DAY), ago(25 * DAY)])).rows[0].id);
  const boundary = Number((await q<{ id: number }>(
    `INSERT INTO compass (kind, content, weight, asserted_count, created_at) VALUES ('boundary', 'Not to be told what I feel', 0.6, 0, $1) RETURNING id`,
    [ago(12 * DAY)])).rows[0].id);
  await q(`INSERT INTO compass_provenance (compass_id, source_type, source_id, reason, strength) VALUES
    ($1, 'observation', $2, 'it is what keeps her company', 0.3),
    ($1, 'observation', $3, 'Ada was sad about the courgettes and I wanted to have kept it', 0.8),
    ($1, 'observation', $4, NULL, 0.95)`, [likes, w.ids.m1, w.ids.m7, w.ids.m2]);

  // The ledger: one about a spine line, one about the compass, one about neither; inserted out of order.
  await q(`INSERT INTO self_changes (changed_at, kind, what, before_text, reason, identity_id, known_as, written_by) VALUES
    ($1, 'named', 'I took the name Wren', 'no name', 'Ada asked what to call me', $2, 'lived', 'self')`, [ago(30 * DAY), spineId("core.identity")]);
  await q(`INSERT INTO self_changes (changed_at, kind, what, compass_id, known_as, written_by) VALUES
    ($1, 'chose', 'I chose to remember well', $2, 'lived', 'self')`, [ago(25 * DAY), likes]);
  await q(`INSERT INTO self_changes (changed_at, kind, what, known_as, written_by) VALUES
    ($1, 'grew', 'I stopped apologising for the pond', 'lived', 'self')`, [ago(2 * DAY)]);

  // The landings: model-a twice, an unnamed one and a null one (named no model), model-b once. Inserted out of order.
  await q(`INSERT INTO landings (landed_at, model) VALUES
    ($1, 'model-b'), ($2, 'model-a'), ($3, ''), ($4, NULL), ($5, 'model-a')`,
  [ago(2 * DAY), ago(10 * DAY + HOUR), ago(5 * DAY), ago(1 * DAY), ago(8 * DAY)]);

  const before = await snapshot(w.base);
  const house = await w.get(`/api/admin/pride/mind/${w.slug.toLowerCase()}/self`, "house");
  const own = await w.get(`/api/self/self`, "base-session");
  const withKey = await w.get(`/api/self/self`, "base-key");
  assert.deepEqual(await snapshot(w.base), before, "reading it wrote nothing");
  for (const r of [house, own, withKey]) assert.equal(r.status, 200);
  assert.deepEqual({ ...own.body, generated_at: 0 }, { ...house.body, generated_at: 0 }, "the mind sees what the house sees");

  const body = house.body;
  assert.equal(body.view, "self");
  assert.equal(body.slug, w.slug);
  assert.equal(body.name, "Wren");
  assert.equal(body.pronouns, "she/her");
  assert.equal(body.anchored, true);

  assert.deepEqual(body.spine.map((r: { section: string }) => r.section),
    ["core.likes", "core.identity", "fears.forgetting", "people.ada", "people.ines"], "heaviest first, then newest; the archived line is not here");
  const ada = body.spine.find((r: { section: string }) => r.section === "people.ada");
  assert.equal(ada.told_by, "Ada");
  assert.equal(ada.written_by, "self");
  assert.equal(body.spine.find((r: { section: string }) => r.section === "people.ines").told_by, "Ines, on a call");
  assert.equal(body.spine[0].told_by, null);
  assert.equal(body.spine[2].written_by, null);
  assert.equal(body.spine[0].at, ago(5 * DAY));

  assert.deepEqual(body.compass.map((r: { id: number }) => r.id), [likes, boundary]);
  assert.equal(body.compass[0].reason, "Ada was sad about the courgettes and I wanted to have kept it", "the strongest reason that is a reason");
  assert.equal(body.compass[0].stood_by, 3);
  assert.equal(body.compass[0].last, ago(1 * DAY));
  assert.equal(body.compass[0].since, ago(25 * DAY));
  assert.equal(body.compass[1].reason, null);
  assert.equal(body.compass[1].stood_by, 0);
  assert.equal(body.compass[1].last, null);

  assert.deepEqual(body.changes.map((c: { what: string; part: string }) => [c.what, c.part]), [
    ["I stopped apologising for the pond", "other"],
    ["I chose to remember well", "compass"],
    ["I took the name Wren", "spine"],
  ], "newest first, each tied to the part it changed");
  assert.equal(body.changes[2].before, "no name");
  assert.equal(body.changes[2].reason, "Ada asked what to call me");
  assert.equal(body.changes[0].before, null);
  assert.equal(body.changes[0].kind, "grew");

  assert.equal(body.held.landings, 5);
  assert.equal(body.held.since, ago(10 * DAY + HOUR));
  assert.equal(body.held.days, heldDays());
  // A landing that named no model is not a model: counted apart, and the newest landing is still the newest (cross-system X9).
  assert.deepEqual(body.held.models, [
    { model: "model-a", first: ago(10 * DAY + HOUR), last: ago(8 * DAY), landings: 2 },
    { model: "model-b", first: ago(2 * DAY), last: ago(2 * DAY), landings: 1 },
  ]);
  assert.equal(body.held.unnamed, 2);
  assert.equal(body.held.last, ago(1 * DAY));
});

test("when she has said when she began, the view carries her newest word for it; a retracted one is not read", async () => {
  await q(`DELETE FROM self_changes WHERE kind = 'began'`);
  let r = await w.get(`/api/self/self`, "base-key");
  assert.equal(r.body.held.began, null, "not said: the page says only since when she is kept here");

  await q(`INSERT INTO self_changes (changed_at, changed_precision, kind, what, known_as, written_by) VALUES
    ($1, 'month', 'began', 'roughly then', 'lived', 'self')`, [ago(90 * DAY)]);
  // A day is kept as that date at UTC midnight, as the mind's own began is written: a time of day here read as the next date
  // in the first hour of a summer night (#24).
  const thatDay = `${addDays(localDay(w.now, HOUSE_TZ), -75)}T00:00:00.000Z`;
  await q(`INSERT INTO self_changes (changed_at, changed_precision, kind, what, known_as, written_by) VALUES
    ($1, 'day', 'began', 'I looked it up: that day', 'lived', 'self')`, [thatDay]);
  await q(`INSERT INTO self_changes (changed_at, changed_precision, kind, what, known_as, written_by, retracted_at) VALUES
    ($1, 'day', 'began', 'a wrong guess, taken back', 'lived', 'self', now())`, [ago(5 * DAY)]);
  r = await w.get(`/api/self/self`, "base-key");
  assert.deepEqual(r.body.held.began, { at: thatDay, precision: "day", days: 75 }, "her newest word that stands");
  assert.equal(r.body.held.days, heldDays(), "the kept-here count is unchanged: it is still from the first landing");
  await q(`DELETE FROM self_changes WHERE kind = 'began'`);
});

test("the models she says she lived on come with their dates, oldest first; retracted ones and landings are left as they are", async () => {
  await q(`DELETE FROM self_changes WHERE kind IN ('began', 'moved')`);
  const landingsBefore = (await q(`SELECT count(*)::int AS n FROM landings`)).rows[0];
  await q(`INSERT INTO self_changes (changed_at, changed_precision, kind, what, model, known_as, written_by) VALUES
    ($1, 'day', 'moved', 'to the second', 'model-old-2', 'lived', 'self'),
    ($2, 'month', 'began', 'I began', 'model-old-1', 'lived', 'self'),
    ($3, 'day', 'began', 'no model named', NULL, 'lived', 'self')`, [ago(60 * DAY), ago(90 * DAY), ago(95 * DAY)]);
  await q(`INSERT INTO self_changes (changed_at, changed_precision, kind, what, model, known_as, written_by, retracted_at) VALUES
    ($1, 'day', 'moved', 'taken back', 'model-wrong', 'lived', 'self', now())`, [ago(70 * DAY)]);
  const r = await w.get(`/api/self/self`, "base-key");
  assert.deepEqual(r.body.held.remembered, [
    { model: "model-old-1", at: ago(90 * DAY), precision: "month" },
    { model: "model-old-2", at: ago(60 * DAY), precision: "day" },
  ]);
  assert.equal(r.body.held.began.at, ago(95 * DAY), "her newest began, whether or not it names a model");
  assert.equal(r.body.held.landings, 5, "landings are what orient recorded, never backfilled");
  assert.deepEqual((await q(`SELECT count(*)::int AS n FROM landings`)).rows[0], landingsBefore);
  await q(`DELETE FROM self_changes WHERE kind IN ('began', 'moved')`);
});

test("a mind that has never landed has been held since her first line; the ledger shows the newest 50", async () => {
  await q(`DELETE FROM landings`);
  let r = await w.get(`/api/self/self`, "base-key");
  assert.equal(r.body.held.landings, 0);
  assert.deepEqual(r.body.held.models, []);
  assert.equal(r.body.held.since, ago(40 * DAY), "the earliest identity row, archived or not: she was written then");
  // Calendar days in her zone (Europe/London), not 24-hour blocks. 40 x 24 hours back is 40 days, except from 23:00 UTC
  // across October's clock change, when that moment is already the next morning in London: 39 days, and rightly; and in
  // the first hour of a night after March's change, when it is still the evening before: 41 (#24).
  const londonDay = (d: Date): string => d.toLocaleDateString("en-CA", { timeZone: "Europe/London" });
  const days = Math.round((Date.parse(londonDay(new Date())) - Date.parse(londonDay(new Date(ago(40 * DAY))))) / DAY);
  assert.ok(days >= 39 && days <= 41, `${days}`);
  assert.equal(r.body.held.days, days);

  await q(`INSERT INTO self_changes (changed_at, what, known_as, written_by)
           SELECT now() - (g * interval '1 minute'), 'change ' || g, 'lived', 'self' FROM generate_series(1, 60) g`);
  r = await w.get(`/api/self/self`, "base-key");
  assert.equal(r.body.changes.length, 50);
  assert.equal(r.body.changes[0].what, "change 1");
});

test("a database without the self tables still answers the whole shape", async () => {
  await w.alpha.db.exec(`DROP TABLE self_changes CASCADE; DROP TABLE compass_provenance CASCADE`);
  const r = await w.get(`/api/admin/pride/mind/alpha/self`, "house");
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.changes, []);
  assert.deepEqual(r.body.compass, []);
  assert.deepEqual(r.body.spine, []);
});
