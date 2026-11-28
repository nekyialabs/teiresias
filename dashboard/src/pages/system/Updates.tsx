/**
 * The Version card and the Updates card of the System page: what version the house runs, whether a newer one is out,
 * and where the daily look is turned on and off. The house only looks, and taking an update is always the person's
 * call; the words, and what each state says, are lib/views/updates.ts (tested), drawn here.
 *
 * The cards read the shared state (state/Updates.tsx). A busy card is `aria-busy`, the working line is a status
 * region, every control is a real button, and every chip says its meaning in words.
 */

import "../updates.css";
import { Button, ButtonLink, Card, Chip, ErrorNote, ExternalLink, Loading, Note } from "../../kit";
import { clockTime } from "../../lib/format";
import { STATE_PROBLEM, faceOf, isLink, mindsWords, releasedWords, switchChipWords, switchHint, type CardAction, type UpdatesView } from "../../lib/views/updates";
import { useRoster } from "../../state/Roster";
import { useSession } from "../../state/Session";
import { useUpdates } from "../../state/Updates";

/** The names of the minds the house holds, for the sentence about who is paused. */
function useMindNames(): string[] {
  const { mindsForRail } = useRoster();
  return mindsForRail.map((m) => m.name);
}

/** The card's width: two columns, or the whole row while an update waits. */
export function versionSpan(view: UpdatesView | null): 2 | 4 {
  return view && view.status === "waiting" ? 4 : 2;
}

export function VersionCard() {
  const u = useUpdates();
  const { status } = useSession();
  const names = useMindNames();
  const view = u.view;

  if (!view) {
    return (
      <section className="house-block" aria-labelledby="ve" aria-busy={u.load === "loading" || undefined}>
        <div className="between"><h3 className="label" id="ve">Version</h3></div>
        <span className="mono upd-big">{status?.version ?? "unknown"}</span>
        {u.load === "loading" && <Loading>Asking…</Loading>}
        {u.load === "error" && <ErrorNote error={u.loadError} title="The house could not say whether there is an update." onRetry={u.reload} />}
      </section>
    );
  }

  const face = faceOf(view, { nowMs: Date.now(), looking: u.looking || view.looking });
  const release = view.release;
  const showUpdate = view.status === "waiting" && release !== null;
  const doing = u.busy !== null || face.busy;

  const action = (kind: CardAction) => {
    switch (kind) {
      case "check":
        return (
          <span className="row" key={kind}>
            <Button small onClick={() => void u.look()} disabled={doing}>Check for updates</Button>
            {view.current && isLink(view.current.notesUrl) && <ExternalLink href={view.current.notesUrl} className="small">What&rsquo;s in {view.version}</ExternalLink>}
          </span>
        );
      case "try-again":
        return <Button key={kind} small onClick={() => void u.look()} disabled={doing}>Try again</Button>;
      case "show-again":
        return release ? <Button key={kind} small onClick={() => void u.unskip(release.version)} disabled={doing}>Show {release.version} again</Button> : null;
      case "what-happened":
        return <ButtonLink key={kind} small to="/system/update">What happened</ButtonLink>;
    }
  };

  return (
    <section className={face.amber ? "house-block upd-amber" : "house-block"} aria-labelledby="ve" aria-busy={face.busy || undefined}>
      <div className="between">
        <h3 className="label" id="ve">Version</h3>
        <Chip tone={face.chip.tone}>
          {face.chip.star && <span className="upd-star" aria-hidden="true">*</span>}
          {face.chip.text}
        </Chip>
      </div>

      {showUpdate && release ? (
        <>
          <div className="row" style={{ gap: 12, alignItems: "baseline" }}>
            <span className="mono upd-big">{view.version}</span>
            <span className="muted" aria-hidden="true">→</span>
            <span className="sr-only">to</span>
            <span className="mono upd-big new">{release.version}</span>
            <span className="small faint">{releasedWords(release)}</span>
          </div>
          {release.notes.length > 0 && <ul className="upd-notes">{release.notes.map((n, i) => <li key={`${i}-${n}`}>{n}</li>)}</ul>}
          <div className="upd-kv">
            <span className="k">Your minds</span>
            <span className="v">{mindsWords(names, release.migrations.count)}</span>
            <span className="k">For forks</span>
            <span className="v">
              {release.forForks.summary}
              {isLink(release.notesUrl) && <> <ExternalLink href={release.notesUrl}>Read the notes</ExternalLink></>}
            </span>
          </div>
          {face.lines.map((line) => <span key={line} className="small muted">{line}</span>)}
          <div className="row">
            {view.canUpdate && view.install === "release" && <ButtonLink variant="primary" pip to="/system/update">Update to {release.version}…</ButtonLink>}
            <Button small onClick={() => void u.skip(release.version)} disabled={doing}>Skip {release.version}</Button>
            {view.canUpdate && view.install === "release" && <span className="small faint">Backs up first · puts {view.version} back by itself if anything fails</span>}
          </div>
        </>
      ) : (
        <>
          <div className="row" style={{ gap: 12, alignItems: "baseline" }}>
            <span className="mono upd-big">{view.version}</span>
            {face.beside && <span className="small muted">{face.beside}</span>}
          </div>
          {face.busy && face.chip.text === "looking" ? (
            <div className="row" style={{ gap: 10 }}>
              <span className="upd-ring" aria-hidden="true" />
              <span className="small muted" role="status">{face.lines[0]}</span>
            </div>
          ) : (
            face.lines.map((line) => <span key={line} className="small muted">{line}</span>)
          )}
          {face.busy && face.chip.text === "looking" && <div className="row"><Button small disabled>Checking…</Button></div>}
          {!face.busy && face.actions.length > 0 && <div className="row">{face.actions.map(action)}</div>}
        </>
      )}
      {u.error ? <ErrorNote error={u.error} title="That did not work." /> : null}
      {view.stateProblem && view.status !== "looking-off" && <Note tone="amber">{STATE_PROBLEM}</Note>}
    </section>
  );
}

/** Where looking is turned on and off, and what the minds are told. */
export function UpdatesCard() {
  const u = useUpdates();
  const view = u.view;
  const on = view?.switch.on ?? true;
  const busy = u.busy !== null || u.looking || view?.looking === true;
  return (
    <Card flush aria-labelledby="up">
      <div className="card-head">
        <div className="sub">
          <h3 className="label" id="up">Updates</h3>
          <span className="small muted">Teiresias never updates itself. It only looks, and taking an update is always your call.</span>
        </div>
        <Button small onClick={() => void u.look()} disabled={busy || view === null || view.status === "updating" || view.status === "no-host"}>Check for updates</Button>
      </div>
      {view === null ? (
        <div className="pad">{u.load === "error" ? <ErrorNote error={u.loadError} title="The house could not say how looking is set." onRetry={u.reload} /> : <Loading>Reading…</Loading>}</div>
      ) : (
        <>
          <div className="opt">
            <button
              type="button"
              role="switch"
              className="switch"
              aria-checked={on}
              aria-labelledby="upd-looking-name"
              aria-describedby="upd-looking-hint"
              disabled={u.busy !== null || view.status === "updating"}
              style={{ marginTop: 2 }}
              onClick={() => void u.setLooking(!on)}
            />
            <div className="what">
              <span id="upd-looking-name" className="name">Look for updates about once a day</span>
              <span id="upd-looking-hint" className="muted small">{switchHint(view.feed)}</span>
              {view.lastLook && <span className="small faint">Last looked at {clockTime(view.lastLook.at)}.</span>}
            </div>
            <Chip tag>{switchChipWords(view.switch)}</Chip>
          </div>
          <div className="opt">
            <span className="upd-spacer" aria-hidden="true" />
            <div className="what">
              <span className="name">Tell the minds</span>
              <span className="muted small">While an update waits, each mind sees it on landing, with a line saying it&rsquo;s your call. They can mention it; they can&rsquo;t start it.</span>
            </div>
            <Chip tag>always</Chip>
          </div>
          <div className="opt">
            <span className="upd-spacer" aria-hidden="true" />
            <div className="what">
              <span className="name">On a computer with no screen</span>
              <span className="muted small">
                <span className="upd-code">teiresias update --check</span> looks from the terminal and changes nothing. <span className="upd-code">teiresias update</span> does what the button does, from the terminal: it asks first, and <span className="upd-code">--yes</span> goes ahead without asking.
              </span>
            </div>
          </div>
        </>
      )}
      {u.error ? <div className="pad"><ErrorNote error={u.error} title="That did not work." /></div> : null}
    </Card>
  );
}
