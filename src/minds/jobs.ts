/**
 * Jobs: making or deleting a mind takes a while and has steps worth showing, so the route answers with a job and
 * the dashboard reads the job until it is done. Jobs live in memory only (the last few, per server run); the
 * registry and the audit log are what last.
 *
 * A job holds no secret: its steps are labels, times and short plain details.
 */
import { randomBytes } from "node:crypto";

export type StepStatus = "waiting" | "running" | "done" | "failed" | "skipped";
export type JobStatus = "running" | "done" | "failed";

export interface JobStep {
  key: string;
  label: string;
  status: StepStatus;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  detail: string | null;
  /** A step that takes back what an earlier one made. */
  rollback: boolean;
}

export interface Job {
  id: string;
  kind: "create" | "delete";
  slug: string;
  status: JobStatus;
  steps: JobStep[];
  startedAt: string;
  finishedAt: string | null;
  /** Said plainly when the job failed; null otherwise. */
  error: string | null;
}

/** The most finished jobs kept, and how long a finished job is kept (a running job is never dropped). */
const KEEP = 50;
const FINISHED_TTL_MS = 60 * 60_000;

export class JobStore {
  private readonly jobs = new Map<string, Job>();
  private readonly running = new Set<Promise<unknown>>();

  constructor(private readonly now: () => number = Date.now) {}

  start(kind: Job["kind"], slug: string, steps: ReadonlyArray<{ key: string; label: string }>): Job {
    const job: Job = {
      id: `j_${randomBytes(8).toString("hex")}`,
      kind,
      slug,
      status: "running",
      steps: steps.map((s) => ({ ...s, status: "waiting", startedAt: null, finishedAt: null, durationMs: null, detail: null, rollback: false })),
      startedAt: new Date(this.now()).toISOString(),
      finishedAt: null,
      error: null,
    };
    this.jobs.set(job.id, job);
    this.prune();
    return job;
  }

  /** Forget finished jobs older than an hour, and the oldest finished ones past the count. A running job is never forgotten. */
  private prune(): void {
    const at = this.now();
    for (const [id, job] of this.jobs) {
      if (job.finishedAt && at - Date.parse(job.finishedAt) > FINISHED_TTL_MS) this.jobs.delete(id);
    }
    for (const [id, job] of this.jobs) {
      if (this.jobs.size <= KEEP) break;
      if (job.status !== "running") this.jobs.delete(id);
    }
  }

  get(id: string): Job | undefined {
    this.prune();
    return this.jobs.get(id);
  }

  /** Whether a job of this kind is still running for the slug. */
  busy(slug: string): boolean {
    for (const job of this.jobs.values()) if (job.slug === slug && job.status === "running") return true;
    return false;
  }

  /** Run `work` in the background, remembered so a caller (a test, a shutdown) can wait for it. */
  track(work: Promise<unknown>): void {
    const tracked = work.catch(() => undefined).finally(() => this.running.delete(tracked));
    this.running.add(tracked);
  }

  async idle(): Promise<void> {
    while (this.running.size) await Promise.all([...this.running]);
  }

  /** Begin a step (add it, when it is a rollback step that was not planned). */
  begin(job: Job, key: string, label?: string, rollback = false): JobStep {
    let step = job.steps.find((s) => s.key === key);
    if (!step) {
      step = { key, label: label ?? key, status: "waiting", startedAt: null, finishedAt: null, durationMs: null, detail: null, rollback };
      job.steps.push(step);
    }
    step.status = "running";
    step.startedAt = new Date(this.now()).toISOString();
    return step;
  }

  finish(step: JobStep, status: Exclude<StepStatus, "waiting" | "running">, detail?: string): void {
    step.status = status;
    step.finishedAt = new Date(this.now()).toISOString();
    step.durationMs = step.startedAt ? Math.max(0, Date.parse(step.finishedAt) - Date.parse(step.startedAt)) : null;
    if (detail !== undefined) step.detail = detail;
  }

  done(job: Job): void {
    job.status = "done";
    job.finishedAt = new Date(this.now()).toISOString();
  }

  fail(job: Job, error: string): void {
    job.status = "failed";
    job.error = error;
    job.finishedAt = new Date(this.now()).toISOString();
  }
}
