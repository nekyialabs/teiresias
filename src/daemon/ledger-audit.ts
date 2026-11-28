/**
 * The nightly ledger audit (phase 7 n2, reasons never lost;
 * docs/phase7/plan.md N2). A change to what a mind is built around should
 * have its reason kept in the self-change ledger (self_changes, 0031).
 * This pass counts the changes that have none, so the gap is known before
 * reasons_kept goes on for any mind, and watched after:
 *
 *   identity_added     spine rows recorded in the window that no
 *                      self_changes row names but a retraction (spine_amend
 *                      without a change_reason, or a writer outside
 *                      spine_amend): taking a row back later with a reason
 *                      does not give its adding one
 *   identity_archived  spine rows archived in the window with no
 *                      retraction kept: a 'retracted' row naming the spine
 *                      row, or, for a removal by section (which names no
 *                      row), a spine retraction recorded in the same
 *                      transaction (recorded_at = archived_at)
 *   compass_replaced   compass_history rows (0045) in the window with no
 *                      self_changes row for that compass row recorded in
 *                      the same transaction (recorded_at = replaced_at):
 *                      a calibrate with no change_reason
 *
 * And, since Simon's answer 27 (5 Oct: "Yes, count more"), what else it can
 * see as cheaply, each one statement over one table and the ledger:
 *
 *   compass_created         compass rows created in the window with no
 *                           self_changes row for them recorded in the same
 *                           transaction (recorded_at = created_at):
 *                           compass_create without a change_reason, a row
 *                           accepted in ritual_tend, or one backfilled
 *   predictions_unlessoned  claims resolved (held, failed, withdrawn) in
 *                           the window with no lesson kept (0046): every
 *                           resolution given no lesson, which is
 *                           not offered one
 *   predictions_contested   contesting claims made in the window with no
 *                           self_changes row for them recorded in the same
 *                           transaction (recorded_at = made_at):
 *                           predict_contest without a change_reason
 *   changes_unreasoned      self_changes rows recorded in the window with
 *                           no reason: a self_mark without one, mostly
 *
 * Spine rows are identity rows outside core.values.*, which is compass
 * territory (tools/spine/read.ts reads them the same way). A retracted ledger
 * row still counts as the reason kept: the mind took the change back, and
 * the reason is still there; and a retraction gives no reason to a change
 * kept without one.
 *
 * Counts and row ids only, never content. One migration_reports row per run
 * (step LEDGER_AUDIT_STEP), like the parity check, at most once in
 * MIN_INTERVAL_MS; the tick's night_log row (PASS.ledgerAudit) carries the
 * total. The first run, with no report before it, looks back over all of
 * the mind's history: that count is the baseline. Every later run counts
 * from where the last one stopped.
 *
 * It runs for every mind, whatever its flags: read-only apart from its own
 * report. mind_health shows the latest report's counts on one line, for a
 * mind with reasons_kept on only (ledgerAuditHealthLine): any other mind's
 * mind_health is what it was.
 */

import type { Env } from "../types";
import { LEDGER_AUDIT_LABELS, LEDGER_AUDIT_LINE, LEDGER_AUDIT_NOT_RUN } from "../voice/health";
import { dbOf } from "../db";

export const LEDGER_AUDIT_STEP = "n2:ledger-audit";

// At most once in this long (night ticks come every 30 minutes).
const MIN_INTERVAL_MS = 20 * 60 * 60 * 1000;
const SAMPLE = 5;

export interface AuditCount {
  count: number;
  /** The most recent few ids, to go looking with. */
  sample_ids: string[];
}

/** Every gap the audit counts, in the order it counts and shows them. */
export const AUDIT_GAPS = [
  "identity_added", "identity_archived", "compass_replaced",
  "compass_created", "predictions_unlessoned", "predictions_contested", "changes_unreasoned",
] as const;
export type AuditGap = (typeof AUDIT_GAPS)[number];

export type LedgerAuditReport = {
  /** Where the window starts; null on the first run, which counts all history. */
  since: string | null;
  until: string;
} & Record<AuditGap, AuditCount>;

/**
 * Each gap: what is counted, and the condition that it has no ledger row.
 * `window` is the column the window reads.
 */
const GAPS = {
  identity_added: {
    sql: (window: string) => `
      SELECT COUNT(*) AS c, (ARRAY_AGG(i.id::text ORDER BY i.id DESC))[1:${SAMPLE}] AS ids
      FROM identity i
      WHERE i.section NOT LIKE 'core.values.%' AND ${window.replace(/\$at/g, "i.timestamp")}
        AND NOT EXISTS (
          SELECT 1 FROM self_changes s WHERE s.identity_id = i.id AND s.kind IS DISTINCT FROM 'retracted')`,
  },
  identity_archived: {
    sql: (window: string) => `
      SELECT COUNT(*) AS c, (ARRAY_AGG(i.id::text ORDER BY i.archived_at DESC, i.id DESC))[1:${SAMPLE}] AS ids
      FROM identity i
      WHERE i.section NOT LIKE 'core.values.%' AND i.archived_at IS NOT NULL
        AND ${window.replace(/\$at/g, "i.archived_at")}
        AND NOT EXISTS (
          SELECT 1 FROM self_changes s
          WHERE s.kind = 'retracted'
            AND (s.identity_id = i.id
                 OR (s.identity_id IS NULL AND s.organ = 'spine' AND s.recorded_at = i.archived_at)))`,
  },
  compass_replaced: {
    sql: (window: string) => `
      SELECT COUNT(*) AS c, (ARRAY_AGG(h.id::text ORDER BY h.replaced_at DESC, h.id DESC))[1:${SAMPLE}] AS ids
      FROM compass_history h
      WHERE ${window.replace(/\$at/g, "h.replaced_at")}
        AND NOT EXISTS (
          SELECT 1 FROM self_changes s WHERE s.compass_id = h.compass_id AND s.recorded_at = h.replaced_at)`,
  },
  compass_created: {
    sql: (window: string) => `
      SELECT COUNT(*) AS c, (ARRAY_AGG(c.id::text ORDER BY c.created_at DESC, c.id DESC))[1:${SAMPLE}] AS ids
      FROM compass c
      WHERE ${window.replace(/\$at/g, "c.created_at")}
        AND NOT EXISTS (
          SELECT 1 FROM self_changes s WHERE s.compass_id = c.id AND s.recorded_at = c.created_at)`,
  },
  predictions_unlessoned: {
    sql: (window: string) => `
      SELECT COUNT(*) AS c, (ARRAY_AGG(p.id::text ORDER BY p.resolved_at DESC, p.id DESC))[1:${SAMPLE}] AS ids
      FROM predictions p
      WHERE p.status IN ('held', 'failed', 'withdrawn') AND p.lesson IS NULL
        AND ${window.replace(/\$at/g, "p.resolved_at")}`,
  },
  predictions_contested: {
    sql: (window: string) => `
      SELECT COUNT(*) AS c, (ARRAY_AGG(p.id::text ORDER BY p.made_at DESC, p.id DESC))[1:${SAMPLE}] AS ids
      FROM predictions p
      WHERE p.contested_by IS NOT NULL AND ${window.replace(/\$at/g, "p.made_at")}
        AND NOT EXISTS (
          SELECT 1 FROM self_changes s WHERE s.prediction_id = p.id AND s.recorded_at = p.made_at)`,
  },
  changes_unreasoned: {
    sql: (window: string) => `
      SELECT COUNT(*) AS c, (ARRAY_AGG(s.id::text ORDER BY s.recorded_at DESC, s.id DESC))[1:${SAMPLE}] AS ids
      FROM self_changes s
      WHERE s.reason IS NULL AND ${window.replace(/\$at/g, "s.recorded_at")}`,
  },
} as const satisfies Record<AuditGap, { sql: (window: string) => string }>;

/** Every gap over (since, until]; all history up to until when since is null. */
export async function computeLedgerAudit(env: Env, since: Date | null, until: Date = new Date()): Promise<LedgerAuditReport> {
  const report = {
    since: since ? since.toISOString() : null,
    until: until.toISOString(),
    ...Object.fromEntries(AUDIT_GAPS.map((g) => [g, { count: 0, sample_ids: [] }])),
  } as unknown as LedgerAuditReport;
  // The baseline also counts rows with no time at all (old spine rows).
  const window = since ? "$at > $1 AND $at <= $2" : "($at <= $1 OR $at IS NULL)";
  const binds = since ? [report.since, report.until] : [report.until];
  for (const name of AUDIT_GAPS) {
    const gap = GAPS[name];
    const row = await dbOf(env).one(gap.sql(window), binds);
    const ids = row?.ids;
    report[name] = { count: Number(row?.c ?? 0), sample_ids: Array.isArray(ids) ? ids.map(String) : [] };
  }
  return report;
}

/** Every gap counted, for the night log. */
export function ledgerAuditTotal(r: LedgerAuditReport): number {
  return AUDIT_GAPS.reduce((n, g) => n + r[g].count, 0);
}

/** The most recent report: when it ran and where it stopped; null when none yet. */
async function latestAudit(env: Env): Promise<{ at: Date; until: Date } | null> {
  const row = await dbOf(env).one(`
    SELECT at, detail->>'until' AS until FROM migration_reports WHERE step = $1 ORDER BY at DESC, id DESC LIMIT 1
  `, [LEDGER_AUDIT_STEP]);
  if (!row) return null;
  const at = row.at instanceof Date ? row.at : new Date(String(row.at));
  const until = new Date(String(row.until));
  return { at, until: Number.isFinite(until.getTime()) ? until : at };
}

const stamp = (iso: string): string => iso.slice(0, 16).replace("T", " ");

/**
 * mind_health's line: the latest report's counts, the gaps it found and
 * only those, in AUDIT_GAPS order. A report kept before a gap was counted
 * has no count for it, and that gap is not named. Counts only, never ids or
 * content. Shown only under reasons_kept (tools/mind/health.ts).
 */
export async function ledgerAuditHealthLine(env: Env): Promise<string> {
  const row = await dbOf(env).one(`
    SELECT at, detail FROM migration_reports WHERE step = $1 ORDER BY at DESC, id DESC LIMIT 1
  `, [LEDGER_AUDIT_STEP]);
  if (!row) return LEDGER_AUDIT_NOT_RUN;
  const detail = (typeof row.detail === "string" ? JSON.parse(row.detail) : row.detail ?? {}) as Partial<LedgerAuditReport>;
  const at = row.at instanceof Date ? row.at : new Date(String(row.at));
  const counts = AUDIT_GAPS
    .map((g): [string, number] => [LEDGER_AUDIT_LABELS[g], Number(detail[g]?.count ?? 0)])
    .filter(([, n]) => n > 0);
  return LEDGER_AUDIT_LINE(stamp(at.toISOString()), typeof detail.since === "string" ? stamp(detail.since) : null, counts);
}

/**
 * The nightly pass: count the gaps since the last report (all history, the
 * first time) and keep the report. Null when one ran less than 20 hours
 * ago.
 */
export async function runLedgerAudit(env: Env, now: Date = new Date()): Promise<LedgerAuditReport | null> {
  const previous = await latestAudit(env);
  if (previous && now.getTime() - previous.at.getTime() < MIN_INTERVAL_MS) return null;

  const report = await computeLedgerAudit(env, previous ? previous.until : null, now);
  await dbOf(env).exec(`INSERT INTO migration_reports (step, item, detail, at) VALUES ($1, $2, $3::jsonb, $4)`, [LEDGER_AUDIT_STEP, previous ? "nightly" : "baseline", JSON.stringify(report), now.toISOString()]);
  return report;
}
