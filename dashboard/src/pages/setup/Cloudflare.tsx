/** Step 4: a Cloudflare account, optional, as blanks in a sentence. Markup only; the logic is in useCloudflareStep. */

import { useId } from "react";
import { Button, ErrorNote } from "../../kit";
import { COST_LINE } from "../../lib/setup/cloudflare";
import type { SetupState } from "../../lib/setup/state";
import { Aside, Blank, QuietLine, Quiet2, Row, Say, rise } from "./desk";
import type { GuideHandle } from "./guideHandle";
import { useCloudflareStep } from "./useCloudflareStep";

export function Cloudflare({ state, onBack, onDone, guide }: { state: SetupState | null; onBack?: () => void; onDone: () => void; guide: GuideHandle }) {
  const c = useCloudflareStep(state, onDone, guide);
  const busy = c.busy !== null;
  const id = useId();
  const testNote = c.tested ? c.tested.message : c.saved ? "One small call, to check the account that is saved." : "One small call, to check the account and token.";
  const quiet = c.busy === "test" ? "Testing the account…" : c.busy === "save" ? "Saving it to the settings file…" : c.busy === "skip" ? "Leaving it for later…" : null;
  return (
    <form className="desk" onSubmit={(e) => { e.preventDefault(); void c.saveAndContinue(); }} noValidate>
      <div className="stack">
        <Say as="h1" line={0}>Do you have a Cloudflare account? <Quiet2>Some things work better with a small model in the cloud. You can skip this.</Quiet2></Say>
        {c.saved ? (
          <Say size="mid" line={1}>
            An account is saved. <Quiet2>Its token is kept in this computer&rsquo;s settings file and is never shown again.</Quiet2>
          </Say>
        ) : (
          <Say size="mid" line={1}>
            The account is{" "}
            <Blank label="Cloudflare account ID" name="cf-account" mono min={18} value={c.accountId} onChange={c.setAccountId} placeholder="account ID" autoComplete="off" spellCheck={false} disabled={!c.canSave} invalid={Boolean(c.check.accountProblem)} describedBy={`${id}-acc`} />{" "}
            <Quiet2>and its token is</Quiet2>{" "}
            <Blank label="Cloudflare API token" name="cf-token" type="password" mono min={16} value={c.apiToken} onChange={c.setApiToken} placeholder="token" autoComplete="off" disabled={!c.canSave} invalid={Boolean(c.check.tokenProblem)} describedBy={`${id}-tok`} />.
          </Say>
        )}
        <Aside line={2} label="About Cloudflare">
          {c.saved && (
            <Row k="Account" tone="ok" mark="✓" markTone="ok" action={<Button small onClick={c.replace} disabled={busy}>Replace it</Button>}>
              Saved in this computer's settings file.
            </Row>
          )}
          {!c.canSave && (
            <Row k="Not here" tone="warn" mark="!" markTone="warn">This server&rsquo;s settings are not kept by Teiresias itself, so an account is added to its settings file, not here. You can skip this step.</Row>
          )}
          {c.check.accountProblem && <Row k="Account ID" id={`${id}-acc`} tone="warn" alert mark="!" markTone="warn">{c.check.accountProblem}</Row>}
          {c.check.tokenProblem && <Row k="Token" id={`${id}-tok`} tone="warn" alert mark="!" markTone="warn">{c.check.tokenProblem}</Row>}
          <Row k="Where to find it">Cloudflare dashboard, Workers AI: the account ID is on the right. Make a token with one permission, Workers AI Read.</Row>
          <Row k="Used for">Search by meaning, reflection, gathering and dreams. Each mind decides separately, next.</Row>
          <Row k="What it costs">{COST_LINE} Search costs the least; reflection and dreams add more.</Row>
          <Row
            k="Test"
            tone={c.tested ? (c.tested.ok ? "ok" : "bad") : undefined}
            alert={Boolean(c.tested && !c.tested.ok)}
            mark={c.tested ? (c.tested.ok ? "✓" : "✗") : undefined}
            markTone={c.tested ? (c.tested.ok ? "ok" : "bad") : undefined}
            action={<Button small onClick={() => void c.test()} disabled={busy || !c.canTest}>{c.busy === "test" ? "Testing…" : "Test it"}</Button>}
          >
            {testNote}
          </Row>
          {c.restart && <Row k="Restart" tone="warn" mark="!" markTone="warn">{c.restart}</Row>}
        </Aside>
        {c.error ? <ErrorNote error={c.error} title="That did not work." /> : null}
        <span className="small faint rise" style={rise(3)}>The token is kept in this computer&rsquo;s settings file and never shown again, here or anywhere. Without an account a mind still remembers, finds things by their words and has its weather.</span>
        {quiet && <QuietLine>{quiet}</QuietLine>}
        <div className="row rise" style={rise(4)}>
          {onBack && <Button onClick={onBack} disabled={busy}>Back</Button>}
          <Button onClick={() => void c.skip()} disabled={busy}>{c.busy === "skip" ? "Skipping…" : "Skip for now"}</Button>
          <Button type="submit" variant="primary" disabled={busy || !(c.check.ready || (c.saved && c.apiToken === ""))}>
            {c.busy === "save" ? "Saving…" : "Save and continue"}<span aria-hidden="true">→</span>
          </Button>
        </div>
      </div>
    </form>
  );
}
