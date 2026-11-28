/**
 * Where the first-run guide has got to, for the parts of it that nothing else in the house records.
 *
 *   <home>/setup.json   (mode 0600 where the OS has modes)
 *     { "version": 1, "startedAt": "<iso>", "cloudflare": "skipped" | null,
 *       "consentReviewedAt": "<iso>" | null, "finishedAt": "<iso>" | null }
 *
 * The guide is resumed from the server's state, never from the browser: whether a password is set (house.json),
 * whether the first mind has been given its details (minds.json), whether Cloudflare is configured (the settings
 * file), whether a connector exists (minds.json), and this file for the three things that leave no other trace: that
 * Cloudflare was skipped, that the switches were looked at (leaving every one off writes nothing), and that the
 * person chose to finish or to leave the rest for later.
 *
 * The file is made at the moment the guide sets the password. A house that has no such file, because it was made
 * before the guide existed or its password was set some other way, has no guide to finish: /setup stays closed to
 * it. Nothing here is secret. A file that cannot be read is treated as "no guide": it never traps anyone in it.
 */
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

export interface SetupProgress {
  version: 1;
  startedAt: string;
  cloudflare: "skipped" | null;
  consentReviewedAt: string | null;
  finishedAt: string | null;
}

export type ProgressMark = "cloudflare-skipped" | "consent-reviewed" | "finished";
export const PROGRESS_MARKS: readonly ProgressMark[] = ["cloudflare-skipped", "consent-reviewed", "finished"];

const textOrNull = (v: unknown): v is string | null => v === null || typeof v === "string";

export class SetupProgressStore {
  private readonly file: string;

  constructor(readonly dir: string) {
    this.file = path.join(dir, "setup.json");
  }

  /** The progress, or null when there is no guide to follow (no file, or one that cannot be read). */
  read(): SetupProgress | null {
    if (!existsSync(this.file)) return null;
    try {
      const f = JSON.parse(readFileSync(this.file, "utf8")) as Partial<SetupProgress> | null;
      if (
        !f || typeof f !== "object" || f.version !== 1 || typeof f.startedAt !== "string" ||
        !(f.cloudflare === null || f.cloudflare === "skipped") || !textOrNull(f.consentReviewedAt) || !textOrNull(f.finishedAt)
      ) {
        return null;
      }
      return { version: 1, startedAt: f.startedAt, cloudflare: f.cloudflare, consentReviewedAt: f.consentReviewedAt, finishedAt: f.finishedAt };
    } catch {
      return null;
    }
  }

  private write(progress: SetupProgress): void {
    mkdirSync(this.dir, { recursive: true });
    const temp = path.join(this.dir, `setup.json.${randomBytes(6).toString("hex")}.tmp`);
    try {
      writeFileSync(temp, JSON.stringify(progress, null, 2), { mode: 0o600 });
      try {
        chmodSync(temp, 0o600);
      } catch {
        /* the OS has no modes (Windows): the home's own access list is what protects it */
      }
      renameSync(temp, this.file);
    } catch (error) {
      rmSync(temp, { force: true });
      throw error;
    }
  }

  /** The guide begins: made when the password is set through it. An earlier file is kept as it is. */
  start(now: Date = new Date()): void {
    if (existsSync(this.file)) return;
    this.write({ version: 1, startedAt: now.toISOString(), cloudflare: null, consentReviewedAt: null, finishedAt: null });
  }

  /** Whether there is a guide and it is not finished: /setup is open to the signed-in house. */
  isOpen(): boolean {
    const progress = this.read();
    return progress !== null && progress.finishedAt === null;
  }

  /** Note that something was done. Returns the progress as it now is, or null when there is no guide. */
  mark(mark: ProgressMark, now: Date = new Date()): SetupProgress | null {
    const progress = this.read();
    if (!progress) return null;
    const at = now.toISOString();
    if (mark === "cloudflare-skipped") progress.cloudflare = "skipped";
    else if (mark === "consent-reviewed") progress.consentReviewedAt ??= at;
    else progress.finishedAt ??= at;
    this.write(progress);
    return progress;
  }
}
