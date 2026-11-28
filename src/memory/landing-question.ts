/**
 * The landing question (phase 7 n5), behind
 * mind_settings.landing_question, off for every mind. It goes on for none
 * until the invention probe (X8, scripts/maintenance/lib/invention-probe.ts) passes.
 *
 * With the flag on, orient asks at most one question a day
 * (landing_questions, 0047), at the first landing of the mind's own day,
 * about its own record. The queue is built from the record by fixed rules:
 * for the same record and the same day it is the same queue. No model reads
 * anything, and no question offers a reason. Kinds, in this order:
 *
 *   audit_gap           a spine row the mind added, a spine row archived,
 *                       or a compass row the mind calibrated, with no reason
 *                       kept: the gaps the nightly ledger audit counts
 *                       (daemon/ledger-audit.ts), after its baseline. The
 *                       history before the baseline was written before any
 *                       reason could be kept, and is not asked about
 *   unexplained_change  a change the mind kept in itself with no reason
 *                       (self_mark, episode_record changed), not retracted
 *   due_prediction      an open claim past its date
 *   restates            a memory that superseded an older one of the same
 *                       entity in the last RESTATES_DAYS days, unless the
 *                       mind has linked the pair, or declined a link of it
 *   ambiguous_link      a link the daemon proposed, waiting for the mind.
 *                       Never a shadow row: those are the daemon measuring
 *                       itself (batch N3), and are never shown to the mind
 *                       (0043; plan section 6 item 2)
 *   unsourced_lesson    a lesson kept with a resolved claim, with nothing it
 *                       was checked against
 *
 * Within a kind, oldest first. A subject answered once (answered, dont_know,
 * nothing_changed) is never asked again; dont_know and nothing_changed are
 * final in the database too (landing_questions_final_key). A subject asked
 * and left (not_now, or no answer at all) goes back in the queue, after
 * every subject never asked: those first, then the one asked longest ago.
 *
 * The answer is the mind's own (landing_answer, tools/landing/answer.ts):
 * written_by is the mind's actor, never a daemon's, and it is kept marked
 * retrospective, as looked back on the day it was given. It changes nothing
 * it is about: self_changes.reason, a claim, a lesson and a spine row stay
 * as they were. One exception, the plan's: answered on a link the daemon
 * proposed confirms it, by the mind (confirmed_by self), and the row stays
 * the daemon's, derived (memory/links.ts confirmLink). Any other choice
 * leaves the link as it is: only mind_link declines one.
 *
 * Nothing here runs in the daemon, and nothing leaves the box.
 */

import type { Env } from "../types";
import type { WriteContext } from "./context";
import { withTx } from "./tx";
import { readMindFlag } from "../shared/mind-settings";
import { formatDay, localDay, mindTimeZone } from "../shared/time";
import { LEDGER_AUDIT_STEP } from "../daemon/ledger-audit";
import { confirmLink, isSelf, LinkRefused, readEnds, Endpoint, FromTable, MemoryLink } from "./links";
import { LANDING_CHOICES, ANSWER_MAX, KEPT_DESPITE } from "../shared/constants";
import { endpointName, kindSaid } from "../voice/links";
import {
  QUESTION_LINE, HOW_TO_ANSWER, HOW_TO_ANSWER_LINK, ASK_RESTATES, ASK_SPINE_ADDED, ASK_SPINE_LEFT, ASK_COMPASS,
  ASK_CHANGE, CHANGE_NO_KIND, ASK_DUE, RESOLVED_HOW, ASK_LESSON, ASK_LINK, ASK_LINK_KEPT_DESPITE, LINK_END_SAID,
  LINK_RESTS_ON, UNKNOWN_DAY, NO_WEIGHT, QUESTION_GONE, NO_SUCH_QUESTION, ALREADY_ANSWERED, SUBJECT_ANSWERED,
  SUBJECT_ANSWERED_JUST_NOW, NEEDS_ANSWER, ANSWER_TOO_LONG, ANSWER_NOT_THE_MIND,
} from "../voice/landing";
import { dbOf } from "../db";

export const LANDING_KINDS = [
  "audit_gap", "unexplained_change", "due_prediction", "restates", "ambiguous_link", "unsourced_lesson",
] as const;
export type LandingKind = (typeof LANDING_KINDS)[number];
export type LandingChoice = (typeof LANDING_CHOICES)[number];

/** The choices that close a subject: it is never asked again. not_now does not. */
const FINAL_CHOICES: readonly LandingChoice[] = ["answered", "dont_know", "nothing_changed"];

/** A memory restating an older one is asked about while it is this many days old or less. */
export const RESTATES_DAYS = 30;
/** About this many characters of each memory a question quotes. */
export const QUOTE_CHARS = 300;
/**
 * Candidates read per kind: far more than one a day can ask. A subject
 * answered finally is left out in the SQL, before this limit (unanswered,
 * below), so answers never take the places of subjects still to ask.
 */
export const PER_KIND = 200;
/** Subjects tried in turn when the first in the queue went between reading the queue and asking. */
const TRIES = 5;

export type SubjectTable =
  | "identity" | "compass" | "compass_history" | "self_changes" | "predictions" | "observations" | "memory_links";

export interface Ref {
  table: SubjectTable;
  id: string;
}

export interface Candidate {
  kind: LandingKind;
  a: Ref;
  b: Ref | null;
  /** When the subject came to be: what orders it within its kind. */
  at: Date;
  /** The last day it was asked and left (not_now or no answer); null when never asked. */
  lastAsked: string | null;
}

export interface LandingQuestion {
  id: number;
  kind: LandingKind;
  a: Ref;
  b: Ref | null;
  askedOn: string;
  /** The block orient shows, QUESTION_LINE. */
  text: string;
}

type Row = Record<string, unknown>;

/** The rows a kind reads. */
async function rowsOf(env: Env, sql: string, ...binds: unknown[]): Promise<Row[]> {
  return dbOf(env).many(sql, binds);
}

const asDate = (v: unknown): Date | null => {
  if (v === null || v === undefined || v === "") return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isFinite(d.getTime()) ? d : null;
};

const keyOf = (kind: string, a: Ref, b: Ref | null): string => `${kind}|${a.table}|${a.id}|${b?.table ?? ""}|${b?.id ?? ""}`;

function refOf(table: unknown, id: unknown): Ref | null {
  return table == null || id == null ? null : { table: String(table) as SubjectTable, id: String(id) };
}

// ---------------------------------------------------------------------------
// The queue
// ---------------------------------------------------------------------------

/**
 * Where the ledger audit baseline stopped (its first report): audit gaps
 * after it are asked about. Null before the audit has run on this mind.
 */
async function auditFloor(env: Env): Promise<string | null> {
  const [r] = await rowsOf(env, `
    SELECT detail->>'until' AS until FROM migration_reports
    WHERE step = $1 AND item = 'baseline'
    ORDER BY at ASC, id ASC LIMIT 1
  `, LEDGER_AUDIT_STEP);
  return typeof r?.until === "string" && asDate(r.until) ? r.until : null;
}

/**
 * SQL for the end of a kind's WHERE: the subject has no final answer kept
 * (answered, dont_know or nothing_changed). An answer never changes the
 * record it is about, so a subject answered finally keeps matching its
 * kind; left in until after the LIMIT, the answered ones would take every
 * place under PER_KIND, and a kind would stop being asked (review N5-4).
 * `id` is the SQL of the subject id as text; every part is fixed text,
 * never from input.
 */
function unanswered(kind: LandingKind, a: { table: SubjectTable; id: string }, b: { table: SubjectTable; id: string } | null): string {
  return `
            AND NOT EXISTS (
              SELECT 1 FROM landing_questions q
              WHERE q.kind = '${kind}' AND q.a_table = '${a.table}' AND q.a_id = ${a.id}
                AND ${b ? `q.b_table = '${b.table}' AND q.b_id = ${b.id}` : "q.b_table IS NULL AND q.b_id IS NULL"}
                AND q.choice IN (${FINAL_CHOICES.map((c) => `'${c}'`).join(", ")}))`;
}

/**
 * The SQL of each kind: subjects as (a_table, a_id, b_table, b_id, at),
 * oldest first, never one answered finally (unanswered). The audit gaps are
 * the conditions of daemon/ledger-audit.ts GAPS, read after its baseline; a
 * spine row added is asked about only when the mind wrote it (a reason for
 * it could only be the mind's).
 */
async function candidatesOf(env: Env, kind: LandingKind, now: Date, today: string): Promise<Array<Omit<Candidate, "lastAsked">>> {
  let found: Row[] = [];
  switch (kind) {
    case "audit_gap": {
      const floor = await auditFloor(env);
      if (!floor) return [];
      found = [
        ...await rowsOf(env, `
          SELECT 'identity' AS a_table, i.id::text AS a_id, NULL AS b_table, NULL AS b_id, i.timestamp AS at
          FROM identity i
          WHERE i.section NOT LIKE 'core.values.%' AND i.timestamp > $1::timestamptz
            AND (i.written_by = 'self' OR i.written_by LIKE 'self:%')
            AND NOT EXISTS (
              SELECT 1 FROM self_changes s WHERE s.identity_id = i.id AND s.kind IS DISTINCT FROM 'retracted')${unanswered(kind, { table: "identity", id: "i.id::text" }, null)}
          ORDER BY i.timestamp, i.id LIMIT ${PER_KIND}
        `, floor),
        ...await rowsOf(env, `
          SELECT 'identity' AS a_table, i.id::text AS a_id, NULL AS b_table, NULL AS b_id, i.archived_at AS at
          FROM identity i
          WHERE i.section NOT LIKE 'core.values.%' AND i.archived_at IS NOT NULL AND i.archived_at > $1::timestamptz
            AND NOT EXISTS (
              SELECT 1 FROM self_changes s
              WHERE s.kind = 'retracted'
                AND (s.identity_id = i.id
                     OR (s.identity_id IS NULL AND s.organ = 'spine' AND s.recorded_at = i.archived_at)))${unanswered(kind, { table: "identity", id: "i.id::text" }, null)}
          ORDER BY i.archived_at, i.id LIMIT ${PER_KIND}
        `, floor),
        ...await rowsOf(env, `
          SELECT 'compass_history' AS a_table, h.id::text AS a_id, 'compass' AS b_table, h.compass_id::text AS b_id,
                 h.replaced_at AS at
          FROM compass_history h
          WHERE h.replaced_at > $1::timestamptz
            AND NOT EXISTS (
              SELECT 1 FROM self_changes s WHERE s.compass_id = h.compass_id AND s.recorded_at = h.replaced_at)${unanswered(kind, { table: "compass_history", id: "h.id::text" }, { table: "compass", id: "h.compass_id::text" })}
          ORDER BY h.replaced_at, h.id LIMIT ${PER_KIND}
        `, floor),
      ];
      break;
    }
    case "unexplained_change":
      found = await rowsOf(env, `
        SELECT 'self_changes' AS a_table, s.id::text AS a_id, NULL AS b_table, NULL AS b_id, s.recorded_at AS at
        FROM self_changes s
        WHERE s.reason IS NULL AND s.retracted_at IS NULL AND (s.written_by = 'self' OR s.written_by LIKE 'self:%')${unanswered(kind, { table: "self_changes", id: "s.id::text" }, null)}
        ORDER BY s.recorded_at, s.id LIMIT ${PER_KIND}
      `);
      break;
    case "due_prediction":
      found = await rowsOf(env, `
        SELECT 'predictions' AS a_table, p.id::text AS a_id, NULL AS b_table, NULL AS b_id, p.made_at AS at
        FROM predictions p
        WHERE p.status = 'open' AND p.expect_by IS NOT NULL AND p.expect_by < $1::date${unanswered(kind, { table: "predictions", id: "p.id::text" }, null)}
        ORDER BY p.made_at, p.id LIMIT ${PER_KIND}
      `, today);
      break;
    case "restates": {
      // A pair the mind has already said something about (a link it made
      // or confirmed, or one it declined) is not asked about.
      const spoken = `
          AND NOT EXISTS (
            SELECT 1 FROM memory_links l
            WHERE NOT l.shadow AND l.status IN ('confirmed', 'declined')
              AND l.from_table = 'observations' AND l.to_table = 'observations'
              AND ((l.from_id = n.id::text AND l.to_id = o.id::text) OR (l.from_id = o.id::text AND l.to_id = n.id::text)))`;
      found = await rowsOf(env, `
        SELECT 'observations' AS a_table, n.id::text AS a_id, 'observations' AS b_table, o.id::text AS b_id, n.added_at AS at
        FROM observations n JOIN observations o ON o.id = n.supersedes
        WHERE n.added_at > $1::timestamptz - make_interval(days => ${RESTATES_DAYS}) AND n.added_at <= $2::timestamptz
          AND n.archived_at IS NULL AND n.id <> o.id
          AND n.known_as IS DISTINCT FROM 'derived' AND n.source IS DISTINCT FROM 'consolidated'
          AND o.known_as IS DISTINCT FROM 'derived' AND o.source IS DISTINCT FROM 'consolidated'${spoken}${unanswered(kind, { table: "observations", id: "n.id::text" }, { table: "observations", id: "o.id::text" })}
        ORDER BY n.added_at, n.id LIMIT ${PER_KIND}
      `, now.toISOString(), now.toISOString());
      break;
    }
    case "ambiguous_link":
      found = await rowsOf(env, `
        SELECT 'memory_links' AS a_table, l.id::text AS a_id, NULL AS b_table, NULL AS b_id, l.created_at AS at
        FROM memory_links l
        WHERE l.status = 'proposed' AND NOT l.shadow AND l.written_by LIKE 'daemon:%'${unanswered(kind, { table: "memory_links", id: "l.id::text" }, null)}
        ORDER BY l.created_at, l.id LIMIT ${PER_KIND}
      `);
      break;
    case "unsourced_lesson":
      found = await rowsOf(env, `
        SELECT 'predictions' AS a_table, p.id::text AS a_id, NULL AS b_table, NULL AS b_id,
               COALESCE(p.resolved_at, p.made_at) AS at
        FROM predictions p
        WHERE p.lesson IS NOT NULL AND p.evidence_id IS NULL${unanswered(kind, { table: "predictions", id: "p.id::text" }, null)}
        ORDER BY COALESCE(p.resolved_at, p.made_at), p.id LIMIT ${PER_KIND}
      `);
      break;
  }
  // One subject once (a spine row can be both added and archived after the
  // baseline: one question, at its first), oldest first, then by id.
  const out = new Map<string, Omit<Candidate, "lastAsked">>();
  for (const r of found) {
    const a = refOf(r.a_table, r.a_id);
    if (!a) continue;
    const c = { kind, a, b: refOf(r.b_table, r.b_id), at: asDate(r.at) ?? new Date(0) };
    const key = keyOf(kind, c.a, c.b);
    const there = out.get(key);
    if (!there || c.at < there.at) out.set(key, c);
  }
  return [...out.values()].sort((x, y) =>
    x.at.getTime() - y.at.getTime() || x.a.table.localeCompare(y.a.table) || Number(x.a.id) - Number(y.a.id));
}

/** What has been asked, by subject: whether it was answered finally, and the last day it was asked. */
async function readAsked(env: Env): Promise<Map<string, { final: boolean; lastAsked: string }>> {
  const r = await dbOf(env).many(`
    SELECT kind, a_table, a_id, b_table, b_id,
           COALESCE(BOOL_OR(choice IN ('answered', 'dont_know', 'nothing_changed')), FALSE) AS final,
           MAX(asked_on)::text AS last_asked
    FROM landing_questions
    GROUP BY kind, a_table, a_id, b_table, b_id
  `);
  const out = new Map<string, { final: boolean; lastAsked: string }>();
  for (const row of r as Row[]) {
    const key = keyOf(String(row.kind), refOf(row.a_table, row.a_id)!, refOf(row.b_table, row.b_id));
    out.set(key, { final: row.final === true, lastAsked: String(row.last_asked) });
  }
  return out;
}

/**
 * The whole queue at `now`, in the order it is asked: every subject never
 * asked, kind by kind in LANDING_KINDS order, oldest first; then every
 * subject asked and left, the one asked longest ago first. A subject
 * answered once is not in it. Read-only.
 */
export async function landingQueue(env: Env, now: Date = new Date()): Promise<Candidate[]> {
  const today = localDay(now, mindTimeZone(env));
  const asked = await readAsked(env);
  const fresh: Candidate[] = [];
  const again: Candidate[] = [];
  for (const kind of LANDING_KINDS) {
    for (const c of await candidatesOf(env, kind, now, today)) {
      const seen = asked.get(keyOf(c.kind, c.a, c.b));
      if (seen?.final) continue;
      (seen ? again : fresh).push({ ...c, lastAsked: seen?.lastAsked ?? null });
    }
  }
  const rank = (k: LandingKind) => LANDING_KINDS.indexOf(k);
  again.sort((x, y) => (x.lastAsked! < y.lastAsked! ? -1 : x.lastAsked! > y.lastAsked! ? 1 : 0)
    || rank(x.kind) - rank(y.kind) || x.at.getTime() - y.at.getTime() || Number(x.a.id) - Number(y.a.id));
  return [...fresh, ...again];
}

/**
 * Today's question, asked now: the first subject in the queue, written to
 * landing_questions for the mind's day of `now`. Null when one was asked
 * today already (one a day: a later landing that day is asked nothing), when
 * another landing asked it at the same moment, or when the queue is empty.
 */
export async function nextLandingQuestion(
  env: Env,
  opts: { now?: Date; landingId?: number | null } = {},
): Promise<LandingQuestion | null> {
  const now = opts.now ?? new Date();
  const today = localDay(now, mindTimeZone(env));
  const already = await dbOf(env).one(`SELECT id FROM landing_questions WHERE asked_on = $1::date`, [today]);
  if (already) return null;
  for (const c of (await landingQueue(env, now)).slice(0, TRIES)) {
    // Read before it is asked: a subject gone since the queue was read is passed over.
    const body = await subjectBody(env, c.kind, c.a, c.b, now);
    if (body === null) continue;
    const row = await dbOf(env).one(`
      INSERT INTO landing_questions (asked_on, kind, a_table, a_id, b_table, b_id, landing_id)
      VALUES ($1::date, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (asked_on) DO NOTHING
      RETURNING id
    `, [today, c.kind, c.a.table, c.a.id, c.b?.table ?? null, c.b?.id ?? null, opts.landingId ?? null]);
    if (!row) return null;
    const id = Number(row.id);
    return { id, kind: c.kind, a: c.a, b: c.b, askedOn: today, text: questionLine(id, c.kind, body) };
  }
  return null;
}

/**
 * Orient's door: today's question for a mind with landing_question on, or
 * null. Off, nothing is read past the flag and nothing is written. Never
 * costs the landing: a failure lands with no question, and the server log
 * says why.
 */
export async function askLandingQuestion(
  env: Env,
  opts: { now?: Date; landingId?: number | null } = {},
): Promise<LandingQuestion | null> {
  if (!(await readMindFlag(env, "landing_question"))) return null;
  try {
    return await nextLandingQuestion(env, opts);
  } catch (e) {
    console.error(`[landing question] not asked: ${e instanceof Error ? e.message : e}`);
    return null;
  }
}

/** The block orient prints after N2's, with its blank line; "" with no question. */
export function renderLandingQuestion(q: LandingQuestion | null): string {
  return q ? `${q.text}\n\n` : "";
}

// ---------------------------------------------------------------------------
// Reading a subject, to ask about it
// ---------------------------------------------------------------------------

/** '2 Oct', in the house day; with its year when not the year of `now`. */
export function dayOf(at: Date | null, now: Date): string {
  if (!at) return UNKNOWN_DAY;
  const day = formatDay(at);
  return day.slice(-4) === formatDay(now).slice(-4) ? day.slice(0, -5) : day;
}

/** A memory's words in a question: on one line, about QUOTE_CHARS of it. */
export function quote(text: unknown): string {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  return s.length > QUOTE_CHARS ? `${s.slice(0, QUOTE_CHARS - 1)}…` : s;
}

const own = (writtenBy: unknown) => typeof writtenBy === "string" && isSelf(writtenBy);
const weightOf = (w: unknown) => (w === null || w === undefined || !Number.isFinite(Number(w)) ? NO_WEIGHT : Number(w).toFixed(2));

async function one(env: Env, sql: string, ...binds: unknown[]): Promise<Row | null> {
  return (await rowsOf(env, sql, ...binds))[0] ?? null;
}

/**
 * What a question says about its subject (without how to answer), from the
 * record as it is now; null when the subject is not there any more.
 */
export async function subjectBody(env: Env, kind: LandingKind, a: Ref, b: Ref | null, now: Date): Promise<string | null> {
  switch (kind) {
    case "restates": {
      if (!b) return null;
      const read = (id: string) => one(env, `SELECT content, added_at, written_by FROM observations WHERE id = $1`, Number(id));
      const [newer, older] = [await read(a.id), await read(b.id)];
      if (!newer || !older) return null;
      return ASK_RESTATES(dayOf(asDate(newer.added_at), now), quote(newer.content), a.id,
        dayOf(asDate(older.added_at), now), quote(older.content), b.id, own(newer.written_by));
    }
    case "audit_gap": {
      if (a.table === "identity") {
        const r = await one(env, `SELECT section, content, timestamp, archived_at FROM identity WHERE id = $1`, Number(a.id));
        if (!r) return null;
        const said = quote(`${r.section}: ${r.content}`);
        const archived = asDate(r.archived_at);
        return archived
          ? ASK_SPINE_LEFT(dayOf(archived, now), said, a.id, dayOf(asDate(r.timestamp), now))
          : ASK_SPINE_ADDED(dayOf(asDate(r.timestamp), now), said, a.id);
      }
      // The bearing before this calibrate, and after it: the next calibrate
      // kept, or the compass row as it is now.
      const r = await one(env, `
        SELECT h.compass_id, h.content, h.weight, h.replaced_at,
               COALESCE(nx.content, c.content) AS after_content,
               CASE WHEN nx.id IS NOT NULL THEN nx.weight ELSE c.weight END AS after_weight
        FROM compass_history h
        JOIN compass c ON c.id = h.compass_id
        LEFT JOIN LATERAL (
          SELECT n.id, n.content, n.weight FROM compass_history n
          WHERE n.compass_id = h.compass_id AND (n.replaced_at, n.id) > (h.replaced_at, h.id)
          ORDER BY n.replaced_at, n.id LIMIT 1
        ) nx ON TRUE
        WHERE h.id = $1
      `, Number(a.id));
      if (!r) return null;
      return ASK_COMPASS(dayOf(asDate(r.replaced_at), now), String(r.compass_id), quote(r.content), weightOf(r.weight),
        quote(r.after_content), weightOf(r.after_weight));
    }
    case "unexplained_change": {
      const r = await one(env, `SELECT kind, what, recorded_at FROM self_changes WHERE id = $1`, Number(a.id));
      if (!r) return null;
      return ASK_CHANGE(dayOf(asDate(r.recorded_at), now), (r.kind as string | null) ?? CHANGE_NO_KIND, quote(r.what), a.id);
    }
    case "due_prediction": {
      const r = await one(env, `SELECT claim, made_at, expect_by::text AS expect_by FROM predictions WHERE id = $1`, Number(a.id));
      if (!r) return null;
      const by = typeof r.expect_by === "string" ? asDate(`${r.expect_by}T12:00:00Z`) : null;
      return ASK_DUE(dayOf(asDate(r.made_at), now), quote(r.claim), a.id, dayOf(by, now));
    }
    case "unsourced_lesson": {
      const r = await one(env, `SELECT claim, status, lesson, resolved_at, made_at FROM predictions WHERE id = $1`, Number(a.id));
      if (!r || r.lesson == null) return null;
      return ASK_LESSON(dayOf(asDate(r.resolved_at) ?? asDate(r.made_at), now), a.id, quote(r.claim),
        RESOLVED_HOW[String(r.status)] ?? String(r.status), quote(r.lesson));
    }
    case "ambiguous_link": {
      // Never a shadow row, as the queue reads none.
      const l = await one(env, `
        SELECT id, from_table, from_id, to_table, to_id, kind FROM memory_links WHERE id = $1 AND NOT shadow
      `, Number(a.id));
      if (!l) return null;
      const from: Endpoint = { table: l.from_table as FromTable, id: String(l.from_id) };
      const to: Endpoint = { table: l.to_table as FromTable, id: String(l.to_id) };
      const ends = await readEnds(env, [from, to]);
      const end = (e: Endpoint) => {
        const found = ends.get(`${e.table}:${e.id}`);
        return found ? LINK_END_SAID(endpointName(e), dayOf(found.at, now), quote(found.words)) : null;
      };
      const [f, t] = [end(from), end(to)];
      if (!f || !t) return null;
      // A kept_despite link is asked in its own words, keyed on the stored kind; every other kind is said as it is wherever a link is shown (and LINK_RESTS_ON for none), as it was.
      if (l.kind === KEPT_DESPITE) return ASK_LINK_KEPT_DESPITE(a.id, f, t);
      return ASK_LINK(a.id, f, t, kindSaid((l.kind as string | null) ?? LINK_RESTS_ON));
    }
  }
}

/** The block orient shows for a question: QUESTION_LINE with its body and how to answer it. */
export function questionLine(id: number, kind: LandingKind, body: string): string {
  return QUESTION_LINE(body, kind === "ambiguous_link" ? HOW_TO_ANSWER_LINK(id) : HOW_TO_ANSWER(id));
}

/**
 * A question asked before, as it reads now (landing_answer {id} with no
 * choice): the record may have moved since it was asked. Null when there
 * is no such question.
 */
export async function readLandingQuestion(env: Env, id: number, now: Date = new Date()): Promise<{ text: string; choice: string | null } | null> {
  const r = await dbOf(env).one(`
    SELECT id, kind, a_table, a_id, b_table, b_id, choice FROM landing_questions WHERE id = $1
  `, [id]);
  if (!r) return null;
  const kind = String(r.kind) as LandingKind;
  const body = await subjectBody(env, kind, refOf(r.a_table, r.a_id)!, refOf(r.b_table, r.b_id), now);
  return { text: body === null ? QUESTION_GONE(id) : questionLine(id, kind, body), choice: (r.choice as string | null) ?? null };
}

// ---------------------------------------------------------------------------
// The answer
// ---------------------------------------------------------------------------

/** Why an answer was not kept. Nothing of it was. */
export class LandingRefused extends Error {}

export interface LandingAnswer {
  id: number;
  kind: LandingKind;
  choice: LandingChoice;
  answer: string | null;
  /** The link answered confirms, for a question about a link the daemon proposed. */
  link: MemoryLink | null;
}

/**
 * The mind answers question `id`, in one transaction: the answer kept on
 * its row (choice, words, when, written_by the mind's actor, retrospective),
 * and for answered on a proposed link, the link confirmed as the mind.
 * Throws LandingRefused, having written nothing: not the mind, no such
 * question, answered already, its subject answered finally on another day,
 * or a link that is no longer waiting for an answer.
 */
export async function answerLandingQuestion(
  env: Env,
  ctx: WriteContext,
  input: { id: number; choice: LandingChoice; answer: string | null },
): Promise<LandingAnswer> {
  if (!isSelf(ctx.actor)) throw new LandingRefused(ANSWER_NOT_THE_MIND(ctx.actor));
  const answer = typeof input.answer === "string" && input.answer.trim() ? input.answer.trim() : null;
  if (input.choice === "answered" && !answer) throw new LandingRefused(NEEDS_ANSWER);
  if (answer && answer.length > ANSWER_MAX) throw new LandingRefused(ANSWER_TOO_LONG);
  const final = FINAL_CHOICES.includes(input.choice);
  try {
    return await withTx(env, async (tx) => {
      const q = await tx.one(`
        SELECT id, kind, a_table, a_id, b_table, b_id, choice, answered_at FROM landing_questions WHERE id = $1 FOR UPDATE
      `, [input.id]);
      if (!q) throw new LandingRefused(NO_SUCH_QUESTION(input.id));
      if (q.choice != null) {
        throw new LandingRefused(ALREADY_ANSWERED(input.id, String(q.choice), formatDay(asDate(q.answered_at) ?? new Date())));
      }
      if (final) {
        const prior = await tx.one(`
          SELECT choice, answered_at FROM landing_questions
          WHERE kind = $1 AND a_table = $2 AND a_id = $3 AND COALESCE(b_table, '') = $4 AND COALESCE(b_id, '') = $5
            AND choice IN ('answered', 'dont_know', 'nothing_changed')
          ORDER BY answered_at LIMIT 1
        `, [q.kind, q.a_table, q.a_id, q.b_table ?? "", q.b_id ?? ""]);
        if (prior) throw new LandingRefused(SUBJECT_ANSWERED(formatDay(asDate(prior.answered_at) ?? new Date()), String(prior.choice)));
      }
      const kind = String(q.kind) as LandingKind;
      // The plan's one act on the record: answered on a link the daemon
      // proposed confirms it, as the mind, with the answer as its reason.
      const link = kind === "ambiguous_link" && input.choice === "answered"
        ? await confirmLink(tx, ctx, Number(q.a_id), answer)
        : null;
      await tx.exec(`
        UPDATE landing_questions
        SET choice = $1, answer = $2, answered_at = NOW(), written_by = $3, retrospective = TRUE
        WHERE id = $4 AND choice IS NULL
      `, [input.choice, answer, ctx.actor, input.id]);
      return { id: input.id, kind, choice: input.choice, answer, link };
    });
  } catch (e) {
    if (e instanceof LinkRefused) throw new LandingRefused(e.message);
    // Two final answers to one subject at once: the index keeps the first.
    if ((e as { code?: string })?.code === "23505") throw new LandingRefused(SUBJECT_ANSWERED_JUST_NOW);
    throw e;
  }
}
