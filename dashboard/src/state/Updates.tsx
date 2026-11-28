/**
 * What the house knows about updates (GET /api/admin/updates), read once and shared by the rail (the amber chip on
 * System while one waits), the System page's Version and Updates cards and the Update page. It reads again when the window
 * comes back, every few minutes while it is visible, and soon after when the server says it is looking (another tab,
 * or the daily look) so the card does not sit on "looking". Only mounted for a house session.
 *
 * Every change here is the house's own and small: look now, the daily switch, skip a version and take a skip back.
 * Nothing in this file starts an update.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { getUpdates, lookForUpdates, setLookingForUpdates, skipUpdate, unskipUpdate } from "../lib/views/calls";
import type { UpdatesView } from "../lib/views/updates";
import { useDoing } from "../pages/settings/useDoing";
import { useResource } from "./useResource";

const REFRESH_MS = 5 * 60_000;
const WHILE_LOOKING_MS = 1_500;

interface UpdatesState {
  view: UpdatesView | null;
  /** The first read: "loading" until it answers, "error" when it never did. */
  load: "loading" | "ready" | "error";
  loadError: unknown;
  /** This page asked the house to look and is waiting for the answer. */
  looking: boolean;
  /** Which change is in flight, if one is. */
  busy: "look" | "switch" | "skip" | null;
  /** What the last change failed with (the server's sentence), or null. */
  error: unknown;
  look: () => Promise<boolean>;
  setLooking: (on: boolean) => Promise<boolean>;
  /** Resolve to whether it worked. */
  skip: (version: string) => Promise<boolean>;
  unskip: (version: string) => Promise<boolean>;
  reload: () => void;
  clearError: () => void;
}

const Ctx = createContext<UpdatesState | null>(null);

export function UpdatesProvider({ children }: { children: ReactNode }) {
  const read = useResource((signal) => getUpdates(signal), []);
  const { reload } = read;
  const doing = useDoing();
  // What the last change answered stands in for the read until the next read comes.
  const [fresh, setFresh] = useState<UpdatesView | null>(null);
  useEffect(() => setFresh(null), [read.data]);
  const view = fresh ?? read.data;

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

  // The server is looking and this page did not ask: ask again soon, until it has finished.
  const serverLooking = view?.looking === true && doing.busy === null;
  useEffect(() => {
    if (!serverLooking) return undefined;
    const timer = window.setTimeout(reload, WHILE_LOOKING_MS);
    return () => window.clearTimeout(timer);
  }, [serverLooking, view, reload]);

  const change = useCallback(
    async (name: "look" | "switch" | "skip", work: () => Promise<UpdatesView>): Promise<boolean> => {
      const answer = await doing.run(name, work);
      if (answer.ok) setFresh(answer.value);
      else reload();
      return answer.ok;
    },
    [doing, reload],
  );

  const value = useMemo<UpdatesState>(
    () => ({
      view,
      load: read.state,
      loadError: read.error,
      looking: doing.busy === "look",
      busy: doing.busy as UpdatesState["busy"],
      error: doing.error,
      look: () => change("look", lookForUpdates),
      setLooking: (on) => change("switch", () => setLookingForUpdates(on)),
      skip: (version) => change("skip", () => skipUpdate(version)),
      unskip: (version) => change("skip", () => unskipUpdate(version)),
      reload,
      clearError: doing.clear,
    }),
    [view, read.state, read.error, doing.busy, doing.error, doing.clear, change, reload],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useUpdates(): UpdatesState {
  const value = useContext(Ctx);
  if (!value) throw new Error("useUpdates is used inside UpdatesProvider");
  return value;
}
