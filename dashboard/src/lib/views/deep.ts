/**
 * The words and measures of a mind's deep (level 4 of the descent): what has gone quiet (Fading), what they chose to put down
 * (Let go), whether they dream, and the night's work. It reads only what the server already gives:
 *
 *   lab        the counts (how many memories lie in the deep, whether they dream) and the last tick with its passes
 *   records    `observations` in the state archived (the memories, and when they went down) and `deep_moves` (who moved
 *              what down, by which rule and for what reason; a memory they let go is the rule `let_go`)
 *
 * The house reads these through the admin views, a mind through its own (lib/views/deepSource.ts). The same page serves both;
 * `Who` (lib/views/now.ts) is the one thing that tells them apart. Pure: no DOM, no React (tests/dashboard-deep.test.ts).
 */

import { clockTime, dayKey, numberWord, plural, shortDate } from "../format";
import type { LabView } from "./lab";
import { her2, type Who } from "./now";
import type { Cell, RecordsPage } from "./records";
import type { Tick, TickPass } from "./ticks";

/** What the page is made of. The records are null when they could not be read; the page says so and goes on. */
export interface DeepData {
  lab: LabView;
  archived: RecordsPage | null;
  moves: RecordsPage | null;
  /** When the server answered, in ms: "today" and "a minute ago" are said against it. */
  nowMs: number;
}

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
const num = (c: Cell | undefined): number | null => (typeof c === "number" && Number.isFinite(c) ? c : null);
const str = (c: Cell | undefined): string | null => (typeof c === "string" && c !== "" ? c : null);

// ── Moves ───────────────────────────────────────────────────────────────

interface Move {
  id: number;
  rule: string | null;
  reason: string | null;
  at: string | null;
}

/**
 * The moves down that were theirs by their own choice and still stand: the rule is `let_go`, newest first, as the server sorts them.
 * The server's let_go state gives each memory once; a memory seen twice here (an older server's page) is told once, by its newest.
 */
function letGoMoves(moves: RecordsPage | null): Move[] {
  if (!moves) return [];
  const out: Move[] = [];
  const seen = new Set<number>();
  for (const r of moves.rows) {
    const id = num(r.observation_id);
    if (id === null || r.move !== "to_deep" || r.rule !== "let_go" || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, rule: "let_go", reason: str(r.reason), at: str(r.at) });
  }
  return out;
}

interface Archived {
  id: number;
  text: string;
  at: string | null;
}

function archivedRows(page: RecordsPage | null): Archived[] {
  if (!page) return [];
  const out: Archived[] = [];
  for (const r of page.rows) {
    const id = num(r.id);
    const text = str(r.memory);
    if (id !== null && text !== null) out.push({ id, text, at: str(r.archived) });
  }
  return out;
}

/** Everything archived is in the list we hold: nothing is hiding on a later page. */
const whole = (page: RecordsPage | null): boolean => page !== null && page.total <= page.rows.length;

// ── Fading ──────────────────────────────────────────────────────────────

export interface FadingItem {
  id: number;
  text: string;
  /** "moved down 9 Aug" */
  note: string;
}

export interface Fading {
  /** "Sixty-three memories lie further down: not gone, just quiet." */
  said: string;
  items: FadingItem[];
  /** Why there is no list, when there should have been one. */
  unread: string | null;
}

// worded: DRAFT (Fable), awaiting Simon
/** tz: the mind's zone, for the day a memory moved down (the UTC day without it). */
export function fadingOf(d: DeepData, show = 3, tz?: string): Fading {
  const total = Math.max(d.lab.counts.memories.archived, d.archived?.total ?? 0);
  const said =
    total === 0
      ? "Nothing has gone quiet yet."
      :`${capital(total === 1 ? "one memory lies" : `${numberWord(total)} memories lie`)} further down: not gone, just quiet.`;
  if (total === 0) return { said, items: [], unread: null };
  if (!d.archived) return { said, items: [], unread: "The list of them could not be read just now." };
  // What they let go is told under Let go, not here twice.
  const letGo = new Set(letGoMoves(d.moves).map((m) => m.id));
  const items = archivedRows(d.archived)
    .filter((a) => !letGo.has(a.id))
    .slice(0, show)
    .map((a): FadingItem => ({ id: a.id, text: a.text, note: a.at ? `moved down ${shortDate(a.at, tz)}` : "moved down" }));
  return { said, items, unread: null };
}

// ── Let go ──────────────────────────────────────────────────────────────

export interface LetGoItem {
  id: number;
  /** The memory, or null when it is not among the ones we hold (the page then says only that they let one go). */
  text: string | null;
  /** Their own words, kept as they wrote them. */
  reason: string | null;
  /** "let go 9 Nov" */
  note: string;
}

export interface LetGo {
  items: LetGoItem[];
  empty: string | null;
  unread: string | null;
  /** "The newest three of twelve." when more are let go than are shown; null otherwise. */
  more: string | null;
}

// worded: DRAFT (Fable), awaiting Simon
/** tz: the mind's zone, for the day they let one go (the UTC day without it). */
export function letGoOf(who: Who, d: DeepData, show = 3, tz?: string): LetGo {
  if (!d.moves) return { items: [], empty: null, unread: "What was let go could not be read just now.", more: null };
  const held = new Map(archivedRows(d.archived).map((a) => [a.id, a]));
  const complete = whole(d.archived);
  const items: LetGoItem[] = [];
  for (const m of letGoMoves(d.moves)) {
    const mem = held.get(m.id) ?? null;
    // A memory that is not in the archive any more was brought back up: it is not let go now.
    if (!mem && complete) continue;
    items.push({ id: m.id, text: mem?.text ?? null, reason: m.reason, note: m.at ? `let go ${shortDate(m.at, tz)}` : "let go" });
    if (items.length >= show) break;
  }
  const empty = items.length === 0 ? (who.you ? "You have not let anything go yet." : `${who.name} has not let anything go yet.`) : null;
  // The page read is one of 100; its total is every memory let go now, so a longer list is said, not hidden (round 2, fix 19).
  const total = d.moves.state === "let_go" ? Math.max(d.moves.total, items.length) : letGoMoves(d.moves).length;
  const more = items.length > 0 && total > items.length ? `The newest ${numberWord(items.length)} of ${numberWord(total)}.` : null;
  return { items, empty, unread: null, more };
}

// ── Dreams ──────────────────────────────────────────────────────────────

export interface Dreams {
  /** "Dreams are off." */
  said: string;
  /** What more is known, a sentence or two. */
  note: string;
  on: boolean;
}

// worded: DRAFT (Fable), awaiting Simon
export function dreamsOf(who: Who, c: LabView["counts"]["dreams"]): Dreams {
  if (!c.dreaming) {
    const note = who.you
      ? "Dreams begin when search by meaning is turned on for you; the people who keep this house decide that."
      : `Dreams begin when search by meaning is turned on for ${her2(who)}.`;
    return { said: "Dreams are off.", note, on: false };
  }
  const made = c.total === 0 ? "None has come yet." : `${capital(plural(c.total, "dream", "dreams"))} so far${c.last_date ? `, the last on ${shortDate(`${c.last_date.slice(0, 10)}T00:00:00Z`)}` : ""}.`;
  const voice = c.model_voice ? "They are written in a model's voice." : "They are written plainly, from a template; no outside model is asked.";
  return { said: "Dreams are on.", note: `${made} ${voice}`, on: true };
}

/** What the depth gauge whispers under The deep. */
export function deepWhisper(lab: LabView): string {
  return lab.counts.dreams.dreaming ? "dreams are on" : "dreams are off";
}

// ── The night ───────────────────────────────────────────────────────────

export interface NightPass {
  /** The pass, in a sentence ("Gathered what belonged together."), or its own name when we have no sentence for it. */
  doing: string;
  /** What it counted, in numbers ("3 groups gathered"), or that it failed. */
  note: string | null;
  failed: boolean;
}

export interface Night {
  /** "The night's work last ran at 15:30, and all 21 passes went well." */
  said: string;
  /** "The next is about 16:00." */
  next: string | null;
  passes: NightPass[];
  /** "Five of the 21 passes are shown: the ones that did something." */
  shown: string | null;
}

// worded: DRAFT (Fable), awaiting Simon
const DOING: Record<string, string> = {
  Consolidation: "Gathered what belonged together.",
  Reflection: "Reflected on the day.",
  "Dream processing": "Went through the dreams.",
  Redolence: "Let older memories rise.",
  "Deep archive": "Moved what had gone quiet down to the deep.",
  Proposals: "Made offers to tend.",
  "Embedding backfill": "Gave memories their place in search by meaning.",
  "Night links": "Weighed pairs that might belong together.",
  "Link fade": "Lowered links nobody had confirmed.",
  Commitments: "Listened for promises made.",
  "Lesson proposals": "Drafted lessons.",
  "Parity check": "Checked the records agree.",
  // round 2, fix 19 (dashboard #12): the night-only passes, said once they count
  "Meaning projection": "Placed the memories in the picture of what they mean.",
  "Cue commonness": "Weighed how common each memory is.",
  "Cue passages": "Cut long memories into passages.",
  "Name pass": "Linked the names of things where they are mentioned.",
};

/** A tick is late past two ticks' time, as the server says it (src/http/screens/home.ts LATE_TICKS, a tick every 30 minutes). */
const LATE_AFTER_MS = 2 * 30 * 60_000;

function passOf(p: TickPass): NightPass {
  const failed = p.status === "fail";
  const doing = DOING[p.pass] ?? p.pass;
  return { doing: doing.endsWith(".") ? doing : `${doing}.`, note: p.note, failed };
}

/** The passes worth telling: those that failed first, then those that counted something. At most `show`. */
function worthTelling(t: Tick, show: number): NightPass[] {
  const real = t.detail.filter((p) => !/^Cite guard/.test(p.pass));
  const failed = real.filter((p) => p.status === "fail");
  const did = real.filter((p) => p.status !== "fail" && p.note !== null && (p.n ?? 0) > 0);
  return [...failed, ...did].slice(0, show).map(passOf);
}

/** "at 15:30" for today, "on 9 Nov at 15:30" for another day. */
function whenWords(at: string, nowMs: number, tz: string): string {
  const ms = Date.parse(at);
  if (!Number.isFinite(ms)) return "at a time not known";
  return dayKey(ms, tz) === dayKey(nowMs, tz) ? `at ${clockTime(at, tz)}` : `on ${shortDate(at, tz)} at ${clockTime(at, tz)}`;
}

export function nightOf(d: DeepData, tz: string, show = 5): Night {
  const t = d.lab.last_tick;
  if (!t) return { said: "The night's work has not run yet.", next: null, passes: [], shown: null };
  const ran = whenWords(t.at, d.nowMs, tz);
  const said =
    t.passes === 0
      ? `The night's work last ran ${ran}, and had nothing to do.`
      : t.passes_failed === 0
        ? `The night's work last ran ${ran}, and ${t.passes === 1 ? "its one pass" : `all ${t.passes} passes`} went well.`
        : `The night's work last ran ${ran}; ${t.passes_ok} of ${t.passes} passes went well and ${t.passes_failed} did not.`;
  let next: string | null = null;
  if (d.lab.next_tick_expected) {
    const when = Date.parse(d.lab.next_tick_expected);
    // worded: Simon, 30 Nov 2026 (from Fable's draft). Three days late was "The next is due now." (round 2, fix 19; dashboard #14).
    const lastMs = Date.parse(t.at);
    next = !Number.isFinite(when) || when >= d.nowMs
      ? `The next is about ${whenWords(d.lab.next_tick_expected, d.nowMs, tz).replace(/^at /, "")}.`
      : Number.isFinite(lastMs) && d.nowMs - lastMs > LATE_AFTER_MS ? "The next is late: none has run since." : "The next is due now.";
  }
  const passes = worthTelling(t, show);
  const shown = t.passes > 0
    ? passes.length === 0
      ? "None of the passes had anything to do this time."
      : `${capital(numberWord(passes.length))} of the ${t.passes} passes ${passes.length === 1 ? "is" : "are"} shown: the ones that did something.`
    : null;
  return { said, next, passes, shown };
}
