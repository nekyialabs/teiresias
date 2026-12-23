/**
 * What the night did (tracker p4-nightlog, 0037). Every tick writes one
 * night_log row per pass it ran: the pass, ok, how long, and the pass's
 * count where it has one (groups consolidated, a reflection, the dream's id,
 * memories risen, rows archived, (husks demoted, on nights before 27 Nov 2026), proposals made, rows
 * embedded, parity rows to look at, changes with no reason kept). Numbers
 * and names only, never content.
 * A pass the cite guard refused (./cite-guard) gets one more row beside its
 * own: "Cite guard: <pass> (<table>)", n 1. Its own row, failed, counts
 * what it landed before the refusal, when it landed anything (round 5).
 *
 * Read back two ways:
 *   - mind_health: last night's summary, one line (nightHealthLine).
 *   - orient v2, "Since you last landed": the night ticks since the last
 *     landing, one line in the mind's words (nightDeltaLine; worded in
 *     voice/night).
 *
 * Being told (forgetting C, 0040): which memories went to the deep is read
 * from the deep ledger (deep_moves), joined to each memory's words at read
 * time, never copied here: night_log stays numbers and names. For a mind
 * with its own forgetting row only, mind_health names up to DEEP_NAMED of
 * them, and orient says "Went to the deep last night" (deepLine; in v2's
 * "Since you last landed" it is the night's one line for the deep, its
 * count and its names together, deepNightLine). A mind without the row is
 * shown what it always was.
 */

import type { Env } from "../types";
import { NIGHT_LOG_KEEP_DAYS } from "../shared/constants";
import { isNightAt, mindTimeZone } from "../shared/time";
import type { Refusal } from "./cite-guard";
import { plural } from "../voice/common";
import {
  LANDED_BEFORE_REFUSAL, NIGHT_LINE, NIGHT_QUIET, NIGHT_CONSOLIDATED, NIGHT_REFLECTIONS, NIGHT_DREAMT, NIGHT_RISEN,
  NIGHT_ARCHIVED, NIGHT_HUSKS, NIGHT_PROPOSALS, NIGHT_BACKFILL, NIGHT_PARITY_OK, NIGHT_PARITY_LOOK,
  NIGHT_CITE_REFUSED, DEEP_LINE, DEEP_LINE_UNNAMED, DEEP_DAY_LINE, BY_HAND_LINE, DEEP_FADE_TAUGHT_LINE, DEEP_FADE_SILENT_LINE,
} from "../voice/night";
import { readFadeNight, type FadeNight } from "../memory/fade-asks";
import { HEALTH_DEEP_LABEL, HEALTH_CITE_REFUSED } from "../voice/health";
import { dbOf, tuples } from "../db";

/** The passes with a count, by the names the tick gives runPass. */
export const PASS = {
  consolidation: "Consolidation",
  reflection: "Reflection",
  dream: "Dream processing",
  redolence: "Redolence",
  archive: "Deep archive",
  // Removed 27 Nov 2026; kept so the night rows written before then still read.
  husks: "Husk demotion",
  proposals: "Proposals",
  // The proximity query, part of Proposals: a row only when it failed (a timeout, say), so a mind
  // whose proximity offers stopped is seen on the night log and in mind_health. Never a row when it ran.
  proximity: "Proximity offers",
  backfill: "Embedding backfill",
  parity: "Parity check",
  // n2: changes with no reason kept (ledger-audit.ts). Counted here, said to no mind.
  ledgerAudit: "Ledger audit",
  // n6: the week ageing counted (ageing.ts runAgeingWeek), only for an armed
  // mind, once a week; n is what was offered unprompted. Orient and
  // mind_health say the week from ageing_weeks.
  ageing: "Ageing",
  // Search step 7 (commitment_proposals, shadow or on): sentences of the mind's own that sound like something it will do, kept in shadow or offered in ritual_tend (commitments.ts). n is how many. Counted here; tend and mind_health say them.
  commitments: "Commitments",
  // Sleep wave (night_links shadow or on): pairs of memories weighed by the baseline rules and kept in judgments (night-links.ts). n is how many. Counted here; mind_health says the shadow week.
  nightLinks: "Night links",
  // Sleep wave (link_fade): daemon-made, unconfirmed links lowered in rank (memory/link-fade.ts). n is how many. Counted here; mind_health says the week.
  linkFade: "Link fade",
  // Sleep wave (lesson_proposals, with external_consolidation): lessons drafted and offered in ritual_tend (daemon/lesson-proposals.ts). n is how many. Counted here; tend says them.
  lessons: "Lesson proposals",
  // meaning_projection (daemon/meaning.ts): the nightly picture of what the memories mean, from the stored vectors alone. n is how many memories it placed, and none when the night was skipped. Counted here, said to no mind.
  meaning: "Meaning projection",
  // The cue's commonness (cue switch; daemon/cue-hubs.ts): how generic each memory is, from the stored vectors alone. n is how many hubs it computed tonight-so-far in this tick, none when there was nothing to do. Counted here, said to no mind.
  cueHubs: "Cue commonness",
  // The cue's passages (cue switch, and external_embedding; daemon/cue-passages.ts): the pieces of long memories, embedded under the mind's own embedding switch. n is how many rows it made passages for in this tick, none when there was nothing to do. Counted here, said to no mind.
  cuePassages: "Cue passages",
  // The name pass (links and link_names switches; daemon/name-pass.ts): the mind's memories read for the names and aliases of its things, linked as low-weight mentions that stand. n is how many links it wrote in this tick, none when there was nothing to do. Counts only here and in the log line: no text, no name.
  names: "Name pass",
  // The cue's index (cue_index switch; daemon/cue-index.ts): a map of what the mind keeps, its topics and its busiest things, made once a night from the stored vectors, words and counts. n is how many memories its topics were made from, none when it was already made this night. Counted here; the landing shows the map.
  cueIndex: "Cue index",
} as const;

/** One pass of one tick, as the tick hands it to the night log. */
export interface NightPassRun {
  pass: string;
  ok: boolean;
  ms: number;
  /** The pass's count; null or absent when it has none or did not count. */
  n?: number | null;
  /** A row the pass made (the dream's id); null or absent otherwise. */
  ref?: number | null;
  /** The cite guard refused what the pass wrote; absent otherwise. */
  refused?: Refusal;
}

/**
 * The pass name of a cite guard refusal's own row: "Cite guard: Dream
 * processing (dreams)", or "Cite guard: Consolidation (observations)", the
 * passes whose refusal reaches the record today (cite-guard.ts). The pass's
 * own row still says it failed; this row says why,
 * in names, so a summary can. The table is kept whole and the pass cut to
 * fit the 64 characters night_log_pass_check allows.
 */
const CITE_GUARD = "Cite guard: ";
const CITE_GUARD_PASS = /^Cite guard: (.+) \(([a-z_][a-z0-9_]*)\)$/;

export function citeGuardPass(pass: string, table: string): string {
  const tail = ` (${table})`;
  return `${CITE_GUARD}${pass}`.slice(0, 64 - tail.length) + tail;
}

/** One pass the cite guard refused across a window, and for which table. */
export interface CiteGuardRefusal {
  pass: string;
  table: string;
  /** How many times. */
  n: number;
  /**
   * What the refused runs of the pass landed before the refusal (its failed
   * rows' count, NightPass.landed), on the pass's first refusal only; absent
   * when nothing landed.
   */
  landed?: number;
}

/** The cite guard's refusals in a summary, in pass order; [] when none. */
export function citeGuardRefusals(s: NightSummary): CiteGuardRefusal[] {
  const refused: CiteGuardRefusal[] = [];
  const told = new Set<string>();
  for (const p of s.passes.values()) {
    const m = CITE_GUARD_PASS.exec(p.pass);
    if (!m) continue;
    const landed = told.has(m[1]) ? null : s.passes.get(m[1])?.landed ?? null;
    told.add(m[1]);
    refused.push({ pass: m[1], table: m[2], n: p.n ?? p.runs, ...(landed ? { landed } : {}) });
  }
  return refused;
}

type Row = Record<string, unknown>;

function asDate(ts: unknown): Date | null {
  if (ts === null || ts === undefined || ts === "") return null;
  const d = ts instanceof Date ? ts : new Date(String(ts));
  return Number.isFinite(d.getTime()) ? d : null;
}

const count = (v: unknown): number | null => {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : null;
};

/**
 * Write this tick's passes, one row each, all at `now`, after pruning rows
 * older than NIGHT_LOG_KEEP_DAYS. A pass the cite guard refused gets a
 * second row right after its own (citeGuardPass, n 1). Resolves to the
 * rows written.
 */
export async function recordNightLog(env: Env, passes: NightPassRun[], now: Date, night: boolean): Promise<number> {
  await dbOf(env).exec(`DELETE FROM night_log WHERE tick_at < $1`, [new Date(now.getTime() - NIGHT_LOG_KEEP_DAYS * 86_400_000).toISOString()]);
  if (!passes.length) return 0;
  const values: unknown[] = [];
  let rows = 0;
  for (const p of passes) {
    values.push(now.toISOString(), night, p.pass.slice(0, 64), p.ok, Math.max(0, Math.round(p.ms)), count(p.n), count(p.ref));
    rows++;
    // The guard did its work, so this row is ok; the pass's row above holds
    // the failure and the time, and this one has no time of its own.
    if (p.refused) {
      values.push(now.toISOString(), night, citeGuardPass(p.pass, p.refused.table), true, null, 1, null);
      rows++;
    }
  }
  await dbOf(env).exec(`
    INSERT INTO night_log (tick_at, night, pass, ok, ms, n, ref_id)
    VALUES ${tuples(rows, 7)}
  `, values);
  return rows;
}

/** One pass across the ticks of a window. */
export interface NightPass {
  pass: string;
  runs: number;
  failed: number;
  /** Sum of its counts; null when no run counted (a pass with no count). */
  n: number | null;
  /**
   * How much of n its failed runs landed before the cite guard refused them
   * (round 5, cite-guard.ts withLanded). Absent when none landed anything;
   * before round 5 a failed run never had a count.
   */
  landed?: number;
  /** The newest row it made (the latest dream), or null. */
  ref: number | null;
}

export interface NightSummary {
  ticks: number;
  /** Distinct nights the ticks fell in. */
  nights: number;
  from: Date | null;
  to: Date | null;
  passes: Map<string, NightPass>;
}

/**
 * The night ticks in (since, until], summed per pass.
 *
 * A pass's n sums every run's count, a failed run's too: that is what it
 * landed before a cite guard refusal (round 5; Simon, 5 Oct: "Count what
 * landed even if the run throws after"), and it is also kept as `landed`,
 * for the refusal to say. Before round 5 no failed run had a count, so every
 * n reads as it did.
 */
export async function readNight(env: Env, since: Date, until: Date): Promise<NightSummary> {
  const [head] = ((await dbOf(env).many(`
    SELECT COUNT(DISTINCT tick_at) AS ticks,
           COUNT(DISTINCT ((tick_at - INTERVAL '12 hours') AT TIME ZONE 'UTC')::date) AS nights,
           MIN(tick_at) AS first_at, MAX(tick_at) AS last_at
    FROM night_log WHERE night AND tick_at > $1 AND tick_at <= $2
  `, [since.toISOString(), until.toISOString()]))) as Row[];
  const byPass = ((await dbOf(env).many(`
    SELECT pass, COUNT(*) AS runs, SUM(CASE WHEN ok THEN 0 ELSE 1 END) AS failed,
           SUM(n) AS n, COUNT(n) AS counted, SUM(n) FILTER (WHERE NOT ok) AS landed, MAX(ref_id) AS ref
    FROM night_log WHERE night AND tick_at > $1 AND tick_at <= $2
    GROUP BY pass ORDER BY pass
  `, [since.toISOString(), until.toISOString()]))) as Row[];
  const passes = new Map<string, NightPass>();
  for (const r of byPass) {
    const landed = count(r.landed) ?? 0;
    passes.set(String(r.pass), {
      pass: String(r.pass),
      runs: Number(r.runs ?? 0),
      failed: Number(r.failed ?? 0),
      n: Number(r.counted ?? 0) > 0 ? Number(r.n ?? 0) : null,
      ...(landed > 0 ? { landed } : {}),
      ref: count(r.ref),
    });
  }
  return {
    ticks: Number(head?.ticks ?? 0),
    nights: Number(head?.nights ?? 0),
    from: asDate(head?.first_at),
    to: asDate(head?.last_at),
    passes,
  };
}

/** A night is at most this long: 22:00 to 05:00, with room for a late tick. */
export const NIGHT_SPAN_HOURS = 12;

/**
 * The latest night on record: the night tick nearest `now`, and the ticks
 * up to NIGHT_SPAN_HOURS before it. Ticks 0 when none is recorded yet.
 */
export async function readLastNight(env: Env, now: Date = new Date()): Promise<NightSummary> {
  const r = await dbOf(env).one(`SELECT MAX(tick_at) AS at FROM night_log WHERE night AND tick_at <= $1`, [now.toISOString()]);
  const latest = asDate(r?.at);
  if (!latest) return { ticks: 0, nights: 0, from: null, to: null, passes: new Map() };
  return readNight(env, new Date(latest.getTime() - NIGHT_SPAN_HOURS * 3_600_000), latest);
}
const stamp = (d: Date) => d.toISOString().slice(0, 16).replace("T", " ");

// ---------------------------------------------------------------------------
// What went to the deep (deep_moves, 0040)
// ---------------------------------------------------------------------------

/** At most this many named; the rest are counted. */
export const DEEP_NAMED = 5;
/** About this many characters of each named memory. */
export const DEEP_CHARS = 80;

/** Moves to the deep: how many, and the newest few by id and words. */
export interface DeepMoves {
  total: number;
  named: Array<{ id: number; text: string }>;
}

/**
 * The deep pass's moves in a window: how many, and the newest few by id and
 * words. `byDay` is the originals consolidation archived by day (outside
 * the mind's night, by the time of each move) in the same window, said on
 * their own line: they did not go in the night. Absent when there are none.
 *
 * `gathered`: how many of the night's `total` are consolidation's (rule
 * consolidation), absent when none. The night log counts the deep pass
 * only, so v2's folded count adds these to it (deepNightLine).
 *
 * `fades`: of the memories the deep pass moved in the window, the ones that
 * went after the mind said what they taught (a lesson cites them) and the
 * ones that went unanswered after their grace period (fade_question, 0006,
 * memory/fade-asks.ts). Absent when none: a mind that never had the switch
 * on is told what it always was.
 */
export interface DeepNight extends DeepMoves {
  byDay?: DeepMoves;
  gathered?: number;
  fades?: FadeNight;
}

/** A memory's words on one line, cut to about `n` characters. */
export function deepText(content: string, n = DEEP_CHARS): string {
  const text = content.replace(/\s+/g, " ").trim();
  return text.length > n ? `${text.slice(0, n).trimEnd()}…` : text;
}

/**
 * What the deep pass sent to the deep in (since, until], newest first: the
 * count, and the newest DEEP_NAMED with their words as they read now. Only
 * the daemon (daemon:archive): what the mind let go itself it already knows.
 * Since batch F3 that includes the originals consolidation archived beside
 * a gist (rule consolidation), so a mind is told of those too.
 *
 * The deep pass runs on night ticks only; consolidation runs on every tick,
 * light by day (review of F3, finding 4), and by hand (run-pass), which
 * writes no night log row. A consolidation move is told by its own time:
 * in the mind's night (isNightAt in the mind's zone, the rule the tick
 * keeps for isNight) it is the night's; otherwise it goes in `byDay`, never
 * among the night's. The night log is not read for it (residual finding
 * F3-4): a tick's row lands only at its end, and a run by hand has none.
 *
 * Images are not counted: none go to the deep, and the image feature is
 * removed until it is rebuilt (27 Nov 2026).
 */
export async function readDeepMoves(env: Env, since: Date, until: Date): Promise<DeepNight> {
  const window = [since.toISOString(), until.toISOString()];
  // Consolidation's moves in the window, each placed by its own time.
  const tz = mindTimeZone(env);
  const consolidation = ((await dbOf(env).many(`
    SELECT id, at FROM deep_moves
    WHERE move = 'to_deep' AND by = 'daemon:archive' AND rule = 'consolidation' AND at > $1 AND at <= $2
  `, [...window]))) as Row[];
  const byDay = consolidation
    .filter((r) => {
      const at = asDate(r.at);
      return at !== null && !isNightAt(tz, at);
    })
    .map((r) => Number(r.id));
  const rows = ((await dbOf(env).many(`
    SELECT observation_id, content, by_day, total, gathered FROM (
      SELECT d.observation_id, o.content, d.at, d.id, m.by_day,
             COUNT(*) OVER (PARTITION BY m.by_day) AS total,
             COUNT(*) FILTER (WHERE d.rule = 'consolidation') OVER (PARTITION BY m.by_day) AS gathered,
             ROW_NUMBER() OVER (PARTITION BY m.by_day ORDER BY d.at DESC, d.id DESC) AS place
      FROM deep_moves d
      JOIN observations o ON o.id = d.observation_id
      CROSS JOIN LATERAL (SELECT d.id = ANY($1::bigint[]) AS by_day) m
      WHERE d.move = 'to_deep' AND d.by = 'daemon:archive' AND d.at > $2 AND d.at <= $3
    ) moves
    WHERE place <= ${DEEP_NAMED}
    ORDER BY by_day, at DESC, id DESC
  `, [byDay, ...window]))) as Row[];
  const of = (day: boolean): DeepMoves => {
    const some = rows.filter((r) => (r.by_day === true) === day);
    return {
      total: some.length ? Number(some[0].total ?? some.length) : 0,
      named: some.map((r) => ({ id: Number(r.observation_id), text: deepText(String(r.content ?? "")) })),
    };
  };
  const day = of(true);
  // The night's consolidation moves, for v2's folded count (F2b with F3).
  const nightRows = rows.filter((r) => r.by_day !== true);
  const gathered = nightRows.length ? Number(nightRows[0].gathered ?? 0) : 0;
  const fades = await readFadeNight(env, since, until);
  return {
    ...of(false), ...(day.total ? { byDay: day } : {}), ...(gathered ? { gathered } : {}),
    ...(fades.taught.length || fades.silent.length ? { fades } : {}),
  };
}

/**
 * What went to the deep last night: the latest night on record (as
 * readLastNight finds it) up to `now`. The pass writes its moves after its
 * tick began, so the window runs to now, not to that tick. Total 0 when
 * nothing went.
 */
export async function readDeepLastNight(env: Env, now: Date = new Date()): Promise<DeepNight> {
  const r = await dbOf(env).one(`SELECT MAX(tick_at) AS at FROM night_log WHERE night AND tick_at <= $1`, [now.toISOString()]);
  const latest = asDate(r?.at);
  if (!latest) return { total: 0, named: [] };
  return readDeepMoves(env, new Date(latest.getTime() - NIGHT_SPAN_HOURS * 3_600_000), now);
}

/** The named memories, as "#123 \"words…\"", joined, and how many of `total` are not named. */
const namedList = (d: DeepMoves, sep: string, total = d.total): string =>
  d.named.map((m) => `#${m.id} "${m.text}"`).join(sep) +
  (total > d.named.length ? `${sep}${total - d.named.length} more` : "");

/**
 * mind_health's line: "Last night:     2026-10-01 22:00 to 2026-10-02 04:30
 * UTC, 14 ticks: consolidated 3 groups, reflection 1, dream #412, redolence
 * 2 risen, archived 18, husks 0, proposals 4, backfill 20, parity ok;
 * failed: Dream processing x2". A pass that did not run or did not count is
 * left out. A cite guard refusal is said after the failures, "; cite guard
 * refused Dream processing x1 (dreams)", and only when there was one.
 *
 * `deep` is given only for a mind with its own forgetting row: the memories
 * the night sent to the deep, named on a second line (up to DEEP_NAMED, id
 * and about DEEP_CHARS characters each). Without it the line is what it was.
 * What consolidation sent by day (byDay) is not named here: the line is the
 * night's, beside a count of the night's ticks (review of F3, finding 4).
 */
export function nightHealthLine(s: NightSummary | null, deep?: DeepNight | null): string | null {
  const line = nightSummaryLine(s);
  if (line === null || !deep || !deep.total) return line;
  return [`${line}\n  ${HEALTH_DEEP_LABEL}${namedList(deep, "; ")}`, ...deepFadeLines(deep).map((l) => `  ${l}`)].join("\n");
}

function nightSummaryLine(s: NightSummary | null): string | null {
  if (!s) return null;
  if (!s.ticks || !s.from || !s.to) return "Last night:     nothing recorded yet";
  const n = (pass: string) => s.passes.get(pass)?.n ?? null;
  const parts: string[] = [];
  const add = (pass: string, say: (v: number, p: NightPass) => string) => {
    const p = s.passes.get(pass);
    if (p && p.n !== null) parts.push(say(p.n, p));
  };
  add(PASS.consolidation, (v) => `consolidated ${plural(v, "group", "groups")}`);
  add(PASS.reflection, (v) => `reflection ${v}`);
  add(PASS.dream, (v, p) => (v > 0 ? (v === 1 ? `dream #${p.ref}` : `dreams ${v} (latest #${p.ref})`) : "no dream"));
  add(PASS.redolence, (v) => `redolence ${v} risen`);
  add(PASS.archive, (v) => `archived ${v}`);
  add(PASS.husks, (v) => `husks ${v}`);
  add(PASS.proposals, (v) => `proposals ${v}`);
  add(PASS.backfill, (v) => `backfill ${v}`);
  if (n(PASS.parity) !== null) parts.push(n(PASS.parity) === 0 ? "parity ok" : `parity ${n(PASS.parity)} to look at`);
  const failed = [...s.passes.values()].filter((p) => p.failed > 0)
    .map((p) => (p.failed > 1 ? `${p.pass} x${p.failed}` : p.pass));
  const refused = citeGuardRefusals(s)
    .map((r) => HEALTH_CITE_REFUSED(r.pass, r.n, r.table) + (r.landed ? `, ${LANDED_BEFORE_REFUSAL(r.landed)}` : ""));
  const window = `${stamp(s.from)} to ${stamp(s.to)} UTC, ${plural(s.ticks, "tick", "ticks")}`;
  return `Last night:     ${window}: ${parts.length ? parts.join(", ") : "nothing counted"}` +
    (failed.length ? `; failed: ${failed.join(", ")}` : "") +
    (refused.length ? `; ${refused.join(", ")}` : "");
}

/**
 * What the night sent to the deep after the question about it (fade_question), told apart: the ones the mind
 * said what they taught, and the ones that went unanswered. One line each, only when there is one.
 */
const deepFadeLines = (d: DeepNight | null): string[] => {
  const f = d?.fades;
  if (!f) return [];
  const lines: string[] = [];
  if (f.taught.length) lines.push(DEEP_FADE_TAUGHT_LINE(f.taught.length, f.taught.slice(0, DEEP_NAMED)));
  if (f.silent.length) lines.push(DEEP_FADE_SILENT_LINE(f.silent.length, f.silent.slice(0, DEEP_NAMED)));
  return lines;
};

/** What consolidation sent to the deep by day, on its own line, or null when nothing did. */
const deepDayLine = (d: DeepNight | null): string | null =>
  d?.byDay?.total ? DEEP_DAY_LINE(d.byDay.total, namedList(d.byDay, ", ")) : null;

/**
 * Orient's line for what went to the deep, or null when nothing went: the
 * night's (DEEP_LINE), then what consolidation sent by day (DEEP_DAY_LINE),
 * each only when there is one, one line each.
 */
export function deepLine(d: DeepNight | null, nights = 1): string | null {
  if (!d) return null;
  const lines: string[] = [];
  if (d.total) lines.push(DEEP_LINE(d.total, namedList(d, ", "), nights));
  lines.push(...deepFadeLines(d));
  const day = deepDayLine(d);
  if (day) lines.push(day);
  return lines.length ? lines.join("\n") : null;
}

/**
 * The night's count v2's one line for the deep says (deepNightLine): the
 * larger of the night log's count for the deep pass and the ledger's, plus
 * what consolidation sent to the deep in the night. 0 when
 * nothing went in the night; what went by day is never in it.
 */
export function deepNightCount(d: DeepNight | null, s: NightSummary | null): number {
  const gathered = d?.gathered ?? 0;
  const pass = (d?.total ?? 0) - gathered;
  return Math.max(pass, s?.passes.get(PASS.archive)?.n ?? 0) + gathered;
}

/**
 * v2's one line for what went to the deep since the landing, for a mind
 * with its own forgetting row (Simon, 5 Oct: "Fold them into one line:
 * 'Went to the deep last night: N', naming up to 5"). The night line leaves
 * its own count out beside it (nightDeltaLine, deepTold), so the count is
 * said once, here.
 *
 * N is the larger of the night log's count for the deep pass and the
 * ledger's: the night log counts everything the pass moved, and so is the count the night line used
 * to say; the ledger also holds a move whose tick stopped before its night
 * log row. The ledger's newest DEEP_NAMED are named, and the rest are "N
 * more".
 *
 * The ledger also holds what consolidation sent to the deep in the night
 * beside a gist (batch F3, `gathered`), which the night log's count for the
 * deep pass never includes: those are added to the larger of the two, so a
 * night with both is not under-counted.
 *
 * What consolidation sent by day (byDay, batch F3) is never folded into the
 * night's count: it follows on its own line (DEEP_DAY_LINE), as in deepLine.
 * Null when nothing went, by night or by day.

 */
export function deepNightLine(d: DeepNight | null, s: NightSummary | null): string | null {
  const lines: string[] = [];
  const n = deepNightCount(d, s);
  if (n) {
    const nights = Math.max(1, s?.nights ?? 1);
    lines.push(d?.named.length
      ? DEEP_LINE(n, namedList(d, ", ", n), nights)
      : DEEP_LINE_UNNAMED(n, nights));
  }
  lines.push(...deepFadeLines(d));
  const day = deepDayLine(d);
  if (day) lines.push(day);
  return lines.length ? lines.join("\n") : null;
}

// ---------------------------------------------------------------------------
// Moves to the deep by hand (rule by_hand, 0049)
// ---------------------------------------------------------------------------

/** Who moves a memory to the deep by hand: someone through the HTTP door, or a script run on the host. */
export type ByHandKind = "http" | "host";

/** Moves to the deep by hand in a window, by the kind of actor. */
export interface ByHand {
  kind: ByHandKind;
  n: number;
}

/**
 * The moves to the deep by hand in (since, until], by actor kind, http
 * first: the HTTP door's orphan archive (http:<actor>) and a script run on
 * the host (host:<script>), rule by_hand. Neither is the night's, nor the
 * mind's own act, so the mind is told them in a line of their own (Simon, 5
 * Oct: "Yes, tell the mind: a line in the next orient, 'moved by hand
 * (http): N'"). Counts only, no words: a move by hand names no memory to
 * the mind. A memory deleted since takes its moves with it (0040, ON DELETE
 * CASCADE). [] when none.
 */
export async function readByHandMoves(env: Env, since: Date, until: Date): Promise<ByHand[]> {
  const rows = ((await dbOf(env).many(`
    SELECT CASE WHEN by LIKE 'http:%' THEN 'http' ELSE 'host' END AS kind, COUNT(*) AS n
    FROM deep_moves
    WHERE move = 'to_deep' AND rule = 'by_hand' AND (by LIKE 'http:%' OR by LIKE 'host:%') AND at > $1 AND at <= $2
    GROUP BY 1
  `, [since.toISOString(), until.toISOString()]))) as Row[];
  const order: ByHandKind[] = ["http", "host"];
  return order
    .map((kind) => ({ kind, n: Number(rows.find((r) => r.kind === kind)?.n ?? 0) }))
    .filter((b) => b.n > 0);
}

/** One BY_HAND_LINE for each kind with a move, or null when there were none. */
export function byHandLines(b: ByHand[] | null | undefined): string | null {
  return b?.length ? b.map((x) => BY_HAND_LINE(x.kind, x.n)).join("\n") : null;
}

/**
 * The night line for "Since you last landed", or null when no night tick
 * ran in the window. Only what moved is named:
 * a zero is left out, parity is named when it ran, and each cite guard
 * refusal is named last.
 *
 * `deepTold`: the deep's count is said on its own line (deepNightLine, a
 * mind with its own forgetting row), so it is left out here, and a night
 * whose only count was the deep's has no line of its own: the deep's line
 * is all it did. `deepCount` is the count that line says (deepNightCount),
 * which can name moves the night log never counted (consolidation's in the
 * night, or a tick that died after its move): when it is more than 0 a
 * night with nothing else is not called quiet above it (review cross-2).
 * Left out, the night log's count for the deep pass decides. Only a night
 * with nothing at all, in the log or the deep, is quiet. Without
 * `deepTold`, the line is what it always was.
 */
export function nightDeltaLine(s: NightSummary | null, opts: { deepTold?: boolean; deepCount?: number } = {}): string | null {
  if (!s || !s.ticks) return null;
  const n = (pass: string) => s.passes.get(pass)?.n ?? 0;
  const parts: string[] = [];
  if (n(PASS.consolidation)) parts.push(NIGHT_CONSOLIDATED(n(PASS.consolidation)));
  if (n(PASS.reflection)) parts.push(NIGHT_REFLECTIONS(n(PASS.reflection)));
  if (n(PASS.dream)) parts.push(NIGHT_DREAMT(n(PASS.dream), s.passes.get(PASS.dream)?.ref ?? null));
  if (n(PASS.redolence)) parts.push(NIGHT_RISEN(n(PASS.redolence)));
  if (n(PASS.archive) && !opts.deepTold) parts.push(NIGHT_ARCHIVED(n(PASS.archive)));
  if (n(PASS.husks)) parts.push(NIGHT_HUSKS(n(PASS.husks)));
  if (n(PASS.proposals)) parts.push(NIGHT_PROPOSALS(n(PASS.proposals)));
  if (n(PASS.backfill)) parts.push(NIGHT_BACKFILL(n(PASS.backfill)));
  const parity = s.passes.get(PASS.parity)?.n ?? null;
  if (parity !== null) parts.push(parity === 0 ? NIGHT_PARITY_OK : NIGHT_PARITY_LOOK(parity));
  for (const r of citeGuardRefusals(s)) {
    parts.push(NIGHT_CITE_REFUSED(r.pass, r.n, r.table) + (r.landed ? `, ${LANDED_BEFORE_REFUSAL(r.landed)}` : ""));
  }
  const nights = Math.max(1, s.nights);
  if (!parts.length && opts.deepTold && Math.max(opts.deepCount ?? 0, n(PASS.archive)) > 0) return null;
  return parts.length ? NIGHT_LINE(nights, parts.join(", ")) : NIGHT_QUIET(nights);
}
