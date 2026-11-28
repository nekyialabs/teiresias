/**
 * graph_look {mode: walk} with view names (links round 2): the dry run of the night's name pass. For a mind with the links switch, whether
 * or not link_names is on; any other mind has no such view, and the walk says what it always said of an unknown one (tools/graph/walk.ts).
 *
 * It shows what the pass would do on this mind now, and writes nothing (not a row, not a cursor, not a setting): the rows it would link,
 * by kind; the things that would gain the most; every skipped name its memories have, with its reason; and how many of the things it names
 * are already linked, or were declined, and so are left alone. The reading is memory/name-links.ts dryRunNames: the scanner and the live
 * tests the night uses. It is bounded: each kind is read whole when it has no more than NAME_DRY_RUN_ROWS live rows, and otherwise by its
 * newest rows, and the reply then says "about" and how many it read, so a count is never passed off as more than it is.
 *
 * The intended flow: run this, read the skips, then ask the house to switch link_names on.
 *
 * Param: limit, the lines in each list (default NAME_DRY_RUN_LINES, at most 200).
 */

import type { Env } from "../../types";
import { dbOf } from "../../db";
import { dryRunNames, type DryRunKind } from "../../memory/name-links";
import { NAME_DRY_RUN_LINES } from "../../shared/constants";
import { readMindFlag } from "../../shared/mind-settings";
import {
  NAMES_HEADING, NAMES_INTRO, NAMES_THINGS, NAMES_NO_SELF, NAMES_READ_ALL, NAMES_READ_SOME, NAMES_KIND_HEADING, NAMES_KIND_LINE,
  NAMES_TOTAL, NAMES_NOTHING, NAMES_TOP_HEADING, NAMES_TOP_LINE, NAMES_SKIP_HEADING, NAMES_SKIP_LINE, NAMES_SKIP_UNSEEN, NAMES_MORE,
  NAMES_NEXT, NAMES_KIND_UNREAD, NAMES_ALLOWED_HEADING, NAMES_ALLOWED_LINE, NAMES_RESCAN, UNLINKED_UNREAD,
} from "../../voice/graph";

const lines = (v: unknown): number => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.max(1, Math.min(200, Math.trunc(n))) : NAME_DRY_RUN_LINES;
};

/** A count of a kind that was read in part, scaled up to all of it and said as "about N"; a count of one read whole, as it is. */
const scaled = (k: DryRunKind, n: number): string => (k.read >= k.live || k.read === 0 ? String(n) : `about ${Math.round((n * k.live) / k.read)}`);

export async function walkNames(env: Env, params: Record<string, unknown>, options: { maxMs?: number; rowCap?: number } = {}): Promise<string> {
  const limit = lines(params.limit);
  try {
    const [run, on] = await Promise.all([dryRunNames(dbOf(env), options), readMindFlag(env, "link_names")]);
    let out = `${NAMES_HEADING}\n\n${NAMES_INTRO(on)}\n\n${NAMES_THINGS(run.things, run.usable, run.skippedNames)}\n`;
    if (!run.anchored) out += `${NAMES_NO_SELF}\n`;
    if (run.rescan.active) out += `${NAMES_RESCAN(run.rescan.pending)}\n`;
    out += `${run.exact ? NAMES_READ_ALL : NAMES_READ_SOME(run.cutShort)}\n\n`;

    const rowsAll = run.kinds.reduce((n, k) => n + (k.read >= k.live || k.read === 0 ? k.rowsLinked : Math.round((k.rowsLinked * k.live) / k.read)), 0);
    const linksAll = run.kinds.reduce((n, k) => n + (k.read >= k.live || k.read === 0 ? k.links : Math.round((k.links * k.live) / k.read)), 0);
    if (!run.cutShort && !run.kinds.some((k) => k.links || k.alreadyLinked || k.declined)) {
      out += `${NAMES_NOTHING}\n`;
    } else {
      out += `${NAMES_KIND_HEADING}\n`;
      for (const k of run.kinds) {
        // A kind the time ran out before: nothing was read, so say that, not "0 of N".
        if (k.read === 0 && k.live > 0) { out += `${NAMES_KIND_UNREAD(k.kind, k.live)}\n`; continue; }
        // Every number of a kind that was read in part is scaled the same way, the left-alone ones too.
        out += `${NAMES_KIND_LINE(k.kind, scaled(k, k.rowsLinked), scaled(k, k.links), k.read, k.live, scaled(k, k.alreadyLinked), scaled(k, k.declined), k.alreadyLinked > 0 || k.declined > 0)}\n`;
      }
      out += `${NAMES_TOTAL(run.exact ? String(rowsAll) : `about ${rowsAll}`, run.exact ? String(linksAll) : `about ${linksAll}`)}\n`;
    }

    if (run.top.length) {
      out += `\n${NAMES_TOP_HEADING}\n`;
      for (const t of run.top.slice(0, limit)) out += `${NAMES_TOP_LINE(t.name, t.rows)}\n`;
      if (run.top.length > limit) out += `${NAMES_MORE(run.top.length - limit)}\n`;
    }

    if (run.allowed.length) {
      out += `\n${NAMES_ALLOWED_HEADING}\n`;
      for (const a of run.allowed.slice(0, limit)) out += `${NAMES_ALLOWED_LINE(a.name, a.rule, a.rows)}\n`;
      if (run.allowed.length > limit) out += `${NAMES_MORE(run.allowed.length - limit)}\n`;
    }

    if (run.skipped.length || run.skippedUnseen) {
      out += `\n${NAMES_SKIP_HEADING}\n`;
      for (const s of run.skipped.slice(0, limit)) out += `${NAMES_SKIP_LINE(s.name, s.reason, s.rows)}\n`;
      if (run.skipped.length > limit) out += `${NAMES_MORE(run.skipped.length - limit)}\n`;
      if (run.skippedUnseen) out += `${NAMES_SKIP_UNSEEN(run.skippedUnseen)}\n`;
    }
    return `${out}\n${NAMES_NEXT}`;
  } catch (e) {
    console.error(`[graph_look] walk names not read: ${e instanceof Error ? e.message : e}`);
    return UNLINKED_UNREAD;
  }
}
