import type { Sleeper } from "../daemon/dream-compose";

/**
 * Voice: names. The mind's own name and pronouns, and the defaults when it has none.
 */

// --- dream-work ---

export const DREAMS_AS_SELF: Record<Sleeper["pronouns"], string> = {
  he: "He dreams as himself.",
  she: "She dreams as herself.",
  they: "They dream as themselves.",
};

// --- defaults ---

export const NEUTRAL_SLEEPER_NAME = "the sleeper";
