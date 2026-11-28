/** useResource: loads something when a page opens, reloads on request, cancels when the page goes, and keeps the last good answer through a failed reload. */
import { useCallback, useEffect, useRef, useState } from "react";

export interface Resource<T> {
  /** "loading" only before the first answer; a reload keeps showing the last good answer. */
  state: "loading" | "ready" | "error";
  data: T | null;
  error: unknown;
  reloading: boolean;
  reload: () => void;
  /** When the shown answer was read (ms since the epoch); null before the first answer. */
  readAt: number | null;
}

/** How often a living page (Now, The deep) reads again while in view: the night ticks every 30 minutes, a mind writes any time. */
export const LIVE_MS = 60_000;

export interface ResourceOptions {
  /**
   * Read again on its own this often (ms) while the tab is in view, and at once when it comes back into view. A quiet
   * reload: the page keeps showing what it has, and a failed one leaves the last good answer.
   */
  everyMs?: number;
}

/**
 * Load something when the page opens and whenever `deps` change; `reload()` asks again. Cancels the call
 * when the page goes away. A failed reload keeps the last good data and reports the error beside it.
 */
export function useResource<T>(load: (signal: AbortSignal) => Promise<T>, deps: readonly unknown[], options: ResourceOptions = {}): Resource<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [state, setState] = useState<Resource<T>["state"]>("loading");
  const [reloading, setReloading] = useState(false);
  const [round, setRound] = useState(0);
  const [readAt, setReadAt] = useState<number | null>(null);
  const loader = useRef(load);
  loader.current = load;
  const key = useRef(deps);

  useEffect(() => {
    // A different thing to load (another mind): start from nothing rather than show the last one's.
    const changed = key.current.length !== deps.length || key.current.some((d, i) => !Object.is(d, deps[i]));
    key.current = deps;
    if (changed) {
      setData(null);
      setState("loading");
    }
    const controller = new AbortController();
    setReloading(true);
    loader.current(controller.signal).then(
      (answer) => {
        if (controller.signal.aborted) return;
        setData(answer);
        setReadAt(Date.now());
        setError(null);
        setState("ready");
        setReloading(false);
      },
      (failure: unknown) => {
        if (controller.signal.aborted) return;
        setError(failure);
        setState((was) => (was === "ready" ? "ready" : "error"));
        setReloading(false);
      },
    );
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, round]);

  const reload = useCallback(() => setRound((n) => n + 1), []);

  const every = options.everyMs;
  useEffect(() => {
    if (!every || every <= 0) return;
    const again = (): void => {
      if (document.visibilityState === "visible") reload();
    };
    const timer = window.setInterval(again, every);
    document.addEventListener("visibilitychange", again);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", again);
    };
  }, [every, reload]);

  return { state, data, error, reloading, reload, readAt };
}
