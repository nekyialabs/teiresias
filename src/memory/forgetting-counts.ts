/**
 * Review 2026-09-29 item 7: read-only counts of the forgetting signals, per
 * mind, for Simon to shape the forgetting policy (p4-provenance) from. The
 * logic behind scripts/maintenance/forgetting-counts.ts. SELECTs only.
 *
 * What each number means, in the schema's terms:
 *   live            observations with archived_at NULL (superseded rows
 *                   included: supersede sets valid_until, not archived_at)
 *   live orphan     an orphan_observations row whose observation is live
 *   read            touched at least once: access_count > 0 or last_accessed_at
 *                   set (search, recall, read and timeline set them);
 *                   "read in 30 days" is last_accessed_at in the window
 *   surfaced later  last_surfaced_at after the row was marked orphan
 *                   (first_marked): dream_surface or a Rising reached it
 *   superseded      superseded_by set
 *   read before archive  last_accessed_at within the 30 days up to
 *                   archived_at. last_accessed_at keeps the latest read only,
 *                   so a row read again after its archive no longer shows an
 *                   earlier read; those are counted on their own line.
 */

import type { Env } from "../types";
import { archiveCandidatesSql, ARCHIVE_PER_PASS } from "../daemon/archive";
import { tsLiteral } from "../daemon/dormancy";
import type { ForgettingPolicy } from "../shared/mind-settings";
import { dbOf } from "../db";

const SAMPLE_PAIRS = 20;
const WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export interface ForgettingCounts {
  liveRows: number;
  liveOrphans: number;
  orphansReadEver: number;
  orphansRead30d: number;
  orphansReadEither: number;
  orphansSurfacedLater: number;
  orphansSuperseded: number;
  archivedRows: number;
  archivedReadBefore: number;
  archivedReadAfter: number;
  superseded: number;
  supersededLive: number;
  /** [old id, superseded_by], newest first; only when asked for. */
  samplePairs?: Array<[number, number]>;
}

const n = (v: unknown): number => Number(v ?? 0);

export async function countForgetting(env: Env, opts: { samples?: boolean; now?: Date } = {}): Promise<ForgettingCounts> {
  const now = opts.now ?? new Date();
  const since = new Date(now.getTime() - WINDOW_MS).toISOString();

  const orphans = (await dbOf(env).one(`
    SELECT
      (SELECT COUNT(*) FROM observations WHERE archived_at IS NULL)::int AS live_rows,
      COUNT(oo.id)::int AS live_orphans,
      (COUNT(oo.id) FILTER (WHERE COALESCE(o.access_count, 0) > 0 OR o.last_accessed_at IS NOT NULL))::int AS read_ever,
      (COUNT(oo.id) FILTER (WHERE o.last_accessed_at >= $1::timestamptz))::int AS read_30d,
      (COUNT(oo.id) FILTER (WHERE COALESCE(o.access_count, 0) > 0 OR o.last_accessed_at >= $2::timestamptz))::int AS read_either,
      (COUNT(oo.id) FILTER (WHERE o.last_surfaced_at > oo.first_marked))::int AS surfaced_later,
      (COUNT(oo.id) FILTER (WHERE o.superseded_by IS NOT NULL))::int AS superseded
    FROM orphan_observations oo
    JOIN observations o ON o.id = oo.observation_id
    WHERE o.archived_at IS NULL
  `, [since, since])) ?? {};

  const archived = (await dbOf(env).one(`
    SELECT
      COUNT(*)::int AS archived,
      (COUNT(*) FILTER (WHERE last_accessed_at <= archived_at
                          AND last_accessed_at >= archived_at - INTERVAL '30 days'))::int AS read_before,
      (COUNT(*) FILTER (WHERE last_accessed_at > archived_at))::int AS read_after
    FROM observations
    WHERE archived_at IS NOT NULL
  `)) ?? {};

  const sup = (await dbOf(env).one(`
    SELECT
      COUNT(*)::int AS superseded,
      (COUNT(*) FILTER (WHERE archived_at IS NULL))::int AS live
    FROM observations
    WHERE superseded_by IS NOT NULL
  `)) ?? {};

  const counts: ForgettingCounts = {
    liveRows: n(orphans.live_rows),
    liveOrphans: n(orphans.live_orphans),
    orphansReadEver: n(orphans.read_ever),
    orphansRead30d: n(orphans.read_30d),
    orphansReadEither: n(orphans.read_either),
    orphansSurfacedLater: n(orphans.surfaced_later),
    orphansSuperseded: n(orphans.superseded),
    archivedRows: n(archived.archived),
    archivedReadBefore: n(archived.read_before),
    archivedReadAfter: n(archived.read_after),
    superseded: n(sup.superseded),
    supersededLive: n(sup.live),
  };

  if (opts.samples) {
    const rows = await dbOf(env).many(`
      SELECT id, superseded_by FROM observations
      WHERE superseded_by IS NOT NULL
      ORDER BY id DESC
      LIMIT $1
    `, [SAMPLE_PAIRS]);
    counts.samplePairs = (rows as Array<Record<string, unknown>>)
      .map((r) => [n(r.id), n(r.superseded_by)] as [number, number]);
  }
  return counts;
}

function pct(part: number, whole: number): string {
  return whole ? ` (${Math.round((part / whole) * 100)}%)` : "";
}

/** Plain text for Simon: one block per mind. */
export function renderForgetting(slug: string, c: ForgettingCounts): string {
  const lines = [
    `== ${slug} ==`,
    `live observations: ${c.liveRows}`,
    `live orphans: ${c.liveOrphans}${pct(c.liveOrphans, c.liveRows)}`,
    `  read at least once (access_count > 0 or last read set): ${c.orphansReadEver}`,
    `  read in the last 30 days: ${c.orphansRead30d}`,
    `  either of those: ${c.orphansReadEither}`,
    `  surfaced after being marked orphan: ${c.orphansSurfacedLater}`,
    `  superseded: ${c.orphansSuperseded}`,
    `archived observations: ${c.archivedRows}`,
    `  last read within the 30 days before archive: ${c.archivedReadBefore}`,
    `  last read after archive (an earlier read cannot be seen): ${c.archivedReadAfter}`,
    `superseded observations: ${c.superseded} (${c.supersededLive} live, ${c.superseded - c.supersededLive} archived)`,
  ];
  if (c.samplePairs) {
    lines.push(c.samplePairs.length
      ? `  newest ${c.samplePairs.length} pairs, old id -> superseded by: ${c.samplePairs.map(([a, b]) => `${a}->${b}`).join(", ")}`
      : `  no superseded pairs to sample`);
  }
  return lines.join("\n");
}

/** What the deep pass would find on one date, by weight. */
export interface DeepPreview {
  /** Days from now. */
  inDays: number;
  light: number;
  medium: number;
}

const DAY_MS = 86_400_000;

/**
 * The deep's candidates under `policy`, now and on each later day asked
 * for, as if nothing were surfaced, read or sat with before then and on the
 * calendar (no dormant spell left out). No cap: it counts what would be
 * eligible, not what one night would move. SELECTs only.
 */
export async function previewDeep(
  env: Env,
  policy: ForgettingPolicy,
  opts: { now?: Date; days?: number[]; seen?: boolean } = {},
): Promise<DeepPreview[]> {
  const now = opts.now ?? new Date();
  const out: DeepPreview[] = [];
  for (const inDays of opts.days ?? [0, 7, 14, 21, 28]) {
    const at = new Date(now.getTime() + inDays * DAY_MS);
    const ago = (days: number) => tsLiteral(new Date(at.getTime() - days * DAY_MS));
    const rows = await dbOf(env).many(`
      SELECT o.weight, COUNT(*)::int AS n FROM observations o
      WHERE o.id IN (${archiveCandidatesSql(policy, ago, [], opts.seen ?? false)})
      GROUP BY o.weight
    `);
    const by = (w: string) => n(rows.find((r) => r.weight === w)?.n);
    out.push({ inDays, light: by("light"), medium: by("medium") });
  }
  return out;
}

/** A policy in one line: "light 30/30, medium 180/90, 50 a night". */
export function describePolicy(p: ForgettingPolicy): string {
  const cap = p.perNight === null ? `${ARCHIVE_PER_PASS} a pass` : `${p.perNight} a night`;
  return `light ${p.light.age}/${p.light.untouched}, medium ${p.medium.age}/${p.medium.untouched} (days old/untouched), ${cap}`;
}

/** One line per policy: what would be eligible now and on each later day. */
export function renderDeepPreview(label: string, p: ForgettingPolicy, preview: DeepPreview[]): string {
  const at = preview
    .map((d) => `${d.inDays === 0 ? "now" : `+${d.inDays}d`} ${d.light} light, ${d.medium} medium`)
    .join("; ");
  return `  ${label} (${describePolicy(p)}): ${at}`;
}
