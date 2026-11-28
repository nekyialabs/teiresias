/**
 * Update. The house moving to a newer version, in its four states (lab/2026-11-02-updates, U2):
 *
 *   Before    what taking the waiting update will be, with "Back up and update", "Not now" and "Skip X"; or, when something is in the way
 *             (a house started in a terminal, no room, a mind that does not answer ...), the reasons instead of the button.
 *   Updating  the steps live, each timed, under a fill line with words. The server is replaced part-way, so the steps come from the updater's file
 *             (state/UpdateRun.tsx): the page keeps what it has seen, says it is waiting for the house to answer across the gap, and takes
 *             the file as the truth when a server answers. A step is shown as done only if an answer said so.
 *   Done      the new version, how long it took and how long the minds were paused, the backup, the old folder.
 *   Put back  the steps that happened (✓, ✕ and ↺), what Postgres or the system said, "Copy the details", "Report a problem".
 *
 * The page starts an update only from its own button (POST /api/admin/updates/start); nothing a mind can reach does.
 */

import "./updates.css";
import "./house.css";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Button, ButtonLink, Chip, ErrorNote, ExternalLink, Loading, Note } from "../kit";
import { getUpdateLog, getUpdateReady, seenPutBack, startUpdate } from "../lib/views/calls";
import {
  REPORT_A_PROBLEM_URL, awayLongNote, fillOf, isLink, mindsWords, putBackWords, rowsFor, secondsWords, startNoAnswerWords, stepTime,
  type ProgressView, type ReadyView, type ResultView, type StepView, type UpdatesView,
} from "../lib/views/updates";
import { usePageTitle } from "../shell/usePageTitle";
import { useRoster } from "../state/Roster";
import { useSession } from "../state/Session";
import { useNow, useUpdateRun } from "../state/UpdateRun";
import { useUpdates } from "../state/Updates";
import { CopyButton } from "./CopyButton";

/** An update that took, shown on the page for this long after, and no longer. */
const DONE_STAYS_MS = 12 * 3_600_000;

/** The way back up to the house, the title and (under it) what state the update is in. */
function UpHead({ title, meta }: { title: ReactNode; meta?: ReactNode }) {
  return (
    <>
      <Link className="house-up" to="/system">↑ The house</Link>
      <h1 className="title sm" style={{ marginTop: -12 }}>{title}</h1>
      {meta && <div className="row">{meta}</div>}
    </>
  );
}

export default function Update() {
  usePageTitle("update");
  const { status } = useSession();
  const u = useUpdates();
  const { mindsForRail } = useRoster();
  const navigate = useNavigate();
  const view = u.view;
  const running = view?.version ?? status?.version ?? "this version";
  const names = mindsForRail.map((m) => m.name);

  // An update started from this page: its run, until the page is left.
  const [startedRun, setStartedRun] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<unknown>(null);
  const waitingForResult = starting || startedRun !== null || view?.status === "updating";
  // A put-back (or an update that took a moment ago) has its steps in the same file: read it once.
  const wantsOld = !waitingForResult && (view?.status === "put-back" || view?.status === "up-to-date");
  const run = useUpdateRun(
    { active: waitingForResult || wantsOld, once: !waitingForResult, runId: startedRun, notBefore: view?.inProgress ? Date.parse(view.inProgress.startedAt) : null },
    () => u.reload(),
  );
  const progress = run.progress;
  const result = progress?.result ?? null;

  // An updater that was started and refused (a refused update writes nothing, not even its progress) or never came up: the page is not left on
  // "Starting". After a while with nothing written and no updater there, it goes back to the question with a plain line.
  const startedAt = useRef(0);
  useEffect(() => {
    if (startedRun === null || progress || run.answer?.updater !== "none" || Date.now() - startedAt.current < 20_000) return;
    setStartedRun(null);
    setStartError(new Error("The updater stopped before it began. Nothing was changed."));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run.lastAnswerAt]);
  const away = run.awaySince !== null;
  const now = useNow(away);

  async function start(version: string): Promise<void> {
    setStartError(null);
    setStarting(true);
    startedAt.current = Date.now();
    try {
      const runId = await startUpdate(version);
      setStartedRun(runId || null);
      u.reload();
    } catch (error) {
      // No answer in time: it may have started. Read the update state again and say so, rather than "nothing was changed".
      // If it did, the reload shows the page as updating and the run follows it from there.
      if (startNoAnswerWords(error)) u.reload();
      setStartError(error);
    } finally {
      setStarting(false);
    }
  }

  // ── What the page shows ──
  if (!view) {
    return (
      <div className="house-page narrow">
        <UpHead title={<>{running}</>} meta={<Chip>reading</Chip>} />
        {u.load === "loading" && <Loading>Asking the house…</Loading>}
        {u.load === "error" && <ErrorNote error={u.loadError} title="The house could not say whether there is an update." onRetry={u.reload} />}
      </div>
    );
  }

  // The updater went away without saying how it ended.
  if ((run.answer?.updater === "gone" || run.answer?.updater === "damaged") && progress && !result) {
    return <Interrupted view={view} progress={progress} running={running} />;
  }

  // An update is going (started here, or by the terminal, or another tab).
  if (waitingForResult && !result) {
    return <Updating view={view} progress={progress} names={names} away={away} awayFor={run.awaySince === null ? 0 : now - run.awaySince} to={view.inProgress?.version ?? view.release?.version ?? ""} from={running} />;
  }

  // How the last update ended, while it is news.
  if (result && progress) {
    const fresh = Date.now() - Date.parse(result.at) < DONE_STAYS_MS;
    if (result.outcome === "updated" && (startedRun !== null || (fresh && view.version === progress.to))) return <Done progress={progress} result={result} view={view} />;
    if ((result.outcome === "put-back" || result.outcome === "put-back-failed") && (startedRun !== null || view.status === "put-back")) {
      return <PutBack progress={progress} result={result} onSeen={async () => { await seenPutBack().catch(() => undefined); u.reload(); navigate("/system"); }} />;
    }
    if (result.outcome === "failed" && startedRun !== null) return <StoppedEarly progress={progress} result={result} />;
  }

  return (
    <Before
      view={view}
      names={names}
      running={running}
      u={u}
      starting={starting}
      startError={startError}
      onStart={start}
      navigate={navigate}
    />
  );
}

// ─── Before ─────────────────────────────────────────────────────────────────────

function Before({ view, names, running, u, starting, startError, onStart, navigate }: {
  view: UpdatesView;
  names: string[];
  running: string;
  u: ReturnType<typeof useUpdates>;
  starting: boolean;
  startError: unknown;
  onStart: (version: string) => Promise<void>;
  navigate: ReturnType<typeof useNavigate>;
}) {
  const release = view.status === "waiting" || view.status === "skipped" ? view.release : null;
  const [ready, setReady] = useState<ReadyView | null>(null);
  const [readyError, setReadyError] = useState(false);
  const waiting = view.status === "waiting";
  useEffect(() => {
    if (!waiting) return undefined;
    const controller = new AbortController();
    getUpdateReady(controller.signal).then(
      (r) => {
        setReady(r);
        setReadyError(false);
      },
      () => !controller.signal.aborted && setReadyError(true),
    );
    return () => controller.abort();
  }, [waiting, view.release?.version]);

  if (!release) {
    return (
      <div className="house-page narrow">
        <UpHead title={<>{running}</>} meta={<Chip>nothing is waiting</Chip>} />
        <p className="lede">
          {view.status === "put-back"
            ? `An update did not take, so ${running} is back and nothing was lost. The house's rooms have the details.`
            : `You are running Teiresias ${running}, and no newer version is waiting.`}
        </p>
        <div className="between">
          <span className="small faint">Your minds are not paused, and nothing is running.</span>
          <ButtonLink to="/system">Back to the house</ButtonLink>
        </div>
      </div>
    );
  }

  const skipped = view.status === "skipped";
  const doing = u.busy !== null;
  const changes = release.migrations.count;
  const refusals = ready?.refusals ?? [];
  const canStart = waiting && view.canUpdate && ready !== null && ready.ok && !starting;
  return (
    <div className="upd-page">
      <UpHead
        title={<>{running} <span className="muted">→</span> <span style={{ color: "var(--amber)" }}>{release.version}</span></>}
        meta={<Chip tone={skipped ? "plain" : "amber"}>{skipped ? "skipped" : "waiting"}</Chip>}
      />
      <p className="upd-say">
        There&rsquo;s a new version of the house. <span className="q">Taking it is your call, and it can wait as long as you like.</span>
      </p>

      <div className="upd-aside">
        <div className="r">
          <span className="k">What&rsquo;s new</span>
          <span className="v"><ul>{release.notes.map((n, i) => <li key={`${i}-${n}`}>{n}</li>)}</ul></span>
          {isLink(release.notesUrl) ? <ExternalLink href={release.notesUrl} className="small">All the notes</ExternalLink> : <span />}
        </div>
        <div className="r">
          <span className="k">Your minds</span>
          <span className="v">{mindsWords(names, changes)}</span>
          <span />
        </div>
        <div className="r">
          <span className="k">Their databases</span>
          <span className="v">{changes === 0 ? "No change." : `${changes} ${changes === 1 ? "change" : "changes"} each${release.migrations.summary ? `: ${release.migrations.summary}` : ""}.`} The backup keeps them exactly as they are when the house pauses.</span>
          <span />
        </div>
        <div className="r">
          <span className="k">First</span>
          <span className="v">The download is checked. Then the house is paused, and a backup of {names.length > 1 ? "every mind" : "the mind"} is made, with nothing able to write, and checked before anything changes. It&rsquo;s kept with the others, as <span className="mono">before-{release.version}</span>.</span>
          <span />
        </div>
        <div className="r">
          <span className="k">If it fails</span>
          <span className="v">Teiresias puts {running} back, restores that backup and checks {names.length > 1 ? "every mind answers" : "the mind answers"}. Nothing is deleted either way.</span>
          <span />
        </div>
        <div className="r">
          <span className="k">For forks</span>
          <span className="v">{release.forForks.summary} <span className="small muted"><span className="mono">teiresias compat</span> checks your own layer.</span></span>
          {isLink(release.notesUrl) ? <ExternalLink href={`${release.notesUrl}#for-forks`} className="small">For forks</ExternalLink> : <span />}
        </div>
      </div>

      {waiting && refusals.length > 0 && (
        <Note tone="amber" icon="!" role="status">
          <strong>It can&rsquo;t be taken from here right now.</strong>
          <ul className="upd-refusals">{refusals.map((r) => <li key={r.code}>{r.text}</li>)}</ul>
        </Note>
      )}
      {waiting && !view.canUpdate && refusals.length === 0 && <Note tone="amber" icon="!" role="status">{view.install === "source" ? "This runs from source, so it is updated with git, not from here." : "There is no build of this version for this computer, so it can't be taken from here."}</Note>}
      {waiting && readyError && <Note tone="amber" icon="!" role="status">The house could not say what is in the way, so the update is not offered. Try again in a moment.</Note>}
      {skipped && <Note tone="blue" icon="ⓘ">You skipped this version. Show it again to take it.</Note>}
      {startError ? (
        startNoAnswerWords(startError)
          ? <Note tone="amber" icon="!" role="alert">{startNoAnswerWords(startError)}</Note>
          : <ErrorNote error={startError} title="The update was not started. Nothing was changed." />
      ) : null}
      {u.error ? <ErrorNote error={u.error} title="That did not work." /> : null}
      {waiting && !ready && !readyError && <Loading>Checking that nothing is in the way…</Loading>}

      <div className="between" style={{ alignItems: "center" }}>
        <div className="row">
          {waiting && (
            <Button variant="primary" pip disabled={!canStart} onClick={() => void onStart(release.version)}>
              {starting ? "Starting…" : "Back up and update"}
            </Button>
          )}
          <ButtonLink to="/system">Not now</ButtonLink>
        </div>
        {skipped ? (
          <Button small disabled={doing} onClick={() => void u.unskip(release.version)}>Show {release.version} again</Button>
        ) : (
          <Button small disabled={doing || starting} onClick={() => void u.skip(release.version).then((ok) => ok && navigate("/system"))}>Skip {release.version}</Button>
        )}
      </div>
      <span className="small faint">Checked against the release&rsquo;s own checksums before it&rsquo;s put in. About a minute in all.</span>
    </div>
  );
}

// ─── The steps ──────────────────────────────────────────────────────────────────

function mark(s: StepView): { sign: string; tone: string } {
  if (s.state === "failed") return { sign: "✕", tone: "bad" };
  if (s.state === "done") return s.kind === "back" && s.id !== "restart-back" ? { sign: "↺", tone: "warn" } : { sign: "✓", tone: "ok" };
  return { sign: "·", tone: "wait" };
}

function Stage({ s, last, error }: { s: StepView; last: boolean; error: string | null }) {
  const m = mark(s);
  const text = s.state === "done" ? s.done : s.state === "failed" ? s.failed : s.doing;
  const sub = s.state === "failed" ? (error ? "the change was refused (below)" : null) : s.state === "done" ? s.detail : null;
  return (
    <li className={`upd-stage ${s.state}`} style={last ? { borderBottom: "none" } : undefined}>
      <span className="st" aria-hidden="true">{s.state === "running" ? <span className="upd-ring" /> : <span className={m.tone}>{m.sign}</span>}</span>
      <span className={s.state === "pending" ? "wait" : undefined}>
        {text}
        {sub && <span className={`sub${s.state === "failed" ? " bad" : ""}`}>{sub}</span>}
        <span className="sr-only">{s.state === "running" ? " (working)" : s.state === "pending" ? " (waiting)" : s.state === "failed" ? " (failed)" : " (done)"}</span>
      </span>
      <span className="tm">{s.state === "running" ? "…" : stepTime(s.ms)}</span>
    </li>
  );
}

// ─── Updating ───────────────────────────────────────────────────────────────────

function Updating({ view, progress, names, away, awayFor, to, from }: {
  view: UpdatesView;
  progress: ProgressView | null;
  names: string[];
  away: boolean;
  awayFor: number;
  to: string;
  from: string;
}) {
  void view;
  const [log, setLog] = useState<string | null>(null);
  const [logOpen, setLogOpen] = useState(false);
  const steps = useMemo(() => (progress ? rowsFor(progress) : []), [progress]);
  const who = progress && progress.minds.length > 0 ? progress.minds : names;
  async function toggleLog(): Promise<void> {
    setLogOpen((open) => !open);
    if (!log) setLog((await getUpdateLog().catch(() => null)) ?? "There is no log yet.");
  }
  const target = progress?.to ?? to;
  const fill = fillOf(steps);
  const longNote = awayLongNote(awayFor);
  return (
    <div className="upd-page">
      <UpHead title={<>Updating to <span style={{ color: "var(--amber)" }}>{target}</span></>} meta={<Chip tone="blue">{progress?.from ?? from} → {target}</Chip>} />
      <div className="fill" role="progressbar" aria-label="Update progress" aria-valuemin={0} aria-valuemax={fill.total} aria-valuenow={fill.done} aria-valuetext={fill.words}>
        <div className="track"><span style={{ width: `${fill.percent}%` }} /></div>
        <span className="words-beside">{fill.words}</span>
      </div>
      <p className="upd-say mid">
        <span className="q">{who.length > 0 ? `${who.join(" and ")} ${who.length > 1 ? "are" : "is"} paused for the middle of it; it's usually under a minute.` : "It's usually under a minute."}</span>
      </p>
      <div>
        <ol className="upd-stages plain upd-steps" aria-live="polite">
          {steps.length === 0 && (
            <li className="upd-stage running" style={{ borderBottom: "none" }}>
              <span className="st"><span className="upd-ring" /></span>
              <span>Checking that nothing is in the way, and starting</span>
              <span className="tm">…</span>
            </li>
          )}
          {steps.map((s, i) => <Stage key={s.id} s={s} last={i === steps.length - 1 && !away} error={null} />)}
          {away && (
            <li className="upd-stage running" style={{ borderBottom: "none" }}>
              <span className="st"><span className="upd-ring" /></span>
              <span>
                Waiting for the house to answer
                <span className="sub">It is stopped while it is changed; this page asks again until it does. {awayFor >= 1000 ? `${Math.round(awayFor / 1000)} s so far.` : ""}</span>
              </span>
              <span className="tm">…</span>
            </li>
          )}
        </ol>
      </div>
      {away && longNote && (
        <Note tone="amber" icon="!" role="status">
          {longNote.head}
          {longNote.steps.map((s) => <span key={s} className="small" style={{ display: "block", marginTop: 6 }}>{s}</span>)}
        </Note>
      )}
      <div className="between">
        <span className="small faint">You can close this page; it carries on, and the house's rooms show how it went.</span>
        <button type="button" className="linkish small" onClick={() => void toggleLog()}>{logOpen ? "Hide the log" : "Show the full log"}</button>
      </div>
      {logOpen && <pre className="upd-log">{log ?? "…"}</pre>}
    </div>
  );
}

// ─── The updater went away ──────────────────────────────────────────────────────

function Interrupted({ view, progress, running }: { view: UpdatesView; progress: ProgressView; running: string }) {
  void view;
  return (
    <div className="upd-page">
      <UpHead title={<>{running} <span className="muted">→</span> <span style={{ color: "var(--amber)" }}>{progress.to}</span></>} meta={<Chip tone="red">stopped</Chip>} />
      <p className="upd-say">The update stopped part-way. <span className="q">Its updater is gone, and the house may be half-way through.</span></p>
      <ol className="upd-stages plain">{rowsFor(progress).map((s, i, all) => <Stage key={s.id} s={s} last={i === all.length - 1} error={null} />)}</ol>
      <Note tone="amber" icon="!" role="alert">
        On the computer the house runs on, run <span className="mono">teiresias update --recover</span>. It puts {progress.from} back and restores the backup the update made. Nothing was deleted, and the house will not start into the half-finished state until it has been run.
      </Note>
      <div className="row">
        <ButtonLink to="/system" variant="primary">Back to the house</ButtonLink>
        <DetailsButton />
        <ExternalLink href={REPORT_A_PROBLEM_URL} className="btn">Report a problem</ExternalLink>
      </div>
    </div>
  );
}

// ─── Done ───────────────────────────────────────────────────────────────────────

function Done({ progress, result, view }: { progress: ProgressView; result: ResultView; view: UpdatesView }) {
  const who = progress.minds;
  const notes = view.current?.notesUrl ?? "";
  return (
    <div className="upd-page">
      <UpHead title={<>{progress.to}</>} meta={<Chip tone="plain">done</Chip>} />
      <p className="upd-say big glow" style={{ color: "var(--amber)", fontStyle: "italic" }}>{progress.to}.</p>
      <p className="upd-say">
        The house is on the new version.{" "}
        <span className="q">{who.length > 0 ? `${who.join(" and ")} answered when asked${progress.mode === "none" ? "" : ", and the nightly work is back on"}.` : "Every mind answered when asked."}</span>
      </p>
      <div className="upd-aside">
        <div className="r"><span className="k">Took</span><span className="v">{secondsWords(result.totalMs)}.{result.pausedMs !== null ? ` The minds were paused for ${secondsWords(result.pausedMs)} of it.` : ""}</span><span /></div>
        <div className="r">
          <span className="k">Backup</span>
          <span className="v"><span className="mono">{result.backup ?? "before-" + progress.to}</span> · kept with the others, for a restore if you ever want {progress.from} back.</span>
          <span />
        </div>
        <div className="r">
          <span className="k">{progress.from}</span>
          <span className="v">
            {/* worded: DRAFT (Fable), awaiting Simon */}
            {result.kept ? (
              <>
                Kept beside the program as <span className="mono">{result.kept}</span> until the next update, so going back by hand is possible. The download is removed.
                {result.oldRemoved === true ? ` The one an earlier update kept is removed.` : result.oldRemoved === "later" ? ` The one an earlier update kept is being removed.` : result.oldRemoved === false ? ` The one an earlier update kept could not be removed; it can be deleted by hand.` : ""}
              </>
            ) : (
              `The download is removed. No copy of ${progress.from}'s program was kept beside the program.`
            )}
          </span>
          <span />
        </div>
        <div className="r"><span className="k">The minds</span><span className="v">Each is told on landing that the house moved to {progress.to}, with the notes.</span><span /></div>
      </div>
      <div className="row">
        <ButtonLink to="/" variant="primary">Back to the house</ButtonLink>
        {isLink(notes) && <ExternalLink href={notes} className="btn">What&rsquo;s new in {progress.to}</ExternalLink>}
      </div>
    </div>
  );
}

// ─── Put back ───────────────────────────────────────────────────────────────────

function PutBack({ progress, result, onSeen }: { progress: ProgressView; result: ResultView; onSeen: () => Promise<void> }) {
  const words = putBackWords(progress, result);
  const rows = rowsFor(progress);
  const failedRow = progress.steps.find((s) => s.state === "failed");
  const error = progress.error ?? result.error;
  const louder = result.outcome === "put-back-failed";
  return (
    <div className="upd-page">
      <UpHead title={<>{progress.from} <span className="muted">←</span> <span style={{ color: "var(--amber)" }}>{progress.to}</span></>} meta={<Chip tone={louder ? "red" : "amber"}>{louder ? "put back failed" : "put back"}</Chip>} />
      <p className="upd-say">{words.head[0]}</p>
      <p className="upd-say mid q">{words.body}</p>
      <ol className="upd-stages plain">{rows.map((s, i) => <Stage key={s.id} s={s} last={i === rows.length - 1} error={error && failedRow?.id === s.id ? error.text : null} />)}</ol>
      {error && (
        <div className="upd-error">
          <span className="label">{error.step.startsWith("database:") ? "What Postgres said" : "What it said"}</span>
          <pre className="err">{error.text}</pre>
        </div>
      )}
      <div className="upd-aside">
        <div className="r"><span className="k">{progress.to}</span><span className="v">{louder ? "Not taken. Nothing was deleted: the backup and both program folders are where they were." : "Still waiting in the house's rooms. Trying again will make a fresh backup first."}</span><span /></div>
        <div className="r"><span className="k">The details</span><span className="v">The steps, the times and the error above, with no memories in them. Safe to share in a report.</span><span /></div>
      </div>
      <div className="row">
        <Button variant="primary" onClick={() => void onSeen()}>Back to the house</Button>
        <DetailsButton />
        <ExternalLink href={REPORT_A_PROBLEM_URL} className="btn">Report a problem</ExternalLink>
      </div>
    </div>
  );
}

/** It stopped before it changed anything (the download did not check out, the backup could not be made). */
function StoppedEarly({ progress, result }: { progress: ProgressView; result: ResultView }) {
  const error = progress.error ?? result.error;
  return (
    <div className="upd-page">
      <UpHead title={<>{progress.from} <span className="muted">→</span> <span style={{ color: "var(--amber)" }}>{progress.to}</span></>} meta={<Chip tone="amber">not taken</Chip>} />
      <p className="upd-say">It didn&rsquo;t start. <span className="q">Nothing was changed.</span></p>
      <p className="upd-say mid q">{result.summary}</p>
      {progress.steps.some((s) => s.state !== "pending") && <ol className="upd-stages plain">{rowsFor(progress).map((s, i, all) => <Stage key={s.id} s={s} last={i === all.length - 1} error={error && s.state === "failed" ? error.text : null} />)}</ol>}
      {error && (
        <div className="upd-error">
          <span className="label">What it said</span>
          <pre className="err">{error.text}</pre>
        </div>
      )}
      <div className="row">
        <ButtonLink to="/system" variant="primary">Back to the house</ButtonLink>
        <DetailsButton />
        <ExternalLink href={REPORT_A_PROBLEM_URL} className="btn">Report a problem</ExternalLink>
      </div>
    </div>
  );
}

/** "Copy the details": the log's text, fetched when it is wanted, so there is one text and it is the log's. */
function DetailsButton() {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    getUpdateLog().then(
      (t) => !cancelled && setText(t ?? ""),
      () => !cancelled && setText(""),
    );
    return () => {
      cancelled = true;
    };
  }, []);
  return text ? <CopyButton value={text} label="Copy the details" what="of the update" /> : <Button small disabled>Copy the details</Button>;
}
