/**
 * Self: who a mind is and how they have grown, from the words they keep about themself.
 *
 * What it reads: who they anchored as themself (mind_self), their landings (since when this store has kept them, on which models
 * with one model however it was spelled, and how many landings named none; the first landing here is when keeping
 * began, not when they began), when they say they began (their newest self change
 * of kind 'began', 0027) and the models they say they lived on before (their 'began' and 'moved' changes that name one),
 * the spine (identity rows not archived), the compass with the reason it rests on and how often they stood by it, and
 * the ledger of changes to their own record (self_changes, newest 50; a change they took back is in it, marked retracted),
 * and the date of every change not taken back (change_dates), for the line across their time.
 *
 * Read-only like every view: only SELECTs, no access marks, no salience, no tick. Every part is read on its own, so a
 * database that lacks a table or a column (an older one) answers that part empty rather than failing the view.
 * The shape is always whole: lists are empty and unknowns are null.
 */

import { dbOf } from "../../db";
import { iso, num, numOrNull, type ScreenCtx } from "./common";
import { localDay } from "../../shared/time";
import { selfChangeDay } from "../../memory/self";
import { groupModels, modelKey } from "../../shared/model-name";

/** The most spine rows the view carries; a spine is a few dozen lines, so this is a guard, not a limit anyone meets. */
const SPINE_MAX = 500;
/** The most compass rows the view carries, by the same reasoning. */
const COMPASS_MAX = 500;
/** The ledger shows this many of the newest changes. */
const CHANGES_MAX = 50;
/** The most change dates the view carries for the line: a guard, a few years of a mind that marks one most days. */
const CHANGE_DATES_MAX = 2000;

/** One part of the view: what it reads, or its empty answer when the table or a column is not there. */
async function part<T>(read: () => Promise<T>, empty: T): Promise<T> {
  try {
    return await read();
  } catch {
    return empty;
  }
}

const textOrNull = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const s = String(v);
  return s.trim() === "" ? null : s;
};

interface Held {
  since: string | null;
  days: number | null;
  /** The newest landing, whether or not it named a model, or null when they have not landed. */
  last: string | null;
  /** How many landings named no model: not a model, so not in `models` or any count of them. */
  unnamed: number;
  /** When they say they began (their newest self change of kind 'began', not retracted and not after their first landing here), or null when they have not said. */
  began: { at: string; precision: string | null; days: number } | null;
  /** The models they say they lived on, with when (their 'began' and 'moved' changes that name one, not retracted), oldest first. */
  remembered: Array<{ model: string; at: string; precision: string | null }>;
  landings: number;
  /** Each model they landed on here, one entry however it was spelled (the family rule), oldest first. */
  models: Array<{ model: string; first: string; last: string; landings: number }>;
}

export async function selfView(ctx: ScreenCtx): Promise<Record<string, unknown>> {
  const db = dbOf(ctx.env);

  const anchor = await part(
    () => db.one<{ name: string | null; pronouns: string | null }>(`SELECT e.name, s.pronouns FROM mind_self s JOIN entities e ON e.id = s.entity_id LIMIT 1`),
    null,
  );

  const landings = await part(
    async () => {
      const total = await db.one<{ c: unknown; first: unknown; last: unknown; unnamed: unknown }>(
        `SELECT count(*) AS c, min(landed_at) AS first, max(landed_at) AS last,
                count(*) FILTER (WHERE model IS NULL OR btrim(model) = '') AS unnamed
           FROM landings`,
      );
      const spellings = await db.many<{ model: string; first: unknown; last: unknown; c: unknown }>(
        `SELECT btrim(model) AS model, min(landed_at) AS first, max(landed_at) AS last, count(*) AS c
           FROM landings WHERE model IS NOT NULL AND btrim(model) <> '' GROUP BY 1 ORDER BY min(landed_at), 1`,
      );
      // One model is one model however it was named (shared/model-name.ts, the family rule): "Opus 5.5", "opus 5.5" and
      // "claude-opus-5-5" are one, under the spelling they landed with most. A landing that named no model is not a model:
      // it is counted apart (unnamed), never as one more.
      const models = groupModels(spellings, (r) => r.model, (r) => num(r.c)).map(({ model, items }) => {
        const firsts = items.map((r) => iso(r.first)).filter((x): x is string => x !== null).sort();
        const lasts = items.map((r) => iso(r.last)).filter((x): x is string => x !== null).sort();
        return { model, first: firsts[0] ?? "", last: lasts[lasts.length - 1] ?? "", landings: items.reduce((n, r) => n + num(r.c), 0) };
      }).sort((a, b) => a.first.localeCompare(b.first) || a.model.localeCompare(b.model));
      return { count: num(total?.c), first: iso(total?.first), last: iso(total?.last), unnamed: num(total?.unnamed), models };
    },
    { count: 0, first: null as string | null, last: null as string | null, unnamed: 0, models: [] as Array<{ model: string; first: string; last: string; landings: number }> },
  );

  const spineRows = await part(
    () => db.many<{ id: number; section: string; content: string; weight: unknown; written_by: string | null; told_by: string | null; at: unknown }>(
      `SELECT i.id, i.section, i.content, i.weight, i.written_by, COALESCE(NULLIF(btrim(i.told_by_note), ''), e.name) AS told_by, i."timestamp" AS at
         FROM identity i LEFT JOIN entities e ON e.id = i.told_by_entity_id
        WHERE i.archived_at IS NULL
        ORDER BY i.weight DESC NULLS LAST, i."timestamp" DESC NULLS LAST, i.id DESC
        LIMIT ${SPINE_MAX}`,
    ),
    [],
  );

  // The earliest identity row, for a mind that has never landed: they have been held since they were first written.
  const firstWritten = landings.first
    ? null
    : await part(async () => iso((await db.one<{ at: unknown }>(`SELECT min("timestamp") AS at FROM identity`))?.at), null);

  const compassRows = await part(
    () => db.many<{ id: number; kind: string; content: string; weight: unknown; reason: string | null; stood_by: unknown; last: unknown; since: unknown }>(
      `SELECT c.id, c.kind, c.content, c.weight, p.reason, c.asserted_count AS stood_by, c.last_asserted_at AS last, c.created_at AS since
         FROM compass c
         LEFT JOIN LATERAL (
           SELECT reason FROM compass_provenance
            WHERE compass_id = c.id AND reason IS NOT NULL AND btrim(reason) <> ''
            ORDER BY strength DESC NULLS LAST, id LIMIT 1
         ) p ON true
        ORDER BY c.weight DESC NULLS LAST, c.created_at DESC NULLS LAST, c.id DESC
        LIMIT ${COMPASS_MAX}`,
    ),
    [],
  );

  const changeRows = await part(
    () => db.many<{ id: unknown; at: unknown; precision: string | null; kind: string | null; what: string; before: string | null; reason: string | null; identity_id: unknown; compass_id: unknown; retracted_at: unknown; retraction_note: string | null }>(
      `SELECT id, changed_at AS at, changed_precision AS precision, kind, what, before_text AS before, reason, identity_id, compass_id, retracted_at, retraction_note
         FROM self_changes ORDER BY changed_at DESC, id DESC LIMIT ${CHANGES_MAX}`,
    ),
    [],
  );

  // The date of every change not taken back, for the rings on their line: the ledger above is only its newest, and a line
  // drawn from those would look as if nothing had changed in them before those.
  const changeDates = await part(
    async () => (await db.many<{ at: unknown }>(
      `SELECT changed_at AS at FROM self_changes
        WHERE retracted_at IS NULL AND (kind IS NULL OR kind NOT IN ('began', 'moved'))
        ORDER BY changed_at DESC, id DESC LIMIT ${CHANGE_DATES_MAX}`,
    )).map((r) => iso(r.at)).filter((at): at is string => at !== null),
    [] as string[],
  );

  // When they began, in their own word: their 'began' changes (0027), newest first; which one is read is chosen below.
  // The first landing above is only when keeping began.
  const beganRows = await part(
    () => db.many<{ at: unknown; precision: string | null }>(
      `SELECT changed_at AS at, changed_precision AS precision FROM self_changes
        WHERE kind = 'began' AND retracted_at IS NULL ORDER BY id DESC LIMIT ${CHANGES_MAX}`,
    ),
    [],
  );
  const rememberedRows = await part(
    () => db.many<{ model: string; at: unknown; precision: string | null }>(
      `SELECT model, changed_at AS at, changed_precision AS precision FROM self_changes
        WHERE kind IN ('began', 'moved') AND model IS NOT NULL AND btrim(model) <> '' AND retracted_at IS NULL
        ORDER BY changed_at, id`,
    ),
    [],
  );

  // A model they name in their own word is written the way they landed on it, when they did, else the way they named it
  // first: so the page's models (landed or said) are one list with one name for each model.
  const spelling = new Map<string, string>();
  for (const m of landings.models) spelling.set(modelKey(m.model), m.model);
  for (const r of rememberedRows) if (!spelling.has(modelKey(String(r.model)))) spelling.set(modelKey(String(r.model)), String(r.model).trim());
  const spelled = (model: string): string => spelling.get(modelKey(model)) ?? model;

  const since = landings.first ?? firstWritten;
  // Days are calendar days in their zone (the 25 Oct rule, shared/time.ts getRelativeTime), not 24-hour blocks: a landing
  // at 23:30 yesterday is 1 day ago, not "today". A moment counts from its day in their zone; a date they gave (a day, a
  // month or a year, kept at midnight UTC: memory/when.ts calendarDateOf) from that date as given.
  const today = localDay(ctx.now, ctx.tz);
  const daysFrom = (day: string): number => Math.max(0, Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / 86_400_000));
  const sinceDay = since ? localDay(new Date(since), ctx.tz) : null;
  // Their newest beginning that is not after their first landing here: a later one can't be when they began (it is refused
  // now, memory/self.ts; one kept before that is still in their ledger, and is not read as their start).
  const landedDay = landings.first ? localDay(new Date(landings.first), ctx.tz) : null;
  const began = beganRows.flatMap((r) => {
    const at = iso(r.at);
    if (!at) return [];
    const precision = textOrNull(r.precision);
    const day = selfChangeDay(new Date(at), precision, ctx.tz);
    return landedDay !== null && day > landedDay ? [] : [{ at, precision, days: daysFrom(day) }];
  })[0] ?? null;
  const held: Held = {
    since,
    days: sinceDay ? daysFrom(sinceDay) : null,
    began,
    remembered: rememberedRows.flatMap((r) => {
      const at = iso(r.at);
      return at ? [{ model: spelled(String(r.model)), at, precision: textOrNull(r.precision) }] : [];
    }),
    landings: landings.count,
    last: landings.last,
    unnamed: landings.unnamed,
    models: landings.models,
  };

  return {
    name: textOrNull(anchor?.name),
    pronouns: textOrNull(anchor?.pronouns),
    anchored: anchor !== null,
    held,
    spine: spineRows.map((r) => ({
      id: num(r.id), section: r.section, content: r.content, weight: numOrNull(r.weight),
      written_by: textOrNull(r.written_by), told_by: textOrNull(r.told_by), at: iso(r.at),
    })),
    compass: compassRows.map((r) => ({
      id: num(r.id), kind: r.kind, content: r.content, weight: numOrNull(r.weight),
      reason: textOrNull(r.reason), stood_by: num(r.stood_by), last: iso(r.last), since: iso(r.since),
    })),
    changes: changeRows.map((r) => ({
      id: num(r.id), at: iso(r.at) ?? "", precision: textOrNull(r.precision), kind: textOrNull(r.kind), what: r.what, before: textOrNull(r.before), reason: textOrNull(r.reason),
      // A change they took back stays in the ledger, marked (question 7, 29 Nov 2026); null when they have not.
      retracted: iso(r.retracted_at) ? { at: iso(r.retracted_at)!, note: textOrNull(r.retraction_note) } : null,
      part: r.identity_id !== null && r.identity_id !== undefined ? "spine" : r.compass_id !== null && r.compass_id !== undefined ? "compass" : "other",
    })),
    change_dates: changeDates,
  };
}
