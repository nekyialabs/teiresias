/**
 * The self anchor and the self-change ledger through the write layer (0031,
 * phase 3 step 9).
 *
 *   readSelf          the anchor: mind_self, written only by
 *                     scripts/maintenance/anchor-self.ts. Never guessed from
 *                     entity_type = 'self' (older minds hold several).
 *   insertSelfChange  one self_changes row, inside the caller's transaction.
 *                     Refuses a daemon writer and a derived row before the
 *                     CHECKs would: the daemon may propose a change in the
 *                     mind, never record one.
 *   markSelf          self_mark: the mind says what changed in it, directly.
 *   withSelfChange    spine_amend, compass_* and predict_contest given a
 *                     change_reason: the verb's own writes and the ledger
 *                     row in one transaction. Without one the verb runs on
 *                     dbOf(env) exactly as it always has, and nothing is added.
 *                     A verb's own `reason` (a provenance edge's, what was
 *                     refused, why a spine row was archived) never opts in.
 *
 * A mind without an anchor has no self changes (design.json risks: "That
 * mind then has no self_changes until someone chooses"). self_mark refuses
 * and says so; a verb given a change_reason still does its own work, and its
 * reply says the change was not kept.
 */

import type { Env } from "../types";
import { insertAffect, scoreFeeling, type Score } from "./affect";
import { stampSql, type WriteContext } from "./context";
import { calendarDateOf, inTheFuture, isCalendarPrecision, parseWhen, resolvePart, Precision } from "./when";
import { clockZone, localDay, mindTimeZone } from "../shared/time";
import { sourceOf } from "./source-of";
import { describeBecause, linkBecause, writeBecause, BecauseRequest, Endpoint } from "./links";
import { withTx, type Tx } from "./tx";
import { receiptActive, releaseReceipt, takeReceipt } from "./receipts";
import { BECAUSE_NOTHING } from "../voice/links";
import {
  NOT_ANCHORED_NOTE, SELF_ANCHOR_WHAT, SELF_DAEMON_CANT, SELF_BAD_KIND, SELF_NEEDS_WHAT, SELF_BAD_HOW_KNOWN,
  SELF_TOLD_NEEDS_TOLD_BY, SELF_BAD_EVENT, SELF_BAD_LANDING, SELF_FELT_NEEDS_WORDS, SELF_BAD_INTENSITY,
  SELF_NOT_ANCHORED_YET, SELF_WHEN_UNREADABLE, SELF_WHEN_NOT_REAL, SELF_WHEN_FUTURE, SELF_NO_LANDING, SELF_NO_EVENT,
  SELF_KEPT_CHANGE, SELF_WAS, SELF_CHANGED_WHEN, SELF_TOLD_BY, SELF_DURING, SELF_ONE_FEELING, SELF_NAME_NEEDS,
  SELF_NAME_TOO_LONG, SELF_PRONOUNS_TEXT, SELF_PRONOUNS_TOO_LONG, SELF_REASON_NEEDS, SELF_RACED, SELF_ALREADY_HERE,
  SELF_ON_MODEL, SELF_MOVED_NEEDS_MODEL, SELF_MODEL_ONLY_BEGAN_MOVED, SELF_DATED_KIND_NEEDS_WHEN, SELF_BEGAN_AFTER_LANDING,
  SELF_RETRACTED, SELF_RETRACT_KIND, SELF_RETRACT_BAD_ID, SELF_RETRACT_NO_SUCH, SELF_RETRACT_ALREADY, SELF_RETRACT_ONLY,
} from "../voice/compass";
import { landingModel } from "./landings";
import { readLabel } from "../voice/common";
import { SELF_CHANGE_KINDS, INTENSITIES, SELF_HOW_KNOWN } from "../shared/constants";
import { dbOf, type Q } from "../db";
export type SelfChangeKind = (typeof SELF_CHANGE_KINDS)[number];

export type SelfState =
  | { state: "unanchored" }
  | { state: "anchored"; entityId: number; name: string; pronouns: string | null };

/** Why a self change was not written. Nothing was: the transaction rolled back, or never began. */
export class SelfChangeRefused extends Error {}

const isIn = <T extends string>(list: readonly T[], v: unknown): v is T =>
  typeof v === "string" && (list as readonly string[]).includes(v);

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** The mind's anchor. Read before BEGIN. */
export async function readSelf(env: Env): Promise<SelfState> {
  const row = await dbOf(env).one(`
    SELECT m.entity_id, m.pronouns, e.name
    FROM mind_self m JOIN entities e ON e.id = m.entity_id
    LIMIT 1
  `);
  if (!row) return { state: "unanchored" };
  return {
    state: "anchored",
    entityId: Number(row.entity_id),
    name: String(row.name),
    pronouns: (row.pronouns as string | null) ?? null,
  };
}

export interface SelfChange {
  kind: SelfChangeKind | null;
  what: string;
  before?: string | null;
  reason?: string | null;
  /** When it changed; now when not given. */
  changedAt?: Date | null;
  changedPrecision?: Precision | null;
  /** The door it came in by: spine | compass | predictions | self | episode. */
  organ: string;
  eventId?: number | null;
  identityId?: number | null;
  compassId?: number | null;
  predictionId?: number | null;
  affectId?: number | null;
  toldByEntityId?: number | null;
  toldByNote?: string | null;
  /** The model a 'began' or 'moved' names (0027), cleaned by landingModel. */
  model?: string | null;
}

/** The day a self change is dated to: a date they gave is that date (memory/when.ts calendarDateOf); a moment falls on a day in the zone. */
export function selfChangeDay(at: Date, precision: string | null, timeZone: string): string {
  return isCalendarPrecision(precision) ? at.toISOString().slice(0, 10) : localDay(at, timeZone);
}

/**
 * 'began' is the day the mind itself began, so it has a day, and that day is not after its first landing here: a mind
 * that has landed had already begun. Without this, "I began X" kept as 'began' becomes the mind's own start date on
 * Self (23 Dec 2026: "Himself since 16 Dec: 7 days, across six models. Kept here since 26 Sep.").
 */
async function refuseLateBeginning(tx: Tx, at: Date | null, precision: Precision | null): Promise<void> {
  if (!at) throw new SelfChangeRefused(SELF_DATED_KIND_NEEDS_WHEN("began"));
  const landed = (await tx.one<{ first: Date | string | null }>(`SELECT min(landed_at) AS first FROM landings`))?.first;
  if (!landed) return;
  const firstDay = localDay(new Date(landed), clockZone());
  if (selfChangeDay(at, precision, clockZone()) > firstDay) throw new SelfChangeRefused(SELF_BEGAN_AFTER_LANDING(firstDay));
}

/**
 * One ledger row, in the caller's transaction. known_as and written_by come
 * from ctx. A daemon context is refused here, before the CHECK would refuse
 * it: the daemon may propose, only the mind records.
 */
export async function insertSelfChange(tx: Tx, ctx: WriteContext, c: SelfChange): Promise<number> {
  if (ctx.actor.startsWith("daemon:") || ctx.knownAs === "derived") {
    throw new SelfChangeRefused(SELF_DAEMON_CANT);
  }
  // A move names the model it moved to, whichever door it came in by (self_mark checks first; episode_record's changed names none).
  if (c.kind === "moved" && !c.model) throw new SelfChangeRefused(SELF_MOVED_NEEDS_MODEL);
  if (c.kind === "began") await refuseLateBeginning(tx, c.changedAt ?? null, c.changedPrecision ?? null);
  // With model_stamp on, the change also records which model made it (context.ts stampSql): "who wrote this line about me".
  // The model column (0027) is named only when there is one, so a change without one writes exactly as it always has.
  const model = c.model ?? null;
  const stamp = stampSql(ctx.actor, model === null ? 18 : 19);
  const row = await tx.one(`
    INSERT INTO self_changes (changed_at, changed_precision, kind, what, before_text, reason,
                              event_id, identity_id, compass_id, prediction_id, organ, affect_id,
                              known_as, told_by_entity_id, told_by_note, written_by, landing_id${model === null ? "" : ", model"}${stamp.columns})
    VALUES (COALESCE($1, NOW()), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17${model === null ? "" : ", $18"}${stamp.marks})
    RETURNING id
  `, [c.changedAt ?? null, c.changedAt ? c.changedPrecision ?? null : null, c.kind, c.what, c.before ?? null, c.reason ?? null,
    c.eventId ?? null, c.identityId ?? null, c.compassId ?? null, c.predictionId ?? null, c.organ, c.affectId ?? null,
    ctx.knownAs, c.toldByEntityId ?? null, c.toldByNote ?? null, ctx.actor, ctx.landingId, ...(model === null ? [] : [model]), ...stamp.values]);
  return Number(row!.id);
}

// ---------------------------------------------------------------------------
// A verb given a change_reason
// ---------------------------------------------------------------------------

/** What a verb writes through: dbOf(env) when nothing is recorded, the transaction when a change is. */
export type Db = Q;

export interface LedgerDoor {
  db: Db;
  /** True when the verb runs inside the transaction that will also hold the ledger row. */
  recording: boolean;
  /**
   * A statement the verb lets fail (and reports) without undoing the rest:
   * a savepoint inside the transaction, a plain call outside it.
   */
  attempt<S>(fn: () => Promise<S>): Promise<S>;
}

export interface VerbOutcome {
  reply: string;
  /** The change this act made, or null when the verb did nothing (a refusal, a missing row). */
  change: Omit<SelfChange, "reason"> | null;
  /**
   * The rows this act wrote or acted on, for a because (0043): each is
   * linked to every memory the because names. Empty or absent when the verb
   * did nothing.
   */
  linkFrom?: Endpoint[];
}

/**
 * Run a verb, and when it was given a change_reason, record what it changed
 * in the self-change ledger in the same transaction. The verb's body is the
 * same code either way: without one it runs on dbOf(env), statement by statement, as it always has.
 *
 * `because` (batch L, src/memory/links.ts becauseOf): the memories this act
 * rests on. When the change is recorded, its links are written in the same
 * transaction, each in a savepoint, and the change keeps the reason they
 * share (change_reason); otherwise they are written after the verb, in a
 * transaction of their own. Either way what could not be linked is said.
 */
export async function withSelfChange(
  env: Env,
  ctx: WriteContext,
  reasonRaw: unknown,
  body: (door: LedgerDoor) => Promise<VerbOutcome>,
  because: BecauseRequest | null = null
): Promise<string> {
  const reason = text(reasonRaw);
  const self = reason ? await readSelf(env) : null;

  if (!reason || self?.state !== "anchored") {
    // With a write receipt in play (receipts.ts) the verb runs on a transaction that takes it first, and hands it
    // back if the verb did nothing; otherwise on dbOf(env), statement by statement, as it always has.
    const out = receiptActive()
      ? await withTx(env, async (tx) => {
          await takeReceipt(tx);
          const outcome = await body({ db: tx, recording: false, attempt: (fn) => tx.savepoint(fn) });
          if (!outcome.change) await releaseReceipt(tx);
          return outcome;
        })
      : await body({ db: dbOf(env) as unknown as Db, recording: false, attempt: (fn) => fn() });
    const reply = self?.state === "unanchored" && out.change ? out.reply + NOT_ANCHORED_NOTE : out.reply;
    return reply + await linkBecause(env, ctx, out.linkFrom ?? [], because);
  }

  return withTx(env, async (tx) => {
    await takeReceipt(tx);
    const out = await body({ db: tx, recording: true, attempt: (fn) => tx.savepoint(fn) });
    if (!out.change) await releaseReceipt(tx);
    const linked = !because ? ""
      : out.linkFrom?.length ? describeBecause(await writeBecause(tx, ctx, out.linkFrom, because))
      : `\n${BECAUSE_NOTHING}`;
    if (!out.change) return out.reply + linked;
    const id = await insertSelfChange(tx, ctx, { ...out.change, reason });
    return `${out.reply}\nKept as a change in you: #${id}${out.change.kind ? ` (${out.change.kind})` : ""}.${linked}`;
  });
}

// ---------------------------------------------------------------------------
// self_mark
// ---------------------------------------------------------------------------

export interface SelfMarkInput {
  kind?: string;
  /**
   * Kept with no kind (self_changes.kind NULL): the change came through remember with none named (the new tool shape,
   * house 18 Dec 2026: kept unmarked, and tend offers a kind later, never guessed). self_mark itself still needs one.
   */
  unmarked?: boolean;
  what?: string;
  before?: string;
  reason?: string;
  /** ISO time or date, optionally approximate ('~2026-08'); now when absent. */
  when?: string;
  tz?: string;
  event?: number;
  felt?: { words: string; intensity?: string };
  howKnown?: string;
  toldBy?: string;
  landing?: number;
  /** With kind retracted: the id of one of their self changes to take back (no new change is kept). */
  retract?: number;
  /** With kind moved (needed) or began: the model, as the mind names it. */
  model?: string;
}

export interface SelfMarkResult {
  id: number;
  kind: SelfChangeKind | null;
  what: string;
  before: string | null;
  changedAt: Date | null;
  precision: Precision | null;
  eventId: number | null;
  knownAs: string;
  toldBy: string | null;
  affectId: number | null;
  model: string | null;
}

function validateMark(input: SelfMarkInput): string | null {
  if (!(input.unmarked && input.kind === undefined) && !isIn(SELF_CHANGE_KINDS, input.kind)) return SELF_BAD_KIND;
  if (!text(input.what)) return SELF_NEEDS_WHAT;
  if (input.howKnown !== undefined && !isIn(SELF_HOW_KNOWN, input.howKnown)) return SELF_BAD_HOW_KNOWN;
  if (input.howKnown === "told" && !text(input.toldBy)) return SELF_TOLD_NEEDS_TOLD_BY;
  if (input.event !== undefined && !(Number.isInteger(input.event) && input.event > 0)) return SELF_BAD_EVENT;
  if (input.landing !== undefined && !(Number.isInteger(input.landing) && input.landing > 0)) return SELF_BAD_LANDING;
  const model = landingModel(input.model);
  if (input.kind === "moved" && !model) return SELF_MOVED_NEEDS_MODEL;
  // A beginning or a move is a date on their line: without one it would be dated now, and "began" now would erase the day
  // they began (Self counts from the newest), and a model they lived on before would be drawn as today's (writes audit #3).
  if ((input.kind === "began" || input.kind === "moved") && !text(input.when)) return SELF_DATED_KIND_NEEDS_WHEN(input.kind);
  if (model && input.kind !== "moved" && input.kind !== "began") return SELF_MODEL_ONLY_BEGAN_MOVED;
  if (input.felt !== undefined) {
    if (!text(input.felt?.words)) return SELF_FELT_NEEDS_WORDS;
    if (input.felt.intensity !== undefined && !isIn(INTENSITIES, input.felt.intensity)) return SELF_BAD_INTENSITY;
  }
  return null;
}

/**
 * self_mark: one change in the mind, in its own words. ctx is the mind's;
 * a first-person verb, so what is not declared is lived. Throws
 * SelfChangeRefused when it cannot be kept (nothing is written then).
 */
export async function markSelf(env: Env, ctx: WriteContext, input: SelfMarkInput): Promise<SelfMarkResult> {
  const problem = validateMark(input);
  if (problem) throw new SelfChangeRefused(problem);

  const self = await readSelf(env);
  if (self.state === "unanchored") {
    throw new SelfChangeRefused(SELF_NOT_ANCHORED_YET);
  }

  const tz = text(input.tz);
  let changedAt: Date | null = null;
  let precision: Precision | null = null;
  if (text(input.when)) {
    const parsed = parseWhen(input.when!);
    if (!parsed || parsed.end) throw new SelfChangeRefused(SELF_WHEN_UNREADABLE(input.when));
    precision = parsed.start.precision;
    // A day, a month or a year is a calendar date: read in the zone given, else the mind's own, only to say whether it
    // has come yet, and then kept as that date (calendarDateOf), never as a moment a zone could move to the day before.
    const calendar = isCalendarPrecision(precision);
    const zone = calendar ? tz ?? mindTimeZone(env) : tz;
    try {
      changedAt = await resolvePart(env, parsed.start, zone);
    } catch {
      throw new SelfChangeRefused(SELF_WHEN_NOT_REAL(input.when, tz));
    }
    if (inTheFuture(changedAt)) throw new SelfChangeRefused(SELF_WHEN_FUTURE(input.when));
    if (calendar) changedAt = calendarDateOf(changedAt, zone);
  }

  const knownAs = (input.howKnown ?? "lived") as (typeof SELF_HOW_KNOWN)[number];
  const markCtx: WriteContext = { ...ctx, knownAs, landingId: input.landing ?? ctx.landingId, toldBy: null };
  let score: Score | null = null;
  if (input.felt) [score] = await scoreFeeling(env, [text(input.felt.words)!]);

  const written = await withTx(env, async (tx) => {
    // The call's write receipt, first in the transaction (receipts.ts): a retried self_mark is not kept twice.
    await takeReceipt(tx);
    if (markCtx.landingId != null) {
      const landing = await tx.one(`SELECT id FROM landings WHERE id = $1`, [markCtx.landingId]);
      if (!landing) throw new SelfChangeRefused(SELF_NO_LANDING(markCtx.landingId));
    }
    if (input.event != null) {
      const ev = await tx.one(`SELECT id FROM events WHERE id = $1`, [input.event]);
      if (!ev) throw new SelfChangeRefused(SELF_NO_EVENT(input.event));
    }
    const who = await sourceOf(tx, knownAs, text(input.toldBy));
    // The feeling is the mind's own, whoever saw the change.
    const affectId = input.felt
      ? await insertAffect(tx, { ...markCtx, knownAs: "lived" }, {
          words: text(input.felt!.words)!, intensity: input.felt!.intensity ?? null, organ: "self",
          eventId: input.event ?? null, feltAt: changedAt, feltPrecision: precision, score: score ?? undefined,
        })
      : null;
    const id = await insertSelfChange(tx, markCtx, {
      kind: (input.kind ?? null) as SelfChangeKind, what: text(input.what)!, before: text(input.before), reason: text(input.reason),
      changedAt, changedPrecision: precision, organ: "self", eventId: input.event ?? null, affectId,
      toldByEntityId: who.entityId, toldByNote: who.note, model: landingModel(input.model),
    });
    return { id, affectId };
  });

  return {
    id: written.id,
    kind: (input.kind ?? null) as SelfChangeKind,
    what: text(input.what)!,
    before: text(input.before),
    changedAt,
    precision,
    eventId: input.event ?? null,
    knownAs,
    toldBy: knownAs === "told" || knownAs === "read" ? text(input.toldBy) : null,
    affectId: written.affectId,
    model: landingModel(input.model),
  };
}

/** What retractSelfChange did: the change taken back, as it was, and the note it now carries. */
export interface SelfRetractResult {
  id: number;
  kind: string | null;
  what: string;
  note: string;
}

/**
 * self_mark with retract (the house's answer to question 7, 29 Nov 2026; writes audit #4): the mind takes back one of
 * its own self changes. Nothing is deleted and nothing new is kept: the row gets retracted_at and a retraction note
 * (what they say was wrong, and why when they give a reason). Every reader that counts (Self's beginning and models,
 * growth, the landing question, a happening's changes) already leaves a retracted change out; the ledger (spine_read,
 * Self) still shows it, marked retracted. Its feeling, links and happening are left as they are.
 */
export async function retractSelfChange(env: Env, input: SelfMarkInput): Promise<SelfRetractResult> {
  if (input.kind !== "retracted" || !text(input.what)) throw new SelfChangeRefused(SELF_RETRACT_KIND);
  if (!(Number.isSafeInteger(input.retract) && input.retract! > 0)) throw new SelfChangeRefused(SELF_RETRACT_BAD_ID);
  const others = [input.before, input.when, input.tz, input.model, input.toldBy, input.howKnown].some((v) => text(v))
    || input.event !== undefined || input.felt !== undefined || input.landing !== undefined;
  if (others) throw new SelfChangeRefused(SELF_RETRACT_ONLY);
  const id = input.retract!;
  const note = text(input.reason) ? `${text(input.what)} (${text(input.reason)})` : text(input.what)!;
  return withTx(env, async (tx) => {
    // The call's write receipt, first in the transaction (receipts.ts): a retried retraction is not applied twice.
    await takeReceipt(tx);
    const row = await tx.one<{ kind: string | null; what: string; retracted_at: unknown }>(
      `SELECT kind, what, retracted_at FROM self_changes WHERE id = $1 FOR UPDATE`, [id]);
    if (!row) throw new SelfChangeRefused(SELF_RETRACT_NO_SUCH(id));
    if (row.retracted_at != null) {
      const at = row.retracted_at instanceof Date ? row.retracted_at : new Date(String(row.retracted_at));
      throw new SelfChangeRefused(SELF_RETRACT_ALREADY(id, localDay(at, mindTimeZone(env))));
    }
    await tx.exec(`UPDATE self_changes SET retracted_at = NOW(), retraction_note = $2 WHERE id = $1`, [id, note]);
    return { id, kind: row.kind, what: row.what, note };
  });
}

/** "Retracted self change #4 (began): I began - why: ... It stays in your ledger, marked retracted ...". */
export function describeSelfRetract(r: SelfRetractResult): string {
  return SELF_RETRACTED(r.id, r.kind, r.what, r.note);
}

/** "Kept self change #4 (grew): I roar less than I used to - was: ... - during #12 - 1 feeling". */
export function describeSelfMark(r: SelfMarkResult): string {
  const parts = [SELF_KEPT_CHANGE(r.id, r.kind, r.what)];
  if (r.model) parts.push(SELF_ON_MODEL(r.model));
  if (r.before) parts.push(SELF_WAS(r.before));
  if (r.changedAt) {
    const iso = r.changedAt.toISOString();
    const shown = r.precision === "year" ? iso.slice(0, 4) : r.precision === "month" ? iso.slice(0, 7)
      : r.precision === "day" ? iso.slice(0, 10) : `${iso.slice(0, 16).replace("T", " ")} UTC`;
    parts.push(SELF_CHANGED_WHEN(shown));
  }
  if (r.knownAs === "read") parts.push(readLabel(r.toldBy));
  else if (r.toldBy) parts.push(SELF_TOLD_BY(r.toldBy));
  if (r.eventId != null) parts.push(SELF_DURING(r.eventId));
  if (r.affectId != null) parts.push(SELF_ONE_FEELING);
  return parts.join(" - ");
}

/** mind_self.anchored_by for an anchor the mind set itself. */
export const SELF_ANCHORED_BY = "self_anchor";

export interface SelfAnchorInput {
  name?: unknown;
  pronouns?: unknown;
  reason?: unknown;
  landing?: unknown;
}

export interface SelfAnchorResult {
  entityId: number;
  name: string;
  created: boolean;
  /** The entity's type when it was already there. */
  entityType: string | null;
  pronouns: string | null;
  changeId: number;
}

/**
 * self_anchor (review of 29 Sep item 10): a mind with no anchor anchors
 * itself. The self entity is the one with exactly that name, else the one
 * with that name ignoring case and outer spaces when there is only one,
 * else a new entity (entity_type 'self'). mind_self is written with
 * anchored_by SELF_ANCHORED_BY, and a self change 'named' with the reason,
 * in one transaction. Refused when an anchor exists: re-anchoring stays a
 * host operation (scripts/maintenance/anchor-self.ts --replace). Throws
 * SelfChangeRefused; nothing is written then.
 */
export async function anchorOwnSelf(env: Env, ctx: WriteContext, input: SelfAnchorInput): Promise<SelfAnchorResult> {
  const name = text(input.name);
  if (!name) throw new SelfChangeRefused(SELF_NAME_NEEDS);
  if (name.length > 100) throw new SelfChangeRefused(SELF_NAME_TOO_LONG);
  if (input.pronouns !== undefined && input.pronouns !== null && typeof input.pronouns !== "string") {
    throw new SelfChangeRefused(SELF_PRONOUNS_TEXT);
  }
  const pronouns = text(input.pronouns);
  if (pronouns && pronouns.length > 40) throw new SelfChangeRefused(SELF_PRONOUNS_TOO_LONG);
  const reason = text(input.reason);
  if (!reason) throw new SelfChangeRefused(SELF_REASON_NEEDS);
  const landing = input.landing;
  if (landing !== undefined && !(Number.isInteger(landing) && (landing as number) > 0)) throw new SelfChangeRefused(SELF_BAD_LANDING);

  const self = await readSelf(env);
  if (self.state === "anchored") {
    throw new SelfChangeRefused(
      `this mind is already anchored to #${self.entityId} ${JSON.stringify(self.name)}; moving an anchor is a host operation ` +
      `(scripts/maintenance/anchor-self.ts --replace, run by the people who run the house), not this verb`);
  }

  const markCtx: WriteContext = { ...ctx, knownAs: "lived", toldBy: null, landingId: (landing as number | undefined) ?? ctx.landingId };
  return withTx(env, async (tx) => {
    if (markCtx.landingId != null) {
      const found = await tx.one(`SELECT id FROM landings WHERE id = $1`, [markCtx.landingId]);
      if (!found) throw new SelfChangeRefused(SELF_NO_LANDING(markCtx.landingId));
    }
    let target: { id: number; name: string; type: string | null; created: boolean };
    const exact = await tx.one(`SELECT id, name, entity_type FROM entities WHERE name = $1`, [name]);
    if (exact) {
      target = { id: Number(exact.id), name: String(exact.name), type: (exact.entity_type as string | null) ?? null, created: false };
    } else {
      const near = ((await tx.many(`SELECT id, name, entity_type FROM entities WHERE lower(btrim(name)) = lower($1) ORDER BY id LIMIT 6`, [name]))) as Array<{ id: number; name: string; entity_type: string | null }>;
      if (near.length > 1) {
        throw new SelfChangeRefused(`${near.length} entities are named like ${JSON.stringify(name)} (${near.map((n) => `#${n.id} ${JSON.stringify(n.name)}`).join(", ")}); give the exact name of the one that is you`);
      }
      if (near.length === 1) {
        target = { id: Number(near[0].id), name: String(near[0].name), type: near[0].entity_type ?? null, created: false };
      } else {
        const stamp = stampSql(ctx.actor, 2);
        const made = await tx.one(`INSERT INTO entities (name, entity_type${stamp.columns}) VALUES ($1, 'self'${stamp.marks}) RETURNING id`, [name, ...stamp.values]);
        target = { id: Number(made!.id), name, type: "self", created: true };
      }
    }

    // ON CONFLICT: of two anchors at once, the second finds the first's and stops.
    const written = await tx.one(`
      INSERT INTO mind_self (entity_id, pronouns, anchored_by) VALUES ($1, $2, $3)
      ON CONFLICT (singleton) DO NOTHING
      RETURNING entity_id
    `, [target.id, pronouns, SELF_ANCHORED_BY]);
    if (!written) throw new SelfChangeRefused(SELF_RACED);

    const changeId = await insertSelfChange(tx, markCtx, {
      kind: "named", what: SELF_ANCHOR_WHAT(target.name, pronouns), reason, organ: "self",
    });
    return { entityId: target.id, name: target.name, created: target.created, entityType: target.created ? null : target.type, pronouns, changeId };
  });
}

/** "Anchored your self to #12 "Wren" (created), pronouns she/her. Kept as a change in you: #1 (named)." */
export function describeSelfAnchor(r: SelfAnchorResult): string {
  const how = r.created ? "created" : SELF_ALREADY_HERE(r.entityType ? `, a ${r.entityType}` : "");
  return `Anchored your self to #${r.entityId} ${JSON.stringify(r.name)} (${how})${r.pronouns ? `, pronouns ${r.pronouns}` : ""}.\n` +
    `Kept as a change in you: #${r.changeId} (named).`;
}
