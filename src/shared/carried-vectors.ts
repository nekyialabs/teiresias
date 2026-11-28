/**
 * Vectors for what a mind is carrying: open threads and spine (identity)
 * rows. Before these existed, a thread or a spine entry could only be found
 * by listing it — mind_search never saw either. Events (0029) ride the same
 * rails: a happening's title and gist are embedded as event-{id}.
 *
 * Vector ids and embeddings columns:
 *   - thread-{threads.id}  source_type 'thread',   source_id 0 (threads.id is
 *     TEXT, e.g. "thread-20260923101500-ab12", and embeddings.source_id is
 *     INTEGER), so the thread id travels in metadata.thread_id and the vector
 *     id itself. Parameterised everywhere, so any text is a safe id.
 *   - identity-{identity.id}  source_type 'identity', source_id identity.id.
 *   - event-{events.id}  source_type 'event', source_id events.id (phase 3
 *     step 6). Embeds the title, then the gist on its own line when there
 *     is one.
 *
 * What gets a vector: threads with status 'active' (carrying is about open
 * threads — resolving one withdraws its vector, so a resolved thread is no
 * longer found by search), identity rows that are not archived and not
 * core.values.* (compass territory; spine_read leaves them out too), and
 * events that are not archived.
 *
 * The embeddings.content column holds the row's content as embedded, so the
 * daemon backfill can tell a stale vector from a current one with a plain
 * comparison, whichever path changed the row.
 *
 * Every write path calls the sync helpers best-effort: a failed embed never
 * fails the write, because the backfill picks up any live row whose vector
 * is missing or stale, and sweeps vectors whose row stopped qualifying.
 */

import { modelOfVector } from "./embedding-models";
import type { Env } from "../types";
import { getEmbedding } from "./mind-helpers";
import type { EmbedFn } from "./observation-vector";
import { LIVE_EVENT, LIVE_IDENTITY, LIVE_THREAD } from "./unembedded";
import { dbOf } from "../db";
import { vectorDelete, vectorUpsert } from "../vectors";

/** A lesson that holds a vector: kept, not retired (alias l). Beside the others in shared/unembedded.ts, which is not this wave's to edit. */
const LIVE_LESSON = `l.status = 'kept'`;

/**
 * The embeddings.source_type values this module writes. Every vector search
 * that predates them (dreams, redolence, contradiction checks, mind_search's
 * main list) excludes these, so what those searches return is unchanged:
 * a thread, spine row or event never takes an observation's slot.
 *
 * "lesson" (sleep wave, 0056) rides the same
 * list, which keeps a lesson's vector out of mind_search's main list, the
 * contradiction check, redolence, the dream zone and HTTP search with this one
 * edit. A lesson is searched only on purpose (the lesson line in mind_search,
 * sourceTypes: ["lesson"]), never as a carried section: it is not in
 * SEARCHED_CARRIED_SOURCE_TYPES. With no lesson vector in embeddings (the
 * state of every mind until its lessons switch is on) this changes no result.
 */
export const CARRIED_SOURCE_TYPES = ["thread", "identity", "event", "lesson"];

/**
 * The carried kinds mind_search shows today, in their own small sections.
 * Events are searched from the v2 readers (design step 10), not before.
 */
export const SEARCHED_CARRIED_SOURCE_TYPES = ["thread", "identity"];

export function threadVectorId(threadId: string): string {
  return `thread-${threadId}`;
}

export function identityVectorId(identityId: number | string): string {
  return `identity-${identityId}`;
}

export function eventVectorId(eventId: number | string): string {
  return `event-${eventId}`;
}

/** A lesson's vector id (src/memory/lessons.ts; embeddings.content holds its cue_text). */
export function lessonVectorId(lessonId: number | string): string {
  return `lesson-${lessonId}`;
}

export interface ThreadRow {
  id: string;
  thread_type: string | null;
  content: string;
  context: string | null;
  priority: string | null;
}

export interface IdentityRow {
  id: number;
  section: string;
  content: string;
  weight: number | null;
}

export interface EventRow {
  id: number;
  title: string;
  gist: string | null;
  kind: string | null;
  known_as: string | null;
  happened_at: string | null;
}

/** "written" — vector upserted; "changed" — row moved on during the embed, nothing written. */
export type CarriedEmbedOutcome = "written" | "changed";

// Context is part of what a thread means ("why am I carrying this"), so it
// is embedded with the content; staleness is judged on content alone.
function threadText(t: ThreadRow): string {
  return t.context ? `${t.content}\n${t.context}` : t.content;
}

// The section name carries meaning a bare sentence lacks ("fears.x: ...").
function identityText(i: IdentityRow): string {
  return `${i.section}: ${i.content}`;
}

/**
 * What an event's vector embeds, and what embeddings.content holds for it:
 * the title, then the gist on its own line. The backfill's staleness check
 * builds the same string in SQL (title, chr(10), gist; an empty gist is none).
 */
export function eventText(e: Pick<EventRow, "title" | "gist">): string {
  return e.gist ? `${e.title}\n${e.gist}` : e.title;
}

/**
 * Embed one open thread. The embed takes seconds, so the row is re-read
 * before anything is written: if it was resolved, deleted or edited
 * meanwhile, nothing is written — the writer that changed it syncs its own
 * vector, and the backfill catches anything left over. Writing last (rather
 * than writing then withdrawing, as the observation backfill does) means a
 * concurrent writer's fresh vector is never deleted by us.
 */
export async function embedThreadRow(env: Env, row: ThreadRow, embed: EmbedFn = getEmbedding): Promise<CarriedEmbedOutcome> {
  const values = await embed(env, threadText(row));
  const now = await dbOf(env).one(`SELECT content, status FROM threads WHERE id = $1`, [row.id]);
  if (!now || now.status !== "active" || String(now.content) !== String(row.content)) return "changed";
  await vectorUpsert(dbOf(env), [{
    id: threadVectorId(row.id),
    values,
    model: modelOfVector(values),
    metadata: {
      source: "thread", thread_id: row.id, content: row.content,
      context: row.context ?? null, thread_type: row.thread_type ?? "intention",
      priority: row.priority ?? "medium",
    },
  }]);
  return "written";
}

/** Same shape as embedThreadRow, for a spine row. */
export async function embedIdentityRow(env: Env, row: IdentityRow, embed: EmbedFn = getEmbedding): Promise<CarriedEmbedOutcome> {
  const values = await embed(env, identityText(row));
  const now = await dbOf(env).one(`SELECT content, section, archived_at FROM identity WHERE id = $1`, [row.id]);
  if (!now || now.archived_at != null || String(now.content) !== String(row.content)
      || String(now.section) !== String(row.section)) {
    return "changed";
  }
  await vectorUpsert(dbOf(env), [{
    id: identityVectorId(row.id),
    values,
    model: modelOfVector(values),
    metadata: {
      source: "identity", identity_id: Number(row.id), section: row.section,
      content: row.content, weight: row.weight ?? null,
    },
  }]);
  return "written";
}

/** Same shape again, for a happening. */
export async function embedEventRow(env: Env, row: EventRow, embed: EmbedFn = getEmbedding): Promise<CarriedEmbedOutcome> {
  const text = eventText(row);
  const values = await embed(env, text);
  const now = await dbOf(env).one(`SELECT title, gist, archived_at FROM events WHERE id = $1`, [row.id]);
  if (!now || now.archived_at != null || eventText({ title: String(now.title), gist: (now.gist as string | null) ?? null }) !== text) {
    return "changed";
  }
  await vectorUpsert(dbOf(env), [{
    id: eventVectorId(row.id),
    values,
    model: modelOfVector(values),
    metadata: {
      source: "event", event_id: Number(row.id), title: row.title, content: text,
      kind: row.kind ?? "happening", known_as: row.known_as ?? null, happened_at: row.happened_at ?? null,
    },
  }]);
  return "written";
}

/**
 * Bring one thread's vector in line with its row: embed it if the thread is
 * open, withdraw it if the thread is resolved, closed or gone.
 */
export async function syncThreadVector(env: Env, threadId: string, embed: EmbedFn = getEmbedding): Promise<void> {
  const row = await dbOf(env).one(`SELECT id, thread_type, content, context, priority, status FROM threads WHERE id = $1`, [threadId]);
  if (!row || row.status !== "active") {
    await vectorDelete(dbOf(env), [threadVectorId(threadId)]);
    return;
  }
  await embedThreadRow(env, row as unknown as ThreadRow, embed);
}

/** Same for one identity row: embed if live spine, withdraw otherwise. */
export async function syncIdentityVector(env: Env, identityId: number, embed: EmbedFn = getEmbedding): Promise<void> {
  const row = await dbOf(env).one(`SELECT id, section, content, weight, archived_at FROM identity WHERE id = $1`, [identityId]);
  if (!row || row.archived_at != null || String(row.section).startsWith("core.values.")) {
    await vectorDelete(dbOf(env), [identityVectorId(identityId)]);
    return;
  }
  await embedIdentityRow(env, {
    id: Number(row.id), section: String(row.section), content: String(row.content),
    weight: row.weight == null ? null : Number(row.weight),
  }, embed);
}

/** Same for one event: embed if it is not archived, withdraw otherwise. */
export async function syncEventVector(env: Env, eventId: number, embed: EmbedFn = getEmbedding): Promise<void> {
  const row = await dbOf(env).one(`SELECT id, title, gist, kind, known_as, happened_at, archived_at FROM events WHERE id = $1`, [eventId]);
  if (!row || row.archived_at != null) {
    await vectorDelete(dbOf(env), [eventVectorId(eventId)]);
    return;
  }
  await embedEventRow(env, eventRow(row), embed);
}

/** An events row as the embedders take it (happened_at as ISO text). */
export function eventRow(row: Record<string, unknown>): EventRow {
  const at = row.happened_at;
  return {
    id: Number(row.id), title: String(row.title), gist: (row.gist as string | null) ?? null,
    kind: (row.kind as string | null) ?? null, known_as: (row.known_as as string | null) ?? null,
    happened_at: at == null ? null : at instanceof Date ? at.toISOString() : String(at),
  };
}

/**
 * Withdraw every thread/identity/event vector whose row no longer qualifies
 * (resolved, archived, deleted, or moved into core.values.*). A few
 * statements, no embeds — used after a bulk archive and on every backfill
 * tick, so whichever path changed a row, a stale vector lasts one tick at most.
 *
 * Lessons (sleep wave, 0056): a retired or deleted lesson's vector (source_type
 * 'lesson') is withdrawn here too, and the result shape kept (a count added
 * beside threads, identity and events, which no caller destructures strictly).
 * A mind with no lesson vectors deletes nothing.
 */
export async function sweepCarriedVectors(env: Env): Promise<{ threads: number; identity: number; events: number; lessons: number }> {
  const threads = await dbOf(env).exec(`
    DELETE FROM embeddings em
    WHERE em.source_type = 'thread'
      AND NOT EXISTS (
        SELECT 1 FROM threads t WHERE em.id = 'thread-' || t.id AND ${LIVE_THREAD}
      )
  `);
  const identity = await dbOf(env).exec(`
    DELETE FROM embeddings em
    WHERE em.source_type = 'identity'
      AND NOT EXISTS (
        SELECT 1 FROM identity i
        WHERE i.id = em.source_id AND ${LIVE_IDENTITY}
      )
  `);
  const events = await dbOf(env).exec(`
    DELETE FROM embeddings em
    WHERE em.source_type = 'event'
      AND NOT EXISTS (
        SELECT 1 FROM events ev WHERE ev.id = em.source_id AND ${LIVE_EVENT}
      )
  `);
  const lessons = await dbOf(env).exec(`
    DELETE FROM embeddings em
    WHERE em.source_type = 'lesson'
      AND NOT EXISTS (
        SELECT 1 FROM lessons l WHERE l.id = em.source_id AND ${LIVE_LESSON}
      )
  `);
  return {
    threads: Number(threads || 0), identity: Number(identity || 0),
    events: Number(events || 0), lessons: Number(lessons || 0),
  };
}

/**
 * Best-effort wrapper for write paths: the write already happened and must
 * not fail because the embedder or vector store did. The backfill retries.
 */
export async function bestEffort(label: string, work: () => Promise<unknown>): Promise<void> {
  try {
    await work();
  } catch (e) {
    console.log(`${label} failed, the daemon backfill will retry: ${e instanceof Error ? e.message : e}`);
  }
}
