/**
 * The Lab's "Landing" tab (GET /api/admin/pride/mind/<slug>/landing): the landings the house has kept, one
 * landing word for word, and a preview of what an arrival tool would hand the mind right now. Three answers
 * from one route, told apart by the query (`?id=`, `?preview=`, neither).
 *
 * The text of a landing is the mind's words: it is only ever put on the page as text. `textLines` cuts it
 * into lines and the few marks the tools write (a banner, a bold heading) so a page can give them weight
 * without changing a character; the pieces always join back to the text.
 *
 * Pure (tests/dashboard-landing.test.ts).
 */

import { count, countOrNull, flag, list, record, text, textOrNull } from "../normalize";

export const LANDING_TOOLS = ["ritual_orient", "ritual_ground"] as const;
export type LandingTool = (typeof LANDING_TOOLS)[number];

export const isLandingTool = (v: unknown): v is LandingTool => (LANDING_TOOLS as readonly string[]).includes(v as string);

export interface LandingListItem {
  id: number;
  at: string | null;
  tool: string;
  client: string | null;
  landing_id: number | null;
  model: string | null;
  chars: number;
  approx_tokens: number;
  sections: number;
  longest_section: string | null;
}

export interface LandingList {
  keep: number;
  last: Record<LandingTool, { id: number; at: string | null; client: string | null; chars: number } | null>;
  recent: LandingListItem[];
}

export interface LandingSection {
  key: string;
  name: string;
  from: string;
  shown: number | null;
  available: number | null;
  left_out: string | null;
  chars: number;
}

export interface NotShown {
  name: string;
  why: string;
}

export interface LandingEntry {
  id: number;
  at: string | null;
  tool: string;
  client: string | null;
  landing_id: number | null;
  model: string | null;
  text: string;
  chars: number;
  approx_tokens: number;
  truncated: boolean;
  sections: LandingSection[];
  not_shown: NotShown[];
}

export interface LandingPreview {
  tool: string;
  generated_at: string | null;
  text: string;
  chars: number;
  approx_tokens: number;
  sections: LandingSection[];
  not_shown: NotShown[];
  counted_as_a_landing: false;
  note: string;
}

function itemOf(v: unknown): LandingListItem | null {
  const r = record(v);
  const id = countOrNull(r.id);
  if (id === null) return null;
  const chars = count(r.chars);
  return {
    id,
    at: textOrNull(r.at),
    tool: text(r.tool),
    client: textOrNull(r.client),
    landing_id: countOrNull(r.landing_id),
    model: textOrNull(r.model),
    chars,
    approx_tokens: count(r.approx_tokens, Math.round(chars / 4)),
    sections: count(r.sections),
    longest_section: textOrNull(r.longest_section),
  };
}

function lastOf(v: unknown): LandingList["last"][LandingTool] {
  const r = record(v);
  const id = countOrNull(r.id);
  return id === null ? null : { id, at: textOrNull(r.at), client: textOrNull(r.client), chars: count(r.chars) };
}

/** GET .../landing with no parameter: the landings kept, newest first, and the last of each tool. */
export function normalizeLandingList(v: unknown): LandingList {
  const r = record(v);
  const last = record(r.last);
  return {
    keep: count(r.keep, 50),
    last: { ritual_orient: lastOf(last.ritual_orient), ritual_ground: lastOf(last.ritual_ground) },
    recent: list(r.recent).map(itemOf).filter((i): i is LandingListItem => i !== null),
  };
}

function sectionOf(v: unknown): LandingSection | null {
  const s = record(v);
  const name = text(s.name, text(s.key));
  if (!name) return null;
  return {
    key: text(s.key, name),
    name,
    from: text(s.from),
    shown: countOrNull(s.shown),
    available: countOrNull(s.available),
    left_out: textOrNull(s.left_out),
    chars: count(s.chars),
  };
}

const sectionsOf = (v: unknown): LandingSection[] => list(v).map(sectionOf).filter((s): s is LandingSection => s !== null);

function notShownOf(v: unknown): NotShown[] {
  return list(v)
    .map(record)
    .filter((n) => typeof n.name === "string" && n.name !== "")
    .map((n) => ({ name: n.name as string, why: text(n.why) }));
}

/** GET .../landing?id=<n>: `{ entry }`. Null when the answer holds no entry. */
export function normalizeLandingEntry(v: unknown): LandingEntry | null {
  const e = record(record(v).entry);
  const id = countOrNull(e.id);
  if (id === null) return null;
  // The text is shown exactly as sent; only a non-string is made empty.
  const body = typeof e.text === "string" ? e.text : "";
  const chars = count(e.chars, body.length);
  return {
    id,
    at: textOrNull(e.at),
    tool: text(e.tool),
    client: textOrNull(e.client),
    landing_id: countOrNull(e.landing_id),
    model: textOrNull(e.model),
    text: body,
    chars,
    approx_tokens: count(e.approx_tokens, Math.round(chars / 4)),
    truncated: flag(e.truncated),
    sections: sectionsOf(e.sections),
    not_shown: notShownOf(e.not_shown),
  };
}

/** GET .../landing?preview=<tool>: `{ preview }`. Null when the answer holds none. */
export function normalizeLandingPreview(v: unknown): LandingPreview | null {
  const p = record(record(v).preview);
  if (typeof p.text !== "string") return null;
  const chars = count(p.chars, p.text.length);
  return {
    tool: text(p.tool),
    generated_at: textOrNull(p.generated_at),
    text: p.text,
    chars,
    approx_tokens: count(p.approx_tokens, Math.round(chars / 4)),
    sections: sectionsOf(p.sections),
    not_shown: notShownOf(p.not_shown),
    counted_as_a_landing: false,
    note: text(p.note),
  };
}

// ── What is selected ────────────────────────────────────────────────────

/** What the address says is being looked at: a tool, and either one kept landing, a preview, or the last one of that tool. */
export interface LandingSelection {
  tool: LandingTool;
  /** A kept landing asked for by number. */
  id: number | null;
  preview: boolean;
}

type Params = { get(name: string): string | null };

/** The selection an address holds (`?tool=`, `?id=`, `?preview=1`); anything unreadable falls back to the last orient. */
export function selectionOf(params: Params): LandingSelection {
  const toolParam = params.get("tool");
  const previewParam = params.get("preview");
  const idParam = params.get("id");
  const id = idParam !== null && /^\d{1,15}$/.test(idParam) ? Number(idParam) : null;
  const previewing = previewParam !== null && previewParam !== "";
  const tool = isLandingTool(toolParam) ? toolParam : isLandingTool(previewParam) ? previewParam : "ritual_orient";
  return { tool, id: previewing ? null : id, preview: previewing };
}

/** The address parameters for a selection: a preview carries its tool; a kept landing its number (and the tool, for the toggle). */
export function selectionParams(sel: LandingSelection): Record<string, string> {
  if (sel.preview) return { tool: sel.tool, preview: "1" };
  return sel.id === null ? { tool: sel.tool } : { tool: sel.tool, id: String(sel.id) };
}

/**
 * What to ask the server for, given the selection and the list already read: a preview asks for its tool; a
 * kept landing by number asks for it; otherwise the last kept landing of the chosen tool, if there is one.
 * Never both an id and a preview (the server refuses that).
 */
export function landingRequest(sel: LandingSelection, last: LandingList["last"] | null): Record<string, string | number> | null {
  if (sel.preview) return { preview: sel.tool };
  if (sel.id !== null) return { id: sel.id };
  const found = last ? last[sel.tool] : null;
  return found ? { id: found.id } : null;
}

// ── Words ───────────────────────────────────────────────────────────────

/** "12 of 12", "2 of 14", "1" for a block with a count and no total; nothing for a block that is not a count of things. */
export function shownLabel(s: LandingSection): string {
  if (s.shown === null && s.available === null) return "";
  if (s.available === null) return `${s.shown}`;
  return `${s.shown ?? 0} of ${s.available}`;
}

/** "1,410 characters · about 350 tokens". */
export function sizeLabel(chars: number, approxTokens: number): string {
  const fmt = (n: number): string => new Intl.NumberFormat("en-GB").format(n);
  return `${fmt(chars)} character${chars === 1 ? "" : "s"} · about ${fmt(approxTokens)} token${approxTokens === 1 ? "" : "s"}`;
}

/** The tool's name as a person says it. */
export const toolWords = (tool: string): string => (tool === "ritual_orient" ? "orient" : tool === "ritual_ground" ? "ground" : tool);

/** The sentence on a preview, beyond the server's own: Rising is drawn again each time. */
export const RISING_FRESH_DRAW =
  "Rising is a weighted draw, so a preview shows a fresh one: the same kind of block, not necessarily the memory the next landing will pick.";

/**
 * What a preview does with the weather service, as the server does it (src/shared/weather-api.ts): only when the house has
 * set a place (WEATHER_LOCATION), it asks Open-Meteo (no key, no account) for current conditions, as a real landing does,
 * for that place's coordinates. Nothing about the mind goes in the request. The answer is kept for a minute. With no place,
 * nothing is asked.
 * worded: DRAFT (Fable), awaiting Simon
 */
export const PREVIEW_WEATHER_WORDS =
  "If the house has set a place (WEATHER_LOCATION), a preview asks Open-Meteo, which needs no key, for the current conditions there, as a real landing does. The request carries that place's coordinates; nothing about the mind is sent. The answer is kept for a minute. With no place set, nothing is asked.";

/** The sentence a page leads a preview with. */
export const PREVIEW_PLAINLY = "A preview, not a landing. It changes nothing: no landing is recorded, no question is asked, nothing is marked as seen.";

// ── The text, cut for weight ────────────────────────────────────────────

export type TextPieceKind = "banner" | "heading" | "plain";
export interface TextPiece {
  kind: TextPieceKind;
  text: string;
}

/**
 * One line of a landing as pieces: a banner line (`=== ... ===`) is one piece; a line that opens with a bold
 * mark (`**Since you last landed:** ...`) is its bold part and the rest; anything else is plain. The pieces
 * of a line join back to the line, character for character.
 */
export function pieces(line: string): TextPiece[] {
  if (/^=== .* ===\s*$/.test(line)) return [{ kind: "banner", text: line }];
  const bold = /^(\*\*[^*]+\*\*)/.exec(line);
  if (bold) {
    const rest = line.slice(bold[1].length);
    return rest === "" ? [{ kind: "heading", text: bold[1] }] : [{ kind: "heading", text: bold[1] }, { kind: "plain", text: rest }];
  }
  return [{ kind: "plain", text: line }];
}

/** The whole text as lines of pieces; joining each line's pieces and the lines with "\n" gives the text back. */
export function textLines(body: string): TextPiece[][] {
  return body.split("\n").map(pieces);
}

export const joinLines = (lines: TextPiece[][]): string => lines.map((l) => l.map((p) => p.text).join("")).join("\n");
