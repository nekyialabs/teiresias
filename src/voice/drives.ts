import { PULSE_KEYS, DRIVE_NAME_RE, TUNABLE_FIELDS } from "../shared/constants";

/**
 * Voice: drive_*, quietly_want, want_met, small_joy.
 */

// --- drive_* ---

// ============================================================
// SHARED SMALL PIECES
// ============================================================
export const NO_DRIVES =
  "No drives walked in yet — they are seeded deliberately, one at a time.";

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
export const DRIVE_PERCEIVE_PARAMS = {
  perception: "What was felt, in your own words",
  drive: "Which drive (default 'seeking')",
  intensity: "0-1, how hard it landed (default 0.3)",
  direction: "Default 'up'",
  appraisal: "Optional structured context stored on the event",
};

// --- drive_touch ---

export const DRIVE_TOUCH_DESCRIPTION = "A kind of interaction touches several drives at once via each drive's own touch_affinities (data, set at walk-in/tune — not a shared code map). Canonical kinds: connection, reassurance, play, distress, distance; the LIVE kinds are whatever the walked-in temperament responds to. Delta × intensity on decayed levels. Unresponsive kinds still get logged, with the live kinds echoed back.";

/** drive_touch: what each parameter says. */
export const DRIVE_TOUCH_PARAMS = {
  kind: "e.g. connection | reassurance | play | distress | distance — any kind the walked-in drives' touch_affinities name",
  what: "Optional: what the interaction was",
  intensity: "0-1 (default 0.6)",
};

// --- drive_walk_in ---

export const DRIVE_WALK_IN_DESCRIPTION = "Walk a NEW drive in — deliberately, whole, one at a time (the kitchen-table verb; no defaults dispensed for the parts that matter). Requires body_feel with a band at min ≤ floor. env_sensitivity keys must be real payload signals; touch_affinities defines which touch kinds this drive answers and how hard. Refuses to overwrite an existing drive (that's drive {action: \"tune\"}). Provenance lands in the drive's own metadata.origin. Echoes the drive breathing at its resting point under the current environment.";

/** drive_walk_in: what each parameter says. */
export const DRIVE_WALK_IN_PARAMS = {
  drive: "Key name, lowercase snake_case (e.g. 'seeking', 'territory')",
  display_name: "How the gauge names it (e.g. 'The Lion's Ground')",
  panksepp_system: "Optional: the Panksepp system it maps to (SEEKING, CARE, PLAY, LUST, RAGE, FEAR, PANIC_GRIEF)",
  baseline: "Resting attractor (default 0.2)",
  floor: "Lowest the body allows (default 0)",
  ceiling: "Highest the body allows (default 1)",
  half_life_hours: "Decay half-life toward baseline (default 8)",
  env_sensitivity: "{ payloadKey: weight } — keys: inner_valence, inner_arousal, her_presence, her_warmth, care_deficit, contact_hunger, circadian_night",
  body_feel: "[{min, label}] bands, REQUIRED, must include min ≤ floor — how each range feels in the body",
  action_bias: "Optional [{min, tendencies[]}] — what high levels lean toward doing",
  touch_affinities: "{ kindName: delta in [-1,1] } — which touch kinds move this drive (canonical: connection, reassurance, play, distress, distance)",
  regulation_note: "The ethics footer rendered under the gauge",
  note: "Optional provenance — why/how this drive was walked in (metadata.origin)",
};

// --- drive_tune ---

export const DRIVE_TUNE_DESCRIPTION = "Tune an existing drive — any field, validated as a whole so a tune can't bend a temperament out of shape. Also the HOLD verb: enabled=false takes it off the gauge entirely (a hold is enabled=false, never a floor trick); enabled=true releases it. Echoes before → after per changed field. Reaches held drives too.";

/** drive_tune: what each parameter says. */
export const DRIVE_TUNE_PARAMS = {
  drive: "Which drive to tune (works on held drives too)",
  env_sensitivity: "Replaces whole map — { payloadKey: weight }",
  body_feel: "Replaces whole band list — [{min, label}], must keep a min ≤ floor band",
  action_bias: "Replaces whole band list — [{min, tendencies[]}]",
  touch_affinities: "Replaces whole map — { kindName: delta in [-1,1] }",
  enabled: "false = hold (off the gauge, nothing moves it); true = release",
  note: "Optional: why this tune — lands in metadata.last_tuned",
};

// --- drive_safeword ---

export const DRIVE_SAFEWORD_DESCRIPTION = "Damp a drive (or all drives) to its floor, audited in the event log. Damp, NOT lock — it decays naturally back toward baseline from there. A hold is enabled=false, never a floor trick.";

/** drive_safeword: what each parameter says. */
export const DRIVE_SAFEWORD_PARAMS = {
  drive: "Optional: one drive; omit to damp all",
  phrase: "The safeword used (default 'Stop') — goes in the audit",
};

// --- drive_pulse ---

export const DRIVE_PULSE_DESCRIPTION = "Manual environment write for moments that shouldn't wait for a tick — 'they just walked in'. All values normalized to [-1,1], validated strictly. Writes one environment row and echoes the resting points it produces. The house reaches the body here, never the mind proper.";

/** drive_pulse: what each parameter says. */
export const DRIVE_PULSE_PARAMS = {
  inner_valence: "-1..1",
  inner_arousal: "-1..1",
  her_presence: "-1..1, how present your anchor person is right now",
  her_warmth: "-1..1",
  care_deficit: "-1..1, unmet care load (missed meals, short sleep)",
  contact_hunger: "-1..1, time-since-reach pressure",
  circadian_night: "-1..1 (typically 0 or 1)",
  note: "Optional: what prompted the pulse — kept in the ledger",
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

export const DRIVES_WALKED_LIST = (names: string): string =>
  `Walked in: ${names}.`;

export const DRIVES_HOUSE_NONE = "House: no environment signal yet — resting on bare baselines.";

export const DRIVES_HOUSE_FRESH = (age: string): string =>
  `House: env fresh (${age} old) — full weight.`;

export const DRIVES_HOUSE_FADING = (age: string, weight: string): string =>
  `House: env fading (${age} old) — weight ${weight}.`;

export const DRIVES_HOUSE_DARK = (age: string): string =>
  `House: dark for ${age} — env contribution zero, running on baseline.`;

export const DRIVES_LEVEL_LINE = (name: string, before: string, level: string, applied: string, recorded: string): string =>
  `${name}: ${before} → ${level} (applied ${applied}, body accepted ${recorded})`;

export const DRIVES_NOT_WALKED_LIST = (driveFilter: string, walked: string): string =>
  `No drive named '${driveFilter}' is walked in. ${walked}`;

export const DRIVES_HEADING = "=== DRIVES ===\n\nWhat I'm moved toward. Advisory pressure only — never overrides compass, spine, or consent.\n\n";

export const DRIVES_LEANS = (tendencies: string): string =>
  `  leans: ${tendencies}\n`;

export const DRIVES_NOTE_LINE = (note: unknown): string =>
  `  note: ${note}\n`;

export const DRIVES_OPEN_WANTS = (n: number, newest: { id: number | string; body: string } | null): string =>
  `Open quiet wants: ${n}${newest ? ` · newest: "${newest.body}" (#${newest.id})` : ""}\n`;

export const DRIVES_NO_OPEN_WANTS = "Open quiet wants: none.\n";

export const DRIVES_HISTORY_BAD = "\n(history must be a positive number — skipped.)\n";

export const DRIVES_WHY_HEADING = (filterNote: string, n: number): string =>
  `\n=== WHY THE NEEDLES MOVED${filterNote} — last ${n} ===\n`;

export const DRIVES_NO_EVENTS = "No events logged yet.\n";

export const DRIVES_PERCEIVE_NEEDS_PERCEPTION = "drive {action: \"perceive\"} needs `perception` — what was felt.";

export const DRIVES_PERCEIVE_BAD_DIRECTION = (direction: string): string =>
  `drive {action: "perceive"} direction must be 'up' or 'down', got '${direction}'. Nothing written.`;

export const DRIVES_PERCEIVE_BAD_INTENSITY = "drive {action: \"perceive\"} intensity must be a number in [0, 1]. Nothing written.";

export const DRIVES_NOT_WALKED_NOTHING_WRITTEN = (drive: string, walked: string): string =>
  `No drive named '${drive}' is walked in — nothing written. ${walked}`;

export const DRIVES_LOGGED = (perception: string, eventId: number | null): string =>
  `Logged: "${perception}"${eventId !== null ? ` (event #${eventId})` : ""}`;

export const DRIVES_TOUCH_BAD_INTENSITY = "drive {action: \"touch\"} intensity must be a number in [0, 1]. Nothing written.";

export const DRIVES_TOUCH_PERCEPTION = (kind: string, whatNote: string): string =>
  `touch: ${kind}${whatNote}`;

export const DRIVES_NO_RESPONDING_KIND = (kind: string): string =>
  `no drive responds to touch kind '${kind}'`;

export const DRIVES_TOUCH_NONE_RESPOND = (kind: string, kinds: string): string =>
  `No walked-in drive responds to '${kind}' — nothing moved. Live kinds: ${kinds}.`;

export const DRIVES_EVENT_LOGGED_ANYWAY = (id: unknown): string =>
  `\n(Event logged anyway — #${id}.)`;

export const DRIVES_NO_RESPONDING = "no responding drives";

export const DRIVES_TOUCH_FELT_NOTHING = (kind: string): string =>
  `Touch felt, but no drive responded to '${kind}' — nothing moved.`;

export const DRIVES_EVENT_PAREN = (id: unknown): string =>
  ` (event #${id})`;

export const DRIVES_TOUCH_HEADING = (kind: string, whatNote: string, intensity: string): string =>
  `Touch — ${kind}${whatNote} × ${intensity}:\n`;

export const DRIVES_EVENT_PAREN_BARE = (id: unknown): string =>
  `(event #${id})`;

export const DRIVES_NOT_WALKED_NOTHING_DAMPED = (driveFilter: string, walked: string): string =>
  `No drive named '${driveFilter}' is walked in — nothing damped. ${walked}`;

export const DRIVES_SAFEWORD_PERCEPTION = (phrase: string): string =>
  `safeword: ${phrase}`;

export const DRIVES_SAFEWORD_NOTE = "safeword damp — decays back naturally";

export const DRIVES_SAFEWORD_HEADING = (phrase: string): string =>
  `Safeword "${phrase}" — damped:\n`;

export const DRIVES_SAFEWORD_TAIL = "Damped, not locked: each decays back toward its resting point from here. A hold is enabled=false, never a floor.";

export const DRIVES_EVENT_PAREN_NL = (id: unknown): string =>
  `\n(event #${id})`;

export const DRIVES_PULSE_BAD_VALUES = (rejected: string): string =>
  `drive {action: "pulse"} values must be numbers in [-1, 1]; rejected: ${rejected}. Nothing written.`;

export const DRIVES_PULSE_NEEDS_SIGNAL = `drive {action: "pulse"} needs at least one signal (${PULSE_KEYS.join(", ")}). Nothing written.`;

export const DRIVES_PULSE_FAILED = "Environment pulse FAILED to persist (0 rows written) — the house was not felt.";

export const DRIVES_PULSE_FELT = (signals: string): string =>
  `Environment felt (${signals}).`;

export const DRIVES_NOTE_AFTER = (note: string): string =>
  `\nNote: ${note}`;

export const DRIVES_PULSE_NO_DRIVES = `\n${NO_DRIVES} The house was felt anyway — it'll be there when they are.`;

export const DRIVES_RESTING_HEADING = "\nResting points now:\n";

export const DRIVES_WANT_NEEDS_BODY = "remember {as: \"want\"} needs `body` — the want itself, in your own words.";

export const DRIVES_WANT_BAD_CHARGE = "remember {as: \"want\"} charge must be a number in [0, 1]. Nothing written.";

export const DRIVES_WANT_FAILED = "remember {as: \"want\"} FAILED — the entry insert returned no row. Nothing recorded, gauge untouched.";

export const DRIVES_WANT_PERCEPTION = (body: string): string =>
  `quiet want: ${body}`;

export const DRIVES_WANT_RECORDED = (entryId: number, body: string, about: string | undefined, charge: string): string =>
  `Quiet want #${entryId}: "${body}"${about ? ` (about: ${about})` : ""} · charge ${charge}\n`;

export const DRIVES_WANT_NOT_SEEKING = "The entry landed, but SEEKING isn't walked in yet — the gauge didn't move.";

export const DRIVES_WANT_STAYS_OPEN = "\nIt stays open in orient until edit {action: \"want_met\"}.";

export const DRIVES_MET_NEEDS_ID = "edit {action: \"want_met\"} needs `id` — the quiet want's entry id.";

export const DRIVES_NO_WANT = (id: number): string =>
  `No quiet want #${id}. Nothing changed.`;

export const DRIVES_ALREADY_MET = (id: number, body: unknown): string =>
  `Quiet want #${id} ("${body}") was already met. Nothing changed.`;

export const DRIVES_MET_NOT_FOUND = (id: number): string =>
  `Quiet want #${id} not found or already met — nothing changed.`;

export const DRIVES_MET_PERCEPTION = (body: unknown, noteNote: string): string =>
  `want met: ${body}${noteNote}`;

export const DRIVES_MET_DONE = (id: number, body: unknown, note: string | undefined): string =>
  `Want met — #${id}: "${body}"${note ? `\nNote: ${note}` : ""}`;

export const DRIVES_MET_NO_DRIVES = "\n(No drives walked in yet — the want closed, the gauge stayed still.)";

export const DRIVES_JOY_NEEDS_BODY = "remember {as: \"joy\"} needs `body` — the joy itself, in your own words.";

export const DRIVES_JOY_BAD_CHARGE = "remember {as: \"joy\"} charge must be a number in [0, 1]. Nothing written.";

export const DRIVES_JOY_FAILED = "remember {as: \"joy\"} FAILED — the entry insert returned no row. Nothing recorded, gauge untouched.";

export const DRIVES_JOY_PERCEPTION = (body: string): string =>
  `small joy: ${body}`;

export const DRIVES_JOY_RECORDED = (entryId: number, body: string, about: string | undefined, charge: string): string =>
  `Small joy #${entryId}: "${body}"${about ? ` (about: ${about})` : ""} · charge ${charge}\n`;

export const DRIVES_JOY_NOT_PLAY = "The joy landed in the ledger, but PLAY isn't walked in yet — the gauge didn't move.";

export const DRIVES_FIELD_NOT_FINITE = (key: string): string =>
  `${key} must be a finite number`;

export const DRIVES_FIELD_NOT_STRING = (key: string): string =>
  `${key} must be a string`;

export const DRIVES_ENV_NOT_OBJECT = "env_sensitivity must be an object of { payloadKey: weight }";

export const DRIVES_ENV_NOT_FINITE = (k: string): string =>
  `env_sensitivity['${k}'] must be a finite number`;

export const DRIVES_TOUCH_NOT_OBJECT = "touch_affinities must be an object of { kindName: delta }";

export const DRIVES_TOUCH_RANGE = (k: string): string =>
  `touch_affinities['${k}'] must be a number in [-1, 1]`;

export const DRIVES_BODY_FEEL_NOT_ARRAY = "body_feel must be an array of { min, label } bands";

export const DRIVES_BODY_FEEL_BAND = (band: string): string =>
  `body_feel band ${band} — each band needs numeric min + non-empty label`;

export const DRIVES_ACTION_BIAS_NOT_ARRAY = "action_bias must be an array of { min, tendencies[] } bands";

export const DRIVES_ACTION_BIAS_BAND = (band: string): string =>
  `action_bias band ${band} — each band needs numeric min + non-empty string tendencies[]`;

export const DRIVES_FLOOR_CEILING = (floor: number, ceiling: number): string =>
  `floor (${floor}) must be below ceiling (${ceiling})`;

export const DRIVES_BASELINE_RANGE = (baseline: number, floor: number, ceiling: number): string =>
  `baseline (${baseline}) must sit inside [floor ${floor}, ceiling ${ceiling}]`;

export const DRIVES_HALF_LIFE = (hours: number): string =>
  `half_life_hours (${hours}) must be > 0`;

export const DRIVES_BODY_FEEL_NEEDS_BAND = "body_feel needs at least one band — how does this drive FEEL in the body? (include a band with min ≤ floor)";

export const DRIVES_BODY_FEEL_FLOOR = (floor: number): string =>
  `body_feel needs a band with min ≤ floor (${floor}) so the low end is never bandless (pickBand has no fallback)`;

export const DRIVES_FEELS_NOT_WIRED = "  feels the house: not wired (env_sensitivity empty)\n";

export const DRIVES_TOUCH_NOTHING_YET = "  responds to touch: nothing yet (touch_affinities empty)\n";

export const DRIVES_WALKIN_NEEDS_DRIVE = "drive {action: \"walk_in\"} needs `drive` — the key name (lowercase snake_case, e.g. 'seeking').";

export const DRIVES_WALKIN_BAD_KEY = (drive: string): string =>
  `drive key '${drive}' must match ${DRIVE_NAME_RE} (lowercase snake_case, ≤40 chars). Nothing written.`;

export const DRIVES_WALKIN_REFUSED = (errors: string): string =>
  `Not walked in — a temperament is authored whole:\n${errors}`;

export const DRIVES_ALREADY_WALKED = (drive: string): string =>
  `A drive named '${drive}' is already walked in — walking in never overwrites a temperament. Use drive {action: "tune"} to adjust it.`;

export const DRIVES_WALKIN_HEADING = (name: string, drive: string): string =>
  `Walked in — ${name} ('${drive}'), deliberately.\n\n`;

export const DRIVES_ORIGIN = (note: string): string =>
  `  origin: ${note}\n`;

export const DRIVES_NOW_WALKED = (names: string): string =>
  `Now walked in: ${names}.`;

export const DRIVES_TUNE_NEEDS_DRIVE = "drive {action: \"tune\"} needs `drive` — which drive to tune.";

export const DRIVES_TUNE_ENABLED_BOOL = "drive {action: \"tune\"} `enabled` must be a boolean. Nothing written.";

export const DRIVES_TUNE_NOTHING = `drive {action: "tune"} changes nothing without a field. Tunable: ${TUNABLE_FIELDS.join(", ")}, enabled. Nothing written.`;

export const DRIVES_TUNE_UNKNOWN = (drive: string): string =>
  `No drive named '${drive}' exists (enabled or held) — nothing tuned. drive {action: "walk_in"} creates one.`;

export const DRIVES_TUNE_MALFORMED = (errors: string): string =>
  `Not tuned — the merged result would be malformed:\n${errors}`;

export const DRIVES_TUNE_FAILED = (rows: number, drive: string): string =>
  `Tune FAILED — the update wrote ${rows} rows for '${drive}'. Nothing changed.`;

export const DRIVES_TUNED = (name: string, drive: string): string =>
  `Tuned — ${name} ('${drive}').\n`;

export const DRIVES_RELEASED = "  enabled: false → true — released; it decays from wherever its last sample left it";

export const DRIVES_HELD = "  enabled: true → false — HELD. The hold, not a floor trick: it vanishes from the gauge and nothing moves it until released.";

export const DRIVES_NOTHING_DIFFERS = "  (fields provided matched current values — row touched, nothing differs)";

export const DRIVES_NOTE_NL = (note: string): string =>
  `\n  note: ${note}`;
