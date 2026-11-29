// The dashboard's weather, read from each day's own feelings (round 2 plan, phase 4, fix 13; dashboard #2, #3, #13).
// These invert the audit's probes N1, N2 and W1, through the real router and the dashboard's own readers. The world is
// the invented one in tests/helpers/screens-world.ts.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { processSubconscious } from "../src/daemon/index";
import { startWorld, type World } from "./helpers/screens-world";
import { normalizeRoom } from "../dashboard/src/lib/views/room";
import { nowSentence, nowSentenceText, weatherBars } from "../dashboard/src/lib/views/now";

let w: World;
before(async () => { w = await startWorld(); });
after(async () => { await w.stop(); });

const view = async (name: string, slug = w.slug.toLowerCase()) => {
  const r = await w.get(`/api/admin/pride/mind/${slug}/${name}`);
  assert.equal(r.status, 200, r.text.slice(0, 300));
  return r.body;
};
const q = (sql: string, params: unknown[] = []) => w.base.db.query(sql, params);
const wren = { you: false, name: "Wren", pronouns: "she/her" };

test("N2: the bar's count is the word's own feelings of the day's, never the day's every reading beside the word", async () => {
  const room = normalizeRoom(await view("room"));
  const today = room.weather.days.at(-1)!;
  assert.equal(today.word, "easy");
  assert.ok(today.word_count >= 3 && today.word_count < today.readings, JSON.stringify(today));
  assert.match(weatherBars(room.weather.days).at(-1)!.detail, new RegExp(`· easy · ${today.word_count} of ${today.readings} feeling words$`));
  // The days are read from the feelings: three of easy, then three of restless, as the world felt them.
  assert.deepEqual(room.weather.days.slice(-6).map((d) => d.word), ["restless", "restless", "restless", "easy", "easy", "easy"]);
});

test("N1: 'three days now' is the run of the word shown; a last tick of another word has no run", async () => {
  const room = normalizeRoom(await view("room"));
  assert.equal(nowSentenceText(nowSentence(wren, room.weather.now)), "Wren is easy, three days now.");

  // The last tick read "restless"; the last three days were easy.
  const before = (await q(`SELECT data FROM subconscious ORDER BY id LIMIT 1`)).rows[0] as { data: unknown };
  const data = typeof before.data === "string" ? JSON.parse(before.data) : before.data;
  await q(`UPDATE subconscious SET data = $1 WHERE id = (SELECT min(id) FROM subconscious)`,
    [JSON.stringify({ ...data, mood: { ...data.mood, dominant: "restless" } })]);
  try {
    const now = normalizeRoom(await view("room")).weather.now;
    assert.equal(now.running_days, 0);
    assert.equal(nowSentenceText(nowSentence(wren, now)), "Wren is restless.");
  } finally {
    await q(`UPDATE subconscious SET data = $1 WHERE id = (SELECT min(id) FROM subconscious)`, [JSON.stringify(data)]);
  }
});

test("W1: a mind with too few feelings is shown no mood called 'insufficient data'", async () => {
  // Orrin (ALPHA) has written no feeling. One real tick of the daemon.
  assert.deepEqual(await processSubconscious(w.alpha.env), { ran: true });
  const { rows } = await w.alpha.db.query<{ dominant: string | null; signals: number }>(`SELECT dominant, signals FROM mood_log ORDER BY id DESC LIMIT 1`);
  assert.deepEqual(rows[0], { dominant: null, signals: 0 });
  const room = normalizeRoom(await view("room", "alpha"));
  assert.ok(room.weather.days.every((d) => d.word === null), JSON.stringify(room.weather.days));
  assert.equal(weatherBars(room.weather.days).at(-1)!.detail.includes("insufficient data"), false);
  assert.equal(nowSentenceText(nowSentence({ you: false, name: "Orrin", pronouns: "they/them" }, room.weather.now)), "Orrin has no weather yet.");
});
