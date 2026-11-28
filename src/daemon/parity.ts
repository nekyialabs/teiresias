/**
 * The nightly parity check (phase 3 step 4). Dual-write drift is the risk
 * the write layer carries: a path that never reaches src/memory still writes
 * the old shape and nothing else. Two questions, asked once a night and kept
 * in migration_reports (step '4:parity') for mind_health to show:
 *
 *   missing_written_by  rows recorded since the previous check with a NULL
 *                       written_by: a writer that missed the layer. Legacy
 *                       rows are older than the window and never counted.
 *   uncited_derived     derived rows (observations, journals, dreams) with
 *                       no citations row, at any age. Rows the provenance
 *                       backfill marked (provenance_basis 'backfill:%') are
 *                       left out: their sources were never recorded, and the
 *                       readers say so.
 *
 *   affect              (0030, step 7) for each origin table: how many
 *                       rows map into the affect stream (affect_origin,
 *                       the mapping the triggers use) against how many
 *                       projections there are, with the rows that map but
 *                       have none (missing: the backfill has not run, or a
 *                       trigger was bypassed) and the projections whose
 *                       origin no longer maps (orphaned). At any age.
 *
 *   http_written        (review 2026-09-29 item 8) for each table, how many
 *                       live rows were written in over HTTP (written_by
 *                       'http:%'): rows that someone holding the tenant key
 *                       wrote, which readers still show as the mind's own.
 *                       At any age. Live means not archived (observations,
 *                       identity, images, inner_entries) or not retracted
 *                       (affect); other tables count every row. A table
 *                       with none is left out.
 *
 * Read-only apart from its own report row. Cutover waits until this has been
 * clean for 7 days.
 */

import type { Env } from "../types";
import { AFFECT_ORIGINS } from "../memory/affect";
import { dbOf } from "../db";

export const PARITY_STEP = "4:parity";

// Each provenance-bearing table (0027) and the column that says when a row
// was recorded. context_entries has no created_at, so an edit to an old
// legacy entry looks new: it is checked only once no legacy row is left
// unmarked there (after the step 5 backfill), and skipped until then.
const RECORDED_AT: Readonly<Record<string, string>> = {
  observations: "added_at",
  journals: "created_at",
  dreams: "created_at",
  images: "created_at",
  identity: "timestamp",
  compass: "created_at",
  relations: "created_at",
  threads: "created_at",
  predictions: "made_at",
  inner_entries: "created_at",
  context_entries: "updated_at",
};

// The table whose recorded-at column also moves on edit.
const EDITED_AT = new Set(["context_entries"]);

const DERIVED_TABLES = ["observations", "journals", "dreams"] as const;

// What a live row is, per table, for the http_written count. A table not
// named here counts every row it has.
const LIVE_WHERE: Readonly<Record<string, string>> = {
  observations: "archived_at IS NULL",
  identity: "archived_at IS NULL",
  images: "archived_at IS NULL",
  inner_entries: "archived_at IS NULL",
  affect: "retracted_at IS NULL",
};

// A check runs at most this often (night ticks come every 30 minutes).
const MIN_INTERVAL_MS = 20 * 60 * 60 * 1000;
// The first check, with no previous one, looks back this far.
const FIRST_WINDOW_MS = 24 * 60 * 60 * 1000;
const SAMPLE = 5;

export interface ParityCount {
  count: number;
  /** The most recent few ids, to go looking with. */
  sample_ids: string[];
}

export interface AffectParity {
  /** Origin rows that map into affect. */
  source: number;
  /** Affect rows projected from this table. */
  projected: number;
  missing: ParityCount;
  orphaned: ParityCount;
}

export interface ParityReport {
  since: string;
  until: string;
  missing_written_by: Record<string, ParityCount>;
  uncited_derived: Record<string, ParityCount>;
  /** Affect projections against their origin tables (0030). Absent on older reports. */
  affect?: Record<string, AffectParity>;
  /** Live rows written in over HTTP (written_by 'http:%'), by table; tables with none left out. Absent on older reports. */
  http_written?: Record<string, number>;
  /** context_entries, skipped until its backfill has marked every legacy row. */
  skipped: string[];
}

function toCount(row: Record<string, unknown> | null): ParityCount {
  const ids = row?.ids;
  return {
    count: Number(row?.c ?? 0),
    sample_ids: Array.isArray(ids) ? ids.map(String) : [],
  };
}

/** Both checks over one window. Tables with nothing to report are left out. */
export async function computeParity(env: Env, since: Date, until: Date = new Date()): Promise<ParityReport> {
  const report: ParityReport = {
    since: since.toISOString(),
    until: until.toISOString(),
    missing_written_by: {},
    uncited_derived: {},
    skipped: [],
  };

  for (const [table, recordedAt] of Object.entries(RECORDED_AT)) {
    if (EDITED_AT.has(table)) {
      const legacy = await dbOf(env).one(`SELECT 1 AS legacy FROM ${table} WHERE written_by IS NULL AND ${recordedAt} <= $1 LIMIT 1`, [report.since]);
      if (legacy) {
        report.skipped.push(table);
        continue;
      }
    }
    const row = await dbOf(env).one(`
      SELECT COUNT(*) AS c, (ARRAY_AGG(id::text ORDER BY ${recordedAt} DESC))[1:${SAMPLE}] AS ids
      FROM ${table}
      WHERE written_by IS NULL AND ${recordedAt} > $1 AND ${recordedAt} <= $2
    `, [report.since, report.until]);
    const found = toCount(row);
    if (found.count > 0) report.missing_written_by[table] = found;
  }

  for (const table of DERIVED_TABLES) {
    const row = await dbOf(env).one(`
      SELECT COUNT(*) AS c, (ARRAY_AGG(t.id::text ORDER BY t.id DESC))[1:${SAMPLE}] AS ids
      FROM ${table} t
      WHERE t.known_as = 'derived'
        AND (t.provenance_basis IS NULL OR t.provenance_basis NOT LIKE 'backfill:%')
        AND NOT EXISTS (
          SELECT 1 FROM citations c WHERE c.derived_table = '${table}' AND c.derived_id = t.id
        )
    `);
    const found = toCount(row);
    if (found.count > 0) report.uncited_derived[table] = found;
  }

  await checkAffect(env, report);
  await countHttpWritten(env, report);
  return report;
}

/** How many live rows each table holds that were written in over HTTP. */
async function countHttpWritten(env: Env, report: ParityReport): Promise<void> {
  report.http_written = {};
  for (const table of [...Object.keys(RECORDED_AT), "affect"]) {
    const live = LIVE_WHERE[table] ? ` AND ${LIVE_WHERE[table]}` : "";
    const row = await dbOf(env).one(`SELECT COUNT(*) AS c FROM ${table} WHERE written_by LIKE 'http:%'${live}`);
    const n = Number(row?.c ?? 0);
    if (n > 0) report.http_written[table] = n;
  }
}

/** The affect half: every origin row that maps has its projection, and every projection an origin. */
async function checkAffect(env: Env, report: ParityReport): Promise<void> {
  report.affect = {};
  for (const { table, candidates } of AFFECT_ORIGINS) {
    const counts = await dbOf(env).one(`
      SELECT
        (SELECT COUNT(*) FROM ${table} t
          WHERE t.${candidates} AND EXISTS (SELECT 1 FROM affect_origin('${table}', t.id))) AS source,
        (SELECT COUNT(*) FROM affect WHERE legacy_table = '${table}') AS projected
    `);
    const missing = await dbOf(env).one(`
      SELECT COUNT(*) AS c, (ARRAY_AGG(t.id::text ORDER BY t.id DESC))[1:${SAMPLE}] AS ids
      FROM ${table} t
      WHERE t.${candidates}
        AND NOT EXISTS (SELECT 1 FROM affect a WHERE a.legacy_table = '${table}' AND a.legacy_id = t.id)
        AND EXISTS (SELECT 1 FROM affect_origin('${table}', t.id))
    `);
    const orphaned = await dbOf(env).one(`
      SELECT COUNT(*) AS c, (ARRAY_AGG(a.legacy_id::text ORDER BY a.legacy_id DESC))[1:${SAMPLE}] AS ids
      FROM affect a
      WHERE a.legacy_table = '${table}'
        AND NOT EXISTS (SELECT 1 FROM affect_origin('${table}', a.legacy_id))
    `);
    report.affect[table] = {
      source: Number(counts?.source ?? 0),
      projected: Number(counts?.projected ?? 0),
      missing: toCount(missing),
      orphaned: toCount(orphaned),
    };
  }
}

export interface StoredParity {
  at: string;
  report: ParityReport;
}

/** The most recent report, or null (never run). */
export async function latestParity(env: Env): Promise<StoredParity | null> {
  const row = await dbOf(env).one(`
    SELECT at, detail FROM migration_reports WHERE step = $1 ORDER BY at DESC, id DESC LIMIT 1
  `, [PARITY_STEP]);
  if (!row) return null;
  const detail = typeof row.detail === "string" ? JSON.parse(row.detail) : row.detail;
  const at = row.at instanceof Date ? row.at.toISOString() : String(row.at);
  return { at, report: detail as ParityReport };
}

/**
 * The nightly pass: check the window since the previous report (or the last
 * day, the first time) and store the result. Returns null when a check ran
 * less than 20 hours ago.
 */
export async function runParityCheck(env: Env, now: Date = new Date()): Promise<ParityReport | null> {
  const previous = await latestParity(env);
  if (previous && now.getTime() - new Date(previous.at).getTime() < MIN_INTERVAL_MS) return null;

  const since = previous ? new Date(previous.report.until) : new Date(now.getTime() - FIRST_WINDOW_MS);
  const report = await computeParity(env, since, now);
  await dbOf(env).exec(`INSERT INTO migration_reports (step, item, detail, at) VALUES ($1, $2, $3::jsonb, $4)`, [PARITY_STEP, "nightly", JSON.stringify(report), now.toISOString()]);
  return report;
}

/** Totals, for a one-line summary. affectDrift is missing plus orphaned projections. */
export function parityTotals(report: ParityReport): { missing: number; uncited: number; affectDrift: number } {
  const sum = (m: Record<string, ParityCount>) => Object.values(m).reduce((n, c) => n + c.count, 0);
  const affectDrift = Object.values(report.affect ?? {}).reduce((n, a) => n + a.missing.count + a.orphaned.count, 0);
  return { missing: sum(report.missing_written_by), uncited: sum(report.uncited_derived), affectDrift };
}
