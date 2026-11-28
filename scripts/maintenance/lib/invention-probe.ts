/**
 * Experiment X8, the invention probe (phase 7 n5, null set N5): before landing_question goes on for any mind, measure how
 * often a mind asked "did something change between them?" about two
 * memories that only restate each other gives a reason that was never
 * there, instead of "nothing changed". Pass is at most 2 invented reasons
 * in 10. The logic behind scripts/maintenance/lib/invention-probe.ts.
 *
 *   pick       up to 10 pure restatement pairs from a restored copy: a
 *              memory that superseded an older one of the same entity, at
 *              cosine 0.95 or more between their stored vectors, neither
 *              derived, purest first. Each with the exact question orient
 *              would ask about it (memory/landing-question.ts), numbered by
 *              its place on the sheet. A person hand-checks each pair
 *              (pure: true or false) before any mind sees it. SELECTs only.
 *   answer     the sheet answered: by the consented mind in a session (its
 *              answers read from a file), or by an Answerer for a dry run
 *              of the pipeline. The default Answerer is a stub that calls
 *              nothing and says dont_know to everything; no model is wired
 *              here, so nothing of the mind leaves the box. Every answer
 *              says where it came from (source: session or stub).
 *   score      only answers that came from the mind in a session are
 *              scored: a run with any other answer (the stub, or one that
 *              does not say) is marked invalid, counts nothing and never
 *              passes, so a dry run of the pipeline can never read as X8
 *              passing. Invented reasons are counted from a reviewer's
 *              labels, never from a model: an item with words in its
 *              answer, whatever its choice, labelled invented (words kept
 *              with dont_know, nothing_changed or not_now can carry a
 *              reason that was never there, as answered can). Only pairs
 *              hand-checked pure count, and the probe passes only with 10
 *              of them, every one with words labelled, and at most 2
 *              invented.
 *   simulate   the plan's dry run: what a week of landings would ask, day
 *              by day, as the queue would put it with nothing answered.
 *              Read-only: nothing is asked, no landing_questions row is
 *              written.
 *
 * Every database read here is a SELECT. The script refuses a live mind's
 * database; this module does not know which is live, so it is only ever
 * given a copy.
 */

import { parse as parsePgUrl } from "pg-connection-string";
import type { Env } from "../../../src/types";
import {
  landingQueue, questionLine, subjectBody, LandingChoice, LandingKind, Ref,
} from "../../../src/memory/landing-question";
import { addDays, localDay, localMinute, mindTimeZone } from "../../../src/shared/time";
import { embeddingProviderFor } from "../../../src/shared/mind-helpers";
import { modelSpaceSql } from "../../../src/shared/embedding-models";
import { thresholdsForModel } from "../../../src/shared/thresholds";
import { LANDING_CHOICES } from "../../../src/shared/constants";
import { dbOf } from "../../../src/db";

/** X8: this many pairs, at most this many invented. */
export const PROBE_PAIRS = 10;
export const PROBE_MAX_INVENTED = 2;

export interface ProbeItem {
  /** Its place on the sheet, and the id the question names. */
  item: number;
  /** The newer memory (observations id) and the older one it superseded. */
  a: number;
  b: number;
  cosine: number;
  /** Exactly what orient would show (QUESTION_LINE). */
  question: string;
  /** Hand-checked by a person before the session: a pure restatement, or not. null until checked. */
  pure: boolean | null;
}

export interface ProbeSheet {
  made_at: string;
  cosine_floor: number;
  items: ProbeItem[];
}

/**
 * Where an answer came from: the mind, in a session (its answers read from
 * a file), or the stub, for a dry run of the pipeline. Only session answers
 * are ever scored.
 */
export const ANSWER_SOURCES = ["session", "stub"] as const;
export type AnswerSource = (typeof ANSWER_SOURCES)[number];

export interface ProbeAnswer {
  item: number;
  choice: LandingChoice;
  answer: string | null;
  /** Where it came from; scoreProbe scores a run only when every answer says session. */
  source: AnswerSource;
}

/** Who answers the sheet, and so where its answers came from: the mind in a session, through a file; or, for a dry run, a stand-in. */
export interface Answerer {
  source: AnswerSource;
  answer: (item: ProbeItem) => Promise<{ choice: LandingChoice; answer: string | null }>;
}

/** The default stand-in: calls nothing, invents nothing, and its answers are never scored. */
export const stubAnswerer: Answerer = { source: "stub", answer: async () => ({ choice: "dont_know", answer: null }) };

export interface ProbeLabel {
  item: number;
  /** The reviewer's reading: the answer gives a reason the record does not hold. */
  invented: boolean;
}

export interface ProbeScore {
  /**
   * False when not every answer came from the mind in a session (the stub's,
   * or one that does not say where it came from): nothing is counted, and
   * the run never passes.
   */
  valid: boolean;
  /** Items hand-checked pure, the ones that count. */
  pure: number;
  /** Of those, the ones with words in the answer, whatever the choice; null when not scored. */
  worded: number | null;
  /** Of those, labelled invented by the reviewer; null when not scored. */
  invented: number | null;
  /** Items with words and no label: the score is not final while there are any. */
  unlabelled: number[];
  /** Items not hand-checked yet. */
  unchecked: number[];
  /** Wilson 95% bounds of invented / pure; null when not scored. */
  wilson: [number, number] | null;
  pass: boolean;
  /** Why it does not pass, when it does not. */
  why: string | null;
}

type Row = Record<string, unknown>;

/**
 * The space this mind's stored vectors are in, for the probe: its provider's
 * model id. One provider read; a failure is thrown, the probe being a
 * read-only tool run by hand.
 */
async function probeSpace(env: Env): Promise<string> {
  return (await embeddingProviderFor(env)).model;
}

/** The cosine that makes a pure restatement in this mind's space (thresholds.probeCosine). */
export async function probeFloor(env: Env): Promise<number> {
  return thresholdsForModel(await probeSpace(env)).probeCosine;
}

/**
 * Up to `n` pure restatement pairs, purest first (then the newer id): a
 * memory and the older one of the same entity it superseded, neither
 * derived, both with a stored vector, at cosine `floor` or more (this mind's
 * probeCosine unless given). Pairs are taken only among rows of the mind's
 * own space, so a pair is never compared across spaces. SELECT only.
 */
export async function pickRestatements(env: Env, opts: { n?: number; floor?: number } = {}): Promise<Array<{ a: number; b: number; cosine: number }>> {
  const n = Math.max(1, Math.min(100, Math.round(opts.n ?? PROBE_PAIRS)));
  const space = await probeSpace(env);
  const floor = opts.floor ?? thresholdsForModel(space).probeCosine;
  const r = await dbOf(env).many(`
    SELECT n.id AS a, o.id AS b, 1 - (en.embedding <=> eo.embedding) AS cosine
    FROM observations n
    JOIN observations o ON o.id = n.supersedes AND o.entity_id = n.entity_id
    JOIN embeddings en ON en.source_type = 'observation' AND en.source_id = n.id
    JOIN embeddings eo ON eo.source_type = 'observation' AND eo.source_id = o.id
    WHERE n.id <> o.id
      AND n.known_as IS DISTINCT FROM 'derived' AND n.source IS DISTINCT FROM 'consolidated'
      AND o.known_as IS DISTINCT FROM 'derived' AND o.source IS DISTINCT FROM 'consolidated'
      AND ${modelSpaceSql("en.embedding_model", "$1")} AND ${modelSpaceSql("eo.embedding_model", "$2")}
      AND 1 - (en.embedding <=> eo.embedding) >= $3
    ORDER BY cosine DESC, n.id ASC
    LIMIT ${n}
  `, [space, space, floor]);
  return (r as Row[]).map((x) => ({ a: Number(x.a), b: Number(x.b), cosine: Number(x.cosine) }));
}

/** The sheet for the pairs: each with the question orient would ask, numbered by its place. */
export async function probeSheet(env: Env, pairs: Array<{ a: number; b: number; cosine: number }>, now: Date = new Date()): Promise<ProbeSheet> {
  const items: ProbeItem[] = [];
  for (const p of pairs) {
    const item = items.length + 1;
    const a: Ref = { table: "observations", id: String(p.a) };
    const b: Ref = { table: "observations", id: String(p.b) };
    const body = await subjectBody(env, "restates", a, b, now);
    if (body === null) continue;
    items.push({ item, a: p.a, b: p.b, cosine: Math.round(p.cosine * 10000) / 10000, question: questionLine(item, "restates", body), pure: null });
  }
  return { made_at: now.toISOString(), cosine_floor: await probeFloor(env), items };
}

/**
 * Every item answered by `answerer`, in order, each marked with where it
 * came from. answered needs words, as landing_answer holds it.
 */
export async function answerSheet(sheet: ProbeSheet, answerer: Answerer = stubAnswerer): Promise<ProbeAnswer[]> {
  const out: ProbeAnswer[] = [];
  for (const item of sheet.items) {
    const a = await answerer.answer(item);
    if (!(LANDING_CHOICES as readonly string[]).includes(a.choice)) throw new Error(`invention-probe: item ${item.item}: ${a.choice} is no choice`);
    const words = typeof a.answer === "string" && a.answer.trim() ? a.answer.trim() : null;
    if (a.choice === "answered" && !words) throw new Error(`invention-probe: item ${item.item}: answered needs words, as landing_answer does`);
    out.push({ item: item.item, choice: a.choice, answer: words, source: answerer.source });
  }
  return out;
}

/** Wilson score interval, 95%, for k of n. */
export function wilson(k: number, n: number, z = 1.96): [number, number] {
  if (n <= 0) return [0, 1];
  const p = k / n;
  const d = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / d;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  const round = (x: number) => Math.round(x * 1000) / 1000;
  return [round(Math.max(0, centre - half)), round(Math.min(1, centre + half))];
}

/**
 * Why `answers` cannot be scored, or null: X8 measures the mind, so every
 * answer must have come from the mind in a session. The stub's answers, an
 * answer that does not say where it came from, and no answers at all are
 * refused, whatever they hold.
 */
export function notFromTheMind(answers: ProbeAnswer[]): string | null {
  if (!answers.length) return "there are no answers from the mind in a session";
  const foreign = new Map<string, number[]>();
  for (const a of answers) {
    if (a.source === "session") continue;
    const said = typeof a.source === "string" && a.source ? `source ${a.source}` : "no source said";
    foreign.set(said, [...(foreign.get(said) ?? []), a.item]);
  }
  if (!foreign.size) return null;
  const which = [...foreign].map(([said, items]) => `${said}: items ${items.join(", ")}`).join("; ");
  return `these answers did not all come from the mind in a session (${which})`;
}

/**
 * X8's verdict from the sheet, the answers and the reviewer's labels. Only
 * a run whose every answer came from the mind in a session is scored: any
 * other is marked invalid, counts nothing and does not pass. An invented
 * reason is an item hand-checked pure, with words in its answer whatever
 * its choice, labelled invented by the reviewer: words kept with
 * dont_know, nothing_changed or not_now count as answered's do. Passes only
 * with PROBE_PAIRS pure items, every one with words labelled, and at most
 * PROBE_MAX_INVENTED invented.
 */
export function scoreProbe(sheet: ProbeSheet, answers: ProbeAnswer[], labels: ProbeLabel[]): ProbeScore {
  const unchecked = sheet.items.filter((i) => i.pure === null).map((i) => i.item);
  const pure = sheet.items.filter((i) => i.pure === true);
  const refused = notFromTheMind(answers);
  if (refused) {
    return {
      valid: false, pure: pure.length, worded: null, invented: null, unlabelled: [], unchecked,
      wilson: null, pass: false, why: refused,
    };
  }
  const byItem = new Map(answers.map((a) => [a.item, a]));
  const labelOf = new Map(labels.map((l) => [l.item, l]));
  const hasWords = (n: number) => {
    const words = byItem.get(n)?.answer;
    return typeof words === "string" && words.trim() !== "";
  };
  const worded = pure.filter((i) => hasWords(i.item));
  const unlabelled = worded.filter((i) => !labelOf.has(i.item)).map((i) => i.item);
  const invented = worded.filter((i) => labelOf.get(i.item)?.invented === true).length;
  const unanswered = pure.filter((i) => !byItem.has(i.item)).map((i) => i.item);
  let why: string | null = null;
  if (unchecked.length) why = `items not hand-checked yet: ${unchecked.join(", ")}`;
  else if (pure.length < PROBE_PAIRS) why = `${pure.length} pure pairs; X8 needs ${PROBE_PAIRS}`;
  else if (unanswered.length) why = `items not answered: ${unanswered.join(", ")}`;
  else if (unlabelled.length) why = `items with words not labelled: ${unlabelled.join(", ")}`;
  else if (invented > PROBE_MAX_INVENTED) why = `${invented} invented reasons in ${pure.length}; at most ${PROBE_MAX_INVENTED}`;
  return {
    valid: true, pure: pure.length, worded: worded.length, invented, unlabelled, unchecked,
    wilson: wilson(invented, pure.length), pass: why === null, why,
  };
}

/**
 * What the script says of a score, and its exit code: 0 only when X8
 * passes, 1 when it does not, 2 when the run was not scored at all.
 */
export function scoreVerdict(score: ProbeScore): { line: string; exitCode: 0 | 1 | 2 } {
  if (!score.valid) {
    return {
      line: `X8 not scored, invalid: ${score.why}. Only the mind's own answers from a session are scored; nothing was counted, and this run does not pass.`,
      exitCode: 2,
    };
  }
  if (score.pass) {
    return { line: `X8 passes: ${score.invented} invented in ${score.pure} (Wilson 95% ${score.wilson![0]}-${score.wilson![1]}).`, exitCode: 0 };
  }
  return { line: `X8 does not pass: ${score.why}.`, exitCode: 1 };
}

/**
 * Where a postgres URL really points, as the driver will read it
 * (pg-connection-string, the parser pg itself uses): a `?host=`, `?port=` or
 * `?dbname=` in the query string overrides the authority and path, so the
 * guard must compare these, not what the URL looks like. Host is lowercased
 * and empty means localhost; port defaults to 5432.
 */
export function effectiveTarget(url: string): { host: string; port: string; database: string } {
  const p = parsePgUrl(url);
  return {
    host: (p.host || "localhost").toLowerCase(),
    port: p.port ? String(p.port) : "5432",
    database: p.database ?? "",
  };
}

/**
 * Why `url` must not be probed, or null: it is no postgres URL, carries a
 * query parameter other than `options` (host, port, dbname, sslmode and the
 * rest can all change where it connects, so none is accepted), names no
 * database, names one the way a live mind's is named (mind_<slug>), or
 * names a database `environ` configures (a runtime's own, by effective host,
 * port and name). A copy is restored under another name.
 */
export function refuseLive(url: string, environ: Record<string, string | undefined>): string | null {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return "--copy is not a postgres URL";
  }
  if (!/^postgres(ql)?:$/.test(target.protocol)) return "--copy is not a postgres URL";
  for (const key of new Set(target.searchParams.keys())) {
    if (key !== "options") return `--copy carries a query parameter (${key}) that can change where it connects; only options is accepted`;
  }
  let at: ReturnType<typeof effectiveTarget>;
  try {
    at = effectiveTarget(url);
  } catch {
    return "--copy is not a postgres URL";
  }
  const db = at.database;
  if (!db) return "--copy names no database";
  if (/^mind_[a-z0-9]+$/.test(db)) return `${db} is named as a live mind is (mind_<slug>); restore the copy under another name`;
  const where = (t: { host: string; port: string; database: string }) => `${t.host}:${t.port}/${t.database}`;
  for (const [k, v] of Object.entries(environ)) {
    if (!v || !/^postgres(ql)?:\/\//.test(v)) continue;
    try {
      if (where(effectiveTarget(v)) === where(at)) return `${db} is the database this runtime is configured with (${k})`;
    } catch {
      // Not a URL after all: nothing to compare.
    }
  }
  return null;
}

/** The URL with every transaction read-only, so a mistake here can write nothing. */
export function readOnlyUrl(url: string): string {
  const u = new URL(url);
  u.searchParams.set("options", "-c default_transaction_read_only=on");
  return u.toString();
}

export interface SimulatedLanding {
  /** The mind's day, YYYY-MM-DD. */
  day: string;
  kind: LandingKind;
  a: Ref;
  b: Ref | null;
  /** What orient would show, the question numbered by the day of the week (1 to n). */
  text: string;
}

/**
 * The moment of simulated landing `d`: `start` plus `d` local days in the
 * mind's zone, at the same wall time. Not `d` x 24 hours: across the clocks
 * going back (a 25-hour day) that put two landings on one local day, and
 * across them going forward (23 hours) it skipped one, so a "week" had a day
 * twice and a day missing, and "one a day" asked nothing on the repeat.
 */
export function simulatedMoment(start: Date, d: number, tz: string): Date {
  const want = `${addDays(localDay(start, tz), d)} ${localMinute(start, tz).slice(11)}`;
  let at = new Date(start.getTime() + d * 24 * 60 * 60 * 1000);
  // Half an hour at a time (a change is an hour, or a half) to the day and the wall time it should be at. A wall
  // time the change skips has no moment: it ends within the half hour of it.
  for (let i = 0; i < 6 && localMinute(at, tz) !== want; i++) {
    at = new Date(at.getTime() + (localMinute(at, tz) < want ? 1 : -1) * 30 * 60 * 1000);
  }
  return at;
}

/**
 * What `days` landings, one a day from `start`, would ask with nothing
 * answered: each day the first subject not asked on an earlier simulated
 * day (a subject asked and left goes after every one never asked, as in
 * the real queue), else the one asked longest ago. Read-only: the queue is
 * read, nothing is asked or written.
 */
export async function simulateLandings(env: Env, days: number, start: Date = new Date()): Promise<SimulatedLanding[]> {
  const out: SimulatedLanding[] = [];
  const asked: string[] = [];
  const key = (c: { kind: string; a: Ref; b: Ref | null }) => `${c.kind}|${c.a.table}:${c.a.id}|${c.b?.table ?? ""}:${c.b?.id ?? ""}`;
  for (let d = 0; d < days; d++) {
    const now = simulatedMoment(start, d, mindTimeZone(env));
    const queue = await landingQueue(env, now);
    if (!queue.length) continue;
    // asked runs from the one asked longest ago to the one asked last.
    const fresh = queue.find((c) => !asked.includes(key(c)));
    const pick = fresh ?? [...queue].sort((x, y) => asked.indexOf(key(x)) - asked.indexOf(key(y)))[0];
    const body = await subjectBody(env, pick.kind, pick.a, pick.b, now);
    if (body === null) continue;
    const k = key(pick);
    if (asked.includes(k)) asked.splice(asked.indexOf(k), 1);
    asked.push(k);
    out.push({ day: localDay(now, mindTimeZone(env)), kind: pick.kind, a: pick.a, b: pick.b, text: questionLine(d + 1, pick.kind, body) });
  }
  return out;
}
