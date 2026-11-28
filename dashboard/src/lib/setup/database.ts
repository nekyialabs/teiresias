/**
 * Step 3: the database checks (GET /api/admin/setup/database), as the log the page shows. Read-only on the server.
 * A warning (a step of the layout still to come) lets the person on; a failure does not, and says what to run.
 *
 * Pure (tests/dashboard-setup.test.ts).
 */

import { flag, list, record, text } from "../normalize";
import { msLabel } from "../views/units";

export interface DatabaseCheck {
  key: string;
  label: string;
  state: "done" | "warn" | "failed";
  detail: string;
  tookMs: number | null;
}

export interface DatabaseChecks {
  checks: DatabaseCheck[];
  ok: boolean;
  dataFolder: string;
  listening: string;
}

export function normalizeDatabaseChecks(v: unknown): DatabaseChecks {
  const r = record(v);
  return {
    checks: list(r.checks).map((raw): DatabaseCheck => {
      const c = record(raw);
      return {
        key: text(c.key),
        label: text(c.label, text(c.key)),
        state: c.state === "failed" ? "failed" : c.state === "warn" ? "warn" : "done",
        detail: text(c.detail),
        tookMs: typeof c.tookMs === "number" && Number.isFinite(c.tookMs) ? c.tookMs : null,
      };
    }),
    // Fail closed: an answer that does not say it is fine is not.
    ok: flag(r.ok),
    dataFolder: text(r.dataFolder),
    listening: text(r.listening),
  };
}

export interface LogRow {
  state: "done" | "failed";
  text: string;
  took: string;
}

/** The rows of the log: a state word, what was found (and, for a warning, what it is about), and how long it took. */
export function logRows(checks: readonly DatabaseCheck[]): LogRow[] {
  return checks.map((c) => ({
    state: c.state === "failed" ? "failed" : "done",
    text: c.state === "failed" ? `${c.label} ${c.detail}` : c.state === "warn" ? `${c.label} ${c.detail}` : c.detail,
    took: c.tookMs === null ? "" : msLabel(c.tookMs),
  }));
}

/** May the person go on? Every check answered and none failed. */
export const mayContinue = (d: DatabaseChecks | null): boolean => d !== null && d.ok && d.checks.length > 0 && d.checks.every((c) => c.state !== "failed");
