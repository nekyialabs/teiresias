/**
 * Ending the guide (finished, or left for later) and going where the person chose. Two things change: the guide's
 * state (it is over, so the gate closes /setup) and the address. If the first reaches the gate on its own, the gate
 * sees "/setup, guide over" and sends the person home before the address they chose has been reached; so both are done
 * in one batch (`batch` is React's `startTransition`, because the router moves its address in a transition).
 *
 * Pure (tests/dashboard-setup.test.ts): the page gives it its calls.
 */

export interface FinishDeps<S> {
  /** Tell the server the guide is over; the answer holds the guide's state. A failure leaves everything as it was. */
  finish: () => Promise<S>;
  /** Run both changes as one update. */
  batch: (change: () => void) => void;
  /** Take the guide's state as the answer gave it. */
  apply: (state: S) => void;
  navigate: (to: string) => void;
}

export async function finishGuide<S>(deps: FinishDeps<S>, to: string): Promise<void> {
  const state = await deps.finish();
  deps.batch(() => {
    deps.apply(state);
    deps.navigate(to);
  });
}
