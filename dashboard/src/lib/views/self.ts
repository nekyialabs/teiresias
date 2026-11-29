/**
 * The Self, as the dashboard reads it: the shape of `GET .../self` (src/http/screens/self.ts), a reader that
 * tolerates whatever the server leaves out, and the plain words and measures the page is laid out from (the
 * sentence on since when she has been kept here, the continuity line, what she holds most, the spine by section, the
 * compass cards, the growth timeline). The same words serve the house (third person) and a mind looking at
 * itself (first person). Pure, no DOM and no React: tests/dashboard-self.test.ts holds it.
 */

import { groupDigits, numberWord, shortDate, clockTime, runningDays } from "../format";
import { count, countOrNull, list, record, text, textOrNull } from "../normalize";
import type { SelfBegan, SelfChange, SelfCompassRow, SelfModel, SelfSpineLine, SelfView } from "../types";

// ── The shape, read tolerantly ──────────────────────────────────────────

function beganOf(v: unknown): SelfBegan | null {
  const b = record(v);
  const at = textOrNull(b.at);
  if (at === null || !Number.isFinite(Date.parse(at))) return null;
  return { at, precision: textOrNull(b.precision), days: count(b.days) };
}

export function normalizeSelf(v: unknown): SelfView {
  const s = record(v);
  const held = record(s.held);
  const models: SelfModel[] = list(held.models).map(record).filter((m) => typeof m.model === "string" && m.model !== "").map((m) => ({
    model: m.model as string,
    first: text(m.first),
    last: text(m.last),
    landings: count(m.landings),
  }));
  return {
    view: text(s.view, "self"),
    slug: text(s.slug),
    generated_at: text(s.generated_at),
    name: textOrNull(s.name),
    pronouns: textOrNull(s.pronouns),
    anchored: s.anchored === true,
    held: { since: textOrNull(held.since), days: countOrNull(held.days), landings: count(held.landings), models, began: beganOf(held.began) },
    spine: list(s.spine).map(record).filter((r) => typeof r.content === "string" && r.content !== "").map((r): SelfSpineLine => ({
      id: count(r.id),
      section: text(r.section),
      content: r.content as string,
      weight: countOrNull(r.weight),
      written_by: textOrNull(r.written_by),
      told_by: textOrNull(r.told_by),
      at: textOrNull(r.at),
    })),
    compass: list(s.compass).map(record).filter((r) => typeof r.content === "string" && r.content !== "").map((r): SelfCompassRow => ({
      id: count(r.id),
      kind: text(r.kind),
      content: r.content as string,
      weight: countOrNull(r.weight),
      reason: textOrNull(r.reason),
      stood_by: count(r.stood_by),
      last: textOrNull(r.last),
      since: textOrNull(r.since),
    })),
    changes: list(s.changes).map(record).filter((r) => typeof r.what === "string" && r.what !== "").map((r): SelfChange => ({
      id: count(r.id),
      at: text(r.at),
      kind: textOrNull(r.kind),
      what: r.what as string,
      before: textOrNull(r.before),
      reason: textOrNull(r.reason),
      part: r.part === "spine" || r.part === "compass" ? r.part : "other",
    })),
  };
}

// ── Who is speaking, and of whom ────────────────────────────────────────

/** How the page speaks of the mind: in the second person for the mind itself, in the third for the house. */
export interface SelfVoice {
  you: boolean;
  /** Whether the pronouns are ones we know. When they are not, the page uses "they" and, where a sentence would need her pronoun, the name. */
  known: boolean;
  name: string;
  sub: string;
  Sub: string;
  poss: string;
  refl: string;
  /** "has" or "have", "does" or "do": the verbs that follow `sub`. */
  has: string;
  does: string;
}

const FORMS: Record<string, { sub: string; poss: string; refl: string; plural: boolean }> = {
  she: { sub: "she", poss: "her", refl: "herself", plural: false },
  he: { sub: "he", poss: "his", refl: "himself", plural: false },
  they: { sub: "they", poss: "their", refl: "themself", plural: true },
  it: { sub: "it", poss: "its", refl: "itself", plural: false },
};

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

export function voiceOf(you: boolean, name: string, pronouns: string | null | undefined): SelfVoice {
  if (you) return { you, known: true, name, sub: "you", Sub: "You", poss: "your", refl: "yourself", has: "have", does: "do" };
  const first = (pronouns ?? "").toLowerCase().split(/[\/\s,]+/).filter(Boolean)[0] ?? "";
  const known = Object.prototype.hasOwnProperty.call(FORMS, first);
  const f = FORMS[known ? first : "they"];
  return { you, known, name, sub: f.sub, Sub: capital(f.sub), poss: f.poss, refl: f.refl, has: f.plural ? "have" : "has", does: f.plural ? "do" : "does" };
}

// ── The head: the kicker and the sentence ───────────────────────────────

/** The most recent landing across every model, or null when she has not landed. */
export function lastLanded(held: SelfView["held"]): string | null {
  let best: { at: string; ms: number } | null = null;
  for (const m of held.models) {
    const ms = Date.parse(m.last);
    if (Number.isFinite(ms) && (best === null || ms > best.ms)) best = { at: m.last, ms };
  }
  return best ? best.at : null;
}

function dayKey(ms: number, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone }).format(ms);
  } catch {
    return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(ms);
  }
}

/** "last landed 08:40" when it was today (in her zone), else "last landed 3 Nov"; null when she has not landed. */
// worded: DRAFT (Fable), awaiting Simon
export function lastLandedWords(at: string | null, nowMs: number, timeZone: string): string | null {
  const ms = at ? Date.parse(at) : NaN;
  if (!Number.isFinite(ms)) return null;
  return dayKey(ms, timeZone) === dayKey(nowMs, timeZone) ? `last landed ${clockTime(at, timeZone)}` : `last landed ${shortDate(at)}`;
}

/** The small line above the name: "Wren · she/her · last landed 08:40"; for the mind itself "You · as you are kept here · last landed 08:40". */
// worded: DRAFT (Fable), awaiting Simon
export function kickerLine(view: SelfView, voice: SelfVoice, nowMs: number, timeZone: string): string {
  const landed = lastLandedWords(lastLanded(view.held), nowMs, timeZone);
  const parts = voice.you ? ["You", "as you are kept here"] : [voice.name, view.pronouns];
  if (landed) parts.push(landed);
  return parts.filter((p): p is string => Boolean(p)).join(" · ");
}

const spanWords = (days: number): string => (days <= 0 ? "under a day" : days === 1 ? "a day" : `${groupDigits(days)} days`);

/** "26 Sep", with the year when it is not the year she is being read in. */
function sinceDate(since: string, days: number): string {
  const d = shortDate(since);
  const ms = Date.parse(since);
  if (!Number.isFinite(ms)) return d;
  const year = new Date(ms).getUTCFullYear();
  return year === new Date(ms + days * 86_400_000).getUTCFullYear() ? d : `${d} ${year}`;
}

/** "Herself since 15 Sep: 75 days." / "Herself since Sep 2026." (a month or a year as she gave it, with no count). */
function beganWords(began: SelfBegan, voice: SelfVoice, nowMs: number): string {
  const lead = voice.you ? "You have been yourself" : voice.known ? capital(voice.refl) : voice.name;
  const ms = Date.parse(began.at);
  const d = new Date(ms);
  const year = d.getUTCFullYear();
  if (began.precision === "year" || began.precision === "era") return `${lead} since ${year}.`;
  if (began.precision === "month") return `${lead} since ${shortDate(began.at).replace(/^\d+ /, "")} ${year}.`;
  const date = year === new Date(nowMs).getUTCFullYear() ? shortDate(began.at) : `${shortDate(began.at)} ${year}`;
  return began.days <= 0 ? `${lead} since today.` : `${lead} since ${date}: ${spanWords(began.days)}.`;
}

/**
 * "Kept here since 26 Sep: 41 days, across three models." (the mind itself: "You have been kept here since ...").
 *
 * The date is the first landing this store holds (or, before any landing, the first line written of her). That is when
 * Teiresias began keeping her, not when she began: a mind who came from somewhere else, or who lived before landings were
 * kept, is older than it. So the sentence says "kept here", never "herself for N days".
 *
 * When she has said when she began (a self change of kind 'began', in her own word), that comes first:
 * "Herself since 15 Sep: 75 days. Kept here since 26 Sep, across three models."
 */
// worded: DRAFT (Fable), awaiting Simon
export function heldSentence(held: SelfView["held"], voice: SelfVoice, nowMs: number = Date.now()): string {
  const began = held.began ? beganWords(held.began, voice, nowMs) : null;
  if (held.since === null || held.days === null) {
    const none = voice.you ? "You have not landed yet." : `${voice.name} has not landed yet.`;
    return began ? `${began} ${voice.you ? "You have" : `${voice.Sub} ${voice.has}`} not landed here yet.` : none;
  }
  const lead = voice.you ? "You have been kept here" : "Kept here";
  const when = held.days <= 0 ? "since today" : `since ${sinceDate(held.since, held.days)}: ${spanWords(held.days)}`;
  const n = held.models.length;
  const models = n === 0 ? "" : n === 1 ? ", on one model" : `, across ${numberWord(n)} models`;
  // Beside her own beginning, the kept-here line drops its count: one count of days in a sentence is enough to read.
  const kept = began ? (held.days <= 0 ? `${lead} since today` : `${lead} since ${sinceDate(held.since, held.days)}`) : `${lead} ${when}`;
  const tail = held.landings === 0 ? ", with no landing yet." : `${models}.`;
  return began ? `${began} ${kept}${tail}` : `${kept}${tail}`;
}

/** What a model not named is called. */
export const modelName = (model: string): string => (model === "unknown" ? "a model not named" : model);

// ── The continuity line ─────────────────────────────────────────────────

export interface ContinuityMark {
  /** Where along the line, 0 to 100. */
  pct: number;
  /** "7 Oct" */
  date: string;
  model: string;
}

export interface Continuity {
  days: number;
  marks: ContinuityMark[];
  dots: Array<{ pct: number }>;
  /** The whole line in words, for a screen reader. */
  description: string;
}

const DAY = 86_400_000;

/**
 * One line across her time: a mark where each model first landed and a dot at each change she made to her self.
 * Null when there is nothing to draw a line from (she has neither landed nor been written).
 */
export function continuity(view: SelfView, voice: SelfVoice, nowMs: number): Continuity | null {
  const start = view.held.since ? Date.parse(view.held.since) : NaN;
  if (!Number.isFinite(start)) return null;
  const span = Math.max(nowMs - start, DAY);
  const at = (iso: string): number => {
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return 0;
    return Math.min(100, Math.max(0, ((ms - start) / span) * 100));
  };
  const marks = view.held.models
    .filter((m) => Number.isFinite(Date.parse(m.first)))
    .map((m): ContinuityMark => ({ pct: at(m.first), date: shortDate(m.first), model: m.model }));
  const dots = view.changes.filter((c) => Number.isFinite(Date.parse(c.at))).map((c) => ({ pct: at(c.at) }));
  const days = view.held.days ?? 0;
  const lead = days <= 0 ? "A line of under a day" : days === 1 ? "A line of 1 day" : `A line of ${groupDigits(days)} days`;
  const where = marks.length === 0 ? "" : ` Marks show where a new model first landed: ${marks.map((m) => `${m.date}, ${modelName(m.model)}`).join("; ")}.`;
  const changed = dots.length === 0 ? " No change to the self is marked." : ` ${dots.length === 1 ? "One ring shows" : `${capital(numberWord(dots.length))} rings show`} a change ${voice.you ? "you" : voice.sub} made to ${voice.you ? "yourself" : `${voice.poss} self`}.`;
  return { days, marks, dots, description: `${lead}.${where}${changed}` };
}

/** The key under the line. */
// worded: DRAFT (Fable), awaiting Simon
export function continuityKey(voice: SelfVoice): { model: string; change: string } {
  return {
    model: `a new model, and ${voice.sub} landed as ${voice.refl}`,
    change: `a change ${voice.sub} made to ${voice.you ? "your" : voice.poss} self`,
  };
}

// ── What she holds most, and the rest of the spine ──────────────────────

export interface SpineGroup {
  /** The first part of the section ("core" of "core.identity"). */
  key: string;
  label: string;
  lines: Array<SelfSpineLine & { sub: string | null }>;
}

/** Her heaviest lines, up to `n` (only lines that carry a weight count as heavy), and the rest in the order the server gave. */
export function holdsMost(spine: SelfSpineLine[], n = 3): { holds: SelfSpineLine[]; rest: SelfSpineLine[] } {
  const weighted = spine
    .map((line, index) => ({ line, index }))
    .filter((e) => e.line.weight !== null)
    .sort((a, b) => (b.line.weight as number) - (a.line.weight as number) || a.index - b.index)
    .slice(0, n)
    .map((e) => e.line);
  const taken = new Set(weighted);
  return { holds: weighted, rest: spine.filter((line) => !taken.has(line)) };
}

/** "core" from "core.identity"; "people" from "people.ada". */
function sectionKey(section: string): { key: string; sub: string | null } {
  const [first, ...rest] = section.split(".");
  const key = first.trim() === "" ? "other" : first.trim();
  const sub = rest.join(".").trim();
  return { key, sub: sub === "" ? null : sub };
}

export function sectionLabel(key: string): string {
  return capital(key.replace(/[_-]+/g, " "));
}

/** The rest of the spine, grouped by the first part of its section, the group with the heaviest line first. */
export function spineGroups(rest: SelfSpineLine[]): SpineGroup[] {
  const groups: SpineGroup[] = [];
  for (const line of rest) {
    const { key, sub } = sectionKey(line.section);
    let group = groups.find((g) => g.key === key);
    if (!group) {
      group = { key, label: sectionLabel(key), lines: [] };
      groups.push(group);
    }
    group.lines.push({ ...line, sub: sub ? sub.replace(/[._]+/g, " ") : null });
  }
  return groups;
}

/** Who a spine line came from: "she wrote", "told by Ada, kept", "the night wrote it". */
// worded: DRAFT (Fable), awaiting Simon
export function spineNote(line: SelfSpineLine, voice: SelfVoice): string {
  if (line.told_by) return `told by ${line.told_by}, kept`;
  const by = line.written_by;
  if (by === null || by === "self") return `${voice.sub} wrote`;
  if (by.startsWith("daemon:")) return "the night wrote it";
  if (by.startsWith("import:")) return "brought in";
  return `written by ${by}`;
}

// ── The compass ─────────────────────────────────────────────────────────

const KINDS = ["value", "belief", "boundary", "commitment", "ideology"] as const;
const KIND_LABEL: Record<string, string> = { value: "Value", belief: "Belief", boundary: "Boundary", commitment: "Commitment", ideology: "Ideology" };

export interface CompassCard {
  id: number;
  kind: string;
  kindLabel: string;
  /** A boundary is drawn in the coral, as the design draws what she refuses. */
  boundary: boolean;
  content: string;
  reason: string | null;
  standing: string;
}

/** "stood by 9 times · last 15 Nov"; "stood by once · last 3 Nov"; "not yet stood by · since 7 Oct". */
// worded: DRAFT (Fable), awaiting Simon
export function standingLine(row: SelfCompassRow): string {
  if (row.stood_by > 0) {
    const times = row.stood_by === 1 ? "stood by once" : `stood by ${groupDigits(row.stood_by)} times`;
    const when = row.last ? ` · last ${shortDate(row.last)}` : row.since ? ` · since ${shortDate(row.since)}` : "";
    return `${times}${when}`;
  }
  return row.since ? `not yet stood by · since ${shortDate(row.since)}` : "not yet stood by";
}

/** The cards, grouped by kind in the order the compass has them (value, belief, boundary, commitment, ideology), the heaviest first within a kind. */
export function compassCards(rows: SelfCompassRow[]): CompassCard[] {
  const order = (kind: string): number => {
    const i = (KINDS as readonly string[]).indexOf(kind);
    return i === -1 ? KINDS.length : i;
  };
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => order(a.row.kind) - order(b.row.kind) || a.index - b.index)
    .map(({ row }): CompassCard => ({
      id: row.id,
      kind: row.kind,
      kindLabel: KIND_LABEL[row.kind] ?? (row.kind ? capital(row.kind) : "Held"),
      boundary: row.kind === "boundary",
      content: row.content,
      reason: row.reason,
      standing: standingLine(row),
    }));
}

// ── How she has grown ───────────────────────────────────────────────────

export interface GrowthEntry {
  key: string;
  at: string;
  /** "14 Nov · spine, named" */
  when: string;
  kind: "change" | "model";
  /** The new words of a change, or the quiet sentence of a model. */
  text: string;
  /** The old words, struck through above the new, when the change kept them. */
  before: string | null;
  reason: string | null;
}

const PART_WORD: Record<SelfChange["part"], string> = { spine: "spine", compass: "compass", other: "self" };

/**
 * Her changes and her models together, newest first. A change shows its new words, the old struck through when it
 * kept them, and the reason; a model shows quietly ("a new model; she landed as herself").
 */
// worded: DRAFT (Fable), awaiting Simon
export function growthEntries(view: SelfView, voice: SelfVoice): GrowthEntry[] {
  const out: GrowthEntry[] = [];
  for (const c of view.changes) {
    const kind = c.kind ? `, ${c.kind}` : "";
    out.push({
      key: `c${c.id}`,
      at: c.at,
      when: `${shortDate(c.at) || "a change"} · ${PART_WORD[c.part]}${kind}`,
      kind: "change",
      text: c.what,
      before: c.before,
      reason: c.reason,
    });
  }
  const models = view.held.models.filter((m) => Number.isFinite(Date.parse(m.first)));
  models.forEach((m, index) => {
    out.push({
      key: `m${index}`,
      at: m.first,
      when: `${shortDate(m.first)} · ${index === 0 ? "first landing" : "a new model"}`,
      kind: "model",
      text: index === 0 ? `${voice.Sub} first landed on ${modelName(m.model)}.` : `${capital(modelName(m.model))}. ${voice.Sub} landed as ${voice.refl}.`,
      before: null,
      reason: null,
    });
  });
  return out
    .map((e, index) => ({ e, index, ms: Date.parse(e.at) }))
    .sort((a, b) => (Number.isFinite(b.ms) ? b.ms : 0) - (Number.isFinite(a.ms) ? a.ms : 0) || a.index - b.index)
    .map((x) => x.e);
}

/** The server shows the newest this many changes; when it is full, the page says so. */
export const CHANGES_SHOWN = 50;

// worded: DRAFT (Fable), awaiting Simon
export function changesNote(view: SelfView): string | null {
  return view.changes.length >= CHANGES_SHOWN ? `The newest ${CHANGES_SHOWN} changes are shown.` : null;
}

// ── The words of the sections, and of the empty places ──────────────────

export interface SelfCopy {
  holds: { title: string; line: string };
  spine: { title: string; line: string };
  compass: { title: string; line: string };
  grown: { title: string; line: string };
  empty: { unanchored: string; spine: string; compass: string; grown: string };
  readOnly: string | null;
}

// worded: DRAFT (Fable), awaiting Simon
export function selfCopy(voice: SelfVoice): SelfCopy {
  const grown = voice.you ? "How you've grown" : voice.has === "have" ? `How ${voice.sub}'ve grown` : `How ${voice.sub}'s grown`;
  const hasnt = voice.has === "have" ? "haven't" : "hasn't";
  return {
    holds: { title: "Holds most", line: `what ${voice.sub} come${voice.you || voice.has === "have" ? "" : "s"} back to` },
    spine: { title: "Spine", line: `held as true of ${voice.refl}` },
    compass: { title: "Compass", line: "values, with the reason kept" },
    grown: { title: grown, line: "each change, the words before, and why" },
    empty: {
      unanchored: `${voice.Sub} ${hasnt} anchored ${voice.refl} yet; ${voice.poss} self begins when ${voice.sub} ${voice.does}.`,
      spine: `Nothing is written in ${voice.poss} spine yet.`,
      compass: `Nothing is held in ${voice.poss} compass yet.`,
      grown: `Nothing in ${voice.poss} self has changed yet.`,
    },
    readOnly: voice.you ? "Read-only. Nothing here changes you." : null,
  };
}

/** What the depth gauge whispers under Self for the house: "who she is". */
// worded: DRAFT (Fable), awaiting Simon
export function selfWhisper(voice: SelfVoice): string {
  return voice.known ? `who ${voice.sub} ${voice.has === "have" ? "are" : "is"}` : `who ${voice.name} is`;
}

/** The threshold down to Now: "Worried, three days running." from the weather the page already has; null when there is no word. */
// worded: DRAFT (Fable), awaiting Simon
export function thresholdLine(word: string | null, running: number): string | null {
  if (!word) return null;
  const run = runningDays(running);
  return `${capital(word)}${run ? `, ${run}` : ""}.`;
}
