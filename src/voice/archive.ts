import { DEEP_REASON_MAX, CLOSE_REASON_MAX } from "../shared/constants";

/**
 * Voice: mind_archive, and closing or reopening an entity. How the mind lets go and keeps.
 */

// --- mind_archive ---

// worded: Simon, 11 Oct 2026
export const KEEP_NEEDS_REASON =
  `keep needs a reason: one line, at most ${DEEP_REASON_MAX} characters, so a later you knows why.`;

// worded: Simon, 11 Oct 2026
export const LET_GO_REASON_TOO_LONG = `A let_go reason is one line, at most ${DEEP_REASON_MAX} characters.`;

// worded: Simon, 11 Oct 2026
export const KEEP_IN_DEEP = (id: number): string =>
  `#${id} is in the deep now. edit {action: "bring_back"} brings it back; keep it after.`;

// worded: Simon, 23 Dec 2026
export const KEPT = (id: number, reason: string): string =>
  `Kept #${id}: it will not go to the deep. Reason: "${reason}". edit {action: "unkeep"} undoes it.`;

// worded: Simon, 11 Oct 2026
export const NOT_KEPT = (id: number): string => `#${id} is not kept; nothing to undo.`;

// worded: Simon, 11 Oct 2026
export const UNKEPT = (id: number): string =>
  `Unkept #${id}: it fades by your numbers again, like any memory you have not kept.`;

// worded: Simon, 11 Oct 2026
export const ALREADY_DEEP = (id: number): string => `#${id} is in the deep already.`;

// worded: Simon, 11 Oct 2026
export const LET_GO_KEPT = (id: number, reason: string): string =>
  `#${id} is kept (reason: "${reason}"). unkeep it first if you want to let it go.`;

// worded: Simon, 23 Dec 2026
export const LET_GO = (id: number): string =>
  `Let #${id} go to the deep. It is there and in the deep's ledger; edit {action: "bring_back"} brings it back.`;

// worded: Simon, 23 Dec 2026
export const POLICY_CLOSED =
  "A closed thing's memories do not go to the deep on the night's clock; let_go still sends one, and reopen lets them fade again.";

// worded: Simon, 5 Oct 2026
export const POLICY_GISTS_PROPOSED =
  "Gists come to you in tend first, to accept, rewrite or reject; the memories they gather stay where they are, whatever you choose.";

// worded: Simon, 11 Oct 2026
export const POLICY_UNREAD = (why: string): string =>
  `Your forgetting numbers could not be read just now (${why}); the deep takes nothing while they cannot be.`;

// worded: Simon, 11 Oct 2026
export const UNKNOWN_ACTION_FORGETTING = (action: string): string =>
  `Unknown action: ${action}. Use list, rescue, explore, put_away, keep, unkeep, let_go or policy.`;

// --- entity close and reopen ---

// worded: Simon, 11 Oct 2026
export const CLOSE_NEEDS_REASON =
  `close needs a reason: one line, at most ${CLOSE_REASON_MAX} characters, so a later you knows why it was closed.`;

// worded: Simon, 23 Dec 2026
export const CLOSED = (name: string, reason: string): string =>
  `Closed ${name}. search still finds its memories, opens them by id and shows them in the person view, but none rises, waits in the not-surfaced list, ` +
  `or comes to you in tend, and none goes to the deep on the night's clock (let_go still sends one). ` +
  `Reason: "${reason}". reopen undoes it.`;

// worded: Simon, 11 Oct 2026
export const NOT_CLOSED = (name: string): string => `${name} is not closed; nothing to reopen.`;

// worded: Simon, 23 Dec 2026
export const REOPENED = (name: string): string =>
  `Reopened ${name}: its memories can rise, wait in the not-surfaced list and be put to you in tend again, ` +
  `and fade by your numbers again.`;

// worded: Simon, 11 Oct 2026
export const UNKNOWN_ENTITY_ACTION_FORGETTING = (action: string): string =>
  `Unknown action: ${action}. Valid actions: set_salience, edit, merge, archive_old, alias_add, alias_remove, relation_date, close, reopen`;

// --- mind_archive ---

export const MIND_ARCHIVE_DESCRIPTION = "[Surgery region] Explore and manage the deep archive - memories that have faded but aren't forgotten. (Gate M correction: 'rescue' is a real write — archived_at set back to NULL — not a passive browse.)";

/** mind_archive: what each parameter says. */
export const MIND_ARCHIVE_PARAMS = {
  action: "list shows archived memories, rescue brings back to active, explore searches the deep, put_away lists heavy memories the night's gists sent to the deep",
  observation_id: "For rescue action - bring this observation back to active memory",
  query: "For explore action - semantic search within archived memories only",
};

// worded: Simon, 11 Oct 2026
export const ARCHIVE_TOUCH_READ = "surfaced or read";

// worded: Simon, 11 Oct 2026
export const ARCHIVE_TOUCH_EDITS = "edit";

// worded: Simon, 11 Oct 2026
export const ARCHIVE_TOUCH_LINKS_GISTS = "your links (a memory you link or cite, a pair you accept in tend, or the memories a gist you accept there showed you whole)";

// worded: Simon, 11 Oct 2026
export const ARCHIVE_TOUCH_LINKS = "your links (a memory you link or cite, or a pair you accept in tend)";

// worded: Simon, 23 Dec 2026
export const ARCHIVE_POLICY_OWN = (numbers: string): string =>
  `Your forgetting numbers (your own): ${numbers}.`;

// worded: Simon, 11 Oct 2026
export const ARCHIVE_POLICY_HOUSE = (numbers: string): string =>
  `The house numbers (you have not set your own): ${numbers}.`;

// worded: Simon, 11 Oct 2026
export const ARCHIVE_TOUCHED = (touch: string): string =>
  `Touched means ${touch}.`;

// worded: Simon, 11 Oct 2026
export const ARCHIVE_HEAVY_NEVER = (kept: number): string =>
  `Heavy memories never go to the deep on a timer. Kept ones never go: ${kept} kept now.`;

// worded: Simon, 23 Dec 2026
export const ARCHIVE_EMPTY = "The deep is empty. Nothing has faded yet.";

// worded: Simon, 23 Dec 2026
export const ARCHIVE_LIST_HEADING = (n: number): string =>
  `## The deep (${n} shown)\n\n`;

// worded: Simon, 23 Dec 2026
export const ARCHIVE_LIST_INTRO = `*Memories that faded because nothing touched them for a long while*\n\n`;

// worded: Simon, 23 Dec 2026
export const ARCHIVE_RESCUE_HINT = `  edit {action: "bring_back", observation_id} → brings it back to live memory\n`;

// worded: Simon, 23 Dec 2026
export const ARCHIVE_EXPLORE_HINT = `  search {view: "deep", query} → search within the deep`;

// worded: Simon, 23 Dec 2026
export const ARCHIVE_RESCUE_NEEDS_ID = "edit {action: \"bring_back\"} needs observation_id. Nothing was changed.";

// worded: Simon, 23 Dec 2026
export const ARCHIVE_NOT_IN_ARCHIVE = (observationId: number): string =>
  `Observation #${observationId} is not in the deep. Nothing was changed.`;

// worded: Simon, 23 Dec 2026
export const ARCHIVE_RESCUED = (observationId: number, entity: unknown, words: string): string =>
  `Brought back from the deep: observation #${observationId} on **${entity}**\n"${words}..."\n\nIt is live again.`;

// worded: Simon, 23 Dec 2026
export const ARCHIVE_EXPLORE_NEEDS_QUERY = "Give a query: what are you looking for in the deep?";

// worded: Simon, 23 Dec 2026
export const ARCHIVE_NOTHING_RESONATES = (query: string): string =>
  `Nothing in the deep is like "${query}"`;

// worded: Simon, 23 Dec 2026
export const ARCHIVE_ALL_STILL_ACTIVE = (query: string): string =>
  `Nothing in the deep is like "${query}": what matches is all still live`;

// worded: Simon, 23 Dec 2026
export const ARCHIVE_EXPLORE_HEADING = (query: string): string =>
  `## In the deep: "${query}"\n\n`;

// worded: Simon, 23 Dec 2026
export const ARCHIVE_EXPLORE_INTRO = `*Memories rising from the deep*\n\n`;

// worded: Simon, 23 Dec 2026
export const ARCHIVE_EXPLORE_TAIL = `---\nedit {action: "bring_back", observation_id} brings any of these back`;

// worded: Simon, 23 Dec 2026
export const ARCHIVE_KEEP_NEEDS_ID = "edit {action: \"keep\"} needs observation_id. Nothing was changed.";

// worded: Simon, 23 Dec 2026
export const ARCHIVE_OBS_NOT_FOUND = (observationId: number): string =>
  `There is no observation #${observationId}. Nothing was changed.`;

// worded: Simon, 23 Dec 2026
export const ARCHIVE_UNKEEP_NEEDS_ID = "edit {action: \"unkeep\"} needs observation_id. Nothing was changed.";

// worded: Simon, 23 Dec 2026
export const ARCHIVE_LET_GO_NEEDS_ID = "edit {action: \"let_go\"} needs observation_id. Nothing was changed.";

export const ARCHIVE_UNKNOWN_ACTION = (action: string): string =>
  `Unknown action: ${action}. Use list, rescue, explore, or put_away.`;

// worded: Simon, 23 Dec 2026
export const ARCHIVE_ACTIONS_DESCRIPTION = "keep marks a memory never to go to the deep (with a one-line reason, so a later you knows why); unkeep ends a keep; " +
      "let_go sends one to the deep now, heavy ones too (edit {action: \"bring_back\"} brings it back); policy shows your own forgetting numbers. " +
      "Each keep, unkeep, let_go and bring_back is kept in your deep ledger.";

// worded: Simon, 23 Dec 2026
export const ARCHIVE_OBSERVATION_PARAM = "For bring_back, keep, unkeep and let_go: the memory";

// worded: Simon, 11 Oct 2026
export const ARCHIVE_REASON_PARAM = "For keep (required) and let_go (optional): your reason, one line, at most 200 characters";

// worded: Simon, 23 Dec 2026
export const PUT_AWAY_NONE = "No heavy memory of yours is in the deep because of a gist. Nothing to look back on.";

// worded: Simon, 23 Dec 2026
export const PUT_AWAY_HEADING = (shown: number, total: number): string =>
  `## Heavy memories a gist sent to the deep (${shown === total ? total : `${shown} of ${total}`})\n\n` +
  "The night gathered these into a gist and put them away without asking. That no longer happens to a heavy memory. Bring back any you want; the rest stay in the deep.\n\n";

// worded: Simon, 23 Dec 2026
export const PUT_AWAY_GIST = (id: number, text: string): string => `  gathered into #${id}: "${text}"\n`;

// worded: Simon, 23 Dec 2026
export const PUT_AWAY_TAIL = (more: number): string =>
  (more > 0 ? `${more} more; bring some back and ask again to see them.\n` : "") +
  "edit {action: \"bring_back\"} with observation_id brings one back. The gist stays either way.\n";
