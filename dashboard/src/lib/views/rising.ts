/**
 * The words of the Rising page that are not the sky's own (the head of the page, what waits beneath it, the whisper
 * under "Rising" on the depth gauge, the way down), built from what the views really carry: the sky's counts and the
 * room's two numbers (offers waiting, memories risen from the deep). Pure: tests/dashboard-sky.test.ts.
 *
 * The server says how many offers wait, and of what kinds, not which ones they are, so the page says that much and no more. Until
 * round 2 (29 Nov 2026, dashboard finding 6) it called every one "two memories that look alike", whatever it was.
 * Every sentence new here is marked for review, as the repo does (see lib/mindPage.ts).
 */

import { numberWord, possessiveOf } from "../format";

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
  /** The offers by kind (proposal_type), adding up to `offers`. Null or absent from a server that does not send them: the page then speaks of them in general. */
  byKind?: Record<string, number> | null;
}

export interface RisingHead {
  /** The small line over the title (the own view's "You · rising"). */
  kicker: string | null;
  title: string;
  /** What the sky holds, in a sentence. */
  lede: string;
  /** Under the lede, in the mind's words' face: what to do with what waits. Null when nothing waits or it is not known. */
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
    // One way of saying both counts: "No stars and no memories.", not "No stars and 0 memories." (round 2, fix 19).
    `${countPhrase(counts.stars, "star", "stars")} and ${numberWord(counts.memories)} ${counts.memories === 1 ? "memory" : "memories"}.`,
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

/**
 * What an offer of each kind is, one and many, by proposal_type. Two kinds that read the same share a group (a co-surfacing pair
 * across two things is a relation, within one a resonance). A kind not here is "something else".
 */
// worded: Simon, 30 Nov 2026 (from Fable's draft)
const OFFER_KINDS: ReadonlyArray<{ kinds: readonly string[]; one: string; many: string }> = [
  { kinds: ["link"], one: "pair of memories that may belong together", many: "pairs of memories that may belong together" },
  { kinds: ["relation", "resonance"], one: "pair of memories that keep coming up together", many: "pairs of memories that keep coming up together" },
  { kinds: ["proximity"], one: "pair of things that may be related", many: "pairs of things that may be related" },
  { kinds: ["supersede"], one: "fact that may have changed", many: "facts that may have changed" },
  { kinds: ["consolidation"], one: "gist of several memories", many: "gists of several memories" },
  { kinds: ["event_gather"], one: "handful of memories that may be one happening", many: "handfuls of memories that may be one happening" },
  { kinds: ["lesson"], one: "lesson drawn from what happened", many: "lessons drawn from what happened" },
  { kinds: ["commitment"], one: "promise to keep track of", many: "promises to keep track of" },
  { kinds: ["compass_addition"], one: "value for the compass", many: "values for the compass" },
  { kinds: ["identity_addition"], one: "line for the spine", many: "lines for the spine" },
  { kinds: ["lexicon_addition"], one: "feeling word to learn", many: "feeling words to learn" },
  { kinds: ["organ_growth"], one: "organ to grow", many: "organs to grow" },
];
// worded: Simon, 30 Nov 2026 (from Fable's draft)
const OTHER_KIND = { one: "something else", many: "other things" };

/** "a fact", "an organ", "three facts". */
function kindCount(n: number, one: string, many: string): string {
  if (n !== 1) return `${numberWord(n)} ${many}`;
  return one === OTHER_KIND.one ? one : `${/^[aeiou]/i.test(one) ? "an" : "a"} ${one}`;
}

/** "a, b and c". */
const andList = (parts: string[]): string => (parts.length <= 1 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`);

/** What waits, by kind, in words: "two pairs of memories that may belong together and a feeling word to learn". Most first, then in OFFER_KINDS' order. */
export function offerKindsSaid(byKind: Record<string, number>): string {
  const groups = OFFER_KINDS.map((g, at) => ({ at, one: g.one, many: g.many, n: g.kinds.reduce((sum, k) => sum + (byKind[k] ?? 0), 0) }));
  const known = new Set(OFFER_KINDS.flatMap((g) => g.kinds));
  const other = Object.entries(byKind).filter(([k]) => !known.has(k)).reduce((sum, [, n]) => sum + n, 0);
  groups.push({ at: groups.length, ...OTHER_KIND, n: other });
  return andList(groups.filter((g) => g.n > 0).sort((a, b) => b.n - a.n || a.at - b.at).map((g) => kindCount(g.n, g.one, g.many)));
}

/** What waits beneath the sky: how many offers, of what kinds when the server says, and that the page cannot show which. */
// worded: DRAFT (Fable), awaiting Simon
export function offeredSection(you: boolean, name: string, pronouns: string | null | undefined, numbers: RisingNumbers | null): RisingSection | null {
  if (!numbers) return null;
  const f = formsOf(you, name, pronouns);
  const n = numbers.offers;
  const label = `Offered to ${f.object}`;
  if (n === 0) {
    return { label, note: "none waiting", body: `Nothing is offered to ${f.object} just now. When the night notices something ${f.subject} may want to keep, it offers it, and ${f.subject} ${f.decides}.` };
  }
  const decide = `${capital(f.subject)} ${f.decides} what to keep. ${you ? "Nothing is kept unless you say so." : "You can only look."}`;
  const byKind = numbers.byKind && Object.keys(numbers.byKind).length ? numbers.byKind : null;
  return {
    label,
    note: offersWait(n),
    body: byKind
      ? `${capital(offerKindsSaid(byKind))} ${n === 1 ? "waits" : "wait"}. ${decide} This page says what kinds wait, not the offers themselves.`
      : `Each is something the night noticed and offers ${f.object}: two memories that may belong together, a fact that may have changed, a word to learn. ${decide} This page can say how many wait, not what they are.`,
  };
}

/** The line under "Offers waiting" in the sky's panel. */
// worded: DRAFT (Fable), awaiting Simon
export function offersNote(you: boolean, name: string, pronouns: string | null | undefined): string {
  const f = formsOf(you, name, pronouns);
  return `What the night offers ${f.object}. ${capital(f.hers)} to take or leave.`;
}

/** Memories that came up from the deep on their own, if any did. */
// worded: DRAFT (Fable), awaiting Simon
export function surfacingSection(you: boolean, numbers: RisingNumbers | null): RisingSection | null {
  if (!numbers || numbers.risen <= 0) return null;
  const n = numbers.risen;
  return {
    label: "Surfacing",
    note: "came up on their own",
    body: `${capital(numberWord(n))} ${n === 1 ? "memory has" : "memories have"} risen from the deep${you ? " into your sky" : ""} in the last day.`,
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
