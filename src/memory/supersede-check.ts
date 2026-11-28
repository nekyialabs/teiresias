/**
 * A read-only look at the observations that were retired as replaced ("superseded"), to see whether any were retired
 * when they were not rewrites. The logic behind scripts/maintenance/check-supersede.ts (docs/supersede-check.md).
 *
 * Before auto-supersede kept to short facts (memory/supersede.ts), a newer observation retired an older one on the
 * same entity whenever the two were similar enough. For long memories written in one voice that measures topic and
 * style, not replacement, and mind_search hides a retired memory. This lists the pairs: ids, both lengths, dates and
 * a word overlap. It reads the text of each pair to measure it, and never writes and never prints it.
 *
 * It runs one READ ONLY transaction (one SELECT, then ROLLBACK). Nothing is un-retired here: bringing one back is
 * the mind's own choice (docs/supersede-check.md says how).
 */

import type { Env } from "../types";
import type { Q } from "../db";
import { dbOf } from "../db";
import { AUTO_SUPERSEDE_MAX_CHARS } from "../shared/constants";
import { charLength } from "./supersede";

const DAY_MS = 24 * 60 * 60 * 1000;
/** The human report lists this many pairs; --json lists every one. */
export const CHECK_HUMAN_PAIRS = 50;
/** A word overlap under this is "alike in topic, not in words": the pairs most worth a look. */
export const LOW_OVERLAP = 0.2;

/** One superseded row, with the text only so it can be measured. Never kept past buildSupersedeReport. */
export interface SupersededRow {
  old_id: unknown;
  new_id: unknown;
  entity_id: unknown;
  old_content: unknown;
  new_content: unknown;
  old_added_at: unknown;
  new_added_at: unknown;
  retired_at: unknown;
}

const SQL = `
  SELECT o.id AS old_id, n.id AS new_id, o.entity_id,
         o.content AS old_content, n.content AS new_content,
         o.added_at AS old_added_at, n.added_at AS new_added_at,
         o.valid_until AS retired_at
  FROM observations o
  LEFT JOIN observations n ON n.id = o.superseded_by
  WHERE o.superseded_by IS NOT NULL
  ORDER BY o.id
`;

/** Run `work` on one connection inside a READ ONLY transaction that is always rolled back: a write attempted in it fails. */
export async function inReadOnlyTransaction<T>(env: Env, work: (q: Q) => Promise<T>): Promise<T> {
  return dbOf(env).connection(async (conn) => {
    try {
      await conn.exec("BEGIN TRANSACTION READ ONLY");
    } catch (e) {
      conn.discard(e);
      throw e;
    }
    try {
      return await work({ one: conn.one, many: conn.many, exec: conn.exec });
    } finally {
      await conn.exec("ROLLBACK").catch((e: unknown) => conn.discard(e));
    }
  });
}

/** Every superseded observation with its superseder, read in one read-only transaction. */
export async function readSupersededRows(env: Env): Promise<SupersededRow[]> {
  return inReadOnlyTransaction(env, async (q) => (await q.many(SQL)) as unknown as SupersededRow[]);
}

/** Lower-case words of four or more letters, as a set. */
export function wordSet(text: unknown): Set<string> {
  return new Set(String(text ?? "").toLowerCase().match(/\p{L}{4,}/gu) ?? []);
}

/** Jaccard overlap of the 4+ letter word sets of two texts: 0 to 1 (0 when both are empty). */
export function wordOverlap(a: unknown, b: unknown): number {
  const x = wordSet(a);
  const y = wordSet(b);
  if (x.size === 0 && y.size === 0) return 0;
  let common = 0;
  for (const w of x) if (y.has(w)) common++;
  return common / (x.size + y.size - common);
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((p, q) => p - q);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

const iso = (d: unknown): string | null => (d == null ? null : new Date(d as string | number | Date).toISOString());
const round2 = (x: number | null): number | null => (x == null ? null : Math.round(x * 100) / 100);

export interface SupersededPair {
  old_id: number;
  superseder_id: number | null;
  entity_id: number | null;
  old_length: number;
  superseder_length: number | null;
  old_added_at: string | null;
  superseder_added_at: string | null;
  retired_at: string | null;
  word_overlap: number | null;
}

export interface SupersedeSummary {
  superseded_total: number;
  retired_last_7_days: number;
  short_max_chars: number;
  pairs_either_side_over_short_max: number;
  pairs_both_short: number;
  pairs_with_missing_superseder: number;
  median_old_length: number | null;
  median_word_overlap: number | null;
  pairs_overlap_below: number;
  pairs_low_overlap: number;
  long_pairs_low_overlap: number;
}

export interface SupersedeReport {
  summary: SupersedeSummary;
  pairs: SupersededPair[];
}

/** Turn the rows (which carry text) into a report that does not. `now` is a parameter so the 7-day figure can be tested. */
export function buildSupersedeReport(rows: SupersededRow[], now: Date = new Date()): SupersedeReport {
  const pairs: SupersededPair[] = rows.map((r) => {
    const oldLength = charLength(String(r.old_content ?? ""));
    const newLength = r.new_content == null ? null : charLength(String(r.new_content));
    return {
      old_id: Number(r.old_id),
      superseder_id: r.new_id == null ? null : Number(r.new_id),
      entity_id: r.entity_id == null ? null : Number(r.entity_id),
      old_length: oldLength,
      superseder_length: newLength,
      old_added_at: iso(r.old_added_at),
      superseder_added_at: iso(r.new_added_at),
      retired_at: iso(r.retired_at),
      word_overlap: r.new_content == null ? null : round2(wordOverlap(r.old_content, r.new_content)),
    };
  });
  const cutoff = now.getTime() - 7 * DAY_MS;
  const longEither = pairs.filter((p) => p.old_length > AUTO_SUPERSEDE_MAX_CHARS || (p.superseder_length ?? 0) > AUTO_SUPERSEDE_MAX_CHARS);
  const overlaps = pairs.map((p) => p.word_overlap).filter((x): x is number => x != null);
  return {
    summary: {
      superseded_total: pairs.length,
      retired_last_7_days: pairs.filter((p) => p.retired_at && new Date(p.retired_at).getTime() > cutoff).length,
      short_max_chars: AUTO_SUPERSEDE_MAX_CHARS,
      pairs_either_side_over_short_max: longEither.length,
      pairs_both_short: pairs.length - longEither.length,
      pairs_with_missing_superseder: pairs.filter((p) => p.superseder_id == null || p.superseder_length == null).length,
      median_old_length: median(pairs.map((p) => p.old_length)),
      median_word_overlap: round2(median(overlaps)),
      pairs_overlap_below: LOW_OVERLAP,
      pairs_low_overlap: overlaps.filter((x) => x < LOW_OVERLAP).length,
      long_pairs_low_overlap: longEither.filter((p) => p.word_overlap != null && p.word_overlap < LOW_OVERLAP).length,
    },
    pairs,
  };
}

/** One mind's report, read now: the read-only transaction, then the report with no text in it. */
export async function checkSupersede(env: Env, now: Date = new Date()): Promise<SupersedeReport> {
  return buildSupersedeReport(await readSupersededRows(env), now);
}

const day = (s: string | null): string => (s ? s.slice(0, 10) : "-");

/** The report as plain text, for a person: counts and the first CHECK_HUMAN_PAIRS pairs, ids and figures only. */
export function renderSupersedeReport(mind: string, report: SupersedeReport): string {
  const s = report.summary;
  const lines = [
    `== ${mind} ==`,
    `Superseded observations:                ${s.superseded_total}`,
    `  retired in the last 7 days:           ${s.retired_last_7_days}`,
    `  either side over ${s.short_max_chars} characters:    ${s.pairs_either_side_over_short_max}  (no longer retired on its own: offered in ritual_tend)`,
    `  both sides ${s.short_max_chars} characters or less:  ${s.pairs_both_short}`,
  ];
  if (s.pairs_with_missing_superseder) lines.push(`  superseder row missing:               ${s.pairs_with_missing_superseder}`);
  lines.push(
    `  median length of the retired one:     ${s.median_old_length ?? "-"}`,
    `  median word overlap with superseder:  ${s.median_word_overlap ?? "-"}  (1 = same words, 0 = none shared)`,
    `  overlap below ${s.pairs_overlap_below}:                     ${s.pairs_low_overlap} (${s.long_pairs_low_overlap} of them long)`,
  );
  if (report.pairs.length) {
    lines.push("", `First ${Math.min(CHECK_HUMAN_PAIRS, report.pairs.length)} pairs (all of them with --json):`,
      "old id -> superseder id  entity  lengths (old/new)  added (old/new)  overlap");
    for (const p of report.pairs.slice(0, CHECK_HUMAN_PAIRS)) {
      lines.push(`${p.old_id} -> ${p.superseder_id ?? "?"}  ${p.entity_id ?? "-"}  ${p.old_length}/${p.superseder_length ?? "-"}  ${day(p.old_added_at)}/${day(p.superseder_added_at)}  ${p.word_overlap ?? "-"}`);
    }
  }
  lines.push(s.superseded_total > 0
    ? "\nA superseded observation is hidden from mind_search unless include_expired is set. Nothing was changed. Do not change anything yet: take a backup, read docs/supersede-check.md, and let the mind choose which to bring back."
    : "\nNothing has been superseded.");
  return lines.join("\n");
}
