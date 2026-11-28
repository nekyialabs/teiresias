/** The range check on a feeling's valence and arousal that weather_word and ritual_tend (a word offered there) both make before storing a word. */

import { WEATHER_BAD_VALENCE, WEATHER_BAD_AROUSAL } from "../voice/weather";

/** Range-checks a feel; returns an error line, or null when both are usable. */
export function checkFeel(valence: unknown, arousal: unknown): string | null {
  if (typeof valence !== "number" || !Number.isFinite(valence) || valence < -1 || valence > 1) {
    return WEATHER_BAD_VALENCE;
  }
  if (typeof arousal !== "number" || !Number.isFinite(arousal) || arousal < 0 || arousal > 1) {
    return WEATHER_BAD_AROUSAL;
  }
  return null;
}
