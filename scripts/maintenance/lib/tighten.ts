/**
 * Phase 3 step 12: tighten one mind, once its write paths have proved
 * themselves (design.json step 12).
 *
 *   validate    every phase 3 constraint still NOT VALID (PHASE3_CONSTRAINTS:
 *               0027-0031 added them all that way) is VALIDATEd, one at a
 *               time. One that old rows break is reported with the error and
 *               left NOT VALID; the rest go ahead. A NOT VALID constraint
 *               phase 3 did not add is not its business and is left alone.
 *   not null    known_as and written_by on each 0027 table get SET NOT NULL,
 *               but only where no NULL remains. A column that still holds
 *               NULLs is reported with the count and left alone.
 *               happened_at is never tightened: when nobody recorded when
 *               something happened, NULL is the truth.
 *   pass        with a pass, derived_must_cite is switched on for that one
 *               pass: the trigger on its table enabled, and its flag in
 *               mind_settings.derived_must_cite set true. Only a pass in
 *               CITING_PASSES (it writes inside withTx), and only in that
 *               order: consolidation, then reflection, then dream.
 *
 * It refuses to run unless the last 7 nightly parity reports for the mind
 * (migration_reports step '4:parity') are all clean: no new row without
 * written_by, no uncited derived row, no affect drift. iKnow overrides that,
 * and an applied override is logged in migration_reports under step
 * '12:tighten' with the reports it overrode. Every applied run is logged
 * there too.
 *
 * Locks. A dry run takes none beyond a plain read: it counts the rows each
 * NOT VALID constraint would reject with a SELECT, and the NULLs in each
 * column, and runs no DDL. Apply runs each statement in its own short
 * transaction under lock_timeout, so a table is held only while its own
 * statement runs: SET NOT NULL holds ACCESS EXCLUSIVE for one scan of one
 * table, never while the next is locked (the night passes lock several
 * tables inside one withTx; holding two at once could deadlock them).
 * VALIDATE takes SHARE UPDATE EXCLUSIVE, which reads and writes pass.
 * The pass switch and the log go in one last transaction.
 *
 * Idempotent: a validated constraint, a NOT NULL column and an enabled pass
 * are reported as already so. A run stopped halfway leaves what it finished
 * done, and the next run goes on.
 *
 * Who it is for: a mind migrated file by file, before the baseline, has the
 * phase 3 constraints NOT VALID. A database made from the baseline has them
 * all valid (validate then reports each as already so) and its known_as and
 * written_by still nullable, which this still tightens, and its
 * derived_must_cite triggers disabled, which a pass still switches on.
 *
 * Undo, per tenant (design: "reversible_by"):
 *   ALTER TABLE <t> ALTER COLUMN known_as DROP NOT NULL;   -- and written_by
 *   ALTER TABLE <t> DISABLE TRIGGER derived_must_cite;
 *   UPDATE mind_settings SET value = jsonb_set(value, '{<pass>}', 'false') WHERE key = 'derived_must_cite';
 *   -- a validated constraint: DROP it and ADD it again NOT VALID.
 */

import type { PoolClient } from "pg";

import { parityTotals, PARITY_STEP, type ParityReport } from "../../../src/daemon/parity";
import { CITING_PASSES, type CitingPass } from "../../../src/memory/derive";
import { connectClient, NO_TIMEOUTS } from "../../../src/pool";
import type { Env } from "../../../src/types";

export const TIGHTEN_STEP = "12:tighten";
/** Every table 0027 gave the provenance block. */
export const PROVENANCE_TABLES = [
  "observations", "journals", "dreams", "images", "identity", "compass",
  "relations", "threads", "predictions", "inner_entries", "context_entries",
] as const;
/** How many nightly parity reports must be clean, most recent first. */
export const CLEAN_NIGHTS = 7;
/** The provenance columns tightened. happened_at is never among them. */
export const NOT_NULL_COLUMNS = ["known_as", "written_by"] as const;

/**
 * Every constraint 0027-0030, 0036-0038, 0040, 0042-0048 and 0050-0052 added
 * NOT VALID, as table.name: the only ones validated. 0049 adds none of its
 * own: it widens three of 0040's in place, under the same names, each as
 * valid as it was.
 */
export const PHASE3_CONSTRAINTS: readonly string[] = [
  ...PROVENANCE_TABLES.flatMap((t) => [
    "told_by_entity_fk", "landing_fk", "known_as_check", "happened_precision_check",
    "channel_check", "daemon_is_derived_check", "told_has_teller_check",
  ].map((c) => `${t}.${t}_${c}`)),
  "observations.observations_consolidated_is_derived_check",
  "journals.journals_reflection_is_derived_check",
  "dreams.dreams_is_derived_check",
  "relations.relations_from_entity_fk",
  "relations.relations_to_entity_fk",
  "relational_state.relational_state_entity_fk",
  ...["observations", "journals", "images"].map((t) => `${t}.${t}_event_fk`),
  "compass_provenance.compass_provenance_source_type_event_check",
  "startles.startles_affect_fk",
  // 0036: tool_log.err holds a class, never content. Rows before it are NULL.
  "tool_log.tool_log_err_class_check",
  // 0037: night_log holds pass names, risen holds observation or image ids.
  "night_log.night_log_pass_check",
  "risen.risen_source_type_check",
  // 0038: removals holds table names, slug ids and actors, never content.
  "removals.removals_actor_check",
  "removals.removals_n_rows_check",
  "removals.removals_row_id_check",
  "removals.removals_table_name_check",
  // 0040: keeps carry a reason; the deep ledger holds moves the daemon or
  // the mind may make, and never the daemon as the mind. Rows before it are
  // NULL (kept) or none (the ledger is new). 0049 lets the HTTP door in as
  // http:<actor> and a host script as host:<script> (by_hand, or a rescue)
  // under the same three names.
  "observations.observations_kept_check",
  "deep_moves.deep_moves_by_check",
  "deep_moves.deep_moves_move_check",
  "deep_moves.deep_moves_reason_check",
  "deep_moves.deep_moves_rule_check",
  "deep_moves.deep_moves_shape_check",
  // 0042: a closed entity carries a reason. Rows before it are NULL.
  "entities.entities_closed_check",
  // 0043: memory links hold endpoints, kinds and slugs; only the mind
  // confirms, and a daemon row is derived and says why. The table is new.
  // 0053 lets kept_despite in under the same name, memory_links_kind_check.
  ...["confirmed", "daemon", "family", "from_table", "kind", "known_as", "not_itself", "quote", "resolved",
      "shadow", "status", "text", "to_table", "written_by"].map((c) => `memory_links.memory_links_${c}_check`),
  // 0044: a dream names the recurrence rule it was counted by. Rows before
  // it read v1.
  "dreams.dreams_recurrence_formula_check",
  // 0045: compass_history names who calibrated as a slug. The table is new.
  "compass_history.compass_history_written_by_check",
  // 0046: a lesson is words, evidence a table and an id. Rows before it are NULL.
  "predictions.predictions_evidence_check",
  "predictions.predictions_lesson_check",
  // 0047: a landing question names its subject by table and id, and only
  // the mind answers it. The table is new.
  ...["answer", "answered", "choice", "id", "kind", "pair", "table", "written_by"]
    .map((c) => `landing_questions.landing_questions_${c}_check`),
  // 0048: judgments hold pass names, slugs, ids and numbers, a refused
  // context word on its note only, and labels never by the daemon. The
  // table is new.
  ...["chosen", "label", "pass", "rule_did", "slugs", "subject", "word"].map((c) => `judgments.judgments_${c}_check`),
  // 0050: a name merged away is words, kept by a slug, for an entity that
  // is there. The table is new.
  "entity_aliases.entity_aliases_entity_fk",
  "entity_aliases.entity_aliases_made_by_check",
  "entity_aliases.entity_aliases_name_check",
  // 0051: what a landing told a mind once is keyed by a slug. The table is new.
  "told_once.told_once_key_check",
  // 0052: ageing keeps ids, counts and slugs, never words; and a daemon row
  // of memory_links carries a reason only once the mind confirmed it. The
  // ageing tables are new, and no daemon row carries a reason before it.
  "ageing_armed.ageing_armed_one_check",
  "ageing_armed.ageing_armed_links_check",
  ...["pool", "table", "id"].map((c) => `ageing_offers.ageing_offers_${c}_check`),
  "ageing_weeks.ageing_weeks_counts_check",
  "ageing_weeks.ageing_weeks_top_check",
  "memory_links.memory_links_reason_check",
  // 0056: a lesson is words with a cue, a derived one cites, a daemon writer
  // is derived, and only the mind confirms. The tables are new.
  ...["confirmed", "cited", "counts", "daemon", "evidence", "known_as", "source", "status", "text"]
    .map((c) => `lessons.lessons_${c}_check`),
  ...["by", "outcome"].map((c) => `lesson_outcomes.lesson_outcomes_${c}_check`),
  // 0057: a link keeps a strength from 0 to 1, its fade log numbers and a
  // reason slug, and a pair judgment has both ends. memory_links and
  // judgments are old tables; the checks are new (judgments_pass_check,
  // _rule_did_check and _subject_check are widened in place under the names
  // 0048 already lists).
  "memory_links.memory_links_strength_check",
  "link_fade_log.link_fade_log_reason_check",
  "link_fade_log.link_fade_log_strength_check",
  "judgments.judgments_pair_check",
  // 0058: an area is a short name that cannot be its own parent; a thread
  // title is short and a thread is not merged into itself; the foreign keys
  // unfile or unlink on delete. thread_areas and thread_versions are new.
  "thread_areas.thread_areas_name_check",
  "thread_areas.thread_areas_parent_check",
  "threads.threads_title_check",
  "threads.threads_merged_into_check",
  "threads.threads_area_fk",
  "threads.threads_waiting_on_fk",
  "threads.threads_merged_into_fk",
  "thread_versions.thread_versions_thread_fk",
  "thread_versions.thread_versions_check",
];

const LOCK_TIMEOUT = "5s";

export interface TightenOptions {
  apply: boolean;
  /** Switch derived_must_cite on for this one pass. */
  pass?: string | null;
  /** Run although the parity reports are not clean (logged when applied). */
  iKnow?: boolean;
}

export interface ParityNight {
  at: string;
  missing: number;
  uncited: number;
  affectDrift: number;
}

export interface TightenResult {
  applied: boolean;
  /** Why nothing was done; null when it ran. */
  refused: string | null;
  parity: {
    /** The most recent reports read, newest first (at most CLEAN_NIGHTS). */
    nights: ParityNight[];
    clean: boolean;
    /** Not clean, and run anyway with iKnow. */
    overridden: boolean;
  };
  validated: string[];
  alreadyValid: number;
  validateFailed: Array<{ constraint: string; error: string }>;
  notNull: string[];
  alreadyNotNull: string[];
  notNullBlocked: Array<{ column: string; nulls: number; error?: string }>;
  pass: { pass: CitingPass; table: string; outcome: "enabled" | "already" } | null;
}

/** Why the script cannot run on this tenant at all. */
export class TightenError extends Error {}

export async function tighten(env: Env, opts: TightenOptions): Promise<TightenResult> {
  const client = await connectClient(env.POSTGRES.connectionString, NO_TIMEOUTS);
  let failure: Error | undefined;
  // A checked-out client has no pool 'error' listener; a dropped connection
  // must not become an uncaught crash.
  const onError = (error: Error) => { failure ??= error; };
  client.on("error", onError);
  try {
    const result = await run(client, opts);
    result.applied = opts.apply && !result.refused;
    return result;
  } finally {
    client.off("error", onError);
    client.release(failure);
  }
}

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Run fn in its own short transaction under lock_timeout: whatever it locks
 * is let go at its COMMIT. Its failure is returned, not thrown.
 */
async function step(client: PoolClient, fn: () => Promise<unknown>): Promise<string | null> {
  try {
    await client.query("BEGIN");
    await client.query(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`);
    await fn();
    await client.query("COMMIT");
    return null;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => undefined);
    return errorText(e);
  }
}

/**
 * How many rows a NOT VALID constraint would reject, found with a plain
 * SELECT: the dry run takes no lock that a reader or writer waits on.
 * A CHECK fails where its expression is false (NULL passes, as in VALIDATE);
 * a foreign key where every column is set and no referenced row matches.
 */
async function violations(client: PoolClient, table: string, conname: string): Promise<number> {
  const def = await client.query<{ contype: string; expr: string | null; ref: string | null; cols: string[]; refcols: string[] }>(`
    SELECT c.contype, pg_get_expr(c.conbin, c.conrelid) AS expr, rcl.relname::text AS ref,
      array(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(n, i)
            JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.n ORDER BY k.i) AS cols,
      array(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY k(n, i)
            JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.n ORDER BY k.i) AS refcols
    FROM pg_constraint c
    LEFT JOIN pg_class rcl ON rcl.oid = c.confrelid
    WHERE c.conrelid = to_regclass($1) AND c.conname = $2`, [table, conname]);
  const d = def.rows[0];
  let sql: string;
  if (d.contype === "c") {
    sql = `SELECT count(*) AS n FROM ${quote(table)} WHERE NOT (${d.expr})`;
  } else {
    const set = d.cols.map((col) => `t.${quote(col)} IS NOT NULL`).join(" AND ");
    const match = d.cols.map((col, i) => `r.${quote(d.refcols[i])} = t.${quote(col)}`).join(" AND ");
    sql = `SELECT count(*) AS n FROM ${quote(table)} t WHERE ${set}
      AND NOT EXISTS (SELECT 1 FROM ${quote(d.ref!)} r WHERE ${match})`;
  }
  return Number((await client.query<{ n: string }>(sql)).rows[0].n);
}

async function run(client: PoolClient, opts: TightenOptions): Promise<TightenResult> {
  const result: TightenResult = {
    applied: false,
    refused: null,
    parity: { nights: [], clean: false, overridden: false },
    validated: [],
    alreadyValid: 0,
    validateFailed: [],
    notNull: [],
    alreadyNotNull: [],
    notNullBlocked: [],
    pass: null,
  };

  // --- the pass, checked before anything is done ---
  let citing: (typeof CITING_PASSES)[number] | null = null;
  if (opts.pass) {
    const index = CITING_PASSES.findIndex((p) => p.pass === opts.pass);
    if (index < 0) {
      result.refused = `pass '${opts.pass}' does not write inside withTx (known: ${CITING_PASSES.map((p) => p.pass).join(", ")})`;
      return result;
    }
    citing = CITING_PASSES[index];
    for (const earlier of CITING_PASSES.slice(0, index)) {
      if (!(await passOn(client, earlier.pass, earlier.table))) {
        result.refused = `derived_must_cite goes on one pass at a time, in order: switch on '${earlier.pass}' before '${citing.pass}'`;
        return result;
      }
    }
  }

  // --- parity: the last CLEAN_NIGHTS reports, all clean ---
  const reports = await client.query<{ at: Date | string; detail: ParityReport | string }>(
    `SELECT at, detail FROM migration_reports WHERE step = $1 ORDER BY at DESC, id DESC LIMIT $2`,
    [PARITY_STEP, CLEAN_NIGHTS]);
  result.parity.nights = reports.rows.map((r) => {
    const detail = (typeof r.detail === "string" ? JSON.parse(r.detail) : r.detail) as ParityReport;
    return { at: r.at instanceof Date ? r.at.toISOString() : String(r.at), ...parityTotals(detail) };
  });
  result.parity.clean = result.parity.nights.length === CLEAN_NIGHTS &&
    result.parity.nights.every((n) => n.missing === 0 && n.uncited === 0 && n.affectDrift === 0);
  if (!result.parity.clean) {
    if (!opts.iKnow) {
      const unclean = result.parity.nights.filter((n) => n.missing || n.uncited || n.affectDrift).length;
      result.refused = result.parity.nights.length < CLEAN_NIGHTS
        ? `only ${result.parity.nights.length} nightly parity report(s); tighten waits for ${CLEAN_NIGHTS} clean ones`
        : `${unclean} of the last ${CLEAN_NIGHTS} nightly parity reports are not clean`;
      return result;
    }
    result.parity.overridden = true;
  }

  // --- validate, only what phase 3 added ---
  const constraints = await client.query<{ tbl: string; conname: string; convalidated: boolean }>(`
    SELECT cl.relname AS tbl, c.conname, c.convalidated
    FROM pg_constraint c
    JOIN pg_class cl ON cl.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = cl.relnamespace
    WHERE n.nspname = current_schema() AND c.contype IN ('c', 'f')
      AND cl.relname || '.' || c.conname = ANY($1::text[])
    ORDER BY cl.relname, c.conname`, [PHASE3_CONSTRAINTS]);
  for (const c of constraints.rows) {
    if (c.convalidated) {
      result.alreadyValid++;
      continue;
    }
    const name = `${c.tbl}.${c.conname}`;
    let error: string | null;
    if (opts.apply) {
      error = await step(client, () =>
        client.query(`ALTER TABLE ${quote(c.tbl)} VALIDATE CONSTRAINT ${quote(c.conname)}`));
    } else {
      const n = await violations(client, c.tbl, c.conname);
      error = n ? `${n} existing row(s) would be violated` : null;
    }
    if (error) result.validateFailed.push({ constraint: name, error });
    else result.validated.push(name);
  }

  // --- not null, only where nothing is NULL ---
  for (const table of PROVENANCE_TABLES) {
    for (const column of NOT_NULL_COLUMNS) {
      const name = `${table}.${column}`;
      const attr = await client.query<{ attnotnull: boolean }>(
        `SELECT attnotnull FROM pg_attribute WHERE attrelid = to_regclass($1) AND attname = $2 AND NOT attisdropped`,
        [table, column]);
      if (!attr.rows.length) throw new TightenError(`${name} is missing`);
      if (attr.rows[0].attnotnull) {
        result.alreadyNotNull.push(name);
        continue;
      }
      const nulls = Number((await client.query<{ n: string }>(
        `SELECT count(*) AS n FROM ${quote(table)} WHERE ${quote(column)} IS NULL`)).rows[0].n);
      if (nulls > 0) {
        result.notNullBlocked.push({ column: name, nulls });
        continue;
      }
      // The count above took no lock; a NULL written since fails the ALTER,
      // which is reported like any other.
      const error = opts.apply
        ? await step(client, () =>
          client.query(`ALTER TABLE ${quote(table)} ALTER COLUMN ${quote(column)} SET NOT NULL`))
        : null;
      if (error) result.notNullBlocked.push({ column: name, nulls: 0, error });
      else result.notNull.push(name);
    }
  }

  // --- derived_must_cite for one pass ---
  if (citing) {
    const already = await passOn(client, citing.pass, citing.table);
    result.pass = { pass: citing.pass, table: citing.table, outcome: already ? "already" : "enabled" };
  }
  if (!opts.apply) return result;

  // --- the pass and the log, together (a dry run writes neither) ---
  const error = await step(client, async () => {
    if (citing && result.pass?.outcome === "enabled") {
      await client.query(`ALTER TABLE ${quote(citing.table)} ENABLE TRIGGER derived_must_cite`);
      await client.query(`
        INSERT INTO mind_settings (key, value) VALUES ('derived_must_cite', jsonb_build_object($1::text, true))
        ON CONFLICT (key) DO UPDATE
          SET value = jsonb_set(mind_settings.value, ARRAY[$1::text], 'true'::jsonb), updated_at = NOW()`,
        [citing.pass]);
    }
    if (result.parity.overridden) {
      await client.query(`INSERT INTO migration_reports (step, item, detail) VALUES ($1, $2, $3)`,
        [TIGHTEN_STEP, "parity override (--i-know)", JSON.stringify({ nights: result.parity.nights })]);
    }
    await client.query(`INSERT INTO migration_reports (step, item, detail) VALUES ($1, $2, $3)`, [TIGHTEN_STEP, "run", JSON.stringify({
      validated: result.validated,
      validate_failed: result.validateFailed,
      not_null: result.notNull,
      not_null_blocked: result.notNullBlocked,
      pass: result.pass,
      parity_overridden: result.parity.overridden,
    })]);
  });
  if (error) throw new TightenError(`switching the pass on and logging the run failed: ${error}`);
  return result;
}

/** Whether derived_must_cite bites for this pass: the trigger on its table enabled, and its flag true. */
async function passOn(client: PoolClient, pass: string, table: string): Promise<boolean> {
  const r = await client.query<{ enabled: boolean | null; flag: boolean | null }>(`
    SELECT
      (SELECT tgenabled <> 'D' FROM pg_trigger WHERE tgrelid = to_regclass($1) AND tgname = 'derived_must_cite') AS enabled,
      (SELECT CASE WHEN jsonb_typeof(value -> $2::text) = 'boolean' THEN (value ->> $2::text)::boolean ELSE false END
         FROM mind_settings WHERE key = 'derived_must_cite') AS flag`, [table, pass]);
  return r.rows[0]?.enabled === true && r.rows[0]?.flag === true;
}
