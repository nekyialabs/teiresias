/**
 * handleMindLink: mind_link (batch L, 0043; docs/phase7/plan.md section 4 L,
 * forgetting-links.md item G). The mind links two of its memories, answers
 * a link the daemon proposed, takes one back, or lists them.
 *
 *   link     {from: {t, id}, to: {t, id}, kind?, reason?}: from rests on to
 *            (no kind), or continues, resolves, overturned, restates,
 *            resonates with or changed_mind about it, or keeps it despite
 *            having overturned it (kept_despite, 0053: refused with no
 *            reason, as it is "for this reason"). With a kind, from must be
 *            the later memory. With to {date} (and t, to narrow it) it lists
 *            that day's memories and asks for an id: it never stores a guess.
 *   confirm  {link_id, reason?}: a link the daemon proposed, confirmed by
 *            the mind. The row stays the daemon's, and is said as confirmed
 *            by the mind, never as its own (Simon, 5 Oct, answer 36).
 *   decline  {link_id, reason?}: a link the daemon proposed, refused.
 *   retract  {link_id, reason?}: a link the mind made or confirmed, taken
 *            back. It stays in the history, marked; the pair can be linked
 *            again.
 *   list     {from?}: every link from or to one memory, newest first, or
 *            with no from the live links, newest first. Under a link the
 *            daemon proposed, one short line on why (its judgment, or the
 *            words it read; Simon, 5 Oct, answer 12).
 *
 * t is observations, journals, events, identity or compass (or the same
 * name without the s). Linking, and confirming, touches each observation it
 * names (linked_at), which a mind whose forgetting row names link counts
 * against the deep. Shadow rows (the daemon measuring itself) are never
 * shown. Every reply that names a link says its kind as its name, but
 * kept_despite in words (memory/links.ts kindSaid), so a mind with no
 * kept_despite link reads what it read.
 *
 * Listed and answered only for a mind with the links flag (mcp/surface.ts,
 * linksTools); this module answers whoever calls it, so the surface decides.
 */

import type { Env, MCPToolDefinition } from "../../types";
import { mcpContext } from "../../memory/context";
import {
  confirmLink, declineLink, endpointOf, kindOf, LinkRefused, readDay, readLinks, readWords, retractLink, tableOf,
  writeOwnLink, Endpoint,
} from "../../memory/links";
import { withTx } from "../../memory/tx";
import { memoryOf, readAboutRowsOf } from "../../memory/memory-entities";
import { readMindFlag } from "../../shared/mind-settings";
import { ABOUT_LIST_DECLINE, ABOUT_LIST_HEADING, ABOUT_LIST_LINE } from "../../voice/about";
import { releaseReceipt, takeReceipt, withAllowRepeat } from "../../memory/receipts";
import { ALL_LINK_KINDS, LINK_TABLES } from "../../shared/constants";
import {
  MIND_LINK_DESCRIPTION_ACCEPTED, MIND_LINK_KEPT_DESPITE, LINKED, ALREADY_LINKED, LINKED_CONFIRMING, CONFIRMED,
  DECLINED, RETRACTED, LINK_REFUSED, LINK_FROM_PROBLEM, LINK_TO_PROBLEM, LINK_NEEDS_TO, LINK_NOT_A_DAY, LINK_NEEDS_ID,
  LINK_UNKNOWN_ACTION, DAY_LIST, LINKS_OF, NO_LINKS, LINK_LINE, endpointName, kindSaid, LINK_T_UNKNOWN,
  MIND_LINK_PARAMS,
} from "../../voice/links";

// The mind_link tool's description (voice/links), then MIND_LINK_KEPT_DESPITE.
export const MIND_LINK_DESCRIPTION = MIND_LINK_DESCRIPTION_ACCEPTED + MIND_LINK_KEPT_DESPITE;

/** mind_link's definition, listed only for a mind with the links flag (mcp/surface.ts, linksTools). */
export const MIND_LINK_TOOL: MCPToolDefinition = withAllowRepeat({
  name: "mind_link",
  description: MIND_LINK_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["link", "confirm", "decline", "retract", "list"], description: MIND_LINK_PARAMS.action },
      from: {
        type: "object",
        description: MIND_LINK_PARAMS.from,
        properties: { t: { type: "string", enum: [...LINK_TABLES] }, id: { type: "number" } },
        required: ["t", "id"],
      },
      to: {
        type: "object",
        description: MIND_LINK_PARAMS.to,
        properties: { t: { type: "string", enum: [...LINK_TABLES] }, id: { type: "number" }, date: { type: "string" } },
      },
      kind: { type: "string", enum: [...ALL_LINK_KINDS], description: MIND_LINK_PARAMS.kind },
      reason: { type: "string", description: MIND_LINK_PARAMS.reason },
      link_id: { type: "number", description: MIND_LINK_PARAMS.link_id },
    },
    required: [],
  },
});

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** A YYYY-MM-DD that is a day on the calendar, and one Postgres can read (year 1 on). */
function isDay(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < "0001-01-01") return false;
  const d = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === day;
}

/** MCP clients sometimes send an object as a JSON string. */
function structured(v: unknown): unknown {
  if (typeof v !== "string") return v;
  const s = v.trim();
  if (!s.startsWith("{")) return v;
  try { return JSON.parse(s); } catch { return v; }
}

/** A link number: a whole number from 1, small enough to bind exactly (memory_links.id is BIGSERIAL). */
function linkId(v: unknown): number | null {
  const n = typeof v === "string" ? Number(v.trim().replace(/^#/, "")) : v;
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : null;
}

/**
 * The about rows of one memory, each as the mind reads it (thing, role, weight, status), after its links: "" when it has none. A read
 * that fails is said and shows none; the links above it are not lost to it.
 */
async function aboutLines(env: Env, of: Endpoint): Promise<string> {
  try {
    // Behind the links switch, as every reader of about is (the tool itself is listed only with it; this holds when it is called directly).
    if (!(await readMindFlag(env, "links"))) return "";
    const mem = memoryOf(of.table, of.id);
    if (!mem) return "";
    const rows = await readAboutRowsOf(env, mem);
    if (!rows.length) return "";
    const lines = [ABOUT_LIST_HEADING(endpointName(of)), ...rows.map((r) => ABOUT_LIST_LINE(r.entity, r.role, r.weight, r.status, r.derived))];
    // A link read from the words that stands (the name pass's) is the mind's to decline: say how, once, where it sees it.
    if (rows.some((r) => r.derived && r.status === "confirmed")) lines.push(ABOUT_LIST_DECLINE(mem.table, mem.id));
    return `\n${lines.join("\n")}`;
  } catch (e) {
    console.error(`[mind_link] about not read: ${e instanceof Error ? e.message : e}`);
    return "";
  }
}

/** The words of an endpoint, from readWords; undefined when its memory is gone. */
const wordsOf = (words: Map<string, string>, e: Endpoint): string | undefined => words.get(`${e.table}:${e.id}`);

export async function handleMindLink(env: Env, params: Record<string, unknown>): Promise<string> {
  const action = text(params.action) ?? "link";
  // The mind's own act: a link it writes is lived.
  const ctx = mcpContext({ knownAs: "lived" });
  const reason = text(params.reason);

  try {
    switch (action) {
      case "link": {
        const from = endpointOf(structured(params.from));
        if (typeof from === "string") return LINK_REFUSED(LINK_FROM_PROBLEM(from));
        const rawTo = structured(params.to) as Record<string, unknown> | undefined;
        if (!rawTo || typeof rawTo !== "object") return LINK_REFUSED(LINK_NEEDS_TO);
        if (rawTo.date !== undefined) {
          const day = typeof rawTo.date === "string" ? rawTo.date.trim() : "";
          if (!day) return LINK_REFUSED(LINK_NEEDS_TO);
          if (!isDay(day)) return LINK_REFUSED(LINK_TO_PROBLEM(LINK_NOT_A_DAY(day)));
          const only = rawTo.t === undefined ? null : tableOf(rawTo.t);
          if (rawTo.t !== undefined && !only) return LINK_REFUSED(LINK_TO_PROBLEM(LINK_T_UNKNOWN(LINK_TABLES)));
          return DAY_LIST(day, await readDay(env, day, only as (typeof LINK_TABLES)[number] | null));
        }
        const to = endpointOf(rawTo);
        if (typeof to === "string") return LINK_REFUSED(LINK_TO_PROBLEM(to));
        const k = kindOf(params.kind);
        if (typeof k === "string") return LINK_REFUSED(k);
        const kind = k.kind;
        // The call's write receipt, first in the transaction (memory/receipts.ts); handed back when the link was there already.
        const w = await withTx(env, async (tx) => {
          await takeReceipt(tx);
          const written = await writeOwnLink(tx, ctx, { from, to, kind, reason });
          if (written.existing && !written.confirmedNow) await releaseReceipt(tx);
          return written;
        });
        if (w.confirmedNow) return LINKED_CONFIRMING(w.id, from, to, kind);
        return w.existing ? ALREADY_LINKED(w.id, from, to, kind) : LINKED(w.id, from, to, kind);
      }
      case "confirm":
      case "decline":
      case "retract": {
        const id = linkId(params.link_id);
        if (!id) return LINK_REFUSED(LINK_NEEDS_ID(action));
        if (action === "confirm") return CONFIRMED(await withTx(env, (tx) => confirmLink(tx, ctx, id, reason)));
        if (action === "decline") return DECLINED(await withTx(env, (tx) => declineLink(tx, ctx, id, reason)));
        return RETRACTED(await withTx(env, (tx) => retractLink(tx, ctx, id, reason)));
      }
      case "list": {
        let of: Endpoint | null = null;
        if (params.from !== undefined && params.from !== null) {
          const from = endpointOf(structured(params.from));
          if (typeof from === "string") return LINK_REFUSED(LINK_FROM_PROBLEM(from));
          of = from;
        }
        const { total, rows } = await readLinks(env, of);
        // For one memory, what it is about too (links round 1): the things it reaches, as the links are the memories it reaches.
        const about = of ? await aboutLines(env, of) : "";
        if (!rows.length) return NO_LINKS(of) + about;
        const words = await readWords(env, rows.flatMap((l) => [l.from, l.to]));
        return [LINKS_OF(of, total, rows.length), ...rows.map((l) => LINK_LINE(l, wordsOf(words, l.from), wordsOf(words, l.to)))].join("\n") + about;
      }
      default:
        return LINK_UNKNOWN_ACTION(action);
    }
  } catch (e) {
    if (e instanceof LinkRefused) return LINK_REFUSED(e.message);
    throw e;
  }
}
