/**
 * A mind's connectors in Settings: one per app, each a full key for the mind. Making or rotating one shows its
 * secret ONCE, in a card with a copy button and the snippet for that app; when the person says they have it,
 * it is gone from the page for good (lib/views/settings.ts `SecretState`: the house keeps only a hash and the
 * last four characters). Rotating and revoking are confirmed first, and so is making or rotating another while a
 * secret nobody has saved is still on screen. A mind configured in the server's environment file has no controls
 * here: its keys are changed there.
 */

import { useId, useState, type FormEvent } from "react";
import { Button, Card, Chip, Confirm, ErrorNote, ExternalLink, Field, Note } from "../../kit";
import { ago, shortDate } from "../../lib/format";
import { appGuide, appReach } from "../../lib/setup/connect";
import { APP_NOTES } from "../../lib/setup/words";
import { createConnector, revokeConnector, rotateConnector } from "../../lib/views/calls";
import {
  CUE_HOOK_LEDE, CUE_HOOK_TITLE, CUE_TALLY_HIDDEN, CUE_TALLY_NOTE, CUE_TALLY_TITLE, cueHookSnippet, cueTallyWords, showsCueHook, showsCueTally,
  MAKE_WHILE_SECRET, appWords, carriesWords, dismissSecret, displayName, envKeysWords, hintWords, labelProblem, liveConnectors, noSecret, revealSecret,
  revokeWords, revokedCount, rotateWords, secretOf, snippetOf, type ConnectorRow, type MindDetail, type SecretState,
} from "../../lib/views/settings";
import { drawerHeadings } from "../../lib/views/settingsDrawer";
import { CopyButton } from "../CopyButton";
import { Section } from "./Section";
import { useDoing } from "./useDoing";

type Pending = { id: string; kind: "rotate" | "revoke" } | null;

export function Connectors({ detail, apps, onChanged }: { detail: MindDetail; apps: readonly string[]; onChanged: () => void }) {
  const doing = useDoing();
  const [secret, setSecret] = useState<SecretState>(noSecret);
  const [pending, setPending] = useState<Pending>(null);
  const [making, setMaking] = useState(false);
  const [askMake, setAskMake] = useState(false);
  const [app, setApp] = useState(apps[0] ?? "claude-code");
  const [label, setLabel] = useState("");
  const appId = useId();
  const name = displayName(detail);
  const managed = detail.connectorsHere;
  const rows = liveConnectors(detail.connectors);
  const problem = labelProblem(label);
  const now = Date.now();
  const unsaved = secret.phase === "shown";
  const guide = appGuide(app);
  const notYet = appReach(app) === "not-yet";

  async function make(): Promise<void> {
    if (problem) return;
    const answer = await doing.run("create", () => createConnector(detail.slug, app, label));
    if (!answer.ok) return;
    setAskMake(false);
    setSecret(revealSecret(answer.value, "created") ?? noSecret);
    setMaking(false);
    setLabel("");
    onChanged();
  }

  function submitMake(event: FormEvent): void {
    event.preventDefault();
    if (problem || notYet || doing.busy !== null) return;
    // A secret on screen that nobody has said they saved would be lost by making another.
    if (unsaved && !askMake) {
      setAskMake(true);
      return;
    }
    void make();
  }

  async function rotate(c: ConnectorRow): Promise<void> {
    const answer = await doing.run(`rotate-${c.id}`, () => rotateConnector(detail.slug, c.id));
    if (!answer.ok) return;
    setPending(null);
    setSecret(revealSecret(answer.value, "rotated") ?? noSecret);
    onChanged();
  }

  async function revoke(c: ConnectorRow): Promise<void> {
    const answer = await doing.run(`revoke-${c.id}`, () => revokeConnector(detail.slug, c.id));
    if (!answer.ok) return;
    setPending(null);
    // A secret on show for a connector that is now revoked is no use to anyone.
    setSecret((s) => (s.phase !== "none" && s.connectorId === c.id ? dismissSecret(s) : s));
    onChanged();
  }

  return (
    <>
      {secret.phase !== "none" && <SecretCard state={secret} onDone={() => setSecret((s) => dismissSecret(s))} onClear={() => setSecret(noSecret)} />}
      <Section title={drawerHeadings(name, detail.pronouns).connectors}>
        <p className="dr-lede">One per app. Each is a full key for {name}: it can read and write everything {name} can. A secret is shown once, when it is made.</p>
        {!managed && <Note>{envKeysWords(name)}</Note>}
        {managed && (
          <div>
            <Button small onClick={() => { setMaking((m) => !m); setAskMake(false); doing.clear(); }} aria-expanded={making}>+ New connector</Button>
          </div>
        )}
        {making && managed && (
          <form className="confirm" onSubmit={submitMake} aria-label="Make a connector">
            <div className="grid2">
              <div className="field">
                <span className="lbl" id={`${appId}-l`}>App</span>
                <select className="select" value={app} onChange={(e) => setApp(e.target.value)} style={{ minHeight: 40 }} aria-labelledby={`${appId}-l`} aria-describedby={`${appId}-h`}>
                  {apps.map((a) => <option key={a} value={a}>{appWords(a)}</option>)}
                </select>
                <span className="hint" id={`${appId}-h`}>The app only labels the connector; the secret is the same kind for every app.</span>
              </div>
              <Field label="Label (optional)" value={label} onChange={(e) => setLabel(e.target.value)} placeholder={appWords(app)} hint="Defaults to the app's name." error={problem} maxLength={120} />
            </div>
            {/* An app that calls from its company's computers needs more than the secret, or cannot connect yet: said before anything is made. */}
            {appReach(app) !== "here" && (
              <Note tone={notYet ? "amber" : "blue"}>
                {APP_NOTES[app]}
                {guide && <> <ExternalLink href={guide.href} target="_blank">{guide.label}</ExternalLink></>}
              </Note>
            )}
            {askMake && (
              <Confirm label="Make another connector while a secret is unsaved" onCancel={() => setAskMake(false)} style={{ margin: 0 }}>
                <Note tone="amber" icon="!">{MAKE_WHILE_SECRET}</Note>
                <div className="row">
                  <Button small variant="primary" disabled={doing.busy !== null} onClick={() => void make()}>{doing.busy === "create" ? "Making…" : "Yes, make another"}</Button>
                  <Button small disabled={doing.busy !== null} onClick={() => setAskMake(false)}>Go back</Button>
                </div>
              </Confirm>
            )}
            {!askMake && (
              <div className="row">
                <Button type="submit" variant="primary" small disabled={doing.busy !== null || problem !== null || notYet}>{doing.busy === "create" ? "Making…" : "Make connector"}</Button>
                <Button small onClick={() => setMaking(false)}>Cancel</Button>
              </div>
            )}
          </form>
        )}
        {doing.error ? <ErrorNote error={doing.error} title="That did not work." /> : null}
        {managed && rows.length === 0 && <span className="muted">{name} has no connector yet. Make one to give an app a way in.</span>}
        {rows.map((c) => (
          <div className="dr-conn" key={c.id}>
            <div className="what">
              <span className="row" style={{ gap: 8 }}>
                <span className="name" style={{ fontWeight: 500, fontSize: 15 }}>{c.label}</span>
                {c.label !== appWords(c.app) && <Chip>{appWords(c.app)}</Chip>}
              </span>
              <span className="mono small muted">{hintWords(c.hint)}</span>
              <span className="small faint">made {c.createdAt ? shortDate(c.createdAt) : "at an unknown time"} · {c.lastUsedAt ? `last used ${ago(c.lastUsedAt, now)}` : "never used"}</span>
            </div>
            {managed && (
              <div className="actions">
                <Button small disabled={doing.busy !== null} onClick={() => setPending({ id: c.id, kind: "rotate" })}>Rotate</Button>
                <Button small variant="danger" disabled={doing.busy !== null} onClick={() => setPending({ id: c.id, kind: "revoke" })}>Revoke</Button>
              </div>
            )}
            {managed && pending?.id === c.id && (
              <Confirm label={pending.kind === "rotate" ? `Rotate ${c.label}` : `Revoke ${c.label}`} onCancel={() => setPending(null)}>
                <Note tone="amber" icon="!">
                  {pending.kind === "rotate"
                    ? <><strong>Rotate {c.label}?</strong> {rotateWords(name, unsaved)}</>
                    : <><strong>Revoke {c.label}?</strong> {revokeWords(c.label, name)}</>}
                </Note>
                <div className="row">
                  {pending.kind === "rotate"
                    ? <Button small variant="primary" disabled={doing.busy !== null} onClick={() => void rotate(c)}>{doing.busy === `rotate-${c.id}` ? "Rotating…" : "Rotate it"}</Button>
                    : <Button small variant="danger" disabled={doing.busy !== null} onClick={() => void revoke(c)}>{doing.busy === `revoke-${c.id}` ? "Revoking…" : "Revoke it"}</Button>}
                  <Button small disabled={doing.busy !== null} onClick={() => setPending(null)}>Cancel</Button>
                </div>
              </Confirm>
            )}
          </div>
        ))}
        {revokedCount(detail.connectors) > 0 && (
          <p className="dr-foot" style={{ margin: 0 }}>{revokedCount(detail.connectors)} revoked {revokedCount(detail.connectors) === 1 ? "connector is" : "connectors are"} kept in the record, with no secret.</p>
        )}
      </Section>
      {showsCueHook(detail.switches, detail.connectors) && <CueHook name={name} />}
      {detail.cueHidden
        ? showsCueTally(detail.switches, null) && <CueTally days={null} hiddenBy={name} />
        : showsCueTally(detail.switches, detail.cueDays) && <CueTally days={detail.cueDays} />}
    </>
  );
}

/** The cue hook's set-up, shown only while the mind's Cue switch is on and it has a Claude Code connector. The secret is never in it. */
function CueHook({ name }: { name: string }) {
  const { json, steps } = cueHookSnippet(window.location.origin);
  return (
    <Section title={CUE_HOOK_TITLE}>
      <span className="small muted">{CUE_HOOK_LEDE(name)}</span>
      <ol className="small">
        {steps.map((s) => <li key={s}>{s}</li>)}
      </ol>
      <pre className="code" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{json}</pre>
      <div className="row"><CopyButton value={json} label="Copy settings" what="the cue hook settings" /></div>
    </Section>
  );
}

/** The cue's daily tally, summed over the last 30 days: counts only, as the server keeps them. */
function CueTally({ days, hiddenBy }: { days: MindDetail["cueDays"]; hiddenBy?: string }) {
  return (
    <Section title={CUE_TALLY_TITLE}>
      <span className="small">{hiddenBy ? CUE_TALLY_HIDDEN(hiddenBy) : days ? cueTallyWords(days) : "The count could not be read just now."}</span>
      <span className="small faint">{CUE_TALLY_NOTE}</span>
    </Section>
  );
}

function SecretCard({ state, onDone, onClear }: { state: SecretState; onDone: () => void; onClear: () => void }) {
  if (state.phase === "gone") {
    return (
      <Note tone="blue" role="status" action={<Button small onClick={onClear}>OK</Button>}>
        The secret is no longer shown. If it was lost, rotate the connector to get a new one.
      </Note>
    );
  }
  if (state.phase !== "shown") return null;
  const secret = secretOf(state);
  const snippet = snippetOf(state);
  return (
    <Card className="secret-card" aria-labelledby="sc" waiting>
      <h3 id="sc" className="dr-kicker">{state.how === "rotated" ? "New secret" : "New connector"} · {appWords(state.app)}{state.label !== appWords(state.app) ? ` · ${state.label}` : ""}</h3>
      <Note tone="amber" icon="!" role="status">
        <strong>{state.note}</strong> Copy it now. Once you say you have it, it is gone from this page, and the house keeps only a short hint of it.
      </Note>
      <div className="col">
        <span className="small muted">Secret</span>
        <code className="secret-text">{secret}</code>
        <div className="row"><CopyButton value={secret ?? ""} label="Copy secret" what="the secret" /></div>
      </div>
      {state.connection && snippet && (
        <div className="col">
          <span className="small muted">{state.connection.where || "How to use it"}</span>
          <pre className="code" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{snippet}</pre>
          <div className="row"><CopyButton value={snippet} label="Copy snippet" what="the connection snippet" /></div>
          <span className="small faint">{carriesWords(state.connection)}</span>
        </div>
      )}
      <div className="row"><Button variant="primary" onClick={onDone}>I have saved it</Button></div>
    </Card>
  );
}
