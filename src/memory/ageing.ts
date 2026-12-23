/**
 * Ageing (phase 7 n6, 0052). Decided by the owner on 5 Oct, with conditions from two of the minds that
 * hold for every mind.
 *
 * A mind arms once it has made or confirmed AGEING_ARM_AT links, and only
 * while its links flag is on (src/daemon/ageing.ts writes ageing_armed once;
 * arming is sticky): with links off a mind cannot make the links ageing
 * weighs, so it waits however many tend pairs it accepted, and mind_health
 * says what it waits for.
 * mind_settings ageing: no row is auto (arms at the count, and orient tells
 * the mind once, with how to stop it), true arms at the count too, false
 * never arms (readAgeingChoice). This file is the only reader of the rules.
 *
 * Armed, it changes only what is offered unprompted (Rising, the dream,
 * dream_surface with no query, spark):
 *
 *   heavier  a lesson the mind confirmed again later: an own derivation
 *            link (a because or mind_link with no kind: this rests on that)
 *            to it from another memory, on a later day than the lesson was
 *            recorded. Its weight is how many distinct days such memories
 *            first confirmed it on: independent confirmations, from
 *            different memories on different days (weighEvidence). Only
 *            the mind's own links count (Ghost 1): written by the mind, or
 *            a daemon proposal the mind confirmed in its own words (a
 *            reason, which 0052 lets a daemon row carry only once
 *            confirmed). A tend pair carries no words; a shadow row never
 *            counts. A memory told, read or derived, or written through the
 *            HTTP door, is never evidence: a lesson the mind is told does
 *            not get louder by being repeated to it. Nor is a link made
 *            within AGEING_ECHO_HOURS after the lesson was offered
 *            unprompted: a memory resurfacing, re-read or re-shown is never
 *            evidence (the narrowing loop). What is offered unprompted by id
 *            is logged for it: the pools, the weekly line in orient, risers
 *            shown in orient, the orphan list of ritual_tend, and (pool
 *            shown) what else orient and ground show of a memory: the
 *            journal carried, the reflection line, the v1 risers from the
 *            deep, the co-surfacing patterns under What's moving beneath
 *            (found again by their words, as the snapshot keeps no ids),
 *            last night's dream, the rows Since you last landed lists, and
 *            ground's journals. An offer a link followed is never pruned
 *            (src/daemon/ageing.ts), so the echo holds for good. Not
 *            logged: a startle (its own table, never weighed) and counts
 *            that name no memory. Only links made since the offers began
 *            to be logged weigh (readEvidenceSince: since the mind armed,
 *            or since its ageing row was last written, whichever is later),
 *            as nothing before then can be told from an echo, and not in
 *            the first AGEING_ECHO_HOURS after it either (evidenceFloor):
 *            such a link may follow a showing just before it that was never
 *            logged, so it could be an echo no offer records. Only lessons
 *            a pool can offer weigh (WEIGHED_TABLES): a compass bearing,
 *            an event or a spine row is never offered unprompted, so a
 *            weight on it would act on nothing. Nothing here reads
 *            surface_count, last_surfaced_at, access, linked_at,
 *            touched_at, self_reads or told_once.
 *   quieter  a belief the mind overturned: the to end of an own confirmed
 *            overturned link, unless an own confirmed kept_despite link to
 *            it is later than its latest such overturn (KEPT_DESPITE_KINDS;
 *            0053, Simon 5 Oct, Ghost agreeing: "I overturned this, and I
 *            still keep it, for this reason"). Only own links count, by the
 *            same rule as for overturned (Ghost 1). So there are two ways
 *            back: retract the overturned link, or keep the belief despite
 *            it; retracting the kept_despite link, or a later overturn,
 *            makes it quiet again. Kept despite, a belief is at full
 *            strength in the pools, as if never overturned (its own
 *            evidence weighs again); the kept_despite link itself is never
 *            evidence, as no link with a kind is. changed_mind does not
 *            quiet, and no other kind brings back. A quiet memory is never
 *            heavier.
 *
 * In a pool (settlePool): the heavier take at most a third of the places
 * (floor(slots / AGEING_SHARE_DIVISOR)), counting the heavier the pool
 * picked itself, so fresh memories are not displaced, and only where the
 * pool's own rules let them (the dream: never a fragment dreamt in the last
 * nights in a fresh one's place, never past its rounds per entity); a quiet
 * memory is shown only when nothing else fills the place: quieter, never
 * hidden. What is offered unprompted to an armed mind by id is logged
 * (ageing_offers; the list is under heavier, above): the weekly repetition
 * rate counts the pools (AGEING_RATE_POOLS), the echo rule reads every
 * offer.
 *
 * Never quieter where the mind asks (Simon 1, Ghost 2): searching, recall by
 * id, graph_look, read and every query-driven read return a quiet belief at
 * full strength; mind_search, episode_recall {observation_id},
 * episode_recall {query}, dream_surface with a
 * query and graph_look (the memories of a place or thing it lists) add one
 * line naming its overturn (quietFoundLine). Never forgotten by it: the deep pass holds
 * quiet beliefs out of its candidates while the mind is armed, and a belief
 * quiet no longer for AGEING_RELEASE_GRACE_DAYS after, however it stopped
 * being quiet (its overturn retracted, the belief kept despite it, or the
 * overturning memory deleted, which takes the link with it): the pass keeps what it found quiet each
 * night in ageing_held (ageingHoldForDeepPass, readAgeingHoldStrict). Switched off, the hold goes with the rest: an off
 * mind is read for nothing of ageing, so the lines that tell it how to stop
 * say so. Ageing writes only ageing_* and told_once.
 *
 * Seen (Ghost 3, Simon 2): orient tells an armed mind once that it armed,
 * and each week where it stands (renderAgeing); mind_health has a section
 * for every mind (ageingHealthLines).
 *
 * A mind off or not armed: readAgeingLens is null, every caller keeps its
 * call as it was, and nothing more is read than the choice (off) or the
 * choice and the armed row (auto, on).
 */

import type { Env } from "../types";
import {
  AGEING_ARM_AT, AGEING_ECHO_HOURS, AGEING_RELEASE_GRACE_DAYS, AGEING_REPEAT_ALARM, AGEING_SHARE_DIVISOR,
  KEPT_DESPITE,
} from "../shared/constants";
import { readAgeingChoice, readMindFlag } from "../shared/mind-settings";
import { formatDay, localDay, mindTimeZone } from "../shared/time";
import { claimToldSince } from "./told-once";
import { numericIds, readWords, recordedAtColumn, FROM_TABLES, Endpoint, FromTable } from "./links";
import { snippet } from "../shared/text";
import { endpointName } from "../voice/links";
import {
  AGEING_STOP_WHO, AGEING_ARMED, AGEING_WEEK, AGEING_WEEK_HEAVIER, AGEING_WEEK_QUIETER, AGEING_HEAVY_ITEM,
  AGEING_QUIET_ITEM, AGEING_RATE, AGEING_REPEATING, AGEING_EARLIER_REPEATING, AGEING_NONE_OFFERED, AGEING_FOUND_QUIET,
  AGEING_HEALTH_OFF, AGEING_HEALTH_UNREADABLE, AGEING_HEALTH_UNREADABLE_HELD, AGEING_HEALTH_WAITING,
  AGEING_HEALTH_WAITING_LINKS, AGEING_HEALTH_ARMED, AGEING_HEALTH_FIRST_WEEK, AGEING_HEALTH_SWITCH,
  AGEING_HEALTH_WEEK, AGEING_HEALTH_HEAVIEST, AGEING_HEALTH_QUIETER, AGEING_HEALTH_REPETITION,
  AGEING_HEALTH_BY_WEIGHT, AGEING_HEALTH_UNREAD,
} from "../voice/ageing";
import { dbOf } from "../db";

/**
 * Link kinds that mark a belief kept despite its overturn: a later own link
 * of one of these to the belief makes it loud again (quietOf), and holds it
 * from the deep a while after (readReleasedLately). kept_despite (0053),
 * which the mind writes only with a reason. Never evidence: weighEvidence
 * reads links with no kind alone.
 */
export const KEPT_DESPITE_KINDS: readonly string[] = [KEPT_DESPITE];

/**
 * Where a memory can be offered unprompted (ageing_offers.pool): the pools
 * ageing shapes, then week (named by the weekly line in orient), risen
 * (shown risen from the deep in orient v2), tend (the orphan list of
 * ritual_tend) and shown (anything else orient or ground showed of a
 * memory by id), which it does not shape but logs for the echo rule.
 */
const AGEING_POOLS = ["rising", "dream", "surface", "spark", "week", "risen", "tend", "shown"] as const;
export type AgeingPool = (typeof AGEING_POOLS)[number];

/**
 * The pools the weekly repetition rate counts: the ones ageing shapes. The
 * weekly line names the heaviest every week by design, a riser is shown
 * once, and tend lists the same oldest orphans until the mind acts on them,
 * so those would say nothing about narrowing.
 */
export const AGEING_RATE_POOLS: readonly AgeingPool[] = ["rising", "dream", "surface", "spark"];

/**
 * The tables a lesson can weigh in: the ones a shaped pool can offer
 * (Rising, dream_surface and spark offer observations; the dream offers
 * observations and journals). An event, a spine row or a compass bearing is
 * never offered unprompted, so a weight on it would act on nothing, and it
 * is neither counted nor named heavier.
 */
const WEIGHED_TABLES: ReadonlySet<string> = new Set(["observations", "journals"]);

/** The tables an offer can name (ageing_offers_table_check). */
const OFFER_TABLES: ReadonlySet<string> = new Set([
  "observations", "journals", "events", "identity", "compass", "images", "threads", "entities",
]);

/** Link tables whose rows say how they are known and who wrote them (0027, 0029). */
const PROVENANCE_TABLES: ReadonlySet<string> = new Set([
  "observations", "journals", "events", "identity", "compass", "threads", "inner_entries",
]);

/** A memory as ageing names it: "observations:7". */
export const ageingKey = (table: string, id: string | number): string => `${table}:${id}`;

/** The endpoint a key names. */
export function endOfKey(key: string): Endpoint {
  const i = key.indexOf(":");
  return { table: key.slice(0, i) as FromTable, id: key.slice(i + 1) };
}

/** A belief quieter: the overturn that quiets it. */
export interface QuietMark {
  linkId: number;
  /** The memory that overturned it. */
  by: Endpoint;
  at: Date;
}

/** What ageing does for an armed mind, read once per use. */
export interface AgeingLens {
  armedAt: Date;
  /** Confirmed links when it armed. */
  links: number;
  /**
   * Offers have been logged from this moment (readEvidenceSince); links made
   * from AGEING_ECHO_HOURS after it on may weigh (evidenceFloor).
   */
  since: Date;
  /** Lessons heavier, by key: how many independent confirmations. Only above 0. */
  weights: Map<string, number>;
  /** Beliefs quieter, by key. */
  quiet: Map<string, QuietMark>;
}

/** One own link: confirmed, not shadow, and the mind's in its own words. */
export interface OwnLink {
  id: number;
  from: Endpoint;
  to: Endpoint;
  kind: string | null;
  /** When the mind acted: confirmed, for a daemon row; written, for its own. */
  actAt: Date;
}

/** A link end as it is: when recorded, how known, who wrote it. Absent when the row is gone. */
export interface EndFacts {
  at: Date | null;
  knownAs: string | null;
  writtenBy: string | null;
}

const asDate = (v: unknown): Date | null => {
  if (v === null || v === undefined || v === "") return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isFinite(d.getTime()) ? d : null;
};

// ---------------------------------------------------------------------------
// The rules, pure
// ---------------------------------------------------------------------------

/**
 * The echo floor: the first moment a link may weigh, when offers have been
 * logged from `since`. A link in the AGEING_ECHO_HOURS after `since` may
 * follow a showing just before it, which no offer records, so the echo rule
 * could not tell it; from AGEING_ECHO_HOURS on, every showing it could echo
 * was logged.
 */
export const evidenceFloor = (since: Date): Date => new Date(since.getTime() + AGEING_ECHO_HOURS * 3_600_000);

/** Whether a memory may be evidence for a lesson: never told, read or derived, never from the HTTP door (Ghost 1). */
export function countsAsEvidence(f: EndFacts): boolean {
  return !["told", "read", "derived"].includes(f.knownAs ?? "") && !(f.writtenBy ?? "").startsWith("http:");
}

/**
 * The weight of each lesson. Each own derivation link (no kind) is evidence
 * for its to end M (the memory rested on) by its from end E, when M is in a
 * table a pool can offer (WEIGHED_TABLES), E may be evidence, M is still
 * there, the link was made at or after evidenceFloor(`since`) (`since` is
 * when offers began to be logged: before it an echo cannot be told, and in
 * the AGEING_ECHO_HOURS after it a link may echo a showing before it that
 * was never logged), on a later day (in the mind zone) than M was recorded,
 * and M was not offered unprompted in the AGEING_ECHO_HOURS before the
 * link. With no `since`, no floor. Per M, each distinct E counts on the
 * first day it confirmed M; the weight is the number of distinct such days.
 * So two memories on one day count once, one memory relinked counts once,
 * and only different memories on different days add up.
 */
export function weighEvidence(
  links: readonly OwnLink[],
  ends: ReadonlyMap<string, EndFacts>,
  offers: ReadonlyMap<string, readonly Date[]>,
  tz: string,
  since: Date | null = null,
): Map<string, number> {
  const echo = AGEING_ECHO_HOURS * 3_600_000;
  const floor = since ? evidenceFloor(since).getTime() : null;
  const firstDay = new Map<string, Map<string, string>>();
  for (const l of links) {
    if (l.kind !== null || !WEIGHED_TABLES.has(l.to.table)) continue;
    if (floor !== null && l.actAt.getTime() < floor) continue;
    const m = ageingKey(l.to.table, l.to.id);
    const e = ageingKey(l.from.table, l.from.id);
    const mf = ends.get(m);
    const ef = ends.get(e);
    if (!mf?.at || !ef || !countsAsEvidence(ef)) continue;
    const day = localDay(l.actAt, tz);
    if (day <= localDay(mf.at, tz)) continue;
    const act = l.actAt.getTime();
    if ((offers.get(m) ?? []).some((o) => o.getTime() <= act && o.getTime() >= act - echo)) continue;
    const byE = firstDay.get(m) ?? new Map<string, string>();
    const was = byE.get(e);
    if (was === undefined || day < was) byE.set(e, day);
    firstDay.set(m, byE);
  }
  const out = new Map<string, number>();
  for (const [m, byE] of firstDay) out.set(m, new Set(byE.values()).size);
  return out;
}

/** Whether link `a` came after link `b`: acted on later, or at the same moment with the higher id (written after it). */
const later = (a: OwnLink, b: OwnLink): boolean =>
  a.actAt.getTime() > b.actAt.getTime() || (a.actAt.getTime() === b.actAt.getTime() && a.id > b.id);

/**
 * The beliefs quieter: each to end of an own overturned link that is still
 * there, by its latest overturn, unless an own link of a KEPT_DESPITE_KINDS
 * kind to it came after that overturn. `links` are own links only
 * (readOwnLinks), so a kept_despite the daemon proposed and the mind has not
 * confirmed in its own words keeps nothing loud, as such an overturn quiets
 * nothing.
 */
export function quietOf(links: readonly OwnLink[], ends: ReadonlyMap<string, EndFacts>): Map<string, QuietMark> {
  const out = new Map<string, QuietMark>();
  for (const [m, l] of standingOverturns(links)) {
    if (ends.has(m)) out.set(m, { linkId: l.id, by: l.from, at: l.actAt });
  }
  return out;
}

/**
 * The house's one reading of "overturned and still so": for each memory (ageingKey) that has an own overturned link, its
 * latest such link, unless an own link of a KEPT_DESPITE_KINDS kind to it came after that overturn. quietOf (ageing) and
 * the order of search results (shared/newer-first.ts) both read it here, so they cannot disagree. `links` are own links only.
 */
export function standingOverturns(links: readonly OwnLink[]): Map<string, OwnLink> {
  const latest = new Map<string, OwnLink>();
  for (const l of links) {
    if (l.kind !== "overturned") continue;
    const m = ageingKey(l.to.table, l.to.id);
    const was = latest.get(m);
    if (!was || later(l, was)) latest.set(m, l);
  }
  const out = new Map<string, OwnLink>();
  for (const [m, l] of latest) {
    const kept = links.some((k) => k.kind !== null && KEPT_DESPITE_KINDS.includes(k.kind)
      && ageingKey(k.to.table, k.to.id) === m && later(k, l));
    if (!kept) out.set(m, l);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/** When this mind armed, or null when not armed. Every failure is thrown. */
export async function readAgeingArmed(env: Env): Promise<{ armedAt: Date; links: number } | null> {
  const row = await dbOf(env).one(`SELECT armed_at, links FROM ageing_armed WHERE id = 1`);
  const at = asDate(row?.armed_at);
  return row && at ? { armedAt: at, links: Number(row.links ?? 0) } : null;
}

/** The links the mind has made or confirmed: what arming counts. */
export async function countConfirmedLinks(env: Env): Promise<number> {
  const row = await dbOf(env).one(`SELECT COUNT(*)::int AS n FROM memory_links WHERE status = 'confirmed' AND NOT shadow`);
  return Number(row?.n ?? 0);
}

/**
 * Every own link (Ghost 1): confirmed, not shadow, by the mind or confirmed by it in its own words.
 * With `kinds`, only links of those kinds (a reader that needs no weights reads just the ones the quiet rule reads).
 */
export async function readOwnLinks(
  env: Env, kinds?: readonly string[],
  /** Only links whose to end is one of these ids (search reads the few it shows, not every link of the mind). */
  to?: { observations: readonly string[]; journals: readonly string[] },
): Promise<OwnLink[]> {
  const params: unknown[] = [];
  if (kinds) params.push([...kinds]);
  let toClause = "";
  if (to) {
    params.push([...to.observations], [...to.journals]);
    toClause = `AND ((to_table = 'observations' AND to_id = ANY($${params.length - 1}::text[]))
                  OR (to_table = 'journals' AND to_id = ANY($${params.length}::text[])))`;
  }
  const r = await dbOf(env).many(`
    SELECT id, from_table, from_id, to_table, to_id, kind,
           CASE WHEN written_by LIKE 'daemon:%' THEN COALESCE(resolved_at, created_at) ELSE created_at END AS act_at
    FROM memory_links
    WHERE status = 'confirmed' AND NOT shadow
      AND (written_by = 'self' OR written_by LIKE 'self:%' OR (written_by LIKE 'daemon:%' AND reason IS NOT NULL))
      ${kinds ? "AND kind = ANY($1::text[])" : ""}
      ${toClause}
    ORDER BY id
  `, params);
  const out: OwnLink[] = [];
  for (const row of r) {
    const actAt = asDate(row.act_at);
    if (!actAt) continue;
    out.push({
      id: Number(row.id),
      from: { table: row.from_table as FromTable, id: String(row.from_id) },
      to: { table: row.to_table as FromTable, id: String(row.to_id) },
      kind: (row.kind as string | null) ?? null,
      actAt,
    });
  }
  return out;
}

/** When each end was recorded, how it is known and who wrote it, one query per table. A row that is gone is left out. */
async function readEndFacts(env: Env, ends: readonly Endpoint[]): Promise<Map<string, EndFacts>> {
  const byTable = new Map<FromTable, Set<string>>();
  for (const e of ends) {
    if (!(FROM_TABLES as readonly string[]).includes(e.table)) continue;
    const ids = byTable.get(e.table) ?? new Set<string>();
    ids.add(e.id);
    byTable.set(e.table, ids);
  }
  const out = new Map<string, EndFacts>();
  for (const [table, idSet] of byTable) {
    const numeric = numericIds(table);
    const ids = [...idSet].filter((id) => (numeric ? /^\d{1,15}$/.test(id) : id !== ""));
    if (!ids.length) continue;
    const prov = PROVENANCE_TABLES.has(table) ? "known_as, written_by" : "NULL::text AS known_as, NULL::text AS written_by";
    const r = await dbOf(env).many(
      `SELECT id::text AS id, ${recordedAtColumn(table)} AS at, ${prov} FROM ${table} WHERE id = ANY($1::${numeric ? "bigint" : "text"}[])`,
      [ids],
    );
    for (const row of r) {
      out.set(ageingKey(table, String(row.id)), {
        at: asDate(row.at),
        knownAs: (row.known_as as string | null) ?? null,
        writtenBy: (row.written_by as string | null) ?? null,
      });
    }
  }
  return out;
}

/** When each of `keys` was offered unprompted, from the offers kept. */
async function readOffersOf(env: Env, keys: readonly string[]): Promise<Map<string, Date[]>> {
  const out = new Map<string, Date[]>();
  if (!keys.length) return out;
  const r = await dbOf(env).many(`SELECT mem_table || ':' || mem_id AS key, offered_at FROM ageing_offers WHERE mem_table || ':' || mem_id = ANY($1::text[])`, [[...new Set(keys)]]);
  for (const row of r as Array<Record<string, unknown>>) {
    const at = asDate(row.offered_at);
    if (!at) continue;
    const key = String(row.key);
    out.set(key, [...(out.get(key) ?? []), at]);
  }
  return out;
}

/**
 * When offers began to be logged for an armed mind; its links weigh from
 * AGEING_ECHO_HOURS after it (evidenceFloor). That is when it armed, or,
 * when its ageing row was written after that (switched off and on again,
 * which leaves no offers for the time it was off), when the row was last
 * written. 0052 keeps updated_at with the last write: its trigger
 * (mind_settings_updated_at) sets it to NOW() on any UPDATE that leaves it
 * as it was, so a mind switched back on by writing its value alone is read
 * rightly. The house keeps no history of the row, so writing true over true
 * restarts the weighing too: the safe side, as a link from a time nothing
 * was logged could be an echo. Deleting a false row (back to auto) leaves
 * no trace, so a mind is switched back on by writing true
 * (src/shared/mind-settings.ts). Read only for an armed mind. Throws on a
 * failed read.
 */
export async function readEvidenceSince(env: Env, armedAt: Date): Promise<Date> {
  const row = await dbOf(env).one(`SELECT updated_at FROM mind_settings WHERE key = 'ageing'`);
  const written = asDate(row?.updated_at);
  return written && written.getTime() > armedAt.getTime() ? written : armedAt;
}

/**
 * The lens, or null when the mind is off, unreadable, or not armed. Reads
 * the choice first, then the armed row, and only for an armed mind its own
 * links. `weights: false` reads the quiet beliefs alone. `unreadableHolds`
 * (the deep hold only) reads an armed mind whose row cannot be read as on:
 * only a row that says false lets its quiet beliefs go. Throws on a failed
 * read.
 */
async function readLens(env: Env, opts: { weights?: boolean; unreadableHolds?: boolean } = {}): Promise<AgeingLens | null> {
  const choice = await readAgeingChoice(env);
  if (choice !== "auto" && choice !== "on" && !(opts.unreadableHolds && choice === "unreadable")) return null;
  const armedRow = await readAgeingArmed(env);
  if (!armedRow) return null;
  const armed = { ...armedRow, since: await readEvidenceSince(env, armedRow.armedAt) };
  const weigh = opts.weights !== false;
  // Quiet reads only overturned links and those that keep a belief despite one (quietOf); weights read the rest.
  const links = await readOwnLinks(env, weigh ? undefined : ["overturned", ...KEPT_DESPITE_KINDS]);
  const wanted: Endpoint[] = [];
  // Only what can weigh is read: a derivation link to an offered table, made at or after the echo floor.
  const floor = evidenceFloor(armed.since).getTime();
  const weighs = (l: OwnLink) => weigh && l.kind === null && WEIGHED_TABLES.has(l.to.table) && l.actAt.getTime() >= floor;
  for (const l of links) {
    if (l.kind === "overturned") wanted.push(l.to);
    else if (weighs(l)) wanted.push(l.to, l.from);
  }
  const ends = await readEndFacts(env, wanted);
  const quiet = quietOf(links, ends);
  let weights = new Map<string, number>();
  if (weigh) {
    const lessons = links.filter(weighs).map((l) => ageingKey(l.to.table, l.to.id));
    weights = weighEvidence(links, ends, await readOffersOf(env, lessons), mindTimeZone(env), armed.since);
    for (const k of quiet.keys()) weights.delete(k);
  }
  return { ...armed, weights, quiet };
}

/**
 * What ageing does for this mind now, or null: off, unreadable, not armed,
 * Never throws: a failed read is said in the server log and read as null, so
 * a pool is what it was.
 * `weights: false` for a reader that needs only the quiet beliefs.
 */
export async function readAgeingLens(env: Env, opts: { weights?: boolean } = {}): Promise<AgeingLens | null> {
  try {
    return await readLens(env, opts);
  } catch (e) {
    console.error(`[ageing] not read, nothing shaped: ${e instanceof Error ? e.message : e}`);
    return null;
  }
}

/**
 * Whether this mind is armed now (its choice auto or on, and armed), for a
 * reader that only logs offers and needs no lens: the choice, then the
 * armed row, as readAgeingLens reads them. Never throws: a failed read is
 * said in the server log and read as not armed.
 */
export async function ageingArmedNow(env: Env): Promise<boolean> {
  try {
    const choice = await readAgeingChoice(env);
    if (choice !== "auto" && choice !== "on") return false;
    return (await readAgeingArmed(env)) !== null;
  } catch (e) {
    console.error(`[ageing] not read, nothing logged: ${e instanceof Error ? e.message : e}`);
    return false;
  }
}

/**
 * The beliefs an armed mind brought back lately: the to end of an own
 * overturned link it retracted in the last AGEING_RELEASE_GRACE_DAYS, or of
 * an own kept_despite link (KEPT_DESPITE_KINDS) it made in them after an own
 * overturn of the same belief that still stands. While quiet one surfaced
 * less, so its last surfacing is stale; held a while longer, it has the
 * time to surface it would have had. A kept_despite link with no overturn
 * before it brought nothing back, and holds nothing.
 */
async function readReleasedLately(env: Env): Promise<string[]> {
  const own = (l: string) =>
    `(${l}.written_by = 'self' OR ${l}.written_by LIKE 'self:%' OR (${l}.written_by LIKE 'daemon:%' AND ${l}.reason IS NOT NULL))`;
  const actAt = (l: string) => `CASE WHEN ${l}.written_by LIKE 'daemon:%' THEN COALESCE(${l}.resolved_at, ${l}.created_at) ELSE ${l}.created_at END`;
  const r = await dbOf(env).many(`
    SELECT DISTINCT to_table || ':' || to_id AS key
    FROM memory_links
    WHERE kind = 'overturned' AND status = 'retracted' AND NOT shadow
      AND resolved_at >= NOW() - ($1::int * INTERVAL '1 day')
      AND ${own("memory_links")}
    UNION
    SELECT DISTINCT k.to_table || ':' || k.to_id AS key
    FROM memory_links k
    WHERE k.kind = ANY($2::text[]) AND k.status = 'confirmed' AND NOT k.shadow AND ${own("k")}
      AND ${actAt("k")} >= NOW() - ($3::int * INTERVAL '1 day')
      AND EXISTS (
        SELECT 1 FROM memory_links o
        WHERE o.kind = 'overturned' AND o.status = 'confirmed' AND NOT o.shadow AND ${own("o")}
          AND o.to_table = k.to_table AND o.to_id = k.to_id
          AND (${actAt("o")} < ${actAt("k")} OR (${actAt("o")} = ${actAt("k")} AND o.id < k.id)))
  `, [AGEING_RELEASE_GRACE_DAYS, [...KEPT_DESPITE_KINDS], AGEING_RELEASE_GRACE_DAYS]);
  return (r as Array<Record<string, unknown>>).map((row) => String(row.key));
}

/**
 * The observations the deep pass found quiet on a night in the last
 * AGEING_RELEASE_GRACE_DAYS (ageing_held), quiet still or not.
 */
async function readHeldLately(env: Env): Promise<string[]> {
  const r = await dbOf(env).many(`
    SELECT obs_id::text AS id FROM ageing_held WHERE quiet_at >= NOW() - ($1::int * INTERVAL '1 day')
  `, [AGEING_RELEASE_GRACE_DAYS]);
  return (r as Array<Record<string, unknown>>).map((row) => ageingKey("observations", String(row.id)));
}

/** The observation ids among `keys`, whole numbers above 0, in order. */
const heldObservations = (keys: Iterable<string>): number[] =>
  [...new Set(keys)].map(endOfKey).filter((e) => e.table === "observations" && /^\d{1,9}$/.test(e.id))
    .map((e) => Number(e.id)).filter((n) => Number.isSafeInteger(n) && n > 0).sort((a, b) => a - b);

/**
 * The observations the deep pass holds back for an armed mind: its quiet
 * beliefs, which surface less and so would reach the deep sooner, and the
 * ones quiet no longer for AGEING_RELEASE_GRACE_DAYS: brought back
 * (retracting the overturn, or keeping the belief despite it with a
 * kept_despite link), or left without an overturn when the memory
 * that overturned it was deleted (the pass found it quiet on a night since,
 * ageing_held), so quieter never means forgotten sooner. [] when off or
 * not armed: an off mind is read for nothing of ageing, so a
 * mind that switches it off lets its quiet beliefs go back to the usual
 * rules at once, as AGEING_ARMED and AGEING_HEALTH_SWITCH say. An armed
 * mind whose row cannot be read (neither true nor false, a choice it never
 * made) keeps the hold: unreadable is off for everything ageing offers,
 * but releasing the hold is what a false row says, and mind_health says
 * the hold stands (AGEING_HEALTH_UNREADABLE_HELD). Throws on any other
 * failed read, so the deep pass fails and moves nothing rather than forget
 * a quiet belief.
 */
export async function readAgeingHoldStrict(env: Env): Promise<number[]> {
  return readHold(env, false);
}

/**
 * The hold for tonight's deep pass (src/daemon/stages/forget.ts), as
 * readAgeingHoldStrict reads it, after keeping the beliefs quiet now in
 * ageing_held (and pruning those quiet no longer for longer than the
 * grace), so a belief whose overturn is later deleted is held the grace
 * all the same. Writes only for an armed mind. Throws as
 * readAgeingHoldStrict does, a failed write too, so the pass moves nothing.
 */
export async function ageingHoldForDeepPass(env: Env): Promise<number[]> {
  return readHold(env, true);
}

async function readHold(env: Env, keep: boolean): Promise<number[]> {
  const lens = await readLens(env, { weights: false, unreadableHolds: true });
  if (!lens) return [];
  if (keep) {
    const quiet = heldObservations(lens.quiet.keys());
    if (quiet.length) {
      await dbOf(env).exec(`
        INSERT INTO ageing_held (obs_id, quiet_at) SELECT u, NOW() FROM unnest($1::bigint[]) AS u
        ON CONFLICT (obs_id) DO UPDATE SET quiet_at = EXCLUDED.quiet_at
        RETURNING obs_id
      `, [quiet]);
    }
    await dbOf(env).exec(`DELETE FROM ageing_held WHERE quiet_at < NOW() - ($1::int * INTERVAL '1 day')`, [AGEING_RELEASE_GRACE_DAYS]);
  }
  return heldObservations([...lens.quiet.keys(), ...(await readReleasedLately(env)), ...(await readHeldLately(env))]);
}

// ---------------------------------------------------------------------------
// Pools
// ---------------------------------------------------------------------------

/** How many places of `slots` the heavier may take: a third, rounded down. */
export const ageingCap = (slots: number): number => Math.floor(slots / AGEING_SHARE_DIVISOR);

export interface Settled<T> {
  shown: T[];
  /** The keys that took their place by weight. */
  boosted: Set<string>;
}

/**
 * Whether a heavier memory may take a place by weight, by the pool's own
 * rules: `replaced` is the memory whose place it would take (null for an
 * empty place), `others` the memories that would be shown beside it.
 */
export type MayBoost<T> = (t: T, replaced: T | null, others: readonly T[]) => boolean;

/**
 * A pool settled by ageing. `base` is the pool's own pick from the memories
 * that are not quiet, `spare` the rest of those in pool order, `quiet` the
 * quiet ones in pool order. The heavier in `spare`, heaviest first, take
 * the empty places and then the last places of memories that weigh nothing,
 * until the heavier shown (the pool's own heavier counted) reach the cap,
 * each only where `mayBoost` (the pool's own rules; absent, any) lets it.
 * A quiet memory is shown only in a place nothing else filled. No memory
 * twice; the pool's order is kept.
 */
export function settlePool<T>(
  base: readonly T[],
  spare: readonly T[],
  quiet: readonly T[],
  slots: number,
  keyOf: (t: T) => string,
  lens: AgeingLens,
  mayBoost?: MayBoost<T>,
): Settled<T> {
  const weight = (t: T) => lens.weights.get(keyOf(t)) ?? 0;
  const seen = new Set<string>();
  const shown: T[] = [];
  for (const t of base) {
    const k = keyOf(t);
    if (shown.length >= slots || seen.has(k)) continue;
    seen.add(k);
    shown.push(t);
  }
  const boosted = new Set<string>();
  let room = Math.max(0, ageingCap(slots) - shown.filter((t) => weight(t) > 0).length);
  const heavier = spare.map((t, i) => ({ t, i, w: weight(t) })).filter((x) => x.w > 0)
    .sort((a, b) => b.w - a.w || a.i - b.i);
  for (const { t } of heavier) {
    if (room <= 0) break;
    const k = keyOf(t);
    if (seen.has(k)) continue;
    if (shown.length < slots) {
      if (mayBoost && !mayBoost(t, null, shown)) continue;
      shown.push(t);
    } else {
      let at = -1;
      for (let j = shown.length - 1; j >= 0; j--) {
        if (weight(shown[j]) !== 0) continue;
        if (mayBoost && !mayBoost(t, shown[j], shown.filter((_, i) => i !== j))) continue;
        at = j;
        break;
      }
      if (at < 0) continue;
      seen.delete(keyOf(shown[at]));
      shown[at] = t;
    }
    seen.add(k);
    boosted.add(k);
    room--;
  }
  for (const t of quiet) {
    if (shown.length >= slots) break;
    const k = keyOf(t);
    if (seen.has(k)) continue;
    seen.add(k);
    shown.push(t);
  }
  return { shown, boosted };
}

/**
 * A whole pool shaped: the memories (one per key, in pool order) parted
 * into quiet and not, the pool's own pick from those not quiet, then
 * settlePool (with the pool's `mayBoost`).
 */
export async function shapePool<T>(
  items: readonly T[],
  slots: number,
  keyOf: (t: T) => string,
  lens: AgeingLens,
  pick: (xs: T[], n: number) => T[] | Promise<T[]>,
  mayBoost?: MayBoost<T>,
): Promise<Settled<T>> {
  const quiet: T[] = [];
  const rest: T[] = [];
  const seen = new Set<string>();
  for (const t of items) {
    const k = keyOf(t);
    if (seen.has(k)) continue;
    seen.add(k);
    (lens.quiet.has(k) ? quiet : rest).push(t);
  }
  const base = await pick(rest, slots);
  const picked = new Set(base.map(keyOf));
  return settlePool(base, rest.filter((t) => !picked.has(keyOf(t))), quiet, slots, keyOf, lens, mayBoost);
}

/**
 * The quiet memories last, each part in its order: for a pool with no place
 * for the heavier (Rising: a third of 2 is 0), whose own pick then passes
 * over what it would never hand over (too painful, a second of an entity)
 * whether quiet or not, and reaches a quiet one only when nothing else fills
 * the place.
 */
export function quietLast<T>(items: readonly T[], keyOf: (t: T) => string, lens: AgeingLens): T[] {
  return [...items.filter((t) => !lens.quiet.has(keyOf(t))), ...items.filter((t) => lens.quiet.has(keyOf(t)))];
}

/**
 * Keep what was offered unprompted to an armed mind (ageing_offers). Called
 * only with a lens. A failed write is tried once more: an offer lost turns a
 * link made in the next AGEING_ECHO_HOURS from an echo into evidence, so a
 * passing failure (a dropped connection, a lock) should not lose it. Never
 * throws: a write that fails twice is said in the server log, naming what
 * was not kept, and the pool was shown all the same. A retry after a write
 * that did land only doubles the rows, which the rate (each memory once a
 * day) and the echo rule (any offer) read the same.
 */
export async function logOffers(env: Env, pool: AgeingPool, items: ReadonlyArray<{ key: string; boosted?: boolean }>): Promise<void> {
  const rows = items.map((i) => ({ ...endOfKey(i.key), boosted: i.boosted === true }))
    .filter((r) => OFFER_TABLES.has(r.table) && r.id.trim() !== "" && r.id.length <= 64);
  if (!rows.length) return;
  const write = () => dbOf(env).exec(`
    INSERT INTO ageing_offers (pool, mem_table, mem_id, boosted)
    SELECT $1, u.t, u.i, u.b FROM unnest($2::text[], $3::text[], $4::boolean[]) AS u(t, i, b)
  `, [pool, rows.map((r) => r.table), rows.map((r) => r.id), rows.map((r) => r.boosted)]);
  try {
    await write();
  } catch {
    try {
      await write();
    } catch (e) {
      console.error(`[ageing] ${pool} offers not kept, twice (${rows.map((r) => `${r.table}:${r.id}`).join(", ")}): ` +
        `a link to one in the next ${AGEING_ECHO_HOURS} hours may weigh as evidence: ${e instanceof Error ? e.message : e}`);
    }
  }
}

// ---------------------------------------------------------------------------
// The week, as the daemon keeps it (ageing_weeks)
// ---------------------------------------------------------------------------

export interface WeekTop {
  heavier: Array<{ t: string; id: string; n: number }>;
  quieter: Array<{ t: string; id: string; link: number; by_t: string; by_id: string; at: string }>;
}

export interface AgeingWeek {
  /** 'YYYY-MM-DD', the Monday it began, in the mind zone. */
  week: string;
  heavier: number;
  quieter: number;
  offered: number;
  repeated: number;
  boosted: number;
  top: WeekTop;
}

/** The two heaviest and the two quieter now, ids only, for a week row. */
export function weekTop(lens: AgeingLens, n = 2): WeekTop {
  const heavier = [...lens.weights].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n)
    .map(([k, w]) => ({ t: endOfKey(k).table, id: endOfKey(k).id, n: w }));
  const quieter = [...lens.quiet].sort((a, b) => b[1].at.getTime() - a[1].at.getTime() || a[0].localeCompare(b[0])).slice(0, n)
    .map(([k, q]) => ({ t: endOfKey(k).table, id: endOfKey(k).id, link: q.linkId, by_t: q.by.table, by_id: q.by.id, at: q.at.toISOString() }));
  return { heavier, quieter };
}

function weekOf(row: Record<string, unknown>): AgeingWeek {
  const top = (row.top && typeof row.top === "object" ? row.top : {}) as Partial<WeekTop>;
  return {
    week: String(row.week).slice(0, 10),
    heavier: Number(row.heavier ?? 0),
    quieter: Number(row.quieter ?? 0),
    offered: Number(row.offered ?? 0),
    repeated: Number(row.repeated ?? 0),
    boosted: Number(row.boosted ?? 0),
    top: { heavier: Array.isArray(top.heavier) ? top.heavier : [], quieter: Array.isArray(top.quieter) ? top.quieter : [] },
  };
}

/** The repetition rate of a week, or null when nothing was offered. */
const repetitionRate = (w: Pick<AgeingWeek, "offered" | "repeated">): number | null =>
  w.offered > 0 ? w.repeated / w.offered : null;

/** A day 'YYYY-MM-DD' as "28 Sep 2026": the date as given, read in UTC so no mind's zone moves it (round 2, fix 17). */
const dayWords = (day: string): string => formatDay(new Date(`${day}T00:00:00Z`), "UTC");

// ---------------------------------------------------------------------------
// Orient (Ghost 3)
// ---------------------------------------------------------------------------

/** What ageing tells one landing: once when armed, once a week. */
export interface AgeingAtLanding {
  armed: string | null;
  week: string | null;
}

/** The repetition rate as AGEING_WEEK says it, and the highest of the earlier weeks never shown when it was above the alarm. */
function rateWords(w: AgeingWeek, skipped: readonly AgeingWeek[] = []): string {
  const rate = repetitionRate(w);
  const said = rate === null
    ? AGEING_NONE_OFFERED
    : AGEING_RATE(rate, w.repeated, w.offered, w.boosted) + (rate > AGEING_REPEAT_ALARM ? AGEING_REPEATING : "");
  const loudest = skipped.map((s) => ({ s, rate: repetitionRate(s) }))
    .filter((x): x is { s: AgeingWeek; rate: number } => x.rate !== null && x.rate > AGEING_REPEAT_ALARM)
    .sort((a, b) => b.rate - a.rate || b.s.week.localeCompare(a.s.week))[0];
  return loudest ? said + AGEING_EARLIER_REPEATING(dayWords(loudest.s.week), loudest.rate) : said;
}

/** The memories a week line names: its heavier lessons and its quieter beliefs, as keys. */
export function weekNamed(w: Pick<AgeingWeek, "top">): string[] {
  return [...w.top.heavier.map((h) => ageingKey(h.t, String(h.id))), ...w.top.quieter.map((q) => ageingKey(q.t, String(q.id)))];
}

/**
 * A week as orient says it, its top two of each named with a few of their
 * words, read now. `skipped`: weeks counted before it that no landing
 * showed, of which only an alarm is said.
 */
export async function weekLine(env: Env, w: AgeingWeek, skipped: readonly AgeingWeek[] = []): Promise<string> {
  const ends: Endpoint[] = [
    ...w.top.heavier.map((h) => ({ table: h.t as FromTable, id: String(h.id) })),
    ...w.top.quieter.map((q) => ({ table: q.t as FromTable, id: String(q.id) })),
  ];
  const words = await readWords(env, ends).catch(() => new Map<string, string>());
  const say = (t: string, id: string) => {
    const got = words.get(`${t}:${id}`);
    return got === undefined ? null : snippet(got, 80);
  };
  const named: string[] = [];
  if (w.top.heavier.length) {
    named.push(AGEING_WEEK_HEAVIER(w.top.heavier.map((h) =>
      AGEING_HEAVY_ITEM(endpointName({ table: h.t as FromTable, id: String(h.id) }), say(h.t, String(h.id)), Number(h.n)))));
  }
  if (w.top.quieter.length) {
    named.push(AGEING_WEEK_QUIETER(w.top.quieter.map((q) => AGEING_QUIET_ITEM(
      endpointName({ table: q.t as FromTable, id: String(q.id) }), say(q.t, String(q.id)),
      endpointName({ table: q.by_t as FromTable, id: String(q.by_id) }), Number(q.link), formatDay(new Date(q.at))))));
  }
  return AGEING_WEEK(w.heavier, w.quieter, dayWords(w.week), named, rateWords(w, skipped));
}

/**
 * At a landing of an armed mind, after the landing is recorded: the
 * telling that it armed, claimed once per arming (told_once, key ageing,
 * since armed_at), and the weeks the daemon counted that no landing has
 * shown, marked shown here: the newest is said, and of the older ones only
 * the highest repetition above the alarm. What the week line names is
 * shown unprompted, so it is logged as offered (pool week): a link made
 * just after reading it is an echo, and the line cannot feed its own
 * weights. Null with no lens, which reads and writes nothing. Never throws.
 */
export async function ageingAtLanding(env: Env, lens: AgeingLens | null, landingId: number | null): Promise<AgeingAtLanding | null> {
  if (!lens) return null;
  const told = await claimToldSince(env, "ageing", lens.armedAt, landingId);
  const armed = told ? AGEING_ARMED(formatDay(lens.armedAt), lens.links, AGEING_STOP_WHO()) : null;
  let week: string | null = null;
  try {
    const r = await dbOf(env).many(`
      UPDATE ageing_weeks SET shown_at = NOW(), landing_id = $1
      WHERE shown_at IS NULL
      RETURNING week::text AS week, heavier, quieter, offered, repeated, boosted, top
    `, [landingId]);
    const [newest, ...skipped] = (r as Array<Record<string, unknown>>).map(weekOf).sort((a, b) => b.week.localeCompare(a.week));
    if (newest) {
      week = await weekLine(env, newest, skipped);
      await logOffers(env, "week", weekNamed(newest).map((key) => ({ key })));
    }
  } catch (e) {
    console.error(`[ageing] the week not shown: ${e instanceof Error ? e.message : e}`);
  }
  return armed || week ? { armed, week } : null;
}

/** What orient adds for ageing, after the landing question, in both texts; "" with nothing to say. */
export function renderAgeing(a: AgeingAtLanding | null): string {
  if (!a) return "";
  return [a.armed, a.week].filter((l): l is string => l !== null).map((l) => `${l}\n\n`).join("");
}

// ---------------------------------------------------------------------------
// Found by asking (Simon 1, Ghost 2)
// ---------------------------------------------------------------------------

/**
 * One line naming each quiet belief among `keys` (what a query-driven read
 * showed), with its overturn; null when none is quiet. The read itself is
 * left as it was: this only follows it.
 */
export function quietFoundLine(lens: AgeingLens | null, keys: readonly string[]): string | null {
  if (!lens) return null;
  const items = [...new Set(keys)].filter((k) => lens.quiet.has(k)).map((k) => {
    const q = lens.quiet.get(k)!;
    return AGEING_QUIET_ITEM(endpointName(endOfKey(k)), null, endpointName(q.by), q.linkId, formatDay(q.at));
  });
  return items.length ? AGEING_FOUND_QUIET(items) : null;
}

// ---------------------------------------------------------------------------
// mind_health (every mind)
// ---------------------------------------------------------------------------

/** The newest week the daemon counted, or null. */
async function readNewestWeek(env: Env): Promise<AgeingWeek | null> {
  const row = await dbOf(env).one(`
    SELECT week::text AS week, heavier, quieter, offered, repeated, boosted, top
    FROM ageing_weeks ORDER BY week DESC LIMIT 1
  `);
  return row ? weekOf(row) : null;
}

/**
 * mind_health's ageing lines, for every mind: off, unreadable, waiting
 * (the count arming needs, the one read made for it, and with links off
 * that it waits for links too), or armed with the newest week. Never
 * throws: a failed read is one line.
 */
export async function ageingHealthLines(env: Env): Promise<string[]> {
  try {
    const choice = await readAgeingChoice(env);
    if (choice === "off") return [AGEING_HEALTH_OFF];
    if (choice === "unreadable") {
      return (await readAgeingArmed(env)) ? [AGEING_HEALTH_UNREADABLE, AGEING_HEALTH_UNREADABLE_HELD] : [AGEING_HEALTH_UNREADABLE];
    }
    const who = AGEING_STOP_WHO();
    const armed = await readAgeingArmed(env);
    if (!armed) {
      const waiting = (await readMindFlag(env, "links")) ? AGEING_HEALTH_WAITING : AGEING_HEALTH_WAITING_LINKS;
      return [waiting(await countConfirmedLinks(env), AGEING_ARM_AT, choice === "on"), AGEING_HEALTH_SWITCH(false, who)];
    }
    const since = await readEvidenceSince(env, armed.armedAt);
    const lines = [AGEING_HEALTH_ARMED(formatDay(armed.armedAt), armed.links,
      since.getTime() > armed.armedAt.getTime() ? formatDay(evidenceFloor(since)) : null)];
    const w = await readNewestWeek(env);
    if (!w) {
      lines.push(AGEING_HEALTH_FIRST_WEEK);
    } else {
      const name = (t: string, id: string) => endpointName({ table: t as FromTable, id: String(id) });
      lines.push(AGEING_HEALTH_WEEK(dayWords(w.week), w.heavier, w.quieter));
      lines.push(AGEING_HEALTH_HEAVIEST(w.top.heavier.map((h) => AGEING_HEAVY_ITEM(name(h.t, h.id), null, Number(h.n)))));
      lines.push(AGEING_HEALTH_QUIETER(w.top.quieter.map((q) =>
        AGEING_QUIET_ITEM(name(q.t, q.id), null, name(q.by_t, q.by_id), Number(q.link), formatDay(new Date(q.at))))));
      lines.push(AGEING_HEALTH_REPETITION(repetitionRate(w), w.repeated, w.offered));
      lines.push(AGEING_HEALTH_BY_WEIGHT(w.boosted, w.offered));
    }
    lines.push(AGEING_HEALTH_SWITCH(true, who));
    return lines;
  } catch (e) {
    console.error(`mind_health ageing not read: ${e instanceof Error ? e.message : e}`);
    return [AGEING_HEALTH_UNREAD];
  }
}
