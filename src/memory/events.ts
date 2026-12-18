/**
 * Events through the write layer (0029, phase 3 step 6): a happening, with
 * who was there, the facets the mind noticed, and how it links to others.
 *
 * An event is something the mind would call "that time when...". It is
 * never derived and carries no charge; the metabolism stays on the facet
 * observations, and every facet still belongs to an entity. Provenance is
 * per item: the event says how the mind knows the happening itself, and
 * each facet says how it knows that one thing (Sam's remark was told, the
 * squirrels were lived through a photo).
 *
 * Shape of one event write (episode_record's event form):
 *   1. before BEGIN   turn `when` into times (Postgres does the zone
 *                     arithmetic), find the self anchor
 *   2. withTx         the event, its participants, its facets (observations
 *                     carrying event_id, the event's times and their own
 *                     known_as, channel and teller), feelings toward someone,
 *                     the telling (a journal with event_id) and the links.
 *                     All of it or none of it.
 *   3. after COMMIT   archive revive and startle per facet, then vectors: each
 *                     facet, the telling, and event-{id} (title and gist).
 *                     Best-effort; the daemon backfill catches what fails.
 *
 * Feelings (0030, design step 7): a feeling toward someone goes where
 * weather_log puts it, relational_state, and its affect projection is
 * enriched in the same transaction (event_id, written_by, felt_at from
 * felt.at, a lexicon score). A feeling toward no one goes straight into
 * affect, organ 'episode'. Both are lived: whatever the happening's
 * how_known, the feeling is the mind's own.
 *
 * The self (0031, design step 9): with an anchor in mind_self, the mind is
 * placed in its own happening (role self, with me.presence), and `changed`
 * is kept in self_changes with the event_id: what changed it. The change is
 * the mind's own, so it is lived, and it happened when the event did.
 *
 * What has no home yet, and is said so in the reply rather than kept in a
 * shape a later step would have to undo:
 *   - `changed`, on a mind without an anchor.
 *   - the self participant, until the mind has an anchor. Nothing here picks
 *     one of several self candidates: store no guesses. `me.channel` is
 *     still kept, as the event's channel.
 *
 * Facets skip mind_write's contradiction check and auto-supersede: a facet
 * says what one moment held, not a standing fact that replaces an older one.
 *
 * A name merged away (0050) is the entity it went into, for who, where and
 * what a facet is about, as for a feeling toward it (memory/aliases.ts;
 * review R5B-1): never made again under the old name. The reply says each
 * one, and where it went.
 */

import type { Env } from "../types";
import { observationVectorItem, observationVectorText } from "../shared/observation-vector";
import { eventText, syncEventVector } from "../shared/carried-vectors";
import { embedFromKnown, getEmbeddingsOrNullWhy } from "../shared/mind-helpers";
import { stampSql, type WriteContext } from "./context";
import { insertJournal, journalEntryDate, vectorizeJournal } from "./journals";
import { afterObservationCommitted, insertObservation, type ObservationFields } from "./observations";
import { withTx, type Tx } from "./tx";
import { takeReceipt } from "./receipts";
import { enrichProjection, insertAffect, scoreFeeling, type Score } from "./affect";
import { insertSelfChange, readSelf, SelfChangeKind } from "./self";
import { calendarDateOf, formatWhen, inTheFuture, isCalendarPrecision, parseWhen, resolvePart, whenPart, WHEN_TIME, type Precision, type WhenPart } from "./when";
import { sourceOf } from "./source-of";
import { distinctMerged, mergedIntoTx, MergedName } from "./aliases";
import { MERGED_NAME_ATTACHED } from "../voice/memory";
import { readLabel } from "../voice/common";
import {
  EVENT_KINDS, EVENT_WEIGHTS, HOW_KNOWN, EVENT_HOW_KNOWN, CHANNELS, PARTICIPANT_ROLES, PRESENCES, EVENT_LINKS, INTENSITIES,
  SELF_CHANGE_KINDS,
} from "../shared/constants";
import {
  EPISODE_NEEDS_TITLE, EPISODE_BAD_KIND, EPISODE_BAD_WEIGHT, EPISODE_BAD_HOW_KNOWN, EPISODE_TOLD_NEEDS_TOLD_BY,
  EPISODE_BAD_LANDING, EPISODE_BAD_ME_PRESENCE, EPISODE_BAD_ME_CHANNEL, EPISODE_WHO_NEEDS_NAME, EPISODE_BAD_WHO_ROLE,
  EPISODE_BAD_WHO_PRESENCE, EPISODE_FACET_NEEDS, EPISODE_BAD_FACET_HOW_KNOWN, EPISODE_FACET_NEEDS_TOLD_BY,
  EPISODE_BAD_FACET_CHANNEL, EPISODE_BAD_FACET_WEIGHT, EPISODE_FELT_NEEDS_WORDS, EPISODE_BAD_INTENSITY,
  EPISODE_CHANGED_NEEDS_WHAT, EPISODE_BAD_CHANGED_KIND, EPISODE_LINK_NEEDS_TO, EPISODE_BAD_LINK, EPISODE_ENTRY_EMPTY,
  EPISODE_FELT_TIME_NEEDS_DAY, EPISODE_FELT_UNREADABLE, EPISODE_FELT_NOT_REAL, EPISODE_FELT_FUTURE, EPISODE_BAD_TZ,
  EPISODE_WHEN_UNREADABLE, EPISODE_WHEN_NOT_REAL, EPISODE_WHEN_ENDS_BEFORE, EPISODE_WHEN_FUTURE, EPISODE_NO_LANDING,
  EPISODE_NO_EVENT_TO_LINK, EPISODE_KEPT, EPISODE_FACET_TOLD, EPISODE_FACET_KNOWN, EPISODE_FACETS,
  EPISODE_FEELINGS_TOWARD, EPISODE_FEELINGS_GENERAL, EPISODE_CHANGE, EPISODE_JOURNAL, EPISODE_LINKS,
  EPISODE_VECTOR_FAILURES, EPISODE_CHANGE_NOT_KEPT, EPISODE_NOT_KEPT,
} from "../voice/episodes";
import { dbOf } from "../db";
import { vectorUpsert } from "../vectors";

export type HowKnown = (typeof EVENT_HOW_KNOWN)[number];

export interface FacetInput {
  /** The entity the fact belongs to, by exact name; created as a concept if new. */
  about: string;
  note: string;
  howKnown?: string;
  toldBy?: string;
  channel?: string;
  weight?: string;
  emotion?: string;
}

export interface EventInput {
  title: string;
  kind?: string;
  /** ISO time, ISO interval 'start/end' (end may be a bare time), or '~2026-08'. */
  when?: string;
  tz?: string;
  /** A place, by exact entity name; created with entity_type 'place' if new. */
  where?: string;
  who?: Array<{ name: string; role?: string; presence?: string }>;
  me?: { presence?: string; channel?: string };
  gist?: string;
  howKnown?: string;
  toldBy?: string;
  facets?: FacetInput[];
  felt?: Array<{ words: string; intensity?: string; toward?: string; at?: string }>;
  /** reason (batch L): why it changed the mind, kept as the change reason. */
  changed?: { kind?: string; what: string; before?: string; reason?: string };
  weight?: string;
  landing?: number;
  links?: Array<{ to: number; link: string }>;
  /** A longer telling, kept as a journal row that carries the event_id. */
  entry?: string;
  tags?: unknown;
  emotion?: string;
  /** observations.context for the facets. */
  context?: string;
}

export interface KeptFacet {
  id: number;
  entityId: number;
  knownAs: HowKnown;
  channel: string | null;
  toldBy: string | null;
}

export interface RecordEventResult {
  eventId: number;
  title: string;
  happenedAt: Date | null;
  happenedUntil: Date | null;
  precision: Precision | null;
  tz: string | null;
  knownAs: HowKnown;
  facets: KeptFacet[];
  participants: number;
  selfPlaced: boolean;
  feltToward: Array<{ toward: string; words: string }>;
  /** Feelings toward no one, kept in affect (0030). */
  feltKept: string[];
  /** The self_changes row `changed` became (0031, with an anchor). */
  changedKept: number | null;
  /** `changed` given to a mind with no anchor: not kept. */
  changedNotKept: { what: string } | null;
  journalId: number | null;
  links: number;
  vectorFailures: number;
  /** True when every missing vector is this mind's own switch (external_embedding off), not an outage. */
  vectorsKeptHome?: true;
  /**
   * The names given (who, where, a facet's about, a feeling's toward) that
   * were merged away, each once, with the entity it went into (0050). Absent
   * or empty: none.
   */
  merged?: MergedName[];
}

/** Why an event was not written. Nothing was: the transaction rolled back. */
export class EventInputError extends Error {}

const isIn = <T extends string>(list: readonly T[], v: unknown): v is T =>
  typeof v === "string" && (list as readonly string[]).includes(v);

/** Stands in for the embedder when the batch has already failed for this text: no second attempt. */
const failedEmbed = (): Promise<number[]> => Promise.reject(new Error("no embedding (the embedder could not be reached; the backfill will add it)"));

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** Every value checked before anything is read or written. Returns the first problem. */
export function validateEventInput(input: EventInput): string | null {
  if (!text(input.title)) return EPISODE_NEEDS_TITLE;
  if (input.kind !== undefined && !isIn(EVENT_KINDS, input.kind)) return EPISODE_BAD_KIND;
  if (input.weight !== undefined && !isIn(EVENT_WEIGHTS, input.weight)) return EPISODE_BAD_WEIGHT;
  if (input.howKnown !== undefined && !isIn(EVENT_HOW_KNOWN, input.howKnown)) return EPISODE_BAD_HOW_KNOWN;
  if (input.howKnown === "told" && !text(input.toldBy)) return EPISODE_TOLD_NEEDS_TOLD_BY;
  if (input.landing !== undefined && !(Number.isInteger(input.landing) && input.landing > 0)) return EPISODE_BAD_LANDING;
  if (input.me?.presence !== undefined && !isIn(PRESENCES, input.me.presence)) return EPISODE_BAD_ME_PRESENCE;
  if (input.me?.channel !== undefined && !isIn(CHANNELS, input.me.channel)) return EPISODE_BAD_ME_CHANNEL;
  for (const w of input.who ?? []) {
    if (!text(w?.name)) return EPISODE_WHO_NEEDS_NAME;
    if (w.role !== undefined && !isIn(PARTICIPANT_ROLES, w.role)) return EPISODE_BAD_WHO_ROLE;
    if (w.presence !== undefined && !isIn(PRESENCES, w.presence)) return EPISODE_BAD_WHO_PRESENCE;
  }
  for (const f of input.facets ?? []) {
    if (!text(f?.about) || !text(f?.note)) return EPISODE_FACET_NEEDS;
    if (f.howKnown !== undefined && !isIn(EVENT_HOW_KNOWN, f.howKnown)) return EPISODE_BAD_FACET_HOW_KNOWN;
    if (f.howKnown === "told" && !text(f.toldBy) && !text(input.toldBy)) return EPISODE_FACET_NEEDS_TOLD_BY(f.note);
    if (f.channel !== undefined && !isIn(CHANNELS, f.channel)) return EPISODE_BAD_FACET_CHANNEL;
    if (f.weight !== undefined && !isIn(EVENT_WEIGHTS, f.weight)) return EPISODE_BAD_FACET_WEIGHT;
  }
  for (const f of input.felt ?? []) {
    if (!text(f?.words)) return EPISODE_FELT_NEEDS_WORDS;
    if (f.intensity !== undefined && !isIn(INTENSITIES, f.intensity)) return EPISODE_BAD_INTENSITY;
  }
  if (input.changed !== undefined && !text(input.changed?.what)) return EPISODE_CHANGED_NEEDS_WHAT;
  // 'moved' names a model, which changed cannot carry: a move is marked with self_mark.
  if (input.changed?.kind !== undefined && (!isIn(SELF_CHANGE_KINDS, input.changed.kind) || input.changed.kind === "moved")) {
    return EPISODE_BAD_CHANGED_KIND;
  }
  for (const l of input.links ?? []) {
    if (!(Number.isInteger(l?.to) && l.to > 0)) return EPISODE_LINK_NEEDS_TO;
    if (!isIn(EVENT_LINKS, l.link)) return EPISODE_BAD_LINK;
  }
  if (input.entry !== undefined && !text(input.entry)) return EPISODE_ENTRY_EMPTY;
  return null;
}

/**
 * felt.at: a bare time ('16:40') on the day the happening started, in its
 * zone, or a full ISO time. null when not given.
 */
async function resolveFeltAt(
  env: Env,
  at: string | null,
  when: string | undefined,
  tz: string | null
): Promise<{ at: Date; precision: Precision } | null> {
  if (!at) return null;
  const bare = WHEN_TIME.exec(at);
  let part: WhenPart | null;
  if (bare) {
    const start = when ? parseWhen(when)?.start : undefined;
    if (!start?.hasDay) throw new EventInputError(EPISODE_FELT_TIME_NEEDS_DAY(at));
    part = { local: `${start.local.slice(0, 10)} ${bare[1]}:${bare[2]}:${bare[3] ?? "00"}`, offset: bare[4] ?? start.offset, precision: "minute", hasDay: true };
  } else {
    part = whenPart(at.replace(/^~/, ""));
  }
  if (!part) throw new EventInputError(EPISODE_FELT_UNREADABLE(at));
  let resolved: Date;
  try {
    resolved = await resolvePart(env, part, tz);
  } catch {
    throw new EventInputError(EPISODE_FELT_NOT_REAL(at));
  }
  if (inTheFuture(resolved)) throw new EventInputError(EPISODE_FELT_FUTURE(at));
  return { at: resolved, precision: part.precision };
}

async function resolveWhen(
  env: Env,
  when: string | undefined,
  tz: string | null
): Promise<{ at: Date | null; until: Date | null; precision: Precision | null }> {
  if (tz) {
    try {
      await dbOf(env).one(`SELECT now() AT TIME ZONE $1 AS t`, [tz]);
    } catch {
      throw new EventInputError(EPISODE_BAD_TZ(tz));
    }
  }
  if (!when) return { at: null, until: null, precision: null };
  const parsed = parseWhen(when);
  if (!parsed) {
    throw new EventInputError(EPISODE_WHEN_UNREADABLE(when));
  }
  let at: Date;
  let until: Date | null = null;
  try {
    at = await resolvePart(env, parsed.start, tz);
    if (parsed.end) until = await resolvePart(env, parsed.end, tz);
  } catch {
    throw new EventInputError(EPISODE_WHEN_NOT_REAL(when));
  }
  if (until && until.getTime() < at.getTime()) throw new EventInputError(EPISODE_WHEN_ENDS_BEFORE(when));
  if (inTheFuture(at)) throw new EventInputError(EPISODE_WHEN_FUTURE(when));
  return { at, until, precision: parsed.start.precision };
}

// ---------------------------------------------------------------------------
// Inside the transaction
// ---------------------------------------------------------------------------

/**
 * An entity's id by exact name, or the entity a name merged away went into
 * (kept in `merged`), created with `type` when there is neither.
 */
async function entityIdFor(tx: Tx, name: string, type: string, context: string, merged: MergedName[]): Promise<number> {
  const found = await tx.one(`SELECT id FROM entities WHERE name = $1`, [name]);
  if (found) return Number(found.id);
  const into = await mergedIntoTx(tx, name);
  if (into) {
    merged.push(into);
    return into.id;
  }
  // recordEvent is only ever the mind's own (events_written_by_check refuses a daemon), so the entity it makes is stamped as the mind's.
  const stamp = stampSql("self", 4);
  const made = await tx.one(`INSERT INTO entities (name, entity_type, primary_context${stamp.columns}) VALUES ($1, $2, $3${stamp.marks})
     ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`, [name, type, context, ...stamp.values]);
  return Number(made!.id);
}

// ---------------------------------------------------------------------------
// recordEvent
// ---------------------------------------------------------------------------

/**
 * Write one happening and everything given with it in one transaction.
 * ctx is the mind's (written_by 'self'); ctx.knownAs is the default for the
 * event and every facet that does not say otherwise, and is 'lived' for
 * episode_record. Throws EventInputError when the input cannot be kept
 * (nothing is written then).
 */
/**
 * Work the caller needs done in the happening's own transaction, after the event and its telling are written and before COMMIT (links
 * round 1: the about rows of the event and of its telling journal). A throw rolls the whole happening back, as any other write in it.
 */
export type InEventTx = (tx: Tx, written: { eventId: number; journalId: number | null }) => Promise<void>;

export async function recordEvent(env: Env, ctx: WriteContext, input: EventInput, inTx?: InEventTx): Promise<RecordEventResult> {
  const problem = validateEventInput(input);
  if (problem) throw new EventInputError(problem);

  const title = text(input.title)!;
  const tz = text(input.tz);
  const { at, until, precision } = await resolveWhen(env, input.when, tz);
  const self = await readSelf(env);
  const selfId = self.state === "anchored" ? self.entityId : null;

  const knownAs: HowKnown = (input.howKnown as HowKnown | undefined)
    ?? (isIn(HOW_KNOWN, ctx.knownAs) ? ctx.knownAs : "lived");
  const channel = input.me?.channel ?? null;
  const weight = input.weight ?? "medium";
  const context = text(input.context) ?? "episodic";
  const landingId = input.landing ?? ctx.landingId;
  // told_by is per item here (the event's own and each facet's), never ctx's.
  const eventCtx: WriteContext = { ...ctx, knownAs, channel, landingId, toldBy: null };
  const happened = {
    happened_at: at, happened_until: until, happened_precision: at ? precision : null,
  };

  // Feelings: times read and words scored before BEGIN (both read the database).
  const felt: Array<{ toward: string | null; words: string; intensity: string | null; at: Date | null; precision: Precision | null; score: Score }> = [];
  for (const f of input.felt ?? []) {
    const feltAt = await resolveFeltAt(env, text(f.at), input.when, tz);
    felt.push({ toward: text(f.toward), words: text(f.words)!, intensity: f.intensity ?? null, at: feltAt?.at ?? null, precision: feltAt?.precision ?? null, score: null });
  }
  if (felt.length) {
    const scores = await scoreFeeling(env, felt.map((f) => f.words));
    felt.forEach((f, i) => { f.score = scores[i]; });
  }
  const feltToward = felt.filter((f) => f.toward).map((f) => ({ ...f, toward: f.toward!, intensity: f.intensity ?? "present" }));
  const feltAlone = felt.filter((f) => !f.toward);
  const feltKept = feltAlone.map((f) => f.words);

  const written = await withTx(env, async (tx) => {
    // The call's write receipt, first in the transaction (memory/receipts.ts): a retry of this call is not written twice.
    await takeReceipt(tx);
    if (landingId != null) {
      const landing = await tx.one(`SELECT id FROM landings WHERE id = $1`, [landingId]);
      if (!landing) throw new EventInputError(EPISODE_NO_LANDING(landingId));
    }

    const merged: MergedName[] = [];
    const placeId = text(input.where) ? await entityIdFor(tx, text(input.where)!, "place", context, merged) : null;
    const eventTeller = await sourceOf(tx, knownAs, text(input.toldBy));

    // With model_stamp on, the mind's own happening also carries the model and session (context.ts stampSql).
    const stamp = stampSql(ctx.actor, 16);
    const ev = await tx.one<{ id: number }>(`
      INSERT INTO events (title, kind, gist, happened_at, happened_until, happened_precision, tz,
                          place_entity_id, weight, known_as, told_by_entity_id, told_by_note,
                          channel, written_by, landing_id${stamp.columns})
      VALUES ($1, $2, $3, $4, $5, COALESCE($6, 'minute'), $7, $8, $9, $10, $11, $12, $13, $14, $15${stamp.marks})
      RETURNING id
    `, [title, input.kind ?? "happening", text(input.gist), at, until, happened.happened_precision, tz,
      placeId, weight, knownAs, eventTeller.entityId, eventTeller.note,
      channel, ctx.actor, landingId, ...stamp.values]);
    const eventId = Number(ev?.id ?? 0);

    let participants = 0;
    const addParticipant = async (entityId: number, role: string, presence: string | null) => {
      const r = await tx.many(`
        INSERT INTO event_participants (event_id, entity_id, role, presence) VALUES ($1, $2, $3, $4)
        ON CONFLICT DO NOTHING RETURNING event_id
      `, [eventId, entityId, role, presence]);
      participants += r?.length ?? 0;
    };
    if (selfId != null) await addParticipant(selfId, "self", input.me?.presence ?? null);
    for (const w of input.who ?? []) {
      const id = await entityIdFor(tx, text(w.name)!, "person", context, merged);
      await addParticipant(id, w.role ?? "with", w.presence ?? null);
    }

    const facets: Array<KeptFacet & { content: string; fields: ObservationFields; entityName: string }> = [];
    for (const f of input.facets ?? []) {
      const about = text(f.about)!;
      const entityId = await entityIdFor(tx, about, "concept", context, merged);
      // The vector names the entity it is kept under.
      const entityName = merged.find((m) => m.written === about && m.id === entityId)?.name ?? about;
      const facetKnown: HowKnown = (f.howKnown as HowKnown | undefined) ?? knownAs;
      const facetChannel = f.channel ?? channel;
      // A told facet with no teller of its own was told by whoever told the
      // happening; a read facet with no source of its own was read in what
      // the happening read, when the happening was a reading.
      const toldBy = facetKnown === "told" ? text(f.toldBy) ?? text(input.toldBy)
        : facetKnown === "read" ? text(f.toldBy) ?? (knownAs === "read" ? text(input.toldBy) : null)
        : null;
      const who = await sourceOf(tx, facetKnown, toldBy);
      const fields: ObservationFields = {
        weight: f.weight ?? weight, emotion: f.emotion ?? input.emotion, context,
      };
      const id = await insertObservation(
        tx, { ...eventCtx, knownAs: facetKnown, channel: facetChannel }, entityId, text(f.note)!, fields,
        {
          validFromNow: true,
          columns: { event_id: eventId, ...happened, told_by_entity_id: who.entityId, told_by_note: who.note },
        }
      );
      facets.push({ id, entityId, entityName, knownAs: facetKnown, channel: facetChannel, toldBy, content: text(f.note)!, fields });
    }

    // Where weather_log puts a feeling toward someone. The 0028 trigger
    // links the row to the person's entity by name; the 0030 trigger
    // projects it into affect, and that row learns the rest here.
    const feelingCtx: WriteContext = { ...eventCtx, knownAs: "lived" };
    for (const f of feltToward) {
      // Linked by the 0028 trigger (person_entity_id); a name merged away is only said back.
      const toward = await mergedIntoTx(tx, f.toward);
      if (toward) merged.push(toward);
      const r = await tx.one<{ id: number }>(`INSERT INTO relational_state (person, feeling, intensity) VALUES ($1, $2, $3) RETURNING id`, [f.toward, f.words, f.intensity]);
      await enrichProjection(tx, "relational_state", Number(r?.id ?? 0), {
        writtenBy: feelingCtx.actor, knownAs: "lived", eventId, landingId: feelingCtx.landingId,
        feltAt: f.at, feltPrecision: f.precision, score: f.score ?? undefined,
      });
    }
    // A feeling toward no one has no legacy home: straight into affect.
    for (const f of feltAlone) {
      await insertAffect(tx, feelingCtx, {
        words: f.words, intensity: f.intensity, organ: "episode", eventId,
        feltAt: f.at, feltPrecision: f.precision, score: f.score ?? undefined,
      });
    }

    // The telling is the mind's own writing, whatever the happening's
    // how_known: provenance is per item, and a told happening's teller did
    // not write the telling.
    let journalId: number | null = null;
    const entryDate = journalEntryDate(env);
    if (text(input.entry)) {
      journalId = await insertJournal(
        tx, { ...eventCtx, knownAs: "lived" }, { entry: input.entry!, tags: input.tags, emotion: input.emotion }, entryDate,
        { event_id: eventId, ...happened }
      );
    }

    let links = 0;
    for (const l of input.links ?? []) {
      const target = await tx.one(`SELECT id FROM events WHERE id = $1`, [l.to]);
      if (!target) throw new EventInputError(EPISODE_NO_EVENT_TO_LINK(l.to));
      if (l.to === eventId) continue;
      const r = await tx.many(`
        INSERT INTO event_links (from_event_id, to_event_id, link) VALUES ($1, $2, $3)
        ON CONFLICT DO NOTHING RETURNING from_event_id
      `, [eventId, l.to, l.link]);
      links += r?.length ?? 0;
    }

    // What changed the mind: kept with the happening that changed it.
    let changedKept: number | null = null;
    if (input.changed && self.state === "anchored") {
      changedKept = await insertSelfChange(tx, { ...eventCtx, knownAs: "lived" }, {
        kind: (input.changed.kind as SelfChangeKind | undefined) ?? null, what: text(input.changed.what)!,
        before: text(input.changed.before), reason: text(input.changed.reason),
        // A change dated to a day, a month or a year keeps that date (the date rule, memory/when.ts calendarDateOf).
        changedAt: at && isCalendarPrecision(precision) ? calendarDateOf(at, tz) : at, changedPrecision: at ? precision : null,
        organ: "episode", eventId,
      });
    }

    if (inTx) await inTx(tx, { eventId, journalId });

    return { eventId, facets, participants, journalId, entryDate, links, changedKept, merged: distinctMerged(merged) };
  });

  // After COMMIT: nothing below can undo or fail the happening.
  let vectorFailures = 0;
  // Every text the happening embeds - its facets, the telling, the event itself - in ONE embed call
  // (the provider batches inside it), not one each. A text that could not be embedded is left to the
  // daemon's backfill, and counted as a vector failure.
  const facetTexts = written.facets.map((f) => observationVectorText({ entityName: f.entityName, content: f.content }));
  const journalText = written.journalId != null ? input.entry! : null;
  const eventVectorText = eventText({ title, gist: text(input.gist) });
  const { vectors: embedded, keptHome: vectorsKeptHome } = await getEmbeddingsOrNullWhy(env, [...facetTexts, ...(journalText != null ? [journalText] : []), eventVectorText]);
  const facetVectors = embedded.slice(0, facetTexts.length);
  const journalVector = journalText != null ? embedded[facetTexts.length] : null;
  const eventVector = embedded[embedded.length - 1];

  const revived = new Set<number>();
  for (const [index, f] of written.facets.entries()) {
    await afterObservationCommitted(env, f.entityId, f.id, f.content, f.fields, !revived.has(f.entityId));
    revived.add(f.entityId);
    try {
      const embedding = facetVectors[index];
      if (!embedding) throw new Error("no embedding (the embedder could not be reached; the backfill will add it)");
      await vectorUpsert(dbOf(env), [observationVectorItem({
        entityId: f.entityId, observationId: f.id, entityName: f.entityName, content: f.content,
        context, weight: (f.fields.weight as string) || "medium", certainty: "believed",
        source: "conversation", addedAt: new Date().toISOString(),
      }, embedding)]);
    } catch (e) {
      vectorFailures++;
      if (!vectorsKeptHome) console.log(`Failed to vectorize observation obs-${f.entityId}-${f.id}: ${e}`);
    }
  }
  if (written.journalId != null) {
    const ok = journalVector
      ? await vectorizeJournal(env, written.journalId, input.entry!, written.entryDate, input.emotion, journalVector)
      : false;
    if (!ok) vectorFailures++;
  }
  try {
    // The event's row is read for the write (syncEventVector); its text is the one embedded above.
    await syncEventVector(env, written.eventId, embedFromKnown(new Map(eventVector ? [[eventVectorText, eventVector]] : []), eventVector ? undefined : failedEmbed));
  } catch (e) {
    vectorFailures++;
    if (!vectorsKeptHome) console.log(`Event vector for ${written.eventId} failed, the daemon backfill will retry: ${e instanceof Error ? e.message : e}`);
  }

  return {
    eventId: written.eventId,
    title,
    happenedAt: at,
    happenedUntil: until,
    precision,
    tz,
    knownAs,
    facets: written.facets.map(({ id, entityId, knownAs: k, channel: c, toldBy }) => ({ id, entityId, knownAs: k, channel: c, toldBy })),
    participants: written.participants,
    selfPlaced: selfId != null,
    feltToward: feltToward.map(({ toward, words }) => ({ toward, words })),
    feltKept,
    changedKept: written.changedKept,
    changedNotKept: input.changed && self.state !== "anchored" ? { what: text(input.changed.what)! } : null,
    journalId: written.journalId,
    links: written.links,
    vectorFailures,
    ...(vectorsKeptHome && vectorFailures > 0 ? { vectorsKeptHome: true as const } : {}),
    merged: written.merged,
  };
}

// ---------------------------------------------------------------------------
// The reply
// ---------------------------------------------------------------------------

/**
 * "Kept #12: A picnic at Millbrook Park (22 Sep 2026 15:10-16:40) - 4 facets
 * (2 lived via photo, 2 told by Sam) - 1 feeling toward Sam", then a line
 * for anything given that has no home yet.
 *
 * A name merged away is said with the name it is about (review R5B-1), never
 * after another one (review aliases-3): after that name where the reply
 * shows it (a feeling toward), and as a part of its own where it does not
 * (who, where, what a facet is about).
 */
export function describeEvent(r: RecordEventResult): string {
  const when = formatWhen(r.happenedAt, r.happenedUntil, r.precision, r.tz);
  const parts = [EPISODE_KEPT(r.eventId, r.title, when ? ` (${when})` : "")];
  const merged = r.merged ?? [];
  const saidWithName = new Set<string>();
  const named = (name: string): string => {
    const m = merged.find((x) => x.written === name);
    if (!m) return name;
    saidWithName.add(m.written);
    return `${name}${MERGED_NAME_ATTACHED(m)}`;
  };
  if (r.facets.length) {
    const groups = new Map<string, number>();
    for (const f of r.facets) {
      const label = f.knownAs === "told" ? EPISODE_FACET_TOLD(f.toldBy)
        : f.knownAs === "read" ? readLabel(f.toldBy)
        : EPISODE_FACET_KNOWN(f.knownAs, f.channel);
      groups.set(label, (groups.get(label) ?? 0) + 1);
    }
    const detail = [...groups].map(([label, n]) => `${n} ${label}`).join(", ");
    parts.push(EPISODE_FACETS(r.facets.length, r.facets.length === 1 ? "" : "s", detail));
  }
  if (r.feltToward.length) {
    const toward = [...new Set(r.feltToward.map((f) => f.toward))].map(named).join(", ");
    parts.push(EPISODE_FEELINGS_TOWARD(r.feltToward.length, r.feltToward.length === 1 ? "" : "s", toward));
  }
  if (r.feltKept.length) {
    parts.push(EPISODE_FEELINGS_GENERAL(r.feltKept.length, r.feltKept.length === 1 ? "" : "s"));
  }
  if (r.changedKept != null) parts.push(EPISODE_CHANGE(r.changedKept));
  if (r.journalId != null) parts.push(EPISODE_JOURNAL(r.journalId));
  if (r.links) parts.push(EPISODE_LINKS(r.links, r.links === 1 ? "" : "s"));
  // A name merged away that the reply does not show: a part of its own.
  const unshown = merged.filter((m) => !saidWithName.has(m.written));
  if (unshown.length) parts.push(unshown.map(MERGED_NAME_ATTACHED).join("").trim());
  let out = parts.join(" - ");
  if (r.vectorFailures) out += EPISODE_VECTOR_FAILURES(r.vectorFailures, r.vectorsKeptHome === true);

  const notKept: string[] = [];
  if (r.changedNotKept) notKept.push(EPISODE_CHANGE_NOT_KEPT(r.changedNotKept.what));
  if (notKept.length) out += EPISODE_NOT_KEPT(notKept.join("; "));
  return out;
}
