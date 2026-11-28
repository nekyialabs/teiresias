/**
 * Lesson evidence into links: the logic behind scripts/maintenance/link-lesson-evidence.ts (docs/links.md, "A lesson's evidence as links").
 *
 * Every lesson keeps the memories it rests on in `lessons.evidence`, a list of {t, id}. That column stays as a read cache. This writes the same
 * citations as `taught` links, one from each evidence memory to its lesson (src/memory/links.ts writeEvidenceLinks), so a memory that taught a
 * lesson is linked to it and the lesson to what taught it.
 *
 * One way: the column is read and never written, and a link is never read back into it. Idempotent: a pair that has a live taught link is left, so a
 * second run writes nothing; a link the mind retracted or declined is not written again (a no stays a no); evidence that names no row any more,
 * and evidence that is the daemon's reading, is skipped and counted. A lesson the daemon drafted and the mind has not accepted is not carried.
 * Only for a mind with the links switch on: without it nothing is written.
 *
 * A dry run counts exactly what a real run would write, by doing the work in each batch's transaction and rolling it back. A real run commits one
 * transaction for each batch of lessons, so a run that stops loses at most the batch in flight and can simply be run again. It reads no memory's
 * words and prints counts only.
 */

import type { Env } from "../../../src/types";
import { dbOf } from "../../../src/db";
import { withTx } from "../../../src/memory/tx";
import { writeEvidenceLinks, type EvidenceLinked } from "../../../src/memory/links";
import { readMindFlag } from "../../../src/shared/mind-settings";

/** Lessons carried in one transaction. */
export const EVIDENCE_BATCH = 100;

export interface EvidenceBackfill {
  /** The mind's links switch was off: nothing was read or written. */
  refused: string | null;
  lessons: number;
  /** Lessons with at least one citation. */
  cited: number;
  /** Lessons not carried (a daemon draft the mind has not accepted). */
  notCarried: number;
  written: number;
  existing: number;
  gone: number;
  derived: number;
  declined: number;
  failed: number;
}

/** Thrown inside a dry run's transaction so that it rolls back. */
class DryRun extends Error {}

const parseEvidence = (v: unknown): Array<{ t: string; id: number }> => {
  const raw = typeof v === "string" ? (() => { try { return JSON.parse(v); } catch { return []; } })() : v;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((e): e is { t: string; id: unknown } => !!e && typeof e === "object" && typeof (e as { t?: unknown }).t === "string")
    .map((e) => ({ t: e.t, id: Number(e.id) }))
    .filter((e) => Number.isSafeInteger(e.id) && e.id > 0);
};

/** Carry every lesson's evidence into taught links (`apply`), or count what that would do (`!apply`). */
export async function backfillLessonEvidence(env: Env, apply: boolean, batch = EVIDENCE_BATCH): Promise<EvidenceBackfill> {
  const out: EvidenceBackfill = {
    refused: null, lessons: 0, cited: 0, notCarried: 0, written: 0, existing: 0, gone: 0, derived: 0, declined: 0, failed: 0,
  };
  if (!(await readMindFlag(env, "links"))) {
    out.refused = "the links switch is off for this mind, so no link is written. Nothing was changed.";
    return out;
  }
  let after = 0;
  for (;;) {
    const rows = await dbOf(env).many(
      `SELECT id, written_by, confirmed_by, evidence FROM lessons WHERE id > $1 ORDER BY id LIMIT ${Math.max(1, Math.floor(batch))}`, [after]);
    if (!rows.length) break;
    after = Number((rows[rows.length - 1] as { id: unknown }).id);
    const done: EvidenceLinked[] = [];
    const work = async (tx: Parameters<Parameters<typeof withTx>[1]>[0]): Promise<void> => {
      for (const r of rows as Array<Record<string, unknown>>) {
        const evidence = parseEvidence(r.evidence);
        out.lessons++;
        if (!evidence.length) continue;
        out.cited++;
        done.push(await writeEvidenceLinks(tx, {
          id: Number(r.id), writtenBy: String(r.written_by), confirmedBy: (r.confirmed_by as string | null) ?? null,
        }, evidence));
      }
      if (!apply) throw new DryRun();
    };
    try {
      await withTx(env, work);
    } catch (e) {
      if (!(e instanceof DryRun)) throw e;
    }
    for (const d of done) {
      if (d.notCarried) { out.notCarried++; continue; }
      out.written += d.written; out.existing += d.existing; out.gone += d.gone;
      out.derived += d.derived; out.declined += d.declined; out.failed += d.failed;
    }
  }
  return out;
}

/** What a run came to, counts only. */
export function renderEvidenceBackfill(slug: string, r: EvidenceBackfill, apply: boolean): string {
  if (r.refused) return `${slug}: ${r.refused}`;
  const verb = apply ? "written" : "would write";
  return [
    `${slug}: ${r.lessons} lessons read, ${r.cited} cite evidence${r.notCarried ? `, ${r.notCarried} not carried (a draft the mind has not accepted)` : ""}.`,
    `  taught links ${verb}: ${r.written}. Already there: ${r.existing}.`,
    `  Skipped: ${r.gone} evidence no longer there, ${r.derived} the daemon's reading, ${r.declined} the mind took back.${r.failed ? ` Failed: ${r.failed} (see the log).` : ""}`,
    apply ? "  The evidence column is unchanged." : "  A dry run: nothing was written. Run again with --apply to write them.",
  ].join("\n");
}
