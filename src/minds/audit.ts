/**
 * The audit log: one JSON line for every write the house makes through the admin routes.
 *
 *   <data dir>/audit.log   (mode 0600 where the OS has modes; append only, never rewritten or rotated here)
 *     {"time":"2026-10-26T14:03:11.000Z","who":"house","action":"connector.create","slug":"JEM","connector":"c_1a2b3c4d5e6f","outcome":"ok"}
 *
 * `who` is "house" (a signed-in person) or "admin-key". `outcome` is "ok", "refused" (with a `reason`, a fixed
 * word), "started" (a job that goes on after the answer) or "failed". `detail` carries a few fixed-vocabulary
 * facts (a switch's key and the value it was set to). Never a secret, a password, a hash or a hint: the line is
 * built from named fields only, and nothing a caller typed goes into it but a slug that was matched to a mind
 * that exists, or a connector id this server made.
 *
 * A line that cannot be written is said in the server log (its class only) and does not undo the change: the
 * log is the owner's record, not a gate.
 */
import { appendFileSync, chmodSync, closeSync, existsSync, mkdirSync, openSync, readSync, fstatSync } from "node:fs";
import path from "node:path";

export type AuditWho = "house" | "admin-key";
export type AuditOutcome = "ok" | "refused" | "started" | "failed";

export interface AuditLine {
  time: string;
  who: AuditWho;
  action: string;
  slug: string | null;
  connector: string | null;
  outcome: AuditOutcome;
  reason?: string;
  job?: string;
  detail?: Record<string, string | number | boolean>;
}

export interface AuditEntry {
  who: AuditWho;
  action: string;
  slug?: string | null;
  connector?: string | null;
  outcome: AuditOutcome;
  reason?: string;
  job?: string;
  detail?: Record<string, string | number | boolean>;
}

const TAIL_BYTES = 4 * 1024 * 1024;

export class AuditLog {
  private readonly file: string;

  constructor(readonly dir: string, private readonly now: () => number = Date.now) {
    this.file = path.join(dir, "audit.log");
  }

  append(entry: AuditEntry): void {
    const line: AuditLine = {
      time: new Date(this.now()).toISOString(),
      who: entry.who,
      action: entry.action,
      slug: entry.slug ?? null,
      connector: entry.connector ?? null,
      outcome: entry.outcome,
      ...(entry.reason ? { reason: entry.reason } : {}),
      ...(entry.job ? { job: entry.job } : {}),
      ...(entry.detail ? { detail: entry.detail } : {}),
    };
    try {
      mkdirSync(this.dir, { recursive: true });
      const fresh = !existsSync(this.file);
      appendFileSync(this.file, `${JSON.stringify(line)}\n`, { mode: 0o600 });
      if (fresh) {
        try {
          chmodSync(this.file, 0o600);
        } catch {
          /* the OS has no modes (Windows) */
        }
      }
    } catch (error) {
      console.error(`[audit] a line was not written (${(error as NodeJS.ErrnoException)?.code ?? "error"})`);
    }
  }

  /** The newest `limit` lines, newest first. Reads at most the last few megabytes of the file. */
  read(limit: number): AuditLine[] {
    if (!existsSync(this.file)) return [];
    const fd = openSync(this.file, "r");
    try {
      const size = fstatSync(fd).size;
      const start = Math.max(0, size - TAIL_BYTES);
      const buffer = Buffer.alloc(size - start);
      let read = 0;
      while (read < buffer.length) {
        const n = readSync(fd, buffer, read, buffer.length - read, start + read);
        if (n <= 0) break;
        read += n;
      }
      const lines = buffer.subarray(0, read).toString("utf8").split("\n");
      // A read that began mid-file starts mid-line: that first piece is not a line.
      if (start > 0) lines.shift();
      const out: AuditLine[] = [];
      for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
        if (!lines[i].trim()) continue;
        try {
          out.push(JSON.parse(lines[i]) as AuditLine);
        } catch {
          /* a damaged line is skipped */
        }
      }
      return out;
    } finally {
      closeSync(fd);
    }
  }
}
