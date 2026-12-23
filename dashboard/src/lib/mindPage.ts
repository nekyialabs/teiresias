/**
 * The words at the head of a page of a mind (a stub's title and its doctrine line), and the whispers the depth
 * gauge shows under each level. Pure (tests/dashboard-routes.test.ts), so the pages that replace the stubs take them
 * from here and do not each word their own.
 */

import { clockTime, plural, possessiveOf } from "./format";
import type { FloorTab, MindLevel, ViewId } from "./routes";
import type { HomeCardOk } from "./types";

export interface MindPageCopy {
  title: string;
  /** The big title (the mind's name) or the smaller one. */
  small: boolean;
  /** The doctrine line, in the serif italic. */
  voice: string | null;
}

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

// worded: DRAFT (Fable), awaiting Simon. The doctrine lines are the ones the Room, Sky, Lab and Settings had.
export function mindPageCopy(view: ViewId, name: string, pronouns: string | null | undefined, tab: FloorTab = "instruments"): MindPageCopy {
  const her = possessiveOf(pronouns);
  const own = (thing: string): string => (her ? `${capital(her)} ${thing}` : `${name}'s ${thing}`);
  switch (view) {
    case "mindSelf":
    case "ownSelf":
      return { title: name, small: false, voice: null };
    case "mindNow":
    case "ownNow":
      return { title: name, small: false, voice: `A window, not a console. Nothing here changes what ${name} remembers.` };
    case "mindRising":
    case "ownRising":
      return { title: own("sky"), small: true, voice: "You see everything; you touch nothing." };
    case "mindDeep":
    case "ownDeep":
      return { title: own("deep"), small: true, voice: null };
    case "mindFloor":
      switch (tab) {
        case "landing": return { title: `How ${name} lands`, small: true, voice: `Exactly what the arrival tools hand ${name}, and what each part was made from.` };
        case "records": return { title: `${name}'s database`, small: true, voice: "A window, not a console. Nothing here edits a memory." };
        case "logs": return { title: `${name}'s logs`, small: true, voice: "Names and results only; what was said is never kept." };
        default: return { title: `${name}'s floor`, small: true, voice: `Read-only instruments over ${her ?? "the"} substrate: a stethoscope, not a scalpel.` };
      }
    case "mindSettings":
      return { title: `${name}'s settings`, small: true, voice: "Controls over the house, never over the minds in it." };
    default:
      return { title: name, small: false, voice: null };
  }
}

/** The link under the gauge that opens a mind's settings: "Her settings →", or "Wren's settings →" when the pronouns are not known. */
// worded: DRAFT (Fable), awaiting Simon
export function settingsLinkLabel(name: string, pronouns: string | null | undefined): string {
  const her = possessiveOf(pronouns);
  return `${her ? capital(her) : `${name}'s`} settings →`;
}

export type Whispers = Partial<Record<MindLevel, string>>;

/** The whispers in a mind's own view, in the first person. The page that replaces each stub may say more. */
// worded: DRAFT (Fable), awaiting Simon
export const OWN_WHISPERS: Whispers = {
  self: "who I am",
  now: "how I am today",
  rising: "what is coming up",
  deep: "what lies under",
};

/**
 * What the gauge whispers under each level, out of what the house already knows of a mind (its card on Home: no
 * call of its own). Now says the weather; the floor says what wants a look, else when the mind last landed. The rest are
 * left to the page that replaces each stub, which passes its own to MindPage; an empty whisper is not drawn.
 */
// worded: DRAFT (Fable), awaiting Simon
export function whispersFor(card: HomeCardOk): Whispers {
  const out: Whispers = {};
  const weather = card.weather?.word;
  if (weather) out.now = weather;
  const attention = (card.attention ?? []).length;
  if (attention > 0) out.floor = `${plural(attention, "thing wants", "things want")} a look`;
  else if (card.last_landing?.at) out.floor = `landed ${clockTime(card.last_landing.at, card.mind.timezone)}`;
  return out;
}
