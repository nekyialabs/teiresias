// The dashboard's day is the mind's local day. The invented world (tests/helpers/screens-world.ts) must read the same at
// any hour and on any date, so each test here stands the clock still at a moment that used to break it, builds the world
// there, and asks the same questions the real-clock tests (tests/screens-views.test.ts) ask:
//   - just after local midnight, winter and summer: "today's calls" are the six the world logged today, however few
//     minutes of the day have passed (the calls_failed attention went missing in the first half hour);
//   - the evening the clocks went back and the day after they went forward: readings a day apart are still a day apart
//     (the weather counted 2 days where it had 3, and 5 words where it had 6).
// Only Date is stopped (PGlite's NOW() follows it); the test's own context puts it back.
import assert from "node:assert/strict";
import { test } from "node:test";

import { startWorld } from "./helpers/screens-world";

const MOMENTS: Array<[string, string]> = [
  ["2026-10-27T00:03:00Z", "00:03 London, winter (GMT)"],
  ["2026-10-27T00:00:20Z", "twenty seconds after local midnight, winter"],
  ["2026-06-15T23:03:00Z", "23:03 UTC in summer = 00:03 London (BST)"],
  ["2026-10-26T23:30:00Z", "23:30 UTC, the first evening back on GMT (the 25 Oct 25-hour day two days behind)"],
  ["2026-03-29T01:30:00Z", "just after the clocks went forward (a 23-hour day)"],
  ["2026-03-29T23:03:00Z", "00:03 London on the 30 Mar, the morning after the clocks went forward"],
  ["2026-10-27T12:00:00Z", "noon, as a control"],
];

for (const [iso, label] of MOMENTS) {
  test(`the dashboard world reads the same at ${label}`, async (c) => {
    c.mock.timers.enable({ apis: ["Date"], now: new Date(iso).getTime() });
    const w = await startWorld();
    try {
      const mind = (view: string, query = "") => w.get(`/api/admin/pride/mind/${w.slug.toLowerCase()}/${view}${query}`);
      const ok = async (view: string, query = "") => {
        const r = await mind(view, query);
        assert.equal(r.status, 200, `${view}${query}: ${r.text.slice(0, 300)}`);
        return r.body;
      };

      const home = await ok("home");
      assert.equal(home.weather.running_days, 3, "three local days of easy");
      assert.deepEqual(home.attention.map((a: { kind: string }) => a.kind), ["tick_failed", "unembedded", "calls_failed"]);
      assert.match(home.attention[2].text, /^1 tool call failed today\.$/, "today's failed call is today; the refused one is not a failure (audit 3#1)");

      const room = await ok("room");
      assert.equal(room.weather.days.at(-1).word, "easy", "today is the last day");
      assert.equal(room.weather.days.filter((d: { word: string | null }) => d.word !== null).length, 6);
      assert.equal(room.ledger_today.calls, 6, "the six calls logged today are today's");
      assert.equal(room.ledger_today.by_hour.reduce((a: number, b: number) => a + b, 0), 6);

      const logs = await ok("logs");
      assert.equal(logs.calls.total, 8);
      assert.equal(logs.calls.rows[0].ms, 640, "newest first");
      assert.equal(logs.calls.rows.at(-1).client, null, "the oldest is the call from three days back");
    } finally {
      await w.stop();
    }
  });
}
