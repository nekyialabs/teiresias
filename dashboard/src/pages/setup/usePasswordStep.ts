/**
 * Step 2's data and logic: the setup code and the house password, the checks before a call is wasted, the call, and
 * what the answer means. No markup. The fields are cleared when the call has worked (the password leaves the page); a
 * call that was refused leaves what was typed where it is, so a wrong code costs one field, not three. (Nothing here
 * is kept anywhere but in these fields.)
 */

import { useState, type FormEvent } from "react";
import { isApiError } from "../../lib/apiCore";
import { setHousePassword } from "../../lib/setup/calls";
import { checkPasswordForm, groupCode } from "../../lib/setup/password";
import { useSession } from "../../state/Session";

export function usePasswordStep(onDone: () => void) {
  const { adopt, status, refreshStatus } = useSession();
  const [code, setCodeText] = useState("");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [touched, setTouched] = useState({ password: false, again: false });
  const [busy, setBusy] = useState(false);
  // The server's sentence, and which field it is about: a wrong code is 403, anything else is general.
  const [codeProblem, setCodeProblem] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // Counts the refusals that were about the code: the page puts the cursor back in that field each time.
  const [codeRefusals, setCodeRefusals] = useState(0);

  const check = checkPasswordForm({ code, password, again }, touched);
  /** The server has no code to type: a house made before the code existed. */
  const noCode = status?.codeNeeded === true && status.codeIssued === false;

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (busy || !check.ready) return;
    setBusy(true);
    setProblem(null);
    setCodeProblem(null);
    try {
      const session = await setHousePassword(code, password);
      setPassword("");
      setAgain("");
      setCodeText("");
      adopt(session, { startedGuide: true });
      onDone();
    } catch (error) {
      setBusy(false);
      const sentence = isApiError(error) ? error.message : "That did not work.";
      if (isApiError(error) && error.status === 403) {
        setCodeProblem(sentence);
        setCodeRefusals((n) => n + 1);
      } else setProblem(sentence);
      // Whatever was refused stays to be corrected: the code, and the password the person has just typed twice.
    }
  }

  return {
    code,
    setCode: (typed: string) => { setCodeText(groupCode(typed)); setCodeProblem(null); },
    password,
    setPassword: (v: string) => { setPassword(v); setTouched((t) => ({ ...t, password: true })); },
    again,
    setAgain: (v: string) => { setAgain(v); setTouched((t) => ({ ...t, again: true })); },
    check,
    busy,
    codeProblem,
    codeRefusals,
    problem,
    noCode,
    /** Ask the server again whether a code has been made (after `teiresias setup-code --new`). */
    recheck: refreshStatus,
    submit,
  };
}
