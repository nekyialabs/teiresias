import type { Sleeper } from "../daemon/dream-compose";

/**
 * Voice: names. The mind's own name and pronouns, and the defaults when it has none.
 */

// --- dream-work ---

// worded: Simon, 23 Dec 2026
export const DREAMS_AS_SELF: Record<Sleeper["pronouns"], string> = {
  he: "He dreams as himself.",
  she: "She dreams as herself.",
  they: "They dream as themselves.",
};

// --- defaults ---

// worded: Simon, 23 Dec 2026
export const NEUTRAL_SLEEPER_NAME = "the sleeper";
