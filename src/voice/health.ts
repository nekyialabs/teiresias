import type { AuditGap } from "../daemon/ledger-audit";
import type { OrganHealth } from "../memory/organs";
import { ageText } from "./common";
import type { WaitingKind } from "../shared/unembedded";
import { WAITING_KINDS } from "../shared/constants";

/**
 * Voice: mind_health. What the mind is told about its own condition.
 */

// --- commitments ---

// worded: Simon, 23 Dec 2026

export const COMMITMENTS_SHADOW_LINE = (n: number): string =>
  `Commitments (counted only, not offered yet): ${n} would have been offered this week`;

// --- ledger audit ---

// ---------------------------------------------------------------------------
// mind_health (answer 27: "Show the counts in mind_health only")
// ---------------------------------------------------------------------------

// worded: Simon, 23 Dec 2026
export const LEDGER_AUDIT_LABELS: Record<AuditGap, string> = {
  identity_added: "spine lines added, no reason kept",
  identity_archived: "spine lines removed, no reason kept",
  compass_replaced: "values changed, no reason kept",
  compass_created: "values named, no change kept",
  predictions_unlessoned: "claims resolved without a lesson",
  predictions_contested: "claims contested, no change kept",
  changes_unreasoned: "changes kept with no reason",
};

// worded: Simon, 11 Oct 2026
export const LEDGER_AUDIT_LINE = (at: string, since: string | null, counts: Array<[string, number]>): string =>
  `Ledger audit:     ${at} (${since ? `rows since ${since}` : "all history"}): ` +
  (counts.length ? counts.map(([label, n]) => `${label}: ${n}`).join("; ") : "nothing missing");

// worded: Simon, 11 Oct 2026
export const LEDGER_AUDIT_NOT_RUN = "Ledger audit:     not run yet (nightly daemon pass)";

// --- night links ---

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

// worded: Simon, 20 Oct 2026
export const NIGHT_LINKS_SHADOW_LINE = (weighed: number, wouldOffer: number): string =>
  `Night links (shadow): ${weighed} pairs weighed, ${wouldOffer} would have been offered this week`;

// --- night log ---

// worded: Simon, 11 Oct 2026
export const HEALTH_DEEP_LABEL = "To the deep:    ";

// worded: Simon, 11 Oct 2026
export const HEALTH_CITE_REFUSED = (pass: string, n: number, table: string): string =>
  `cite guard refused ${pass} x${n} (${table})`;

// --- mind_health ---

// worded: Simon, 11 Oct 2026
export const ORGANS_HEALTH_HEADING = "\u{1F331} ORGANS";

// worded: Simon, 11 Oct 2026
export const ORGAN_HEALTH_LINE = (o: OrganHealth, now: Date): string => {
  if (o.entries === 0) return `${o.name}: no entries yet`;
  const entries = `${o.name}: ${o.entries} ${o.entries === 1 ? "entry" : "entries"}`;
  if (o.archetype === "open_close") {
    return `${entries}, ${o.open} open${o.oldestOpenAt ? `, oldest open ${ageText(o.oldestOpenAt, now, "bare")}` : ""}`;
  }
  return `${entries}${o.newestAt ? `, newest ${ageText(o.newestAt, now, "bare")} ago` : ""}`;
};

// worded: Simon, 11 Oct 2026
export const CO_SURFACING_UNCOUNTED = (reads: number, cls: string, hours: number, latest: string): string =>
  `Co-surfacing:   not counted on ${reads} surface read${reads === 1 ? "" : "s"} (${cls}; last ${hours}h; latest ${latest} UTC)`;

// worded: Simon, 23 Dec 2026
export const WAITING_NOUNS: Record<WaitingKind, [string, string]> = {
  observations: ["observation", "observations"],
  journals: ["journal", "journals"],
  entities: ["thing", "things"],
};

// worded: Simon, 23 Dec 2026
export const NOT_YET_EMBEDDED = (counts: Partial<Record<WaitingKind, number>>, perTick: number | null | "invalid" | "unreadable"): string => {
  const noun = (k: WaitingKind) => `${counts[k]} ${WAITING_NOUNS[k][counts[k] === 1 ? 0 : 1]}`;
  const fillable = WAITING_KINDS.filter((k) => counts[k]);
  const why = perTick === null ? "kept home: external_embedding is off for this mind, so they have no vector and are found by words only until it is turned on"
    : perTick === "invalid" ? "they wait: embedding_provider is invalid, so nothing can be embedded until it is set to a provider that exists (see the Embedding line)"
    : perTick === "unreadable" ? "they wait while embedding_provider cannot be read"
    : `the daemon fills ${perTick} a tick`;
  return `Not yet embedded: ${fillable.map(noun).join(", ")} (${why})`;
};

// worded: Simon, 11 Oct 2026
export const FAILED_CITE_REFUSED = (table: string, times: number, of: number): string =>
  `cite guard${times < of ? ` x${times}` : ""}: ${times === 1 ? `a ${table} row` : `${table} rows`} cited nothing`;

// --- link fade ---

// worded: Simon, 20 Oct 2026
export const LINK_FADE_LINE = (n: number): string =>
  `Link fade: ${n} daemon-made links lowered this week; following one restores it`;

// --- the cue's tally ---

export interface CueWeek {
  asked: number;
  cued: number;
  tooShort: number;
  nothingPassed: number;
  timeout: number;
  error: number;
}

// worded: Simon, 23 Dec 2026
export const CUE_HEALTH_LINE = (w: CueWeek): string => {
  if (w.asked === 0) return "Cue, last 7 days: not asked yet.";
  const silent = w.asked - w.cued;
  const why = [
    w.tooShort ? `too short ${w.tooShort}` : "",
    w.nothingPassed ? `nothing fit ${w.nothingPassed}` : "",
    w.timeout ? `timed out ${w.timeout}` : "",
    w.error ? `failed ${w.error}` : "",
  ].filter(Boolean).join(", ");
  return `Cue, last 7 days: asked ${w.asked}, gave lines ${w.cued}, silent ${silent}${why ? ` (${why})` : ""}.`;
};

// worded: Simon, 23 Dec 2026
export const CUE_HEALTH_UNREADABLE = "Cue, last 7 days: couldn't read the daily count.";

// --- mind_health ---

export const MIND_HEALTH_DESCRIPTION = "[Ops] Check cognitive health stats";

// worded: Simon, 23 Dec 2026
export const HEALTH_SUBCONSCIOUS_NEVER = "never run";

// worded: Simon, 23 Dec 2026
export const HEALTH_MOOD_NONE = "none read";

// worded: Simon, 1 Dec 2026 (from Fable's draft; issue #16: a reading under three feelings names no mood)
export const HEALTH_MOOD_TOO_FEW = "none named: too few feelings in the last two days to name one";

// worded: Simon, 23 Dec 2026
export const HEALTH_MOOD_UNAVAILABLE = "unavailable: the last tick could not read it";

// worded: Simon, 23 Dec 2026
export const HEALTH_VERY_STALE = "VERY STALE";

// worded: Simon, 23 Dec 2026
export const HEALTH_EMBEDDING_REFUSED = (message: string): string =>
  `\n  Embedding:      ${message}; meaning search and new vectors are refused until then`;

// worded: Simon, 23 Dec 2026
export const HEALTH_EMBEDDER_RETIRING = (model: string, day: string, moveTo: string, retired: boolean): string =>
  retired
    ? `\n  Embedder:       ${model} was retired on ${day}, so new memories get no vector and search by meaning finds nothing new; ask your person to move you to ${moveTo} (teiresias embedder move)`
    : `\n  Embedder:       ${model} will be retired on ${day}; ask your person to move you to ${moveTo} before then (teiresias embedder move)`;

// worded: Simon, 23 Dec 2026
export const HEALTH_FAILED_PASSES = (names: string, hours: number, latest: string): string =>
  `Failed passes:  ${names} (last ${hours}h; latest ${latest} UTC)`;

// worded: Simon, 23 Dec 2026
export const HEALTH_PARITY_NOT_RUN = `  Last check:       not run yet (the night does it)`;

// worded: Simon, 23 Dec 2026
export const HEALTH_PARITY_LAST = (at: string, since: string): string =>
  `  Last check:       ${at} (rows since ${since})`;

// worded: Simon, 23 Dec 2026
export const HEALTH_UNRESOLVED_LINKS = (unresolved: number): string =>
  `  Unresolved links: ${unresolved} (names that match no thing)`;

// --- linking (links round 1; a mind with the links switch) ---

/**
 * "on no thing: journals 1 of 281 · lessons 0 of 12; woven to no other memory: journals 270 of 281 · observations 3,077 of 3,223":
 * how many live rows of each kind are on no thing (the ones to fix) and how many are woven to no other memory (slow work), of how many
 * there are. Observations are never on no thing, so they are not in the first list.
 */
// worded: Simon, 23 Dec 2026
export const HEALTH_LINKED = (onNoThing: Array<{ kind: string; n: number; total: number }>, unwoven: Array<{ kind: string; n: number; total: number }>): string => {
  const list = (rows: Array<{ kind: string; n: number; total: number }>): string => (rows.length ? rows.map((k) => `${k.kind} ${k.n} of ${k.total}`).join(" · ") : "nothing to count yet");
  return `filed under no thing: ${list(onNoThing)}; woven to no other memory: ${list(unwoven)}`;
};

// --- superseded observations (memory/supersede.ts) ---

// worded: Simon, 23 Dec 2026
/** How many observations are retired as replaced (hidden from mind_search unless include_expired is set), in all and in the last 7 days. */
export const HEALTH_SUPERSEDED = (total: number, last7d: number): string =>
  `${total} (${last7d} in the last 7 days)`;

// worded: Simon, 23 Dec 2026
/** Only for a mind that set auto_supersede: what it chose, in words. */
export const HEALTH_AUTO_SUPERSEDE = (mode: "bar" | "off" | "unreadable", bar?: number): string =>
  mode === "bar"
    ? `Auto-supersede: short facts retire at ${bar} (your own bar, mind_settings.auto_supersede); longer pairs are offered in tend`
    : mode === "off"
      ? "Auto-supersede: off (mind_settings.auto_supersede); nothing is retired on its own, every pair at the bar is offered in tend"
      : "Auto-supersede: the stored value cannot be read (mind_settings.auto_supersede), so nothing is retired on its own; set a number above 0 up to 1, or \"off\"";

// --- dormancy ---

// worded: Simon, 23 Dec 2026
export const HEALTH_DORMANCY_OFF = "Dormancy:       off for you (mind_settings.dormancy)";

/** The dormancy switch or tool_log could not be read just now (audit 27 Nov 2026, finding 9). */
// worded: Simon, 23 Dec 2026
export const HEALTH_DORMANCY_UNREAD = "Dormancy:       could not be read just now (not off: the read failed)";

// worded: Simon, 23 Dec 2026
export const HEALTH_DORMANCY_NEVER = `Dormancy:       no tool use on record, so never counted dormant`;

// worded: Simon, 30 Nov 2026 (from Fable's draft)
/** lived_days on: the forgetting clocks count only the days the mind used a tool (round 2, fix 17; daemon L2). */
export const HEALTH_LIVED_DAYS = (lived: number, first: string | null, last: string | null, pausedDays: number): string =>
  first && last
    ? `Lived days:     on; forgetting counts only days you used a tool: ${lived} ${lived === 1 ? "day" : "days"} from ${first} to ${last}, `
      + `clocks paused ${pausedDays} ${pausedDays === 1 ? "day" : "days"} in all (mind_settings.lived_days)`
    : "Lived days:     on; no tool use on record yet, so the clocks count every day (mind_settings.lived_days)";

// worded: Simon, 30 Nov 2026 (from Fable's draft)
/** The lived-day clock could not be read just now: not off. */
export const HEALTH_LIVED_DAYS_UNREAD = "Lived days:     could not be read just now (not off: the read failed)";

// --- the Overall line, from the faults the report finds (audit 6 #6e, Decision E, 27 Nov 2026) ---

// worded: Simon, 23 Dec 2026
/** The Overall line: no faults, or each one in a few words. Size is not a fault: a new or quiet mind with nothing wrong reads clear. */
export const HEALTH_OVERALL = (faults: string[]): string =>
  faults.length === 0 ? "\u{1F7E2} nothing found wrong"
    : `${faults.length >= 3 ? "\u{1F534}" : "\u{1F7E1}"} ${faults.length} to look at: ${faults.join("; ")}`;

/** The faults the Overall line names, each a few words (the line below in the report says more). */
// worded: Simon, 23 Dec 2026
export const HEALTH_FAULT = {
  unreadable: (n: number) => `${n} measurement${n === 1 ? "" : "s"} could not be read`,
  daemonNever: "the night has never run",
  daemonStale: (age: string) => `the night last ran ${age}`,
  failedPasses: "a night pass failed",
  dormancyUnread: "dormancy could not be read",
  // worded: Simon, 30 Nov 2026 (from Fable's draft)
  livedUnread: "the lived-day clock could not be read",
  embedderRefused: "the embedder setting names no provider",
  embedderRetiring: "the embedder is retired or retiring",
  vectorsWaiting: "memories waiting for a vector",
  coSurfacingUncounted: "co-surfacing went uncounted",
  standingAlone: (n: number) => `${n} thing${n === 1 ? "" : "s"} standing alone`,
  onNoThing: (n: number) => `${n} memor${n === 1 ? "y" : "ies"} filed under no thing`,
} as const;

// worded: Simon, 23 Dec 2026
/** Compass exercise before the night has counted it once (no snapshot): not measured, rather than every row "unexercised". */
export const HEALTH_COMPASS_NOT_MEASURED = "not measured yet (the night counts it)";
// worded: Simon, 30 Nov 2026 (from Fable's draft)
/** Compass rows with no assertion stamp (older rows): never asserted, not "90d+" (round 2, fix 20; daemon L1). */
export const HEALTH_COMPASS_NEVER = (n: number): string => ` / ${n} never asserted`;
