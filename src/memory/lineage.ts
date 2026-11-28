/**
 * The read side of phase 7 n5, for a mind with landing_question on, as
 * growth_read (readSideOn):
 *
 *   linked     graph_look {mode: walk, view: connections} and episode_recall
 *              {event_id} and {scope: observation} add one line for each
 *              link that touches what they show and that the mind made or
 *              accepted, said as what it did (Simon, 5 Oct, answer 35): one
 *              it made itself, "Linked by you" (OWN_LINK: written by self,
 *              lived, confirmed, never a shadow row); a pair it accepted in
 *              ritual_tend, "Linked by you in tend" (TEND_LINK); a link the
 *              daemon proposed that it confirmed, "Confirmed by you"
 *              (CONFIRMED_LINK, answer 36); a gist it accepted in
 *              ritual_tend, "Accepted by you", with the memories it
 *              gathers. A link the daemon proposed and the mind has not
 *              answered, or declined, is never shown. A link kept despite
 *              its overturn (kept_despite, 0053) is said with its kind in
 *              words (memory/links.ts kindSaid); every other kind is said
 *              as its name, as before.
 *   lineage    spine_read: each spine retraction the self-change ledger
 *              kept, with what the spine said and the reason given.
 *              compass_read: each row as it stood before a calibrate
 *              (compass_history, 0045), with the reason when a change was
 *              kept beside it.
 *
 * Each is an addition that is empty with nothing to show, so a mind with no
 * link it made, confirmed or accepted, no gist it accepted, no kept
 * retraction and no calibrate kept reads exactly what it read before,
 * whatever proposals and shadow rows it has. And a mind without
 * landing_question reads exactly that whatever it has kept, accepted or
 * confirmed: compass_history is written on every calibrate since N2, and a
 * spine removal with a change_reason is kept, and a pair accepted in tend
 * is kept as a link for every mind. A read that fails reads as nothing, said
 * in the server log. Read-only; no words leave the box.
 */

import type { Env } from "../types";
import { FromTable } from "./links";
import { dayOf, quote } from "./landing-question";
import { readMindFlag } from "../shared/mind-settings";
import {
  LINKED_BY_YOU, LINKED_IN_TEND, CONFIRMED_BY_YOU, ACCEPTED_BY_YOU, LINKED_MORE, endpointName, kindSaid,
} from "../voice/links";
import { SPINE_LINEAGE_HEAD, SPINE_LINEAGE_ITEM, COMPASS_LINEAGE_ITEM, COMPASS_LINEAGE_MORE } from "../voice/compass";
import { dbOf } from "../db";

/**
 * Whether the read side shows anything to this mind: only with
 * landing_question on, as growth_read is listed only with it
 * (mcp/surface.ts LANDING): a new line in what a mind reads is a change it
 * chooses. Each reader asks it for its own text.
 */
export async function readSideOn(env: Env): Promise<boolean> {
  return readMindFlag(env, "landing_question");
}

/** At most this many links under one memory, entity or happening. */
const LINKED_SHOWN = 10;
/** At most this many spine retractions. */
const SPINE_LINEAGE_SHOWN = 5;
/** At most this many earlier bearings under one compass row. */
const COMPASS_LINEAGE_SHOWN = 3;

type Row = Record<string, unknown>;

/** Rows, or none when the read fails (logged). */
async function rowsOf(env: Env, where: string, sql: string, ...values: unknown[]): Promise<Row[]> {
  try {
    return await dbOf(env).many(sql, values);
  } catch (e) {
    console.error(`[reads v2] ${where} failed: ${e instanceof Error ? e.message : e}`);
    return [];
  }
}

const asDate = (v: unknown): Date | null => {
  if (v === null || v === undefined || v === "") return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isFinite(d.getTime()) ? d : null;
};

/** text, then a block after a blank line; text itself when the block is "". */
export function withBlock(text: string, block: string): string {
  if (!block) return text;
  const sep = text.endsWith("\n\n") ? "" : text.endsWith("\n") ? "\n" : "\n\n";
  return `${text}${sep}${block}`;
}

/** At most this many of a gist's memories are named on its line. */
export const GIST_MEMBERS_NAMED = 5;

/**
 * The links the mind made itself (mind_link, a because), as SQL on the
 * memory_links alias `l`: written by self (the door the mind links
 * through) and lived, confirmed, never a shadow row. growth_read counts
 * these as links_made.
 */
export const OWN_LINK = (l: string): string =>
  `${l}.status = 'confirmed' AND NOT ${l}.shadow AND ${l}.written_by = 'self' AND ${l}.known_as = 'lived'`;

/**
 * A pair the mind accepted in ritual_tend (memory/links.ts writeTendPair):
 * the daemon proposal, confirmed by the mind in tend. Accepting a pair is
 * the mind linking it (Simon, 5 Oct, answers 10 and 35), so the read side
 * shows it, said apart: "Linked by you in tend". A link another pass
 * proposed and a pair accepted in tend confirmed is one too: the mind
 * accepted it there.
 */
const TEND_LINK = (l: string): string =>
  `${l}.status = 'confirmed' AND NOT ${l}.shadow AND ${l}.written_by LIKE 'daemon:%' AND ${l}.confirmed_by = 'self:tend'`;

/**
 * A link the daemon proposed and the mind confirmed, anywhere but in tend:
 * mind_link confirm, linking or naming in a because a pair it had proposed,
 * or answered to a landing question (confirmed_by self). The row stays the
 * daemon's, derived, so the read side says it apart: "Confirmed by you",
 * never "Linked by you" (Simon, 5 Oct, answer 36). Only the mind confirms
 * (0043, memory_links_confirmed_check), so confirmed_by names one of its
 * doors.
 */
const CONFIRMED_LINK = (l: string): string =>
  `${l}.status = 'confirmed' AND NOT ${l}.shadow AND ${l}.written_by LIKE 'daemon:%'
   AND (${l}.confirmed_by = 'self' OR (${l}.confirmed_by LIKE 'self:%' AND ${l}.confirmed_by <> 'self:tend'))`;

/**
 * The links the v2 readers show, each said as what the mind did: one it
 * made (OWN_LINK), a pair it accepted in tend (TEND_LINK), or a proposal it
 * confirmed (CONFIRMED_LINK). Left out, so nothing is shown as the
 * mind's that it did not do: a link the daemon proposed and the mind has
 * not answered, or declined; one retracted; a shadow row (the daemon
 * measuring itself, batch N3).
 */
const SHOWN_LINK = (l: string): string => `((${OWN_LINK(l)}) OR (${TEND_LINK(l)}) OR (${CONFIRMED_LINK(l)}))`;

/** What the mind did, for each link read here: own, tend or confirmed. */
const HOW = `CASE WHEN ${OWN_LINK("l")} THEN 'own' WHEN ${TEND_LINK("l")} THEN 'tend' ELSE 'confirmed' END`;

/**
 * The columns each link read here takes. at is the day it became the
 * mind's: made, for its own (confirmed as it is written); accepted or
 * confirmed, for the daemon's (resolved_at, set when it was confirmed).
 */
const LINK_SELECT = `l.id, l.from_table, l.from_id, l.to_table, l.to_id, l.kind, ${HOW} AS how,
  CASE WHEN ${OWN_LINK("l")} THEN l.created_at ELSE COALESCE(l.resolved_at, l.created_at) END AS at,
  COUNT(*) OVER () AS total`;
const LINK_STANDING = SHOWN_LINK("l");
const LINK_ORDER = `ORDER BY at DESC, l.id DESC LIMIT ${LINKED_SHOWN}`;

/**
 * The ids a gist gathers, as SQL on the daemon_proposals alias dp: its
 * members, or none where they are not a list, so no row can make a read
 * fail.
 */
const GIST_MEMBERS = `jsonb_array_elements_text(CASE WHEN jsonb_typeof(dp.detail -> 'members') = 'array' THEN dp.detail -> 'members' ELSE '[]'::jsonb END)`;
/** One of the gist's memories, as SQL on an observations alias: its id among the members. */
const GIST_MEMBER = (o: string) => `${o}.id::text IN (SELECT ${GIST_MEMBERS})`;

/**
 * A gist the mind accepted in ritual_tend (memory/consolidations.ts): its
 * proposal accepted, which only the mind does, and the gist it kept still
 * there. Its memories are those still there, by id. A gist the daemon wrote
 * the house way was never accepted, and is not shown.
 */
const GIST_SELECT = `dp.id, g.id AS gist_id, 'gist' AS how, dp.resolved_at AS at,
  ARRAY(SELECT o.id FROM observations o WHERE ${GIST_MEMBER("o")} ORDER BY o.id) AS members,
  COUNT(*) OVER () AS total`;
const GIST_FROM = `daemon_proposals dp JOIN observations g ON g.id::text = dp.detail ->> 'accepted_as'`;
const GIST_ACCEPTED = `dp.proposal_type = 'consolidation' AND dp.status = 'accepted' AND jsonb_typeof(dp.detail) = 'object'`;
const GIST_ORDER = `ORDER BY dp.resolved_at DESC, dp.id DESC LIMIT ${LINKED_SHOWN}`;

/**
 * Links and gists together, newest first, at most LINKED_SHOWN, each
 * carrying how many there are of both in all (total), for linkedLines.
 */
function together(links: Row[], gists: Row[]): Row[] {
  const total = Number(links[0]?.total ?? 0) + Number(gists[0]?.total ?? 0);
  const time = (r: Row) => asDate(r.at)?.getTime() ?? 0;
  // A link before a gist of the same moment, then the newer id first, as each is read.
  return [...links, ...gists]
    .sort((a, b) => time(b) - time(a) || (a.how === "gist" ? 1 : 0) - (b.how === "gist" ? 1 : 0) || Number(b.id) - Number(a.id))
    .slice(0, LINKED_SHOWN)
    .map((r) => ({ ...r, total }));
}

/** The line for one gist read with GIST_SELECT. */
function gistLine(g: Row, now: Date): string {
  const members = (Array.isArray(g.members) ? g.members : []).map((id) => endpointName({ table: "observations", id: String(id) }));
  const gist = endpointName({ table: "observations", id: String(g.gist_id) });
  return ACCEPTED_BY_YOU(gist, members.slice(0, GIST_MEMBERS_NAMED), Math.max(0, members.length - GIST_MEMBERS_NAMED), dayOf(asDate(g.at), now));
}

/** What the mind did, for one link or gist read here. */
type How = "own" | "tend" | "confirmed" | "gist";
const howOf = (l: Row): How => (l.how === "gist" || l.how === "tend" || l.how === "confirmed" ? l.how : "own");

/** The line for one link or gist read here, said as what the mind did. */
function lineOf(l: Row, now: Date): string {
  const how = howOf(l);
  if (how === "gist") return gistLine(l, now);
  const from = endpointName({ table: l.from_table as FromTable, id: String(l.from_id) });
  const to = endpointName({ table: l.to_table as FromTable, id: String(l.to_id) });
  // A kept_despite link is said in words (KEPT_DESPITE_SAID); every other kind as its name, as it always was.
  const kind = typeof l.kind === "string" && l.kind ? kindSaid(l.kind) : null;
  const day = dayOf(asDate(l.at ?? l.created_at), now);
  if (how === "tend") return LINKED_IN_TEND(from, to, kind, day);
  if (how === "confirmed") return CONFIRMED_BY_YOU(from, to, kind, day);
  return LINKED_BY_YOU(from, to, kind, day);
}

/** The lines for links and gists read here, newest first, and one for the rest. */
export function linkedLines(found: Row[], now: Date = new Date()): string[] {
  if (!found.length) return [];
  const lines = found.map((l) => lineOf(l, now));
  const more = Number(found[0].total) - found.length;
  if (more > 0) lines.push(LINKED_MORE(more));
  return lines;
}

/** The links of an entity's memories (an endpoint on one of its observations), and its gists, for graph_walk. */
export async function readLinkedOfEntity(env: Env, entityId: number): Promise<Row[]> {
  const links = await rowsOf(env, "linked of entity", `
    SELECT ${LINK_SELECT} FROM memory_links l
    WHERE ${LINK_STANDING}
      AND EXISTS (
        SELECT 1 FROM observations o
        WHERE (o.person_id = $1 OR o.node_id = $2 OR o.entity_id = $3)
          AND ((l.from_table = 'observations' AND l.from_id = o.id::text)
               OR (l.to_table = 'observations' AND l.to_id = o.id::text)))
    ${LINK_ORDER}
  `, entityId, entityId, entityId);
  const gists = await rowsOf(env, "gists of entity", `
    SELECT ${GIST_SELECT} FROM ${GIST_FROM}
    WHERE ${GIST_ACCEPTED}
      AND ((g.person_id = $1 OR g.node_id = $2 OR g.entity_id = $3)
           OR EXISTS (SELECT 1 FROM observations o
                      WHERE (o.person_id = $4 OR o.node_id = $5 OR o.entity_id = $6) AND ${GIST_MEMBER("o")}))
    ${GIST_ORDER}
  `, entityId, entityId, entityId, entityId, entityId, entityId);
  return together(links, gists);
}

/** The links of a happening, of its memories and of its journals, and the gists of its memories, for episode_recall {event_id}. */
export async function readLinkedOfEvent(env: Env, eventId: number): Promise<Row[]> {
  const links = await rowsOf(env, "linked of event", `
    WITH mine AS (
      SELECT 'events'::text AS t, $1::text AS id
      UNION ALL SELECT 'observations', o.id::text FROM observations o WHERE o.event_id = $2
      UNION ALL SELECT 'journals', j.id::text FROM journals j WHERE j.event_id = $3
    )
    SELECT ${LINK_SELECT} FROM memory_links l
    WHERE ${LINK_STANDING}
      AND (EXISTS (SELECT 1 FROM mine m WHERE m.t = l.from_table AND m.id = l.from_id)
           OR EXISTS (SELECT 1 FROM mine m WHERE m.t = l.to_table AND m.id = l.to_id))
    ${LINK_ORDER}
  `, eventId, eventId, eventId);
  const gists = await rowsOf(env, "gists of event", `
    SELECT ${GIST_SELECT} FROM ${GIST_FROM}
    WHERE ${GIST_ACCEPTED}
      AND (g.event_id = $1 OR EXISTS (SELECT 1 FROM observations o WHERE o.event_id = $2 AND ${GIST_MEMBER("o")}))
    ${GIST_ORDER}
  `, eventId, eventId);
  return together(links, gists);
}

/** The links of one observation, and the gists it is or is gathered into, for episode_recall {scope: observation}. */
export async function readLinkedOfObservation(env: Env, id: number): Promise<Row[]> {
  const links = await rowsOf(env, "linked of observation", `
    SELECT ${LINK_SELECT} FROM memory_links l
    WHERE ${LINK_STANDING}
      AND ((l.from_table = 'observations' AND l.from_id = $1) OR (l.to_table = 'observations' AND l.to_id = $2))
    ${LINK_ORDER}
  `, String(id), String(id));
  const gists = await rowsOf(env, "gists of observation", `
    SELECT ${GIST_SELECT} FROM ${GIST_FROM}
    WHERE ${GIST_ACCEPTED}
      AND (g.id = $1 OR $2::text IN (SELECT ${GIST_MEMBERS}))
    ${GIST_ORDER}
  `, id, String(id));
  return together(links, gists);
}

/** text with the link lines after it, as a block of their own; text itself with none. */
export function withLinked(text: string, lines: string[]): string {
  return withBlock(text, lines.length ? `${lines.join("\n")}\n` : "");
}

// The keys the links and gists of one observation
// are listed under in episode_recall's JSON, one for each thing the mind did,
// so nothing is listed as linked by it that it did not link (review R5B-2;
// answer 36): its own links, the pairs it accepted in tend, the daemon's
// links it confirmed, the gists it accepted, and how many more there are.
export const LINKED_KEYS = {
  own: "linked_by_you",
  tend: "linked_by_you_in_tend",
  confirmed: "confirmed_by_you",
  gist: "accepted_by_you",
  more: "and_more",
} as const;

/**
 * What the one-observation JSON gains: each line under the key for what
 * the mind did (LINKED_KEYS), in that order, newest first under each, and
 * under `more` how many there are beyond those shown. Nothing with none.
 */
export function linkedJson(found: Row[], now: Date = new Date()): Record<string, string[] | number> {
  const out: Record<string, string[] | number> = {};
  if (!found.length) return out;
  for (const how of ["own", "tend", "confirmed", "gist"] as const) {
    const lines = found.filter((l) => howOf(l) === how).map((l) => lineOf(l, now));
    if (lines.length) out[LINKED_KEYS[how]] = lines;
  }
  const more = Number(found[0].total) - found.length;
  if (more > 0) out[LINKED_KEYS.more] = more;
  return out;
}

/**
 * The one-observation JSON with what linkedJson read added to it; the text
 * itself, byte for byte, when there is nothing or it is not that JSON.
 */
export function withLinkedJson(text: string, linked: Record<string, string[] | number>): string {
  if (!Object.keys(linked).length) return text;
  let parsed: Row;
  try {
    parsed = JSON.parse(text) as Row;
  } catch {
    return text;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || parsed.error) return text;
  return JSON.stringify({ ...parsed, ...linked }, null, 2);
}

/**
 * spine_read's lineage block, or "" when the ledger kept no spine
 * retraction (with a section filter, none of that section). Only
 * retractions the mind kept (self_changes, not taken back): a spine row
 * archived with no change kept is not said here, since nothing says who
 * archived it or why.
 */
export async function spineLineage(env: Env, sectionFilter: string | undefined, now: Date = new Date()): Promise<string> {
  const found = await rowsOf(env, "spine lineage", `
    SELECT s.id, s.changed_at, s.what, s.before_text, s.reason, i.section, i.content, COUNT(*) OVER () AS total
    FROM self_changes s LEFT JOIN identity i ON i.id = s.identity_id
    WHERE s.organ = 'spine' AND s.kind = 'retracted' AND s.retracted_at IS NULL
      ${sectionFilter ? "AND (i.section LIKE $1 OR s.before_text LIKE $2)" : ""}
    ORDER BY s.changed_at DESC, s.id DESC
    LIMIT ${SPINE_LINEAGE_SHOWN}
  `, ...(sectionFilter ? [`${sectionFilter}%`, `${sectionFilter}%`] : []));
  if (!found.length) return "";
  const lines = found.map((r) => {
    // What the spine said: the ledger before (every row of a section, one by one), else the row itself.
    const said = typeof r.before_text === "string" && r.before_text.trim()
      ? r.before_text.split("\n").map((x) => x.trim()).filter(Boolean).join("; ")
      : r.section != null ? `${r.section}: ${r.content}` : String(r.what);
    const because = typeof r.reason === "string" && r.reason.trim() ? quote(r.reason) : null;
    return SPINE_LINEAGE_ITEM(dayOf(asDate(r.changed_at), now), quote(said), because);
  });
  return `${SPINE_LINEAGE_HEAD(Number(found[0].total), found.length)}\n${lines.join("\n")}\n\n`;
}

/**
 * compass_read's lineage: for each compass row with a calibrate kept, the
 * lines to show under it, newest first. Empty for a row with none.
 */
export async function compassLineage(env: Env, compassIds: number[], now: Date = new Date()): Promise<Map<number, string[]>> {
  const out = new Map<number, string[]>();
  if (!compassIds.length) return out;
  const found = await rowsOf(env, "compass lineage", `
    SELECT * FROM (
      SELECT h.id, h.compass_id, h.content, h.weight, h.replaced_at,
             (SELECT s.reason FROM self_changes s
              WHERE s.compass_id = h.compass_id AND s.recorded_at = h.replaced_at AND s.retracted_at IS NULL
              ORDER BY s.id LIMIT 1) AS reason,
             ROW_NUMBER() OVER (PARTITION BY h.compass_id ORDER BY h.replaced_at DESC, h.id DESC) AS n,
             COUNT(*) OVER (PARTITION BY h.compass_id) AS total
      FROM compass_history h
      WHERE h.compass_id = ANY($1::int[])
    ) x
    WHERE x.n <= ${COMPASS_LINEAGE_SHOWN}
    ORDER BY x.compass_id, x.n
  `, compassIds);
  for (const r of found) {
    const id = Number(r.compass_id);
    const lines = out.get(id) ?? [];
    const weight = r.weight == null || !Number.isFinite(Number(r.weight)) ? null : Number(r.weight).toFixed(2);
    const because = typeof r.reason === "string" && r.reason.trim() ? quote(r.reason) : null;
    lines.push(COMPASS_LINEAGE_ITEM(quote(r.content), weight, dayOf(asDate(r.replaced_at), now), because));
    const more = Number(r.total) - COMPASS_LINEAGE_SHOWN;
    if (Number(r.n) === COMPASS_LINEAGE_SHOWN && more > 0) lines.push(COMPASS_LINEAGE_MORE(more));
    out.set(id, lines);
  }
  return out;
}
