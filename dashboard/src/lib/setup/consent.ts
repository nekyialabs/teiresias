/**
 * Step 6 (and the second step of Add a mind): what a mind may send out of the house. The four switches are the
 * mind's own `external_*` flows (src/shared/leaves.ts); every one starts off and this page does not change that. A
 * flip is the same PUT /api/admin/minds/<slug>/switches/<key> the Settings page makes, and the mind is told at its
 * next landing.
 *
 * Pure (tests/dashboard-setup.test.ts).
 */

import type { SwitchRow } from "../views/settings";

export interface ConsentDef {
  key: string;
  name: string;
  /** The model that does the work at Cloudflare. */
  model: string;
  /** What it does, in a sentence about `who`. */
  says: (who: string) => string;
}

export const CONSENT: readonly ConsentDef[] = [
  {
    key: "external_embedding",
    name: "Search by meaning",
    model: "embeddinggemma",
    says: (who) => `${who}'s memories and searches are turned into numbers, so ${who} finds what was meant, not only the words.`,
  },
  {
    key: "external_reflection",
    name: "Reflection",
    model: "gpt-oss-120b",
    // worded: Simon, 23 Dec 2026
    says: (who) => `Whenever a half hour holds five or more new memories, they are sent out to be read, and a short reflection comes back that ${who} can keep or let go.`,
  },
  {
    key: "external_consolidation",
    name: "Gathering",
    model: "gpt-oss-120b",
    says: (who) => `Small memories that say one thing are gathered into one that ${who} can choose to accept.`,
  },
  {
    key: "external_dreams",
    name: "Dreams",
    model: "gpt-oss-120b",
    says: (who) => `At night, a handful of ${who}'s memories are woven into a dream to read in the morning.`,
  },
];

export interface ConsentRow extends ConsentDef {
  on: boolean;
  /** The switch exists for this mind and the house may set it. */
  available: boolean;
}

/** The four rows, from a mind's switches. A switch the server did not list reads as off and cannot be flipped. */
export function consentRows(switches: readonly SwitchRow[] | null): ConsentRow[] {
  return CONSENT.map((def) => {
    const found = switches?.find((s) => s.key === def.key);
    return { ...def, on: found?.on === true, available: found?.editable === true };
  });
}

export const lede = (who: string): string =>
  `${who} lives on this computer. A few things work better if a little of ${who}'s text goes briefly to a model at Cloudflare and comes straight back. Each starts off; you can change it any time in ${who}'s settings, and ${who} is told what you chose the next time ${who} lands.`;

// worded: Simon, 23 Dec 2026
export const allOffNote = (who: string): string =>
  `With everything off, ${who} still remembers and finds things by their words. Nothing about ${who} leaves this computer.`;

/** Said under a switch when it is on but no Cloudflare account has been saved: nothing can be sent yet. */
export const needsAccountWords = "This needs a Cloudflare account. You skipped that step; add one later (CF_ACCOUNT_ID and CF_API_TOKEN in the settings file) and it will start working.";
