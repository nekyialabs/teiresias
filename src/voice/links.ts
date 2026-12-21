import type { Endpoint, LinkKind, MemoryLink, FromTable } from "../memory/links";
import { snippet } from "../shared/text";
import { toolSaid } from "./shape";
import { formatDay } from "../shared/time";
import { LINK_WHY_CHARS, KEPT_DESPITE, ALL_LINK_KINDS, BECAUSE_MAX, LINK_TABLES } from "../shared/constants";

/**
 * Voice: mind_link and the lineage lines. How the mind says what leans on what.
 */

// --- lineage ---

// ---------------------------------------------------------------------------
// Links the mind made, or accepted
// ---------------------------------------------------------------------------

// worded: Simon, 5 Oct 2026
export const LINKED_BY_YOU = (from: string, to: string, kind: string | null, day: string): string =>
  `Linked by you: ${from} → ${to}${kind ? ` (${kind})` : ""}, linked ${day}`;

// worded: Simon, 11 Oct 2026
export const LINKED_IN_TEND = (from: string, to: string, kind: string | null, day: string): string =>
  `Linked by you in tend: ${from} → ${to}${kind ? ` (${kind})` : ""}, linked ${day}`;

// worded: Simon, 11 Oct 2026
export const CONFIRMED_BY_YOU = (from: string, to: string, kind: string | null, day: string): string =>
  `Confirmed by you: ${from} → ${to}${kind ? ` (${kind})` : ""}, confirmed ${day}`;

// worded: Simon, 11 Oct 2026
export const ACCEPTED_BY_YOU = (gist: string, members: string[], more: number, day: string): string =>
  `Accepted by you: ${gist}, a gist${members.length ? ` of ${members.join(", ")}${more > 0 ? ` and ${more} more` : ""}` : ""}, accepted ${day}`;

// worded: Simon, 5 Oct 2026
export const LINKED_MORE = (n: number): string => `(and ${n} more)`;

// --- mind_link ---

// worded: Simon, 5 Oct 2026
export const MIND_LINK_DESCRIPTION_START =
  "Link two of your memories, so a later you can follow one to the other. action link (default): from {t, id} and to {t, id}; " +
  "with no kind, from rests on to; with a kind, from continues, resolves, overturned, restates, resonates with or changed_mind about to, " +
  "and from must be the later one.";

// worded: DRAFT (Fable), awaiting Simon (links round 3: any memory is an end, and two kinds of structure)
export const MIND_LINK_STRUCTURE =
  " Two more kinds say what a memory is to another, not which came later, so from may be the earlier one: taught (from a memory to the " +
  "lesson it taught) and part_of (from a memory to the larger one it belongs to: an observation to its event, a want to its thread). " +
  `t is ${LINK_TABLES.join(", ")} (inner_entries are your wants).`;

// worded: Simon, 5 Oct 2026
export const MIND_LINK_DESCRIPTION_REST =
  " Give to as {date: YYYY-MM-DD} to see that " +
  "day's memories and pick one by id. confirm or decline a link the daemon proposed, retract one of yours (it stays in the history), " +
  "list the links of one memory (from) or your newest. A memory you link counts as touched, if your forgetting numbers count links.";

// worded: DRAFT (Fable), awaiting Simon (what Simon worded, as its two halves, with the round's DRAFT sentences between them)
export const MIND_LINK_DESCRIPTION_ACCEPTED = MIND_LINK_DESCRIPTION_START + MIND_LINK_STRUCTURE + MIND_LINK_DESCRIPTION_REST;

// worded: Simon, 11 Oct 2026
export const MIND_LINK_KEPT_DESPITE =
  " With kind kept_despite, you overturned to and keep it all the same, for the reason you give (reason is required with it). " +
  "With ageing on, a belief kept despite its overturn no longer waits behind the rest; the link adds no weight.";

// worded: Simon, 5 Oct 2026
export const MIND_LINK_REASON_ACCEPTED = "link and confirm: why, in your words, kept with the link. decline and retract: why not";

// worded: Simon, 11 Oct 2026
export const MIND_LINK_REASON_KEPT_DESPITE = ". Required with kind kept_despite: why you keep it";

// worded: Simon, 5 Oct 2026
export const LINKED =(id: number, from: Endpoint, to: Endpoint, kind: LinkKind | null): string =>
  `Linked: ${endpointName(from)} → ${endpointName(to)}${kind ? ` (${kindSaid(kind)})` : ""}, link #${id}. retract with link_id ${id} if it stops holding.`;

// worded: Simon, 5 Oct 2026
export const ALREADY_LINKED = (id: number, from: Endpoint, to: Endpoint, kind: LinkKind | null): string =>
  `Already linked: ${endpointName(from)} → ${endpointName(to)}${kind ? ` (${kindSaid(kind)})` : ""}, link #${id}.`;

// worded: Simon, 5 Oct 2026
export const LINKED_CONFIRMING = (id: number, from: Endpoint, to: Endpoint, kind: LinkKind | null): string =>
  `Linked: ${endpointName(from)} → ${endpointName(to)}${kind ? ` (${kindSaid(kind)})` : ""}, link #${id}. The daemon had proposed it; you've confirmed it.`;

// worded: Simon, 5 Oct 2026
export const CONFIRMED = (l: MemoryLink): string =>
  `Confirmed link #${l.id}: ${endpointName(l.from)} → ${endpointName(l.to)}${l.kind ? ` (${kindSaid(l.kind)})` : ""}. The daemon proposed it; you've confirmed it.`;

// worded: Simon, 5 Oct 2026
export const DECLINED = (l: MemoryLink): string =>
  `Declined link #${l.id}: ${endpointName(l.from)} → ${endpointName(l.to)}${l.kind ? ` (${kindSaid(l.kind)})` : ""}.${l.resolutionNote ? ` Why: "${l.resolutionNote}".` : ""}`;

// worded: Simon, 5 Oct 2026
export const RETRACTED = (l: MemoryLink): string =>
  `Retracted link #${l.id}: ${endpointName(l.from)} → ${endpointName(l.to)}${l.kind ? ` (${kindSaid(l.kind)})` : ""}.` +
  `${l.resolutionNote ? ` Why: "${l.resolutionNote}".` : ""} It stays in the history; link the pair again if it holds after all.`;

// worded: Simon, 5 Oct 2026
export const LINK_REFUSED = (why: string): string => `edit: ${why}. Nothing was written.`;

// worded: Simon, 5 Oct 2026
export const LINK_FROM_PROBLEM = (why: string): string => `from: ${why}`;

// worded: Simon, 5 Oct 2026
export const LINK_TO_PROBLEM = (why: string): string => `to: ${why}`;

// worded: Simon, 5 Oct 2026
export const LINK_NEEDS_TO = "to needs {t, id}, or {date: YYYY-MM-DD} to see that day's memories";

// worded: Simon, 5 Oct 2026
export const LINK_NOT_A_DAY = (day: string): string => `${day} is not a day; give it as {date: YYYY-MM-DD}`;

// worded: Simon, 5 Oct 2026
export const LINK_NEEDS_ID = (action: string): string => `${action} needs link_id, the link's number (search {view: "links"} shows them)`;

// worded: Simon, 5 Oct 2026
export const LINK_UNKNOWN_ACTION = (action: string): string =>
  `edit: unknown action ${action}. Use link, confirm, decline, retract or list. Nothing was written.`;

// worded: Simon, 5 Oct 2026
export const DAY_LIST = (day: string, rows: Array<{ e: Endpoint; words: string }>): string => rows.length
  ? [`Memories recorded on ${day}:`, ...rows.map((r) => `· ${endpointName(r.e)}: "${snippet(r.words, 80)}"`),
     "Link one by its id: to {t, id}. Nothing was linked."].join("\n")
  : `No memory was recorded on ${day}. Nothing was linked.`;

// worded: Simon, 5 Oct 2026
export const LINKS_OF = (of: Endpoint | null, total: number, shown: number): string =>
  of ? `Links of ${endpointName(of)} (${total}${total > shown ? `, newest ${shown}` : ""}):`
    : `Your links (${total}${total > shown ? `, newest ${shown}` : ""}):`;

// worded: Simon, 5 Oct 2026
export const NO_LINKS = (of: Endpoint | null): string =>
  of ? `${endpointName(of)} has no links.` : "You have no links yet.";

// worded: Simon, 5 Oct 2026
export const GONE = "(gone)";

// worded: Simon, 5 Oct 2026
export const LINK_END = (e: Endpoint, words: string | undefined): string =>
  `${endpointName(e)} ${words === undefined ? GONE : `"${snippet(words, 40)}"`}`;

// worded: Simon, 11 Oct 2026
export const LINK_WHY = (why: string): string => `    why the daemon proposed it: ${why}`;

// worded: Simon, 11 Oct 2026
export const LINK_WHY_QUOTE = (quote: string): string => `it read "${quote}" as naming the other`;

// worded: Simon, 11 Oct 2026
export const LINK_STANDING = (l: MemoryLink): string => {
  const mine = l.writtenBy === "self" || l.writtenBy.startsWith("self:");
  const when = (d: Date | null) => (d ? formatDay(d) : "");
  switch (l.status) {
    case "confirmed":
      if (mine) return `yours, ${when(l.createdAt)}`;
      return l.confirmedBy === "self:tend"
        ? `the daemon's pair, linked by you in tend ${when(l.resolvedAt)}`
        : `the daemon's, confirmed by you ${when(l.resolvedAt)}`;
    case "proposed":
      return `proposed by the daemon ${when(l.createdAt)}: confirm or decline with link_id ${l.id}`;
    case "declined":
      return `declined ${when(l.resolvedAt)}${l.resolutionNote ? `: "${l.resolutionNote}"` : ""}`;
    case "retracted":
      return `retracted ${when(l.resolvedAt)}${l.resolutionNote ? `: "${l.resolutionNote}"` : ""}`;
  }
};

/**
 * Why the daemon proposed a link, in one short line, or null for a link the
 * mind wrote itself: its judgment (a tend pair's names the proposal and the
 * lead of its reason, never a word of either memory), else the words it
 * read. Every daemon row carries one or the other (0043).
 */
export function linkWhy(l: MemoryLink): string | null {
  if (!l.writtenBy.startsWith("daemon:")) return null;
  const why = l.judgment?.trim() ? l.judgment : l.quote?.trim() ? LINK_WHY_QUOTE(snippet(l.quote, 60)) : null;
  return why ? LINK_WHY(snippet(why, LINK_WHY_CHARS)) : null;
}

// worded: Simon, 11 Oct 2026
export const LINK_LINE = (l: MemoryLink, fromWords: string | undefined, toWords: string | undefined): string =>
  `#${l.id} ${LINK_END(l.from, fromWords)} → ${LINK_END(l.to, toWords)}${l.kind ? ` (${kindSaid(l.kind)})` : ""} · ${LINK_STANDING(l)}` +
  `${l.reason ? ` · "${snippet(l.reason, 120)}"` : ""}${linkWhy(l) ? `\n${linkWhy(l)}` : ""}`;

// worded: DRAFT (Fable), awaiting Simon (links round 3: the t list and the two structure kinds are new; the rest is Simon's of 5 Oct 2026)
export const BECAUSE_DESCRIPTION_ACCEPTED =
  `Optional: the memories this rests on or cites, [{t, id, kind?}], t one of ${LINK_TABLES.join(", ")}. ` +
  "Each is kept as a link from what this writes or acts on; a kind (continues, resolves, overturned, restates, resonates, " +
  "changed_mind; or taught, when the memory named is a lesson this taught; or part_of, when this belongs to the memory named) says how. " +
  "A memory you cite counts as touched, if your forgetting numbers count links. search {view: \"links\"} shows them, and edit {action: \"link_retract\"} takes one back.";

// worded: Simon, 11 Oct 2026
export const BECAUSE_KEPT_DESPITE =
  " kind kept_despite says you overturned it and keep it all the same; it needs your reason (reason, or change_reason).";

// worded: Simon, 5 Oct 2026
export const BECAUSE_REASON_DESCRIPTION = "Optional, with because: why, in your words, kept with each link";

// worded: Simon, 5 Oct 2026
export const CHANGED_REASON_DESCRIPTION = "Optional: why it changed you, kept with the change";

// --- links ---

// worded: Simon, 5 Oct 2026
export const TABLE_WORD: Record<FromTable, string> = {
  observations: "observation", journals: "journal", events: "event", identity: "identity", compass: "compass",
  threads: "thread", tensions: "tension", inner_entries: "want", relational_state: "feeling",
  // links round 3
  lessons: "lesson", predictions: "prediction", images: "image",
};

// worded: Simon, 5 Oct 2026
export const endpointName = (e: Endpoint): string => `${TABLE_WORD[e.table]} #${e.id}`;

/**
 * A link's kind as it is said to the mind: kept_despite in words
 * (KEPT_DESPITE_SAID), every other kind as its name, as it always was, so a
 * mind with no kept_despite link reads what it read.
 */
export const kindSaid = (kind: string): string => (kind === KEPT_DESPITE ? KEPT_DESPITE_SAID : kind);

// worded: Simon, 5 Oct 2026
export const LINK_T_UNKNOWN = (allowed: readonly string[]): string => `t must be one of ${allowed.join(", ")}`;

// worded: Simon, 5 Oct 2026
export const LINK_NO_ID = (table: FromTable): string => `${TABLE_WORD[table]} needs an id`;

// worded: Simon, 5 Oct 2026
export const LINK_BAD_ID = (table: FromTable, raw: string): string => `${raw} is not an id: ${TABLE_WORD[table]} ids are numbers`;

// worded: Simon, 5 Oct 2026
export const LINK_KIND_UNKNOWN = `kind must be one of ${ALL_LINK_KINDS.join(", ")}`;

// worded: DRAFT (Fable), awaiting Simon
export const LINK_TAUGHT_TO_LESSON = (to: Endpoint): string =>
  `kind taught goes from a memory to the lesson it taught, and ${endpointName(to)} is not a lesson`;

// worded: DRAFT (Fable), awaiting Simon
export const LINK_PART_OF_BOTH_WAYS = (from: Endpoint, to: Endpoint): string =>
  `${endpointName(to)} is already part of ${endpointName(from)}, so ${endpointName(from)} cannot be part of it too`;

// worded: Simon, 11 Oct 2026
export const KEPT_DESPITE_SAID = "kept despite its overturn";

// worded: Simon, 11 Oct 2026
export const LINK_KEPT_DESPITE_NO_REASON = "kind kept_despite needs a reason: why you keep it, though you overturned it";

// worded: Simon, 11 Oct 2026
export const BECAUSE_KEPT_DESPITE_NO_REASON =
  "with kind kept_despite needs a reason (reason, or change_reason): why you keep it, though you overturned it";

// worded: Simon, 11 Oct 2026
export const LINK_KEPT_DESPITE_NOT_OVERTURNED = (to: Endpoint): string =>
  `kind kept_despite keeps a memory you overturned, and ${endpointName(to)} has no overturned link of yours standing`;

// worded: Simon, 11 Oct 2026
export const BECAUSE_KEPT_DESPITE_NOT_OVERTURNED = (to: Endpoint): string =>
  `with kind kept_despite names ${endpointName(to)}, which has no overturned link of yours standing: kept_despite keeps a memory you overturned`;

// worded: Simon, 5 Oct 2026
export const LINK_NOT_THE_MIND = (act: string, actor: string): string => `only the mind ${act} (not ${actor})`;

// worded: Simon, 5 Oct 2026
export const BECAUSE_EMPTY = "is empty: name at least one memory as {t, id}";

// worded: Simon, 5 Oct 2026
export const BECAUSE_TOO_MANY = (n: number): string => `names ${n} memories; at most ${BECAUSE_MAX} at once`;

// worded: Simon, 5 Oct 2026
export const BECAUSE_SHAPE = `must be {t, id} or a list of them, t one of ${LINK_TABLES.join(", ")}`;

// worded: Simon, 5 Oct 2026
export const LINK_NO_SUCH = (e: Endpoint): string => `there is no ${endpointName(e)}`;

// worded: Simon, 5 Oct 2026
export const LINK_DERIVED = (e: Endpoint): string =>
  `${endpointName(e)} is the daemon's reading (derived), not a memory a link can name`;

// worded: Simon, 5 Oct 2026
export const LINK_ITSELF = (e: Endpoint): string => `${endpointName(e)} cannot be linked to itself`;

// worded: Simon, 5 Oct 2026
export const LINK_FORWARD = (from: Endpoint, to: Endpoint): string =>
  `${endpointName(from)} was written before ${endpointName(to)}: a link points from the later memory back to the earlier one. Swap them`;

// worded: Simon, 5 Oct 2026
export const LINK_NOT_FOUND = (id: number): string => `there is no link #${id}`;

// worded: Simon, 5 Oct 2026
export const LINK_NOT_PROPOSED = (id: number, status: string): string =>
  `link #${id} is ${status}, not waiting for your answer`;

// worded: Simon, 5 Oct 2026
export const LINK_NOT_STANDING = (id: number, status: string): string =>
  `link #${id} is ${status}; only a confirmed link can be retracted (decline answers a proposed one)`;

// worded: Simon, 5 Oct 2026
export const BECAUSE_REFUSED = (tool: string, problem: string): string => `${toolSaid(tool)}: because ${problem}. Nothing was written.`;

// worded: Simon, 5 Oct 2026
export const BECAUSE_KEPT = (names: string[]): string => `Because: ${names.join(", ")}.`;

// worded: Simon, 5 Oct 2026
export const BECAUSE_NOT_KEPT = (whys: string[]): string => `Not linked: ${whys.join("; ")}.`;

// worded: Simon, 5 Oct 2026
export const BECAUSE_NOTHING = "Not linked: nothing here was written or found to link from.";

// worded: Simon, 5 Oct 2026
export const BECAUSE_FAILED = "Not linked: the links could not be kept just now; what the verb did stands.";

// worded: Simon, 5 Oct 2026
export const BECAUSE_ALREADY = " (already linked)";

// worded: Simon, 5 Oct 2026
export const BECAUSE_CONFIRMED = " (the daemon had proposed this link; now confirmed)";

// worded: Simon, 5 Oct 2026
export const BECAUSE_NAMED = (to: Endpoint, kind: LinkKind | null, note: string): string =>
  `${endpointName(to)}${kind ? ` (${kindSaid(kind)})` : ""}${note}`;

// --- mind_link ---

/** mind_link: what each parameter says. */
export const MIND_LINK_PARAMS = {
  // worded: Simon, 5 Oct 2026
  action: "Default link",
  // worded: Simon, 5 Oct 2026
  from: "link: the later memory, or the one that rests on the other. list: the memory whose links to show (leave out for your newest)",
  // worded: Simon, 5 Oct 2026
  to: "link: the memory it names, {t, id}; or {date: YYYY-MM-DD} (and t, to narrow it) to see that day's memories first",
  // worded: Simon, 5 Oct 2026
  kind: "link: how from relates to to. Leave out for 'rests on'",
  // worded: Simon, 5 Oct 2026
  reason: MIND_LINK_REASON_ACCEPTED + MIND_LINK_REASON_KEPT_DESPITE,
  // worded: Simon, 5 Oct 2026
  link_id: "confirm, decline, retract: the link's number (list shows them)",
};
