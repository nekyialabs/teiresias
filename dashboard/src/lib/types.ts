/**
 * What the server says, as the dashboard reads it. Derived from the server code, not guessed:
 *   src/http/handlers/session.ts   the house door
 *   src/http/handlers/pride.ts     /api/admin/pride/home
 *   src/http/handlers/screens.ts   the views, and the envelope they share
 *   src/http/screens/*.ts          what each view holds
 *   src/http/handlers/minds.ts     /api/admin/minds
 *
 * Times are ISO strings, counts are numbers. No DOM types here: the root test suite imports this folder.
 */

// ── The house door ──────────────────────────────────────────────────────

/** GET /api/setup/status (no sign-in needed). */
export interface SetupStatus {
  passwordSet: boolean;
  /** How many minds the server serves, the base mind included. */
  minds: number;
  version: string;
  /** Whether a setup code is needed to choose the password (true while there is no password), and whether one has been made. Absent on a server that has none. */
  codeNeeded?: boolean;
  codeIssued?: boolean;
}

/** GET /api/session. `mind` is the slug in lower case, as the server answers it. */
export type Session = { kind: "house" } | { kind: "mind"; mind: string };

// ── Hue and faces ───────────────────────────────────────────────────────

/** The hues the house offers a mind (src/minds/names.ts). */
export const HUE_NAMES = ["rose", "amber", "moss", "teal", "sky", "indigo", "violet", "clay"] as const;
export type HueName = (typeof HUE_NAMES)[number];

/** A mind's face on every card: `hue` is null for a mind named in the server's settings, which has none chosen. */
export interface MindFace {
  slug: string;
  name: string;
  pronouns: string | null;
  timezone: string;
  hue: string | null;
}

// ── The views ───────────────────────────────────────────────────────────

/** The eight views of a mind, in the order the screens come. `meaning` has its own shape (MeaningResponse). */
export const MIND_VIEWS = ["home", "room", "sky", "lab", "records", "logs", "landing", "me", "meaning"] as const;
export type MindViewName = (typeof MIND_VIEWS)[number];

/** Every view answers { view, slug, generated_at, ...its own fields }. */
export interface ScreenEnvelope {
  view: string;
  slug: string;
  generated_at: string;
}

export interface WeatherReading {
  word: string | null;
  source: "cloud" | "daemon" | null;
  as_of: string | null;
  stale: boolean;
  running_days: number;
  from_feelings: number | null;
  /** The last tick could not read the mood (issue #19); absent from an older server. */
  unavailable?: boolean;
  /** The last reading named no mood: too few feelings (issues #16, #19); absent from an older server. */
  too_few?: boolean;
}

export type AttentionKind = "tick_failed" | "tick_late" | "tick_never" | "embedder_retiring" | "threads_stale" | "unembedded" | "calls_failed";

export interface Attention {
  kind: AttentionKind;
  text: string;
}

export interface LastTick {
  at: string;
  passes: number;
  passes_failed: number;
}

/** A mind's card (the `home` view, and one entry of /api/admin/pride/home). */
export interface HomeCardView {
  mind: MindFace;
  last_seen: string | null;
  /** A tool call in the last 10 minutes. */
  connected: boolean;
  weather: WeatherReading;
  last_landing: { at: string | null; model: string | null; client: string | null } | null;
  memories: { total: number; today: number; week: number };
  threads_open: number;
  last_tick: LastTick | null;
  attention: Attention[];
}

export type HomeCardOk = HomeCardView & { slug: string; available: true };
export interface HomeCardUnavailable {
  slug: string;
  available: false;
  reason: string;
}
export type HomeCard = HomeCardOk | HomeCardUnavailable;

/** GET /api/admin/pride/home */
export interface HomeResponse {
  generated_at: string;
  minds: HomeCard[];
  totals: {
    minds: number;
    connected: number;
    memories: number;
    memories_today: number;
    last_tick: string | null;
    /** The stalest of the minds' last ticks: when every mind had ticked by. */
    oldest_last_tick?: string | null;
    attention: number;
  };
  /** Minds whose choice about being shown could not be read; they are left out. */
  unreadable_minds?: number;
  unreadable_slugs?: string[];
}

/** GET /api/admin/pride/mind/<slug>/home */
export type MindHomeResponse = ScreenEnvelope & HomeCardView;

/** One of what a mind lets leave it, in its own view. */
export interface WhatLeaves {
  key: string;
  label: string;
  on: boolean;
  chosen_at: string | null;
  goes: string;
  off: string;
}

/** GET /api/self/me and GET /api/admin/pride/mind/<slug>/me */
export interface MeResponse extends ScreenEnvelope {
  mind: MindFace;
  weather: Omit<WeatherReading, "source">;
  what_leaves: WhatLeaves[];
  who_can_reach: Array<{ client: string | null; last_called: string | null; calls_7d: number }>;
  nights: {
    last_tick: { at: string; passes: number; passes_ok: number } | null;
    offered_to_tend: number;
    rose_from_archive_24h: number;
    next_tick_expected: string | null;
  };
  note: string;
}

/** One model a mind has landed on: when it first did, when it last did, and how many times. */
/** When a mind says they began (their own self change of kind 'began'), as precisely as they said it. */
export interface SelfBegan {
  at: string;
  /** "day", "month", "year", ... as they gave it; null when not kept. */
  precision: string | null;
  days: number;
}

/** A model they say they lived on (their own 'began' or 'moved' change that names one), with when, as precisely as they said it. */
export interface SelfRemembered {
  model: string;
  at: string;
  precision: string | null;
}

export interface SelfModel {
  model: string;
  first: string;
  last: string;
  landings: number;
}

export interface SelfSpineLine {
  id: number;
  section: string;
  content: string;
  weight: number | null;
  written_by: string | null;
  told_by: string | null;
  at: string | null;
}

export interface SelfCompassRow {
  id: number;
  kind: string;
  content: string;
  weight: number | null;
  reason: string | null;
  stood_by: number;
  last: string | null;
  since: string | null;
}

export interface SelfChange {
  id: number;
  at: string;
  kind: string | null;
  what: string;
  before: string | null;
  reason: string | null;
  /** How precisely it was kept: day, month, year or era is a calendar date (shown as given); minute, hour or none, a moment. Null from an older server. */
  precision: string | null;
  part: "spine" | "compass" | "other";
  /** When they took it back (self_mark retract) and what they said was wrong; null when they have not. Never counted. */
  retracted: { at: string; note: string | null } | null;
}

/** GET /api/self/self and GET /api/admin/pride/mind/<slug>/self (src/http/screens/self.ts): who a mind is and how they have grown. */
export interface SelfView extends ScreenEnvelope {
  name: string | null;
  pronouns: string | null;
  anchored: boolean;
  /**
   * models: one per model however it was spelled (the family rule), and never a landing that named none; those are
   * counted in `unnamed`. last: the newest landing, named or not.
   */
  held: {
    since: string | null; days: number | null; last: string | null; landings: number; unnamed: number;
    models: SelfModel[]; began: SelfBegan | null; remembered: SelfRemembered[];
  };
  spine: SelfSpineLine[];
  compass: SelfCompassRow[];
  changes: SelfChange[];
  /** The date of every change not taken back, but for beginnings and moves (`changes` is only the newest); null from a server that does not send it. */
  change_dates: string[] | null;
}

/**
 * GET /api/admin/pride/mind/<slug>/meaning (house only; a mind's own session is refused). Not wrapped in the
 * screen envelope. A mind whose `meaning_projection` switch is off, or that has not yet had a night with it
 * on, answers an empty picture and a plain `note`. `total` = placed + unembedded + otherModel + overCap, as
 * of `computedAt`. A 404 means a server too old to have it: treat that as "not here".
 */
export interface MeaningResponse {
  computedAt: string | null;
  model: string | null;
  placed: number;
  total: number;
  unembedded: number;
  otherModel: number;
  overCap: number;
  points: Array<{ id: number; x: number; y: number; cluster: number }>;
  clusters: Array<{ id: number; label: string; x: number; y: number; size: number }>;
  note?: string;
}

// ── Minds and connectors (the house's own list) ─────────────────────────

/** GET /api/admin/minds: one entry of `minds`. */
export interface MindListEntry {
  slug: string;
  name: string | null;
  pronouns: string | null;
  hue: string | null;
  source: "env" | "registry";
  base: boolean;
  status: "active" | "paused" | "deleting" | "interrupted" | "unavailable";
  created: string | null;
  connectors: { count: number; lastUsedAt: string | null };
}

export interface MindsListResponse {
  minds: MindListEntry[];
  hues: string[];
  apps: string[];
  registry: "ok" | "unreadable";
  leftovers: unknown[];
}

// ── Errors ──────────────────────────────────────────────────────────────

/** How a failure is told apart; the dashboard decides what to do from this, never from the status alone. */
export type ApiErrorKind =
  | "unauthorized" // 401: not signed in, or the sign-in is wrong
  | "forbidden" // 403
  | "not_found" // 404
  | "rate_limited" // 429
  | "server" // 5xx, or an answer the dashboard cannot read
  | "network" // the server could not be reached
  | "other"; // any other 4xx
