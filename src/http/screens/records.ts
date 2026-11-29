/**
 * Records: a read-only browser over a mind's database.
 *
 * Read-only by construction, not by checking. A statement here is built from three kinds of
 * piece and no other: text that is in THIS FILE (a table's FROM clause, a column's expression, an
 * ORDER BY chosen from the table's own list of sortable columns, a state's condition), the
 * placeholders $1, $2 ... for every value that came from the request, and the numbers LIMIT and
 * OFFSET, which are checked to be whole numbers in range before they are used. The request never
 * contributes a table name, a column name or a fragment of SQL: `table`, `sort`, `dir` and `state`
 * are looked up in the lists below and refused when they are not in them, and `q` is bound.
 *
 * What may be seen is exactly what is listed. A table is on the list or it is not shown; a column
 * is on its table's list or it is not returned. Vectors are never listed (the embeddings table
 * is not here, and no column is a vector), nor are keys, secrets, sign-in state, receipts' hashes,
 * the mind's switches, images' paths, or the text of a landing (the Landing view has that). A long
 * piece of text is cut at LONG_TEXT characters in the list.
 */

import { dbOf, param } from "../../db";
import { MAX_OFFSET, ScreenError, intParam, num, obsStateSql, obsStatesOf, type ScreenCtx } from "./common";

export const MAX_SIZE = 100;
export const DEFAULT_SIZE = 25;
export { MAX_OFFSET };
export const LONG_TEXT = 1000;
const MAX_QUERY = 100;

type ColType = "n" | "s" | "t" | "b";

interface Col {
  /** The name in the response. */
  key: string;
  /** The expression in the statement (this file's text, never the request's). */
  sql: string;
  type: ColType;
  /** Cut to LONG_TEXT characters. */
  long?: boolean;
  /** May be sorted by: the expression sorted on, when it differs from the one selected. */
  sort?: string | boolean;
}

interface TableDef {
  table: string;
  group: "memory" | "self" | "feeling" | "night" | "records";
  label: string;
  /** Alias t is the table itself. */
  from: string;
  cols: Col[];
  /** The key sorted by unless asked otherwise, and the unique tie-break that keeps pages stable. */
  defaultSort: string;
  tie: string;
  /** state value -> its condition. The filter `state=` takes one of these keys, or `all`. */
  states?: Record<string, string>;
  /** Text expressions the `q` filter looks in. */
  search?: string[];
}

const n = (key: string, sql: string, sort: Col["sort"] = true): Col => ({ key, sql, type: "n", sort });
const s = (key: string, sql: string, sort: Col["sort"] = true): Col => ({ key, sql, type: "s", sort });
const t = (key: string, sql: string): Col => ({ key, sql, type: "t", sort: true });
const b = (key: string, sql: string): Col => ({ key, sql, type: "b", sort: true });
const long = (key: string, sql: string): Col => ({ key, sql, type: "s", long: true });

// Superseded is replaced: superseded, or past its valid_until (round 2, X8: an expired fact was "live").
const OBS_STATES = obsStatesOf("t");
const ARCHIVE_STATES = { live: "t.archived_at IS NULL", archived: "t.archived_at IS NOT NULL" };
const STATUS = (...values: string[]): Record<string, string> => Object.fromEntries(values.map((v) => [v, `t.status = '${v}'`]));

/** Every table the view shows, in the order a person finds them. */
export const TABLES: TableDef[] = [
  {
    table: "entities", group: "memory", label: "entities", from: "entities t", defaultSort: "id", tie: "t.id",
    cols: [n("id", "t.id"), s("name", "t.name"), s("kind", "t.entity_type"), s("tier", "t.salience"), s("context", "t.primary_context"), t("created", "t.created_at"), t("closed", "t.closed_at")],
    states: { live: "t.closed_at IS NULL", closed: "t.closed_at IS NOT NULL" }, search: ["t.name"],
  },
  {
    table: "observations", group: "memory", label: "observations", from: "observations t JOIN entities e ON e.id = t.entity_id", defaultSort: "id", tie: "t.id",
    cols: [
      n("id", "t.id"), s("entity", "e.name"), long("memory", "t.content"), s("felt", "t.emotion"), s("weight", "t.weight"),
      s("certainty", "t.certainty"), s("known_as", "t.known_as"), t("added", "t.added_at"),
      s("state", obsStateSql("t"), false),
      n("superseded_by", "t.superseded_by"), n("supersedes", "t.supersedes"), t("archived", "t.archived_at"),
      n("versions", "(SELECT count(*) FROM observation_versions v WHERE v.observation_id = t.id)", false),
    ],
    states: OBS_STATES, search: ["t.content", "e.name", "t.emotion"],
  },
  {
    table: "relations", group: "memory", label: "relations", from: "relations t", defaultSort: "id", tie: "t.id",
    cols: [n("id", "t.id"), s("from", "t.from_entity"), s("to", "t.to_entity"), s("type", "t.relation_type"), s("known_as", "t.known_as"), t("created", "t.created_at")],
    search: ["t.from_entity", "t.to_entity", "t.relation_type"],
  },
  {
    table: "journals", group: "memory", label: "journals", from: "journals t", defaultSort: "id", tie: "t.id",
    cols: [n("id", "t.id"), s("date", "t.entry_date"), long("entry", "t.content"), s("felt", "t.emotion"), s("type", "t.journal_type"), s("known_as", "t.known_as"), t("created", "t.created_at")],
    search: ["t.content"],
  },
  {
    table: "threads", group: "memory", label: "threads", from: "threads t", defaultSort: "created", tie: "t.id",
    cols: [
      s("id", "t.id"), s("kind", "t.thread_type"), s("title", "t.title"), long("thread", "t.content"), s("priority", "t.priority"), s("status", "t.status"),
      t("created", "t.created_at"), t("updated", "t.updated_at"), t("resolved", "t.resolved_at"), s("waiting_on", "t.waiting_on"), s("resurface", "t.resurface_at::text"),
    ],
    states: STATUS("active", "resolved"), search: ["t.content", "t.title"],
  },
  {
    table: "events", group: "memory", label: "episodes", from: "events t", defaultSort: "id", tie: "t.id",
    cols: [n("id", "t.id"), s("title", "t.title"), s("kind", "t.kind"), long("gist", "t.gist"), t("happened", "t.happened_at"), s("weight", "t.weight"), t("recorded", "t.recorded_at"), s("known_as", "t.known_as"), t("archived", "t.archived_at")],
    states: ARCHIVE_STATES, search: ["t.title", "t.gist"],
  },
  {
    table: "memory_links", group: "memory", label: "memory links", from: "memory_links t", defaultSort: "id", tie: "t.id",
    cols: [
      n("id", "t.id"), s("from_table", "t.from_table"), s("from_id", "t.from_id"), s("to_table", "t.to_table"), s("to_id", "t.to_id"),
      s("family", "t.family"), s("kind", "t.kind"), s("status", "t.status"), s("written_by", "t.written_by"), n("strength", "t.strength"), b("shadow", "t.shadow"), t("created", "t.created_at"),
    ],
    states: STATUS("proposed", "confirmed", "declined", "retracted"),
  },
  {
    table: "identity", group: "self", label: "spine", from: "identity t", defaultSort: "id", tie: "t.id",
    cols: [n("id", "t.id"), s("section", "t.section"), long("line", "t.content"), n("weight", "t.weight"), s("kind", "t.kind"), s("known_as", "t.known_as"), t("since", "t.timestamp"), t("archived", "t.archived_at")],
    states: ARCHIVE_STATES, search: ["t.content", "t.section"],
  },
  {
    table: "compass", group: "self", label: "compass", from: "compass t", defaultSort: "id", tie: "t.id",
    cols: [n("id", "t.id"), s("kind", "t.kind"), long("content", "t.content"), n("weight", "t.weight"), n("asserted", "t.asserted_count"), t("last_asserted", "t.last_asserted_at"), t("created", "t.created_at")],
    search: ["t.content"],
  },
  {
    table: "lessons", group: "self", label: "lessons", from: "lessons t", defaultSort: "id", tie: "t.id",
    cols: [
      n("id", "t.id"), long("lesson", "t.text"), s("goal", "t.goal"), s("task_kind", "t.task_kind"), s("failure_mode", "t.failure_mode"),
      n("strength", "t.strength"), n("uses", "t.uses"), n("shown", "t.shown_count"), n("wrong", "t.wrong_count"), s("status", "t.status"), t("last_used", "t.last_used_at"), t("created", "t.created_at"),
    ],
    states: STATUS("kept", "retired"), search: ["t.text"],
  },
  {
    table: "predictions", group: "self", label: "predictions", from: "predictions t", defaultSort: "id", tie: "t.id",
    cols: [n("id", "t.id"), long("claim", "t.claim"), s("expect_by", "t.expect_by::text"), t("made", "t.made_at"), s("status", "t.status"), t("resolved", "t.resolved_at"), long("resolution", "t.resolution"), long("lesson", "t.lesson")],
    states: STATUS("open", "held", "failed", "withdrawn", "contested"), search: ["t.claim"],
  },
  {
    table: "relational_state", group: "feeling", label: "feelings toward", from: "relational_state t", defaultSort: "id", tie: "t.id",
    cols: [n("id", "t.id"), s("person", "t.person"), s("feeling", "t.feeling"), s("intensity", "t.intensity"), t("at", "t.timestamp"), t("retracted", "t.retracted_at")],
    states: { live: "t.retracted_at IS NULL", retracted: "t.retracted_at IS NOT NULL" }, search: ["t.person", "t.feeling"],
  },
  {
    table: "mood_log", group: "feeling", label: "mood", from: "mood_log t", defaultSort: "id", tie: "t.id",
    cols: [n("id", "t.id"), t("at", "t.logged_at"), s("dominant", "t.dominant"), n("valence", "t.valence"), n("arousal", "t.arousal"), n("signals", "t.signals"), n("coverage", "t.coverage")],
  },
  {
    table: "affect", group: "feeling", label: "affect", from: "affect t", defaultSort: "id", tie: "t.id",
    cols: [n("id", "t.id"), s("words", "t.words"), s("intensity", "t.intensity"), n("valence", "t.valence"), n("arousal", "t.arousal"), s("organ", "t.organ"), t("felt", "t.felt_at"), t("recorded", "t.recorded_at"), s("known_as", "t.known_as"), t("retracted", "t.retracted_at")],
    states: { live: "t.retracted_at IS NULL", retracted: "t.retracted_at IS NOT NULL" }, search: ["t.words"],
  },
  {
    table: "dreams", group: "feeling", label: "dreams", from: "dreams t", defaultSort: "id", tie: "t.id",
    cols: [n("id", "t.id"), s("date", "t.dream_date"), long("dream", "t.content"), s("seed", "t.emotional_seed"), n("recurrence", "t.recurrence_count"), t("created", "t.created_at")],
    search: ["t.content"],
  },
  {
    table: "drives", group: "feeling", label: "drives", from: "drives t", defaultSort: "drive", tie: "t.drive",
    cols: [s("drive", "t.drive"), s("name", "t.display_name"), n("baseline", "t.baseline"), n("floor", "t.floor"), n("ceiling", "t.ceiling"), n("half_life_hours", "t.half_life_hours"), b("enabled", "t.enabled"), t("updated", "t.updated_at")],
    states: { enabled: "t.enabled", disabled: "NOT t.enabled" },
  },
  {
    table: "night_log", group: "night", label: "night passes", from: "night_log t", defaultSort: "id", tie: "t.id",
    cols: [n("id", "t.id"), t("tick", "t.tick_at"), b("night", "t.night"), s("pass", "t.pass"), b("ok", "t.ok"), n("ms", "t.ms"), n("n", "t.n"), n("ref_id", "t.ref_id")],
    states: { ok: "t.ok", failed: "NOT t.ok" }, search: ["t.pass"],
  },
  {
    table: "daemon_proposals", group: "night", label: "offers", from: "daemon_proposals t", defaultSort: "id", tie: "t.id",
    cols: [n("id", "t.id"), s("kind", "t.proposal_type"), long("reason", "t.reason"), n("confidence", "t.confidence"), s("status", "t.status"), t("proposed", "t.proposed_at"), t("resolved", "t.resolved_at")],
    states: { pending: "t.status = 'pending'", answered: "t.status <> 'pending'" },
  },
  {
    table: "tool_log", group: "records", label: "tool calls", from: "tool_log t", defaultSort: "id", tie: "t.id",
    cols: [n("id", "t.id"), t("at", "t.at"), s("tool", "t.tool"), b("ok", "t.ok"), n("ms", "t.duration_ms"), s("err", "t.err"), s("client", "t.client")],
    // A refusal is logged ok = false with err 'refused' (src/mcp/protocol.ts); it is its own state, not a failure.
    states: { ok: "t.ok", failed: "NOT t.ok AND t.err IS DISTINCT FROM 'refused'", refused: "NOT t.ok AND t.err = 'refused'" }, search: ["t.tool", "t.client"],
  },
  {
    table: "landings", group: "records", label: "landings", from: "landings t", defaultSort: "id", tie: "t.id",
    cols: [n("id", "t.id"), t("at", "t.landed_at"), s("model", "t.model"), s("surface", "t.surface")],
  },
  {
    table: "landing_log", group: "records", label: "landing log", from: "landing_log t", defaultSort: "id", tie: "t.id",
    // The text of a landing is in the Landing view; here, only that it happened.
    cols: [n("id", "t.id"), t("at", "t.at"), s("tool", "t.tool"), s("client", "t.client"), n("chars", "t.chars"), s("model", "t.model"), n("landing_id", "t.landing_id")],
  },
  {
    table: "removals", group: "records", label: "removals", from: "removals t", defaultSort: "id", tie: "t.id",
    cols: [n("id", "t.id"), t("at", "t.at"), s("table", "t.table_name"), s("row_id", "t.row_id"), s("actor", "t.actor"), n("rows", "t.n_rows")],
  },
  {
    table: "deep_moves", group: "records", label: "deep moves", from: "deep_moves t", defaultSort: "id", tie: "t.id",
    cols: [n("id", "t.id"), t("at", "t.at"), n("observation_id", "t.observation_id"), s("move", "t.move"), s("by", "t.by"), s("rule", "t.rule"), s("reason", "t.reason")],
    states: {
      to_deep: "t.move = 'to_deep'", rescued: "t.move = 'rescued'", kept: "t.move = 'kept'", unkept: "t.move = 'unkept'",
      // What is let go now: each memory once, by the move that let it go, when that is its newest move into or out of the deep
      // and it is still there (memory/unlinked.ts observationNotLetGo says the same). A memory let go, rescued and let go again
      // is one row; one let go and then rescued, or faded since by the house's rule, is none (round 2, fix 19).
      let_go: `t.move = 'to_deep' AND t.rule = 'let_go'
        AND EXISTS (SELECT 1 FROM observations lo WHERE lo.id = t.observation_id AND lo.archived_at IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM deep_moves ln WHERE ln.observation_id = t.observation_id AND ln.move IN ('to_deep', 'rescued')
                          AND (ln.at > t.at OR (ln.at = t.at AND ln.id > t.id)))`,
    },
  },
];

const BY_TABLE = new Map(TABLES.map((d) => [d.table, d]));

/** The columns a table may show, for a program that wants to know before it asks. */
export function columnsOf(table: string): string[] | null {
  return BY_TABLE.get(table)?.cols.map((c) => c.key) ?? null;
}

function selectSql(c: Col): string {
  return `${c.long ? `left(${c.sql}, ${LONG_TEXT})` : c.sql} AS "${c.key}"`;
}

function shaped(def: TableDef, row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const c of def.cols) {
    const v = row[c.key];
    out[c.key] = v === null || v === undefined ? null : c.type === "n" ? num(v) : v;
  }
  return out;
}

/** Cut a `q` to something a LIKE can take literally. */
function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

export async function recordsView(ctx: ScreenCtx): Promise<Record<string, unknown>> {
  const db = dbOf(ctx.env);
  const name = ctx.url.searchParams.get("table");

  if (name === null || name === "") {
    const [counts, size] = await Promise.all([
      Promise.all(TABLES.map((d) => db.one<{ c: string }>(`SELECT count(*) AS c FROM ${d.table}`))),
      db.one<{ name: string; bytes: string }>(`SELECT current_database() AS name, pg_database_size(current_database()) AS bytes`),
    ]);
    return {
      database: { name: size?.name ?? null, bytes: num(size?.bytes) },
      limits: { max_size: MAX_SIZE, default_size: DEFAULT_SIZE, max_offset: MAX_OFFSET },
      tables: TABLES.map((d, i) => ({
        table: d.table, label: d.label, group: d.group, rows: num(counts[i]?.c),
        states: d.states ? ["all", ...Object.keys(d.states)] : ["all"],
        columns: d.cols.map((c) => c.key),
      })),
    };
  }

  const def = BY_TABLE.get(name);
  if (!def) throw new ScreenError(400, "That is not a table this view shows. Ask for the list of tables (no table parameter) to see them.");

  const size = intParam(ctx.url, "size", DEFAULT_SIZE, 1, MAX_SIZE);
  const page = intParam(ctx.url, "page", 1, 1, MAX_OFFSET);
  if ((page - 1) * size > MAX_OFFSET) throw new ScreenError(400, `page is too far in: this view reaches no further than row ${MAX_OFFSET.toLocaleString("en-GB")}.`);

  const sortKey = ctx.url.searchParams.get("sort") || def.defaultSort;
  const sortCol = def.cols.find((c) => c.key === sortKey && c.sort);
  if (!sortCol) {
    throw new ScreenError(400, `sort must be one of ${def.cols.filter((c) => c.sort).map((c) => c.key).join(", ")}.`);
  }
  const dirRaw = ctx.url.searchParams.get("dir") || "desc";
  if (dirRaw !== "asc" && dirRaw !== "desc") throw new ScreenError(400, "dir must be asc or desc.");
  const dir = dirRaw === "asc" ? "ASC" : "DESC";

  const stateRaw = ctx.url.searchParams.get("state") || "all";
  const states = def.states ?? {};
  if (stateRaw !== "all" && !Object.prototype.hasOwnProperty.call(states, stateRaw)) {
    throw new ScreenError(400, `state must be one of ${["all", ...Object.keys(states)].join(", ")}.`);
  }
  const q = (ctx.url.searchParams.get("q") ?? "").trim();
  if (q.length > MAX_QUERY) throw new ScreenError(400, `q must be at most ${MAX_QUERY} characters.`);
  if (q && !def.search) throw new ScreenError(400, "This table cannot be searched; page through it, or filter by state.");

  // Every value from the request goes in by placeholder; the rest of the statement is this file's text.
  const values: unknown[] = [];
  const where: string[] = [];
  if (stateRaw !== "all") where.push(`(${states[stateRaw]})`);
  if (q) {
    const pattern = param(values, likePattern(q));
    where.push(`(${def.search!.map((expr) => `${expr} ILIKE ${pattern}`).join(" OR ")})`);
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const sortExpr = typeof sortCol.sort === "string" ? sortCol.sort : sortCol.sql;

  const countRow = await db.one<{ c: string }>(`SELECT count(*) AS c FROM ${def.from} ${whereSql}`, values);
  const total = num(countRow?.c);
  const limit = param(values, size);
  const offset = param(values, (page - 1) * size);
  const rows = await db.many(
    `SELECT ${def.cols.map(selectSql).join(", ")} FROM ${def.from} ${whereSql}
     ORDER BY ${sortExpr} ${dir} NULLS LAST, ${def.tie} ${dir} LIMIT ${limit} OFFSET ${offset}`,
    values,
  );

  return {
    table: def.table, label: def.label, group: def.group,
    columns: def.cols.map((c) => ({ key: c.key, type: c.type === "n" ? "number" : c.type === "t" ? "time" : c.type === "b" ? "boolean" : "text", sortable: Boolean(c.sort), ...(c.long ? { long: true } : null) })),
    states: ["all", ...Object.keys(states)],
    state: stateRaw, sort: sortKey, dir: dirRaw, q: q || null,
    page, size, total, pages: Math.max(1, Math.ceil(total / size)),
    long_text_cut_at: LONG_TEXT,
    rows: rows.map((r) => shaped(def, r)),
  };
}
