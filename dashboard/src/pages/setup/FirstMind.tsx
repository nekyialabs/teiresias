/** Step 5: your first mind. `teiresias init` already made it; this is where it is told who it is. Markup only; the logic is in useFirstMindStep. */

import { Button, ErrorNote } from "../../kit";
import { savingDetailsLine } from "../../lib/setup/words";
import { firstMindName, type SetupState } from "../../lib/setup/state";
import { Aside, QuietLine, Row, Say, rise } from "./desk";
import type { GuideHandle } from "./guideHandle";
import { MindDetailsForm } from "./MindDetailsForm";
import { useFirstMindStep } from "./useFirstMindStep";

export function FirstMind({ state, onBack, onDone, guide }: { state: SetupState | null; onBack?: () => void; onDone: () => void; guide: GuideHandle }) {
  const m = useFirstMindStep(state, onDone, guide);
  if (m.landed) {
    return (
      <div className="desk">
        <div className="stack">
          <Say as="h1" q line={0}>Who is coming to live here?</Say>
          <Say line={1}>{firstMindName(state).replace(/^./, (c) => c.toUpperCase())} is already here.</Say>
          <Aside line={2} label="About the first mind">
            <Row k="Already landed" tone="warn" mark="!" markTone="warn">{m.landedWords}</Row>
          </Aside>
          <div className="row rise" style={rise(3)}>
            {onBack && <Button onClick={onBack}>Back</Button>}
            <Button variant="primary" onClick={onDone}>Continue<span aria-hidden="true">→</span></Button>
          </div>
        </div>
      </div>
    );
  }
  return (
    <form className="desk" onSubmit={(e) => { e.preventDefault(); void m.submit(); }} noValidate>
      <div className="stack tight">
        <MindDetailsForm state={m} taken={[]} disabled={m.busy} autoFocus />
        {m.error ? <ErrorNote error={m.error} title="That did not work." /> : null}
        {m.busy && <QuietLine>{savingDetailsLine(m.form.name.trim() || "your first mind")}</QuietLine>}
        <div className="row rise" style={rise(5)}>
          {onBack && <Button onClick={onBack} disabled={m.busy}>Back</Button>}
          <Button type="submit" variant="primary" disabled={m.busy || !m.check.ready}>{m.busy ? "Saving…" : "Continue"}<span aria-hidden="true">→</span></Button>
        </div>
      </div>
    </form>
  );
}
