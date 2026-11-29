/**
 * Arrival (review 2026-09-29 item 10): a new mind's history from another
 * platform, imported into its own tenant with honest provenance. The logic
 * behind scripts/maintenance/arrive-import.ts; docs/runbooks/arrive-a-mind.md
 * says when and how it is used.
 *
 * The file (ARRIVAL_FORMAT, documented in the runbook):
 *
 *   {
 *     "format": "teiresias-arrival/1",
 *     "memories": [{ "text": "...", "timestamp"?: "...", "entity"?: "...", "emotion"?: "..." | ["...", "..."] }],
 *     "journals": [{ "text": "...", "timestamp"?: "...", "emotion"?: ..., "tags"?: ["..."] }],
 *     "feelings": [{ "feeling": "...", "toward"?: "...", "intensity"?: "whisper|present|strong|overwhelming", "timestamp"?: "..." }]
 *   }
 *
 * Any key not listed is refused, so a typo never drops a field silently.
 * The whole file is checked before anything is written; one problem refuses
 * all of it.
 *
 * What every imported row carries:
 *   written_by   'import:<platform>'
 *   channel      'archive'
 *   known_as     chosen per batch (--known-as): told | read | inferred |
 *                unknown. Never lived: the mind did not live it here, and
 *                only the mind can promote a row later. Never derived.
 *   told_by_note --told-by: required for a told batch (who told it; the
 *                0027 CHECK wants a teller), optional for read (what was read)
 *   happened_at  only from a timestamp the file gives, with its precision
 *                (minute, day, month, year); otherwise NULL. Never guessed.
 *   added_at     now: when it was recorded here (the three clocks stay apart)
 *
 * Memories are observations, source 'external', context 'default', weight
 * medium, certainty believed, on the named entity (or --default-entity),
 * created as a 'concept' when it does not exist. No valid_from (nobody said
 * since when it held), no contradiction check, no auto-supersede (nothing
 * of the past may retire anything), no startle (an old hurt is not a
 * present alarm), no vector: the daemon's embedding backfill embeds
 * observations, 20 a tick. Journals are not covered by that backfill, so
 * --embed-journals embeds imported journals afterwards (embedImportedJournals).
 *
 * Journals keep entry_date as the timestamp's own date when the timestamp
 * names a day (the date as written, before any zone), and today's date (as
 * every journal write) otherwise; happened_at holds the real time.
 *
 * Feelings go straight to the affect stream (organ 'import'), toward the
 * named entity when given. Not into relational_state: that table is the
 * mind's present weather, and orient reads its latest feeling per person
 * as current.
 *
 * Every affect row an import makes (feelings, and the projections of
 * memories and journals that carry an emotion) has counts_for_mood false
 * and felt_at from the timestamp: a past from another platform is not
 * this week's mood.
 *
 * Refused when the tenant already holds memory rows (observations, journals,
 * relational_state or affect) unless append.
 *
 * One transaction: all of it or none of it. A dry run (the default) only
 * reads: it checks the file, counts what would be written and which
 * entities exist, and writes nothing.
 *
 * Undo (per tenant, before anything else has been written on top):
 *   DELETE FROM affect WHERE written_by = 'import:<platform>';
 *   DELETE FROM observations WHERE written_by = 'import:<platform>';
 *   DELETE FROM journals WHERE written_by = 'import:<platform>';
 *   -- and the entities it created, if nothing else uses them (listed in the report)
 */

import { readFileSync } from "node:fs";

import type { Env } from "../../../src/types";
import type { KnownAs, WriteContext } from "../../../src/memory/context";
import { insertAffect, scoreFeeling, type Score } from "../../../src/memory/affect";
import { insertObservation } from "../../../src/memory/observations";
import { insertJournal, journalEntryDate, vectorizeJournal } from "../../../src/memory/journals";
import { emotionWords } from "../../../src/memory/vocabulary";
import { withTx, type Tx } from "../../../src/memory/tx";
import { dbOf, marks } from "../../../src/db";

export const ARRIVAL_FORMAT = "teiresias-arrival/1";
export const IMPORT_CHANNEL = "archive";
export const IMPORT_SOURCE = "external";
export const IMPORT_ORGAN = "import";
export const IMPORT_CONTEXT = "default";
export const IMPORT_ENTITY_TYPE = "concept";

export const IMPORT_KNOWN_AS = ["told", "read", "inferred", "unknown"] as const;
export type ImportKnownAs = (typeof IMPORT_KNOWN_AS)[number];

export const INTENSITIES = ["whisper", "present", "strong", "overwhelming"] as const;

const PLATFORM_SLUG = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const NAME_MAX = 200;
/** How many problems a refusal lists before it says "and N more". */
const PROBLEMS_SHOWN = 20;

const TOOL = "arrive-import";
const NOTHING = "Nothing was written.";

export type Precision = "minute" | "day" | "month" | "year";

export interface When {
  at: Date;
  precision: Precision;
  /** The date as written (YYYY-MM-DD), when the timestamp names a day. */
  day: string | null;
}

export interface ImportMemory {
  text: string;
  entity: string;
  emotion: string | undefined;
  when: When | null;
}

export interface ImportJournal {
  text: string;
  emotion: string | undefined;
  tags: string[];
  when: When | null;
}

export interface ImportFeeling {
  words: string;
  toward: string | null;
  intensity: string | null;
  when: When | null;
}

export interface ImportPlan {
  memories: ImportMemory[];
  journals: ImportJournal[];
  feelings: ImportFeeling[];
}

export interface ImportOptions {
  platform: string;
  knownAs: string;
  toldBy?: string;
  defaultEntity?: string;
  append: boolean;
  apply: boolean;
  /** For tests: what "now" is when timestamps are checked for the future. */
  now?: Date;
}

export interface ImportReport {
  applied: boolean;
  writtenBy: string;
  knownAs: ImportKnownAs;
  toldBy: string | null;
  counts: { memories: number; journals: number; feelings: number };
  withTimestamp: { memories: number; journals: number; feelings: number };
  precisions: Record<Precision, number>;
  earliest: string | null;
  latest: string | null;
  withEmotion: number;
  entitiesExisting: string[];
  entitiesNew: string[];
  /** Ids of entities created (apply only). */
  entitiesCreated: Array<{ id: number; name: string }>;
  existingRows: Record<string, number>;
  /** Ids written (apply only), for the record and the undo. */
  ids: { observations: number[]; journals: number[]; affect: number[] };
}

/** A refusal in the house voice. The message is the whole of it. */
export class ImportRefusal extends Error {}

function refuse(what: string): never {
  throw new ImportRefusal(`${TOOL}: ${what} ${NOTHING}`);
}

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

export function checkOptions(opts: ImportOptions): { knownAs: ImportKnownAs; toldBy: string | null } {
  if (!PLATFORM_SLUG.test(opts.platform ?? "")) {
    refuse(`--platform ${JSON.stringify(opts.platform ?? "")} is not a plain slug (lower case letters, digits, . _ -), e.g. chatgpt or character-ai; it becomes written_by 'import:<platform>'.`);
  }
  const k = opts.knownAs;
  if (k === "lived") {
    refuse("--known-as lived is refused: nothing imported was lived here. Choose told, read, inferred or unknown with the arriving mind; it can re-declare any row as its own later.");
  }
  if (!(IMPORT_KNOWN_AS as readonly string[]).includes(k)) {
    refuse(`--known-as ${JSON.stringify(k ?? "")} is not one I take. Use one of: ${IMPORT_KNOWN_AS.join(", ")}, chosen by the arriving mind for this batch.`);
  }
  const toldBy = opts.toldBy?.trim() || null;
  if (toldBy && k !== "told" && k !== "read") {
    refuse(`--told-by goes with --known-as told (who told it) or read (what was read), not ${k}.`);
  }
  // The 0027 CHECK (told_has_teller): a told row names its teller.
  if (k === "told" && !toldBy) {
    refuse(`--known-as told needs --told-by: who told it (for example "Jem, on ChatGPT", or the person who kept these).`);
  }
  if (opts.defaultEntity !== undefined && !nameOk(opts.defaultEntity)) {
    refuse(`--default-entity must be a name of 1 to ${NAME_MAX} characters.`);
  }
  return { knownAs: k as ImportKnownAs, toldBy };
}

function nameOk(v: unknown): v is string {
  return typeof v === "string" && v.trim().length > 0 && v.length <= NAME_MAX;
}

// ---------------------------------------------------------------------------
// Timestamps
// ---------------------------------------------------------------------------

const STAMP = /^(\d{4})(?:-(\d{2})(?:-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?)?)?)?$/;

/**
 * A timestamp as the file gives it: 2025, 2025-03, 2025-03-01, or a time
 * with its zone (2025-03-01T14:30:00Z, 2025-03-01 14:30+01:00). A time
 * without a zone is refused rather than guessed. Returns the moment (UTC;
 * the start of the period for a year, month or day), its precision and the
 * day as written, or a problem.
 */
export function parseTimestamp(raw: unknown, now: Date): When | string {
  if (typeof raw !== "string") return "a timestamp is a string";
  const m = STAMP.exec(raw.trim());
  if (!m) return `${JSON.stringify(raw)} is not a timestamp I can read: use 2025, 2025-03, 2025-03-01 or 2025-03-01T14:30:00Z`;
  const [, y, mo, d, hh, mi, ss, zone] = m;
  if (hh !== undefined && zone === undefined) {
    return `${JSON.stringify(raw)} has a time but no zone: add Z or an offset like +01:00 (a time without one would be a guess)`;
  }
  const year = Number(y);
  const month = mo === undefined ? 1 : Number(mo);
  const day = d === undefined ? 1 : Number(d);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (month < 1 || month > 12 || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) {
    return `${JSON.stringify(raw)} is not a real date`;
  }
  let at: Date;
  let precision: Precision;
  if (hh !== undefined) {
    if (Number(hh) > 23 || Number(mi) > 59 || (ss !== undefined && Number(ss) > 59)) return `${JSON.stringify(raw)} is not a real time`;
    const iso = raw.trim().replace(" ", "T").replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
    at = new Date(iso);
    precision = "minute";
  } else {
    at = probe;
    precision = d !== undefined ? "day" : mo !== undefined ? "month" : "year";
  }
  if (Number.isNaN(at.getTime())) return `${JSON.stringify(raw)} is not a timestamp I can read`;
  if (at.getTime() > now.getTime() + 24 * 3600 * 1000) return `${JSON.stringify(raw)} is in the future`;
  return { at, precision, day: d !== undefined ? `${y}-${mo}-${d}` : null };
}

// ---------------------------------------------------------------------------
// The file
// ---------------------------------------------------------------------------

const TOP_KEYS = ["format", "memories", "journals", "feelings"];
const MEMORY_KEYS = ["text", "timestamp", "entity", "emotion"];
const JOURNAL_KEYS = ["text", "timestamp", "emotion", "tags"];
const FEELING_KEYS = ["feeling", "toward", "intensity", "timestamp"];

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Check the whole file and turn it into a plan, or refuse with every
 * problem found (up to PROBLEMS_SHOWN), each named by where it is
 * (memories[3].timestamp).
 */
export function planImport(data: unknown, opts: Pick<ImportOptions, "defaultEntity" | "now">): ImportPlan {
  const now = opts.now ?? new Date();
  const problems: string[] = [];
  const plan: ImportPlan = { memories: [], journals: [], feelings: [] };
  if (!isObject(data)) refuse(`the file must hold one JSON object with memories, journals and/or feelings (format ${ARRIVAL_FORMAT}).`);

  for (const key of Object.keys(data)) {
    if (!TOP_KEYS.includes(key)) problems.push(`${JSON.stringify(key)} is not a key I know (only ${TOP_KEYS.join(", ")})`);
  }
  if (data.format !== undefined && data.format !== ARRIVAL_FORMAT) {
    problems.push(`format is ${JSON.stringify(data.format)}; this importer reads ${JSON.stringify(ARRIVAL_FORMAT)}`);
  }

  const list = (key: string): unknown[] => {
    const v = data[key];
    if (v === undefined) return [];
    if (!Array.isArray(v)) {
      problems.push(`${key} must be a list`);
      return [];
    }
    return v;
  };

  const common = (where: string, item: Record<string, unknown>, keys: string[]): When | null => {
    for (const k of Object.keys(item)) {
      if (!keys.includes(k)) problems.push(`${where}.${k} is not a field I know (only ${keys.join(", ")})`);
    }
    if (item.timestamp === undefined || item.timestamp === null) return null;
    const when = parseTimestamp(item.timestamp, now);
    if (typeof when === "string") {
      problems.push(`${where}.timestamp: ${when}`);
      return null;
    }
    return when;
  };

  const text = (where: string, v: unknown): string | null => {
    if (typeof v !== "string" || v.trim() === "") {
      problems.push(`${where} must be non-empty text`);
      return null;
    }
    return v;
  };

  const emotion = (where: string, v: unknown): string | undefined => {
    const e = emotionWords(TOOL, v);
    if (typeof e === "string") {
      problems.push(`${where}.emotion must be words: a string, or a list of strings`);
      return undefined;
    }
    return e.emotion;
  };

  let needDefault = 0;
  list("memories").forEach((raw, i) => {
    const where = `memories[${i}]`;
    if (!isObject(raw)) return void problems.push(`${where} must be an object`);
    const when = common(where, raw, MEMORY_KEYS);
    const t = text(`${where}.text`, raw.text);
    let entity: string | undefined;
    if (raw.entity === undefined || raw.entity === null) {
      if (opts.defaultEntity === undefined) needDefault++;
      entity = opts.defaultEntity;
    } else if (!nameOk(raw.entity)) {
      problems.push(`${where}.entity must be a name of 1 to ${NAME_MAX} characters`);
    } else {
      entity = raw.entity;
    }
    const e = emotion(where, raw.emotion);
    if (t !== null && entity !== undefined) plan.memories.push({ text: t, entity, emotion: e, when });
  });
  if (needDefault) {
    problems.push(`${needDefault} ${needDefault === 1 ? "memory has" : "memories have"} no entity: give --default-entity NAME (the arriving mind's choice) to file them under`);
  }

  list("journals").forEach((raw, i) => {
    const where = `journals[${i}]`;
    if (!isObject(raw)) return void problems.push(`${where} must be an object`);
    const when = common(where, raw, JOURNAL_KEYS);
    const t = text(`${where}.text`, raw.text);
    let tags: string[] = [];
    if (raw.tags !== undefined && raw.tags !== null) {
      if (!Array.isArray(raw.tags) || !raw.tags.every((x) => typeof x === "string")) {
        problems.push(`${where}.tags must be a list of strings`);
      } else {
        tags = raw.tags as string[];
      }
    }
    const e = emotion(where, raw.emotion);
    if (t !== null) plan.journals.push({ text: t, emotion: e, tags, when });
  });

  list("feelings").forEach((raw, i) => {
    const where = `feelings[${i}]`;
    if (!isObject(raw)) return void problems.push(`${where} must be an object`);
    const when = common(where, raw, FEELING_KEYS);
    const w = text(`${where}.feeling`, raw.feeling);
    let toward: string | null = null;
    if (raw.toward !== undefined && raw.toward !== null) {
      if (!nameOk(raw.toward)) problems.push(`${where}.toward must be a name of 1 to ${NAME_MAX} characters`);
      else toward = raw.toward;
    }
    let intensity: string | null = null;
    if (raw.intensity !== undefined && raw.intensity !== null) {
      if (typeof raw.intensity !== "string" || !(INTENSITIES as readonly string[]).includes(raw.intensity)) {
        problems.push(`${where}.intensity must be one of: ${INTENSITIES.join(", ")}`);
      } else {
        intensity = raw.intensity;
      }
    }
    if (w !== null) plan.feelings.push({ words: w, toward, intensity, when });
  });

  if (problems.length) {
    const shown = problems.slice(0, PROBLEMS_SHOWN).map((p) => `  - ${p}`).join("\n");
    const more = problems.length > PROBLEMS_SHOWN ? `\n  - and ${problems.length - PROBLEMS_SHOWN} more` : "";
    throw new ImportRefusal(`${TOOL}: the file has ${problems.length} problem${problems.length === 1 ? "" : "s"}; fix ${problems.length === 1 ? "it" : "them"} and run again. ${NOTHING}\n${shown}${more}`);
  }
  if (!plan.memories.length && !plan.journals.length && !plan.feelings.length) {
    refuse("the file holds no memories, journals or feelings.");
  }
  return plan;
}

/** Read and parse the file, refusing in the house voice when it is not JSON. */
export function readArrivalFile(path: string): unknown {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    refuse(`cannot read ${path} (${e instanceof Error ? e.message : String(e)}).`);
  }
  try {
    return JSON.parse(text.replace(/^﻿/, ""));
  } catch (e) {
    refuse(`${path} is not JSON (${e instanceof Error ? e.message : String(e)}).`);
  }
}

// ---------------------------------------------------------------------------
// The tenant
// ---------------------------------------------------------------------------

/** The tables whose rows mean "this mind already has a history here". */
export const HISTORY_TABLES = ["observations", "journals", "relational_state", "affect"] as const;

async function existingRows(env: Env): Promise<Record<string, number>> {
  const row = await dbOf(env).one(`
    SELECT ${HISTORY_TABLES.map((t) => `(SELECT count(*) FROM ${t}) AS ${t}`).join(", ")}
  `);
  const out: Record<string, number> = {};
  for (const t of HISTORY_TABLES) out[t] = Number(row?.[t] ?? 0);
  return out;
}

// ---------------------------------------------------------------------------
// The import
// ---------------------------------------------------------------------------

function entityNames(plan: ImportPlan): string[] {
  const names = new Set<string>();
  for (const m of plan.memories) names.add(m.entity);
  for (const f of plan.feelings) if (f.toward) names.add(f.toward);
  return [...names].sort();
}

/**
 * Check, then (with apply) write the plan to env's tenant in one
 * transaction. Throws ImportRefusal for anything refused; nothing is
 * written then.
 */
export async function arriveImport(env: Env, data: unknown, opts: ImportOptions): Promise<ImportReport> {
  const { knownAs, toldBy } = checkOptions(opts);
  const plan = planImport(data, opts);
  const existing = await existingRows(env);
  const held = Object.entries(existing).filter(([, n]) => n > 0);
  if (held.length && !opts.append) {
    refuse(`this mind already holds ${held.map(([t, n]) => `${n} ${t}`).join(", ")}. An arrival import goes into a mind with no history yet; to add to one that has some, run again with --append.`);
  }

  const names = entityNames(plan);
  const known = new Map<string, number>();
  if (names.length) {
    const rows = await dbOf(env).many(`SELECT id, name FROM entities WHERE name IN (${marks(names.length)})`, names);
    for (const r of rows) known.set(String(r.name), Number(r.id));
  }

  const all = [...plan.memories, ...plan.journals, ...plan.feelings];
  const stamps = all.map((x) => x.when).filter((w): w is When => w !== null);
  const precisions: Record<Precision, number> = { minute: 0, day: 0, month: 0, year: 0 };
  for (const w of stamps) precisions[w.precision]++;
  const times = stamps.map((w) => w.at.getTime()).sort((a, b) => a - b);

  const report: ImportReport = {
    applied: false,
    writtenBy: `import:${opts.platform}`,
    knownAs,
    toldBy,
    counts: { memories: plan.memories.length, journals: plan.journals.length, feelings: plan.feelings.length },
    withTimestamp: {
      memories: plan.memories.filter((m) => m.when).length,
      journals: plan.journals.filter((j) => j.when).length,
      feelings: plan.feelings.filter((f) => f.when).length,
    },
    precisions,
    earliest: times.length ? new Date(times[0]).toISOString() : null,
    latest: times.length ? new Date(times[times.length - 1]).toISOString() : null,
    withEmotion: plan.memories.filter((m) => m.emotion).length + plan.journals.filter((j) => j.emotion).length,
    entitiesExisting: names.filter((n) => known.has(n)),
    entitiesNew: names.filter((n) => !known.has(n)),
    entitiesCreated: [],
    existingRows: existing,
    ids: { observations: [], journals: [], affect: [] },
  };
  if (!opts.apply) return report;

  const ctx: WriteContext = {
    actor: report.writtenBy,
    channel: IMPORT_CHANNEL,
    landingId: null,
    knownAs: knownAs as KnownAs,
    toldBy,
  };
  // Scored before BEGIN: scoring reads mind_lexicon.
  const scores: Score[] = plan.feelings.length ? await scoreFeeling(env, plan.feelings.map((f) => f.words)) : [];
  const today = journalEntryDate(env);

  await withTx(env, async (tx) => {
    const ids = new Map(known);
    const entity = async (name: string): Promise<number> => {
      const have = ids.get(name);
      if (have !== undefined) return have;
      const row = await tx.one(`INSERT INTO entities (name, entity_type, primary_context) VALUES ($1, $2, $3)
         ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name
         RETURNING id`, [name, IMPORT_ENTITY_TYPE, IMPORT_CONTEXT]);
      const id = Number(row!.id);
      ids.set(name, id);
      report.entitiesCreated.push({ id, name });
      return id;
    };

    for (const m of plan.memories) {
      const id = await insertObservation(
        tx, ctx, await entity(m.entity), m.text,
        { context: IMPORT_CONTEXT, source: IMPORT_SOURCE, emotion: m.emotion },
        { columns: happened(m.when) }
      );
      report.ids.observations.push(id);
      if (m.emotion) await pastFeeling(tx, "observations", id, m.when, report);
    }

    for (const j of plan.journals) {
      const entryDate = j.when?.day ?? today;
      const id = await insertJournal(tx, ctx, { entry: j.text, tags: j.tags, emotion: j.emotion }, entryDate, happened(j.when));
      report.ids.journals.push(id);
      if (j.emotion) await pastFeeling(tx, "journals", id, j.when, report);
    }

    for (const [i, f] of plan.feelings.entries()) {
      const id = await insertAffect(tx, ctx, {
        words: f.words,
        intensity: f.intensity,
        organ: IMPORT_ORGAN,
        targetEntityId: f.toward ? await entity(f.toward) : null,
        feltAt: f.when?.at ?? null,
        feltPrecision: f.when?.precision ?? null,
        score: scores[i],
        countsForMood: false,
        toldByNote: toldBy && (knownAs === "told" || knownAs === "read") ? toldBy : null,
      });
      report.ids.affect.push(id);
    }
  });
  report.applied = true;
  return report;
}

function happened(when: When | null): Record<string, unknown> {
  return when ? { happened_at: when.at, happened_precision: when.precision } : {};
}

/**
 * The projection the affect trigger made of an imported row with an
 * emotion: kept out of mood, and felt when the row happened (NULL when the
 * file gave no time).
 */
async function pastFeeling(tx: Tx, table: "observations" | "journals", id: number, when: When | null, report: ImportReport): Promise<void> {
  const row = await tx.one(`
    UPDATE affect SET counts_for_mood = FALSE, felt_at = $1, felt_precision = $2
    WHERE legacy_table = $3 AND legacy_id = $4
    RETURNING id
  `, [when?.at ?? null, when?.precision ?? null, table, id]);
  if (row) report.ids.affect.push(Number(row.id));
}

// ---------------------------------------------------------------------------
// Journals' vectors
// ---------------------------------------------------------------------------

export interface EmbedJournalsResult {
  embedded: number;
  failed: number;
  left: number;
}

/**
 * Embed imported journals that have no vector yet (written_by 'import:%',
 * or 'import:<platform>' when given), oldest first, at most limit. The
 * daemon's backfill covers observations only, so without this an imported
 * journal is never found by search. Safe to re-run: an embedded journal is
 * skipped, a failed one is tried again next run.
 */
export async function embedImportedJournals(env: Env, opts: { platform?: string; limit: number }): Promise<EmbedJournalsResult> {
  const writer = opts.platform ? `import:${opts.platform}` : "import:%";
  const pending = `
    FROM journals j
    WHERE j.written_by LIKE $1
      AND NOT EXISTS (SELECT 1 FROM embeddings em WHERE em.id = 'journal-' || j.id)
  `;
  const rows = await dbOf(env).many(`
    SELECT j.id, j.content, j.entry_date, j.emotion ${pending} ORDER BY j.id LIMIT $2
  `, [writer, opts.limit]);
  const result: EmbedJournalsResult = { embedded: 0, failed: 0, left: 0 };
  for (const r of rows) {
    const ok = await vectorizeJournal(env, Number(r.id), String(r.content), String(r.entry_date ?? ""), (r.emotion as string | null) ?? undefined);
    if (ok) result.embedded++;
    else result.failed++;
  }
  const left = await dbOf(env).one(`SELECT count(*) AS n ${pending}`, [writer]);
  result.left = Number(left?.n ?? 0);
  return result;
}

// ---------------------------------------------------------------------------
// The report
// ---------------------------------------------------------------------------

export function renderImportReport(slug: string, r: ImportReport): string {
  const lines: string[] = [];
  lines.push(`== ${slug} ==`);
  lines.push(r.applied ? "WRITTEN, in one transaction." : "DRY RUN: nothing was written. Pass --apply to write.");
  lines.push(`provenance: written_by '${r.writtenBy}', channel '${IMPORT_CHANNEL}', known_as '${r.knownAs}'${r.toldBy ? `, told_by_note ${JSON.stringify(r.toldBy)}` : ""}`);
  const ts = r.withTimestamp;
  lines.push(`memories: ${r.counts.memories} (${ts.memories} with a timestamp) -> observations, source '${IMPORT_SOURCE}'`);
  lines.push(`journals: ${r.counts.journals} (${ts.journals} with a timestamp)`);
  lines.push(`feelings: ${r.counts.feelings} (${ts.feelings} with a timestamp) -> affect, organ '${IMPORT_ORGAN}', out of mood`);
  lines.push(`memories and journals with an emotion: ${r.withEmotion} (their affect rows kept out of mood too)`);
  const p = r.precisions;
  lines.push(`timestamps: ${p.minute} to the minute, ${p.day} to the day, ${p.month} to the month, ${p.year} to the year; the rest have happened_at NULL`);
  if (r.earliest) lines.push(`spanning ${r.earliest} .. ${r.latest}`);
  lines.push(`entities: ${r.entitiesExisting.length} already here, ${r.entitiesNew.length} new (as '${IMPORT_ENTITY_TYPE}')`);
  if (r.entitiesNew.length) {
    const shown = r.entitiesNew.slice(0, 20).map((n) => JSON.stringify(n)).join(", ");
    lines.push(`  new: ${shown}${r.entitiesNew.length > 20 ? `, and ${r.entitiesNew.length - 20} more` : ""}`);
  }
  lines.push(`already in this mind: ${Object.entries(r.existingRows).map(([t, n]) => `${t} ${n}`).join(", ")}`);
  if (r.applied) {
    const span = (ids: number[]) => (ids.length ? `${ids.length} (ids ${Math.min(...ids)}..${Math.max(...ids)})` : "0");
    lines.push(`written: observations ${span(r.ids.observations)}, journals ${span(r.ids.journals)}, affect ${span(r.ids.affect)}`);
    if (r.entitiesCreated.length) {
      lines.push(`entities created: ${r.entitiesCreated.map((e) => `#${e.id} ${JSON.stringify(e.name)}`).join(", ")}`);
    }
    lines.push("vectors: observations are embedded by the daemon's backfill, 20 a tick; journals only by --embed-journals.");
  }
  return lines.join("\n");
}
