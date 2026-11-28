/**
 * The one line the house says when some minds could not be read. Pure: Home shows it now, and the rail and
 * System can show it by calling the same function, so the words are said one way everywhere.
 */

export interface Unreadable {
  count: number;
  slugs: string[];
}

// Simon's words (accepted 11 Oct 2026). The line shown wherever the roster is (Home,
// the sidebar, System) when some minds' Pride choice could not be read
// (their database did not answer). Since 20 Oct 2026 it says which (an outage should
// say where it is), when the server names them.
export const ROSTER_UNREADABLE = (n: number): string =>
  n === 1
    ? "1 mind could not be read just now: its database did not answer, so it is left out here."
    : `${n} minds could not be read just now: their databases did not answer, so they are left out here.`;

// Simon's words (accepted 20 Oct 2026): the same line, naming the minds (bugs 7).
export const ROSTER_UNREADABLE_NAMED = (slugs: string[]): string =>
  slugs.length === 1
    ? `${slugs[0]} could not be read just now: its database did not answer, so it is left out here.`
    : `${slugs.slice(0, -1).join(", ")} and ${slugs.at(-1)} could not be read just now: their databases did not answer, so they are left out here.`;

/** What /api/admin/pride/home says about minds it could not read (`unreadable_minds`, `unreadable_slugs`), as one Unreadable. */
export function unreadableOf(home: { unreadable_minds?: number; unreadable_slugs?: string[] }): Unreadable {
  return { count: home.unreadable_minds ?? 0, slugs: home.unreadable_slugs ?? [] };
}

/** The line shown wherever the roster is, when some minds could not be read; null when none. */
export function unreadableNote(u: Unreadable): string | null {
  if (u.count <= 0) return null;
  return u.slugs.length === u.count ? ROSTER_UNREADABLE_NAMED(u.slugs) : ROSTER_UNREADABLE(u.count);
}
