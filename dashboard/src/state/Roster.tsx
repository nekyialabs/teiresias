/**
 * The house's view of its minds (GET /api/admin/pride/home), read once and shared by the rail and Home.
 * It reads again when the window is brought back and once a minute while it is visible, so "connected" and
 * the attention badges do not go stale. Only mounted for a house session.
 */

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { getHome, isApiError } from "../lib/api";
import { attentionCount, isReadable } from "../lib/home";
import type { HomeResponse } from "../lib/types";
import { useResource, type Resource } from "./useResource";

const REFRESH_MS = 60_000;

/** A mind as the bar (and the pages that list the minds' names) shows it. */
export interface RosterMind {
  slug: string;
  name: string;
  hue: string | null;
  /** How many things want a look; 0 shows nothing. */
  attention: number;
  /** A tool call in the last ten minutes: its light breathes. */
  connected: boolean;
  /** False for a mind the house could not read just now: its light is a dashed ring. */
  readable: boolean;
}

interface RosterState {
  home: Resource<HomeResponse>;
  /** The last reload failed and the minds shown are from an earlier one: true until a reload succeeds. */
  stale: boolean;
  /** The clock the page uses for "4 min ago": moves when the data does. */
  nowMs: number;
  /** The minds in the bar's order. (The name is kept from the rail the bar replaced.) */
  mindsForRail: RosterMind[];
  /** A mind by its slug in any case, once the roster has loaded. */
  find: (slug: string | undefined) => HomeResponse["minds"][number] | undefined;
}

const Ctx = createContext<RosterState | null>(null);

export function RosterProvider({ children }: { children: ReactNode }) {
  const home = useResource((signal) => getHome(signal), []);
  const { reload } = home;
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const again = (): void => {
      if (document.visibilityState === "visible") reload();
    };
    const timer = window.setInterval(again, REFRESH_MS);
    document.addEventListener("visibilitychange", again);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", again);
    };
  }, [reload]);

  useEffect(() => {
    if (home.data) setNowMs(Date.now());
  }, [home.data]);

  const value = useMemo<RosterState>(() => {
    const cards = home.data?.minds ?? [];
    return {
      home,
      // Only for the house not answering (no answer, or too slow). A 401 goes to sign-in as ever; a server error is not "not answering".
      stale: home.data !== null && isApiError(home.error) && home.error.kind === "network",
      nowMs,
      mindsForRail: cards.map((c) => ({
        slug: c.slug,
        name: isReadable(c) ? c.mind.name : c.slug.charAt(0) + c.slug.slice(1).toLowerCase(),
        hue: isReadable(c) ? c.mind.hue : null,
        attention: attentionCount(c),
        connected: isReadable(c) && c.connected,
        readable: isReadable(c),
      })),
      find: (slug) => (slug ? cards.find((c) => c.slug.toUpperCase() === slug.toUpperCase()) : undefined),
    };
  }, [home, nowMs]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useRoster(): RosterState {
  const value = useContext(Ctx);
  if (!value) throw new Error("useRoster is used inside RosterProvider");
  return value;
}
