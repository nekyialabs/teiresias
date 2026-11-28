/**
 * Text + ID helpers shared across regions, daemon, and legacy tools.
 */

/**
 * Clean an emotion word for storage: NFC, then keep letters and marks of any script,
 * digits, emoji, whitespace and , . - (review 2026-09-29 item 12b). It used to
 * decompose (NFKD) and keep only ASCII, so '思念', 'тоска' or an emoji became
 * null and 'café' became 'cafe'. Accents are now kept; the lexicon lookup
 * folds them when an accented word has no entry of its own
 * (daemon/affect.ts lookupWithSource), so 'naïve' still reads as 'naive'.
 * Returns null on empty/null input, or when nothing is left.
 */
const NOT_KEPT = /[^\p{L}\p{M}\p{N}\p{Extended_Pictographic}\p{Emoji_Modifier}\u{200D}\s,.\-]/gu;

export function cleanFeelingText(text: string | null | undefined): string | null {
  if (!text) return null;
  return text.normalize("NFC").replace(NOT_KEPT, "").trim() || null;
}

/** An accent-folded form: 'émerveillé' -> 'emerveille'. For matching only, never stored. */
export function foldAccents(text: string): string {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").normalize("NFC");
}

/**
 * Lowercased, trimmed, inner whitespace collapsed: the form mind_lexicon
 * stores. lookup, the proposal scan, tend accept and weather_word all use it,
 * so a word stored by one path is found and removable by the others. Not a
 * string gives "".
 */
export function lexiconKey(raw: unknown): string {
  return typeof raw === "string" ? raw.normalize("NFC").trim().toLowerCase().replace(/\s+/g, " ") : "";
}

/**
 * Lower-case a-z and 0-9 words only, one space between: what two texts are
 * compared by when punctuation, case and quote shape should not matter (the
 * commitment dedupe, the identity hunt's word overlap). Every other
 * character, quotes included, is a break between words.
 */
export function plainWords(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

/**
 * Generate a unique ID with a human-readable prefix.
 * Format: `${prefix}-YYYYMMDDHHMMSS-xxxx` where xxxx is base36 random.
 */
export function generateId(prefix: string): string {
  const now = new Date();
  const timestamp = now.toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
  const random = Math.random().toString(36).slice(2, 6);
  return `${prefix}-${timestamp}-${random}`;
}

export function oneLine(text: unknown, max: number): string {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max)}...` : s;
}

/** A few words of a row, on one line. */
export function snippet(v: unknown, max = 60): string {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------
export const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-10-25" as "25 Oct". Anything else is returned as it came. */
export function dMon(day: string | null | undefined): string {
  const m = day ? DAY.exec(String(day).slice(0, 10)) : null;
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]}` : String(day ?? "");
}

/** An organ's read, made for every grown organ: <organ>_list. */
export const listToolName = (organ: string): string => `${organ}_list`;

/** A memory on one line, whole: its white space is one space, none of its words cut. */
export const squashSpaces = (words: string): string => words.replace(/\s+/g, " ").trim();

// worded: Simon, 26 Oct 2026
/** What a display helper writes for a date that is not one (a bad timestamp in a row). It stands in mid-sentence ("since a date I can't read"). */
export const UNKNOWN_DATE = "a date I can't read";
