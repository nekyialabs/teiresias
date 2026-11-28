/**
 * How a tick runs a pass. runPass is the one door every pass of the tick goes
 * through: it times the pass, says a failure (tagged with the mind and the
 * pass) and keeps the tick going. The stages (./stages) and the tick's opening
 * reads (./tick-reads) all run their passes through it, so none can stop the
 * next. ./index re-exports everything here, so the callers that name it there
 * (tests, scripts/maintenance) are unchanged.
 */

import type { Env } from "../types";
import { assertTickHeld } from "../shared/tick-cancellation";
import { citeRefusal, landedOf, type Refusal } from "./cite-guard";

/** The mark on every line a tick writes: which mind it was. */
export function tag(env: Env): string {
  return `[daemon ${env.MIND_TENANT_SLUG ?? "?"}]`;
}

/** A pass's news (not a failure): console.log, tagged with the mind. */
export function say(env: Env, line: string): void {
  console.log(`${tag(env)} ${line}`);
}

/**
 * A pass's count for the night log (0037): n, what it did (groups, rows,
 * risers...), and ref, a row it made (the dream). Numbers only.
 */
export interface PassCount {
  n?: number | null;
  ref?: number | null;
}

/** One pass of one tick, as runPass saw it (review 2026-09-29 item 4), with its count. */
export interface PassRecord extends PassCount {
  pass: string;
  ok: boolean;
  ms: number;
  /** The cite guard refused what the pass wrote (ok is false); absent otherwise. */
  refused?: Refusal;
}

/**
 * One pass of the tick. Resolves to what fn resolves to, or undefined when
 * it threw. An ordinary failure never escapes, so one pass cannot stop the
 * tick; the exception is lock loss (DaemonLockLost), which is rethrown because
 * the tick no longer owns the mind. A failure is said with
 * console.error, tagged with the mind and the pass. A refusal by the cite
 * guard (derived_must_cite, 0027) is a failure too, and its record says
 * why: refused, with the table (./cite-guard); and, when the pass landed
 * work in the same run before throwing it (Consolidation), how much, as the
 * record's n (round 5: "N landed before the refusal").
 */
export async function runPass<T>(
  env: Env,
  name: string,
  fn: () => Promise<T>,
  record?: PassRecord[],
  measure?: (value: T) => PassCount,
): Promise<T | undefined> {
  assertTickHeld();
  const started = Date.now();
  try {
    const value = await fn();
    const ms = Date.now() - started;
    let counted: PassCount = {};
    try {
      counted = measure ? measure(value) : {};
    } catch {
      // A count that cannot be read is no count; the pass still ran.
    }
    record?.push({ pass: name, ok: true, ms, ...counted });
    return value;
  } catch (e) {
    assertTickHeld();
    console.error(`${tag(env)} ${name} failed: ${e instanceof Error ? e.message : String(e)}`);
    // A refusal is kept on the record only when there is one, so every other
    // record is as it was, and with it what landed before it, only when
    // something did.
    const refused = citeRefusal(e);
    const landed = refused ? landedOf(e) : null;
    record?.push({
      pass: name, ok: false, ms: Date.now() - started,
      ...(refused ? { refused } : {}), ...(landed !== null ? { n: landed } : {}),
    });
    return undefined;
  }
}

/**
 * One of the tick's opening reads, guarded: the value, or null when it could not be read (a
 * failure, which runPass says and records). Only a failure is put on the tick's record: a
 * read that worked is not a pass of the night, so the night log is as it was.
 */
export async function readOrNull<T>(env: Env, name: string, fn: () => Promise<T>, passes?: PassRecord[]): Promise<T | null> {
  const own: PassRecord[] = [];
  const value = await runPass(env, name, fn, own);
  for (const record of own) if (!record.ok) passes?.push(record);
  return value ?? null;
}
