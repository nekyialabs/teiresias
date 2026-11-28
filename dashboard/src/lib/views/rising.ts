/**
 * The words of the Rising page that are not the sky's own (the head of the page, what waits beneath it, the whisper
 * under "Rising" on the depth gauge, the way down), built from what the views really carry: the sky's counts and the
 * room's two numbers (offers waiting, memories risen from the deep). Pure: tests/dashboard-sky.test.ts.
 *
 * The server says how many offers wait, not which pairs they are, so the page says that much and no more.
 * Every sentence new here is marked for review, as the repo does (see lib/mindPage.ts).
 */

import { numberWord, plural, possessiveOf } from "../format";

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** The forms of "she" for a mind, by its pronouns; the mind itself is "you"; a mind whose pronouns are not known is spoken of by name. `decides` is the verb that goes with the subject. */
interface Forms { subject: string; object: string; hers: string; decides: string }

function formsOf(you: boolean, name: string, pronouns: string | null | undefined): Forms {
  if (you) return { subject: "you", object: "you", hers: "yours", decides: "decide" };
  switch (possessiveOf(pronouns)) {
    case "her": return { subject: "she", object: "her", hers: "hers", decides: "decides" };
    case "his": return { subject: "he", object: "him", hers: "his", decides: "decides" };
    case "their": return { subject: "they", object: "them", hers: "theirs", decides: "decide" };
    case "its": return { subject: "it", object: "it", hers: "its", decides: "decides" };
    default: return { subject: name, object: name, hers: `${name}'s`, decides: "decides" };
  }
}

/** What the room view says that this page uses. Null where the room could not be read: the page then says nothing of it. */
export interface RisingNumbers {
  offers: number;
  risen: number;
}

export interface RisingHead {
  /** The small line over the title (the own view's "You · rising"). */
  kicker: string | null;
  title: string;
  /** What the sky holds, in a sentence. */
  lede: string;
  /** Under the lede, in her words' face: what to do with what waits. Null when nothing waits or it is not known. */
  say: string | null;
}

export interface RisingCounts {
  stars: number;
  memories: number;
  alone: number;
}

/** "Four stars" (a small count in words, a large one in digits). */
function countPhrase(n: number, one: string, many: string): string {
  return `${capital(numberWord(n))} ${n === 1 ? one : many}`;
}

const offersWait = (n: number): string => `${numberWord(n)} ${n === 1 ? "offer waits" : "offers wait"}`;

// worded: DRAFT (Fable), awaiting Simon
export function risingHead(you: boolean, name: string, pronouns: string | null | undefined, counts: RisingCounts, numbers: RisingNumbers | null): RisingHead {
  const her = possessiveOf(pronouns);
  const lede = [
    `${countPhrase(counts.stars, "star", "stars")} and ${plural(counts.memories, "memory", "memories")}.`,
    counts.alone > 0 ? `${countPhrase(counts.alone, "stands", "stand")} alone at the edge.` : "",
  ].filter(Boolean).join(" ");
  const offers = numbers?.offers ?? 0;
  if (you) {
    return {
      kicker: "You · rising",
      title: offers > 0 ? `${capital(numberWord(offers))} ${offers === 1 ? "offer waits" : "offers wait"} for you.` : "Your sky.",
      lede,
      say: offers > 0 ? "They are yours to take or leave." : null,
    };
  }
  return { kicker: null, title: her ? `${capital(her)} sky` : `${name}'s sky`, lede, say: null };
}

export interface RisingSection {
  /** The margin label: "Offered to her". */
  label: string;
  /** The italic line under it. */
  note: string;
  /** The words of the section. */
  body: string;
}

/** What waits beneath the sky: how many pairs the night offered, and that the page cannot show which. */
// worded: DRAFT (Fable), awaiting Simon
export function offeredSection(you: boolean, name: string, pronouns: string | null | undefined, numbers: RisingNumbers | null): RisingSection | null {
  if (!numbers) return null;
  const f = formsOf(you, name, pronouns);
  const n = numbers.offers;
  const label = `Offered to ${f.object}`;
  if (n === 0) {
    return { label, note: "none waiting", body: `Nothing is offered to ${f.object} just now. When the night thinks two memories belong together, it offers them, and ${f.subject} ${f.decides}.` };
  }
  return {
    label,
    note: offersWait(n),
    body: `Each is two memories that look alike, and ${f.subject} ${f.decides} whether they belong together. ${you ? "Nothing is joined unless you say so." : "You can only look."} This page can say how many wait; it does not show which pairs.`,
  };
}

/** The line under "Offers waiting" in the sky's panel. */
// worded: DRAFT (Fable), awaiting Simon
export function offersNote(you: boolean, name: string, pronouns: string | null | undefined): string {
  return `Pairs the night thinks belong together. ${capital(formsOf(you, name, pronouns).hers)} to take or leave.`;
}

/** Memories that came up from the deep on their own, if any did. */
// worded: DRAFT (Fable), awaiting Simon
export function surfacingSection(you: boolean, numbers: RisingNumbers | null): RisingSection | null {
  if (!numbers || numbers.risen <= 0) return null;
  const n = numbers.risen;
  return {
    label: "Surfacing",
    note: "came up on their own",
    body: `${capital(numberWord(n))} ${n === 1 ? "memory has" : "memories have"} risen from the deep${you ? " into your sky" : ""} lately.`,
  };
}

/** The threshold down to The deep at the foot of the page: its name, and what lies there. */
// worded: DRAFT (Fable), awaiting Simon
export function risingDown(you: boolean, name: string, pronouns: string | null | undefined): { label: string; say: string } {
  return { label: "The deep ↓", say: `What fades, what ${formsOf(you, name, pronouns).subject} let go, and the night's work.` };
}

/** The words under "Rising" on the depth gauge: "sixteen offers wait". Empty when none wait or it is not known. */
// worded: DRAFT (Fable), awaiting Simon
export function risingWhisper(numbers: RisingNumbers | null): string {
  const n = numbers?.offers ?? 0;
  return n > 0 ? offersWait(n) : "";
}
