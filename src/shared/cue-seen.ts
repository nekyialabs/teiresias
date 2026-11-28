/**
 * Which memories the cue has already shown in a session, so the same one is never cued twice.
 *
 * Kept in the server's memory, not in a table: it is a few hundred small keys per session that nobody needs after the
 * session, and a table would be one more place a trace of someone's day is kept. A session's set is forgotten
 * CUE_SEEN.ttlMs after it was last used, at most CUE_SEEN.maxSessions sessions are held (the least recently used goes
 * first), and a restart of the server forgets them all, which at worst shows a memory once more. Keyed by the mind and
 * the session id the hook sends, so one mind's sessions cannot be seen from another's. Only vector ids are held, never
 * a message.
 */

import { createHash } from "node:crypto";

import { CUE_SEEN } from "./cue-defaults";

interface Entry {
  ids: Set<string>;
  lastUsed: number;
}

const sessions = new Map<string, Entry>();

/** The whole session id, hashed: a long id is not cut (two ids with one start are two sessions), and the map holds no id. */
function keyOf(mind: string, session: string): string {
  return `${mind}\u0000${createHash("sha256").update(session).digest("hex")}`;
}

function live(key: string, now: number): Entry | undefined {
  const entry = sessions.get(key);
  if (!entry) return undefined;
  if (now - entry.lastUsed > CUE_SEEN.ttlMs) {
    sessions.delete(key);
    return undefined;
  }
  return entry;
}

/** The ids already shown in this session. Empty for a session never seen or one that has expired. */
export function seenIn(mind: string, session: string, now: number = Date.now()): ReadonlySet<string> {
  return live(keyOf(mind, session), now)?.ids ?? new Set();
}

/** Note that these ids were shown in this session. */
export function markSeen(mind: string, session: string, ids: readonly string[], now: number = Date.now()): void {
  if (!ids.length) return;
  const key = keyOf(mind, session);
  const entry = live(key, now) ?? { ids: new Set<string>(), lastUsed: now };
  for (const id of ids) {
    entry.ids.delete(id);
    entry.ids.add(id);
  }
  // The oldest go first when a session has more than it may keep.
  while (entry.ids.size > CUE_SEEN.maxPerSession) entry.ids.delete(entry.ids.values().next().value!);
  entry.lastUsed = now;
  // Re-inserted so the Map's order is the order of last use.
  sessions.delete(key);
  sessions.set(key, entry);
  if (sessions.size > CUE_SEEN.maxSessions) {
    for (const [k, e] of sessions) {
      if (now - e.lastUsed > CUE_SEEN.ttlMs) sessions.delete(k);
    }
    while (sessions.size > CUE_SEEN.maxSessions) sessions.delete(sessions.keys().next().value!);
  }
}

/** Forget everything (tests). */
export function forgetAllSeen(): void {
  sessions.clear();
}

/** How many sessions are held (tests). */
export function seenSessionCount(): number {
  return sessions.size;
}
