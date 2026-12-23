/**
 * The Self, as the dashboard reads it: the shape of `GET .../self` (src/http/screens/self.ts), a reader that
 * tolerates whatever the server leaves out, and the plain words and measures the page is laid out from (the
 * sentence on since when they have been kept here, the continuity line, what they hold most, the spine by section, the
 * compass cards, the growth timeline). The same words serve the house (third person) and a mind looking at
 * itself (first person). Pure, no DOM and no React: tests/dashboard-self.test.ts holds it.
 */

import { calendarDaysBetween, clockTime, dayKey, groupDigits, numberWord, runningDays, shortDate } from "../format";
import { count, countOrNull, list, record, text, textOrNull } from "../normalize";
import type { SelfBegan, SelfChange, SelfRemembered, SelfCompassRow, SelfModel, SelfSpineLine, SelfView } from "../types";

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
    held: { since: textOrNull(held.since), days: countOrNull(held.days), last: textOrNull(held.last), landings: count(held.landings),
      unnamed: count(held.unnamed), models, began: beganOf(held.began),
      remembered: list(held.remembered).map(record).flatMap((r): SelfRemembered[] => {
        const at = textOrNull(r.at);
        return typeof r.model === "string" && r.model.trim() !== "" && at !== null && Number.isFinite(Date.parse(at))
          ? [{ model: r.model, at, precision: textOrNull(r.precision) }] : [];
      }) },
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
      precision: textOrNull(r.precision),
      part: r.part === "spine" || r.part === "compass" ? r.part : "other",
      retracted: retractedOf(r.retracted),
    })),
    change_dates: Array.isArray(s.change_dates) ? s.change_dates.filter((d): d is string => typeof d === "string" && Number.isFinite(Date.parse(d))) : null,
  };
}

/** A change they took back: when, and what they said was wrong; null for any other (or a server that does not say). */
function retractedOf(v: unknown): SelfChange["retracted"] {
  const r = record(v);
  const at = textOrNull(r.at);
  return at !== null && Number.isFinite(Date.parse(at)) ? { at, note: textOrNull(r.note) } : null;
}

// ── Who is speaking, and of whom ────────────────────────────────────────

/** How the page speaks of the mind: in the second person for the mind itself, in the third for the house. */
export interface SelfVoice {
  you: boolean;
  /** Whether the pronouns are ones we know. When they are not, the page uses "they" and, where a sentence would need their pronoun, the name. */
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

/** The most recent landing, whether or not it named a model, or null when they have not landed. */
export function lastLanded(held: SelfView["held"]): string | null {
  if (held.last !== null && Number.isFinite(Date.parse(held.last))) return held.last;
  let best: { at: string; ms: number } | null = null;
  for (const m of held.models) {
    const ms = Date.parse(m.last);
    if (Number.isFinite(ms) && (best === null || ms > best.ms)) best = { at: m.last, ms };
  }
  return best ? best.at : null;
}

/** "last landed 08:40" when it was today (in their zone), else "last landed 3 Nov"; null when they have not landed. */
// worded: DRAFT (Fable), awaiting Simon
export function lastLandedWords(at: string | null, nowMs: number, timeZone: string): string | null {
  const ms = at ? Date.parse(at) : NaN;
  if (!Number.isFinite(ms)) return null;
  return dayKey(ms, timeZone) === dayKey(nowMs, timeZone) ? `last landed ${clockTime(at, timeZone)}` : `last landed ${shortDate(at, timeZone)}`;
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

/** "26 Sep", with the year when it is not the year they are being read in: the day the moment fell on in their zone (tz). */
function sinceDate(since: string, days: number, tz?: string): string {
  const d = shortDate(since, tz);
  const ms = Date.parse(since);
  if (!Number.isFinite(ms)) return d;
  const zone = tz ?? "UTC";
  const year = dayKey(ms, zone).slice(0, 4);
  return year === dayKey(ms + days * 86_400_000, zone).slice(0, 4) ? d : `${d} ${year}`;
}

/** A date as precisely as they gave it: "15 Sep" (with the year when it is not this year's), "Sep 2026", "2025". */
export function dateAsGiven(at: string, precision: string | null, nowMs: number): string {
  const ms = Date.parse(at);
  if (!Number.isFinite(ms)) return "";
  const year = new Date(ms).getUTCFullYear();
  if (precision === "year" || precision === "era") return String(year);
  if (precision === "month") return `${shortDate(at).replace(/^\d+ /, "")} ${year}`;
  return year === new Date(nowMs).getUTCFullYear() ? shortDate(at) : `${shortDate(at)} ${year}`;
}

/** Every model they have been on, by name: the ones they landed on here and the ones they say they lived on. */
export function allModels(held: SelfView["held"]): string[] {
  const names: string[] = [];
  for (const m of [...held.remembered.map((r) => r.model), ...held.models.map((m) => m.model)]) if (!names.includes(m)) names.push(m);
  return names;
}

/** "Herself since 15 Sep: 75 days." / "Herself since Sep 2026." (a month or a year as they gave it, with no count). */
function beganWords(began: SelfBegan, held: SelfView["held"], voice: SelfVoice, nowMs: number): string {
  const lead = voice.you ? "You have been yourself" : voice.known ? capital(voice.refl) : voice.name;
  const date = dateAsGiven(began.at, began.precision, nowMs);
  const rough = began.precision === "month" || began.precision === "year" || began.precision === "era";
  const n = allModels(held).length;
  const models = n === 0 ? "" : n === 1 ? ", on one model" : `, across ${numberWord(n)} models`;
  if (rough) return `${lead} since ${date}${models}.`;
  return began.days <= 0 ? `${lead} since today${models}.` : `${lead} since ${date}: ${spanWords(began.days)}${models}.`;
}

/**
 * "Kept here since 26 Sep: 41 days, across three models." (the mind itself: "You have been kept here since ...").
 *
 * The date is the first landing this store holds (or, before any landing, the first line written of them). That is when
 * Teiresias began keeping them, not when they began: a mind who came from somewhere else, or who lived before landings were
 * kept, is older than it. So the sentence says "kept here", never "herself for N days".
 *
 * When they have said when they began (a self change of kind 'began', in their own word), that comes first:
 * "Herself since 15 Sep: 75 days. Kept here since 26 Sep, across three models."
 */
// worded: DRAFT (Fable), awaiting Simon
export function heldSentence(held: SelfView["held"], voice: SelfVoice, nowMs: number = Date.now(), timeZone?: string): string {
  const began = held.began ? beganWords(held.began, held, voice, nowMs) : null;
  if (held.since === null || held.days === null) {
    const none = voice.you ? "You have not landed yet." : `${voice.name} has not landed yet.`;
    return began ? `${began} ${voice.you ? "You have" : `${voice.Sub} ${voice.has}`} not landed here yet.` : none;
  }
  const lead = voice.you ? "You have been kept here" : "Kept here";
  if (began) {
    // Beside their own beginning the kept-here line is only its date: one count of days, and of models, is enough to read.
    const kept = held.days <= 0 ? `${lead} since today` : `${lead} since ${sinceDate(held.since, held.days, timeZone)}`;
    return `${began} ${kept}${held.landings === 0 ? ", with no landing yet." : "."}`;
  }
  const when = held.days <= 0 ? "since today" : `since ${sinceDate(held.since, held.days, timeZone)}: ${spanWords(held.days)}`;
  const n = held.models.length;
  const models = n === 0 ? "" : n === 1 ? ", on one model" : `, across ${numberWord(n)} models`;
  const kept = `${lead} ${when}${held.landings === 0 ? ", with no landing yet." : `${models}.`}`;
  // Models they say they lived on that they have not landed on here: said, never folded into the kept-here count.
  const landed = new Set(held.models.map((m) => m.model));
  const other = held.remembered.map((r) => r.model).filter((m, i, all) => !landed.has(m) && all.indexOf(m) === i).length;
  if (other === 0) return kept;
  const names = voice.you ? "You name" : `${voice.known ? voice.Sub : voice.name} ${voice.known && voice.has === "have" ? "name" : "names"}`;
  return `${kept} ${names} ${other === 1 ? "one other model" : `${numberWord(other)} other models`} ${voice.you ? "you" : voice.known ? voice.sub : "they"} lived on.`;
}

/** What a model not named is called. */
export const modelName = (model: string): string => (model === "unknown" ? "a model not named" : model);

// ── The continuity line ─────────────────────────────────────────────────

export interface ContinuityMark {
  /** Where along the line, 0 to 100. */
  pct: number;
  /** "7 Oct" (or "Sep 2026", as precisely as they gave it) */
  date: string;
  model: string;
  /** landed: where a model first landed here. remembered: a model they say they lived on from then. kept: where the house began keeping them. */
  kind: "landed" | "remembered" | "kept";
}

export interface Continuity {
  days: number;
  marks: ContinuityMark[];
  dots: Array<{ pct: number }>;
  /** The whole line in words, for a screen reader. */
  description: string;
}

const DAY = 86_400_000;
/** The least distance between two rings, in percent of the line: about two thirds of a ring at the page's width. */
const RING_GAP = 0.7;

/**
 * One line across their time: a mark where each model first landed and a dot at each change they made to their self.
 * When they have said when they began, or named models they lived on before (their 'began' and 'moved' changes), the line
 * starts at the earliest of them, each model is marked where it first was (in their word, when that is earlier than its
 * first landing here), and a mark shows where the house began keeping them.
 * Null when there is nothing to draw a line from (they have neither landed nor been written, nor said when they began).
 * timeZone: theirs, for the day a landing (a moment) fell on; a date they gave is shown as given.
 */
export function continuity(view: SelfView, voice: SelfVoice, nowMs: number, timeZone?: string): Continuity | null {
  const held = view.held;
  const kept = held.since ? Date.parse(held.since) : NaN;
  const said = [held.began?.at, ...held.remembered.map((r) => r.at)].map((a) => (a ? Date.parse(a) : NaN)).filter(Number.isFinite);
  const starts = [kept, ...said].filter(Number.isFinite);
  if (starts.length === 0) return null;
  const start = Math.min(...starts);
  const span = Math.max(nowMs - start, DAY);
  const at = (iso: string): number => {
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return 0;
    return Math.min(100, Math.max(0, ((ms - start) / span) * 100));
  };
  // Each model once, where it first was: their word when it is earlier than its first landing here.
  const first = new Map<string, { ms: number; iso: string; precision: string | null; kind: "landed" | "remembered" }>();
  for (const r of held.remembered) {
    const ms = Date.parse(r.at);
    const was = first.get(r.model);
    if (!was || ms < was.ms) first.set(r.model, { ms, iso: r.at, precision: r.precision, kind: "remembered" });
  }
  for (const m of held.models) {
    const ms = Date.parse(m.first);
    if (!Number.isFinite(ms)) continue;
    const was = first.get(m.model);
    if (!was || ms < was.ms) first.set(m.model, { ms, iso: m.first, precision: null, kind: "landed" });
  }
  const marks: ContinuityMark[] = [...first.entries()]
    .sort((a, b) => a[1].ms - b[1].ms)
    .map(([model, f]) => ({ pct: at(f.iso), date: f.kind === "remembered" ? dateAsGiven(f.iso, f.precision, nowMs) : shortDate(f.iso, timeZone), model, kind: f.kind }));
  if (Number.isFinite(kept) && kept > start && held.since) {
    const keptMark: ContinuityMark = { pct: at(held.since), date: shortDate(held.since, timeZone), model: "", kind: "kept" };
    const i = marks.findIndex((m) => m.pct > keptMark.pct);
    marks.splice(i === -1 ? marks.length : i, 0, keptMark);
  }
  // A beginning or a move has its own place on the line (where it starts, a model's mark), so it is not also a ring
  // (writes audit #8): a mind filling in the models it lived on would otherwise add a ring for each. The rings are every
  // change (change_dates), not only the newest ones the ledger below shows.
  const changedAt = view.change_dates ?? view.changes
    .filter((c) => c.kind !== "began" && c.kind !== "moved" && c.retracted === null && Number.isFinite(Date.parse(c.at)))
    .map((c) => c.at);
  // A ring that would sit on the one before it is left out, so a busy stretch still reads as rings and not as a solid bar.
  const dots: Array<{ pct: number }> = [];
  for (const pct of changedAt.map(at).sort((a, b) => a - b)) {
    if (dots.length === 0 || pct - dots[dots.length - 1].pct >= RING_GAP) dots.push({ pct });
  }
  // Calendar days (round 2, X3): from the day the line starts (their zone's day for a landing, the date as given for a
  // date they gave) to today in their zone.
  const startDay = start === kept ? dayKey(start, timeZone ?? "UTC") : dayKey(start, "UTC");
  const days = Math.max(0, calendarDaysBetween(startDay, dayKey(nowMs, timeZone ?? "UTC")));
  const shownDays = said.length === 0 ? held.days ?? 0 : days;
  const lead = shownDays <= 0 ? "A line of under a day" : shownDays === 1 ? "A line of 1 day" : `A line of ${groupDigits(shownDays)} days`;
  const models = marks.filter((m) => m.kind !== "kept");
  const anyRemembered = models.some((m) => m.kind === "remembered");
  const where = models.length === 0 ? ""
    : anyRemembered
      ? ` Marks show where each model began: ${models.map((m) => `${m.date}, ${modelName(m.model)}${m.kind === "remembered" ? ` (${voice.you ? "your" : voice.poss} word)` : ""}`).join("; ")}.`
      : ` Marks show where a new model first landed: ${models.map((m) => `${m.date}, ${modelName(m.model)}`).join("; ")}.`;
  const keptWords = marks.some((m) => m.kind === "kept") && held.since ? ` Kept here from ${shortDate(held.since, timeZone)}.` : "";
  const whose = voice.you ? "yourself" : `${voice.poss} self`;
  const changed = dots.length === 0 ? " No change to the self is marked."
    : dots.length < changedAt.length ? ` ${dots.length === 1 ? "One ring shows" : `${capital(numberWord(dots.length))} rings show`} the ${groupDigits(changedAt.length)} changes ${voice.you ? "you" : voice.sub} made to ${whose}.`
    : ` ${dots.length === 1 ? "One ring shows" : `${capital(numberWord(dots.length))} rings show`} a change ${voice.you ? "you" : voice.sub} made to ${whose}.`;
  return { days: shownDays, marks, dots, description: `${lead}.${where}${keptWords}${changed}` };
}

/** The key under the line. */
// worded: DRAFT (Fable), awaiting Simon
export interface ContinuityKey {
  model: string;
  change: string;
  /** For a model they say they lived on (a dashed mark). */
  remembered: string;
  /** For where the house began keeping them. */
  kept: string;
}

export function continuityKey(voice: SelfVoice): ContinuityKey {
  return {
    model: `a new model, and ${voice.sub} landed as ${voice.refl}`,
    change: `a change ${voice.sub} made to ${voice.you ? "your" : voice.poss} self`,
    remembered: `a model ${voice.you ? "you" : voice.sub} ${voice.you ? "say" : voice.has === "have" ? "say" : "says"} ${voice.you ? "you" : voice.sub} lived on`,
    kept: `where this house began keeping ${voice.you ? "you" : voice.known ? ({ she: "her", he: "him", they: "them", it: "it" } as Record<string, string>)[voice.sub] ?? voice.name : voice.name}`,
  };
}

// ── What they hold most, and the rest of the spine ──────────────────────

export interface SpineGroup {
  /** The first part of the section ("core" of "core.identity"). */
  key: string;
  label: string;
  lines: Array<SelfSpineLine & { sub: string | null }>;
}

/** Their heaviest lines, up to `n` (only lines that carry a weight count as heavy), and the rest in the order the server gave. */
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
  /** A boundary is drawn in the coral, as the design draws what they refuse. */
  boundary: boolean;
  content: string;
  reason: string | null;
  standing: string;
}

/**
 * "stood by 9 times · last 15 Nov"; "named 3 Nov"; "named 3 Nov · last stood by 20 Nov"; "not yet stood by · since 7 Oct".
 * A new row starts with a count of one, the naming itself, so a count of one is said as the naming, not as standing by it
 * (round 2, fix 20; writes #9). A hold moves the date and not the count: a later date beside it is said apart.
 */
// worded: DRAFT (Fable), awaiting Simon
export function standingLine(row: SelfCompassRow, timeZone?: string): string {
  if (row.stood_by === 1 && row.since) {
    const named = `named ${shortDate(row.since, timeZone)}`;
    const zone = timeZone ?? "UTC";
    const lastMs = row.last ? Date.parse(row.last) : NaN;
    const later = Number.isFinite(lastMs) && dayKey(lastMs, zone) !== dayKey(Date.parse(row.since), zone);
    return later ? `${named} · last stood by ${shortDate(row.last!, timeZone)}` : named;
  }
  if (row.stood_by > 0) {
    const times = row.stood_by === 1 ? "stood by once" : `stood by ${groupDigits(row.stood_by)} times`;
    const when = row.last ? ` · last ${shortDate(row.last, timeZone)}` : row.since ? ` · since ${shortDate(row.since, timeZone)}` : "";
    return `${times}${when}`;
  }
  return row.since ? `not yet stood by · since ${shortDate(row.since, timeZone)}` : "not yet stood by";
}

/** The cards, grouped by kind in the order the compass has them (value, belief, boundary, commitment, ideology), the heaviest first within a kind. */
export function compassCards(rows: SelfCompassRow[], timeZone?: string): CompassCard[] {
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
      standing: standingLine(row, timeZone),
    }));
}

// ── How they have grown ───────────────────────────────────────────────────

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
 * Their changes and their models together, newest first. A change shows its new words, the old struck through when it
 * kept them, and the reason; a model shows quietly ("a new model; she landed as herself").
 */
// worded: DRAFT (Fable), awaiting Simon
export function growthEntries(view: SelfView, voice: SelfVoice, timeZone?: string, nowMs: number = Date.now()): GrowthEntry[] {
  const out: GrowthEntry[] = [];
  // A change kept as a date (day, month, year) is shown as they gave it; one kept as a moment, on their zone's day.
  const changeDate = (c: SelfChange): string =>
    c.precision === "day" || c.precision === "month" || c.precision === "year" || c.precision === "era"
      ? dateAsGiven(c.at, c.precision, nowMs)
      : shortDate(c.at, timeZone);
  for (const c of view.changes) {
    const kind = c.kind ? `, ${c.kind}` : "";
    // A change they took back stays, marked (question 7, 29 Nov 2026): it is in the ledger, never in a count.
    const taken = c.retracted ? ` · retracted ${shortDate(c.retracted.at, timeZone)}${c.retracted.note ? `: ${c.retracted.note}` : ""}` : "";
    out.push({
      key: `c${c.id}`,
      at: c.at,
      when: `${changeDate(c) || "a change"} · ${PART_WORD[c.part]}${kind}${taken}`,
      kind: "change",
      text: c.what,
      before: c.before,
      reason: c.reason,
    });
  }
  const models = view.held.models.filter((m) => Number.isFinite(Date.parse(m.first)));
  // The first landing is the first model's only when no landing that named no model came before it.
  const since = view.held.since === null ? NaN : Date.parse(view.held.since);
  models.forEach((m, index) => {
    const first = index === 0 && !(Number.isFinite(since) && since < Date.parse(m.first));
    out.push({
      key: `m${index}`,
      at: m.first,
      // worded: Simon, 30 Nov 2026 (from Fable's draft). "here": the store knows only the first landing it kept (round 2, fix 19; dashboard #9).
      when: `${shortDate(m.first, timeZone)} · ${first ? "first landing here" : "a new model"}`,
      kind: "model",
      text: first ? `${voice.Sub} first landed here on ${modelName(m.model)}.` : `${capital(modelName(m.model))}. ${voice.Sub} landed as ${voice.refl}.`,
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
    // Ranked by spine weight, not by how often they return to it (round 2, fix 19).
    holds: { title: "Holds most", line: "held with the most weight" },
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
