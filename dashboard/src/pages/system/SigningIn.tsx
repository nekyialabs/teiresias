/**
 * Signing in, on the System page: change the house password (the old one and a new one of 12 characters or
 * more) and sign out everywhere. Nothing typed is kept: the three fields live in this form's state until the
 * call is made and are cleared at once, and none goes near any storage.
 */

import { useState, type FormEvent } from "react";
import { Button, Confirm, ErrorNote, Field, Note } from "../../kit";
import { changePassword, signOutEverywhere } from "../../lib/views/calls";
import { MIN_PASSWORD, checkPasswordChange } from "../../lib/views/system";
import { useSession } from "../../state/Session";
import { useDoing } from "../settings/useDoing";

export function SigningIn() {
  const { reload } = useSession();
  const doing = useDoing();
  const [form, setForm] = useState(false);
  const [asking, setAsking] = useState(false);
  const [oldPassword, setOld] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [touched, setTouched] = useState({ next: false, again: false });
  const [done, setDone] = useState<string | null>(null);
  const check = checkPasswordChange(oldPassword, next, again, touched);

  const clear = (): void => {
    setOld("");
    setNext("");
    setAgain("");
    setTouched({ next: false, again: false });
  };

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    setTouched({ next: true, again: true });
    if (!check.ok) return;
    const answer = await doing.run("password", () => changePassword(oldPassword, next));
    // The old password is not kept in the page whatever the answer was; the new ones go once it has worked.
    if (!answer.ok) {
      setOld("");
      return;
    }
    clear();
    setDone(answer.value ?? "The password was changed.");
    setForm(false);
  }

  async function everywhere(): Promise<void> {
    const answer = await doing.run("everywhere", () => signOutEverywhere());
    if (!answer.ok) return;
    // The server ended this session too: asking who is looking now sends the page to the door.
    reload();
  }

  return (
    <section className="house-block" aria-labelledby="si-h">
      <h3 className="label" id="si-h">House password</h3>
      {done && <Note role="status">{done}</Note>}
      {doing.error ? <ErrorNote error={doing.error} title="That did not work." /> : null}
      <div className="row">
        <Button small onClick={() => { setForm((f) => !f); setAsking(false); doing.clear(); setDone(null); clear(); }} aria-expanded={form}>Change password</Button>
        <Button small onClick={() => { setAsking((a) => !a); setForm(false); doing.clear(); }} aria-expanded={asking}>Sign out everywhere</Button>
      </div>

      {form && (
        <form className="col" onSubmit={(e) => void submit(e)} aria-label="Change the house password">
          <Field label="Current password" type="password" autoComplete="current-password" value={oldPassword} onChange={(e) => setOld(e.target.value)} error={touched.next && check.old ? check.old : null} />
          <Field
            label="New password"
            type="password"
            autoComplete="new-password"
            value={next}
            onChange={(e) => { setNext(e.target.value); setTouched((t) => ({ ...t, next: true })); }}
            hint={`At least ${MIN_PASSWORD} characters. A few words together is easier to remember than symbols.`}
            error={check.next}
          />
          <Field
            label="New password again"
            type="password"
            autoComplete="new-password"
            value={again}
            onChange={(e) => { setAgain(e.target.value); setTouched((t) => ({ ...t, again: true })); }}
            error={check.again}
          />
          <div className="row">
            <Button type="submit" variant="primary" small disabled={doing.busy !== null}>{doing.busy === "password" ? "Changing…" : "Change password"}</Button>
            <Button small onClick={() => { setForm(false); clear(); }}>Cancel</Button>
          </div>
          <span className="small faint">Other browsers signed in with the old password are signed out. This one stays in.</span>
        </form>
      )}

      {asking && (
        <Confirm label="Sign out everywhere" onCancel={() => setAsking(false)} style={{ margin: 0 }}>
          <Note tone="amber" icon="!">
            <strong>Sign out everywhere?</strong> Every browser signed in to this house is signed out, this one too. You will need the house password to come back. Nothing is changed in any mind.
          </Note>
          <div className="row">
            <Button small variant="primary" disabled={doing.busy !== null} onClick={() => void everywhere()}>{doing.busy === "everywhere" ? "Signing out…" : "Sign out everywhere"}</Button>
            <Button small disabled={doing.busy !== null} onClick={() => setAsking(false)}>Cancel</Button>
          </div>
        </Confirm>
      )}
      <p className="hint" style={{ margin: 0 }}>Minds sign in with their own key, never the house password.</p>
    </section>
  );
}
