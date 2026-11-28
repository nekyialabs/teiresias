/** Step 6 (and the middle step of Add a mind): what a mind may send out, a sentence each. Markup only; the logic is in useConsentStep. */

import { useId } from "react";
import { Button, Chip, ErrorNote } from "../../kit";
import { needsAccountWords } from "../../lib/setup/consent";
import { chosenSendNote, pronounWords, savingReviewLine, savingSwitchLine, sendSays, skippedSendNote, upperFirst } from "../../lib/setup/words";
import { Aside, QuietLine, Quiet2, Row, Say, rise } from "./desk";
import { useConsentStep } from "./useConsentStep";

export function Consent({
  slug,
  who,
  pronouns,
  onBack,
  onReviewed,
  nextLabel = "Continue",
}: {
  slug: string;
  who: string;
  /** How the mind is spoken of ("she/her"); "they" when it is not known. */
  pronouns?: string | null;
  onBack?: () => void;
  /** Called when the person goes on; the guide notes there that the switches were looked at. */
  onReviewed: () => Promise<void> | void;
  nextLabel?: string;
}) {
  const c = useConsentStep(slug, onReviewed);
  const pw = pronounWords(pronouns);
  const noAccount = c.cloudflareConfigured === false;
  const busyRow = c.rows.find((row) => row.key === c.busy);
  const quiet = c.busy === "review" ? savingReviewLine(who) : busyRow ? savingSwitchLine(busyRow.name) : null;
  return (
    <div className="desk">
      <div className="stack tight">
        <Say as="h1" line={0}>
          {upperFirst(who)} will live here.{" "}
          <Quiet2>A few things work better if a little of {pw.their} text goes to a model at Cloudflare and the answer comes straight back. Teiresias keeps nothing there.</Quiet2>
        </Say>
        {c.state === "loading" && <QuietLine>Reading {who}&rsquo;s switches…</QuietLine>}
        {c.state === "error" && <ErrorNote error={c.loadError} title="The switches could not be read." onRetry={c.reloadMind} />}
        {c.state === "ready" && (
          <div className="sends rise" style={rise(1)} role="group" aria-label="What may leave this computer">
            {c.rows.map((row) => (
              <div key={row.key}>
                <SendRow
                  name={row.name}
                  sentence={`${pw.They} ${sendSays(row.key, who)}`}
                  what={row.says(who)}
                  model={row.model}
                  on={row.on}
                  disabled={!row.available || c.busy !== null}
                  onChange={(next) => void c.flip(row.key, next)}
                />
                {row.on && noAccount && (
                  <Aside label="Needs an account"><Row k="Not yet" tone="warn" mark="!" markTone="warn">{needsAccountWords}</Row></Aside>
                )}
              </div>
            ))}
          </div>
        )}
        {c.error ? <ErrorNote error={c.error} title="That did not work." /> : null}
        <span className="small faint rise" style={rise(2)}>
          {noAccount ? skippedSendNote(who) : chosenSendNote(who, pw.their)}
        </span>
        {quiet && <QuietLine>{quiet}</QuietLine>}
        <div className="row rise" style={rise(3)}>
          {onBack && <Button onClick={onBack} disabled={c.busy !== null}>Back</Button>}
          <Button variant="primary" onClick={() => void c.review()} disabled={c.state !== "ready" || c.busy !== null}>{c.busy === "review" ? "Working…" : nextLabel}<span aria-hidden="true">→</span></Button>
        </div>
      </div>
    </div>
  );
}

/** One switch with its sentence: grey while off, and the switch named for a screen reader by what it is. */
function SendRow({ name, sentence, what, model, on, disabled, onChange }: { name: string; sentence: string; what: string; model: string; on: boolean; disabled: boolean; onChange: (next: boolean) => void }) {
  const id = useId();
  return (
    <div className="sendrow">
      <button type="button" role="switch" className="switch" aria-checked={on} aria-label={name} aria-describedby={`${id}-s ${id}-w`} disabled={disabled} onClick={() => onChange(!on)} />
      <div className="words">
        <span className={on ? "s on" : "s"} id={`${id}-s`}>{sentence}</span>
        <span className="small muted" id={`${id}-w`}>{what}</span>
      </div>
      <Chip tone="plain" tag>{model}</Chip>
    </div>
  );
}
