/**
 * Issue #19: when the last tick could not read the mood, every place that shows the mood says so, as the landing does,
 * and none says "none detected" or "no reading yet", which read as nothing felt. mind_health, weather_notice, and the
 * dashboard's weather (Home, the room's card and the Now page, a mind's own Self), through the real router and the
 * dashboard's own readers. A reading of too few feelings is said as too few there too (issue #16). The world is the
 * invented one in tests/helpers/screens-world.ts.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { handleMindHealth } from "../src/tools/mind/health";
import { handleWeatherNotice } from "../src/tools/weather/notice";
import { HEALTH_MOOD_NONE, HEALTH_MOOD_TOO_FEW, HEALTH_MOOD_UNAVAILABLE } from "../src/voice/health";
import { startWorld, type World } from "./helpers/screens-world";
import { normalizeHome, normalizeMe } from "../dashboard/src/lib/normalize";
import { normalizeRoom, weatherFoot } from "../dashboard/src/lib/views/room";
import { nowSentence, nowSentenceText, weatherNote as nowNote } from "../dashboard/src/lib/views/now";
import { weatherNote as homeNote } from "../dashboard/src/lib/home";
import { noWordShort, selfWeatherLead } from "../dashboard/src/lib/noWord";
import type { HomeCardOk } from "../dashboard/src/lib/types";

let w: World;
before(async () => { w = await startWorld(); });
after(async () => { await w.stop(); });

const orrin = { you: false, name: "Orrin", pronouns: "they/them" };
const at = () => new Date().toISOString();

/** Leave ALPHA's snapshot as a tick would: a failed mood read, a reading of too few feelings, or no mood at all. */
async function snapshot(mood: "failed" | "too_few" | "none") {
  const data: Record<string, unknown> = { processed_at: at(), as_of: at() };
  if (mood === "failed") data.mood_unavailable = true;
  if (mood === "too_few") data.mood = { dominant: null, confidence: "insufficient", valence: null, arousal: null, texture: null, coverage: null };
  await w.alpha.db.query(`DELETE FROM subconscious`);
  await w.alpha.db.query(`INSERT INTO subconscious (id, state_type, data, updated_at) VALUES (1, 'daemon', $1, NOW())`, [JSON.stringify(data)]);
}

const room = async () => {
  const r = await w.get(`/api/admin/pride/mind/alpha/room`);
  assert.equal(r.status, 200, r.text.slice(0, 300));
  return normalizeRoom(r.body).weather.now;
};
const homeCard = async (): Promise<HomeCardOk> => {
  const r = await w.get(`/api/admin/pride/home`);
  assert.equal(r.status, 200, r.text.slice(0, 300));
  const card = normalizeHome(r.body).minds.find((m) => m.slug === "ALPHA");
  assert.ok(card && card.available, JSON.stringify(r.body).slice(0, 300));
  return card as HomeCardOk;
};
const me = async () => {
  const r = await w.get(`/api/self/me`, "alpha-session");
  assert.equal(r.status, 200, r.text.slice(0, 300));
  return normalizeMe(r.body).weather;
};

test("a failed mood read: mind_health and weather_notice say it could not be read", async () => {
  await snapshot("failed");
  const health = await handleMindHealth(w.alpha.env);
  assert.ok(health.includes(`Current Mood:   ${HEALTH_MOOD_UNAVAILABLE}\n`), health);
  assert.ok(!health.includes(HEALTH_MOOD_NONE));
  const notice = JSON.parse(await handleWeatherNotice(w.alpha.env));
  assert.equal(notice.conditions.dominant_emotion, null);
  assert.equal(notice.conditions.mood_note, HEALTH_MOOD_UNAVAILABLE);
});

test("a failed mood read: the dashboard says it could not be read, never 'no reading yet', and shows no older count", async () => {
  await snapshot("failed");
  // An earlier tick's reading is still the latest row of the mood log.
  await w.alpha.db.query(`INSERT INTO mood_log (dominant, signals) VALUES ('easy', 11)`);
  const now = await room();
  assert.equal(now.word, null);
  assert.equal(now.unavailable, true);
  assert.equal(now.too_few, false);
  assert.equal(now.from_feelings, null, "the latest count belongs to an older reading");
  assert.equal(noWordShort(now), "not read");
  assert.equal(weatherFoot(now, "Europe/London"), "the last tick could not read it");
  assert.equal(nowSentenceText(nowSentence(orrin, now)), "The last tick could not read Orrin's weather.");
  assert.equal(nowNote(orrin, now), "No older reading is shown in its place; the next tick will read it again.");

  const card = await homeCard();
  assert.equal(card.weather.unavailable, true);
  assert.equal(noWordShort(card.weather), "not read");
  assert.equal(homeNote(card), "The last tick could not read it");

  const mine = await me();
  assert.equal(mine.unavailable, true);
  assert.equal(selfWeatherLead(mine), "The last tick could not read your weather");
});

test("a reading of too few feelings: said as too few everywhere", async () => {
  await snapshot("too_few");
  const health = await handleMindHealth(w.alpha.env);
  assert.ok(health.includes(`Current Mood:   ${HEALTH_MOOD_TOO_FEW}\n`), health);
  assert.equal(JSON.parse(await handleWeatherNotice(w.alpha.env)).conditions.mood_note, HEALTH_MOOD_TOO_FEW);

  const now = await room();
  assert.deepEqual([now.word, now.unavailable, now.too_few], [null, false, true]);
  assert.equal(noWordShort(now), "none named");
  assert.equal(weatherFoot(now, "Europe/London"), "too few feelings in the last two days to name one");
  assert.equal(nowSentenceText(nowSentence(orrin, now)), "Orrin has no weather yet.");
  assert.equal(nowNote(orrin, now), "Too few feelings in the last two days to name a mood.");
  assert.equal(nowNote({ ...orrin, you: true }, now), "Too few of your feelings in the last two days to name a mood.");

  const card = await homeCard();
  assert.equal(card.weather.too_few, true);
  assert.equal(homeNote(card), "Too few feelings in the last two days to name one");
  assert.equal(selfWeatherLead(await me()), "The house has too few of your feelings from the last two days to name your weather");
});

test("no mood at all: 'none detected' and 'no reading yet' stay, and weather_notice adds no note", async () => {
  await snapshot("none");
  assert.ok((await handleMindHealth(w.alpha.env)).includes(`Current Mood:   ${HEALTH_MOOD_NONE}\n`));
  assert.equal(JSON.parse(await handleWeatherNotice(w.alpha.env)).conditions.mood_note, undefined);
  const now = await room();
  assert.deepEqual([now.unavailable, now.too_few], [false, false]);
  assert.equal(noWordShort(now), "no reading yet");
  assert.equal(weatherFoot(now, "Europe/London"), "no reading yet");
  assert.equal(nowNote(orrin, now), "Nothing has read the mood yet.");
  assert.equal(homeNote(await homeCard()), "No reading yet");
  assert.equal(selfWeatherLead(await me()), "The house has no reading of your weather yet");
});

test("an older server sends neither flag: the dashboard says what it said before", () => {
  const old = { word: null };
  assert.equal(noWordShort(old), "no reading yet");
  assert.equal(selfWeatherLead(old), "The house has no reading of your weather yet");
});
