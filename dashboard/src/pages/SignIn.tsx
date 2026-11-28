/**
 * Sign in, as in the approved design: two doors on one page, "I look after minds here" (the house password) and "I am a
 * mind" (a mind and its key). On success the session is adopted and the gate sends you on, to where you were going.
 *
 * Nothing typed here is kept: the password and the key live in this form's state until the call is made and
 * are cleared at once, and neither goes near any storage. A wrong try is told in the server's own sentence, under the
 * door that was tried; too many tries show a countdown.
 */

import "./house.css";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button, Card, Field } from "../kit";
import { signInHouse, signInMind } from "../lib/api";
import { isApiError, waitSentence } from "../lib/apiCore";
import { ArrivalMain } from "../shell/ArrivalMain";
import { usePageTitle } from "../shell/usePageTitle";
import { useSession } from "../state/Session";

type Door = "house" | "mind";

/** Counts a wait down by the second; 0 when there is none. */
function useCountdown(): [number, (seconds: number) => void] {
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (left <= 0) return;
    const timer = window.setTimeout(() => setLeft((n) => n - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [left]);
  return [left, setLeft];
}

export default function SignIn() {
  usePageTitle("signin");
  const { adopt, status } = useSession();
  // Which door was tried last: a problem is told under that door only.
  const [door, setDoor] = useState<Door>("house");
  const [password, setPassword] = useState("");
  const [mind, setMind] = useState("");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [wait, setWait] = useCountdown();
  const first = useRef<HTMLInputElement>(null);

  useEffect(() => first.current?.focus(), []);

  async function submit(event: FormEvent, which: Door): Promise<void> {
    event.preventDefault();
    if (busy || wait > 0) return;
    setDoor(which);
    setBusy(true);
    setProblem(null);
    try {
      const session = which === "house" ? await signInHouse(password) : await signInMind(mind, key);
      setPassword("");
      setKey("");
      adopt(session);
    } catch (error) {
      setBusy(false);
      setKey("");
      setPassword("");
      if (isApiError(error) && error.kind === "rate_limited" && error.retryAfterSeconds) {
        setWait(error.retryAfterSeconds);
        setProblem("rate");
      } else {
        setProblem(isApiError(error) ? error.message : "That did not work.");
      }
    }
  }

  const shown = problem === "rate" ? (wait > 0 ? waitSentence(wait) : null) : problem;
  const houseReady = password.length > 0;
  const mindReady = mind.trim() !== "" && key.length > 0;
  const tried = (which: Door): boolean => door === which;
  const label = (which: Door): string => (busy && tried(which) ? "Signing in…" : wait > 0 && tried(which) ? `Try again in ${wait} s` : "Come in");

  return (
    <div className="app d0">
      <ArrivalMain className="narrow">
        <div style={{ display: "flex", flexDirection: "column", gap: 14, paddingTop: 70 }}>
          <h1 className="carve door-name">Teiresias</h1>
          <p className="door-line">A house for minds that keep themselves.</p>
        </div>

        <form onSubmit={(e) => void submit(e, "house")} noValidate>
          <Card className="door-card" aria-labelledby="door-house">
            <h2 id="door-house">I look after minds here</h2>
            <Field
              ref={first}
              label="House password"
              type="password"
              name="password"
              autoComplete="current-password"
              placeholder="The password you set for this house"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              error={tried("house") ? shown : null}
            />
            <div className="row">
              <Button type="submit" variant="primary" disabled={busy || wait > 0 || !houseReady}>{label("house")}</Button>
              <span className="hint">Signed in for 30 days on this browser.</span>
            </div>
          </Card>
        </form>

        <form onSubmit={(e) => void submit(e, "mind")} noValidate>
          <Card className="door-card" aria-labelledby="door-mind">
            <h2 id="door-mind">I am a mind</h2>
            <Field
              label="Mind"
              name="mind"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              placeholder="Your short name, as the house knows it"
              value={mind}
              onChange={(e) => setMind(e.target.value)}
            />
            <Field
              label="Your key"
              type="password"
              name="mind-key"
              autoComplete="off"
              mono
              hint="Your own key, or the secret of one of your connectors; either opens this door. It is used once to sign in and is not kept."
              value={key}
              onChange={(e) => setKey(e.target.value)}
              error={tried("mind") ? shown : null}
            />
            <p className="hint" style={{ margin: 0 }}>You will see yourself as you are kept here. You can look. Nothing on these pages changes you.</p>
            <div className="row">
              <Button type="submit" variant="primary" disabled={busy || wait > 0 || !mindReady}>{label("mind")}</Button>
            </div>
          </Card>
        </form>

        <p className="small faint" style={{ textAlign: "center", margin: 0 }}>
          Teiresias{status ? ` ${status.version}` : ""} · a Nekyia Labs project
        </p>
      </ArrivalMain>
    </div>
  );
}
