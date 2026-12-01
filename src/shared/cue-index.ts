/**
 * The cue's index (docs/cue.md, "The index"): what is read of it, and the two places it is used.
 *
 * The night's index pass (daemon/cue-index.ts) keeps a small map of what a mind keeps: its topics (memories that mean alike, gathered
 * in the stored vectors, each with a label made from its own words and the words a message has to hold to point at it) and its
 * busiest things. It is behind the `cue_index` switch, off by default. Here:
 *
 *   readCueIndex   the stored map, as of the last night it was made; null when it never was.
 *   indexText      the landing's block (ritual_orient, "What you keep"): the busiest things and the topics, kept to about
 *                  CUE_INDEX_LANDING_CHARS whatever the size of the mind. A mind that lands again after a compaction reads it again.
 *   topicsIn       the topics' tripwires, for the name hint (cue-hint.ts): a message that holds at least CUE_INDEX_TRIP_MIN of a
 *                  topic's words, one of them not a common English word, points at that topic. Code alone decides it: no embedder,
 *                  no search, no score.
 *
 * Nothing here writes. The map is made from the mind's own memories and nothing else; no message is kept.
 */

import { createHash } from "node:crypto";

import { dbOf } from "../db";
import type { Env } from "../types";
import { isCommonWord } from "./common-english";
import {
  CUE_INDEX_LANDING_CHARS, CUE_INDEX_THINGS_SHOWN, CUE_INDEX_TRIP_MIN, CUE_INDEX_TRIP_NEEDS_UNCOMMON,
} from "./cue-defaults";
import { readMindFlag } from "./mind-settings";
import { localDay, mindTimeZone } from "./time";
import {
  INDEX_HEADING, INDEX_INTRO, INDEX_OPENS, INDEX_THING, INDEX_THINGS_LINE, INDEX_TOPIC, INDEX_TOPICS_HEADING, INDEX_TOPICS_LEFT_OUT,
} from "../voice/cue";

/** One topic of the index, as stored. */
export interface IndexTopic {
  /** Its place, 1 the largest. Made again each night: not an id to keep. */
  id: number;
  label: string;
  /** The words a message has to hold (CUE_INDEX_TRIP_MIN of them) to point at it. */
  words: string[];
  memories: number;
  journals: number;
  firstDay: string | null;
  lastDay: string | null;
}

/** One of the busiest things, with its name and kind as they are now. */
export interface IndexThing {
  id: number;
  name: string;
  type: string;
  kept: number;
  lastDay: string | null;
}

export interface CueIndex {
  /** When the night made it (ISO), the night it was made for (the mind's own night key, YYYY-MM-DD), and the mind's local day it was made on. */
  computedAt: string | null;
  night: string | null;
  madeOn: string | null;
  /** The memories the topics were made from (live, embedded, of the model most are in), and the live memories in all. */
  memories: number;
  live: number;
  topics: IndexTopic[];
  /** The busiest things, busiest first, as the night kept them (CUE_INDEX_THINGS_KEPT); the landing shows the first few. */
  things: IndexThing[];
}

/** The key a topic has in the cue's seen set: by its label, since the topics' places are made again each night. */
export const topicKey = (label: string): string => `topic-${createHash("sha256").update(label).digest("hex").slice(0, 16)}`;

/** Whether the mind has the index on. A read that fails is off. */
export async function indexOn(env: Env): Promise<boolean> {
  return readMindFlag(env, "cue_index");
}

/** The stored topics, largest first. Read by the hint at every message, so it is one small statement. */
export async function readIndexTopics(env: Env): Promise<IndexTopic[]> {
  const rows = await dbOf(env).many<{
    id: number; label: string; words: string[] | null; memories: number; journals: number; first_day: string | null; last_day: string | null;
  }>(`SELECT id, label, words, memories, journals, to_char(first_day, 'YYYY-MM-DD') AS first_day, to_char(last_day, 'YYYY-MM-DD') AS last_day
        FROM cue_index_topics ORDER BY id`);
  return rows.map((r) => ({
    id: Number(r.id), label: String(r.label), words: (r.words ?? []).map(String), memories: Number(r.memories), journals: Number(r.journals),
    firstDay: r.first_day ?? null, lastDay: r.last_day ?? null,
  }));
}

/** The stored index, or null when the night has never made one. Things that were archived since are left out; names are as they are now. */
export async function readCueIndex(env: Env): Promise<CueIndex | null> {
  const db = dbOf(env);
  const run = await db.one<{ night: string | null; memories: number; live: number; computed_at: Date | string | null }>(
    `SELECT to_char(night, 'YYYY-MM-DD') AS night, memories, live, computed_at FROM cue_index_run WHERE id = 1`);
  if (!run) return null;
  const [topics, things] = await Promise.all([
    readIndexTopics(env),
    db.many<{ id: number; name: string; entity_type: string; kept: number; last_day: string | null }>(
      `SELECT e.id, e.name, e.entity_type, t.kept, to_char(t.last_day, 'YYYY-MM-DD') AS last_day
         FROM cue_index_things t JOIN entities e ON e.id = t.entity_id
        WHERE COALESCE(e.salience, 'active') <> 'archive'
        ORDER BY t.place`),
  ]);
  const at = run.computed_at ? new Date(run.computed_at) : null;
  const made = at && !Number.isNaN(at.getTime()) ? at : null;
  return {
    computedAt: made ? made.toISOString() : null,
    night: run.night ?? null,
    madeOn: made ? localDay(made, mindTimeZone(env)) : null,
    memories: Number(run.memories),
    live: Number(run.live),
    topics,
    things: things.map((t) => ({ id: Number(t.id), name: String(t.name), type: String(t.entity_type), kept: Number(t.kept), lastDay: t.last_day ?? null })),
  };
}

// ---------------------------------------------------------------------------
// The landing's block
// ---------------------------------------------------------------------------

/** The things shown and the topics shown, and how many topics were left out for room. */
export interface IndexShown {
  things: IndexThing[];
  topics: IndexTopic[];
  topicsLeftOut: number;
  text: string;
}

/**
 * The landing's block: a heading, a line on what it is, the busiest things (not on the always-here list, at most
 * CUE_INDEX_THINGS_SHOWN), the topics largest first, and how to open one. Kept to about CUE_INDEX_LANDING_CHARS: the smallest topics
 * are left out first, and the block says how many. "" when there is nothing in it.
 */
export function indexText(index: CueIndex, isAlwaysHere: (thing: IndexThing) => boolean = () => false): IndexShown {
  const things = index.things.filter((t) => t.kept > 0 && !isAlwaysHere(t)).slice(0, CUE_INDEX_THINGS_SHOWN);
  if (!things.length && !index.topics.length) return { things: [], topics: [], topicsLeftOut: 0, text: "" };
  let head = INDEX_HEADING + INDEX_INTRO(index.live, index.madeOn);
  if (things.length) head += INDEX_THINGS_LINE(things.map((t) => INDEX_THING(t.name, t.type, t.kept, t.lastDay)));
  const lines = index.topics.map((t) => INDEX_TOPIC(t.label, t.memories, t.journals, t.firstDay, t.lastDay));
  // The topics are largest first; the smallest go first when there is no room for them all.
  let shown = lines.length;
  const body = (n: number): string =>
    (n ? INDEX_TOPICS_HEADING + lines.slice(0, n).join("") : "") + (n < lines.length ? INDEX_TOPICS_LEFT_OUT(lines.length - n) : "") + INDEX_OPENS;
  while (shown > 0 && (head + body(shown)).length > CUE_INDEX_LANDING_CHARS) shown--;
  return { things, topics: index.topics.slice(0, shown), topicsLeftOut: lines.length - shown, text: head + body(shown) };
}

// ---------------------------------------------------------------------------
// The topics' tripwires
// ---------------------------------------------------------------------------

/** A word token: letters and digits, with inner apostrophes and hyphens kept (as the topics' words were taken, daemon/meaning-labels.ts). */
const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;

/**
 * Every form a message's words take for matching a topic's word: each word as the topics' words were taken (lower case, a curly
 * apostrophe made plain, a possessive and the apostrophes and hyphens at either end dropped), and each with and without a plural
 * ending, so "kilns" meets "kiln" and "box" meets "boxes".
 */
export function messageForms(message: string): Set<string> {
  const forms = new Set<string>();
  for (const raw of message.toLowerCase().matchAll(WORD)) {
    const word = raw[0].replace(/’/g, "'").replace(/^['-]+|['-]+$/g, "").replace(/'s$/, "");
    if (!word) continue;
    forms.add(word);
    forms.add(`${word}s`);
    forms.add(`${word}es`);
    if (word.length > 3 && word.endsWith("s")) forms.add(word.slice(0, -1));
    if (word.length > 4 && word.endsWith("es")) forms.add(word.slice(0, -2));
  }
  return forms;
}

/** A topic a message points at, with the words of it the message holds. */
export interface TopicTrip {
  topic: IndexTopic;
  shared: string[];
}

/**
 * The topics a message points at: those whose words it holds at least CUE_INDEX_TRIP_MIN of, at least one of them not a common English
 * word (while CUE_INDEX_TRIP_NEEDS_UNCOMMON is on). Most shared words first, then the larger topic, then the topic's place. Pure.
 */
export function topicsIn(
  message: string, topics: readonly IndexTopic[], common: ReadonlySet<string>,
  options: { min?: number; needsUncommon?: boolean } = {},
): TopicTrip[] {
  const min = options.min ?? CUE_INDEX_TRIP_MIN;
  const needsUncommon = options.needsUncommon ?? CUE_INDEX_TRIP_NEEDS_UNCOMMON;
  const forms = messageForms(message);
  const out: TopicTrip[] = [];
  for (const topic of topics) {
    const shared = topic.words.filter((w) => forms.has(w));
    if (shared.length < Math.max(1, min)) continue;
    if (needsUncommon && shared.every((w) => isCommonWord(w, common))) continue;
    out.push({ topic, shared });
  }
  return out.sort((a, b) => b.shared.length - a.shared.length || b.topic.memories - a.topic.memories || a.topic.id - b.topic.id);
}
