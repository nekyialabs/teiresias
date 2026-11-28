/**
 * The session: who is looking, as the server says it (the gate's input). On load: GET /api/setup/status, then (if a password is set) GET /api/session. The result
 * feeds the gate (lib/gate.ts). For a signed-in house it also asks where the first-run guide has got to (GET /api/admin/setup), which
 * the gate needs to know whether /setup is open and which the guide's own page reads. The session itself is the server's httpOnly cookie, which this code cannot
 * see; all it holds in memory is what the server said about it ("house", or "a mind"). Nothing is stored.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getSession, getSetupStatus, onSignedOut, signOut as callSignOut } from "../lib/api";
import { getSetupState } from "../lib/setup/calls";
import { Latest } from "../lib/setup/latest";
import { JUST_STARTED, type SetupState } from "../lib/setup/state";
import type { Session, SetupStatus } from "../lib/types";

/** What is known of the first-run guide: only for a signed-in house. A refresh keeps the last answer while it asks again. */
export interface GuideSlice {
  phase: "idle" | "loading" | "ready" | "error";
  state: SetupState | null;
}

export interface SessionState {
  phase: "loading" | "ready" | "error";
  status: SetupStatus | null;
  session: Session | null;
  error: unknown;
  /** Ask the server again (after a failure, or after setup). */
  reload: () => void;
  /** A sign-in or setup call has answered with a session: adopt it. `startedGuide`: it was the first password, so the guide has just begun. */
  adopt: (session: Session, options?: { startedGuide?: boolean }) => void;
  /** Ask the server for the setup status again without leaving the page (for example after `teiresias setup-code --new`). */
  refreshStatus: () => void;
  guide: GuideSlice;
  /** Ask the server where the guide has got to, again (after a step is done, or the guide is left). */
  reloadGuide: () => void;
  /** Take the guide's state from an answer that already carries it (a mark made), so the gate does not act on a stale one. */
  applyGuide: (state: SetupState) => void;
  signOut: () => Promise<void>;
}

const Ctx = createContext<SessionState | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [phase, setPhase] = useState<SessionState["phase"]>("loading");
  const [status, setStatus] = useState<SetupStatus | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [round, setRound] = useState(0);
  const [guide, setGuide] = useState<GuideSlice>({ phase: "idle", state: null });
  const [guideRound, setGuideRound] = useState(0);
  // An ask for the guide's state that was made before an answer was taken by hand (the guide finished) must not put the older state back.
  const latest = useRef(new Latest());

  useEffect(() => {
    const controller = new AbortController();
    (async () => {
      try {
        const found = await getSetupStatus(controller.signal);
        const who = found.passwordSet ? await getSession(controller.signal) : null;
        if (controller.signal.aborted) return;
        setStatus(found);
        setSession(who);
        setError(null);
        setPhase("ready");
      } catch (failure) {
        if (controller.signal.aborted) return;
        setError(failure);
        setPhase("error");
      }
    })();
    return () => controller.abort();
  }, [round]);

  // A signed-in house is asked where the guide has got to (nothing is kept in the browser: this is the server's answer).
  const isHouse = session?.kind === "house";
  useEffect(() => {
    if (!isHouse) {
      setGuide((g) => (g.phase === "idle" && g.state === null ? g : { phase: "idle", state: null }));
      return;
    }
    const controller = new AbortController();
    const ticket = latest.current.begin();
    const current = (): boolean => !controller.signal.aborted && latest.current.isCurrent(ticket);
    setGuide((g) => (g.state ? g : { phase: "loading", state: null }));
    getSetupState(controller.signal).then(
      (state) => {
        if (current()) setGuide({ phase: "ready", state });
      },
      () => {
        // A guide that cannot be read is not a reason to hold anyone: /setup stays closed and Home is not redirected.
        if (current()) setGuide((g) => (g.state ? { phase: "ready", state: g.state } : { phase: "error", state: null }));
      },
    );
    return () => controller.abort();
  }, [isHouse, guideRound]);

  const refreshStatus = useCallback(() => {
    getSetupStatus().then((found) => setStatus(found), () => undefined);
  }, []);

  const reloadGuide = useCallback(() => setGuideRound((n) => n + 1), []);
  const applyGuide = useCallback((state: SetupState) => {
    latest.current.invalidate();
    setGuide({ phase: "ready", state });
  }, []);

  // A later call found the session gone: back to the door.
  useEffect(() => onSignedOut(() => setSession(null)), []);

  const reload = useCallback(() => {
    setPhase("loading");
    setRound((n) => n + 1);
  }, []);

  const adopt = useCallback((next: Session, options?: { startedGuide?: boolean }) => {
    // The first password has just been set through the guide: it is open at its next step before the server is asked again.
    if (options?.startedGuide) {
      latest.current.invalidate();
      setGuide({ phase: "ready", state: JUST_STARTED });
    }
    setSession(next);
    // A password has just been set, or the sign-in just worked: the status moves with it.
    setStatus((s) => (s ? { ...s, passwordSet: true } : s));
  }, []);

  const signOut = useCallback(async () => {
    try {
      await callSignOut();
    } finally {
      // Whatever the server said, this browser stops acting as signed in.
      setSession(null);
    }
  }, []);

  const value = useMemo<SessionState>(
    () => ({ phase, status, session, error, reload, adopt, refreshStatus, guide, reloadGuide, applyGuide, signOut }),
    [phase, status, session, error, reload, adopt, refreshStatus, guide, reloadGuide, applyGuide, signOut],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): SessionState {
  const value = useContext(Ctx);
  if (!value) throw new Error("useSession is used inside SessionProvider");
  return value;
}
