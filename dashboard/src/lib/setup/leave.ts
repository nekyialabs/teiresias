/**
 * Whether "Leave the rest for later" is offered, and whether it may be used now. It is for a signed-in house after the
 * password, from the database step on. While a connector's secret is on the page (shown once, gone when the page is
 * left) it is held: the person says they have saved the secret first.
 *
 * Pure (tests/dashboard-setup.test.ts).
 */

import type { StepId } from "./state";

export type LeaveState = "hidden" | "offered" | "held";

export function leaveState(input: { afterPassword: boolean; step: StepId; secretShowing: boolean }): LeaveState {
  if (!input.afterPassword || input.step === "welcome" || input.step === "password") return "hidden";
  return input.secretShowing ? "held" : "offered";
}

/** Going back also leaves the page the secret is on, so it is held in the same way. */
export const mayLeavePage = (secretShowing: boolean): boolean => !secretShowing;
