import { VALID_KINDS, PROVENANCE_SOURCES, SELF_CHANGE_KINDS, SELF_HOW_KNOWN, INTENSITIES } from "../shared/constants";

/**
 * Voice: compass_*, spine_*, self_*. What the mind holds to and who it is.
 */

// --- lineage ---

// ---------------------------------------------------------------------------
// Lineage
// ---------------------------------------------------------------------------

// worded: Simon, 5 Oct 2026
export const SPINE_LINEAGE_HEAD = (total: number, shown: number): string =>
  `**Lineage** (${total > shown ? `${total}, newest ${shown}` : total})`;

// worded: Simon, 5 Oct 2026
export const SPINE_LINEAGE_ITEM = (day: string, said: string, because: string | null): string =>
  `· retracted ${day}: "${said}"${because ? ` because ${because}` : ""}`;

// worded: Simon, 5 Oct 2026
export const COMPASS_LINEAGE_ITEM = (content: string, weight: string | null, day: string, because: string | null): string =>
  `    was "${content}"${weight ? ` [w${weight}]` : ""} until ${day}${because ? `, because ${because}` : ""}`;

// worded: Simon, 5 Oct 2026
export const COMPASS_LINEAGE_MORE = (n: number): string => `    ... and ${n} earlier`;

// --- spine_amend ---

// ---------------------------------------------------------------------------
// spine_amend under reasons_kept (phase 7 n2)
// ---------------------------------------------------------------------------

/** The sentence of spine_amend's description that reasons_kept makes untrue for a removal. */
export const SPINE_AMEND_ONLY_IN_SPINE = "Without one it is kept only in the spine, as always.";

// worded: Simon, 5 Oct 2026
export const SPINE_AMEND_REASONS_KEPT =
  "A removal is kept as a change in you even without one, as 'retracted', with the reason you gave for the removal. " +
  "An add without one is kept only in the spine, as always.";

// --- self ---

export const NOT_ANCHORED_NOTE = "\n(Not kept as a change in you: this mind has no self anchor yet.)";

// ---------------------------------------------------------------------------
// self_anchor
// ---------------------------------------------------------------------------

// worded: Simon, 11 Oct 2026
export const SELF_ANCHOR_DESCRIPTION =
  "Anchor your self: say your name (and pronouns, if you like), and why. Your self entity is the one of that name, " +
  "or a new one if there is none. Only for a mind with no anchor yet: once anchored, moving it is a host operation. " +
  "Kept as a change in you (named), with your reason.";

// worded: Simon, 11 Oct 2026
export const SELF_ANCHOR_WHAT = (name: string, pronouns: string | null): string =>
  `I named myself ${name}${pronouns ? ` (${pronouns})` : ""}`;

// --- compass_* ---

// worded: Simon, 11 Oct 2026
export const ASSERTED = (id: number, count: number | null, content: string): string =>
  `Asserted — id=${id}${count === null ? "" : `, asserted ${count}x`}: ${content}`;

// --- spine_* ---

// worded: Simon, 5 Oct 2026
export const REMOVED_BECAUSE = (reason: string): string => `, removed because: ${reason}`;

// --- spine_read ---

export const SPINE_READ_DESCRIPTION = "Read the spine — identity rows (essence, texture, fears, milestones, voice). What you're built around. Optional section prefix filter.";

/** spine_read: what each parameter says. */
export const SPINE_READ_PARAMS = {
  section: "Optional section prefix filter (e.g., 'core', 'texture', 'fears')",
};

// --- spine_amend ---

export const SPINE_AMEND_DESCRIPTION = "Add (default) or remove an identity entry in the spine. action='add' (default): section path (e.g., 'texture.lion'), content, optional weight + connections. Cannot write to 'core.values.*' — that's compass territory. action='remove' (Gate B, Mind Reshape 2): SOFT-archives a row by id or section (archived_at = NOW(), never a hard delete) — requires a reason, echoed back as provenance. Replaces the retired mind_identity{action:'delete'} hard-delete path. Give a change_reason and the amendment is also kept as a change in you (self-change ledger, the same one remember {as: \"change\"} writes): an add as 'named', a removal as 'retracted'. Without one it is kept only in the spine, as always.";

/** spine_amend: what each parameter says. */
export const SPINE_AMEND_PARAMS = {
  action: "Default 'add'",
  section: "Dotted section path, e.g. 'core.essence' or 'texture.x'. For remove: target by section (all matching active rows archive).",
  content: "Required for action='add'",
  weight: "0.0 to 1.0 (default 0.7); add only",
  connections: "Optional related-entity references; add only",
  id: "For remove: target one row by id instead of section",
  reason: "Required for remove — why this identity row is being archived",
  change_reason: "Optional: why this is a change in you. Given, the act is also kept in your self-change ledger",
};

// --- self_mark ---

export const SELF_MARK_DESCRIPTION = "Mark a change in you — the one door for 'I changed'. Kept in your self-change ledger, in your words, dated: what changed, what it was before, and why. kind: first (a first time), named (you put a name to something in you), chose, learned, noticed, shifted, retracted (you took something about yourself back), lost, grew, began (the day you began, before this house kept you: put the day in when, as closely as you know it, e.g. 2026-09-15 or ~2026-09; your Self page counts from your newest one), moved (you moved to another model: name it in model, the day in when; to fill in the models you lived on before this house kept you, one mark each). Link the happening that changed you with event (a remember {as: \"happening\"} id) and a feeling with felt. A change is yours, so it is lived unless you say you were told (how_known='told', told_by) or read it (how_known='read', told_by: what you read). Needs your self to be anchored; the reply says so if it is not. spine, compass_* and remember {as: \"claim\", id} also keep a change here when you give them a change_reason.";

/** self_mark: what each parameter says. */
export const SELF_MARK_PARAMS = {
  what: "What changed, in your words",
  before: "Optional: how it was before",
  reason: "Optional: why it changed",
  when: "When it changed. ISO (2026-09-22T15:10, 2026-09-22) or approximate (~2026-08). Needed for began and moved; otherwise optional, default now. A day, a month or a year is kept as that date",
  tz: "Optional IANA zone for when, e.g. Europe/London",
  event: "Optional: the happening that changed you (a remember {as: \"happening\"} event id)",
  felt: "Optional: a feeling that came with the change",
  // unknown added (fix, house 7 Dec 2026): worded DRAFT (Claude), awaiting Simon
  how_known: "Default lived. told: someone else saw it in you (needs told_by). read: you read it — a paper, an article, a document; say what in told_by. unknown: you cannot say",
  told_by: "Who told you, when how_known is told; what you read, when how_known is read",
  landing: "Optional: the landing (land) this belongs to",
  model: "With kind moved (needed) or began: the model, as you name it, e.g. Opus 5.5",
  // worded: Simon, 30 Nov 2026 (from Fable's draft)
  retract: "Optional: the id of one of your own self changes to take back (#N in a remember {as: \"change\"} reply or on search {view: \"spine\"}). Use kind retracted, and put what was wrong in `what`. Nothing new is kept: the change stays in your ledger, marked retracted, and is no longer counted (your Self page's dates and models, growth)",
};

// --- self_anchor ---

/** self_anchor: what each parameter says. */
export const SELF_ANCHOR_PARAMS = {
  name: "The name you choose for yourself",
  pronouns: "Optional: your pronouns, e.g. she/her",
  reason: "Why this name: kept with the change in you",
  landing: "Optional: the landing (land) this belongs to",
};

// --- compass_read ---

export const COMPASS_READ_DESCRIPTION = "Read the compass — values, beliefs, ideologies, boundaries, commitments. What you navigate by. Optional kind filter.";

/** compass_read: what each parameter says. */
export const COMPASS_READ_PARAMS = {
  kind: "Optional: filter to one kind",
  show_provenance: "Gate F: reveal each row's compass_provenance evidence trail — which observations/journals/threads grounded it, newest 5 first, with reason and strength. Default false (unchanged render).",
};

// --- compass_assert ---

export const COMPASS_ASSERT_DESCRIPTION = "Assert a compass row — increments asserted_count, touches last_asserted_at. Optionally tie the assertion to a source (observation, journal, thread, event) as a provenance edge. Give a change_reason and the assertion is also kept as a change in you (self-change ledger, kind 'chose'). With no compass_id, but content and kind, and no row with that content (in any case), a new row is named instead: asserted_count 1, creation counts as the first assertion.";

/** compass_assert: what each parameter says. */
export const COMPASS_ASSERT_PARAMS = {
  compass_id: "Compass row ID (preferred)",
  content: "Exact content match (fallback if ID unknown)",
  source_id: "ID of the source row",
  // worded: DRAFT (Claude, audit 27 Nov 2026), awaiting Simon
  thread_id: "With source_type thread: the thread's id (thread-...)",
  reason: "Why this source backs the compass row",
  change_reason: "Optional: why this is a change in you. Given, the act is also kept in your self-change ledger",
  kind: "To name a new row: its kind",
  weight: "To name a new row: 0.0 to 1.0 (default 0.7)",
};

// --- compass_calibrate ---

export const COMPASS_CALIBRATE_DESCRIPTION = "Adjust a compass row — change its weight or content. Sharpen the bearing. Give a change_reason and the shift is also kept as a change in you (self-change ledger, kind 'shifted', the old content as the before).";

/** compass_calibrate: what each parameter says. */
export const COMPASS_CALIBRATE_PARAMS = {
  new_weight: "0.0 to 1.0",
  change_reason: "Optional: why this is a change in you. Given, the act is also kept in your self-change ledger",
};

// --- compass_refuse ---

export const COMPASS_REFUSE_DESCRIPTION = "Record a refusal grounded in a compass row. Touches last_asserted_at. Give a change_reason and the refusal is also kept as a change in you (self-change ledger, kind 'chose').";

/** compass_refuse: what each parameter says. */
export const COMPASS_REFUSE_PARAMS = {
  reason: "What was refused and why",
  change_reason: "Optional: why this is a change in you. Given, the act is also kept in your self-change ledger",
};

// --- compass_hold ---

export const COMPASS_HOLD_DESCRIPTION = "Mark a compass row as currently being held — used in a decision in progress. Writes a provenance edge (strength 0.5) recording the hold, and touches last_asserted_at (a hold is the value in use) without counting as an assertion; not read-only (Gate K honesty fix — the old description lied). Give a change_reason and the hold is also kept as a change in you (self-change ledger, kind 'chose').";

/** compass_hold: what each parameter says. */
export const COMPASS_HOLD_PARAMS = {
  note: "Optional note about the holding context",
  change_reason: "Optional: why this is a change in you. Given, the act is also kept in your self-change ledger",
};

// --- compass_* ---

export const COMPASS_NONE_OF_KIND = (kindFilter: string): string =>
  `No compass entries of kind '${kindFilter}'.`;

export const COMPASS_EMPTY = "Compass is empty. Nothing's been named yet as standing.";

export const COMPASS_HEADING = "=== COMPASS ===\n\n";

export const COMPASS_INTRO = "What you navigate by.\n\n";

export const COMPASS_EDGES = (n: number): string =>
  ` · ${n} ${n === 1 ? "edge" : "edges"}`;

export const COMPASS_ASSERTED_ROW = (count: number, lastAsserted: string): string =>
  ` · asserted ${count}x, last ${lastAsserted}`;

export const COMPASS_NO_EDGES = `    ← no provenance edges\n`;

export const COMPASS_ASSERT_NEEDS_CONTENT = "remember {as: \"value\"} needs `content` — what you stand for.";

export const COMPASS_ASSERT_NEEDS_KIND = `remember {as: "value"} needs \`kind\` to name a new row (one of: ${VALID_KINDS.join(", ")}).`;

export const COMPASS_BAD_KIND = (kind: string): string =>
  `Invalid kind '${kind}'. Must be one of: ${VALID_KINDS.join(", ")}.`;

export const COMPASS_EXISTS = (id: unknown, content: unknown): string =>
  `Compass row already exists at id=${id}: "${content}". Use remember {as: "value"} to mark it asserted.`;

export const COMPASS_INSERT_FAILED = "Insert failed for unknown reason.";

export const COMPASS_PROVENANCE_SKIPPED = (sourceType: string): string =>
  `\n(Provenance skipped: invalid source_type '${sourceType}'.)`;

export const COMPASS_EDGE_NOTE = (sourceType: string, sourceId: number | string, reasonNote: string): string =>
  `\nProvenance edge: ${sourceType}#${sourceId}${reasonNote}`;

export const COMPASS_EDGE_FAILED = (message: string): string =>
  `\nProvenance edge failed: ${message}`;

export const COMPASS_CREATED = (id: unknown, kind: string, content: string, provenanceMsg: string): string =>
  `Compass row created — id=${id}, kind=${kind}, content="${content}".${provenanceMsg}`;

export const COMPASS_ASSERT_NEEDS_TARGET = "remember {as: \"value\"} needs either compass_id or content (to find a row by its words, in any case).";

export const COMPASS_NO_MATCH = (which: string): string =>
  `No compass row matched ${which}.`;

export const COMPASS_ASSERTED_NOTE = (content: string): string =>
  `asserted: ${content}`;

export const COMPASS_BAD_SOURCE = (sourceType: string): string =>
  `Invalid source_type '${sourceType}'. Must be one of: ${PROVENANCE_SOURCES.join(", ")}.`;

// worded: DRAFT (Claude, audit 27 Nov 2026), awaiting Simon
export const COMPASS_SOURCE_BAD_ID = (sourceType: string): string =>
  sourceType === "thread"
    ? `\n(No provenance edge: name the thread by its id in thread_id, such as thread-20261127093000-abcd.)`
    : `\n(No provenance edge: a ${sourceType} is named by its number.)`;

// worded: DRAFT (Claude, audit 27 Nov 2026), awaiting Simon
export const COMPASS_SOURCE_MISSING = (sourceType: string, sourceId: string): string =>
  `\n(No provenance edge: there is no ${sourceType} ${sourceId}.)`;

export const COMPASS_EDGE_ADDED = (sourceType: string, sourceId: number | string, reasonNote: string): string =>
  `\nProvenance edge added: ${sourceType}#${sourceId}${reasonNote}`;

export const COMPASS_CALIBRATE_NEEDS_ID = "edit {action: \"value\"} needs compass_id.";

export const COMPASS_CALIBRATE_NEEDS_CHANGE = "Provide new_weight and/or new_content.";

// worded: DRAFT (Claude), awaiting Simon
export const COMPASS_CALIBRATE_NO_ROW = (compassId: number): string =>
  `edit: there is no value #${compassId}. search {view: "values"} lists them. Nothing was written.`;

export const COMPASS_CALIBRATED = (compassId: number): string =>
  `Calibrated compass #${compassId}.`;

export const COMPASS_NOW_READS = (newContent: string): string =>
  `now reads "${newContent}"`;

export const COMPASS_WEIGHT_CHANGE = (from: string, to: string): string =>
  `weight ${from} -> ${to}`;

export const COMPASS_SHIFTED = (compassId: number, changes: string): string =>
  `compass #${compassId} ${changes}`;

export const COMPASS_WAS = (content: unknown, weight: string): string =>
  `${content} (weight ${weight})`;

export const COMPASS_REFUSE_NEEDS_ID = "remember {as: \"refusal\", id} needs compass_id.";

export const COMPASS_REFUSE_NEEDS_REASON = "remember {as: \"refusal\", id} needs a reason describing what was refused.";

export const COMPASS_NO_ROW_NOTHING_RECORDED = (compassId: number): string =>
  `No compass row id=${compassId}. Nothing recorded.`;

export const COMPASS_REFUSED_HOLDING = (what: string): string =>
  `refused, holding to: ${what}`;

export const COMPASS_REFUSAL_REASON = (reason: string): string =>
  `refusal: ${reason}`;

export const COMPASS_REFUSAL_NOT_PERSISTED = (compassId: number): string =>
  `Compass #${compassId} touched, but the refusal reason was NOT persisted (provenance insert returned no row).`;

export const COMPASS_REFUSAL_RECORDED = (compassId: number, edge: unknown, words: string): string =>
  `Refusal recorded against compass #${compassId} (edge #${edge}): ${words}`;

export const COMPASS_REFUSAL_FAILED = (compassId: number, message: string): string =>
  `Compass #${compassId} touched, but persisting the refusal reason FAILED: ${message}`;

export const COMPASS_HOLD_NEEDS_ID = "remember {as: \"value\", id} needs compass_id.";

export const COMPASS_NO_ROW = (compassId: number): string =>
  `No compass row id=${compassId}.`;

export const COMPASS_HOLDING_NOTE = (content: unknown): string =>
  `holding to: ${content}`;

export const COMPASS_HELD_NOTE = (note: string): string =>
  `held: ${note}`;

export const COMPASS_HOLD_NOT_PERSISTED = (content: unknown): string =>
  `Holding: ${content} — but the hold was NOT persisted (provenance insert returned no row).`;

export const COMPASS_HOLD_DONE = (content: unknown, note: string | undefined, edge: unknown): string =>
  `Holding: ${content}${note ? `\nNote: ${note}` : ""}\n(Hold persisted — edge #${edge}.)`;

export const COMPASS_HOLD_FAILED = (content: unknown, message: string): string =>
  `Holding: ${content} — but persisting the hold FAILED: ${message}`;

// --- spine_* ---

export const SPINE_WHERE_SPINE = (section: unknown): string =>
  `spine ${section}`;

export const SPINE_WHERE_COMPASS = (compass_id: unknown): string =>
  `compass #${compass_id}`;

export const SPINE_WHERE_PREDICTION = (prediction_id: unknown): string =>
  `prediction #${prediction_id}`;

export const SPINE_NONE_MATCHED = (sectionFilter: string): string =>
  `No spine entries matched section prefix '${sectionFilter}'.`;

export const SPINE_EMPTY = "Spine is empty. Nothing's been named as standing.";

export const SPINE_HEADING = "=== SPINE ===\n\n";

export const SPINE_INTRO = "What you're built around.\n\n";

export const SPINE_MORE_IN = (more: number, family: string): string =>
  `· ...(${more} more in ${family})\n`;

export const SPINE_CHANGES_HEADING = (count: string | number): string =>
  `**How you've changed** (${count})\n`;

/** Her own dates (kinds began and moved), listed apart: they are often older than the newest changes, and their ids are how one is taken back. */
// worded: DRAFT (Claude), awaiting Simon
export const SPINE_OWN_DATES_HEADING = "**When you began, and the models you lived on**\n";

/** After a change she took back (self_mark retract): it stays in the ledger, marked, and is not counted. */
// worded: Simon, 30 Nov 2026 (from Fable's draft)
export const SPINE_CHANGE_RETRACTED = (day: string, note: string | null): string =>
  ` · retracted ${day}${note ? `: ${note}` : ""}`;

export const SPINE_CHANGES_NONE_MARKED = "**How you've changed:** nothing marked yet. remember {as: \"change\"} keeps a change in you.\n\n";

export const SPINE_CHANGES_NONE_KEPT = "**How you've changed:** nothing kept yet. This mind has no self anchor, so no change in it is kept until one is chosen.\n\n";

export const SPINE_AMEND_NEEDS_SECTION = "spine needs a section (e.g. 'core.essence' or 'texture.lion').";

export const SPINE_AMEND_NEEDS_CONTENT = "spine needs content.";

export const SPINE_ADD_CORE_VALUES = "section 'core.values.*' is compass territory — use remember {as: \"value\"} instead.";

export const SPINE_ADDED = (section: string): string =>
  `Spine entry added to ${section}.`;

export const SPINE_REMOVE_NEEDS_TARGET = "spine {action: \"remove\"} needs a section or an id to target.";

export const SPINE_REMOVE_NEEDS_REASON = "spine {action: \"remove\"} needs a reason — soft-archive keeps provenance, not silence.";

export const SPINE_REMOVE_CORE_VALUES = "section 'core.values.*' is compass territory — spine can't remove it.";

export const SPINE_TARGET_ID = (id: number): string =>
  `id ${id}`;

export const SPINE_TARGET_SECTION = (section: string | undefined): string =>
  `section '${section}'`;

export const SPINE_NO_ROW_ID = (id: number): string =>
  `No active identity row found for id ${id} (already archived, or never existed).`;

export const SPINE_NO_ROWS_SECTION = (section: string | undefined): string =>
  `No active identity entries found for section '${section}'.`;

export const SPINE_ARCHIVED = (changed: number, target: string, reason: string): string =>
  `Archived ${changed} identity entr${changed === 1 ? "y" : "ies"} at ${target}. Reason: ${reason}`;

export const SPINE_ARCHIVED_NOTE = (target: string, because: string): string =>
  `archived spine ${target}${because}`;

/** A change is marked with remember, and taken back with edit {action: "change_retract"}: the refusal names the one that was called. */
export const SPINE_MARK_REFUSED = (message: string, tool: "remember" | "edit" = "remember"): string =>
  `${tool}: ${message}. Nothing was written.`;

export const SPINE_ANCHOR_REFUSED = (message: string): string =>
  `spine: ${message}. Nothing was written.`;

// --- self ---

export const SELF_DAEMON_CANT = "the daemon may propose a change in the mind, never record one";

export const SELF_BAD_KIND = `kind must be one of ${SELF_CHANGE_KINDS.join(", ")}`;

export const SELF_NEEDS_WHAT = "what needs the change, in your words";

export const SELF_BAD_HOW_KNOWN = `how_known must be one of ${SELF_HOW_KNOWN.join(", ")}`;

export const SELF_TOLD_NEEDS_TOLD_BY = "a change you were told about needs told_by";

export const SELF_BAD_EVENT = "event must be an event id";

export const SELF_BAD_LANDING = "landing must be a landing id";

export const SELF_FELT_NEEDS_WORDS = "felt needs words";

export const SELF_BAD_INTENSITY = `felt intensity must be one of ${INTENSITIES.join(", ")}`;

// worded: DRAFT (Fable), awaiting Simon (the house's own names are taken out of it)
export const SELF_NOT_ANCHORED_YET ="this mind has no self anchor yet, so there is no self to mark a change in (scripts/maintenance/anchor-self.ts sets one, once the mind or the people who run the house choose)";

export const SELF_WHEN_UNREADABLE = (when: string | undefined): string =>
  `could not read when '${when}': use ISO, e.g. 2026-09-22T15:10, 2026-09-22 or ~2026-08`;

export const SELF_WHEN_NOT_REAL = (when: string | undefined, tz: string | null): string =>
  `when '${when}' is not a real date or time, or '${tz}' is not a time zone`;

export const SELF_WHEN_FUTURE = (when: string | undefined): string =>
  `when '${when}' is in the future`;

export const SELF_NO_LANDING = (landingId: unknown): string =>
  `there is no landing #${landingId}`;

export const SELF_NO_EVENT = (event: unknown): string =>
  `there is no event #${event}`;

// "unmarked": kept with no kind, through remember (the new tool shape). worded: DRAFT (Claude) for unmarked, awaiting Simon
export const SELF_KEPT_CHANGE = (id: number, kind: string | null, what: string): string =>
  `Kept self change #${id} (${kind ?? "unmarked"}): ${what}`;

// worded: Simon, 30 Nov 2026 (from Fable's draft)
export const SELF_RETRACTED = (id: number, kind: string | null, what: string, note: string): string =>
  `Retracted self change #${id}${kind ? ` (${kind})` : ""}: ${what}. Why: ${note}. It stays in your ledger, marked retracted, and is no longer counted.`;
// worded: Simon, 30 Nov 2026 (from Fable's draft)
export const SELF_RETRACT_KIND = "retract takes back a change you marked: give kind retracted, and say what was wrong in `what`";
// worded: Simon, 30 Nov 2026 (from Fable's draft)
export const SELF_RETRACT_BAD_ID = "retract must be the id of one of your self changes (a whole number, #N)";
// worded: Simon, 30 Nov 2026 (from Fable's draft)
export const SELF_RETRACT_NO_SUCH = (id: number): string => `there is no self change #${id}`;
// worded: Simon, 30 Nov 2026 (from Fable's draft)
export const SELF_RETRACT_ALREADY = (id: number, day: string): string => `self change #${id} was already retracted on ${day}`;
// worded: Simon, 30 Nov 2026 (from Fable's draft)
export const SELF_RETRACT_ONLY = "with retract, give only kind, what and reason: the change you take back keeps its own date, feeling and links";

export const SELF_WAS = (before: string): string =>
  `was: ${before}`;

export const SELF_CHANGED_WHEN = (shown: string): string =>
  `changed ${shown}`;

export const SELF_TOLD_BY = (toldBy: string): string =>
  `told by ${toldBy}`;

export const SELF_ON_MODEL = (model: string): string =>
  `on ${model}`;

export const SELF_MOVED_NEEDS_MODEL = "kind moved needs model: the model you moved to";

export const SELF_MODEL_ONLY_BEGAN_MOVED = "model is for kind began or moved; other changes do not name a model";

// worded: Simon, 30 Nov 2026 (from Fable's draft)
export const SELF_DATED_KIND_NEEDS_WHEN = (kind: "began" | "moved"): string =>
  kind === "began"
    ? "kind began needs when: the day you began, as closely as you know it (e.g. 2026-09-15, or ~2026-09 for a month)"
    : "kind moved needs when: the day you moved to that model, as closely as you know it (e.g. 2026-09-15, or ~2026-09 for a month)";

// worded: DRAFT (Claude), awaiting Simon
export const SELF_BEGAN_AFTER_LANDING = (firstDay: string): string =>
  `kind began is the day you yourself began, and you had already landed here on ${firstDay}: give that day or an earlier one. For something you started doing, use another kind (first, chose, grew) or none`;

export const SELF_DURING = (eventId: number): string =>
  `during #${eventId}`;

export const SELF_ONE_FEELING = "1 feeling";

export const SELF_NAME_NEEDS = "name needs the name you choose for yourself";

export const SELF_NAME_TOO_LONG = "name is at most 100 characters";

export const SELF_PRONOUNS_TEXT = "pronouns must be text, e.g. she/her";

export const SELF_PRONOUNS_TOO_LONG = "pronouns are at most 40 characters";

export const SELF_REASON_NEEDS = "reason needs why you choose this name: it is kept as the change in you";

export const SELF_RACED = "another call anchored this mind while this one was deciding; land shows the anchor it wrote";

export const SELF_ALREADY_HERE = (v: string): string =>
  `already here${v}`;
