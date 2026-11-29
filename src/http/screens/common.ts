/**
 * What every dashboard view shares (src/http/handlers/screens.ts dispatches to them).
 *
 * The doctrine of the whole family is "you see everything, touch nothing": a stethoscope, not a scalpel.
 * A view only SELECTs. It never calls a function that marks, bumps or advances anything (no
 * access counts, no salience, no thread or carry updates, no tick, no landing), and it
 * reaches the mind's database only through dbOf(env), one pool per mind.
 */

import { dbOf } from "../../db";
import { listTenants } from "../../tenant";
import { baseSlugOf } from "../../minds/names";
import { mindTimeZone } from "../../shared/time";
import type { Env } from "../../types";
import { observationCurrent, observationLive } from "../../memory/unlinked";

/** What a view is handed: the mind's env (one database), the request's query, and the clock. */
export interface ScreenCtx {
  env: Env;
  url: URL;
  /** The mind's slug as the house knows it (upper case). */
  slug: string;
  now: Date;
  /** The mind's zone: the day "today" and the hour of a call are counted in. */
  tz: string;
}

export function screenCtx(env: Env, url: URL, slug: string, now = new Date()): ScreenCtx {
  return { env, url, slug, now, tz: mindTimeZone(env) };
}

/** The deepest row a page may reach. Paging is by OFFSET, and a request for the millionth row is a mistake. */
export const MAX_OFFSET = 1_000_000;

/** A refusal in plain words; the dispatcher answers it as { error } with the status. */
export class ScreenError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "ScreenError";
  }
}

/** A count or number out of a database value (pg hands bigint counts over as strings); 0 for anything else. */
export function num(v: unknown): number {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
}

/** A number, or null when there is none. */
export function numOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const x = Number(v);
  return Number.isFinite(x) ? x : null;
}

/** An ISO time out of a Date or a string from the database, or null. */
export function iso(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

/** The text on one line, cut to `max` characters (an ellipsis marks a cut). */
export function oneLine(text: unknown, max: number): string {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** A whole-number query parameter from `min` to `max`, `fallback` when absent; anything else is refused. */
export function intParam(url: URL, name: string, fallback: number, min: number, max: number): number {
  const raw = url.searchParams.get(name);
  if (raw === null || raw === "") return fallback;
  if (!/^\d{1,9}$/.test(raw)) throw new ScreenError(400, `${name} must be a whole number from ${min} to ${max}.`);
  const value = Number(raw);
  if (value < min || value > max) throw new ScreenError(400, `${name} must be a whole number from ${min} to ${max}.`);
  return value;
}

/** A query parameter that must be one of `allowed`, `fallback` when absent. */
export function choiceParam<T extends string>(url: URL, name: string, allowed: readonly T[], fallback: T): T {
  const raw = url.searchParams.get(name);
  if (raw === null || raw === "") return fallback;
  if ((allowed as readonly string[]).includes(raw)) return raw as T;
  throw new ScreenError(400, `${name} must be one of ${allowed.join(", ")}.`);
}

/**
 * Whom this mind is, for a card: its configured name (MIND_NAME), else the entity it anchored as itself
 * (mind_self), else its slug in lower case; the pronouns it or its configuration gave; its zone; and its hue.
 */
export async function mindFace(ctx: ScreenCtx): Promise<{ slug: string; name: string; pronouns: string | null; timezone: string; hue: string | null }> {
  let anchored: { name: string | null; pronouns: string | null } | null = null;
  try {
    anchored = await dbOf(ctx.env).one<{ name: string | null; pronouns: string | null }>(
      `SELECT e.name, s.pronouns FROM mind_self s JOIN entities e ON e.id = s.entity_id LIMIT 1`,
    );
  } catch {
    anchored = null;
  }
  return {
    slug: ctx.slug,
    name: ctx.env.MIND_NAME?.trim() || anchored?.name || ctx.slug.toLowerCase(),
    pronouns: ctx.env.MIND_PRONOUNS?.trim() || anchored?.pronouns || null,
    timezone: ctx.tz,
    hue: hueOf(ctx),
  };
}

/** The hue the house chose for a mind added from the dashboard (src/minds/) or for the first mind (the guide gives it one); null for another mind named in the settings, which has none. */
function hueOf(ctx: ScreenCtx): string | null {
  try {
    if (ctx.slug.toUpperCase() === baseSlugOf(ctx.env)) return ctx.env.MINDS?.base().hue ?? null;
    const served = listTenants(ctx.env).find((t) => t.slug === ctx.slug);
    if (served?.source !== "registry") return null;
    return ctx.env.MINDS?.find(ctx.slug)?.hue ?? null;
  } catch {
    return null;
  }
}

/** Every switch the mind has set, by key: the whole table is a handful of rows. */
export async function readSwitches(ctx: ScreenCtx): Promise<Map<string, { value: unknown; updatedAt: string | null }>> {
  const out = new Map<string, { value: unknown; updatedAt: string | null }>();
  try {
    const rows = await dbOf(ctx.env).many<{ key: string; value: unknown; updated_at: unknown }>(`SELECT key, value, updated_at FROM mind_settings`);
    for (const r of rows) out.set(r.key, { value: r.value, updatedAt: iso(r.updated_at) });
  } catch {
    /* unreadable: every switch reads as not set */
  }
  return out;
}

/** A switch is on only when stored true (the rule every external flow follows). */
export function isOn(switches: Awaited<ReturnType<typeof readSwitches>>, key: string): boolean {
  return switches.get(key)?.value === true;
}

/**
 * The memory states, once: a memory is archived, or superseded, or live. Lab counts, Sky flags and the Database filter all
 * read them this way. Superseded is replaced: superseded, or past its valid_until, as OBSERVATION_LIVE reads it (round 2, X8).
 */
export const obsStateSql = (a: string): string =>
  `CASE WHEN ${a}.archived_at IS NOT NULL THEN 'archived' WHEN NOT (${observationCurrent(a)}) THEN 'superseded' ELSE 'live' END`;

/** The Database filter's memory states, as obsStateSql names them. */
export const obsStatesOf = (a: string): Record<"live" | "archived" | "superseded", string> => ({
  live: observationLive(a),
  archived: `${a}.archived_at IS NOT NULL`,
  superseded: `${a}.archived_at IS NULL AND NOT (${observationCurrent(a)})`,
});

/**
 * A tool call that failed: it threw, or a bookkeeping class says so. A refusal (err 'refused', src/mcp/protocol.ts) is not one: the
 * tool answered that it would not, and told the mind why. Home's flag, the Logs count and the Logs "failed" filter all use this.
 */
export const CALL_FAILED_SQL = `(NOT ok AND err IS DISTINCT FROM 'refused')`;
/** A tool call the tool refused (logged ok = false, err 'refused'). Counted apart, never as a failure. */
export const CALL_REFUSED_SQL = `(NOT ok AND err = 'refused')`;
