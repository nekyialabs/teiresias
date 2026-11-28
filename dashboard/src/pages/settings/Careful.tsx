/**
 * The careful part of a mind's Settings: pause or resume it, and delete it. Deleting needs the short name
 * typed, writes a backup first, and shows the job's steps until it is over. The house's controls never reach
 * what the mind remembers: pausing leaves its data alone, and deleting is the house removing a mind it made.
 */

import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { Button, Chip, Confirm, ErrorNote, Field, Note } from "../../kit";
import { deleteMind, getJob, pauseMind, restoreMind, resumeMind } from "../../lib/views/calls";
import { LOST_TOUCH_WORDS, POLL_GIVE_UP, deleteMatches, deletePlan, displayName, interruptedPlan, keepPolling, pausePlan, pollDelay, stepsDone, type JobView, type MindDetail } from "../../lib/views/settings";
import { drawerHeadings } from "../../lib/views/settingsDrawer";
import { msLabel } from "../../lib/views/units";
import { isApiError } from "../../lib/apiCore";
import { useRoster } from "../../state/Roster";
import { Section } from "./Section";
import { useDoing } from "./useDoing";

export function Careful({ detail, onChanged }: { detail: MindDetail; onChanged: () => void }) {
  const doing = useDoing();
  const { home } = useRoster();
  const navigate = useNavigate();
  const name = displayName(detail);
  const pause = pausePlan(detail);
  const del = deletePlan(detail);
  const interrupted = interruptedPlan(detail, name);
  const [asking, setAsking] = useState(false);
  const [typed, setTyped] = useState("");
  const [job, setJob] = useState<JobView | null>(null);
  // Why the page stopped asking: the server forgot the job, it could not be reached for a while, or it never named one.
  const [stalled, setStalled] = useState<"forgotten" | "silent" | "unnamed" | null>(null);
  const [failures, setFailures] = useState(0);

  // Keep asking about the delete until it is over.
  const jobId = job?.id;
  const running = keepPolling(job) && jobId !== undefined;
  useEffect(() => {
    if (!jobId || !running || stalled) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const next = await getJob(jobId, controller.signal);
        if (controller.signal.aborted) return;
        setFailures(0);
        if (next) setJob(next);
        else setStalled("forgotten");
      } catch (failure) {
        if (controller.signal.aborted) return;
        // The server forgets a finished job after an hour; a job it does not know is no longer something to wait on.
        // Any other failure (a moment without a connection) is asked about again, after a little longer each time,
        // and given up on, plainly, after about a minute.
        if (isApiError(failure) && failure.kind === "not_found") setStalled("forgotten");
        else if (failures + 1 >= POLL_GIVE_UP) setStalled("silent");
        else setFailures((n) => n + 1);
      }
    }, pollDelay(failures));
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
    // `job` itself (not just its id) moves the timer on: each answer schedules the next.
  }, [job, jobId, running, stalled, failures]);

  async function togglePause(): Promise<void> {
    if (!pause.can) return;
    const answer = await doing.run("pause", () => (pause.can === "pause" ? pauseMind(detail.slug) : resumeMind(detail.slug)));
    if (!answer.ok) return;
    onChanged();
    home.reload();
  }

  async function putBack(): Promise<void> {
    const answer = await doing.run("restore", () => restoreMind(detail.slug));
    if (!answer.ok) return;
    onChanged();
    home.reload();
  }

  async function remove(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!deleteMatches(typed, detail.slug)) return;
    const started = await doing.run("delete", () => deleteMind(detail.slug));
    if (!started.ok) return;
    setAsking(false);
    setTyped("");
    // An answer that names no job still means the server took the delete; the page cannot follow it.
    if (started.value) setJob(started.value);
    else setStalled("unnamed");
  }

  function leave(): void {
    home.reload();
    navigate("/");
  }

  return (
    <Section title={drawerHeadings(name, detail.pronouns).careful} careful>
      {doing.error ? <ErrorNote error={doing.error} title="That did not work." /> : null}

      {!job && (
        <div className="dr-rose">
          <span className="t">{detail.status === "paused" ? `${name} is paused` : `Pause ${name}`}</span>
          <span className="hint">
            {pause.can === "resume"
              ? `No nightly work, and ${name}'s connectors refuse calls, until you resume. Nothing is lost. Browser sessions that ended with the pause do not come back.`
              : pause.why ?? `No nightly work, and ${name}'s connectors refuse calls. Nothing is lost, and the switches can still be set.`}
          </span>
          {pause.can && <div><Button small variant="danger" onClick={() => void togglePause()} disabled={doing.busy !== null}>{doing.busy === "pause" ? "Working…" : pause.can === "pause" ? `Pause ${name}` : `Resume ${name}`}</Button></div>}
        </div>
      )}

      {interrupted && !job && (
        <div className="dr-rose" role="status">
          <span className="t">Deleting {name} was interrupted</span>
          <span className="hint">{interrupted.words}</span>
          {interrupted.restore && <div><Button small onClick={() => void putBack()} disabled={doing.busy !== null}>{doing.busy === "restore" ? "Working…" : `Put ${name} back`}</Button></div>}
        </div>
      )}
      {stalled === "unnamed" && !job && <DeleteUnnamed name={name} onLeave={leave} />}
      {job ? <DeleteJob job={job} name={name} stalled={stalled} onLeave={leave} /> : stalled === "unnamed" ? null : (
        <div className="dr-rose">
          <span className="t">{interrupted ? `Finish deleting ${name}…` : `Delete ${name}…`}</span>
          <span className="hint">
            {del.can
              ? `${name}'s database and connectors go. A backup is written first, to the house's backups folder, and the delete stops if it cannot be written. You will be asked to type ${detail.slug}.`
              : del.why}
          </span>
          {del.can && <div><Button small variant="danger" onClick={() => setAsking((a) => !a)} aria-expanded={asking}>{interrupted ? `Finish deleting ${name}…` : `Delete ${name}…`}</Button></div>}
          {asking && del.can && (
            <Confirm as="form" style={{ margin: 0 }} label={`Delete ${name}`} onCancel={() => { setAsking(false); setTyped(""); }} onSubmit={(e) => void remove(e)}>
              <Note tone="red" icon="!">
                <strong>This removes {name} from the house.</strong> The database and the connectors are dropped after the backup is written, and {name}&rsquo;s images are put away with it. The house cannot bring {name} back by itself.
              </Note>
              <Field label={`Type ${detail.slug} to confirm`} mono value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
              <div className="row">
                <Button type="submit" variant="danger" small disabled={!deleteMatches(typed, detail.slug) || doing.busy !== null}>{doing.busy === "delete" ? "Starting…" : `Delete ${name}`}</Button>
                <Button small onClick={() => { setAsking(false); setTyped(""); }}>Cancel</Button>
              </div>
            </Confirm>
          )}
        </div>
      )}
    </Section>
  );
}

function DeleteUnnamed({ name, onLeave }: { name: string; onLeave: () => void }) {
  return (
    <div className="col" aria-live="polite">
      <span style={{ fontWeight: 500 }}>Deleting {name}</span>
      <Note tone="amber">The server took the delete but did not say how it is going, so this page cannot follow it. Go back to your minds to see whether {name} is gone.</Note>
      <div className="row"><Button small onClick={onLeave}>Back to your minds</Button></div>
    </div>
  );
}

function DeleteJob({ job, name, stalled, onLeave }: { job: JobView; name: string; stalled: "forgotten" | "silent" | "unnamed" | null; onLeave: () => void }) {
  const progress = stepsDone(job);
  const over = job.status !== "running";
  return (
    <div className="col" aria-live="polite">
      <div className="between">
        <span style={{ fontWeight: 500 }}>{job.status === "done" ? `${name} is deleted` : job.status === "failed" ? `Deleting ${name} did not finish` : `Deleting ${name}`}</span>
        <Chip tone={job.status === "done" ? "green" : job.status === "failed" ? "red" : "amber"}>
          {job.status === "running" ? `${progress.done} of ${progress.total} steps` : job.status}
        </Chip>
      </div>
      <div className={over ? undefined : "beam"}>
        <ol className="log" aria-label="The steps of the delete">
          {job.steps.map((s) => (
            <li key={s.key}>
              <span className={s.status === "done" ? "ok" : s.status === "running" ? "run" : s.status === "failed" ? "fail" : "wait"}>{s.status}</span>
              <span>{s.label}{s.detail ? ` · ${s.detail}` : ""}</span>
              <span className="faint">{s.status === "running" ? "…" : s.durationMs !== null ? msLabel(s.durationMs) : ""}</span>
            </li>
          ))}
        </ol>
      </div>
      {job.error && <Note tone="red" icon="!" role="alert">{job.error}</Note>}
      {stalled === "forgotten" && !over && <Note tone="amber">The server no longer remembers this job. Go back to your minds to see whether {name} is still listed.</Note>}
      {stalled === "silent" && !over && <Note tone="amber">{LOST_TOUCH_WORDS}</Note>}
      {over && <div className="row"><Button small variant={job.status === "done" ? "primary" : "quiet"} onClick={onLeave}>Back to your minds</Button></div>}
    </div>
  );
}
