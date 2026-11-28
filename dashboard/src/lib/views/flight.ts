/**
 * One change at a time. A page that runs a change holds a gate for as long as it is in flight, so a second click in
 * the same frame (before any state has had time to disable the button) is not sent twice. An answer with nothing in
 * it is a success, and says so in `ok`; a failure is `ok: false` and its cause goes to `onError`.
 *
 * Pure: no DOM and no React (tests/dashboard-settings.test.ts). pages/settings/useDoing.ts is this plus state.
 */

/** How a change ended. `value` is whatever the server answered (undefined for an empty body). */
export type Outcome<T> = { ok: true; value: T } | { ok: false };

export interface Gate {
  held: boolean;
}

export const newGate = (): Gate => ({ held: false });

/** Run `work` unless another is in flight. A change refused for that reason is `ok: false` and calls nothing. */
export async function runOnce<T>(gate: Gate, work: () => Promise<T>, hooks: { onStart?: () => void; onError?: (failure: unknown) => void; onEnd?: () => void } = {}): Promise<Outcome<T>> {
  if (gate.held) return { ok: false };
  gate.held = true;
  hooks.onStart?.();
  try {
    return { ok: true, value: await work() };
  } catch (failure) {
    hooks.onError?.(failure);
    return { ok: false };
  } finally {
    gate.held = false;
    hooks.onEnd?.();
  }
}
