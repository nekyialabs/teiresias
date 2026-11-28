/**
 * graph_look {mode: walk} with view orphans, unwoven or proposed (links round 1; the unlinked number split in two, 25 Nov 2026). For a
 * mind with the links switch; any other mind has no such view, and the walk says what it always said of an unknown one
 * (tools/graph/walk.ts).
 *
 *   orphans    the live rows on no thing, counted by kind and then a page of them (memory/unlinked.ts holds the definitions), each with
 *              the exact call that would put it on one. "unlinked" is the older name for this view.
 *   unwoven    the live rows woven to no other memory, counted by kind and then a page of them, each with the exact call that would
 *              link it; an observation's row names the thing it sits on.
 *   proposed   the about rows a pass offered that the mind has not answered (ritual_tend answers them).
 *
 * Params: kind (one kind, default all), order (newest or oldest), limit (default 10, at most 50), offset.
 */

import type { Env } from "../../types";
import { UNLINKED_KINDS } from "../../shared/constants";
import { readProposedAbout } from "../../memory/memory-entities";
import { linkCounts, linkRows, pageLimit, pageOffset, unlinkedKindOf, viewKinds, viewTotal, type LinkView } from "../../memory/unlinked";
import {
  UNLINKED_HEADING, UNLINKED_INTRO, UNLINKED_COUNT_LINE, UNLINKED_PAGE_HEADING, UNLINKED_ROW, UNLINKED_MORE, UNLINKED_NONE,
  UNLINKED_NONE_OF, UNLINKED_KIND_NOT_COUNTED, UNLINKED_PAST_END, UNLINKED_BAD_KIND, UNLINKED_BAD_ORDER, UNLINKED_UNREAD, PROPOSED_HEADING, PROPOSED_INTRO,
  PROPOSED_ROW, PROPOSED_MORE, PROPOSED_NONE,
} from "../../voice/graph";
import { snippet } from "../../shared/text";
import { UNLINKED_WORDS_CHARS } from "../../shared/constants";
import { dbOf } from "../../db";

export async function walkLinkView(env: Env, params: Record<string, unknown>, view: LinkView): Promise<string> {
  const kind = unlinkedKindOf(params.kind);
  if (kind === "bad") return UNLINKED_BAD_KIND(String(params.kind), UNLINKED_KINDS);
  const orderGiven = params.order === undefined || params.order === null || params.order === "" ? "newest" : String(params.order).trim().toLowerCase();
  if (orderGiven !== "newest" && orderGiven !== "oldest") return UNLINKED_BAD_ORDER(String(params.order));
  const limit = pageLimit(params.limit);
  const offset = pageOffset(params.offset);
  try {
    const counts = await linkCounts(dbOf(env));
    const all = viewTotal(counts, view);
    let out = `${UNLINKED_HEADING(view, all)}\n\n${UNLINKED_INTRO(view)}\n\n`;
    const counted = viewKinds(view);
    for (const c of counts) if (counted.includes(c.kind)) out += `${UNLINKED_COUNT_LINE(c.kind, view === "orphans" ? c.orphans : c.unwoven, c.total)}\n`;
    // A kind this view does not count (observations are never on no thing; things are not memories): say why, and where to look.
    if (kind && !counted.includes(kind)) return `${out}\n${UNLINKED_KIND_NOT_COUNTED(view, kind)}`;
    const here = kind ? viewTotal(counts.filter((c) => c.kind === kind), view) : all;
    if (here === 0) return `${out}\n${kind ? UNLINKED_NONE_OF(view, kind) : UNLINKED_NONE(view)}`;
    if (offset >= here) return `${out}\n${UNLINKED_PAST_END(here)}`;
    const page = await linkRows(dbOf(env), { view, kind, order: orderGiven, limit, offset });
    out += `\n${UNLINKED_PAGE_HEADING(kind ?? "all kinds", orderGiven, offset + 1, offset + page.rows.length, here)}\n\n`;
    for (const r of page.rows) {
      out += `${UNLINKED_ROW(r.label, r.id, r.day, snippet(r.words, UNLINKED_WORDS_CHARS), r.thing)}\n  ${r.fix}\n`;
    }
    const left = here - offset - page.rows.length;
    if (left > 0) out += `\n${UNLINKED_MORE(view, left, kind, orderGiven, offset + page.rows.length)}\n`;
    return out;
  } catch (e) {
    console.error(`[graph_look] walk ${view} not read: ${e instanceof Error ? e.message : e}`);
    return UNLINKED_UNREAD;
  }
}

export async function walkProposed(env: Env, params: Record<string, unknown>): Promise<string> {
  const limit = pageLimit(params.limit);
  const offset = pageOffset(params.offset);
  try {
    const { total, rows } = await readProposedAbout(env, limit, offset);
    if (total === 0) return `${PROPOSED_HEADING(0)}\n\n${PROPOSED_NONE}`;
    let out = `${PROPOSED_HEADING(total)}\n\n${PROPOSED_INTRO}\n\n`;
    if (!rows.length) return `${out}${UNLINKED_PAST_END(total)}`;
    for (const r of rows) out += `${PROPOSED_ROW(r.id, r.label, r.entity, r.role, r.weight, r.writtenBy, snippet(r.words, UNLINKED_WORDS_CHARS))}\n`;
    const left = total - offset - rows.length;
    if (left > 0) out += `\n${PROPOSED_MORE(left, offset + rows.length)}\n`;
    return out;
  } catch (e) {
    console.error(`[graph_look] walk proposed not read: ${e instanceof Error ? e.message : e}`);
    return UNLINKED_UNREAD;
  }
}
