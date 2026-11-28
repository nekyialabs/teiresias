import assert from "node:assert/strict";
import { test } from "node:test";

import { relativeTime } from "../src/tools/compass/read";
import { getRelativeTime } from "../src/shared/time";
import { UNKNOWN_DATE } from "../src/shared/text";

// Item 19 (25 Oct 2026): "yesterday" is the previous calendar day in the mind's
// zone. It used to be anything 24 to 47 hours ago, which at 00:30 includes the
// evening of the day before yesterday.

const at = (iso: string) => new Date(iso);
const LON = "Europe/London";   // GMT in December
const AKL = "Pacific/Auckland"; // UTC+13 in December

test("under a day is minutes and hours, as before", () => {
  const now = at("2026-12-10T10:00:00Z");
  assert.equal(getRelativeTime(at("2026-12-10T09:59:40Z"), LON, now), "just now");
  assert.equal(getRelativeTime(at("2026-12-10T09:15:00Z"), LON, now), "45m ago");
  assert.equal(getRelativeTime(at("2026-12-09T23:59:00Z"), LON, now), "10h ago");
  assert.equal(getRelativeTime(at("2026-12-09T10:30:00Z"), LON, now), "23h ago");
});

test("yesterday is the previous calendar day", () => {
  const now = at("2026-12-10T10:00:00Z");
  assert.equal(getRelativeTime(at("2026-12-09T09:00:00Z"), LON, now), "yesterday", "25 hours ago, on the 9th");
  assert.equal(getRelativeTime(at("2026-12-09T00:10:00Z"), LON, now), "yesterday");
});

test("the evening of the day before yesterday, seen at half past midnight, is two days ago (it was 'yesterday')", () => {
  const now = at("2026-12-10T00:30:00Z");
  assert.equal(getRelativeTime(at("2026-12-08T23:00:00Z"), LON, now), "2 days ago", "25.5 hours ago, but on the 8th");
  assert.equal(getRelativeTime(at("2026-12-09T23:00:00Z"), LON, now), "1h ago");
  assert.equal(getRelativeTime(at("2026-12-09T00:30:00Z"), LON, now), "yesterday", "exactly a day ago, on the 9th");
});

test("2 to 6 days are calendar days; a week or more is a date, in the mind's zone", () => {
  const now = at("2026-12-10T10:00:00Z");
  assert.equal(getRelativeTime(at("2026-12-08T09:00:00Z"), LON, now), "2 days ago");
  assert.equal(getRelativeTime(at("2026-12-04T23:30:00Z"), LON, now), "6 days ago");
  assert.equal(getRelativeTime(at("2026-12-03T12:00:00Z"), LON, now), "3 Dec");
});

test("the mind's zone decides the day: the same two instants are 'yesterday' in London and two days ago in Auckland", () => {
  const then = at("2026-12-09T10:30:00Z");   // 23:30 on the 9th in Auckland
  const now = at("2026-12-10T11:30:00Z");    // 00:30 on the 11th in Auckland, 25 hours on
  assert.equal(getRelativeTime(then, LON, now), "yesterday");
  assert.equal(getRelativeTime(then, AKL, now), "2 days ago");
});

test("a day that is not a date says so", () => {
  assert.equal(getRelativeTime(new Date("nonsense"), LON, at("2026-12-10T10:00:00Z")), UNKNOWN_DATE);
  assert.equal(UNKNOWN_DATE, "a date I can't read");
  assert.equal(relativeTime("nonsense", LON), UNKNOWN_DATE);
});

test("compass: the same calendar-day rule (it called 11 hours ago 'today' and 35 hours ago 'yesterday')", () => {
  const now = at("2026-12-10T10:00:00Z");
  assert.equal(relativeTime("2026-12-10T01:00:00Z", LON, now), "today");
  assert.equal(relativeTime("2026-12-09T23:00:00Z", LON, now), "yesterday", "11 hours ago, but the 9th");
  assert.equal(relativeTime("2026-12-08T23:00:00Z", LON, now), "2d ago", "35 hours ago, but the 8th");
  assert.equal(relativeTime("2026-11-20T12:00:00Z", LON, now), "2w ago");
  assert.equal(relativeTime(null, LON, now), "never asserted");
  assert.equal(relativeTime("2026-12-10T01:00:00Z", AKL, at("2026-12-10T11:30:00Z")), "yesterday", "in Auckland it is already the 11th");
});
