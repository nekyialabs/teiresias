/**
 * The frame every page of the first-run guide sits in: the house's name, how far along it is ("3 of 7"), and (after
 * the password) a plain way to leave the rest for later. Markup only; what it is given is decided in Setup.tsx.
 * The page takes the first mind's colour (--mind) once it has one, for the fill line, the quiet dot and the ending's glow.
 */

import type { CSSProperties, ReactNode } from "react";
import { counterLine } from "../../lib/setup/words";
import { STEPS, type StepId } from "../../lib/setup/state";
import { Fill } from "./desk";

export function SetupFrame({
  step,
  tint,
  onLeave,
  leaveHeld,
  leaving,
  children,
}: {
  step: StepId;
  /** The mind's colour as custom properties (lib/hues.ts `hueVars`), once it is known. */
  tint?: CSSProperties;
  /** Present from the database step on: leave the rest for later. */
  onLeave?: () => void;
  /** A secret is on the page (shown once): leaving would lose it, so it waits until the person says they have it. */
  leaveHeld?: boolean;
  leaving?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="app col" style={tint}>
      <header className="deskbar">
        <span className="brand">Teiresias · setting up the house</span>
        <span className="grow" />
        {onLeave && (
          <>
            <button type="button" className="linkish" onClick={onLeave} disabled={leaving || leaveHeld} aria-describedby={leaveHeld ? "leave-held" : undefined}>
              {leaving ? "Leaving…" : "Leave the rest for later"}
            </button>
            {leaveHeld && <span id="leave-held" className="sr-only">Not yet: say you have saved the secret first.</span>}
          </>
        )}
        {step === "welcome" && <span className="mono small faint">{counterLine(step)}</span>}
      </header>
      {step !== "welcome" && (
        <div className="deskfill">
          <Fill at={STEPS.indexOf(step)} total={STEPS.length} name="Setup progress" />
        </div>
      )}
      <main className="main">{children}</main>
    </div>
  );
}
