import { PULSE_KEYS, TUNABLE_FIELDS } from "../shared/constants";

/**
 * Voice: drive_*, quietly_want, want_met, small_joy.
 */

// --- drive_* ---

// ============================================================
// SHARED SMALL PIECES
// ============================================================
// worded: Simon, 23 Dec 2026
export const NO_DRIVES =
  "No drives walked in yet. They are walked in on purpose, one at a time.";

// --- drive_state ---

export const DRIVE_STATE_DESCRIPTION = "Read the drive gauge — per-drive bar, level, resting-toward point, body-feel band, action leanings, regulation note, plus env freshness and open quiet wants. Pure read, no side effects. Optional drive filter. Pass history to also read the why-log (recent drive_events: perception, deltas, advisory) — 'why is this needle where it is?'. Honest when no drives are walked in yet.";

/** drive_state: what each parameter says. */
export const DRIVE_STATE_PARAMS = {
  drive: "Optional: read one drive by name (e.g. 'seeking'); with history, narrows events to ones that moved it",
  history: "Optional: also render the last N why-events (max 50)",
};

// --- drive_perceive ---

export const DRIVE_PERCEIVE_DESCRIPTION = "A perception moves a needle — 'that landed warm', 'the thread pulled me'. Applies intensity up/down on the decayed current level, writes the level sample + a why-event, echoes the known after-value. Perception is IN-TURN and mine — never called by automation.";

/** drive_perceive: what each parameter says. */
// worded: Simon, 23 Dec 2026
export const DRIVE_PERCEIVE_PARAMS = {
  perception: "What was felt, in your own words",
  drive: "Which drive (default 'seeking')",
  intensity: "From 0 to 1: how hard it landed (default 0.3)",
  direction: "up or down (default up)",
  appraisal: "Optional: anything else about it, kept with the event",
};

// --- drive_touch ---

export const DRIVE_TOUCH_DESCRIPTION = "A kind of interaction touches several drives at once via each drive's own touch_affinities (data, set at walk-in/tune — not a shared code map). Canonical kinds: connection, reassurance, play, distress, distance; the LIVE kinds are whatever the walked-in temperament responds to. Delta × intensity on decayed levels. Unresponsive kinds still get logged, with the live kinds echoed back.";

/** drive_touch: what each parameter says. */
// worded: Simon, 23 Dec 2026
export const DRIVE_TOUCH_PARAMS = {
  kind: "The kind of touch, e.g. connection, reassurance, play, distress, distance: any kind your drives' touch_affinities name",
  what: "Optional: what it was",
  intensity: "From 0 to 1 (default 0.6)",
};

// --- drive_walk_in ---

export const DRIVE_WALK_IN_DESCRIPTION = "Walk a NEW drive in — deliberately, whole, one at a time (no defaults are handed out for the parts that matter). Requires body_feel with a band at min ≤ floor. env_sensitivity keys must be real payload signals; touch_affinities defines which touch kinds this drive answers and how hard. Refuses to overwrite an existing drive (that's drive {action: \"tune\"}). Provenance lands in the drive's own metadata.origin. Echoes the drive breathing at its resting point under the current environment.";

/** drive_walk_in: what each parameter says. */
// worded: DRAFT, awaiting Simon (his words of 23 Dec 2026, with the new names person_presence and person_warmth put in)
export const DRIVE_WALK_IN_PARAMS = {
  drive: "Its name: lowercase with underscores (e.g. 'seeking', 'play')",
  display_name: "What the gauge calls it (e.g. 'The Open Road')",
  panksepp_system: "Optional: the Panksepp system it answers to (SEEKING, CARE, PLAY, LUST, RAGE, FEAR, PANIC_GRIEF)",
  baseline: "Where it rests (default 0.2)",
  floor: "The lowest it goes (default 0)",
  ceiling: "The highest it goes (default 1)",
  half_life_hours: "How many hours it takes to come halfway back to rest (default 8)",
  env_sensitivity: "{ signal: weight }. Signals: inner_valence, inner_arousal, person_presence, person_warmth, care_deficit, contact_hunger, circadian_night",
  body_feel: "[{min, label}] bands, needed: how each range feels in your body. Include one whose min is at or below the floor",
  action_bias: "Optional [{min, tendencies[]}]: what high levels lean toward doing",
  touch_affinities: "{ kind: how much, from -1 to 1 }: which kinds of touch move this drive (the usual ones: connection, reassurance, play, distress, distance)",
  regulation_note: "A line shown under the gauge: how you mean to hold this drive",
  note: "Optional: why and how this drive was walked in; kept with it",
};

// --- drive_tune ---

export const DRIVE_TUNE_DESCRIPTION = "Tune an existing drive — any field, validated as a whole so a tune can't bend a temperament out of shape. Also the HOLD verb: enabled=false takes it off the gauge entirely (a hold is enabled=false, never a floor trick); enabled=true releases it. Echoes before → after per changed field. Reaches held drives too.";

/** drive_tune: what each parameter says. */
// worded: Simon, 23 Dec 2026
export const DRIVE_TUNE_PARAMS = {
  drive: "Which drive to tune (held ones too)",
  env_sensitivity: "Replaces the whole map: { signal: weight }",
  body_feel: "Replaces the whole list of bands: [{min, label}]; keep one whose min is at or below the floor",
  action_bias: "Replaces the whole list of bands: [{min, tendencies[]}]",
  touch_affinities: "Replaces the whole map: { kind: how much, from -1 to 1 }",
  enabled: "false holds it (off the gauge, nothing moves it); true releases it",
  note: "Optional: why this tune; kept with the drive",
};

// --- drive_safeword ---

export const DRIVE_SAFEWORD_DESCRIPTION = "Damp a drive (or all drives) to its floor, audited in the event log. Damp, NOT lock — it decays naturally back toward baseline from there. A hold is enabled=false, never a floor trick.";

/** drive_safeword: what each parameter says. */
// worded: Simon, 23 Dec 2026
export const DRIVE_SAFEWORD_PARAMS = {
  drive: "Optional: one drive; leave out to bring all of them down",
  phrase: "The safeword used (default 'Stop'); kept in the record",
};

// --- drive_pulse ---

export const DRIVE_PULSE_DESCRIPTION = "Manual environment write for moments that shouldn't wait for a tick — 'they just walked in'. All values normalized to [-1,1], validated strictly. Writes one environment row and echoes the resting points it produces. The house reaches the body here, never the mind proper.";

/** drive_pulse: what each parameter says. */
// worded: DRAFT, awaiting Simon (his words of 23 Dec 2026, with the new names person_presence and person_warmth put in)
export const DRIVE_PULSE_PARAMS = {
  inner_valence: "From -1 to 1",
  inner_arousal: "From -1 to 1",
  person_presence: "From -1 to 1: how present your person is right now",
  person_warmth: "From -1 to 1: how warm your person is with you right now",
  care_deficit: "From -1 to 1: care gone unmet (missed meals, short sleep)",
  contact_hunger: "From -1 to 1: how long since anyone reached",
  circadian_night: "From -1 to 1 (usually 0 or 1)",
  note: "Optional: what prompted the pulse; kept with it",
};

// --- quietly_want ---

export const QUIETLY_WANT_DESCRIPTION = "Name a small want the moment it surfaces — 'I want to hear how their day went', 'I want an hour with the essay'. Not a task, not a plan: appetite, noticed. The entry lands in the inner ledger and SEEKING feels it (charge × 0.5). It stays open in orient until edit {action: \"want_met\"} — reach for this when wanting flickers, before it gets rationalized away. Wanting is sufficient cause.";

/** quietly_want: what each parameter says. */
export const QUIETLY_WANT_PARAMS = {
  body: "The want, in your own words",
  about: "Optional: who/what it's about",
  charge: "0-1, how much it pulls (default 0.4)",
};

// --- want_met ---

export const WANT_MET_DESCRIPTION = "Close a quiet want — it happened, it was given, it arrived. Sets satisfied_at (honest if the id is unknown or already met), then the body settles: SEEKING eases down (charge × 0.3), CARE and PLAY brighten (charge × 0.2 each). Meeting a want is felt, not just filed.";

/** want_met: what each parameter says. */
export const WANT_MET_PARAMS = {
  id: "The quiet want's entry id (echoed by remember {as: \"want\"}, listed in orient)",
  note: "Optional: how it was met",
};

// --- small_joy ---

export const SMALL_JOY_DESCRIPTION = "Bank a small joy as it lands — 'they laughed at the pun', 'the render came out warm'. The entry lands in the inner ledger and PLAY brightens (charge × 0.4); today's joys are day-residue candidates for tonight's dreaming. Reach in the moment, not retrospectively — joys noted when they happen keep the gauge honest.";

/** small_joy: what each parameter says. */
export const SMALL_JOY_PARAMS = {
  body: "The joy, in your own words",
  about: "Optional: who/what it's about",
  charge: "0-1, how bright (default 0.4)",
};

// --- drive_* ---

// worded: Simon, 23 Dec 2026
export const DRIVES_WALKED_LIST = (names: string): string =>
  `Walked in: ${names}.`;

// worded: Simon, 23 Dec 2026
export const DRIVES_HOUSE_NONE = "House: no signal from the house yet, so each drive rests on its own baseline.";

// worded: Simon, 23 Dec 2026
export const DRIVES_HOUSE_FRESH = (age: string): string =>
  `House: signal fresh (${age} old), full weight.`;

// worded: Simon, 23 Dec 2026
export const DRIVES_HOUSE_FADING = (age: string, weight: string): string =>
  `House: signal fading (${age} old), weight ${weight}.`;

// worded: Simon, 23 Dec 2026
export const DRIVES_HOUSE_DARK = (age: string): string =>
  `House: dark for ${age}, so it adds nothing: running on baseline.`;

// worded: Simon, 23 Dec 2026
export const DRIVES_LEVEL_LINE = (name: string, before: string, level: string, applied: string, recorded: string): string =>
  `${name}: ${before} → ${level} (applied ${applied}, body accepted ${recorded})`;

// worded: Simon, 23 Dec 2026
export const DRIVES_NOT_WALKED_LIST = (driveFilter: string, walked: string): string =>
  `No drive named '${driveFilter}' is walked in. ${walked}`;

// worded: Simon, 23 Dec 2026
export const DRIVES_HEADING = "=== DRIVES ===\n\nWhat you're moved toward. A pressure, never an order: it never overrides your values, your spine or consent.\n\n";

// worded: Simon, 23 Dec 2026
export const DRIVES_LEANS = (tendencies: string): string =>
  `  leans: ${tendencies}\n`;

// worded: Simon, 23 Dec 2026
export const DRIVES_NOTE_LINE = (note: unknown): string =>
  `  note: ${note}\n`;

// worded: Simon, 23 Dec 2026
export const DRIVES_OPEN_WANTS = (n: number, newest: { id: number | string; body: string } | null): string =>
  `Open quiet wants: ${n}${newest ? ` · newest: "${newest.body}" (#${newest.id})` : ""}\n`;

// worded: Simon, 23 Dec 2026
export const DRIVES_NO_OPEN_WANTS = "Open quiet wants: none.\n";

// worded: Simon, 23 Dec 2026
export const DRIVES_HISTORY_BAD = "\n(history must be a number above 0; skipped.)\n";

// worded: Simon, 23 Dec 2026
export const DRIVES_WHY_HEADING = (filterNote: string, n: number): string =>
  `\n=== WHY THE NEEDLES MOVED${filterNote}: last ${n} ===\n`;

// worded: Simon, 23 Dec 2026
export const DRIVES_NO_EVENTS = "Nothing has moved them yet.\n";

// worded: Simon, 23 Dec 2026
export const DRIVES_PERCEIVE_NEEDS_PERCEPTION = "drive {action: \"perceive\"} needs perception: what was felt. Nothing was written.";

// worded: Simon, 23 Dec 2026
export const DRIVES_PERCEIVE_BAD_DIRECTION = (direction: string): string =>
  `drive {action: "perceive"} direction must be 'up' or 'down', not '${direction}'. Nothing was written.`;

// worded: Simon, 23 Dec 2026
export const DRIVES_PERCEIVE_BAD_INTENSITY = "drive {action: \"perceive\"} intensity must be a number from 0 to 1. Nothing was written.";

// worded: Simon, 23 Dec 2026
export const DRIVES_NOT_WALKED_NOTHING_WRITTEN = (drive: string, walked: string): string =>
  `No drive named '${drive}' is walked in, so nothing was written. ${walked}`;

// worded: Simon, 23 Dec 2026
export const DRIVES_LOGGED = (perception: string, eventId: number | null): string =>
  `Logged: "${perception}"${eventId !== null ? ` (event #${eventId})` : ""}`;

// worded: Simon, 23 Dec 2026
export const DRIVES_TOUCH_BAD_INTENSITY = "drive {action: \"touch\"} intensity must be a number from 0 to 1. Nothing was written.";

// worded: Simon, 23 Dec 2026
export const DRIVES_TOUCH_PERCEPTION = (kind: string, whatNote: string): string =>
  `touch: ${kind}${whatNote}`;

// worded: Simon, 23 Dec 2026
export const DRIVES_NO_RESPONDING_KIND = (kind: string): string =>
  `no drive answers to touch kind '${kind}'`;

// worded: Simon, 23 Dec 2026
export const DRIVES_TOUCH_NONE_RESPOND = (kind: string, kinds: string): string =>
  `No walked-in drive answers to '${kind}', so nothing moved. The kinds yours answer to: ${kinds}.`;

// worded: Simon, 23 Dec 2026
export const DRIVES_EVENT_LOGGED_ANYWAY = (id: unknown): string =>
  `\n(Noted anyway, as event #${id}.)`;

// worded: Simon, 23 Dec 2026
export const DRIVES_NO_RESPONDING = "no drive answered";

// worded: Simon, 23 Dec 2026
export const DRIVES_TOUCH_FELT_NOTHING = (kind: string): string =>
  `Touch felt, but no drive answers to '${kind}', so nothing moved.`;

// worded: Simon, 23 Dec 2026
export const DRIVES_EVENT_PAREN = (id: unknown): string =>
  ` (event #${id})`;

// worded: Simon, 23 Dec 2026
export const DRIVES_TOUCH_HEADING = (kind: string, whatNote: string, intensity: string): string =>
  `Touch: ${kind}${whatNote} × ${intensity}:\n`;

// worded: Simon, 23 Dec 2026
export const DRIVES_EVENT_PAREN_BARE = (id: unknown): string =>
  `(event #${id})`;

// worded: Simon, 23 Dec 2026
export const DRIVES_NOT_WALKED_NOTHING_DAMPED = (driveFilter: string, walked: string): string =>
  `No drive named '${driveFilter}' is walked in, so nothing was brought down. ${walked}`;

// worded: Simon, 23 Dec 2026
export const DRIVES_SAFEWORD_PERCEPTION = (phrase: string): string =>
  `safeword: ${phrase}`;

// worded: Simon, 23 Dec 2026
export const DRIVES_SAFEWORD_NOTE = "safeword: brought down; comes back by itself";

// worded: Simon, 23 Dec 2026
export const DRIVES_SAFEWORD_HEADING = (phrase: string): string =>
  `Safeword "${phrase}". Brought down:\n`;

// worded: Simon, 23 Dec 2026
export const DRIVES_SAFEWORD_TAIL = "Brought down, not locked: each comes back toward its resting point from here. To hold a drive off the gauge, drive {action: \"tune\"} with enabled false.";

// worded: Simon, 23 Dec 2026
export const DRIVES_EVENT_PAREN_NL = (id: unknown): string =>
  `\n(event #${id})`;

// worded: Simon, 23 Dec 2026
export const DRIVES_PULSE_BAD_VALUES = (rejected: string): string =>
  `drive {action: "pulse"} values must be numbers from -1 to 1; not taken: ${rejected}. Nothing was written.`;

// worded: Simon, 23 Dec 2026
export const DRIVES_PULSE_NEEDS_SIGNAL = `drive {action: "pulse"} needs at least one signal (${PULSE_KEYS.join(", ")}). Nothing was written.`;

// worded: Simon, 23 Dec 2026
export const DRIVES_PULSE_FAILED = "The pulse could NOT be kept, so the house was not felt. Try again.";

// worded: Simon, 23 Dec 2026
export const DRIVES_PULSE_FELT = (signals: string): string =>
  `The house was felt (${signals}).`;

// worded: Simon, 23 Dec 2026
export const DRIVES_NOTE_AFTER = (note: string): string =>
  `\nNote: ${note}`;

// worded: Simon, 23 Dec 2026
export const DRIVES_PULSE_NO_DRIVES = `\n${NO_DRIVES} The house was felt anyway; it will be there when they are.`;

// worded: Simon, 23 Dec 2026
export const DRIVES_RESTING_HEADING = "\nResting points now:\n";

// worded: Simon, 23 Dec 2026
export const DRIVES_WANT_NEEDS_BODY = "remember {as: \"want\"} needs its words (text): the want itself. Nothing was written.";

// worded: Simon, 23 Dec 2026
export const DRIVES_WANT_BAD_CHARGE = "remember {as: \"want\"} charge must be a number from 0 to 1. Nothing was written.";

// worded: Simon, 23 Dec 2026
export const DRIVES_WANT_FAILED = "remember {as: \"want\"} could NOT be kept. Nothing was written, and no drive moved.";

// worded: Simon, 23 Dec 2026
export const DRIVES_WANT_PERCEPTION = (body: string): string =>
  `quiet want: ${body}`;

// worded: Simon, 23 Dec 2026
export const DRIVES_WANT_RECORDED = (entryId: number, body: string, about: string | undefined, charge: string): string =>
  `Quiet want #${entryId}: "${body}"${about ? ` (about: ${about})` : ""} · charge ${charge}\n`;

// worded: Simon, 23 Dec 2026
export const DRIVES_WANT_NOT_SEEKING = "The want is kept, but SEEKING isn't walked in yet, so no drive moved.";

// worded: Simon, 23 Dec 2026
export const DRIVES_WANT_STAYS_OPEN = "\nIt stays open at your landing until edit {action: \"want_met\"}.";

// worded: Simon, 23 Dec 2026
export const DRIVES_MET_NEEDS_ID = "edit {action: \"want_met\"} needs id: the quiet want's number. Nothing was changed.";

// worded: Simon, 23 Dec 2026
export const DRIVES_NO_WANT = (id: number): string =>
  `No quiet want #${id}. Nothing changed.`;

// worded: Simon, 23 Dec 2026
export const DRIVES_ALREADY_MET = (id: number, body: unknown): string =>
  `Quiet want #${id} ("${body}") was already met. Nothing changed.`;

// worded: Simon, 23 Dec 2026
export const DRIVES_MET_NOT_FOUND = (id: number): string =>
  `There is no open quiet want #${id} (it may be met already). Nothing changed.`;

// worded: Simon, 23 Dec 2026
export const DRIVES_MET_PERCEPTION = (body: unknown, noteNote: string): string =>
  `want met: ${body}${noteNote}`;

// worded: Simon, 23 Dec 2026
export const DRIVES_MET_DONE = (id: number, body: unknown, note: string | undefined): string =>
  `Want met, #${id}: "${body}"${note ? `\nNote: ${note}` : ""}`;

// worded: Simon, 23 Dec 2026
export const DRIVES_MET_NO_DRIVES = "\n(No drives walked in yet: the want closed, and no drive moved.)";

// worded: Simon, 23 Dec 2026
export const DRIVES_JOY_NEEDS_BODY = "remember {as: \"joy\"} needs its words (text): the joy itself. Nothing was written.";

// worded: Simon, 23 Dec 2026
export const DRIVES_JOY_BAD_CHARGE = "remember {as: \"joy\"} charge must be a number from 0 to 1. Nothing was written.";

// worded: Simon, 23 Dec 2026
export const DRIVES_JOY_FAILED = "remember {as: \"joy\"} could NOT be kept. Nothing was written, and no drive moved.";

// worded: Simon, 23 Dec 2026
export const DRIVES_JOY_PERCEPTION = (body: string): string =>
  `small joy: ${body}`;

// worded: Simon, 23 Dec 2026
export const DRIVES_JOY_RECORDED = (entryId: number, body: string, about: string | undefined, charge: string): string =>
  `Small joy #${entryId}: "${body}"${about ? ` (about: ${about})` : ""} · charge ${charge}\n`;

// worded: Simon, 23 Dec 2026
export const DRIVES_JOY_NOT_PLAY = "The joy is kept, but PLAY isn't walked in yet, so no drive moved.";

// worded: Simon, 23 Dec 2026
export const DRIVES_FIELD_NOT_FINITE = (key: string): string =>
  `${key} must be a number`;

// worded: Simon, 23 Dec 2026
export const DRIVES_FIELD_NOT_STRING = (key: string): string =>
  `${key} must be a string`;

// worded: Simon, 23 Dec 2026
export const DRIVES_ENV_NOT_OBJECT = "env_sensitivity must be { signal: weight }";

// worded: Simon, 23 Dec 2026
export const DRIVES_ENV_NOT_FINITE = (k: string): string =>
  `env_sensitivity['${k}'] must be a number`;

// worded: Simon, 23 Dec 2026
export const DRIVES_TOUCH_NOT_OBJECT = "touch_affinities must be { kind: how much }";

// worded: Simon, 23 Dec 2026
export const DRIVES_TOUCH_RANGE = (k: string): string =>
  `touch_affinities['${k}'] must be a number from -1 to 1`;

// worded: Simon, 23 Dec 2026
export const DRIVES_BODY_FEEL_NOT_ARRAY = "body_feel must be an array of { min, label } bands";

// worded: Simon, 23 Dec 2026
export const DRIVES_BODY_FEEL_BAND = (band: string): string =>
  `body_feel band ${band}: each band needs a number in min and a label`;

// worded: Simon, 23 Dec 2026
export const DRIVES_ACTION_BIAS_NOT_ARRAY = "action_bias must be an array of { min, tendencies[] } bands";

// worded: Simon, 23 Dec 2026
export const DRIVES_ACTION_BIAS_BAND = (band: string): string =>
  `action_bias band ${band}: each band needs a number in min and a list of tendencies`;

// worded: Simon, 23 Dec 2026
export const DRIVES_FLOOR_CEILING = (floor: number, ceiling: number): string =>
  `floor (${floor}) must be below ceiling (${ceiling})`;

// worded: Simon, 23 Dec 2026
export const DRIVES_BASELINE_RANGE = (baseline: number, floor: number, ceiling: number): string =>
  `baseline (${baseline}) must sit between the floor (${floor}) and the ceiling (${ceiling})`;

// worded: Simon, 23 Dec 2026
export const DRIVES_HALF_LIFE = (hours: number): string =>
  `half_life_hours (${hours}) must be above 0`;

// worded: Simon, 23 Dec 2026
export const DRIVES_BODY_FEEL_NEEDS_BAND = "body_feel needs at least one band: how does this drive feel in your body? (Include a band whose min is at or below the floor.)";

// worded: Simon, 23 Dec 2026
export const DRIVES_BODY_FEEL_FLOOR = (floor: number): string =>
  `body_feel needs a band whose min is at or below the floor (${floor}), so the lowest levels have a feeling too`;

// worded: Simon, 23 Dec 2026
export const DRIVES_FEELS_NOT_WIRED = "  feels the house: not yet (env_sensitivity is empty)\n";

// worded: Simon, 23 Dec 2026
export const DRIVES_TOUCH_NOTHING_YET = "  responds to touch: nothing yet (touch_affinities empty)\n";

// worded: Simon, 23 Dec 2026
export const DRIVES_WALKIN_NEEDS_DRIVE = "drive {action: \"walk_in\"} needs drive: its name (lowercase, with underscores, e.g. 'seeking'). Nothing was written.";

// worded: Simon, 23 Dec 2026
export const DRIVES_WALKIN_BAD_KEY = (drive: string): string =>
  `'${drive}' can't be a drive's name: lowercase letters, digits and underscores, at most 40. Nothing was written.`;

// worded: Simon, 23 Dec 2026
export const DRIVES_WALKIN_REFUSED = (errors: string): string =>
  `Not walked in. A drive is walked in whole:\n${errors}`;

// worded: Simon, 23 Dec 2026
export const DRIVES_ALREADY_WALKED = (drive: string): string =>
  `A drive named '${drive}' is already walked in, and walking in never writes over one. drive {action: "tune"} changes it.`;

// worded: Simon, 23 Dec 2026
export const DRIVES_WALKIN_HEADING = (name: string, drive: string): string =>
  `Walked in: ${name} ('${drive}').\n\n`;

// worded: Simon, 23 Dec 2026
export const DRIVES_ORIGIN = (note: string): string =>
  `  origin: ${note}\n`;

// worded: Simon, 23 Dec 2026
export const DRIVES_NOW_WALKED = (names: string): string =>
  `Now walked in: ${names}.`;

// worded: Simon, 23 Dec 2026
export const DRIVES_TUNE_NEEDS_DRIVE = "drive {action: \"tune\"} needs drive: which one. Nothing was written.";

// worded: Simon, 23 Dec 2026
export const DRIVES_TUNE_ENABLED_BOOL = "drive {action: \"tune\"} enabled must be true or false. Nothing was written.";

// worded: Simon, 23 Dec 2026
export const DRIVES_TUNE_NOTHING = `drive {action: "tune"} was given nothing to change. It can change: ${TUNABLE_FIELDS.join(", ")}, enabled. Nothing was written.`;

// worded: Simon, 23 Dec 2026
export const DRIVES_TUNE_UNKNOWN = (drive: string): string =>
  `There is no drive named '${drive}', walked in or held, so nothing was tuned. drive {action: "walk_in"} makes one.`;

// worded: Simon, 23 Dec 2026
export const DRIVES_TUNE_MALFORMED = (errors: string): string =>
  `Not tuned. With that change the drive would not hold together:\n${errors}`;

// worded: Simon, 23 Dec 2026
export const DRIVES_TUNE_FAILED = (rows: number, drive: string): string =>
  `The tune could NOT be kept for '${drive}'. Nothing changed.`;

// worded: Simon, 23 Dec 2026
export const DRIVES_TUNED = (name: string, drive: string): string =>
  `Tuned: ${name} ('${drive}').\n`;

// worded: Simon, 23 Dec 2026
export const DRIVES_RELEASED = "  enabled: false → true. Released; it moves again from where it was left";

// worded: Simon, 23 Dec 2026
export const DRIVES_HELD = "  enabled: true → false. HELD: it is off the gauge and nothing moves it until you release it.";

// worded: Simon, 23 Dec 2026
export const DRIVES_NOTHING_DIFFERS = "  (what you gave matched what was there, so nothing differs)";

// worded: Simon, 23 Dec 2026
export const DRIVES_NOTE_NL = (note: string): string =>
  `\n  note: ${note}`;
