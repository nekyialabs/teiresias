/**
 * Following an update. The server that answers this page is the one the update replaces: it is stopped for part of the update and
 * a new one is started in its place. So the page cannot be told how it is going by the server alone. The updater writes the steps to a
 * file in the house's home (updates/progress.json); the server serves that file (GET /api/admin/updates/progress) whenever it is there,
 * and this reads it again and again. While the server is away the page keeps what it has seen, says that it is waiting for the house to
 * answer, and asks again; when a server answers it takes the file as the truth.
 *
 * Why not a second listener on the same port while the house is down, or a progress page served by the updater itself: the port is the
 * server's, the new server has to take it, and the updater would need the sessions' secrets to check who asks. The gap is some seconds
 * (stop, swap, change each mind's database, start); the page waits through it. What it never does is show a step as done that an answer did
 * not say was done, or the update as finished before an answer said so (the updater writes "updated" only after the new house answered).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { getUpdateProgress } from "../lib/views/calls";
import { awayPollMs, type ProgressAnswer, type ProgressView } from "../lib/views/updates";

const POLL_MS = 700;

export interface UpdateRun {
  /** The last answer. */
  answer: ProgressAnswer | null;
  /** The run it is about: the last good document of it. */
  progress: ProgressView | null;
  /** The server has not answered since this time (ms since 1970), or null when it does. */
  awaySince: number | null;
  /** The last time an answer came. */
  lastAnswerAt: number | null;
}

export interface Follow {
  /** Follow at all. */
  active: boolean;
  /** The run being followed, when it is known (the start answered with it); another run's document is not taken for it. */
  runId?: string | null;
  /** When it is not known, a document of a run that began before this (ms since 1970) is an earlier one's. */
  notBefore?: number | null;
  /** Read once, and stop (what an update that ended left, to be shown). */
  once?: boolean;
}

/** Follow the progress. It stops by itself once a document of the run has a result. `onResult` is called once when that document is read. */
export function useUpdateRun(follow: Follow, onResult: (p: ProgressView) => void): UpdateRun {
  const [answer, setAnswer] = useState<ProgressAnswer | null>(null);
  const [progress, setProgress] = useState<ProgressView | null>(null);
  const [awaySince, setAwaySince] = useState<number | null>(null);
  const [lastAnswerAt, setLastAnswerAt] = useState<number | null>(null);
  const told = useRef<string | null>(null);
  const onResultRef = useRef(onResult);
  onResultRef.current = onResult;
  const wanted = useRef(follow);
  wanted.current = follow;

  const mine = (p: ProgressView): boolean => {
    const { runId, notBefore } = wanted.current;
    if (runId) return p.runId === runId;
    if (notBefore) return Date.parse(p.startedAt) >= notBefore - 5000;
    return true;
  };

  const read = useCallback(async (signal: AbortSignal): Promise<"result" | "ok" | "away"> => {
    try {
      const a = await getUpdateProgress(signal);
      if (signal.aborted) return "away";
      setAwaySince(null);
      setLastAnswerAt(Date.now());
      const p = a.progress && mine(a.progress) ? a.progress : null;
      // An earlier run's document is not this run's: the updater that was just started has not written its own yet.
      setAnswer(p ? a : { progress: null, updater: a.updater });
      if (p) setProgress(p);
      if (p?.result) {
        if (told.current !== p.runId) {
          told.current = p.runId;
          onResultRef.current(p);
        }
        return "result";
      }
      return "ok";
    } catch {
      // The server is away (stopped, or being replaced), or the call failed: the page keeps what it has and asks again.
      if (!signal.aborted) setAwaySince((since) => since ?? Date.now());
      return "away";
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!follow.active) return undefined;
    const controller = new AbortController();
    let timer: number | undefined;
    let awayStart: number | null = null;
    const tick = async (): Promise<void> => {
      const state = await read(controller.signal);
      if (controller.signal.aborted || state === "result" || (state === "ok" && wanted.current.once)) return;
      if (state === "away") {
        awayStart ??= Date.now();
      } else {
        awayStart = null;
      }
      timer = window.setTimeout(() => void tick(), state === "away" ? awayPollMs(Date.now() - (awayStart ?? Date.now())) : POLL_MS);
    };
    void tick();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [follow.active, follow.runId, follow.notBefore, read]);

  return { answer, progress, awaySince, lastAnswerAt };
}

/** A clock that ticks once a second while `on`: for "waiting for the house to answer (12 s)". */
export function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [on]);
  return now;
}
