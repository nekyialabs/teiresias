/**
 * Making a mind and deleting one: the orchestration, step by step, as jobs (jobs.ts) the dashboard can follow.
 * What it asks of Postgres comes through MindProvisioner (pg-admin.ts), so the order, the rollback and the
 * registry are tested with a fake.
 *
 * Making: role, database, pgvector, close the door, migrations, starting settings, and only then the registry
 * entry. A mind that is not in the registry is not served, so a failure before the last step leaves nothing
 * behind but what this attempt made, and the rollback takes exactly that away (never a role or database that was
 * there before: a step that failed to make something does not drop it).
 *
 * Deleting: refuse its connectors at once, back it up (pg_dump, unless the caller said not to), close the pooled
 * connections, drop the database and the role, put away its images, and remove it from the registry. Before the
 * database is dropped a failure puts the mind back as it was; after, it stays refused and a second delete
 * finishes the job (every drop is "if it exists").
 */
import { existsSync, mkdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";

import { errClass } from "../shared/err-class";
import * as say from "../voice/minds";
import { databaseNamesFor, type NewMind } from "./names";
import type { Job, JobStep } from "./jobs";
import type { Minds } from "./minds";
import type { AuditWho } from "./audit";
import { connectionUrl, type MindProvisioner } from "./pg-admin";
import type { StoredMind } from "./registry";

class StepFailed extends Error {
  constructor(readonly step: JobStep, readonly why: string) {
    super(why);
  }
}

/** One plain line from an error, with every known secret taken out of it. */
function plainWhy(error: unknown, secrets: readonly string[]): string {
  let text = error instanceof Error ? error.message : String(error);
  for (const secret of secrets.filter((s) => s.length >= 6)) text = text.split(secret).join("<secret>");
  const line = text.split("\n")[0].trim().slice(0, 240);
  return line || "no reason was given";
}

/** What a step's work returns to say it chose not to act: it is marked skipped, with the reason. */
const skipped = (why: string) => ({ skipped: why }) as const;

async function runStep(
  minds: Minds,
  job: Job,
  key: string,
  secrets: readonly string[],
  work: (step: JobStep) => Promise<string | void | { skipped: string }>,
  options: { label?: string; rollback?: boolean } = {},
): Promise<JobStep> {
  const step = minds.jobs.begin(job, key, options.label, options.rollback ?? false);
  try {
    const result = await work(step);
    if (result && typeof result === "object") minds.jobs.finish(step, "skipped", result.skipped);
    else minds.jobs.finish(step, "done", typeof result === "string" ? result : undefined);
    return step;
  } catch (error) {
    const why = plainWhy(error, secrets);
    console.error(`[minds] ${job.kind} ${job.slug}: "${key}" failed (${errClass(error)})`);
    minds.jobs.finish(step, "failed", why);
    throw new StepFailed(step, why);
  }
}

function provisioner(minds: Minds): MindProvisioner {
  if (!minds.provisioner) throw new Error("no provisioner");
  return minds.provisioner;
}

// ─── Making a mind ──────────────────────────────────────────────────────────

const CREATE_STEPS = [
  { key: "role", label: say.STEP_LABELS.role },
  { key: "database", label: say.STEP_LABELS.database },
  { key: "pgvector", label: say.STEP_LABELS.pgvector },
  { key: "door", label: say.STEP_LABELS.door },
  { key: "migrations", label: say.STEP_LABELS.migrations },
  { key: "settings", label: say.STEP_LABELS.settings },
  { key: "register", label: say.STEP_LABELS.register },
];

/**
 * Begin making a mind and answer with its job. The caller has checked the fields, the slug and that a provisioner
 * exists. The attempt is written to the registry (`creating`) before anything is made in Postgres, so that a
 * server that dies half-way leaves a record of exactly which role and database were its own: the next attempt for
 * the same short name takes them up and carries on (every step is safe to run again), and they can be cleaned away
 * (cleanLeftover). Throws RegistryError if the file cannot be written.
 */
export function startCreate(minds: Minds, input: NewMind, who: AuditWho): Job {
  const resume = minds.registry.mutate((state) => {
    const earlier = Object.hasOwn(state.creating, input.slug);
    state.creating[input.slug] = { startedAt: new Date(minds.now()).toISOString() };
    return earlier;
  });
  const job = minds.jobs.start("create", input.slug, CREATE_STEPS);
  minds.audit.append({ who, action: "mind.create", slug: input.slug, outcome: "started", job: job.id, ...(resume ? { detail: { resumed: true } } : {}) });
  minds.jobs.track(runCreate(minds, job, input, who, resume));
  return job;
}

async function runCreate(minds: Minds, job: Job, input: NewMind, who: AuditWho, resume: boolean): Promise<void> {
  const p = provisioner(minds);
  const { database, role } = databaseNamesFor(input.slug);
  const password = minds.newDatabasePassword();
  const secrets = [password];
  const connection = { host: minds.host, port: minds.port, database, user: role, password };
  const made = { role: false, database: false };
  try {
    await runStep(minds, job, "role", secrets, async () => {
      // An earlier attempt of ours died after making the login: its password went with it, so it is set again.
      if (resume && (await p.roleExists(role))) {
        await p.setRolePassword(role, password);
        made.role = true;
        return say.STEP_TAKEN_UP;
      }
      await p.createRole(role, password);
      made.role = true;
    });
    await runStep(minds, job, "database", secrets, async () => {
      if (resume && (await p.databaseExists(database))) {
        made.database = true;
        return say.STEP_TAKEN_UP;
      }
      await p.createDatabase(database, role);
      made.database = true;
    });
    await runStep(minds, job, "pgvector", secrets, () => p.addVector(database));
    await runStep(minds, job, "door", secrets, () => p.closeDoor(database));
    await runStep(minds, job, "migrations", secrets, async (step) => {
      const total = minds.migrationTotal();
      let count = 0;
      step.detail = say.STEP_MIGRATION_PROGRESS(0, total);
      const result = await p.migrate(connection, () => {
        count += 1;
        step.detail = say.STEP_MIGRATION_PROGRESS(count, total);
      });
      return say.STEP_MIGRATION_PROGRESS(result.applied, result.total);
    });
    await runStep(minds, job, "settings", secrets, () => p.seedSettings(connection));
    await runStep(minds, job, "register", secrets, async () => {
      const at = new Date(minds.now()).toISOString();
      minds.registry.mutate((state) => {
        if (state.minds.some((m) => m.slug === input.slug)) throw new Error("a mind with that short name was added meanwhile");
        delete state.creating[input.slug];
        const stored: StoredMind = {
          slug: input.slug,
          name: input.name,
          pronouns: input.pronouns,
          timezone: input.timezone,
          hue: input.hue,
          with: input.with,
          createdAt: at,
          status: "active",
          pausedAt: null,
          database: { name: database, role, password },
          signingKey: minds.newSigningKey(),
          sessionEpoch: 0,
          connectors: [],
        };
        state.minds.push(stored);
      });
    });
    minds.jobs.done(job);
    minds.audit.append({ who, action: "mind.create", slug: input.slug, outcome: "ok", job: job.id });
  } catch (error) {
    const failed = error instanceof StepFailed ? error : null;
    if (!failed) console.error(`[minds] create ${input.slug} stopped (${errClass(error)})`);
    const cleaned = await rollbackCreate(minds, job, p, made, { database, role, url: connectionUrl(connection) }, secrets);
    // Nothing left of this attempt (or nothing of it was ever made): it is no longer a leftover.
    if (cleaned) {
      try {
        minds.registry.mutate((state) => void delete state.creating[input.slug]);
      } catch {
        /* the entry stays, and is listed as a leftover that can be cleaned */
      }
    }
    const label = failed?.step.label ?? "Making the mind";
    minds.jobs.fail(job, say.CREATE_FAILED(label, failed?.why ?? plainWhy(error, secrets), cleaned) + (cleaned ? "" : ` ${say.ROLLBACK_INCOMPLETE(database, role)}`));
    minds.audit.append({ who, action: "mind.create", slug: input.slug, outcome: "failed", job: job.id, reason: failed?.step.key ?? "unexpected" });
  }
}

/** Take away what this attempt made, in the reverse order. True when nothing was left. */
async function rollbackCreate(
  minds: Minds,
  job: Job,
  p: MindProvisioner,
  made: { role: boolean; database: boolean },
  names: { database: string; role: string; url: string },
  secrets: readonly string[],
): Promise<boolean> {
  let clean = true;
  if (made.database) {
    try {
      await runStep(minds, job, "rollbackDatabase", secrets, async () => {
        await minds.release(names.url);
        await p.dropDatabase(names.database);
      }, { label: say.STEP_LABELS.rollbackDatabase, rollback: true });
    } catch {
      clean = false;
    }
  }
  if (made.role) {
    try {
      await runStep(minds, job, "rollbackRole", secrets, () => p.dropRole(names.role), { label: say.STEP_LABELS.rollbackRole, rollback: true });
    } catch {
      clean = false;
    }
  }
  // The steps that never ran are said so, rather than left looking as if they were still to come.
  for (const step of job.steps) if (step.status === "waiting") minds.jobs.finish(step, "skipped");
  return clean;
}

// ─── Deleting a mind ────────────────────────────────────────────────────────

const DELETE_STEPS = [
  { key: "lock", label: say.STEP_LABELS.lock },
  { key: "backup", label: say.STEP_LABELS.backup },
  { key: "release", label: say.STEP_LABELS.release },
  { key: "dropDatabase", label: say.STEP_LABELS.dropDatabase },
  { key: "dropRole", label: say.STEP_LABELS.dropRole },
  { key: "images", label: say.STEP_LABELS.images },
  { key: "unregister", label: say.STEP_LABELS.unregister },
];

function stamp(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}

export interface DeleteOptions {
  withoutBackup: boolean;
}

/**
 * Something that makes a drop unsafe, or null. A mind's database and login are dropped only if they are the names
 * its short name gives (so a hand-edited minds.json cannot point a delete at another database) and no mind named in
 * the settings uses that database. `inUseByTheSettings` says which database names those are.
 */
export function unsafeToDrop(slug: string, database: string, role: string, inUseByTheSettings: ReadonlySet<string>): string | null {
  const names = databaseNamesFor(slug);
  if (database !== names.database || role !== names.role) return say.DROP_NOT_ITS_NAMES;
  if (inUseByTheSettings.has(database)) return say.DROP_IN_USE_BY_SETTINGS;
  return null;
}

/** Begin deleting a mind added here and answer with its job. The caller has checked the confirmation and the backup; `guard` is asked once more before anything changes. */
export function startDelete(minds: Minds, mind: StoredMind, options: DeleteOptions, who: AuditWho, guard: () => string | null = () => null): Job {
  const job = minds.jobs.start("delete", mind.slug, DELETE_STEPS);
  minds.audit.append({ who, action: "mind.delete", slug: mind.slug, outcome: "started", job: job.id, detail: { backup: !options.withoutBackup } });
  minds.jobs.track(runDelete(minds, job, mind, options, who, guard));
  return job;
}

/** Move a folder, trying again a few times: on Windows a folder something has open refuses to move for a moment. Throws the last error; nothing is removed. */
async function moveFolder(minds: Minds, from: string, to: string): Promise<void> {
  const tries = 5;
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      await minds.rename(from, to);
      return;
    } catch (error) {
      last = error;
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES") break;
      if (i < tries - 1) await new Promise((resolve) => setTimeout(resolve, minds.renameWaitMs));
    }
  }
  throw last;
}

async function runDelete(minds: Minds, job: Job, mind: StoredMind, options: DeleteOptions, who: AuditWho, guard: () => string | null): Promise<void> {
  const p = provisioner(minds);
  const secrets = [mind.database.password];
  const url = minds.connectionUrlOf(mind);
  const priorStatus = mind.status === "deleting" ? "paused" : mind.status;
  const priorPausedAt = mind.pausedAt;
  let pointOfNoReturn = false;
  let backedUp = false;
  const backupName = `${mind.slug.toLowerCase()}-${stamp(minds.now())}`;
  try {
    await runStep(minds, job, "lock", secrets, async () => {
      const unsafe = guard();
      if (unsafe) throw new Error(unsafe);
      minds.registry.mutate((state) => {
        const m = state.minds.find((x) => x.slug === mind.slug);
        if (!m) throw new Error("the mind is no longer listed");
        m.status = "deleting";
        m.sessionEpoch += 1;
      });
    });
    await runStep(minds, job, "backup", secrets, async () => {
      if (options.withoutBackup) return skipped(say.STEP_SKIPPED_NO_BACKUP);
      if (!(await p.databaseExists(mind.database.name))) return skipped(say.STEP_SKIPPED_NO_DATABASE);
      mkdirSync(minds.backupsDir, { recursive: true, mode: 0o700 });
      await p.backup(minds.connectionOf(mind), path.join(minds.backupsDir, `${backupName}.dump`));
      backedUp = true;
      return `${backupName}.dump`;
    });
    await runStep(minds, job, "release", secrets, () => minds.release(url));
    pointOfNoReturn = true;
    await runStep(minds, job, "dropDatabase", secrets, () => p.dropDatabase(mind.database.name));
    await runStep(minds, job, "dropRole", secrets, () => p.dropRole(mind.database.role));
    await runStep(minds, job, "images", secrets, async () => {
      const dir = minds.imagesDirFor(mind.slug);
      if (!existsSync(dir)) return "It had no images.";
      // Removed only when the caller said to go without a backup. Otherwise always put away, even on a retry that
      // finds the database already gone and so writes no new dump: the images are not in any dump, and this may be
      // the only copy there is.
      if (options.withoutBackup) {
        await rm(dir, { recursive: true, force: true });
        return "Removed.";
      }
      mkdirSync(minds.backupsDir, { recursive: true, mode: 0o700 });
      await moveFolder(minds, dir, path.join(minds.backupsDir, `${backupName}-images`));
      return `Moved to the backups folder as ${backupName}-images.`;
    });
    minds.forgetBucket(mind.slug);
    await runStep(minds, job, "unregister", secrets, async () => {
      minds.registry.mutate((state) => {
        state.minds = state.minds.filter((m) => m.slug !== mind.slug);
      });
    });
    minds.jobs.done(job);
    minds.audit.append({ who, action: "mind.delete", slug: mind.slug, outcome: "ok", job: job.id, detail: { backup: backedUp } });
  } catch (error) {
    const failed = error instanceof StepFailed ? error : null;
    if (!failed) console.error(`[minds] delete ${mind.slug} stopped (${errClass(error)})`);
    if (!pointOfNoReturn) {
      // Nothing was dropped: the mind goes back to how it was.
      try {
        minds.registry.mutate((state) => {
          const m = state.minds.find((x) => x.slug === mind.slug);
          if (m && m.status === "deleting") {
            m.status = priorStatus;
            m.pausedAt = priorPausedAt;
          }
        });
      } catch {
        /* said below: the mind stays refused */
      }
    }
    for (const step of job.steps) if (step.status === "waiting") minds.jobs.finish(step, "skipped");
    minds.jobs.fail(job, say.DELETE_FAILED(failed?.step.label ?? "Deleting the mind", failed?.why ?? plainWhy(error, secrets), pointOfNoReturn));
    minds.audit.append({ who, action: "mind.delete", slug: mind.slug, outcome: "failed", job: job.id, reason: failed?.step.key ?? "unexpected" });
  }
}

// ─── Cleaning away what an interrupted creation left ────────────────────────

/**
 * Drop the login and database an interrupted creation left, and the record of it. Only the pair the short name
 * gives, only when the registry says an attempt for that name was begun and never finished, and never one that is
 * a registered mind's or is in use by the settings. Every drop is "if it exists". Throws with a plain sentence.
 */
export async function cleanLeftover(minds: Minds, slug: string, inUseByTheSettings: ReadonlySet<string>): Promise<void> {
  const p = provisioner(minds);
  const { database, role } = databaseNamesFor(slug);
  const unsafe = unsafeToDrop(slug, database, role, inUseByTheSettings);
  if (unsafe) throw new Error(unsafe);
  await p.dropDatabase(database);
  await p.dropRole(role);
  minds.registry.mutate((state) => void delete state.creating[slug]);
}
