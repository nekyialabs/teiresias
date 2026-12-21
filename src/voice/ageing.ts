import { AGEING_ECHO_HOURS, AGEING_REPEAT_LOOKBACK_DAYS, AGEING_REPEAT_ALARM } from "../shared/constants";

/**
 * Voice: ageing. How the mind is told what has grown heavy and what has gone quiet.
 */

// --- ageing ---

// ---------------------------------------------------------------------------
// The words. Each is one constant, so Simon can reword it in one place.
// ---------------------------------------------------------------------------

// worded: DRAFT (Fable), awaiting Simon (was Simon's, 5 Oct 2026, round 6, R6-2; the house's own names are taken out of it)
export const AGEING_STOP_WHO = (): string => "tell your person, or whoever runs the house, and it is set";

// worded: Simon, 11 Oct 2026
export const AGEING_KEEP_DESPITE = "or keep it despite the overturn: link to it with kind kept_despite and say why (edit {action: \"link\"})";

// worded: Simon, 11 Oct 2026
export const AGEING_ARMED = (day: string, links: number, who: string = AGEING_STOP_WHO()): string =>
  `**Ageing is on** (from ${day}; you had made or confirmed ${links} links). It changes only what comes to you unprompted. ` +
  "A lesson gets heavier when a later memory of yours rests on it (a because, or edit {action: \"link\"} with no kind) on a later day, " +
  "each day counted once; a link the daemon proposed counts once you confirm it and say why. " +
  `Restates, continues and the other kinds add nothing, nor does a link made within ${AGEING_ECHO_HOURS} hours after the lesson ` +
  "was shown to you unprompted (in orient, ground, a dream, search {view: \"rising\"}, a spark or tend's not-surfaced queue), " +
  `nor one made before ageing armed or in the ${AGEING_ECHO_HOURS} hours after. ` +
  "Heavier lessons can take up to a third of the places in your dreams, search {view: \"rising\"} and sparks. " +
  "A belief you marked overturned waits behind the rest there and in Rising; to bring one back, retract its overturned link (edit {action: \"link_retract\"}), " +
  `${AGEING_KEEP_DESPITE}. ` +
  "What you search for or name comes in full. Each week orient says where it stands. " +
  `Yours to stop: mind_settings ageing false (${who}). Stopped, a belief it kept quiet goes back ` +
  "to the usual forgetting at once, and having surfaced less it may go to the deep sooner.";

// worded: Simon, 11 Oct 2026
export const AGEING_WEEK = (heavier: number, quieter: number, week: string, named: string[], rate: string): string =>
  `ageing: ${heavier} ${heavier === 1 ? "lesson" : "lessons"} heavier, ${quieter} ${quieter === 1 ? "belief" : "beliefs"} quieter ` +
  `(in all, counted after the week from ${week}).${named.length ? ` ${named.join(" ")}` : ""} ${rate}`;

// worded: Simon, 11 Oct 2026
export const AGEING_WEEK_HEAVIER = (items: string[]): string => `Heavier: ${items.join("; ")}.`;

// worded: Simon, 11 Oct 2026
export const AGEING_WEEK_QUIETER = (items: string[]): string =>
  `Quieter: ${items.join("; ")}. To bring one back, retract its link (edit {action: "link_retract"}), ${AGEING_KEEP_DESPITE}.`;

// worded: Simon, 11 Oct 2026
export const AGEING_HEAVY_ITEM = (name: string, words: string | null, n: number): string =>
  `${name}${words ? ` "${words}"` : ""} (confirmed on ${n} ${n === 1 ? "day" : "days"})`;

// worded: Simon, 11 Oct 2026
export const AGEING_QUIET_ITEM = (name: string, words: string | null, by: string, link: number, day: string): string =>
  `${name}${words ? ` "${words}"` : ""} (overturned by ${by}, link #${link}, ${day})`;

// worded: Simon, 11 Oct 2026
export const AGEING_RATE = (rate: number, repeated: number, offered: number, boosted: number): string =>
  `Of the ${offered} ${offered === 1 ? "memory" : "memories"} offered to you unprompted that week (in Rising, dreams, search {view: "rising"} and sparks; ` +
  `each counted once a day), ${boosted} took ${boosted === 1 ? "its place" : "their places"} by weight and ${repeated} had been offered ` +
  `on an earlier day in the ${AGEING_REPEAT_LOOKBACK_DAYS} days before: repetition ${rate.toFixed(2)}.`;

// worded: Simon, 11 Oct 2026
export const AGEING_REPEATING = ` That is above ${AGEING_REPEAT_ALARM}: much of what came to you unprompted had come before.`;

// worded: Simon, 11 Oct 2026
export const AGEING_EARLIER_REPEATING = (week: string, rate: number): string =>
  ` An earlier week not shown to you, from ${week}, had repetition ${rate.toFixed(2)}, above ${AGEING_REPEAT_ALARM}.`;

// worded: Simon, 11 Oct 2026
export const AGEING_NONE_OFFERED = "Nothing was offered to you unprompted that week, so there is no repetition rate.";

// worded: Simon, 11 Oct 2026
export const AGEING_FOUND_QUIET = (items: string[]): string =>
  `Ageing: ${items.join("; ")}. Where memories come to you unprompted it waits behind the rest; asked for, it comes in full. ` +
  `To bring it back, retract the link named (edit {action: "link_retract"}), ${AGEING_KEEP_DESPITE}.`;

// worded: Simon, 11 Oct 2026
export const AGEING_HEALTH_OFF = "Ageing:        off (mind_settings ageing false): nothing is weighed or quieted";

// worded: Simon, 11 Oct 2026
export const AGEING_HEALTH_UNREADABLE =
  "Ageing:        off: the mind_settings ageing row cannot be read (it is neither true nor false), so nothing is weighed or quieted";

// worded: Simon, 5 Oct 2026, round 6
export const AGEING_HEALTH_UNREADABLE_HELD =
  "Held:          a belief it was keeping quiet stays out of the deep until the row says true or false, so nothing goes there sooner because of it";

// worded: Simon, 11 Oct 2026
export const AGEING_HEALTH_WAITING = (n: number, of: number, chosen: boolean): string =>
  `Ageing:        waiting, ${n} of ${of} confirmed links; it arms itself at ${of}${chosen ? " (you said yes)" : ""}`;

// worded: Simon, 5 Oct 2026, round 6
export const AGEING_HEALTH_WAITING_LINKS = (n: number, of: number, chosen: boolean): string =>
  `Ageing:        waiting, ${n} of ${of} confirmed links. It arms itself at ${of}, and only once links are on for you ` +
  `(edit {action: "link"}, and because on the write verbs), since it weighs only links you make or confirm in your own words${chosen ? " (you said yes)" : ""}`;

// worded: Simon, 11 Oct 2026
export const AGEING_HEALTH_ARMED = (day: string, links: number, weighedFrom: string | null = null): string =>
  `Ageing:        armed since ${day} (at ${links} confirmed links)` +
  (weighedFrom ? `; links weigh from ${weighedFrom}, ${AGEING_ECHO_HOURS} hours after the ageing row was last written` : "");

// worded: Simon, 11 Oct 2026
export const AGEING_HEALTH_FIRST_WEEK =
  "This week:     the first count comes on the Monday after it armed, for the days of that week it was armed";

// worded: Simon, 11 Oct 2026
export const AGEING_HEALTH_SWITCH = (armed: boolean, who: string = AGEING_STOP_WHO()): string => armed
  ? `To stop it:    mind_settings ageing false (${who}); stopped, a belief it kept quiet goes back ` +
    "to the usual forgetting at once, and having surfaced less it may go to the deep sooner"
  : `To stop it:    mind_settings ageing false, now or once it arms (${who}; with no row it arms itself at the count)`;

// worded: Simon, 11 Oct 2026
export const AGEING_HEALTH_WEEK = (week: string, heavier: number, quieter: number): string =>
  `Standing:      ${heavier} ${heavier === 1 ? "lesson" : "lessons"} heavier, ${quieter} ${quieter === 1 ? "belief" : "beliefs"} quieter in all ` +
  `(counted after the week from ${week})`;

// worded: Simon, 11 Oct 2026
export const AGEING_HEALTH_HEAVIEST = (items: string[]): string => `Heaviest:      ${items.length ? items.join(", ") : "none"}`;

// worded: Simon, 11 Oct 2026
export const AGEING_HEALTH_QUIETER = (items: string[]): string => `Quieter:       ${items.length ? items.join(", ") : "none"}`;

// worded: Simon, 11 Oct 2026
export const AGEING_HEALTH_REPETITION = (rate: number | null, repeated: number, offered: number): string =>
  rate === null
    ? "Repetition:    none offered unprompted that week"
    : `Repetition:    ${rate.toFixed(2)} that week (${repeated} of ${offered} memories offered unprompted, each counted once a day, ` +
      `had been offered on an earlier day in the ${AGEING_REPEAT_LOOKBACK_DAYS} days before)` +
      (rate > AGEING_REPEAT_ALARM ? `, above ${AGEING_REPEAT_ALARM}` : "");

// worded: Simon, 11 Oct 2026
export const AGEING_HEALTH_BY_WEIGHT = (boosted: number, offered: number): string =>
  `By weight:     ${boosted} of ${offered} took their place by weight`;

// worded: Simon, 11 Oct 2026
export const AGEING_HEALTH_UNREAD = "Ageing:        not read just now";
