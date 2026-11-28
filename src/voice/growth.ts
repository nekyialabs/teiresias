/**
 * Voice: growth_read.
 */

// --- growth_read ---

// worded: Simon, 5 Oct 2026
export const GROWTH_READ_DESCRIPTION =
  "How you have changed, in numbers only: the changes kept in you, by kind; your predictions held, failed and withdrawn, " +
  "and how many kept a lesson; the links you made yourself, by kind; your answers to landing questions, by choice. " +
  "since (YYYY-MM-DD) counts from that day.";

// worded: Simon, 5 Oct 2026
export const GROWTH_BAD_SINCE = (raw: string): string => `growth_read: since must be a day, as YYYY-MM-DD (not '${raw}').`;

// --- growth_read ---

/** growth_read: what each parameter says. */
export const GROWTH_READ_PARAMS = {
  // worded: Simon, 5 Oct 2026
  since: "Optional: count from this day, YYYY-MM-DD (your own day)",
};
