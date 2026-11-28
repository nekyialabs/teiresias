// One owner for "how long since" (Phase 2 D1). The four wordings that were
// written apart (mood cloud, mind_health, drive_state, the subconscious line)
// are named styles of ageText; this holds each to the function it replaced,
// kept below as a copy, across every minute from before "now" to ten days.
import test from "node:test";
import assert from "node:assert/strict";
import { ageText } from "../src/voice/common";

// The originals, copied as they were.
function oldCloud(then: Date, now: Date): string {
  const mins = Math.max(0, Math.floor((now.getTime() - then.getTime()) / 60000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 72) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}
function oldShort(at: Date, now: Date): string {
  const minutes = Math.floor(Math.max(0, now.getTime() - at.getTime()) / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}
function oldGauge(at: Date, now: Date): string {
  const min = Math.max(0, (now.getTime() - at.getTime()) / 60000);
  if (min < 60) return `${Math.round(min)}m ago`;
  if (min < 48 * 60) return `${(min / 60).toFixed(1)}h ago`;
  return `${Math.round(min / 1440)}d ago`;
}
function oldNearest(then: Date, now: Date): string {
  const ageMs = now.getTime() - then.getTime();
  const ageHours = Math.round(ageMs / (1000 * 60 * 60));
  const ageMins = Math.round(ageMs / (1000 * 60));
  return ageMins < 60 ? `${ageMins}m ago` : `${ageHours}h ago`;
}

const now = new Date("2026-10-05T12:00:00Z");
// Every 20 seconds from 30 minutes in the future to ten days back, plus the edges of each unit.
const offsets: number[] = [];
for (let s = -1800; s <= 10 * 86400; s += 20) offsets.push(s * 1000);
for (const edge of [60, 3600, 48 * 3600, 72 * 3600, 86400]) for (const d of [-1000, -1, 0, 1, 999, 1000]) offsets.push(edge * 1000 + d);

test("ageText reproduces each of the four formatters it replaced", () => {
  for (const ms of offsets) {
    const then = new Date(now.getTime() - ms);
    assert.equal(ageText(then, now, "words"), oldCloud(then, now), `words ${ms}`);
    assert.equal(ageText(then, now, "bare"), oldShort(then, now), `bare ${ms}`);
    assert.equal(ageText(then, now, "gauge"), oldGauge(then, now), `gauge ${ms}`);
    assert.equal(ageText(then, now, "nearest"), oldNearest(then, now), `nearest ${ms}`);
  }
});

test("ageText: the wordings, spelled out", () => {
  const M = 60_000, H = 60 * M, D = 24 * H;
  const at = (ms: number) => new Date(now.getTime() - ms);
  assert.deepEqual([0, 40 * M, 2 * H, 71 * H, 72 * H, 10 * D].map((ms) => ageText(at(ms), now, "words")),
    ["just now", "40m ago", "2h ago", "71h ago", "3d ago", "10d ago"]);
  assert.deepEqual([0, 59 * M, 60 * M, 23 * H + 59 * M, D, -5 * M].map((ms) => ageText(at(ms), now, "bare")),
    ["0m", "59m", "1h", "23h", "1d", "0m"]);
  assert.deepEqual([3 * M, 150 * M, 47 * H, 48 * H, 4 * D].map((ms) => ageText(at(ms), now, "gauge")),
    ["3m ago", "2.5h ago", "47.0h ago", "2d ago", "4d ago"]);
  assert.deepEqual([29 * M + 40_000, 59 * M + 40_000, 90 * M, -5 * M].map((ms) => ageText(at(ms), now, "nearest")),
    ["30m ago", "1h ago", "2h ago", "-5m ago"]);
  assert.equal(ageText(new Date(NaN), now, "nearest"), "NaNh ago");
});
