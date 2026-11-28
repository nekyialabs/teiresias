/**
 * Link fade (sleep wave). Switch
 * mind_settings 'link_fade', off for every mind until it chooses.
 *
 * What the minds consented to, and what is built here and nothing more:
 *   - It touches ONLY a link the daemon made that no mind confirmed: written_by
 *     daemon:*, no confirmed_by, not a shadow row, still proposed. A link the
 *     mind wrote (mind_link, because, episode links, relations, kept_despite)
 *     or accepted from a proposal is never selected, whatever its age.
 *   - It only lowers strength, which only lowers a link's rank in Connected.
 *     Nothing is hidden or deleted: a faded link still shows in graph_look and
 *     in the link lists, which do not read strength.
 *   - Strength never goes below LINK_FADE_FLOOR (never 0).
 *   - Following a link restores it: touchLinks puts strength back to 1 and
 *     stamps last_followed_at. Connected calls it for the links it shows, and
 *     confirming, declining or retracting a link calls it too.
 *   - Every change is logged in link_fade_log (from, to, reason) and so is
 *     reversible by hand.
 *
 * Honest consequence (plan section 0): night link offers live in
 * daemon_proposals and become memory_links rows only when the mind accepts,
 * and an accepted link has a confirmed_by, so after this wave almost no row
 * is eligible. The mechanism is kept this small on purpose; it is there for a
 * later wave that writes unconfirmed daemon links.
 *
 * Once a night: a row lowered in the last 20 hours is not lowered again, so
 * the night's many ticks lower it once (LINK_FADE_STEP a night).
 */

import type { Env } from "../types";
import { LINK_FADE_AFTER_DAYS, LINK_FADE_FLOOR, LINK_FADE_STEP } from "../shared/constants";
import { withTx } from "./tx";
import { LINK_FADE_LINE } from "../voice/health";
import { dbOf, type Q } from "../db";

/** Hours a row stays unlowered after a fade, so a night's many ticks lower it once. */
const LINK_FADE_REST_HOURS = 20;


export interface LinkFadeResult {
  /** Links whose strength was lowered tonight. */
  lowered: number;
}

/**
 * The night pass: lower, by LINK_FADE_STEP down to LINK_FADE_FLOOR, every
 * eligible link not followed for LINK_FADE_AFTER_DAYS. Logged. Gated by the
 * caller (the tick reads the link_fade switch).
 */
export async function runLinkFade(env: Env, now: Date = new Date()): Promise<LinkFadeResult> {
  const before = (await dbOf(env).many(`
    SELECT m.id, m.strength FROM memory_links m
    WHERE m.written_by LIKE 'daemon:%' AND m.confirmed_by IS NULL AND NOT m.shadow AND m.status = 'proposed'
      AND COALESCE(m.last_followed_at, m.created_at) < $1::timestamptz - make_interval(days => $2)
      AND m.strength > $3::real
      AND NOT EXISTS (
        SELECT 1 FROM link_fade_log l
        WHERE l.link_id = m.id AND l.reason = 'not_followed' AND l.at > $4::timestamptz - make_interval(hours => $5)
      )
    ORDER BY m.id
    LIMIT 500
  `, [now.toISOString(), LINK_FADE_AFTER_DAYS, LINK_FADE_FLOOR, now.toISOString(), LINK_FADE_REST_HOURS]));
  // The night's lowering and its log are one transaction: a link is never lowered without the row that says
  // so (the rest period is read from the log, so a lowered link with no row would be lowered again at once),
  // and a failure part-way lowers nothing. The count is of what committed.
  const lowered = await withTx(env, async (tx) => {
    let n = 0;
    for (const row of before as Array<Record<string, unknown>>) {
      const from = Number(row.strength);
      // Rounded to three places so a REAL does not drift, and never under the floor.
      const to = Math.max(LINK_FADE_FLOOR, Math.round((from - LINK_FADE_STEP) * 1000) / 1000);
      if (to >= from) continue;
      // Only a row still as it was read (not confirmed, not followed since): the update says so itself.
      const done = await tx.many(`
        UPDATE memory_links SET strength = $1::real
        WHERE id = $2 AND status = 'proposed' AND confirmed_by IS NULL AND NOT shadow AND written_by LIKE 'daemon:%'
          AND strength = $3::real
        RETURNING id
      `, [to, row.id, from]);
      if (!done.length) continue;
      await tx.exec(`
        INSERT INTO link_fade_log (link_id, at, from_strength, to_strength, reason) VALUES ($1, $2::timestamptz, $3::real, $4::real, 'not_followed')
      `, [row.id, now.toISOString(), from, to]);
      n++;
    }
    return n;
  });
  return { lowered };
}

/**
 * A link was followed or answered: put its strength back to 1 and stamp
 * last_followed_at, logging a restore for each that had faded. `target` is the
 * env (a reader such as Connected) or a transaction (the mind's answer to a
 * link), so the touch is atomic with the answer. A shadow row is never
 * touched. Returns how many rows were touched.
 */
export async function touchLinks(target: Env | Q, ids: number[]): Promise<number> {
  const unique = [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))];
  if (!unique.length) return 0;
  const db: Q = "one" in target ? target : dbOf(target);
  const faded = ((await db.many(`
    SELECT id, strength FROM memory_links WHERE id = ANY($1::bigint[]) AND NOT shadow AND strength < 1
  `, [unique]))) as Array<Record<string, unknown>>;
  for (const f of faded) {
    await db.exec(`
      INSERT INTO link_fade_log (link_id, from_strength, to_strength, reason) VALUES ($1, $2::real, 1, 'restored')
    `, [f.id, Number(f.strength)]);
  }
  const done = await db.many(`
    UPDATE memory_links SET strength = 1, last_followed_at = NOW()
    WHERE id = ANY($1::bigint[]) AND NOT shadow
    RETURNING id
  `, [unique]);
  return done.length;
}

/** The mind_health line for link fade: null unless the mind has the switch on and some link was lowered in the last 7 days. */
export async function linkFadeLine(env: Env): Promise<string | null> {
  const row = await dbOf(env).one(`
    SELECT COUNT(DISTINCT link_id) AS n FROM link_fade_log WHERE reason = 'not_followed' AND at > NOW() - INTERVAL '7 days'
  `);
  const n = Number(row?.n ?? 0);
  return n > 0 ? LINK_FADE_LINE(n) : null;
}
