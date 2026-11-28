/** Step 2: the setup code and the house password, as blanks in sentences. Markup only; the logic is in usePasswordStep. */

import { useEffect, useId, useRef } from "react";
import { Button } from "../../kit";
import { CODE_CHARS, NO_CODE_WORDS, cleanCode } from "../../lib/setup/password";
import { Aside, Blank, Quiet2, Row, Say, rise } from "./desk";
import { usePasswordStep } from "./usePasswordStep";

export function Password({ onBack, onDone }: { onBack: () => void; onDone: () => void }) {
  const p = usePasswordStep(onDone);
  const id = useId();
  const codeBlank = useRef<HTMLInputElement | null>(null);
  // A wrong code: the cursor goes back to it.
  const { codeRefusals } = p;
  useEffect(() => {
    if (codeRefusals > 0) codeBlank.current?.focus();
  }, [codeRefusals]);
  const codeRight = cleanCode(p.code).length === CODE_CHARS;
  const codeNote = p.codeProblem ?? (p.noCode ? NO_CODE_WORDS : codeRight ? "Three groups of four, as printed. It works once." : "Three groups of four letters and numbers, as your terminal printed it.");
  const passwordNote = p.check.passwordProblem ?? p.check.againProblem ?? (p.check.good ? "They match, and it is long enough." : "At least 12 characters. A few words you will remember works well.");
  return (
    <form className="desk" onSubmit={(e) => void p.submit(e)} noValidate>
      <div className="stack">
        <Say as="h1" line={0}>First, a password for the house, <Quiet2>so only you can open it.</Quiet2></Say>
        <Say line={1}>
          The code your terminal showed is{" "}
          <Blank label="Setup code" name="setup-code" inputRef={codeBlank} mono min={14} value={p.code} onChange={p.setCode} autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="ABCD-EFGH-JKLM" invalid={Boolean(p.codeProblem)} describedBy={`${id}-code`} autoFocus />.
        </Say>
        <Say line={2}>
          The password will be{" "}
          <Blank label="Password" name="new-password" type="password" min={8} value={p.password} onChange={p.setPassword} autoComplete="new-password" describedBy={`${id}-pw`} invalid={Boolean(p.check.passwordProblem)} />,{" "}
          <Quiet2>and again,</Quiet2>{" "}
          <Blank label="Password again" name="new-password-again" type="password" min={8} value={p.again} onChange={p.setAgain} autoComplete="new-password" describedBy={`${id}-pw`} invalid={Boolean(p.check.againProblem)} />.
        </Say>
        <Aside line={3} label="About the code and the password">
          <Row
            k="Code"
            id={`${id}-code`}
            tone={p.codeProblem ? "bad" : p.noCode ? "warn" : undefined}
            alert={Boolean(p.codeProblem)}
            mark={p.codeProblem ? "!" : codeRight ? "✓" : "…"}
            markTone={p.codeProblem ? "bad" : codeRight ? "ok" : undefined}
            action={p.noCode ? <Button small onClick={p.recheck}>Check again</Button> : undefined}
          >
            {codeNote}
          </Row>
          <Row k="Password" id={`${id}-pw`} tone={p.check.passwordProblem || p.check.againProblem ? "warn" : undefined} mark={p.check.good ? "✓" : "…"} markTone={p.check.good ? "ok" : undefined}>
            {passwordNote}
          </Row>
          <Row k="Who uses it">Only you, to open this dashboard. Your AI apps never see it; each mind gets its own connector later.</Row>
          {p.problem && <Row k="Problem" tone="bad" alert mark="!" markTone="bad">{p.problem}</Row>}
        </Aside>
        <span className="small faint rise" style={rise(4)}>
          Lost the code? Run <kbd>teiresias status</kbd> on the computer Teiresias runs on, or <kbd>teiresias setup-code --new</kbd> for a fresh one.
        </span>
        <div className="row rise" style={rise(5)}>
          <Button onClick={onBack}>Back</Button>
          <Button type="submit" variant="primary" disabled={p.busy || !p.check.ready}>{p.busy ? "Setting…" : "Set the password"}<span aria-hidden="true">→</span></Button>
        </div>
      </div>
    </form>
  );
}
