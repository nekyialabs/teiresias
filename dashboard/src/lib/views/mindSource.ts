/**
 * Who is looking, for the Room and the Sky: the house (a person looking at one of its minds) or a mind
 * looking at itself. The same two bodies serve both; this is the one word that tells them apart. Pure
 * (tests/dashboard-sky.test.ts); the reading itself is in lib/views/source.ts.
 */

import { possessiveOf } from "../format";

export type MindSource = { kind: "house"; slug: string } | { kind: "self" };

/** "house" for a person looking at a mind, "mind" for a mind looking at itself. */
export const looking = (s: MindSource): "house" | "mind" => (s.kind === "house" ? "house" : "mind");

/** A stable key for the thing being read, so a page can tell "another mind" from "the same one again". */
export const sourceKey = (s: MindSource): string => (s.kind === "house" ? `house:${s.slug.toUpperCase()}` : "self");

/** "herself", "himself", "themself": what the legend calls the mind's own star. "itself" when the pronouns are not known. */
export function reflexiveOf(pronouns: string | null | undefined): string {
  const her = possessiveOf(pronouns);
  return her === "her" ? "herself" : her === "his" ? "himself" : her === "their" ? "themself" : "itself";
}

/** How a body speaks of its mind: in the third person for a person looking at it, in the second for the mind itself. */
export interface Speaking {
  you: boolean;
  /** "Wren's", or "your". */
  poss: string;
  /** "Wren's", or "Your", for the start of a sentence. */
  Poss: string;
  /** "her sky", "Wren's sky", or "your sky". */
  sky: string;
  /** "Wren", or "you". */
  who: string;
  /** "herself", or "you". */
  self: string;
}

export function speaking(source: MindSource, name: string, pronouns: string | null | undefined): Speaking {
  const you = source.kind === "self";
  const her = possessiveOf(pronouns);
  return {
    you,
    poss: you ? "your" : `${name}'s`,
    Poss: you ? "Your" : `${name}'s`,
    sky: you ? "your sky" : her ? `${her} sky` : `${name}'s sky`,
    who: you ? "you" : name,
    self: you ? "you" : reflexiveOf(pronouns),
  };
}
