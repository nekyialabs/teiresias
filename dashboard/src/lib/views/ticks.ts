/**
 * The daemon's ticks as the Lab and the Logs read them (`last_tick` in /lab, `ticks.rows` in /logs): a tick is
 * one run of the nightly work and its passes are the rows that ran. Read through the tolerant helpers, so a
 * tick missing a field is still a tick. Pure (tests/dashboard-lab.test.ts).
 */

import { count, countOrNull, list, record, text, textOrNull } from "../normalize";
import { msLabel } from "./units";

export interface TickPass {
  pass: string;
  status: "ok" | "fail";
  ms: number | null;
  n: number | null;
  ref: number | null;
  note: string | null;
}

export interface Tick {
  at: string;
  night: boolean;
  passes: number;
  passes_ok: number;
  passes_failed: number;
  ms: number;
  notes: string | null;
  detail: TickPass[];
}

function passOf(v: unknown): TickPass | null {
  const p = record(v);
  const name = text(p.pass);
  if (!name) return null;
  return { pass: name, status: p.status === "fail" ? "fail" : "ok", ms: countOrNull(p.ms), n: countOrNull(p.n), ref: countOrNull(p.ref), note: textOrNull(p.note) };
}

/** One tick; null when it has no time (it cannot be placed). */
export function normalizeTick(v: unknown): Tick | null {
  const t = record(v);
  const at = textOrNull(t.at);
  if (!at) return null;
  const detail = list(t.detail).map(passOf).filter((p): p is TickPass => p !== null);
  return {
    at,
    night: t.night === true,
    passes: count(t.passes, detail.length),
    passes_ok: count(t.passes_ok),
    passes_failed: count(t.passes_failed),
    ms: count(t.ms),
    notes: textOrNull(t.notes),
    detail,
  };
}

export function normalizeTicks(v: unknown): Tick[] {
  return list(v).map(normalizeTick).filter((t): t is Tick => t !== null);
}

/** "21 of 21 ok", or "20 of 21 ok · 1 failed". */
export function tickResult(t: Tick): { text: string; failed: boolean } {
  const done = `${t.passes_ok} of ${t.passes} ok`;
  return t.passes_failed > 0 ? { text: `${done} · ${t.passes_failed} failed`, failed: true } : { text: done, failed: false };
}

/** What one pass says about itself: its note, else a plain word for how it went. */
export function passDoing(p: TickPass): string {
  if (p.note) return p.note;
  return p.status === "fail" ? "failed; the cause is in the server log" : "ran; nothing to count";
}

/** A pass's time in words. */
export const passTook = (p: TickPass): string => msLabel(p.ms);
