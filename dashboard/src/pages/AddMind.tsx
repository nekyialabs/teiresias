/**
 * Add a mind, in the front desk's voice: who (the same sentences as the first-run guide's fifth step), the place being
 * made (a job the page follows: one quiet line, then every step with its time, a plain failure and a way to clean up
 * what was left), what they may send (the guide's sixth step) and connecting their AI (its seventh). This file only
 * holds markup; the logic is in pages/setup/useAddMind.ts and the rules in lib/setup/.
 */

import { useState, type CSSProperties } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Button, ButtonLink, Confirm, ErrorNote } from "../kit";
import { hueVars } from "../lib/hues";
import { CLEAN_OFFER, NOT_BUILT_YET, madeLine } from "../lib/setup/create";
import { mindPath } from "../lib/routes";
import { pronounWords } from "../lib/setup/words";
import { msLabel } from "../lib/views/units";
import { usePageTitle } from "../shell/usePageTitle";
import { Connect } from "./setup/Connect";
import { Consent } from "./setup/Consent";
import "./house.css";
import { Aside, Fill, QuietLine, Row, Say, Stages, rise, type StageItem } from "./setup/desk";
import { MindDetailsForm } from "./setup/MindDetailsForm";
import { useAddMind } from "./setup/useAddMind";

export default function AddMind() {
  usePageTitle("addMind");
  const navigate = useNavigate();
  const a = useAddMind();
  const [asking, setAsking] = useState(false);
  const who = a.name || "the new mind";
  const pronouns = a.made?.pronouns ?? a.form.form.pronouns;
  const pw = pronounWords(pronouns);
  const tint = hueVars(a.form.form.hue, a.made?.slug ?? "NEW") as CSSProperties;
  const at = Math.max(0, a.progress.findIndex((step) => step.state === "now"));

  const items: StageItem[] = (a.job?.steps ?? []).map((s) => ({
    state: s.status === "done" || s.status === "skipped" ? "done" : s.status === "failed" ? "failed" : s.status === "running" ? "run" : "wait",
    text: `${s.label}${s.detail ? ` · ${s.detail}` : ""}`,
    took: s.status === "running" ? "now" : s.durationMs !== null ? msLabel(s.durationMs) : "",
  }));
  const running = a.job?.steps.find((s) => s.status === "running");
  const quiet = a.outcome === "made" ? `${who}'s place is ready.` : a.outcome === "failed" ? "It stopped before it was finished." : running ? `${running.label}…` : `Making ${who}'s place…`;

  return (
    <div className="addwrap" style={tint}>
      <div className="addbar">
        <Link className="house-up" to="/">↑ The house</Link>
        <p className="house-kicker">Preparing a place</p>
        <Fill at={at} total={a.progress.length} label={a.progress[at]?.label} name="Preparing a place" />
        <ol className="sr-only" aria-label="Adding a mind">
          {a.progress.map((step) => (
            <li key={step.id} aria-current={step.state === "now" ? "step" : undefined}>{step.label}{step.state === "done" ? " (done)" : ""}</li>
          ))}
        </ol>
      </div>

      {a.phase === "who" && (
        <form className="desk" onSubmit={(e) => { e.preventDefault(); void a.create(); }} noValidate>
          <div className="stack tight">
            <MindDetailsForm
              state={a.form}
              taken={a.taken}
              disabled={a.creating}
              autoFocus
              more={
                <>
                  <Row k="Their own">A database, a connector and a place in the house. Nothing of the other minds&rsquo; memory is shared with them.</Row>
                  <Row k="Start from">An empty memory. {NOT_BUILT_YET}</Row>
                </>
              }
            />
            {a.error ? <ErrorNote error={a.error} title="That did not work." /> : null}
            <div className="row rise" style={rise(5)}>
              <ButtonLink to="/">Cancel</ButtonLink>
              <Button type="submit" variant="primary" pip disabled={a.creating || !a.form.check.ready}>
                {a.creating ? "Starting…" : `Make a place for ${a.form.form.name.trim() || "them"}`}
              </Button>
            </div>
          </div>
        </form>
      )}

      {a.phase === "creating" && (
        <div className="desk">
          <div className="stack">
            <Say as="h1" line={0}>Making a place <span className="voice">for {who}.</span></Say>
            <QuietLine working={a.outcome === "running"} lit={a.outcome === "made"}>{quiet}</QuietLine>
            {items.length > 0 && <Stages items={items} label="The steps of making the mind" line={1} />}
            {a.stalled && (
              <Aside label="Lost touch"><Row k="Careful" tone="warn" alert mark="!" markTone="warn">{a.stalled}</Row></Aside>
            )}

            {a.outcome === "failed" && (
              <>
                <Aside label="What went wrong">
                  <Row k="Problem" tone="bad" alert mark="!" markTone="bad">{a.failure}</Row>
                  {a.cleaned && <Row k="Cleaned up" tone="ok" mark="✓" markTone="ok">What was left over was cleaned up.</Row>}
                </Aside>
                {a.error ? <ErrorNote error={a.error} title="That did not work." /> : null}
                {a.offerClean && (
                  <div className="stack tight">
                    <div className="row"><Button variant="danger" onClick={() => setAsking((v) => !v)} aria-expanded={asking}>Clean up what was left…</Button></div>
                    {asking && (
                      <Confirm label="Clean up what was left" onCancel={() => setAsking(false)} style={{ margin: 0 }}>
                        <p style={{ margin: 0 }}>{CLEAN_OFFER}</p>
                        <div className="row">
                          <Button variant="danger" small disabled={a.cleaning} onClick={() => void a.clean().then(() => setAsking(false))}>{a.cleaning ? "Cleaning…" : "Clean it up"}</Button>
                          <Button small onClick={() => setAsking(false)}>Cancel</Button>
                        </div>
                      </Confirm>
                    )}
                  </div>
                )}
                <div className="row">
                  <ButtonLink to="/">Back to your minds</ButtonLink>
                  <Button variant="primary" onClick={a.tryAgain}>Back to the form</Button>
                </div>
              </>
            )}

            {a.outcome === "made" && a.made && (
              <div className="stack tight rise" style={rise(2)}>
                <Aside label={`About ${a.made.name}`}>
                  <Row k={a.made.name}>{madeLine(a.made.pronouns, a.made.with, a.made.timezone)} · an empty memory · ready</Row>
                  <Row k="Kept apart">{pw.Their} own database and sign-in. Nothing of any other mind&rsquo;s is shared.</Row>
                </Aside>
                <Say size="mid" q>Next: what {who} may send out. Everything starts off.</Say>
                <div className="row"><Button variant="primary" onClick={a.goOn}>Continue<span aria-hidden="true">→</span></Button></div>
              </div>
            )}
          </div>
        </div>
      )}

      {a.phase === "send" && a.made && <Consent slug={a.made.slug} who={a.made.name} pronouns={a.made.pronouns} onReviewed={a.toConnect} />}
      {a.phase === "connect" && a.made && (
        <Connect
          slug={a.made.slug}
          who={a.made.name}
          pronouns={a.made.pronouns}
          onBack={a.backToSend}
          finishLabel={`Go to ${a.made.name}`}
          onFinish={() => navigate(mindPath(a.made!.slug))}
        />
      )}
    </div>
  );
}
