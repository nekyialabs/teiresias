/**
 * Deep archive pass — fades old observations that were never engaged with.
 *
 *   Light path:  30 days old, 0 sits, not surfaced in 30d, not foundational
 *   Medium path: 90 days old, 0 sits, not surfaced in 60d, not foundational
 *
 * Those are the house numbers. A mind that has chosen its own (mind_settings
 * 'forgetting', docs/forgetting.md) is archived on its own: its light and
 * medium days, a cap per night instead of per pass, and its edits and its
 * links counted as touch when it says so. Heavy rows are never archived
 * here, whatever the numbers, nor is a row the mind kept (kept_at, 0040),
 * nor one about an entity the mind closed (closed_at, 0042). Nothing in the
 * candidacy reads who or what wrote a memory, or under which model: fading
 * is not a verdict on where a memory came from (Ghost, answer 8).
 *
 * Every observation this pass moves is written to the deep ledger
 * (deep_moves, 0040) in the same statement as its archived_at, for every
 * mind, house rule or own numbers: by daemon:archive, rule light or medium.
 * The pass never writes as the mind. The ledger is what a mind is told
 * from (night-log.ts, readDeepMoves); the per-night cap is counted from the
 * night log (movedToDeepTonight), not from the ledger. Consolidation's own
 * moves to the deep are ledgered by the same name, rule consolidation, with
 * the statement kept here too (consolidationMoveStatement).
 *
 * A mind with fade_question on (and lessons on) is asked first
 * (memory/fade-asks.ts, docs/forgetting.md): a candidate is marked asked, not
 * moved, and ritual_tend puts "what did it teach?" to the mind. It moves
 * after the grace period (FADE_GRACE_DAYS, or the mind's fade_grace) if no one
 * answered, or at once on the next pass if the mind said what it taught with
 * a lesson; the mind's keep and let-go are its own acts and settle the ask
 * where they happen. The pass writes no lesson, no keep and no let-go, and
 * the candidacy is unchanged: heavy, kept, foundational and closed rows are
 * never candidates, so never asked. Off, none of this runs.
 *
 * Caps at 50 per run to avoid mass archive in one tick. Returns the count
 * actually archived. Foundational-salience entities and closed ones are
 * never touched.
 *
 * Images are not moved: the image feature is removed until it is rebuilt
 * (27 Nov 2026).
 */

import type { Env } from "../types";
import { readFadeQuestionStrict, readForgettingPolicy, readMindFlagStrict, type ForgettingPolicy } from "../shared/mind-settings";
import { askFades, idsSql, lapseFades, lockMovableFades } from "../memory/fade-asks";
import { withTx } from "../memory/tx";
import { cutoffSql, type ActiveClock } from "./dormancy";
import { NIGHT_SPAN_HOURS, PASS } from "./night-log";
import { dbOf, type Q } from "../db";

/** How long a rescue that has not surfaced yet is kept from the deep. */
export const RESCUE_HOLD_DAYS = 60;

/** At most this many observations to the deep in one pass. */
export const ARCHIVE_PER_PASS = 50;

/**
 * Who the deep pass is in the ledger. The daemon is never the mind (plan
 * section 6, item 10): no daemon path writes a move as self, and 0040 refuses
 * a light or medium move by anyone but this.
 */
export const DEEP_PASS_BY = "daemon:archive";

/**
 * The deep's candidates, as one SELECT of observation ids, with no limit.
 * `ago(days)` gives the SQL for that many days before now on whatever clock
 * the caller keeps: the pass's forgetting clock, or a fixed date for a
 * preview. Every number written into the text comes from a policy, whose
 * numbers are whole and bounded (parseForgettingPolicy).
 *
 * Touched means surfaced OR read (Simon, 2 Oct): last_accessed_at counts the
 * same as last_surfaced_at. 610 of his memories were read in the month before
 * this pass archived them. Since 25 Oct being shown in search is not being
 * used (Simon): only the mind's own reading sets last_accessed_at, which is
 * sitting with a memory (mind_sit) and opening it by its id (episode_recall,
 * scope observation). A search list, a recall by theme, person or place,
 * Closest and Connected set nothing (cross-system audit, 29 Nov: this comment
 * still said search and recall did). A pending rescue (rescued_at set, not yet surfaced)
 * is held here for RESCUE_HOLD_DAYS: without it, a rescued memory was
 * archived again the next night; with no end, one that never surfaced would
 * be held from the deep for good (review of 84c77c4, finding 3).
 *
 * A row the mind kept is never a candidate. A mind whose policy counts edit
 * as touch has touched_at (0041, stamped by mind_edit) read beside surfaced
 * and read, and one whose policy counts link has linked_at (0043, stamped
 * when the mind links or cites it: src/memory/links.ts); each column only
 * for its own kind, so edits never count for a mind that counts links
 * alone, nor the reverse. With no policy, or one naming neither, the clause
 * is the one it always was.
 *
 * Nor is a memory of an entity the mind closed (0042), held as a
 * foundational one is (Simon, 5 Oct: "Closing is 'don't bring it to me',
 * not 'let it fade'. Letting it fade is let_go's job."). A closed entity's
 * memories no longer rise or wait as orphans, so without this they would
 * fade unseen. A mind that closed nothing has closed_at NULL on every
 * entity, and the candidates are the ones they always were.
 *
 * A mind with search_seen on (migration 0029; the house's answer to
 * question 1, 29 Nov 2026) has seen_in_search_at read beside them too: the
 * first three memories a search of hers showed. Only here: never ranking,
 * novelty or the orphan pass. Off (`seen` false), the clause is as it was.
 *
 * Nor is a belief an armed mind overturned (`hold`, phase 7 n6,
 * memory/ageing.ts readAgeingHoldStrict): ageing offers it less, which
 * would starve its last_surfaced_at, and quieter must never mean forgotten
 * sooner. With no hold the text is the one it always was.
 */
export function archiveCandidatesSql(policy: ForgettingPolicy, ago: (days: number) => string, hold: readonly number[] = [], seen = false): string {
  const touches = ["o.last_surfaced_at", "o.last_accessed_at"];
  if (seen) touches.push("o.seen_in_search_at");
  // Ageing (n6): the quiet beliefs of an armed mind are held. Only whole
  // numbers above 0 are written into the text; none, and it is as it was.
  const held = [...new Set(hold.filter((id) => Number.isSafeInteger(id) && id > 0))];
  const holdClause = held.length ? `
        AND o.id <> ALL(ARRAY[${held.join(", ")}]::int[])` : "";
  if (policy.touch.includes("edit")) touches.push("o.touched_at");
  if (policy.touch.includes("link")) touches.push("o.linked_at");
  const touched = `GREATEST(${touches.join(", ")})`;
  const path = (weight: "light" | "medium", days: { age: number; untouched: number }) => `
      SELECT o.id
      FROM observations o
      JOIN entities e ON o.entity_id = e.id
      WHERE o.archived_at IS NULL
        AND o.weight = '${weight}'
        AND COALESCE(o.sit_count, 0) = 0
        AND o.kept_at IS NULL
        AND (${touched} IS NULL
             OR ${touched} < ${ago(days.untouched)})
        AND NOT (o.rescued_at IS NOT NULL AND o.last_surfaced_at IS NULL AND o.rescued_at > ${ago(RESCUE_HOLD_DAYS)})
        AND o.added_at < ${ago(days.age)}
        AND (o.charge != 'processing' OR o.charge IS NULL)
        AND COALESCE(e.salience, 'active') != 'foundational'
        AND e.closed_at IS NULL${holdClause}`;
  return `
    SELECT id FROM (${path("light", policy.light)}
      UNION${path("medium", policy.medium)}
    )`;
}

/**
 * The night log row that counts what a mind with its own numbers moved to
 * the deep. It is written by the same statement as the move, so a move and
 * its count commit together or not at all: a pass that fails part way, or a
 * tick that dies before its end-of-tick night log, cannot leave a move
 * uncounted (review of 9653bc0, findings cap-1, fo-1, fo-2). The tick's own
 * "Deep archive" row is still written at the end of the tick, as for every
 * mind; this one is only read by the cap.
 */
export const DEEP_MOVED = "Deep archive moved";

/**
 * How many the deep pass has moved tonight, over
 * the night ticks of the last NIGHT_SPAN_HOURS (a night is 7 hours and the
 * day between two is 17, so the window never reaches the night before). Per
 * tick: its DEEP_MOVED counts when it has any, which a mind with its own
 * numbers writes with the move; otherwise the tick's own "Deep archive"
 * count, which is what a tick under the house rule moved. So the night a
 * mind's row goes in, what the house rule moved earlier that night counts
 * against the row's cap too (re-review of 67353ae, finding sql-1). Two ticks
 * of one mind never run at once (the tick lock, daemon/lock.ts), so none can
 * read this between another's move and its count.
 *
 * Read from the night log, never the deep ledger: the ledger is for telling
 * the mind what went, and what the mind let go itself is the mind's own act,
 * never counted against the daemon's cap (it writes no night log row).
 */
export async function movedToDeepTonight(env: Env, now: Date): Promise<number> {
  const row = await dbOf(env).one(`
    SELECT COALESCE(SUM(moved), 0) AS n FROM (
      SELECT COALESCE(SUM(n) FILTER (WHERE pass = $1), SUM(n) FILTER (WHERE pass = $2)) AS moved
      FROM night_log
      WHERE night AND pass IN ($3, $4) AND tick_at > $5
      GROUP BY tick_at
    ) ticks
  `, [DEEP_MOVED, PASS.archive, DEEP_MOVED, PASS.archive,
    new Date(now.getTime() - NIGHT_SPAN_HOURS * 3_600_000).toISOString(),]);
  return Math.max(0, Math.round(Number(row?.n ?? 0)));
}

/**
 * The one statement that moves up to `limit` rows of `table` that
 * `candidates` (a SELECT of ids) finds to the deep, and the values it binds,
 * in the order of its placeholders ($1, $2, ... as they are bound).
 * Its result is one row, n: how many moved.
 *
 *   - observations: each row moved is written to the deep ledger by the pass
 *     (DEEP_PASS_BY), its weight the rule, for every mind. The move itself
 *     looks again at the row as it moves (not in the deep, not kept, light
 *     or medium), so a memory the mind lets go, keeps, or makes heavy while
 *     the pass runs is left as the mind left it, and never ledgered twice.
 *   - images: no ledger (deep_moves holds observations).
 *   - fade_asks (observations): each ask that counts for a memory moved is
 *     spent in the same statement, whoever else moved it. `settlesSilence`
 *     (a mind asked what a fading memory taught) says an ask left open is
 *     settled as silence; otherwise as lapsed.
 *   - `countAt` (a mind with its own numbers): the count is written to the
 *     night log as DEEP_MOVED at the tick's own time, only when something
 *     moved, so the night's tick count is unchanged.
 */
export function deepMoveStatement(
  table: "observations" | "images",
  candidates: string,
  limit: number,
  countAt: Date | null,
  settlesSilence = false,
): { sql: string; binds: unknown[] } {
  const ledgered = table === "observations";
  const recheck = ledgered ? " AND archived_at IS NULL AND kept_at IS NULL AND weight IN ('light', 'medium')" : "";
  const parts = [`moved AS (
      UPDATE ${table} SET archived_at = NOW() WHERE id IN (${candidates}
        LIMIT ${limit})${recheck}
      RETURNING id${ledgered ? ", weight" : ""}
    )`];
  const binds: unknown[] = [];
  // fade_question: an ask must not outlive its memory's move, by any door, so a later fade is asked afresh. In the
  // same statement as the move, every ask that counts for a memory moved is spent: one left open is settled silence
  // (the pass asked and the grace period ran out) or, when this mind is not being asked, lapsed; a lesson answer is
  // only spent. With no asks (the switch never on) it changes no row.
  if (ledgered) {
    parts.push(`spent AS (
      UPDATE fade_asks
      SET outcome = COALESCE(outcome, '${settlesSilence ? "silence" : "lapsed"}'), settled_at = COALESCE(settled_at, NOW()), spent_at = NOW()
      WHERE spent_at IS NULL AND observation_id IN (SELECT id FROM moved)
    )`);
  }
  if (ledgered) {
    binds.push(DEEP_PASS_BY);
    parts.push(`ledger AS (
      INSERT INTO deep_moves (observation_id, move, by, rule)
      SELECT id, 'to_deep', $${binds.length}, weight FROM moved
    )`);
  }
  if (countAt) {
    binds.push(countAt.toISOString(), DEEP_MOVED);
    parts.push(`counted AS (
      INSERT INTO night_log (tick_at, night, pass, ok, ms, n)
      SELECT $${binds.length - 1}, true, $${binds.length}, true, 0, COUNT(*) FROM moved HAVING COUNT(*) > 0
    )`);
  }
  return { sql: `
    WITH ${parts.join(",\n    ")}
    SELECT COUNT(*) AS n FROM moved
  `, binds };
}

/**
 * The one statement consolidation (./consolidation.ts) sends a gist's
 * originals to the deep with, when the mind has not asked for gists to be
 * proposed: every one of `ids` still live and not kept is archived, and each
 * is written to the deep ledger in the same statement, by the pass
 * (DEEP_PASS_BY), rule consolidation (batch F3; Simon: "every move should be
 * in the ledger"). Its result is one row, n: how many moved; the caller rolls
 * its transaction back unless all of them did. A memory on a closed entity
 * (0042) never moves here (review of F2b, finding 1): the pass leaves closed
 * entities out, and this looks again, so one closed while the model read is
 * left as it was, with the whole cluster. It lives here, beside the deep
 * pass's own statement, so the daemon writes the ledger from this file only,
 * and never as the mind. Not counted against a per-night cap: that cap is the
 * deep pass's (docs/forgetting.md).
 *
 * A memory in `hold` (the deep pass's hold, ageingHoldForDeepPass: the
 * beliefs an armed mind overturned, those released lately and those held in
 * grace) never moves here either. The caller leaves them out of the cluster
 * already; this is the statement's own check, as with a closed entity, and a
 * memory it leaves moves fewer than were gathered, so the caller rolls the
 * cluster back. With no hold the text is the one it always was.
 */
export function consolidationMoveStatement(ids: number[], hold: readonly number[] = []): { sql: string; binds: unknown[] } {
  const held = [...new Set(hold.filter((id) => Number.isSafeInteger(id) && id > 0))];
  const holdClause = held.length ? `
        AND id <> ALL(ARRAY[${held.join(", ")}]::int[])` : "";
  return {
    sql: `
    WITH moved AS (
      UPDATE observations SET archived_at = NOW()
      WHERE id = ANY($1::int[]) AND archived_at IS NULL AND kept_at IS NULL
        -- Never a heavy memory (audit 5, finding 1): one made heavy while the model read is a cluster changed under us.
        AND weight IS DISTINCT FROM 'heavy'
        AND NOT EXISTS (SELECT 1 FROM entities closed_entity
                        WHERE closed_entity.id = observations.entity_id AND closed_entity.closed_at IS NOT NULL)${holdClause}
      RETURNING id
    ),
    -- fade_question: consolidation does not ask. A memory it sends to the deep ends any ask on it (an open one is
    -- settled lapsed; a lesson answer is spent), so a later fade is asked afresh.
    spent AS (
      UPDATE fade_asks
      SET outcome = COALESCE(outcome, 'lapsed'), settled_at = COALESCE(settled_at, NOW()), spent_at = NOW()
      WHERE spent_at IS NULL AND observation_id IN (SELECT id FROM moved)
    ),
    ledger AS (
      INSERT INTO deep_moves (observation_id, move, by, rule)
      SELECT id, 'to_deep', $2, 'consolidation' FROM moved
    )
    SELECT COUNT(*) AS n FROM moved
  `,
    binds: [ids, DEEP_PASS_BY],
  };
}

/**
 * Move to the deep in one statement (deepMoveStatement) and say how many
 * moved. A statement that fails has moved, ledgered and counted nothing.
 */
async function moveToDeep(
  env: Env,
  table: "observations" | "images",
  candidates: string,
  limit: number,
  countAt: Date | null,
  settlesSilence = false,
  q: Q = dbOf(env),
): Promise<number> {
  const { sql, binds } = deepMoveStatement(table, candidates, limit, countAt, settlesSilence);
  const row = await q.one(sql, binds);
  return Number(row?.n ?? 0);
}

/**
 * How many questions the deep pass has asked tonight (fade_question), over
 * the same span of night ticks as movedToDeepTonight. Counted from fade_asks
 * itself (asked_at): asking writes no night log row. Asks are capped by this
 * the way moves are by theirs, so a mind's own per_night bounds how many
 * questions are put in a night however many ticks the night has.
 */
export async function askedTonight(env: Env, now: Date): Promise<number> {
  const row = await dbOf(env).one(
    `SELECT COUNT(*) AS n FROM fade_asks WHERE asked_at > $1`,
    [new Date(now.getTime() - NIGHT_SPAN_HOURS * 3_600_000).toISOString()],
  );
  return Math.max(0, Math.round(Number(row?.n ?? 0)));
}

/**
 * The night's deep pass. `policy` is this mind's numbers, read here when not
 * given; a failed read, or a row that cannot be read as numbers, throws
 * before anything moves (the tick records the pass failed and the next night
 * tick tries again). `now` is the tick's own time, for the night log.
 */
export async function runDeepArchivePass(
  env: Env,
  clock?: ActiveClock,
  opts: { policy?: ForgettingPolicy; now?: Date; hold?: readonly number[]; seen?: boolean } = {},
): Promise<number> {
  const rules = opts.policy ?? (await readForgettingPolicy(env));
  // search_seen, read strictly: a failed read throws and nothing moves, never a pass that forgets the stamp.
  const seen = opts.seen ?? (await readMindFlagStrict(env, "search_seen"));
  const now = opts.now ?? clock?.now ?? new Date();
  // Ages on the forgetting clock (./dormancy): a dormant spell is not counted.
  // With no clock, or none paused, each is the wall-clock text it always was.
  const ago = (days: number) => cutoffSql(clock, days, `NOW() - INTERVAL '${days} days'`);

  // The house rule caps each pass. A mind's own numbers cap the night: what
  // is left of per_night after the passes before this one tonight, and never
  // more than a pass may move. Only those moves are counted in the night log.
  let room = ARCHIVE_PER_PASS;
  const countAt = rules.perNight === null ? null : now;
  if (rules.perNight !== null) {
    room = Math.min(ARCHIVE_PER_PASS, Math.max(0, rules.perNight - (await movedToDeepTonight(env, now))));
  }

  const candidates = archiveCandidatesSql(rules, ago, opts.hold ?? [], seen);
  let archivedCount: number;
  // Read strictly: a failed read throws and the pass moves nothing, never the plain path for a mind that is asked.
  if (await readFadeQuestionStrict(env)) {
    // Asked first (fade_question): spend the asks whose memory stopped being a candidate; move what is out of grace
    // or taught by a live lesson, oldest asked first (the one tend showed first), the asks locked while it moves;
    // then ask about the rest. Moves are bounded by the room above. Asks are bounded the same way, but by their own
    // count: a mind's per_night less the questions already asked tonight (asking writes no night log row), and
    // never more than a pass may move. With no per_night, a pass asks as many as it may move, as the house moves.
    await lapseFades(env, candidates);
    const graceCut = ago(rules.fadeGrace);
    archivedCount = room > 0
      ? await withTx(env, async (tx) => {
        const ids = await lockMovableFades(tx, candidates, graceCut, room);
        return ids.length ? moveToDeep(env, "observations", idsSql(ids), room, countAt, true, tx) : 0;
      })
      : 0;
    const askRoom = rules.perNight === null
      ? ARCHIVE_PER_PASS
      : Math.min(ARCHIVE_PER_PASS, Math.max(0, rules.perNight - (await askedTonight(env, now))));
    const asked = await askFades(env, candidates, askRoom);
    if (asked > 0) console.log(`Asked about ${asked} fading observations before they go to the deep`);
  } else {
    archivedCount = room > 0 ? await moveToDeep(env, "observations", candidates, room, countAt) : 0;
  }
  if (archivedCount > 0) {
    console.log(`Archived ${archivedCount} observations to the deep`);
  }

  // Images never go to the deep: the image feature is removed until it is rebuilt properly (27 Nov 2026). Before the
  // pause (Mary's decision B), Gate G moved up to 5 low-weight images a night with no ledger row and no rescue. Images
  // already archived stay as they are, for the rebuild to bring back.
  return archivedCount;
}
