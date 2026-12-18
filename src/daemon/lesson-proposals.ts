/**
 * Night lesson proposals (sleep wave, docs/sleep/build-plan.md P5 and D7).
 *
 * A mind sometimes links its own memories (continues, restates, resolves,
 * resonates) and those memories turn out to be a mistake, a correction, or
 * something that went wrong and was fixed. This pass reads such a group at
 * night, asks the same Workers AI voice consolidation uses what the group
 * might teach, and offers the answer in ritual_tend as a daemon_proposals row
 * (proposal_type 'lesson'). Nothing is a lesson until the mind accepts it
 * (memory/lesson-proposals.ts), so "search shows only what the mind kept" is
 * true by construction (D7).
 *
 * A shape is a connected group of at least LESSON_MIN_EVIDENCE observations
 * joined by accepted, non-shadow links, where at least two of them carry a
 * failure or correction mark: superseded or superseding, the target of an
 * overturned or changed_mind link, cited by a prediction that failed, or a
 * word from MARK_WORDS. A repair counts as much as an error (Simon: "fixed",
 * "sorted", "repaired", "worked out", "got it working").
 *
 * What leaves the box: up to six whole memories, to the night's text voice,
 * once a night at most (leaves.ts says so while lesson_proposals is on). Not
 * at all for a mind with external_consolidation off (Ghost): the function
 * re-checks its switches itself, before anything is read or sent, as
 * consolidation re-checks its own gate. As in consolidation, a closed entity's
 * memories and a belief the deep pass holds (memory/ageing.ts) are never read
 * or sent.
 *
 * Once a night, kept honestly: the tick runs many times a night, so the pass
 * counts the lesson proposals it wrote in the last LESSON_QUIET_HOURS, of any
 * status. An answer that cannot be read is written as an expired lesson row
 * holding only the ids (the way an expired row guards a pair), so the same
 * group is neither asked again that night nor the next, until it has grown
 * materially (sameGathering, as gists). An outage (the voice threw) writes
 * nothing and fails the pass, as an all-failed consolidation does.
 */

import type { Env } from "../types";
import { LESSON_MIN_EVIDENCE, LESSON_NIGHTLY, LESSON_PENDING_CAP, LESSON_TEXT_MAX } from "../shared/constants";
import { readExternal } from "../shared/leaves";
import { readLessonProposalsOn } from "../shared/mind-settings";
import { countsTowardCapSql } from "../shared/held-proposals";
import { insertProposal } from "../memory/proposals";
import { readAgeingHoldStrict } from "../memory/ageing";
import { parseLessonAnswer, lessonPrompt, type LessonDetail } from "../memory/lessons";
import { sameGathering, type GenerateText } from "./consolidation";
import { workersAiGenerate } from "./text-model";
import { LESSON_REASON } from "../voice/tend";
import { dbOf } from "../db";

/** At most this many whole memories go to the voice for one lesson. */
export const LESSON_GROUP_MAX = 6;

/** "Once a night": a lesson proposal written in this many hours, of any status, is tonight's. */
export const LESSON_QUIET_HOURS = 20;

/** The link kinds whose accepted rows join memories into a shape. */
export const SHAPE_KINDS = ["continues", "restates", "resolves", "resonates"] as const;

/** The link kinds that mark their target as a change of mind. */
const OVERTURN_KINDS = ["overturned", "changed_mind"] as const;

/**
 * Words that mark a memory as a mistake, a correction or a repair. Whole
 * words or phrases, any case. The repair words are Simon's (20 Oct 2026).
 */
export const MARK_WORDS = [
  // Audit 5, finding 5 (27 Nov 2026): "again", "missed" and "sorted" alone marked ordinary memories ("we met again", "I missed
  // her", "sorted the books"), so groups of them went to the voice as mistakes. Only their mistake and repair senses are kept.
  "mistake", "mistakes", "wrong", "failed", "should have", "didn't work", "didn’t work", "forgot", "too late",
  "did it again", "happened again", "missed the deadline", "missed it",
  // A repair counts as much as an error (Simon, 20 Oct 2026).
  "fixed", "sorted it", "sorted out", "got it sorted", "repaired", "worked out", "got it working",
] as const;

const MARK_RE = new RegExp(`(?<![\\p{L}\\p{N}])(?:${MARK_WORDS.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?![\\p{L}\\p{N}])`, "iu");

/** Whether a memory's own words carry a mistake, correction or repair word. */
export function carriesMarkWord(content: string): boolean {
  return MARK_RE.test(content);
}

/** One memory of the graph. */
interface Memory {
  id: number;
  content: string;
  at: number;
  marked: boolean;
}

/**
 * A shape found: the memories to send (at most LESSON_GROUP_MAX, newest
 * first) and how many the group holds in all.
 */
export interface Shape {
  members: Memory[];
  groupSize: number;
}

/** Every member set already spoken for: a lesson's evidence, a lesson proposal of any status. */
async function earlierGroups(env: Env): Promise<number[][]> {
  const earlier: number[][] = [];
  const proposals = ((await dbOf(env).many(`
    SELECT detail FROM daemon_proposals WHERE proposal_type = 'lesson'
  `))) as Array<Record<string, unknown>>;
  for (const r of proposals) {
    const d = r.detail as { members?: unknown } | string | null;
    const parsed = typeof d === "string" ? (() => { try { return JSON.parse(d); } catch { return null; } })() : d;
    const members = Array.isArray(parsed?.members) ? (parsed.members as unknown[]).filter((m) => Number.isInteger(m)).map(Number) : [];
    if (members.length) earlier.push(members);
  }
  const lessons = ((await dbOf(env).many(`SELECT evidence FROM lessons`))) as Array<Record<string, unknown>>;
  for (const r of lessons) {
    const ev = Array.isArray(r.evidence) ? (r.evidence as Array<{ t?: string; id?: unknown }>) : [];
    const ids = ev.filter((e) => e && e.t === "observations").map((e) => Number(e.id)).filter(Number.isInteger);
    if (ids.length) earlier.push(ids);
  }
  return earlier;
}

/**
 * The shapes in this mind's accepted links, best first (the one holding the
 * newest memory), each cut to what would be sent. `hold` are the memories
 * the deep pass holds; they are out of the graph before the groups are found.
 */
export async function findShapes(env: Env, hold: ReadonlySet<number>): Promise<Shape[]> {
  const kinds = SHAPE_KINDS.map((k) => `'${k}'`).join(", ");
  const linkRows = ((await dbOf(env).many(`
    SELECT from_id, to_id FROM memory_links
    WHERE status = 'confirmed' AND NOT shadow AND from_table = 'observations' AND to_table = 'observations'
      AND kind IN (${kinds})
  `))) as Array<Record<string, unknown>>;
  const wanted = new Set<number>();
  for (const l of linkRows) {
    const a = Number(l.from_id);
    const b = Number(l.to_id);
    if (Number.isSafeInteger(a) && Number.isSafeInteger(b)) { wanted.add(a); wanted.add(b); }
  }
  if (!wanted.size) return [];

  // Live memories the mind lived: not archived, not the daemon's reading, not on a closed entity, not held by the deep pass.
  const obsRows = ((await dbOf(env).many(`
    SELECT o.id, o.content, o.added_at, o.supersedes, o.superseded_by
    FROM observations o JOIN entities e ON e.id = o.entity_id
    WHERE o.id = ANY($1::int[]) AND o.archived_at IS NULL AND e.closed_at IS NULL
      AND COALESCE(o.known_as, '') <> 'derived' AND o.source IS DISTINCT FROM 'consolidated'
  `, [[...wanted]]))) as Array<Record<string, unknown>>;
  const live = new Map<number, Memory & { structural: boolean }>();
  for (const o of obsRows) {
    const id = Number(o.id);
    if (hold.has(id)) continue;
    const content = String(o.content ?? "");
    live.set(id, {
      id, content, at: new Date(String(o.added_at)).getTime() || 0,
      structural: o.supersedes != null || o.superseded_by != null,
      marked: carriesMarkWord(content),
    });
  }
  if (!live.size) return [];

  const ids = [...live.keys()];
  // Incoming overturned or changed_mind: the memory was replaced or the mind changed its mind about it.
  const overturned = ((await dbOf(env).many(`
    SELECT DISTINCT to_id FROM memory_links
    WHERE status = 'confirmed' AND NOT shadow AND to_table = 'observations'
      AND kind IN (${OVERTURN_KINDS.map((k) => `'${k}'`).join(", ")}) AND to_id = ANY($1::text[])
  `, [ids.map(String)]))) as Array<Record<string, unknown>>;
  for (const r of overturned) { const m = live.get(Number(r.to_id)); if (m) m.structural = true; }
  // A prediction resolved failed citing it.
  const failed = ((await dbOf(env).many(`
    SELECT DISTINCT evidence_id FROM predictions
    WHERE status = 'failed' AND evidence_table = 'observations' AND evidence_id = ANY($1::bigint[])
  `, [ids]))) as Array<Record<string, unknown>>;
  for (const r of failed) { const m = live.get(Number(r.evidence_id)); if (m) m.structural = true; }
  for (const m of live.values()) if (m.structural) m.marked = true;

  // Connected groups of the accepted links, among the memories that are left.
  const adj = new Map<number, Set<number>>();
  for (const l of linkRows) {
    const a = Number(l.from_id);
    const b = Number(l.to_id);
    if (!live.has(a) || !live.has(b)) continue;
    if (!adj.has(a)) adj.set(a, new Set());
    if (!adj.has(b)) adj.set(b, new Set());
    adj.get(a)!.add(b);
    adj.get(b)!.add(a);
  }
  const seen = new Set<number>();
  const shapes: Shape[] = [];
  for (const start of [...adj.keys()].sort((a, b) => a - b)) {
    if (seen.has(start)) continue;
    const group: Memory[] = [];
    const queue = [start];
    while (queue.length) {
      const cur = queue.shift()!;
      if (seen.has(cur)) continue;
      seen.add(cur);
      group.push(live.get(cur)!);
      for (const n of adj.get(cur) ?? []) if (!seen.has(n)) queue.push(n);
    }
    if (group.length < LESSON_MIN_EVIDENCE || group.filter((m) => m.marked).length < 2) continue;
    // Newest first; marked ones are taken before the rest if the group is over the limit.
    const newest = (a: Memory, b: Memory) => b.at - a.at || a.id - b.id;
    const picked = [...group.filter((m) => m.marked).sort(newest), ...group.filter((m) => !m.marked).sort(newest)]
      .slice(0, LESSON_GROUP_MAX).sort(newest);
    shapes.push({ members: picked, groupSize: group.length });
  }
  shapes.sort((a, b) => b.members[0].at - a.members[0].at || a.members[0].id - b.members[0].id);
  return shapes;
}

/**
 * Draft at most LESSON_NIGHTLY lesson a night from the mind's own linked
 * memories and offer it in ritual_tend. Resolves to how many were offered,
 * or why none was. Throws, having written nothing, when the voice was asked
 * and never answered, or when the deep pass's hold cannot be read.
 */
export async function runLessonProposals(
  env: Env,
  now: Date,
  generate: GenerateText = workersAiGenerate,
): Promise<{ proposed: number; skipped?: string }> {
  // Every gate, before anything is read or sent (Ghost keeps external_consolidation off). lessons too: a kept lesson is found only with it on.
  if (!(await readExternal(env, "external_consolidation"))) return { proposed: 0, skipped: "external_consolidation is off" };
  if (!(await readLessonProposalsOn(env))) return { proposed: 0, skipped: "lesson_proposals or lessons is off" };

  // Once a night, of any status; and the pending cap, not counting one held by a closed entity.
  const since = new Date(now.getTime() - LESSON_QUIET_HOURS * 3600 * 1000).toISOString();
  const counts = await dbOf(env).one(`
    SELECT COUNT(*) FILTER (WHERE dp.proposed_at >= $1::timestamptz) AS tonight,
           COUNT(*) FILTER (WHERE ${countsTowardCapSql("dp")}) AS pending
    FROM daemon_proposals dp WHERE dp.proposal_type = 'lesson'
  `, [since]);
  if (Number(counts?.pending ?? 0) >= LESSON_PENDING_CAP) return { proposed: 0, skipped: `${LESSON_PENDING_CAP} lessons already wait in ritual_tend` };
  if (Number(counts?.tonight ?? 0) >= LESSON_NIGHTLY) return { proposed: 0, skipped: "a lesson was already drafted tonight" };

  // A hold that cannot be read stops the pass before anything is sent, as consolidation's does.
  const hold = new Set(await readAgeingHoldStrict(env));
  const earlier = await earlierGroups(env);
  const shape = (await findShapes(env, hold)).find((s) => !earlier.some((e) => sameGathering(s.members.map((m) => m.id), e)));
  if (!shape) return { proposed: 0, skipped: "no linked group of mistakes or corrections that is new" };

  const members = shape.members.map((m) => m.id).sort((a, b) => a - b);
  let answer: { text: string; model: string };
  try {
    answer = await generate(env, lessonPrompt(shape.members));
  } catch (e) {
    console.log(`Lesson proposals LLM error: ${e}`);
    throw new Error(`Lesson proposals skipped, nothing written: voice: ${e instanceof Error ? e.message : String(e)}`);
  }

  const lesson = parseLessonAnswer(answer.text ?? "");
  if (!lesson) {
    // A skipped group: only the ids are kept, so it is not asked again tonight, nor until it has grown.
    console.log(`Lesson proposals: the answer for group [${members.join(",")}] could not be read; skipped`);
    await insertProposal(dbOf(env), {
      type: "lesson", reason: LESSON_REASON(members.length), detail: { members, model: answer.model, skipped: "unreadable" },
      status: "expired", proposedAt: now.toISOString(), resolvedAt: now.toISOString(),
    });
    return { proposed: 0, skipped: "the voice's answer could not be read as a lesson" };
  }

  const detail: LessonDetail = { members, ...lesson, model: answer.model };
  await insertProposal(dbOf(env), { type: "lesson", reason: LESSON_REASON(members.length), detail, proposedAt: now.toISOString() });
  console.log(`Lesson proposals: drafted a lesson from ${members.length} linked memories, offered in ritual_tend`);
  return { proposed: 1 };
}
