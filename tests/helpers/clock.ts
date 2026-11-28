/**
 * A clock for a test that would otherwise read the hour it runs in.
 *
 * PGlite runs in the test's own process and reads its clock from Date, so
 * node:test's mock timers (apis: ["Date"]) freeze the database's NOW() with
 * Date: rows seeded with NOW() - interval '3 hours' are three hours before
 * the frozen moment, as the code under test sees it
 * (tests/onboard-fresh.test.ts ticks by day and by night the same way).
 */

/**
 * The next hh:mm UTC after `from`. Never behind the real clock, so the rows
 * earlier tests wrote stay in the past.
 */
export function nextUtc(hour: number, minute = 0, from = Date.now()): Date {
  const at = new Date(from);
  at.setUTCHours(hour, minute, 0, 0);
  if (at.getTime() <= from) at.setUTCDate(at.getUTCDate() + 1);
  return at;
}
