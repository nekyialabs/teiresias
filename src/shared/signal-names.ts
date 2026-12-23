/**
 * The names of the signals the house sends the drives, and the two they used to have. No mind's person is assumed to be a
 * "her" (Simon, 23 Dec 2026): her_presence and her_warmth are person_presence and person_warmth, and the block of the house's
 * payload that carried them (POST /api/drives/env) is `person`, not `her`.
 *
 * The old names are still read, everywhere a signal can arrive under one: a pulse's parameters, a drive's env_sensitivity
 * (given now, or kept in drives.env_sensitivity since before), the environment rows kept in drive_states, and the house's
 * payload. Nothing is written under them any more, and no kept row is rewritten.
 */

/** Old name to the name now. */
export const SIGNAL_OLD_NAMES: Readonly<Record<string, string>> = {
  her_presence: "person_presence",
  her_warmth: "person_warmth",
};

/** The same values under the names now. When both a signal's names are there, the one under its name now is taken. */
export function signalsNow<T>(given: Readonly<Record<string, T>>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [key, value] of Object.entries(given)) {
    const now = Object.hasOwn(SIGNAL_OLD_NAMES, key) ? SIGNAL_OLD_NAMES[key] : key;
    if (now !== key && given[now] !== undefined && given[now] !== null) continue;
    out[now] = value;
  }
  return out;
}

/** The block of the house's payload about the mind's person: `person`, or `her` from a sender that still says it so. */
export function personBlock(content: Readonly<Record<string, unknown>>): unknown {
  return content.person !== undefined ? content.person : content.her;
}
