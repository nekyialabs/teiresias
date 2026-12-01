/**
 * The cue's name hint (docs/cue.md, "The name hint").
 *
 * The memory cue tries to say, from a message's meaning, which memory bears on it, and it has to be right when it says so. A hint makes
 * a smaller promise: the message names a thing the mind keeps, here is the pointer. One line, at most three things, in the order the
 * message first names them: each one's name, its kind, how much is kept on it, and when it was last touched. No memory text, no ranking,
 * no similarity score, and no embedder: finding a name needs no meaning (the night's name scanner, memory/name-scan.ts, the same one
 * the structure lane's anchors come from), so code decides it alone, and the mind decides whether a pointer is worth opening.
 *
 * It is a mode of the cue, chosen per mind (mind_settings 'cue_mode' = "hint", set by hand like 'cue_journals'; default "memory", which
 * is the cue as it was). In hint mode the memory lines are not produced at all. The cue switch still has to be on.
 *
 *   once a thing per session   the cue's own seen set (cue-seen.ts), under the key `thing-<id>`, beside the memory ids it holds.
 *   the "always here" list     mind_settings 'cue_hint_always_here', a JSON array of names (any name or alias of the thing, as the scanner
 *                              compares names) and thing ids: things that never hint (the person the mind lives with, the house).
 *   the mind's own self        skipped by the scanner, as it is everywhere.
 *   the shown log              one row of cue_hint_shown (migration 0018) per hint shown: the thing, a hash of the session, the time.
 *                              A separate statement after the answer, like the daily count, never able to change it.
 *
 * A dry run (the route's `mode: "hint"`) shows what hint mode would print for a message, and writes, marks and counts nothing.
 */

import { createHash } from "node:crypto";

import { dbOf } from "../db";
import type { Env } from "../types";
import { loadScanThings } from "../memory/name-links";
import { buildNameScanner, nameKey, type NameHit, type ScanOptions, type ScanThing } from "../memory/name-scan";
import { CUE_HINT_HEADER, CUE_HINT_INDEX_HEADER, CUE_HINT_ITEM, CUE_HINT_LINE, CUE_HINT_TOPIC_ITEM } from "../voice/cue";
import {
  CUE_HINT_ALWAYS_HERE_MAX, CUE_HINT_MAX, CUE_HINT_NAME_CHARS, CUE_HINT_SHOWN_KEEP_DAYS, CUE_INDEX_HINT_TOPICS, CUE_MODE_DEFAULT, CUE_MODES,
  type CueMode,
} from "./cue-defaults";
import { commonEnglish } from "./common-english";
import { indexOn, readIndexTopics, topicKey, topicsIn, type IndexTopic } from "./cue-index";
import { CUE_JOURNAL_LIVE, CUE_OBSERVATION_LIVE } from "./cue-live";
import { errClass } from "./err-class";
import { readMindFlag, readMindSettingJson } from "./mind-settings";
import { localDay, mindTimeZone } from "./time";

/** The key a thing has in the cue's seen set. */
export const hintKey = (thingId: number): string => `thing-${thingId}`;

// ---------------------------------------------------------------------------
// The two settings
// ---------------------------------------------------------------------------

/** A stored value as a mode: one of the two words, else the default (a junk row is the house's choice, not a failure). */
export function parseCueMode(raw: unknown): CueMode {
  return typeof raw === "string" && (CUE_MODES as readonly string[]).includes(raw) ? (raw as CueMode) : CUE_MODE_DEFAULT;
}

/** The mind's mode. A missing row, a junk value and a read that fails are all the default: the mode only chooses what the cue prints. */
export async function readCueMode(env: Env): Promise<CueMode> {
  try {
    return parseCueMode(await readMindSettingJson<unknown>(env, "cue_mode"));
  } catch (e) {
    console.error(`[cue] cue_mode not read (${errClass(e)}); using ${CUE_MODE_DEFAULT}`);
    return CUE_MODE_DEFAULT;
  }
}

/** The things that never hint: names as the scanner compares them (nameKey), and thing ids. */
export interface AlwaysHere {
  names: ReadonlySet<string>;
  ids: ReadonlySet<number>;
}

/** A stored value as the list: an array's strings (as names) and whole numbers (as thing ids), at most CUE_HINT_ALWAYS_HERE_MAX; anything else is no list. */
export function parseAlwaysHere(raw: unknown): AlwaysHere {
  const names = new Set<string>();
  const ids = new Set<number>();
  if (Array.isArray(raw)) {
    for (const entry of raw.slice(0, CUE_HINT_ALWAYS_HERE_MAX)) {
      if (typeof entry === "string") {
        const key = nameKey(entry);
        if (key) names.add(key);
      } else if (typeof entry === "number" && Number.isSafeInteger(entry) && entry > 0) ids.add(entry);
    }
  }
  return { names, ids };
}

/**
 * The mind's "always here" list. A missing row is no list. A read that FAILS throws, and the hint then answers `error` and says nothing: a
 * list that could not be read is not an empty list, and the person the mind lives with must never be hinted because a read failed.
 */
export async function readAlwaysHere(env: Env): Promise<AlwaysHere> {
  return parseAlwaysHere(await readMindSettingJson<unknown>(env, "cue_hint_always_here"));
}

// ---------------------------------------------------------------------------
// Finding the names: the one place the name scanner is called
// ---------------------------------------------------------------------------

export interface NamesFound {
  /** The things the message names, in the order it first names them (the scanner skips the mind's self, and short, common and shared names). */
  hits: NameHit[];
  /** The names the scanner skipped, with its reason. */
  skipped: Array<{ name: string; reason: string }>;
  /** Every live thing as the scanner read it, by id: the names and aliases the always-here list is compared with. */
  things: ReadonlyMap<number, ScanThing>;
}

/**
 * The things a message names, with the night's name scanner. This is the only call of the scanner in the hint. The mind's allow list
 * (name_allow, read with the things) is passed as the night, the dry run and the structure lane pass it, so all of them agree; `options`
 * given by a caller are laid over it.
 */
export async function namesIn(env: Env, message: string, options?: ScanOptions): Promise<NamesFound> {
  const { things, allow } = await loadScanThings(dbOf(env));
  const scan = buildNameScanner(things, { allow, ...options }).scan(message);
  return {
    hits: scan.things,
    skipped: scan.skipped.map((s) => ({ name: s.name, reason: s.reason })),
    things: new Map(things.map((t) => [t.id, t])),
  };
}

// ---------------------------------------------------------------------------
// What is kept on a thing
// ---------------------------------------------------------------------------

export interface ThingFacts {
  id: number;
  name: string;
  type: string;
  /** How many of the mind's live memories are on it or about it (see readFacts). */
  kept: number;
  /** The newest of those memories' own days (the mind's local day), or null when none has a date. */
  lastTouched: string | null;
}

/** A thing's name on one line, cut to CUE_HINT_NAME_CHARS (with an ellipsis): a pointer stays short, and well inside what the hook prints. */
function cutName(name: string): string {
  const flat = name.replace(/\s+/g, " ").trim();
  const chars = [...flat];
  return chars.length <= CUE_HINT_NAME_CHARS ? flat : `${chars.slice(0, CUE_HINT_NAME_CHARS - 1).join("").trimEnd()}…`;
}

/**
 * For these things: the canonical name, the kind (entity_type), how much is kept on each, and when it was last touched. Read-only, ids and
 * numbers only: no memory's words are read.
 *
 * Kept is the count of distinct live memories that are filed on the thing (observations with its entity_id) or linked to it (memory_entities,
 * confirmed rows only, role about or mentions; read only while the `links` switch is on, as every other reader of those rows does). An
 * observation or a journal counts when it is live as the cue means it (cue-live.ts); a linked row of any other kind counts as it stands.
 * Last touched is the newest day among the observations (added or edited) and journals counted: a row's own day, so a night's linking of
 * an old memory does not make the thing look touched. A linked row of another kind gives it no date.
 */
export async function readFacts(env: Env, ids: readonly number[]): Promise<Map<number, ThingFacts>> {
  const out = new Map<number, ThingFacts>();
  if (!ids.length) return out;
  const db = dbOf(env);
  const zone = mindTimeZone(env);
  const entities = await db.many<{ id: number; name: string; entity_type: string }>(
    `SELECT id, name, entity_type FROM entities WHERE id = ANY($1::int[])`, [[...ids]]);
  const linksOn = await readMindFlag(env, "links");
  // The cast on mem_id is guarded by its CASE: threads and tensions have text ids, and a cast that met one would be an error.
  const NUMERIC = `m.mem_id ~ '^[0-9]{1,9}$'`;
  const counts = await db.many<{ entity_id: number; kept: number | string; last: Date | string | null }>(
    `SELECT entity_id, count(*) AS kept, max(at) AS last FROM (
       SELECT entity_id, t, mid, max(at) AS at FROM (
         SELECT entity_id, 'observations'::text AS t, id::text AS mid, GREATEST(added_at, touched_at) AS at
           FROM observations WHERE entity_id = ANY($1::int[]) AND ${CUE_OBSERVATION_LIVE}
         UNION ALL
         SELECT m.entity_id, 'observations'::text, m.mem_id, o.at
           FROM memory_entities m
           JOIN (SELECT id, GREATEST(added_at, touched_at) AS at FROM observations WHERE ${CUE_OBSERVATION_LIVE}) o
             ON o.id = CASE WHEN ${NUMERIC} THEN m.mem_id::int END
          WHERE $2::boolean AND m.mem_table = 'observations' AND m.status = 'confirmed' AND m.entity_id = ANY($1::int[])
         UNION ALL
         SELECT m.entity_id, 'journals'::text, m.mem_id, j.at
           FROM memory_entities m
           JOIN (SELECT id, created_at AS at FROM journals WHERE ${CUE_JOURNAL_LIVE}) j
             ON j.id = CASE WHEN ${NUMERIC} THEN m.mem_id::int END
          WHERE $2::boolean AND m.mem_table = 'journals' AND m.status = 'confirmed' AND m.entity_id = ANY($1::int[])
         UNION ALL
         SELECT m.entity_id, m.mem_table, m.mem_id, NULL::timestamptz
           FROM memory_entities m
          WHERE $2::boolean AND m.mem_table NOT IN ('observations', 'journals') AND m.status = 'confirmed' AND m.entity_id = ANY($1::int[])
       ) u GROUP BY entity_id, t, mid
     ) d GROUP BY entity_id`,
    [[...ids], linksOn]);
  const byEntity = new Map(counts.map((c) => [Number(c.entity_id), c]));
  for (const e of entities) {
    const c = byEntity.get(Number(e.id));
    const last = c?.last ? new Date(c.last) : null;
    out.set(Number(e.id), {
      id: Number(e.id), name: cutName(String(e.name)), type: String(e.entity_type), kept: Number(c?.kept ?? 0),
      lastTouched: last && !Number.isNaN(last.getTime()) ? localDay(last, zone) : null,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// The hint
// ---------------------------------------------------------------------------

export interface HintSkip {
  /** The name as the message has it, or for a topic its label. */
  name: string;
  /** The scanner's reason (short, common, shared, self), or the hint's own: always-here, already-shown, nothing-kept, beyond-max. */
  reason: string;
  /** Set for a topic of the index (cue_index) that the message pointed at and that was left out. */
  topic?: true;
}

/** A topic of the index (cue_index) that a message points at, as the hint shows it. */
export interface TopicPointer {
  /** Its key in the seen set (topicKey: by its label). */
  key: string;
  /** Its place in the index tonight, 1 the largest. */
  id: number;
  label: string;
  /** How many memories it holds, and how many of them are journals. */
  kept: number;
  journals: number;
  /** The last day one of its memories was touched, or null. */
  lastTouched: string | null;
  /** Its words that the message holds. */
  shared: string[];
}

export interface HintResult {
  /** The things to point at: at most CUE_HINT_MAX, in the order the message first names them. */
  things: ThingFacts[];
  /**
   * Only with the index on (cue_index): the topics the message points at, after the things, at most CUE_INDEX_HINT_TOPICS and never more
   * than CUE_HINT_MAX pointers in all. Absent with the index off, so the hint is then exactly what it was.
   */
  topics?: TopicPointer[];
  skipped: HintSkip[];
  /** The header and the one line of pointers (a second for topics), or "" when there are none. */
  text: string;
}

export interface HintRequest {
  message: string;
  /** The keys (hintKey) already shown in this session; none for a dry run, which reads no one's seen set. */
  seen?: ReadonlySet<string>;
  /** Options for the name scanner, handed to it as they are (see namesIn). */
  scanOptions?: ScanOptions;
  /** Tests: the always-here list, in place of the mind's stored one. */
  alwaysHere?: AlwaysHere;
  /** Tests: whether the index is on, in place of the mind's cue_index switch. */
  index?: boolean;
}

/**
 * The text a mind reads for these things: the header and one line, or "" for none. With topics (the index on, and the message pointing at
 * one), the header says topics too, and the topics have a line of their own after the things'.
 */
export function hintText(things: readonly ThingFacts[], topics: readonly TopicPointer[] = []): string {
  if (!things.length && !topics.length) return "";
  const thingLine = things.length ? CUE_HINT_LINE(things.map((t) => CUE_HINT_ITEM(t.name, t.type, t.kept, t.lastTouched))) : "";
  if (!topics.length) return CUE_HINT_HEADER + thingLine;
  return CUE_HINT_INDEX_HEADER + thingLine + CUE_HINT_LINE(topics.map((t) => CUE_HINT_TOPIC_ITEM(t.label, t.kept, t.lastTouched)));
}

/** The index's topics, or none when they cannot be read: a failed read costs the topics, never the names. */
async function topicsOrNone(env: Env): Promise<IndexTopic[]> {
  try {
    return await readIndexTopics(env);
  } catch (e) {
    console.error(`[cue] index topics not read (${errClass(e)}); the hint names things only`);
    return [];
  }
}

/**
 * What hint mode prints for a message. Read-only: it marks nothing seen and writes nothing (the cue does both after, when it is live).
 * A thing is left out, and said why in `skipped`, when it is on the always-here list, was already shown in the session (`seen`), or has
 * nothing kept on it; and the third thing onward are left out as `beyond-max`. The order is the message's: first named, first shown.
 */
export async function hintFor(env: Env, request: HintRequest): Promise<HintResult> {
  const { hits, skipped: scanSkipped, things } = await namesIn(env, request.message, request.scanOptions);
  const skipped: HintSkip[] = scanSkipped.map((s) => ({ name: s.name, reason: s.reason }));
  const always = request.alwaysHere ?? (await readAlwaysHere(env));
  const seen = request.seen ?? new Set<string>();
  const candidates: NameHit[] = [];
  for (const hit of hits) {
    const thing = things.get(hit.id);
    const names = [thing?.name, ...(thing?.aliases ?? []), ...hit.names].filter((n): n is string => typeof n === "string");
    if (always.ids.has(hit.id) || names.some((n) => always.names.has(nameKey(n)))) skipped.push({ name: hit.names[0], reason: "always-here" });
    else if (seen.has(hintKey(hit.id))) skipped.push({ name: hit.names[0], reason: "already-shown" });
    else candidates.push(hit);
  }
  const facts = await readFacts(env, candidates.map((c) => c.id));
  const kept: ThingFacts[] = [];
  for (const hit of candidates) {
    const f = facts.get(hit.id);
    if (!f || f.kept < 1) skipped.push({ name: hit.names[0], reason: "nothing-kept" });
    else if (kept.length >= CUE_HINT_MAX) skipped.push({ name: hit.names[0], reason: "beyond-max" });
    else kept.push(f);
  }
  if (!(request.index ?? (await indexOn(env)))) return { things: kept, skipped, text: hintText(kept) };

  // The index's topics (cue_index): the words of a topic the message holds, after the names, in what room the names left.
  const room = Math.max(0, Math.min(CUE_INDEX_HINT_TOPICS, CUE_HINT_MAX - kept.length));
  const topics: TopicPointer[] = [];
  for (const { topic, shared } of topicsIn(request.message, await topicsOrNone(env), commonEnglish())) {
    const key = topicKey(topic.label);
    if (seen.has(key)) skipped.push({ name: topic.label, reason: "already-shown", topic: true });
    else if (topics.length >= room) skipped.push({ name: topic.label, reason: "beyond-max", topic: true });
    else topics.push({ key, id: topic.id, label: topic.label, kept: topic.memories, journals: topic.journals, lastTouched: topic.lastDay, shared });
  }
  return { things: kept, topics, skipped, text: hintText(kept, topics) };
}

// ---------------------------------------------------------------------------
// The shown log
// ---------------------------------------------------------------------------

/** A session id as the log keeps it: the first 32 hex characters of its SHA-256, so the id is not kept and cannot be read back. Null for none. */
export function sessionKey(session: string): string | null {
  return session ? createHash("sha256").update(session).digest("hex").slice(0, 32) : null;
}

/** Hints started and not yet finished (tests wait on them; nothing else does). */
const pending = new Set<Promise<void>>();

/** Resolves when every shown-log write started so far has finished, written or failed. For tests and orderly shutdown. */
export async function hintLogsSettled(): Promise<void> {
  while (pending.size) await Promise.all([...pending]);
}

/**
 * Record that these things were shown, one row each. Returns at once: the statement runs on its own on the mind's pool and is never awaited by
 * the cue, so it cannot delay the answer or change it; a failure is logged as its class (a SQLSTATE or "Error"), never with a word. The cue
 * calls it only for a live hint that was delivered, never for a dry run.
 */
export function logHintsShown(env: Env, thingIds: readonly number[], session: string, at: number = Date.now()): void {
  if (!thingIds.length) return;
  let work: Promise<void>;
  try {
    work = Promise.resolve(
      dbOf(env).exec(
        `INSERT INTO cue_hint_shown (thing_id, session, shown_at) SELECT t, $2::text, $3::timestamptz FROM unnest($1::int[]) AS t`,
        [[...thingIds], sessionKey(session), new Date(at).toISOString()],
      ),
    ).then(() => undefined, (e: unknown) => {
      console.error(`[cue] hint not logged (${errClass(e)})`);
    });
  } catch (e) {
    console.error(`[cue] hint not logged (${errClass(e)})`);
    return;
  }
  pending.add(work);
  void work.finally(() => pending.delete(work));
}

/** Delete shown-log rows older than CUE_HINT_SHOWN_KEEP_DAYS. Returns how many. The night's retention stage calls it, whatever the mode is now. */
export async function pruneCueHintShown(env: Env, at: number = Date.now()): Promise<number> {
  const gone = await dbOf(env).many<{ id: string | number }>(
    `DELETE FROM cue_hint_shown WHERE shown_at < $1::timestamptz - make_interval(days => $2::int) RETURNING id`,
    [new Date(at).toISOString(), CUE_HINT_SHOWN_KEEP_DAYS],
  );
  return gone.length;
}
