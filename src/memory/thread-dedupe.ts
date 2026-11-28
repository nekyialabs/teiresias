/**
 * Dedupe on write for threads (search plan 2026-10-11, step 6): before active_carry opens a thread,
 * the new text is embedded the way a thread's own vector is (content, then
 * context on its own line) and set against the mind's OPEN threads. At or
 * above threadDedupe nothing is opened: the mind is told which
 * thread this looks like, and may add to it (active_append) or open it
 * anyway (force: true).
 *
 * Never blocks a write on an outage: if the text cannot be embedded, or the
 * search fails for any reason, there is no match, and the thread is opened as
 * it always was, with nothing said. Observations make the same kind of check
 * (memory/observations.ts, 0.80 and 0.85); a thread is a promise rather than
 * a fact, so it takes the stricter of the two.
 */

import type { Env } from "../types";
import { getEmbedding, queryVectors } from "../shared/mind-helpers";
import type { EmbedFn } from "../shared/observation-vector";
import { isKeptHome } from "../shared/leaves";
import { readMindFlag } from "../shared/mind-settings";
import { thresholdsForVector } from "../shared/thresholds";
import { THREAD_SAME_SOURCE_HOURS } from "../shared/constants";
import { THREAD_DEDUPE_LIKE } from "../voice/threads";
import { dbOf } from "../db";

/** How many of the nearest open threads are looked at (a stale vector may name a thread no longer open). */
const CANDIDATES = 5;

export interface SimilarThread {
  id: string;
  /** The first line of its content, clipped. */
  preview: string;
  /** Cosine, 0 to 1. */
  score: number;
  /** thread_areas on: the thread was opened by the same source (written_by and context) this many hours ago. */
  sameSourceHours?: number;
}

/** Who is opening the thread, for the same-source bar (thread_areas on). The context is the one findSimilarOpenThread already takes. */
export interface DedupeSource {
  writtenBy: string;
}

function previewOf(content: string): string {
  const first = content.split("\n", 1)[0].replace(/\s+/g, " ").trim();
  return first.length > 60 ? `${first.slice(0, 60)}...` : first;
}

/** A text and the vector it embedded to, so the thread's own vector need not embed it again. */
export interface Embedded {
  text: string;
  vector: number[];
}

/** The answer of the check: it did not apply, this mind keeps its embeddings home, it found nothing, it found a thread, or it could not run. */
export type DedupeCheck =
  | { kind: "skip" }
  | { kind: "kept_home" }
  /** embedded: the vector the check made of the thread's text, for the thread's own vector. */
  | { kind: "clear"; embedded?: Embedded }
  | { kind: "similar"; like: SimilarThread }
  | { kind: "unchecked" };

/**
 * An embed function for a thread's vector that returns `embedded.vector` for the text it was made from
 * and embeds anything else as usual. The check below embeds exactly what the thread's vector embeds
 * (content, then context on its own line), so a thread opened after a clear check is embedded once.
 */
export function reusingEmbedding(embedded: Embedded | undefined, embed: EmbedFn = getEmbedding): EmbedFn {
  if (!embedded) return embed;
  return (env, text) => (text === embedded.text ? Promise.resolve(embedded.vector) : embed(env, text));
}

/**
 * A thread about to be opened, checked: skipped when `force` (nothing is embedded then), otherwise the
 * nearest open thread at or above the threshold, "clear" for none, or
 * "unchecked" when the text could not be embedded or the search failed (the
 * caller opens the thread anyway; it may say so), or "kept_home" for a mind
 * that keeps its embeddings home (external_embedding off): it is not
 * compared, and the caller says so. While the embed breaker is open the check is
 * "unchecked" at once. A clear check carries the vector it made (`embedded`),
 * for the thread's own vector. Never throws.
 */
export async function dedupeCheck(
  env: Env,
  content: string,
  context: string | null | undefined,
  force: boolean,
  source?: DedupeSource
): Promise<DedupeCheck> {
  if (force) return { kind: "skip" };
  // The same-source bar belongs to thread_areas: with it off the check is what it always was.
  const sameSource = source && (await readMindFlag(env, "thread_areas")) ? source : undefined;
  const embedded: { value?: Embedded } = {};
  const found = await lookForSimilarThread(env, content, context, sameSource, embedded);
  if (found === "unchecked") return { kind: "unchecked" };
  if (found === "kept_home") return { kind: "kept_home" };
  return found ? { kind: "similar", like: found } : { kind: "clear", ...(embedded.value ? { embedded: embedded.value } : {}) };
}

/** Thrown by openThread when the dedupe check finds an open thread and the caller did not force. */
export class ThreadLooksLike extends Error {
  constructor(readonly like: SimilarThread) {
    super(THREAD_DEDUPE_LIKE(like.id));
  }
}

/** The open thread nearest `content` (and `context`) at or above the threshold, null for none, "unchecked" if it could not look, "kept_home" if this mind keeps its embeddings home. Never throws. */
export async function findSimilarOpenThread(
  env: Env,
  content: string,
  context?: string | null,
  source?: DedupeSource
): Promise<SimilarThread | "unchecked" | "kept_home" | null> {
  return lookForSimilarThread(env, content, context, source, {});
}

/** findSimilarOpenThread, leaving the vector it embedded in `out.value` for the caller to reuse. */
async function lookForSimilarThread(
  env: Env,
  content: string,
  context: string | null | undefined,
  source: DedupeSource | undefined,
  out: { value?: Embedded }
): Promise<SimilarThread | "unchecked" | "kept_home" | null> {
  try {
    // A DOCUMENT embedding, on purpose, not a query one: a new thread is compared with stored
    // threads (document to document), which is how threadDedupe was calibrated (thresholds.ts).
    const text = context ? `${content}\n${context}` : content;
    const values = await getEmbedding(env, text);
    out.value = { text, vector: values };
    const th = thresholdsForVector(values);
    const found = await queryVectors(env, values, { topK: CANDIDATES, returnMetadata: "all", filter: { sourceTypes: ["thread"] } });
    // Same source (thread_areas): the clock-wake case, the same wake writing near the same thread again. A thread opened
    // by the same written_by with the same context (a context is needed: none says nothing of the source) within
    // THREAD_SAME_SOURCE_HOURS is held to threadDedupeSameSource, below the general bar.
    const sameSource = source && context ? source : undefined;
    const floor = sameSource ? Math.min(th.threadDedupe, th.threadDedupeSameSource) : th.threadDedupe;
    for (const m of found.matches ?? []) {
      if (m.score < floor) continue;
      const id = String((m.metadata as Record<string, unknown> | undefined)?.thread_id ?? m.id.replace(/^thread-/, ""));
      // The row decides: a vector can outlive a resolve for a moment.
      if (!sameSource) {
        const row = await dbOf(env).one(`SELECT id, content FROM threads WHERE id = $1 AND status = 'active'`, [id]);
        if (row) return { id: String(row.id), preview: previewOf(String(row.content)), score: m.score };
        continue;
      }
      const row = await dbOf(env).one(`SELECT id, content, written_by, context, EXTRACT(EPOCH FROM (NOW() - created_at)) / 3600 AS hours FROM threads WHERE id = $1 AND status = 'active'`, [id]);
      if (!row) continue;
      const hours = Number(row.hours);
      const same = row.written_by === sameSource.writtenBy && row.context === context && Number.isFinite(hours) && hours >= 0 && hours <= THREAD_SAME_SOURCE_HOURS;
      if (m.score < th.threadDedupe && !same) continue;
      return { id: String(row.id), preview: previewOf(String(row.content)), score: m.score, ...(same ? { sameSourceHours: Math.max(1, Math.round(hours)) } : {}) };
    }
    return null;
  } catch (e) {
    // A mind that keeps its embeddings home chose not to be compared this way: nothing was attempted, and the caller says so.
    if (isKeptHome(e)) return "kept_home";
    console.error(`[thread-dedupe] no check, thread opened: ${e instanceof Error ? e.message : e}`);
    return "unchecked";
  }
}
