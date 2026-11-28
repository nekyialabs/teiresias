/**
 * The System page: the house itself, never the minds in it. Its reads are the list of minds
 * (GET /api/admin/minds, with the registry's state and any leftovers an interrupted creation made), the audit
 * log (GET /api/admin/audit) and the server's health (GET /health). Its changes are the house's own: clean up a
 * leftover, change the password, sign out everywhere.
 *
 * Pure (tests/dashboard-system.test.ts).
 */

import { nameFromSlug } from "../format";
import { count, flag, list, record, text, textOrNull } from "../normalize";
import { FALLBACK_APPS, type MindStatus } from "./settings";

// ── The minds ───────────────────────────────────────────────────────────

export interface HouseMind {
  slug: string;
  name: string | null;
  pronouns: string | null;
  hue: string | null;
  source: "env" | "registry";
  base: boolean;
  status: MindStatus;
  created: string | null;
  connectors: { count: number; lastUsedAt: string | null };
}

export interface Leftover {
  slug: string;
  startedAt: string | null;
}

export interface HouseMinds {
  minds: HouseMind[];
  hues: string[];
  apps: string[];
  /** "unreadable": minds.json could not be read, and what is listed is the last good copy. */
  registry: "ok" | "unreadable";
  leftovers: Leftover[];
}

const STATUSES: readonly MindStatus[] = ["active", "paused", "deleting", "interrupted", "unavailable"];

function mindOf(v: unknown): HouseMind | null {
  const m = record(v);
  const slug = text(m.slug);
  if (!slug) return null;
  const c = record(m.connectors);
  return {
    slug,
    name: textOrNull(m.name),
    pronouns: textOrNull(m.pronouns),
    hue: textOrNull(m.hue),
    source: m.source === "env" ? "env" : "registry",
    base: flag(m.base),
    status: (STATUSES as readonly string[]).includes(m.status as string) ? (m.status as MindStatus) : "active",
    created: textOrNull(m.created),
    connectors: { count: count(c.count), lastUsedAt: textOrNull(c.lastUsedAt) },
  };
}

function leftoverOf(v: unknown): Leftover | null {
  const l = record(v);
  const slug = text(l.slug);
  return slug ? { slug, startedAt: textOrNull(l.startedAt) } : null;
}

const stringsOf = (v: unknown): string[] => list(v).filter((s): s is string => typeof s === "string" && s !== "");

/** GET /api/admin/minds, with every field there. */
export function normalizeHouseMinds(v: unknown): HouseMinds {
  const r = record(v);
  const apps = stringsOf(r.apps);
  return {
    minds: list(r.minds).map(mindOf).filter((m): m is HouseMind => m !== null),
    hues: stringsOf(r.hues),
    apps: apps.length ? apps : [...FALLBACK_APPS],
    registry: r.registry === "unreadable" ? "unreadable" : "ok",
    leftovers: list(r.leftovers).map(leftoverOf).filter((l): l is Leftover => l !== null),
  };
}

/** The name a mind goes by in the list. */
export const mindTitle = (m: Pick<HouseMind, "name" | "slug">): string => m.name ?? nameFromSlug(m.slug);

/** A status in words, with the colour a chip takes. */
export function statusChip(status: MindStatus): { text: string; tone: "blue" | "amber" | "red" | "plain" } {
  switch (status) {
    case "active": return { text: "active", tone: "blue" };
    case "paused": return { text: "paused", tone: "amber" };
    case "deleting": return { text: "being deleted", tone: "amber" };
    case "interrupted": return { text: "delete interrupted", tone: "red" };
    case "unavailable": return { text: "unavailable", tone: "red" };
  }
}

/** Where a mind is kept: in the server's settings, or added here. */
export const sourceWords = (m: Pick<HouseMind, "source" | "base">): string => (m.base ? "first mind, in the settings" : m.source === "env" ? "in the settings" : "added here");

/** "2 connectors", "1 connector", "none yet". */
export function connectorsWords(m: Pick<HouseMind, "connectors" | "source">): string {
  if (m.source === "env") return "keys in the settings";
  const n = m.connectors.count;
  return n === 0 ? "none yet" : `${n} connector${n === 1 ? "" : "s"}`;
}

/** The sentence over the minds when minds.json could not be read; null when it could. */
export function registryNote(registry: HouseMinds["registry"]): string | null {
  return registry === "unreadable"
    ? "The file that lists the minds added here could not be read just now. This is the last good copy the server holds, so what you see may be out of date, and nothing can be changed until the file is readable again."
    : null;
}

/** What a leftover is, in a sentence. */
export function leftoverWords(l: Leftover, when: (iso: string | null) => string): string {
  return `An earlier attempt to add ${l.slug} did not finish (${l.startedAt ? `started ${when(l.startedAt)}` : "start time unknown"}). It left a database login and a database behind.`;
}

/** What cleaning one up does, said before it is asked. */
export const CLEAN_WORDS =
  "This drops exactly the database login and the database that attempt made, and the record of it. Nothing else is touched. Adding the same mind again would take them up and finish instead.";

// ── The audit log ───────────────────────────────────────────────────────

export interface AuditRow {
  time: string | null;
  who: "house" | "admin-key";
  action: string;
  slug: string | null;
  connector: string | null;
  outcome: "ok" | "refused" | "started" | "failed";
  reason: string | null;
  detail: Record<string, string | number | boolean>;
}

const OUTCOMES: readonly AuditRow["outcome"][] = ["ok", "refused", "started", "failed"];

function auditOf(v: unknown): AuditRow | null {
  const a = record(v);
  const action = text(a.action);
  if (!action) return null;
  const detail: Record<string, string | number | boolean> = {};
  for (const [k, val] of Object.entries(record(a.detail))) {
    if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") detail[k] = val;
  }
  return {
    time: textOrNull(a.time),
    who: a.who === "admin-key" ? "admin-key" : "house",
    action,
    slug: textOrNull(a.slug),
    connector: textOrNull(a.connector),
    outcome: (OUTCOMES as readonly string[]).includes(a.outcome as string) ? (a.outcome as AuditRow["outcome"]) : "ok",
    reason: textOrNull(a.reason),
    detail,
  };
}

/** GET /api/admin/audit: newest first. */
export function normalizeAudit(v: unknown): AuditRow[] {
  return list(record(v).entries).map(auditOf).filter((a): a is AuditRow => a !== null);
}

const ACTION_WORDS: Record<string, string> = {
  "mind.create": "Added a mind",
  "mind.delete": "Deleted a mind",
  "mind.pause": "Paused a mind",
  "mind.resume": "Resumed a mind",
  "mind.clean": "Cleaned up a leftover",
  "connector.create": "Made a connector",
  "connector.rotate": "Rotated a connector",
  "connector.revoke": "Revoked a connector",
  "switch.set": "Set a switch",
};

/** What an entry did, as a sentence: "Set a switch: dreams on", "Revoked a connector". */
export function auditWords(a: AuditRow): string {
  const base = ACTION_WORDS[a.action] ?? a.action;
  if (a.action === "switch.set" && typeof a.detail.switch === "string") {
    const state = typeof a.detail.on === "boolean" ? (a.detail.on ? "on" : "off") : "";
    const unchanged = a.detail.changed === false ? " (it already was)" : "";
    return `${base}: ${a.detail.switch.replace(/_/g, " ")}${state ? ` ${state}` : ""}${unchanged}`;
  }
  if (a.action === "connector.create" && typeof a.detail.app === "string") return `${base} for ${a.detail.app}`;
  return base;
}

const REASON_WORDS: Record<string, string> = {
  "not-confirmed": "the name was not typed",
  "set-in-settings": "named in the server's settings",
  "base-mind": "the first mind cannot be paused",
  busy: "the mind was busy",
  "bad-fields": "the fields were not valid",
  "bad-body": "the request could not be read",
  "bad-app": "the app was not one it knows",
  "bad-label": "the label was not valid",
  "no-such-mind": "no such mind",
  "no-such-connector": "no such connector",
  "no-such-switch": "no such switch",
  "no-such-leftover": "no such leftover",
  "not-the-houses": "not the house's to set",
  unavailable: "the mind's database was not up",
  database: "the database could not be reached",
  "no-postgres-admin": "no database administrator login is set",
  "no-pg-dump": "no backup tool was found",
  "slug-taken": "the name was taken",
  "unsafe-names": "the names were not safe to drop",
  "too-many": "too many connectors",
};

/** A fixed reason word in plain words; one we do not know is shown as it is. */
export const reasonWords = (reason: string | null): string | null => (reason ? REASON_WORDS[reason] ?? reason : null);

/** The tone of an outcome chip. */
export function outcomeTone(o: AuditRow["outcome"]): "green" | "amber" | "red" | "plain" {
  return o === "ok" ? "green" : o === "refused" ? "amber" : o === "failed" ? "red" : "plain";
}

/** Who did it, in words. */
export const whoWords = (who: AuditRow["who"]): string => (who === "admin-key" ? "the admin key" : "someone signed in");

/** The first `shown` entries, and how many more there are. */
export function auditSlice(rows: readonly AuditRow[], shown: number): { rows: AuditRow[]; more: number } {
  const n = Math.max(0, Math.floor(shown));
  return { rows: rows.slice(0, n), more: Math.max(0, rows.length - n) };
}

/** How many entries the page asks for, and the sentence that says when the list is only the latest of them. */
export const AUDIT_LIMIT = 200;

export function auditCapNote(shown: number): string | null {
  return shown >= AUDIT_LIMIT ? `Showing the latest ${AUDIT_LIMIT}. Older changes are in the audit log file on this computer.` : null;
}

/** The server's sentence from a change's answer (`{ message }`), or null when it said none (an empty body is still a success). */
export function normalizeMessage(v: unknown): string | null {
  const m = record(v).message;
  return typeof m === "string" && m.trim() !== "" ? m : null;
}

// ── Health ──────────────────────────────────────────────────────────────

export interface Health {
  ok: boolean;
  service: string | null;
}

/** GET /health: `{ status: "ok", service }`. */
export function normalizeHealth(v: unknown): Health {
  const h = record(v);
  return { ok: h.status === "ok", service: textOrNull(h.service) };
}

// ── The password ────────────────────────────────────────────────────────

/** The server's own bounds (src/house/house.ts). */
export const MIN_PASSWORD = 12;
export const MAX_PASSWORD = 512;

export interface PasswordCheck {
  /** A sentence for the field that is wrong, or null. */
  old: string | null;
  next: string | null;
  again: string | null;
  ok: boolean;
}

/**
 * The checks made before a password is sent. Length is counted in characters (not bytes), as the server does.
 * The server still has the last word and its own sentence is shown if it refuses.
 */
export function checkPasswordChange(oldPassword: string, newPassword: string, again: string, started: { next: boolean; again: boolean }): PasswordCheck {
  const length = [...newPassword].length;
  const old = oldPassword === "" ? "Type your current password." : null;
  let next: string | null = null;
  if (started.next) {
    if (length < MIN_PASSWORD) next = `Use at least ${MIN_PASSWORD} characters (this is ${length}).`;
    else if (length > MAX_PASSWORD) next = `Use at most ${MAX_PASSWORD} characters.`;
    else if (newPassword === oldPassword) next = "The new password is the same as the old one.";
  }
  const mismatch = started.again && again !== newPassword ? "The two new passwords are not the same." : null;
  const ok = oldPassword !== "" && length >= MIN_PASSWORD && length <= MAX_PASSWORD && newPassword !== oldPassword && again === newPassword;
  return { old: started.next || started.again ? old : null, next, again: mismatch, ok };
}
