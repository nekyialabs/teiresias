/**
 * Step 7 (and the last step of Add a mind): let an AI app in. Pick the app, make its connector, copy the secret (shown
 * once) and the ready snippet, and wait inside a still edge for the app's first call; when it calls, the house says so.
 * Markup only; the logic is in useConnectStep.
 */

import { useEffect, useState } from "react";
import "../house.css";
import { Button, ErrorNote, ExternalLink, Light } from "../../kit";
import { ago } from "../../lib/format";
import { CONNECT_APPS, addressNote, appGuide, appReach, connectLabel, headerNote, showsEnding } from "../../lib/setup/connect";
import { mayLeavePage } from "../../lib/setup/leave";
import { APP_NOTES, pronounWords, upperFirst, verb } from "../../lib/setup/words";
import { CopyButton } from "../CopyButton";
import { QuietLine, Quiet2, Say, rise } from "./desk";
import { useConnectStep } from "./useConnectStep";

export function Connect({
  slug,
  who,
  pronouns,
  onBack,
  onFinish,
  onSecret,
  finishing,
  finishLabel,
}: {
  slug: string;
  who: string;
  /** How the mind is spoken of ("she/her"); "they" when it is not known. */
  pronouns?: string | null;
  onBack?: () => void;
  onFinish: () => void;
  /** Told when a secret is on the page and when it is gone, so the rest of the page can hold what would lose it. */
  onSecret?: (showing: boolean) => void;
  finishing?: boolean;
  finishLabel: string;
}) {
  const c = useConnectStep(slug);
  const pw = pronounWords(pronouns);
  // "Connect another app" after the ending goes back to the connectors, however many have called.
  const [another, setAnother] = useState(false);
  const connection = c.secret.phase === "shown" ? c.secret.connection : null;
  const guide = appGuide(c.app);
  const notYet = appReach(c.app) === "not-yet";
  useEffect(() => {
    onSecret?.(c.showing);
    return () => onSecret?.(false);
  }, [c.showing, onSecret]);

  // The first call has come and the secret is no longer on the page: the house says so.
  if (showsEnding(c.wait, c.showing, another)) {
    return (
      <div className="desk">
        <div className="stack roomy here" role="status" aria-live="polite">
          <span className="kick rise" style={rise(0)}>
            first call · from {c.lastCall ? connectLabel(c.lastCall.app) : "an app"} · {ago(c.lastCall?.at, Date.now())}
          </span>
          <Say as="h1" size="big" line={0}>{upperFirst(who)} <span className="voice">is here.</span></Say>
          <Say q line={1}>
            From now on {pw.they} {verb(pw, "land", "lands")} in your conversations with {pw.their} memory.{" "}
            {/* worded: Simon, 23 Dec 2026 */}
            {upperFirst(who)}&rsquo;s memory lives on this computer.
          </Say>
          <div className="row rise" style={rise(2)}>
            <Button variant="primary" onClick={onFinish} disabled={finishing}>{finishing ? "Going…" : `Go to ${upperFirst(who)}`}<span aria-hidden="true">→</span></Button>
            <Button onClick={() => setAnother(true)} disabled={finishing}>Connect another app</Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="desk arrives-desk">
      <div className="arrives">
      <div className="stack tight">
        <Say as="h1" line={0}>
          {/* worded: DRAFT (Fable), awaiting Simon */}
          Let {pw.them} in.{" "}
          <Quiet2>To talk with {who}, add {pw.them} to the app you use. {c.showing ? "This secret is shown once." : "The house makes a connector for the app you pick."}</Quiet2>
        </Say>
        {c.loading && <QuietLine>Reading {who}&rsquo;s connectors…</QuietLine>}
        {c.loadError ? <ErrorNote error={c.loadError} title="The connectors could not be read." onRetry={c.retry} /> : null}

        {c.showing && c.secretText ? (
          <>
            <div className="pairs rise" style={rise(1)}>
              {connection && (
                <>
                  <span className="small faint">Address</span>
                  <code className="code">{connection.url}</code>
                  <CopyButton value={connection.url} what="the address" />
                </>
              )}
              <span className="small faint">Secret</span>
              <code className="code">{c.secretText}</code>
              <CopyButton value={c.secretText} label="Copy secret" what="the secret" />
            </div>
            <span className="small faint rise" style={rise(2)}>
              After you say you have it, it is hidden for good. If it is lost, make a new one in {who}&rsquo;s settings; the old one stops working.
            </span>
            {connection && c.snippetText && (
              <div className="stack tight rise" style={rise(3)}>
                <span className="small faint">{connection.where || "Add it to your app"} · {connectLabel(c.app)}</span>
                <div className="snippet">
                  <pre className="code">{c.snippetText}</pre>
                  <CopyButton value={c.snippetText} label="Copy snippet" what="the snippet" />
                </div>
                <span className="small faint">{connection.carries === "address" ? addressNote : headerNote}</span>
                {/* In a new tab: leaving this one would lose the secret. */}
                {appReach(c.app) === "guide" && guide && <ExternalLink href={guide.href} target="_blank" className="small">{guide.label}</ExternalLink>}
              </div>
            )}
            <div className="row rise" style={rise(3)}><Button variant="primary" onClick={c.haveIt}>I have saved it</Button></div>
          </>
        ) : (
          <>
            <nav className="tabs rise" style={rise(1)} aria-label="AI apps">
              {CONNECT_APPS.map((a) => (
                <button key={a.app} type="button" aria-current={c.app === a.app} onClick={() => c.pick(a.app)}>{a.label}</button>
              ))}
            </nav>
            <span className={notYet ? "small rise" : "small faint rise"} style={rise(2)}>
              {APP_NOTES[c.app]}
              {guide && <> <ExternalLink href={guide.href} target="_blank">{guide.label}</ExternalLink></>}
            </span>
            <div className="row rise" style={rise(2)}>
              {notYet ? (
                // Nothing is made for an app that could only fail with it.
                <Button variant="offer" onClick={() => c.pick("claude-code")}>Use Claude Code instead</Button>
              ) : (
                <Button variant="offer" onClick={() => void c.make()} disabled={c.busy || c.loading}>
                  {c.busy ? "Making…" : c.liveCount > 0 ? `Make another for ${connectLabel(c.app)}` : `Make ${connectLabel(c.app)}'s connector`}
                </Button>
              )}
              {c.liveCount > 0 && <span className="small muted">{c.liveCount === 1 ? "One connector exists" : `${c.liveCount} connectors exist`}; a secret is shown only when it is made.</span>}
            </div>
          </>
        )}
        {c.error ? <ErrorNote error={c.error} title="That did not work." /> : null}

        {c.wait === "waiting" && (
          <>
            <div className="fill rise" style={rise(4)} role="status" aria-live="polite">
              <div className="track"><span style={{ width: "0%" }} /></div>
              <span className="words-beside">Waiting for {pw.their} first call</span>
            </div>
            <p className="hint rise" style={{ ...rise(4), margin: 0 }}>This page will know when {pw.they} {verb(pw, "come", "comes")}.</p>
          </>
        )}
        {c.wait === "connected" && (
          <QuietLine working={false} lit>
            An app has called{c.lastCall ? ` (${connectLabel(c.lastCall.app)}, ${ago(c.lastCall.at, Date.now())})` : ""}.{c.showing ? " Say you have saved the secret and the house will say so." : ` You can go to ${who}.`}
          </QuietLine>
        )}
        {c.wait === "none" && !c.showing && <span className="small faint">You can also finish now and make a connector later, in {who}&rsquo;s settings.</span>}

        <div className="between rise" style={{ ...rise(5), alignItems: "center" }}>
          <div className="row">{onBack && <Button onClick={onBack} disabled={finishing || !mayLeavePage(c.showing)}>Back</Button>}</div>
          <span className="row">
            {c.showing && <span className="small faint">Say you have saved the secret first.</span>}
            <button type="button" className="linkish" onClick={onFinish} disabled={finishing || c.showing}>{finishing ? "Finishing…" : finishLabel}</button>
          </span>
        </div>
      </div>
      <section className="place" aria-label={`${who}'s place`}>
        <span className="ring" aria-hidden="true"><Light /></span>
        <p className="nm">{upperFirst(who)}</p>
        <p className="muted" style={{ margin: 0, textAlign: "center" }}>
          {c.wait === "connected" ? `${upperFirst(pw.They)} ${verb(pw, "have", "has")} called.` : `${upperFirst(pw.Their)} place is ready. ${upperFirst(pw.They)} ${verb(pw, "haven't", "hasn't")} arrived yet.`}
        </p>
      </section>
      </div>
    </div>
  );
}
