/**
 * The first-run guide, seven steps: welcome, password, database, Cloudflare (optional), your first mind, what it may
 * send, connect your AI. This file only holds which step is showing and moves between them; each step is its own
 * component in pages/setup/ with its data and logic in a hook beside it (and the rules in lib/setup/), so the look of a
 * step can be replaced without touching what it does.
 *
 * Where it opens is decided by the server (GET /api/admin/setup, from the house's own state), never by anything kept in
 * the browser, so a reload or a closed tab lands on the right step. Before the password only the welcome and the
 * password are reachable; after it, the rest are signed-in steps (the gate lets the house in while the guide is open,
 * lib/gate.ts), and the guide can be left for later from any of them.
 */

import { startTransition, useState, type CSSProperties } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { markProgress } from "../lib/setup/calls";
import { finishGuide } from "../lib/setup/finish";
import { leaveState } from "../lib/setup/leave";
import { canGoBack, firstMindName, nextStep, openingStep, previousStep, type StepId } from "../lib/setup/state";
import { hueVars } from "../lib/hues";
import { mindPath } from "../lib/routes";
import { usePageTitle } from "../shell/usePageTitle";
import { useSession } from "../state/Session";
import { Cloudflare } from "./setup/Cloudflare";
import { Connect } from "./setup/Connect";
import { Consent } from "./setup/Consent";
import { Database } from "./setup/Database";
import { FirstMind } from "./setup/FirstMind";
import { SetupFrame } from "./setup/Frame";
import type { GuideHandle } from "./setup/guideHandle";
import { Password } from "./setup/Password";
import { Welcome } from "./setup/Welcome";

export default function Setup() {
  usePageTitle("setup");
  const navigate = useNavigate();
  const { status, session, guide, reloadGuide, applyGuide } = useSession();
  const passwordSet = status?.passwordSet ?? false;
  const state = guide.state;
  // Chosen once, from the server's answer when the page opens; after that the person's own moves decide.
  const [step, setStep] = useState<StepId>(() => openingStep(passwordSet, state?.step ?? null));
  const [leaving, setLeaving] = useState(false);
  // A connector's secret is on the page (shown once): leaving would lose it.
  const [secretShowing, setSecretShowing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const handle: GuideHandle = { reload: reloadGuide, apply: applyGuide };
  const who = firstMindName(state);
  // The first mind's short name, as the server holds it (empty until the guide has been read).
  const slug = state?.mind.slug ?? "";
  const go = (to: StepId | null): void => { if (to) setStep(to); };
  const next = (): void => go(nextStep(step));
  const back = canGoBack(step, passwordSet) ? (): void => go(previousStep(step)) : undefined;

  /** Say the guide is over (finished, or left for later) and go where the person is going. Home does not send them back. */
  async function end(to: string): Promise<void> {
    setLeaving(true);
    setProblem(null);
    try {
      // Both moves at once (lib/setup/finish.ts): on its own the guide closing reaches the gate first, and the gate sends
      // the person home from /setup before the page they chose.
      await finishGuide({ finish: () => markProgress("finished"), batch: startTransition, apply: applyGuide, navigate }, to);
    } catch (error) {
      setLeaving(false);
      setProblem(error instanceof Error ? error.message : "That did not work.");
    }
  }

  // A signed-in house whose guide is over has nothing to do here (the gate says the same; this is for the instant before it does).
  // (Not while the page itself is taking the person somewhere: it has just ended the guide and is on its way.)
  if (!leaving && passwordSet && session?.kind === "house" && state && !state.open) return <Navigate to="/" replace />;

  const afterPassword = passwordSet && session?.kind === "house";
  const leave = leaveState({ afterPassword, step, secretShowing });
  return (
    <SetupFrame
      step={step}
      tint={state?.mind.detailed ? (hueVars(state.mind.hue, slug) as CSSProperties) : undefined}
      onLeave={leave === "hidden" ? undefined : () => void end("/")}
      leaveHeld={leave === "held"}
      leaving={leaving}
    >
      {problem && <p className="red small" role="alert" style={{ margin: "0 auto", maxWidth: 820, width: "100%" }}>{problem}</p>}
      {step === "welcome" && <Welcome version={status?.version} onBegin={() => go(passwordSet ? "database" : "password")} />}
      {step === "password" && <Password onBack={() => go("welcome")} onDone={() => go("database")} />}
      {step === "database" && <Database onDone={next} />}
      {step === "cloudflare" && <Cloudflare state={state} onBack={back} onDone={next} guide={handle} />}
      {step === "mind" && <FirstMind state={state} onBack={back} onDone={next} guide={handle} />}
      {step === "consent" && (
        <Consent
          slug={slug}
          who={who}
          pronouns={state?.mind.pronouns}
          onBack={back}
          onReviewed={async () => {
            applyGuide(await markProgress("consent-reviewed"));
            next();
          }}
        />
      )}
      {step === "connect" && (
        <Connect
          slug={slug}
          who={who}
          pronouns={state?.mind.pronouns}
          onBack={back}
          onSecret={setSecretShowing}
          finishing={leaving}
          finishLabel={`Finish and go to ${who}`}
          onFinish={() => void end(mindPath(slug))}
        />
      )}
    </SetupFrame>
  );
}
