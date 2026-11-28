/**
 * useDoing: runs one change at a time for a section of a page, keeps which one is in flight (so its button can
 * say so), and keeps the failure, whose message is the server's own sentence. The rules (a second change while one
 * is in flight is not sent; an empty answer is a success) are in lib/views/flight.ts.
 */

import { useCallback, useRef, useState } from "react";
import { newGate, runOnce, type Outcome } from "../../lib/views/flight";

export type { Outcome };

export interface Doing {
  /** The name of the change in flight, or null. */
  busy: string | null;
  /** What the last change failed with (an ApiError: its message is the server's sentence), or null. */
  error: unknown;
  /** Run a change. `ok: false` when it failed (the failure is in `error`) or when another was already in flight. */
  run: <T>(name: string, work: () => Promise<T>) => Promise<Outcome<T>>;
  clear: () => void;
}

export function useDoing(): Doing {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  // A ref, because state is too slow: two clicks in one frame both see "not busy".
  const gate = useRef(newGate());

  const run = useCallback(
    <T,>(name: string, work: () => Promise<T>): Promise<Outcome<T>> =>
      runOnce(gate.current, work, {
        onStart: () => {
          setBusy(name);
          setError(null);
        },
        onError: (failure) => setError(failure),
        onEnd: () => setBusy(null),
      }),
    [],
  );

  const clear = useCallback(() => setError(null), []);
  return { busy, error, run, clear };
}
