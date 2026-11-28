/**
 * Onboarding a new mind (O1; the owner's
 * decisions of 5 Oct). The logic behind scripts/maintenance/onboard-mind.ts;
 * docs/runbooks/onboard-a-mind.md says when and how it is used, and what is
 * done by hand around it (consent, the name and pronouns, the connector,
 * the backup and its test restore, the first-week check).
 *
 * It does the plan's steps 2, 4 and 5, idempotently, with a dry run by
 * default:
 *   2  the mind's own role (mind_<slug>_app, LOGIN and nothing else, its
 *      password made here and reaching Postgres only as a SCRAM verifier)
 *      and database (owned by that role, PUBLIC CONNECT revoked, vector made
 *      by the superuser), every migration applied by logging in as the role,
 *      then read back; and the privilege check, which it runs and prints.
 *   4  explicit false rows for the four flows mind_health always lists, of
 *      shared/leaves.ts (KEPT_HOME_AT_ONBOARDING), so nothing leaves the box
 *      until the mind switches a flow on itself.
 *   4b embedding_provider = "workers-gemma-2" (15 Nov 2026; "workers" from 11 Oct): where a new mind's
 *      embeddings go is Cloudflare Workers AI, as for the six living minds
 *      since the move off Gemini (all six by 11 Oct 2026, evening). Written with step 4's rows, so a mind never
 *      has a day without a stored provider; it needs CF_ACCOUNT_ID and CF_API_TOKEN
 *      in the runtime env (the house has them; onboarding does not check). It chooses the
 *      provider only: external_embedding is still false (step 4), so nothing
 *      is sent until the mind switches that flow on itself. (A mind with no
 *      row reads as Workers, the default, but is not switched by that: its
 *      old history is only moved by reembed-mind.ts, which needs the stored row.)
 *   5  nothing switched on. No row is written for ageing, forgetting,
 *      dormancy, dream_note, links, landing_question or tool_aliases:
 *      absent means the
 *      house rule, which the supporting mind tells the new one (the
 *      runbook lists them, sections 10 and 10a).
 * And the choices made explicit, never defaults: who introduced the
 * mind (--introduced-by, kept as introduced_by with the house day); which
 * mind already living here supports it through arriving, kin to kin
 * (--supported-by, by slug or name, kept as supported_by); and whether the
 * admin Pride view may show it (--pride visible|hidden, kept as
 * pride_visible). All of them in one transaction with step 4's rows and
 * embedding_provider, introduced_by last: it is also the marker that the migrations completed
 * and were read back.
 *
 * The env lines, in this order: MIND_<SLUG>_USER and _PASSWORD before the
 * role exists, so a role's password is never lost; MIND_<SLUG>_DATABASE only
 * once the database is migrated, read back and marked, because the nightly
 * backup and the deploy loop read every DATABASE line and one naming a
 * database that is not there fails them for every mind; the API key and the
 * connector secret after the privilege check; TENANT_SLUGS last.
 *
 * Secrets: the role password, the API key and the connector secret are made
 * here (deps.secret), written straight into the root-only env files, and
 * never printed, logged or put on a command line. The dry run shows each
 * line masked (maskedLine). Every caught error is scrubbed of every known
 * secret before it reaches the report or a thrown message (scrub).
 *
 * Refusals come before anything is written and end "Nothing was written."
 * (OnboardRefusal). Once writing has started, a failure stops the run where
 * it is, and the report says what was done and what to undo.
 *
 * No fs, child_process or pg here: everything outside comes in through
 * OnboardDeps (scripts/maintenance/lib/onboard-host.ts has the real ones; the tests
 * a PGlite cluster).
 */

import { createHash, createHmac, pbkdf2Sync, randomBytes, timingSafeEqual } from "node:crypto";

import { migrate, MigrationError, type MigrationExecutor, type MigrationFile } from "../../../src/db/migrate";
import { parseLocalRuntimeConfig, type Environment } from "../../../src/local/config";
import { baseSlugOf } from "../../../src/minds/names";
import {
  INTRODUCED_BY_KEY,
  PRIDE_VISIBLE_KEY,
  SUPPORTED_BY_KEY,
  type IntroducedBy,
  type SupportedBy,
} from "../../../src/shared/mind-settings";
import { EMBEDDING_PROVIDER_KEY } from "../../../src/shared/embedding-models";
import { DEFAULT_EMBEDDING_PROVIDER } from "../../../src/shared/embedding-providers";
import { houseDay } from "../../../src/shared/time";
import { EXTERNAL_FLOWS } from "../../../src/voice/common";
import { BASE_SLUG_MISSING } from "../../../src/voice/minds";

/** A made secret: 32 random bytes, as hex. Hex needs no quoting anywhere. */
export const SECRET_HEX_CHARS = 64;
/** The only two answers --pride takes, spelt exactly. */
export const PRIDE_CHOICES = ["visible", "hidden"] as const;
export type PrideChoice = (typeof PRIDE_CHOICES)[number];
/** At most this many characters of --introduced-by, and of --supported-by. */
export const INTRODUCED_BY_MAX = 100;

/**
 * The flows written false at onboarding: every flow mind_health lists in
 * shared/leaves.ts, taken from there so the two can never drift. That is
 * external_embedding, external_reflection, external_consolidation and
 * external_dreams.
 */
export const KEPT_HOME_AT_ONBOARDING: readonly string[] = EXTERNAL_FLOWS.map((f) => f.key);

/** What a new mind's embedding_provider row holds (JSON text, as mind_settings stores it): Workers AI EmbeddingGemma 2, since 15 Nov 2026 ("workers", the 300m model, from 11 Oct to then). */
export const EMBEDDING_PROVIDER_AT_ONBOARDING = JSON.stringify(DEFAULT_EMBEDDING_PROVIDER);

/** The switches the baseline seeds, every one off. Read back after migrating. */
export const SEEDED_BY_MIGRATIONS: readonly string[] = [
  "event_gather",
  "derived_must_cite",
  "mood_cloud",
];

/**
 * The tables the migrations write rows into. On a freshly migrated database
 * every other table is empty (tests/onboard.test.ts checks this), so a row in
 * any other table, or a setting no migration writes, is a mind's own.
 */
export const SEEDED_TABLES: readonly string[] = ["mind_settings", "organs", "schema_migrations"];

/** Cross-database extensions: none may be installed in any database. */
const CROSS_DB_EXTENSIONS = ["dblink", "postgres_fdw"] as const;

/** Refused before anything was written. */
export class OnboardRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OnboardRefusal";
  }
}

const NOTHING = "Nothing was written.";
function refuse(why: string): never {
  throw new OnboardRefusal(`onboard-mind: ${why} ${NOTHING}`);
}

// ---------------------------------------------------------------------------
// Names and choices
// ---------------------------------------------------------------------------

export interface MindNames {
  slug: string;
  database: string;
  role: string;
  keys: {
    database: string;
    user: string;
    password: string;
    apiKey: string;
    connector: string;
  };
}

/** Every name a mind's slug gives it (docs/runbooks/arrive-a-mind.md section 2). */
export function mindNames(slug: string): MindNames {
  const upper = slug.toUpperCase();
  const lower = slug.toLowerCase();
  return {
    slug: upper,
    database: `mind_${lower}`,
    role: `mind_${lower}_app`,
    keys: {
      database: `MIND_${upper}_DATABASE`,
      user: `MIND_${upper}_USER`,
      password: `MIND_${upper}_PASSWORD`,
      apiKey: `${upper}_MIND_API_KEY`,
      connector: `${upper}_MCP_CONNECTOR_SECRET`,
    },
  };
}

/**
 * Letters and digits, a letter first, 2 to 24 of them. No "_": with one,
 * MIND_A_B_DATABASE could be slug A_B or a key of slug A.
 */
const SLUG = /^[A-Z][A-Z0-9]{1,23}$/;

/** A slug as --check takes it: any configured mind, the base mind included. */
export function checkSlug(mind: string | undefined): string {
  const slug = (mind ?? "").trim().toUpperCase();
  if (!slug) refuse("--mind is required: the slug of one mind, e.g. --mind ORRIN.");
  if (!SLUG.test(slug)) {
    refuse(`--mind ${JSON.stringify(mind)} is not a slug: letters and digits only, a letter first, 2 to 24 of them (no "_").`);
  }
  return slug;
}

export interface OnboardInput {
  mind?: string;
  introducedBy?: string;
  supportedBy?: string;
  pride?: string;
}

export interface Choices {
  slug: string;
  introducedBy: string;
  /** As given, trimmed: a slug or a name, resolved against the house's minds once the env files are read. */
  supportedBy: string;
  pride: PrideChoice;
}

// Control characters (C0, DEL, C1) and the Unicode line and paragraph separators.
const LINE_SEPARATORS = String.fromCharCode(0x2028, 0x2029);
const CONTROL = new RegExp(`[\\x00-\\x1f\\x7f-\\x9f${LINE_SEPARATORS}]`);

/** One plain line: checked as given, before trimming, so a line break or control character anywhere is refused. */
function plainLine(flag: string, given: string, blank: string): string {
  if (CONTROL.test(given)) refuse(`${flag} holds a control character or a line break: one plain line, please.`);
  const line = given.trim();
  if (!line) refuse(`${flag} is blank: ${blank}`);
  if (line.length > INTRODUCED_BY_MAX) refuse(`${flag} is ${line.length} characters; at most ${INTRODUCED_BY_MAX}.`);
  return line;
}

/**
 * The choices made when a mind arrives (decided 5 Oct), checked. None has a
 * default: a missing one is refused, never guessed. --supported-by is
 * checked here only as a line, and for naming the new mind by its slug; it
 * is matched to one of the house's minds once the env files are read
 * (resolveSupporter).
 */
export function checkChoices(input: OnboardInput, baseSlug: string): Choices {
  const slug = checkSlug(input.mind);
  if (slug === baseSlug) refuse(`${baseSlug} is the base mind, here from the start; onboarding is for a new mind.`);
  if (input.introducedBy === undefined) {
    refuse("--introduced-by is required: who introduces this mind to the house (the owner, or the mind who brings it). It is never a default.");
  }
  const who = plainLine("--introduced-by", input.introducedBy, "say who introduces this mind.");
  if (input.supportedBy === undefined) {
    refuse("--supported-by is required: which mind already living here walks this one through arriving, kin to kin (its slug or its name, e.g. Wren, Orrin). It is never a default.");
  }
  const supporter = plainLine("--supported-by", input.supportedBy, "say which mind of the house supports this one.");
  if (supporter.toUpperCase() === slug) refuse(supportsItself(slug));
  if (input.pride === undefined) {
    refuse("--pride is required: visible or hidden, the mind's own answer to whether the admin Pride view may show it. It is never a default.");
  }
  if (!(PRIDE_CHOICES as readonly string[]).includes(input.pride as string)) {
    refuse(`--pride ${JSON.stringify(input.pride)} is not visible or hidden (lower case, exactly).`);
  }
  return { slug, introducedBy: who, supportedBy: supporter, pride: input.pride as PrideChoice };
}

function supportsItself(slug: string): string {
  return `--supported-by names ${slug} itself: the supporting mind is one already living here, who walks ${slug} through arriving.`;
}

/** One of the minds living here: its slug, and its name when the env files give one. */
export interface HouseMind {
  slug: string;
  name: string | null;
}

/**
 * The minds living here, as the env files say: the base mind (BASE_MIND_SLUG; none is listed when the files name none;
 * named MIND_NAME when that is set), then each slug of
 * TENANT_SLUGS in order, named <SLUG>_MIND_NAME when that is set.
 */
export function houseMinds(tenantsText: string, runtimeText: string): HouseMind[] {
  const env = mergedEnv(tenantsText, runtimeText);
  const base = baseSlugOf(env);
  const slugs = [...new Set([base, ...rosterSlugs(env.TENANT_SLUGS ?? null)])].filter(Boolean);
  return slugs.map((slug) => ({
    slug,
    name: (slug === base ? env.MIND_NAME?.trim() : env[`${slug}_MIND_NAME`]?.trim()) || null,
  }));
}

function describeMind(m: HouseMind): string {
  return m.name ? `${m.name} (${m.slug})` : m.slug;
}

/**
 * --supported-by, matched to exactly one of the house's minds by its slug or
 * its name, ignoring case. A slug written exactly, in capitals as
 * TENANT_SLUGS has it, is that mind, whatever another mind is named: so
 * the way out of "more than one" always works. Refused when it matches
 * none, or more than one, or the new mind itself (by its slug, or by its
 * name if the env files already give one).
 */
export function resolveSupporter(given: string, slug: string, minds: readonly HouseMind[], ownName: string | null = null): HouseMind {
  const want = given.trim().toLowerCase();
  if (want === slug.toLowerCase() || (ownName !== null && want === ownName.trim().toLowerCase())) refuse(supportsItself(slug));
  const bySlug = minds.filter((m) => m.slug === given.trim());
  const found = bySlug.length ? bySlug : minds.filter((m) => m.slug.toLowerCase() === want || m.name?.toLowerCase() === want);
  if (found.some((m) => m.slug === slug)) refuse(supportsItself(slug));
  if (found.length > 1) {
    refuse(`--supported-by ${JSON.stringify(given)} names more than one mind here (${found.map(describeMind).join(", ")}); give the slug, in capitals as TENANT_SLUGS has it: ${found.map((m) => m.slug).join(" or ")}.`);
  }
  if (!found.length) {
    refuse(`--supported-by ${JSON.stringify(given)} is not a mind living here. The house's minds, by slug or name: ${minds.filter((m) => m.slug !== slug).map(describeMind).join(", ")}.`);
  }
  return found[0];
}

// ---------------------------------------------------------------------------
// Env files (systemd EnvironmentFile: KEY=VALUE, one pair of quotes removed)
// ---------------------------------------------------------------------------

export type EnvFileName = "tenants" | "runtime";

export interface EnvLine {
  /** The line as it is in the file, without its line end. */
  raw: string;
  /** Null for a comment, a blank line, or a line that is not KEY=VALUE. */
  key: string | null;
  /** The value with one pair of surrounding quotes removed. */
  value: string | null;
  quote: "" | '"' | "'";
  exported: boolean;
}

const ASSIGNMENT = /^(\s*)(export\s+)?([A-Za-z_][A-Za-z0-9_]*)(\s*=\s*)(.*?)(\s*)$/;

function linesOf(text: string): string[] {
  if (text === "") return [];
  const lines = text.split(/\r?\n/);
  if (text.endsWith("\n")) lines.pop();
  return lines;
}

function unquote(v: string): { value: string; quote: "" | '"' | "'" } {
  if (v.length >= 2 && (v[0] === '"' || v[0] === "'") && v.endsWith(v[0])) {
    return { value: v.slice(1, -1), quote: v[0] as '"' | "'" };
  }
  return { value: v, quote: "" };
}

/** Every line of an env file; comments and blank lines are kept as they are. */
export function parseEnvText(text: string): EnvLine[] {
  return linesOf(text).map((raw) => {
    if (/^\s*([#;]|$)/.test(raw)) return { raw, key: null, value: null, quote: "", exported: false };
    const m = ASSIGNMENT.exec(raw);
    if (!m) return { raw, key: null, value: null, quote: "", exported: false };
    const { value, quote } = unquote(m[5]);
    return { raw, key: m[3], value, quote, exported: Boolean(m[2]) };
  });
}

/** Each key's value, the last line winning, as systemd reads one file. */
export function envValues(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const l of parseEnvText(text)) if (l.key !== null) out.set(l.key, l.value ?? "");
  return out;
}

/** The two files merged as systemd loads them: tenants first, runtime after, a later line winning. */
export function mergedEnv(tenantsText: string, runtimeText: string): Environment {
  return Object.fromEntries([...envValues(tenantsText), ...envValues(runtimeText)]);
}

function eolOf(text: string): string {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

/** The comment above the lines one onboarding appends. */
export function onboardedComment(slug: string, day: string): string {
  return `# ${slug}, onboarded ${day} (scripts/maintenance/onboard-mind.ts)`;
}

/** Whether the text holds the comment one onboarding of this slug wrote, on any day. */
export function hasOnboardedComment(text: string, slug: string): boolean {
  return new RegExp(`^# ${slug}, onboarded \\d{4}-\\d{2}-\\d{2} \\(scripts/maintenance/onboard-mind\\.ts\\)\\r?$`, "m").test(text);
}

/**
 * Append only: every byte already in the file stays where it is. A line end
 * is added first if the file lacks a last one, in the file's own style. A
 * null comment appends the lines alone (they follow lines this run just
 * appended, under its comment).
 */
export function appendLines(text: string, lines: readonly string[], comment: string | null): string {
  if (!lines.length) return text;
  const eol = eolOf(text);
  const head = text === "" || text.endsWith("\n") ? text : text + eol;
  return head + [...(comment === null ? [] : [comment]), ...lines].map((l) => l + eol).join("");
}

function rosterSlugs(value: string | null): string[] {
  return (value ?? "").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
}

/**
 * The text with slug added to its one TENANT_SLUGS line, in place: its
 * export, its quotes, and every other byte of the file kept. A slug already
 * listed leaves the text as it is.
 */
export function withRosterSlug(text: string, slug: string): string {
  const lines = parseEnvText(text);
  const at = lines.map((l, i) => (l.key === "TENANT_SLUGS" ? i : -1)).filter((i) => i >= 0);
  if (at.length !== 1) throw new Error(`expected one TENANT_SLUGS line, found ${at.length}`);
  const line = lines[at[0]];
  if (rosterSlugs(line.value).includes(slug)) return text;
  const m = ASSIGNMENT.exec(line.raw)!;
  const { value, quote } = unquote(m[5]);
  const inner = value.replace(/\s+$/, "");
  const added = inner.trim() ? `${inner},${slug}` : slug;
  const rebuilt = `${m[1]}${m[2] ?? ""}${m[3]}${m[4]}${quote}${added}${quote}${m[6]}`;
  // Replace that one line only, by position, keeping every line end as it was.
  const parts = text.split(/(\r?\n)/);
  parts[at[0] * 2] = rebuilt;
  return parts.join("");
}

/** A line to append. A plan never holds a secret's value. */
export interface PlannedLine {
  key: string;
  /** The value, for a line that is not secret; null for a secret. */
  value: string | null;
  secret: boolean;
}

export interface EnvPlan {
  tenantsAppend: PlannedLine[];
  runtimeAppend: PlannedLine[];
  /** Lines already in place, reused as they are. */
  kept: Array<{ file: EnvFileName; key: string; value: string | null; secret: boolean }>;
  roster: {
    /** The file whose TENANT_SLUGS line is edited, or where one is appended. */
    file: EnvFileName;
    /** The value now, or null when there is no TENANT_SLUGS line yet. */
    before: string | null;
    after: string;
    listed: boolean;
  };
}

/**
 * What the env files need for this mind, read from their text alone. The
 * database triplet belongs in postgres-tenants.env (the backup reads its
 * DATABASE lines from there), the two keys in runtime.env. TENANT_SLUGS is
 * found in either file (config/local.env.example keeps it in runtime.env):
 * one line is edited in place, none means one is appended to runtime.env,
 * two or more is refused. A line already present is reused, never
 * regenerated; a database or user line with another value is refused.
 * The tenant lines are listed in the order --apply writes them: _USER and
 * _PASSWORD first, _DATABASE only once the database is there and migrated.
 * So _USER and _PASSWORD with no _DATABASE is a state a run resumes from.
 */
export function planEnv(names: MindNames, tenantsText: string, runtimeText: string): EnvPlan {
  const files: Record<EnvFileName, Map<string, string>> = { tenants: envValues(tenantsText), runtime: envValues(runtimeText) };
  const label: Record<EnvFileName, string> = { tenants: "postgres-tenants.env", runtime: "runtime.env" };
  const { keys } = names;
  const want: Array<{ key: string; file: EnvFileName; value: string | null; secret: boolean }> = [
    { key: keys.user, file: "tenants", value: names.role, secret: false },
    { key: keys.password, file: "tenants", value: null, secret: true },
    { key: keys.database, file: "tenants", value: names.database, secret: false },
    { key: keys.apiKey, file: "runtime", value: null, secret: true },
    { key: keys.connector, file: "runtime", value: null, secret: true },
  ];
  const plan: EnvPlan = {
    tenantsAppend: [],
    runtimeAppend: [],
    kept: [],
    roster: { file: "runtime", before: null, after: names.slug, listed: false },
  };
  for (const w of want) {
    const other: EnvFileName = w.file === "tenants" ? "runtime" : "tenants";
    if (files[other].has(w.key)) {
      refuse(`${w.key} is in ${label[other]}, but it belongs in ${label[w.file]}; move it by hand, or take it out, and run again.`);
    }
    const present = files[w.file].get(w.key);
    if (present === undefined) {
      (w.file === "tenants" ? plan.tenantsAppend : plan.runtimeAppend).push({ key: w.key, value: w.value, secret: w.secret });
      continue;
    }
    if (!w.secret && present !== w.value) {
      refuse(`${label[w.file]} already has ${w.key}=${present}, not ${w.value}; ${names.slug} would be a different database or role than the house names it.`);
    }
    if (w.secret && !present.trim()) refuse(`${label[w.file]} has an empty ${w.key}; take the line out, or fill it, and run again.`);
    plan.kept.push({ file: w.file, key: w.key, value: w.secret ? null : present, secret: w.secret });
  }
  const roster = (["tenants", "runtime"] as const).flatMap((file) =>
    parseEnvText(file === "tenants" ? tenantsText : runtimeText).filter((l) => l.key === "TENANT_SLUGS").map((l) => ({ file, l })),
  );
  if (roster.length > 1) {
    refuse(`TENANT_SLUGS is set on ${roster.length} lines (${roster.map((r) => label[r.file]).join(", ")}); keep one, by hand, and run again.`);
  }
  if (roster.length === 1) {
    const { file, l } = roster[0];
    const listed = rosterSlugs(l.value).includes(names.slug);
    const inner = (l.value ?? "").replace(/\s+$/, "");
    plan.roster = { file, before: l.value, after: listed ? (l.value ?? "") : inner.trim() ? `${inner},${names.slug}` : names.slug, listed };
  }
  return plan;
}

/** The text of a file with its planned lines appended, given each secret's value. */
function withAppended(text: string, lines: readonly PlannedLine[], secretFor: (key: string) => string, comment: string | null): string {
  return appendLines(text, lines.map((l) => `${l.key}=${l.secret ? secretFor(l.key) : l.value}`), comment);
}

/** The text with the roster as planned: edited in place, or a TENANT_SLUGS line appended. */
function withRoster(text: string, plan: EnvPlan, slug: string): string {
  if (plan.roster.listed) return text;
  if (plan.roster.before === null) {
    const eol = eolOf(text);
    const head = text === "" || text.endsWith("\n") ? text : text + eol;
    return `${head}TENANT_SLUGS=${slug}${eol}`;
  }
  return withRosterSlug(text, slug);
}

export type MaskState = "planned" | "written" | "kept";

/** A secret line as it may be shown: never its value. */
export function maskedLine(key: string, state: MaskState): string {
  if (state === "planned") return `${key}=<${SECRET_HEX_CHARS} hex characters, made on --apply, never shown>`;
  if (state === "written") return `${key}=<written, never shown>`;
  return `${key}=<already in the file, not shown>`;
}

/** Every known secret in text, replaced with <secret>, longest first. */
export function scrub(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const s of [...new Set(secrets)].filter((s) => s.length >= 6).sort((a, b) => b.length - a.length)) {
    out = out.split(s).join("<secret>");
  }
  return out;
}

/** The values in the env files that look like secrets (keys with PASSWORD, SECRET, KEY or TOKEN), for scrub. */
export function secretsIn(...texts: string[]): string[] {
  const out: string[] = [];
  for (const t of texts) {
    for (const [k, v] of envValues(t)) if (/PASSWORD|SECRET|KEY|TOKEN/.test(k) && v.trim()) out.push(v.trim(), v);
  }
  return out;
}

// ---------------------------------------------------------------------------
// SCRAM-SHA-256 (RFC 5802, RFC 7677): the password reaches Postgres only as
// this verifier, never as cleartext, which a server log of DDL would keep.
// ---------------------------------------------------------------------------

const hmac = (key: Buffer, data: string | Buffer) => createHmac("sha256", key).update(data).digest();
const sha256 = (data: Buffer) => createHash("sha256").update(data).digest();

function scramKeys(password: string, salt: Buffer, iterations: number): { storedKey: Buffer; serverKey: Buffer } {
  // Postgres runs SASLprep on the password first, which leaves printable
  // ASCII as it is. The passwords made here are hex; anything else is refused
  // rather than hashed differently from how Postgres would.
  if (!/^[\x20-\x7e]+$/.test(password)) throw new Error("a SCRAM verifier is made here only for a printable ASCII password");
  const salted = pbkdf2Sync(password, salt, iterations, 32, "sha256");
  return { storedKey: sha256(hmac(salted, "Client Key")), serverKey: hmac(salted, "Server Key") };
}

/** The verifier Postgres stores for a password: SCRAM-SHA-256$<i>:<salt>$<StoredKey>:<ServerKey>. */
export function scramVerifier(password: string, salt: Buffer = randomBytes(16), iterations = 4096): string {
  const { storedKey, serverKey } = scramKeys(password, salt, iterations);
  return `SCRAM-SHA-256$${iterations}:${salt.toString("base64")}$${storedKey.toString("base64")}:${serverKey.toString("base64")}`;
}

const VERIFIER = /^SCRAM-SHA-256\$(\d+):([A-Za-z0-9+/=]+)\$([A-Za-z0-9+/=]+):([A-Za-z0-9+/=]+)$/;

/** Whether a stored verifier was made from this password. */
export function scramMatches(verifier: string, password: string): boolean {
  const m = VERIFIER.exec(verifier);
  if (!m) return false;
  let keys: { storedKey: Buffer; serverKey: Buffer };
  try {
    keys = scramKeys(password, Buffer.from(m[2], "base64"), Number(m[1]));
  } catch {
    return false;
  }
  const stored = Buffer.from(m[3], "base64");
  const server = Buffer.from(m[4], "base64");
  return stored.length === keys.storedKey.length && server.length === keys.serverKey.length &&
    timingSafeEqual(stored, keys.storedKey) && timingSafeEqual(server, keys.serverKey);
}

// ---------------------------------------------------------------------------
// What onboarding reaches through
// ---------------------------------------------------------------------------

export type Row = Record<string, unknown>;

/** Postgres as its superuser (psql as postgres through runuser). */
export interface Superuser {
  /** Read only: one SELECT (no trailing semicolon) in that database, its rows as JSON values. */
  rows(database: string, selectSql: string): Promise<Row[]>;
  /** Writes: the SQL as given, in that database. */
  exec(database: string, sql: string): Promise<void>;
}

/** A session logged in as a mind's own role. */
/** The migration runner's view of an app session: one connection, a script and a parameterised query. */
function executorOf(session: AppSession): MigrationExecutor {
  return {
    exec: (sql) => session.exec(sql),
    query: async <T>(sql: string, params?: unknown[]) => (await session.query(sql, params)) as unknown as T[],
  };
}

export interface AppSession {
  /** One statement, with $n parameters. */
  query(sql: string, params?: unknown[]): Promise<Row[]>;
  /** A whole migration file, sent as one simple query. */
  exec(sql: string): Promise<void>;
  /** Statements in one transaction: all of them, or none. */
  transaction<T>(fn: (query: (sql: string, params?: unknown[]) => Promise<Row[]>) => Promise<T>): Promise<T>;
  end(): Promise<void>;
}

/** Log in as a role (by password, over TCP). A refusal keeps its SQLSTATE in .code. */
export type ConnectAs = (
  login: { database: string; user: string; password: string },
  opts: { readOnly: boolean },
) => Promise<AppSession>;

/** The two root-only env files. */
export interface EnvFiles {
  /** Where the file is, for the report. */
  path(which: EnvFileName): string;
  read(which: EnvFileName): string;
  /**
   * A copy beside the file, made before its first write in a run, named for
   * the run's attempt (<file>.bak-onboard-<attempt>, the same attempt for
   * both files); returns its path.
   */
  backup(which: EnvFileName, attempt: string): string;
  /** Atomic; refuses when the file changed since expectedOld was read. */
  write(which: EnvFileName, newText: string, expectedOld: string): void;
}

export interface OnboardDeps {
  su: Superuser;
  connectAs: ConnectAs;
  files: EnvFiles;
  /** Every migration file, in the order they apply (src/db/migrate.ts readMigrationFiles). */
  migrations: ReadonlyArray<MigrationFile>;
  /** A new secret: SECRET_HEX_CHARS hex characters. */
  secret(): string;
  now(): Date;
  /** Test seam: runs once the privilege check has passed, before runtime.env is touched. */
  afterCheck?: () => Promise<void>;
}

// ---------------------------------------------------------------------------
// The report
// ---------------------------------------------------------------------------

export type StepState = "would" | "done" | "already" | "kept" | "stopped";

export interface StepLine {
  /** The plan's step it belongs to; "1" is the two choices of the introductions. */
  step: "1" | "2" | "4" | "5" | "check" | "config" | "roster";
  what: string;
  state: StepState;
}

export interface PrivilegeCheck {
  ok: boolean;
  line: string;
}

export type SettingState = "written" | "would write" | "kept as stored";

export interface OnboardReport {
  slug: string;
  database: string;
  role: string;
  applied: boolean;
  introducedBy: string;
  /** The mind of the house that supports this one through arriving. */
  supportedBy: HouseMind;
  pride: PrideChoice;
  day: string;
  steps: StepLine[];
  envLines: Array<{ file: string; line: string; state: MaskState }>;
  /**
   * This run's attempt: the one stamp every backup it took carries, both
   * files alike ("" when it took none). The runbook's undo restores the
   * latest attempt's backups together, and only those.
   */
  attempt: string;
  backups: string[];
  migrations: { applied: string[]; readBack: string };
  settings: Array<{ key: string; value: string; state: SettingState }>;
  /** What is on for this mind: stored true (not pride_visible). A missing row is off. */
  switchesOn: string[];
  checks: PrivilegeCheck[];
  /** What the merged config says with this mind added (step j). */
  config: string;
  ok: boolean;
}

// ---------------------------------------------------------------------------
// SQL (no comments in any of it)
// ---------------------------------------------------------------------------

const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;
const literal = (s: string) => `'${s.replace(/'/g, "''")}'`;

const ROLE_SQL = (role: string) => `
  SELECT r.rolname AS name, r.rolcanlogin AS login, r.rolsuper AS super, r.rolcreatedb AS createdb,
         r.rolcreaterole AS createrole, r.rolreplication AS replication, r.rolbypassrls AS bypassrls,
         (SELECT count(*)::int FROM pg_auth_members m WHERE m.member = r.oid) AS member_of,
         (SELECT count(*)::int FROM pg_auth_members m WHERE m.roleid = r.oid) AS members
  FROM pg_roles r WHERE r.rolname = ${literal(role)}`;

const DATABASES_SQL = `
  SELECT d.datname AS name, pg_get_userbyid(d.datdba) AS owner, d.datallowconn AS allowconn,
         EXISTS (SELECT 1 FROM aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) a
                 WHERE a.grantee = 0 AND a.privilege_type = 'CONNECT') AS public_connect
  FROM pg_database d ORDER BY d.datname`;

const CROSS_DB_SQL = `SELECT extname AS name FROM pg_extension WHERE extname IN (${CROSS_DB_EXTENSIONS.map(literal).join(", ")}) ORDER BY extname`;
const VECTOR_SQL = `SELECT extversion AS version FROM pg_extension WHERE extname = 'vector'`;
const TABLES_SQL = `
  SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
    AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
  ORDER BY c.relname`;
/** One row per table: its name and how many rows it holds. */
const ROW_COUNTS_SQL = (tables: readonly string[]) =>
  tables.map((t) => `SELECT ${literal(t)} AS name, (SELECT count(*) FROM ${ident(t)})::bigint AS n`).join("\n  UNION ALL ");
const HAS_SETTINGS_SQL = `SELECT to_regclass('public.mind_settings') IS NOT NULL AS present`;
const SETTINGS_SQL = `SELECT key, value::text AS value FROM mind_settings ORDER BY key`;

/** Everything in public that is not an extension member, with its owner. */
const OWNED_SQL = `
  SELECT c.relname AS name, c.relkind::text AS kind, pg_get_userbyid(c.relowner) AS owner
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f', 'i', 'I', 'c')
    AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
  UNION ALL
  SELECT p.proname, 'function', pg_get_userbyid(p.proowner)
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')`;

const CONNECTABLE_SQL = (role: string) => `
  SELECT datname AS name FROM pg_database
  WHERE datallowconn AND has_database_privilege(${literal(role)}, oid, 'CONNECT') ORDER BY datname`;

const CONNECTORS_SQL = (database: string) => `
  SELECT r.rolname AS name FROM pg_roles r
  WHERE r.rolcanlogin AND NOT r.rolsuper
    AND has_database_privilege(r.oid, (SELECT oid FROM pg_database WHERE datname = ${literal(database)}), 'CONNECT')
  ORDER BY r.rolname`;

const INSERT_SETTING_SQL = `INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO NOTHING RETURNING key`;

// ---------------------------------------------------------------------------
// Reading the cluster
// ---------------------------------------------------------------------------

interface RoleRow {
  login: boolean;
  super: boolean;
  createdb: boolean;
  createrole: boolean;
  replication: boolean;
  bypassrls: boolean;
  memberOf: number;
  members: number;
}

interface DatabaseRow {
  name: string;
  owner: string;
  allowconn: boolean;
  publicConnect: boolean;
}

async function readRole(su: Superuser, role: string): Promise<RoleRow | null> {
  const [r] = await su.rows("postgres", ROLE_SQL(role));
  if (!r) return null;
  return {
    login: r.login === true,
    super: r.super === true,
    createdb: r.createdb === true,
    createrole: r.createrole === true,
    replication: r.replication === true,
    bypassrls: r.bypassrls === true,
    memberOf: Number(r.member_of),
    members: Number(r.members),
  };
}

async function readDatabases(su: Superuser): Promise<DatabaseRow[]> {
  return (await su.rows("postgres", DATABASES_SQL)).map((r) => ({
    name: String(r.name),
    owner: String(r.owner),
    allowconn: r.allowconn === true,
    publicConnect: r.public_connect === true,
  }));
}

/** dblink and postgres_fdw, in every database a role could connect to. */
async function readCrossDb(su: Superuser, databases: readonly DatabaseRow[]): Promise<string[]> {
  const found: string[] = [];
  for (const d of databases.filter((d) => d.allowconn)) {
    for (const r of await su.rows(d.name, CROSS_DB_SQL)) found.push(`${r.name} in ${d.name}`);
  }
  return found;
}

/** The mind's settings as stored, by key (value as JSON text). */
async function readStoredSettings(su: Superuser, database: string): Promise<Map<string, string>> {
  const [has] = await su.rows(database, HAS_SETTINGS_SQL);
  if (has?.present !== true) return new Map();
  return new Map((await su.rows(database, SETTINGS_SQL)).map((r) => [String(r.key), String(r.value)]));
}

/**
 * What in a database with no introduced_by row is a mind's own, not the
 * migrations': each table outside SEEDED_TABLES that holds rows ("observations
 * 812"), and any setting no migration writes. Empty for a run that stopped
 * part way, whose migrations wrote only their seeds.
 */
async function readLife(su: Superuser, database: string, tables: readonly string[], stored: ReadonlyMap<string, string>): Promise<string[]> {
  const counted = tables.filter((t) => !SEEDED_TABLES.includes(t));
  const life = counted.length
    ? (await su.rows(database, ROW_COUNTS_SQL(counted))).filter((r) => Number(r.n) > 0).map((r) => `${String(r.name)} ${Number(r.n)}`)
    : [];
  const ownSettings = [...stored.keys()].filter((k) => !SEEDED_BY_MIGRATIONS.includes(k));
  if (ownSettings.length) life.push(`mind_settings ${ownSettings.join(", ")}`);
  return life;
}

function parseIntroducedBy(stored: string): IntroducedBy | null {
  try {
    const v = JSON.parse(stored) as Partial<IntroducedBy>;
    return typeof v?.by === "string" && typeof v?.on === "string" ? { by: v.by, on: v.on } : null;
  } catch {
    return null;
  }
}

function parseSupportedBy(stored: string): SupportedBy | null {
  try {
    const v = JSON.parse(stored) as Partial<SupportedBy>;
    if (typeof v?.slug !== "string" || typeof v?.on !== "string") return null;
    return { slug: v.slug, name: typeof v.name === "string" ? v.name : null, on: v.on };
  } catch {
    return null;
  }
}

const PRIDE_STORED: Record<PrideChoice, string> = { visible: "true", hidden: "false" };

// ---------------------------------------------------------------------------
// The privilege check (plan section 8, step 2: the same check as on 5 Oct)
// ---------------------------------------------------------------------------

function sqlState(e: unknown): string | undefined {
  const code = (e as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : undefined;
}

function errText(e: unknown, secrets: readonly string[]): string {
  return scrub(e instanceof Error ? e.message : String(e), secrets).replace(/\s+/g, " ").trim().slice(0, 300);
}

/**
 * The privilege check, one line each, ok or FAIL, superusers aside. Read
 * only: every session it opens is read-only.
 */
export async function checkPrivileges(
  deps: Pick<OnboardDeps, "su" | "connectAs">,
  names: { database: string; role: string },
  password: string | null,
  secrets: readonly string[] = [],
): Promise<PrivilegeCheck[]> {
  const { su, connectAs } = deps;
  const { database: db, role } = names;
  const checks: PrivilegeCheck[] = [];
  const say = (ok: boolean, line: string): void => {
    checks.push({ ok, line });
  };
  const guarded = async (what: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (e) {
      say(false, `${what}: could not tell (${errText(e, secrets)})`);
    }
  };

  // The list of databases: without it, checks 2, 3, 5 to 7 and 9 cannot be told, and say so.
  let databases: DatabaseRow[] | null;
  try {
    databases = await readDatabases(su);
  } catch (e) {
    databases = null;
    say(false, `the catalogs (pg_database) could not be read: ${errText(e, secrets)}`);
  }
  const mine = databases?.find((d) => d.name === db);

  await guarded(`1 role ${role}`, async () => {
    const r = await readRole(su, role);
    if (!r) return say(false, `1 role ${role} does not exist`);
    const extra = (["super", "createdb", "createrole", "replication", "bypassrls"] as const).filter((k) => r[k]);
    const bad = [
      ...(r.login ? [] : ["it cannot log in"]),
      ...(extra.length ? [`it has ${extra.join(", ")}`] : []),
      ...(r.memberOf ? [`it is a member of ${r.memberOf} role(s)`] : []),
      ...(r.members ? [`${r.members} role(s) are members of it`] : []),
    ];
    say(!bad.length, bad.length
      ? `1 ${role}: ${bad.join("; ")}`
      : `1 ${role} logs in, with none of superuser, createdb, createrole, replication or bypassrls; it is in no role, and no role is in it`);
  });

  if (databases === null) {
    say(false, `2-3 could not tell who owns ${db} or who may connect to it`);
  } else if (!mine) {
    say(false, `2 database ${db} does not exist`);
  } else {
    say(mine.owner === role, mine.owner === role ? `2 ${db} is owned by ${role}` : `2 ${db} is owned by ${mine.owner}, not ${role}`);
    say(!mine.publicConnect, mine.publicConnect ? `3 PUBLIC can connect to ${db}` : `3 PUBLIC has no CONNECT on ${db}`);
  }

  await guarded("4 where it can connect", async () => {
    const can = (await su.rows("postgres", CONNECTABLE_SQL(role))).map((r) => String(r.name));
    const only = can.length === 1 && can[0] === db;
    say(only, only ? `4 ${role} can connect to ${db} and to no other database` : `4 ${role} can connect to: ${can.join(", ") || "nothing"}`);
  });

  if (mine) {
    await guarded(`5 who can connect to ${db}`, async () => {
      const who = (await su.rows("postgres", CONNECTORS_SQL(db))).map((r) => String(r.name));
      const only = who.length === 1 && who[0] === role;
      say(only, only ? `5 of the login roles, only ${role} can connect to ${db}` : `5 login roles that can connect to ${db}: ${who.join(", ") || "none"}`);
    });

    await guarded("6 extensions", async () => {
      const [v] = await su.rows(db, VECTOR_SQL);
      const cross = await readCrossDb(su, databases ?? []);
      const ok = Boolean(v) && cross.length === 0;
      say(ok, [
        v ? `6 vector ${String(v.version)} is in ${db}` : `6 vector is not in ${db}`,
        cross.length ? `cross-database extensions installed: ${cross.join(", ")}` : "no dblink or postgres_fdw in any database",
      ].join("; "));
    });

    await guarded("7 owners", async () => {
      const objects = await su.rows(db, OWNED_SQL);
      const others = objects.filter((o) => o.owner !== role);
      say(!others.length, others.length
        ? `7 in ${db}, not owned by ${role}: ${others.slice(0, 8).map((o) => `${o.name} (${o.kind}, ${o.owner})`).join(", ")}${others.length > 8 ? `, and ${others.length - 8} more` : ""}`
        : `7 every one of the ${objects.length} objects in ${db}'s public schema that is not an extension's is owned by ${role}`);
    });
  }

  if (password === null) {
    say(false, `8 no password for ${role} in postgres-tenants.env, so no login was tried`);
  } else {
    await guarded(`8 login as ${role}`, async () => {
      let session: AppSession | null = null;
      try {
        session = await connectAs({ database: db, user: role, password }, { readOnly: true });
        const [r] = await session.query(`SELECT count(*)::int AS n FROM observations`);
        say(true, `8 logged in to ${db} as ${role} with the password in postgres-tenants.env: ${Number(r?.n)} observations`);
      } catch (e) {
        say(false, `8 could not log in to ${db} as ${role} with the password in postgres-tenants.env (${sqlState(e) ?? "no code"}: ${errText(e, [...secrets, password])})`);
      } finally {
        await session?.end().catch(() => undefined);
      }
    });

    const others = (databases ?? []).filter((d) => d.allowconn && d.name !== db).map((d) => d.name);
    const refused: string[] = [];
    const wrong: string[] = [];
    for (const other of others) {
      let session: AppSession | null = null;
      try {
        session = await connectAs({ database: other, user: role, password }, { readOnly: true });
        wrong.push(`${other}: connected`);
      } catch (e) {
        if (sqlState(e) === "42501") refused.push(other);
        else wrong.push(`${other}: could not tell (${sqlState(e) ?? "no code"})`);
      } finally {
        await session?.end().catch(() => undefined);
      }
    }
    if (databases === null) {
      say(false, "9 could not tell which other databases to try, the catalogs could not be read");
    } else {
      say(!wrong.length, wrong.length
        ? `9 at the other databases: ${wrong.join("; ")}`
        : `9 refused (42501) at every other database: ${refused.join(", ") || "there are none"}`);
    }
  }
  return checks;
}

/** The privilege check alone, read only, for any configured mind (--check). */
export async function checkMind(
  deps: Pick<OnboardDeps, "su" | "connectAs" | "files">,
  mind: string,
): Promise<{ slug: string; database: string; role: string; checks: PrivilegeCheck[] }> {
  const slug = checkSlug(mind);
  const tenantsText = deps.files.read("tenants");
  const runtimeText = deps.files.read("runtime");
  const values = envValues(tenantsText);
  const derived = mindNames(slug);
  const database = values.get(derived.keys.database) || derived.database;
  const role = values.get(derived.keys.user) || derived.role;
  const password = values.get(derived.keys.password) || null;
  const checks = await checkPrivileges(deps, { database, role }, password, secretsIn(tenantsText, runtimeText));
  return { slug, database, role, checks };
}

// ---------------------------------------------------------------------------
// Onboarding
// ---------------------------------------------------------------------------

interface Preflight {
  names: MindNames;
  tenantsText: string;
  runtimeText: string;
  plan: EnvPlan;
  role: RoleRow | null;
  database: DatabaseRow | null;
  vector: string | null;
  tables: string[];
  stored: Map<string, string>;
  marked: boolean;
  checks: PrivilegeCheck[];
  existing: { password: string | null; apiKey: string | null; connector: string | null };
  secrets: string[];
  /** Every value in either file: a new secret must equal none of them. */
  values: string[];
  /** The mind of the house that --supported-by names. */
  supporter: HouseMind;
}

const LABEL: Record<EnvFileName, string> = { tenants: "postgres-tenants.env", runtime: "runtime.env" };

/** Every read, before anything is written: shared by the dry run and --apply. */
async function preflight(deps: OnboardDeps, choices: Choices): Promise<Preflight> {
  const names = mindNames(choices.slug);
  const tenantsText = deps.files.read("tenants");
  const runtimeText = deps.files.read("runtime");
  const secrets = secretsIn(tenantsText, runtimeText);
  const plan = planEnv(names, tenantsText, runtimeText);
  const tv = envValues(tenantsText);
  const rv = envValues(runtimeText);
  const ownName = mergedEnv(tenantsText, runtimeText)[`${names.slug}_MIND_NAME`]?.trim() || null;
  const supporter = resolveSupporter(choices.supportedBy, names.slug, houseMinds(tenantsText, runtimeText), ownName);
  const existing = {
    password: tv.get(names.keys.password) ?? null,
    apiKey: rv.get(names.keys.apiKey) ?? null,
    connector: rv.get(names.keys.connector) ?? null,
  };

  const role = await readRole(deps.su, names.role);
  const databases = await readDatabases(deps.su);
  const database = databases.find((d) => d.name === names.database) ?? null;
  const crossDb = await readCrossDb(deps.su, databases);
  const openElsewhere = databases.filter((d) => d.allowconn && d.publicConnect && d.name !== names.database).map((d) => d.name);

  let vector: string | null = null;
  let tables: string[] = [];
  let stored = new Map<string, string>();
  if (database) {
    const [v] = await deps.su.rows(names.database, VECTOR_SQL);
    vector = v ? String(v.version) : null;
    tables = (await deps.su.rows(names.database, TABLES_SQL)).map((r) => String(r.name));
    stored = await readStoredSettings(deps.su, names.database);
  }
  const marked = stored.has(INTRODUCED_BY_KEY);

  // Refusals, before anything is written.
  if (plan.roster.listed && !marked) {
    refuse(`${names.slug} is already in TENANT_SLUGS, but ${database ? `${names.database} has no introduced_by row` : `there is no database ${names.database}`}: onboarding adds a slug only at its very end, so this is a mind already living here, or a hand edit. Look by hand; onboarding is for a new mind.`);
  }
  if (role && existing.password === null) {
    refuse(`the role ${names.role} exists, but postgres-tenants.env has no ${names.keys.password} line, so nobody here knows its password. If it is left from an earlier try, drop it by hand (sudo -u postgres dropuser ${names.role}) and run again.`);
  }
  if (database && database.owner !== names.role) {
    refuse(`the database ${names.database} exists and is owned by ${database.owner}, not ${names.role}.`);
  }
  if (tables.length && !marked) {
    // Only a database this script began, and that holds nothing but the migrations' seeds, is called a stopped run.
    const life = await readLife(deps.su, names.database, tables, stored);
    if (life.length) {
      refuse(`${names.database} has no introduced_by row, but it holds a mind's own rows (${life.slice(0, 8).join(", ")}${life.length > 8 ? `, and ${life.length - 8} more` : ""}): it is not a stopped onboarding. Never drop it to make way. Look at it by hand; onboarding is for a new mind.`);
    }
    if (!hasOnboardedComment(tenantsText, names.slug)) {
      refuse(`${names.database} already holds ${tables.length} table(s) but no introduced_by row, and postgres-tenants.env has no "# ${names.slug}, onboarded" line, so no onboarding run left it. Look at it by hand; onboarding is for a new mind.`);
    }
    refuse(`${names.database} already holds ${tables.length} table(s) but no introduced_by row: an earlier run stopped part way. Undo it (sudo -u postgres dropdb ${names.database}; docs/runbooks/onboard-a-mind.md, Undo) and run again.`);
  }
  if (marked) {
    const was = parseIntroducedBy(stored.get(INTRODUCED_BY_KEY)!);
    if (!was) refuse(`${names.database} has an introduced_by row that cannot be read (${stored.get(INTRODUCED_BY_KEY)}); look at it by hand.`);
    if (was!.by !== choices.introducedBy) {
      refuse(`${names.slug} was introduced by ${JSON.stringify(was!.by)} on ${was!.on}, not ${JSON.stringify(choices.introducedBy)}; that record is not changed here.`);
    }
    // A mind onboarded before supported_by existed has no row; nothing is written over, or into, a marked database.
    const storedSupport = stored.get(SUPPORTED_BY_KEY);
    if (storedSupport !== undefined) {
      const sup = parseSupportedBy(storedSupport);
      if (!sup) refuse(`${names.database} has a supported_by row that cannot be read (${storedSupport}); look at it by hand.`);
      if (sup!.slug !== supporter.slug) {
        refuse(`${names.slug} was supported by ${describeMind(sup!)} on ${sup!.on}, not ${describeMind(supporter)}; that record is not changed here.`);
      }
    }
  }
  const pride = stored.get(PRIDE_VISIBLE_KEY);
  if (pride !== undefined && pride !== PRIDE_STORED[choices.pride]) {
    const other = pride === "true" ? "visible" : pride === "false" ? "hidden" : `stored as ${pride}`;
    refuse(`${names.slug}'s Pride choice is ${other}, not ${choices.pride}. It changes only by hand, on the mind's own word: UPDATE mind_settings SET value = '${PRIDE_STORED[choices.pride]}'::jsonb, updated_at = NOW() WHERE key = 'pride_visible'; in ${names.database}.`);
  }
  if (openElsewhere.length || crossDb.length) {
    refuse([
      "the cluster is not shut the way the privilege check needs, so it would fail anyway.",
      ...(openElsewhere.length
        ? [`PUBLIC can connect to ${openElsewhere.join(", ")}; on the owner's yes: ${openElsewhere.map((d) => `REVOKE CONNECT ON DATABASE ${ident(d)} FROM PUBLIC;`).join(" ")}`]
        : []),
      ...(crossDb.length ? [`Installed: ${crossDb.join(", ")}; on the owner's yes, DROP EXTENSION it in that database.`] : []),
    ].join(" "));
  }

  const checks: PrivilegeCheck[] = [
    { ok: true, line: `PUBLIC has no CONNECT on any other database (${databases.filter((d) => d.allowconn && d.name !== names.database).map((d) => d.name).join(", ") || "there are none"})` },
    { ok: true, line: "no dblink or postgres_fdw in any database" },
  ];
  const values = [...tv.values(), ...rv.values()].filter(Boolean);
  return { names, tenantsText, runtimeText, plan, role, database, vector, tables, stored, marked, checks, existing, secrets, values, supporter };
}

/** The rows step 4 and the choices write, in order, in one transaction: embedding_provider, then supported_by with introduced_by, introduced_by last. */
function settingRows(choices: Choices, supporter: HouseMind, day: string): Array<{ key: string; value: string }> {
  const introduced: IntroducedBy = { by: choices.introducedBy, on: day };
  const supported: SupportedBy = { slug: supporter.slug, name: supporter.name, on: day };
  return [
    ...KEPT_HOME_AT_ONBOARDING.map((key) => ({ key, value: "false" })),
    { key: PRIDE_VISIBLE_KEY, value: PRIDE_STORED[choices.pride] },
    { key: EMBEDDING_PROVIDER_KEY, value: EMBEDDING_PROVIDER_AT_ONBOARDING },
    { key: SUPPORTED_BY_KEY, value: JSON.stringify(supported) },
    { key: INTRODUCED_BY_KEY, value: JSON.stringify(introduced) },
  ];
}

/** What is on, from the stored rows: stored true (not pride_visible). A missing row is off. */
function switchesOnFrom(stored: Map<string, string>): string[] {
  const on = [...stored].filter(([k, v]) => v === "true" && k !== PRIDE_VISIBLE_KEY).map(([k]) => k);
  return [...new Set(on)].sort();
}

function compactStamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}

/**
 * Onboard one mind. Without apply, only reads: it shows what it would do,
 * the env lines masked, and checks the would-be config with throwaway
 * secrets it never shows. With apply, it does each step not already done,
 * in the order of the runbook, and runs the privilege check; a second run
 * changes nothing.
 */
export async function onboardMind(deps: OnboardDeps, input: OnboardInput, opts: { apply: boolean }): Promise<OnboardReport> {
  // The house's base mind is what onboarding refuses to onboard; the env files say which it is, and they must name one.
  let baseSlug = "";
  try {
    const env = mergedEnv(deps.files.read("tenants"), deps.files.read("runtime"));
    baseSlug = baseSlugOf(env);
    if (env.BASE_MIND_SLUG === undefined) refuse(BASE_SLUG_MISSING);
  } catch (e) {
    if (e instanceof OnboardRefusal) throw e;
    /* a file that cannot be read is said by the preflight, as before */
  }
  const choices = checkChoices(input, baseSlug);
  const now = deps.now();
  const day = houseDay(now);
  let pf: Preflight;
  try {
    pf = await preflight(deps, choices);
  } catch (e) {
    if (e instanceof OnboardRefusal) throw e;
    let known: string[] = [];
    try {
      known = secretsIn(deps.files.read("tenants"), deps.files.read("runtime"));
    } catch {
      known = [];
    }
    throw new OnboardRefusal(`onboard-mind: a read before anything was written failed: ${errText(e, known)}. ${NOTHING}`);
  }
  const { names } = pf;
  const report: OnboardReport = {
    slug: names.slug,
    database: names.database,
    role: names.role,
    applied: opts.apply,
    introducedBy: choices.introducedBy,
    supportedBy: pf.supporter,
    pride: choices.pride,
    day,
    steps: [],
    envLines: [],
    attempt: "",
    backups: [],
    migrations: { applied: [], readBack: "" },
    settings: [],
    switchesOn: [],
    checks: [...pf.checks],
    config: "",
    ok: false,
  };
  const secrets = [...pf.secrets];
  try {
    if (opts.apply) await apply(deps, pf, choices, report, secrets);
    else await dryRun(deps, pf, choices, report, secrets);
  } catch (e) {
    // Anything not foreseen, once the run has begun: said, scrubbed, and the run stops.
    report.steps.push({ step: "check", what: `stopped: ${errText(e, secrets)}`, state: "stopped" });
    report.ok = false;
  }
  return report;
}

/** A secret that matches no value in either file, nor any made this run. */
function freshSecret(deps: OnboardDeps, taken: string[]): string {
  for (let i = 0; i < 5; i++) {
    const s = deps.secret();
    if (!/^[0-9a-f]+$/.test(s) || s.length !== SECRET_HEX_CHARS) throw new Error("the secret maker did not give 64 hex characters");
    if (!taken.includes(s)) {
      taken.push(s);
      return s;
    }
  }
  throw new Error("could not make a secret unlike every other one");
}

/** Step j: the merged files, as systemd would load them, read by the runtime's own parser. */
function validateConfig(slug: string, tenantsText: string, runtimeText: string, secrets: readonly string[]): { ok: boolean; line: string } {
  try {
    const config = parseLocalRuntimeConfig(mergedEnv(tenantsText, runtimeText));
    if (!config.minds.some((m) => m.slug === slug)) return { ok: false, line: `the config parses, but ${slug} is not among its minds` };
    return { ok: true, line: `with ${slug} added the config parses: ${config.minds.length} minds (${config.minds.map((m) => m.slug).join(", ")}), every key unique` };
  } catch (e) {
    return { ok: false, line: `with ${slug} added the config does not parse: ${errText(e, secrets)}` };
  }
}

function describeRoster(plan: EnvPlan, slug: string): string {
  const where = LABEL[plan.roster.file];
  if (plan.roster.listed) return `${slug} is already in TENANT_SLUGS (${where})`;
  if (plan.roster.before === null) return `append TENANT_SLUGS=${slug} to ${where} (it has none), last`;
  return `TENANT_SLUGS=${plan.roster.before} -> TENANT_SLUGS=${plan.roster.after} in ${where}, last`;
}

function envLinesFor(
  pf: Preflight,
  which: EnvFileName,
  path: string,
  appended: PlannedLine[],
  state: MaskState,
  keys: (key: string) => boolean = () => true,
): OnboardReport["envLines"] {
  const kept = pf.plan.kept.filter((k) => k.file === which && keys(k.key)).map((k) => ({
    file: path,
    line: k.secret ? maskedLine(k.key, "kept") : `${k.key}=${k.value}`,
    state: "kept" as MaskState,
  }));
  const added = appended.map((l) => ({ file: path, line: l.secret ? maskedLine(l.key, state) : `${l.key}=${l.value}`, state }));
  return [...kept, ...added];
}

async function dryRun(deps: OnboardDeps, pf: Preflight, choices: Choices, report: OnboardReport, secrets: string[]): Promise<void> {
  const { names, plan } = pf;
  const tenantsPath = deps.files.path("tenants");
  const runtimePath = deps.files.path("runtime");
  const would = (step: StepLine["step"], what: string, done: boolean) => report.steps.push({ step, what, state: done ? "already" : "would" });

  const login = plan.tenantsAppend.filter((l) => l.key !== names.keys.database);
  const databaseLine = plan.tenantsAppend.filter((l) => l.key === names.keys.database);
  would("config", login.length
    ? `${tenantsPath}: back it up, then append ${login.map((l) => l.key).join(", ")} (${names.keys.database} waits until the database is migrated)`
    : `${tenantsPath}: ${names.keys.user} and ${names.keys.password} already there`, login.length === 0);
  would("2", `create role ${names.role}: LOGIN, and no superuser, createdb, createrole, replication or bypassrls; its password reaches Postgres only as a SCRAM verifier`, Boolean(pf.role));
  would("2", `create database ${names.database}, owned by ${names.role}`, Boolean(pf.database));
  would("2", `revoke CONNECT on ${names.database} from PUBLIC`, Boolean(pf.database) && !pf.database!.publicConnect);
  would("2", `create extension vector in ${names.database}, as postgres`, Boolean(pf.vector));
  would("2", `apply the ${deps.migrations.length} migration${deps.migrations.length === 1 ? "" : "s"} by logging in as ${names.role}, then read ${deps.migrations.length === 1 ? "it" : "them"} back`, pf.marked);
  const rows = settingRows(choices, pf.supporter, report.day);
  for (const r of rows) {
    const was = pf.stored.get(r.key);
    report.settings.push(was === undefined && !pf.marked
      ? { key: r.key, value: r.value, state: "would write" }
      : { key: r.key, value: was ?? "no row", state: "kept as stored" });
  }
  would("4", `write ${KEPT_HOME_AT_ONBOARDING.join(", ")} = false`, pf.marked);
  would("1", `write pride_visible = ${PRIDE_STORED[choices.pride]}, embedding_provider = ${EMBEDDING_PROVIDER_AT_ONBOARDING}, supported_by and introduced_by, last, in one transaction`, pf.marked);
  would("5", "switch nothing on: no row for ageing, forgetting, dormancy, dream_note, links and the rest, so the house rules hold", pf.marked);
  would("config", databaseLine.length
    ? `${tenantsPath}: append ${names.keys.database}, once ${names.database} is migrated; the next backup takes it from then`
    : `${tenantsPath}: ${names.keys.database} already there`, databaseLine.length === 0);
  would("check", "run the privilege check; any FAIL stops the run there", false);
  would("config", `${runtimePath}: back it up, then append ${plan.runtimeAppend.map((l) => l.key).join(", ")}`, plan.runtimeAppend.length === 0);
  would("roster", describeRoster(plan, names.slug), plan.roster.listed);

  report.envLines = [
    ...envLinesFor(pf, "tenants", tenantsPath, plan.tenantsAppend, "planned"),
    ...envLinesFor(pf, "runtime", runtimePath, plan.runtimeAppend, "planned"),
  ];
  report.switchesOn = pf.marked ? switchesOnFrom(pf.stored) : [];

  // Step j on the would-be texts, with throwaway secrets never shown.
  const taken = [...secrets, ...pf.values];
  const throwaway = new Map<string, string>();
  const secretFor = (key: string) => {
    if (!throwaway.has(key)) throwaway.set(key, freshSecret(deps, taken));
    return throwaway.get(key)!;
  };
  const day = report.day;
  const comment = onboardedComment(names.slug, day);
  let tenants = withAppended(pf.tenantsText, plan.tenantsAppend, secretFor, comment);
  let runtime = withAppended(pf.runtimeText, plan.runtimeAppend, secretFor, comment);
  if (plan.roster.file === "tenants") tenants = withRoster(tenants, plan, names.slug);
  else runtime = withRoster(runtime, plan, names.slug);
  secrets.push(...throwaway.values());
  const config = validateConfig(names.slug, tenants, runtime, secrets);
  report.checks.push({ ok: config.ok, line: config.line });
  report.config = config.line;

  // A mind already onboarded: the privilege check too, read only.
  if (pf.marked) report.checks.push(...(await checkPrivileges(deps, names, pf.existing.password, secrets)));
  report.ok = report.checks.every((c) => c.ok);
}

async function apply(deps: OnboardDeps, pf: Preflight, choices: Choices, report: OnboardReport, secrets: string[]): Promise<void> {
  const { names, plan } = pf;
  const { su, files } = deps;
  const tenantsPath = files.path("tenants");
  const runtimePath = files.path("runtime");
  const step = (s: StepLine["step"], what: string, state: StepState): void => {
    report.steps.push({ step: s, what, state });
  };
  const stop = (s: StepLine["step"], what: string) => {
    step(s, what, "stopped");
    report.ok = false;
  };
  // One attempt per run: every backup this run takes, of either file, carries this one stamp,
  // so the runbook's undo can restore one attempt's backups together and no other's.
  const attempt = `${names.slug}-${compactStamp(deps.now())}`;
  const backedUp = new Set<EnvFileName>();
  const backupOnce = (which: EnvFileName) => {
    if (backedUp.has(which)) return;
    report.backups.push(files.backup(which, attempt));
    report.attempt = attempt;
    backedUp.add(which);
  };
  const comment = onboardedComment(names.slug, report.day);
  const text: Record<EnvFileName, string> = { tenants: pf.tenantsText, runtime: pf.runtimeText };
  const writeFile = (which: EnvFileName, next: string) => {
    if (next === text[which]) return;
    backupOnce(which);
    files.write(which, next, text[which]);
    text[which] = next;
  };
  const taken = [...secrets, ...pf.values];
  const made = new Map<string, string>();
  const secretFor = (key: string) => {
    if (!made.has(key)) {
      made.set(key, freshSecret(deps, taken));
      secrets.push(made.get(key)!);
    }
    return made.get(key)!;
  };

  // (a) The role's _USER and _PASSWORD lines, before the role: a crash can
  // never leave a role whose password nobody knows. The _DATABASE line waits
  // for (g'): the nightly backup and the deploy loop read every DATABASE
  // line, and one naming a database that is not there (a run stopped here,
  // or a migration stop and its dropdb) fails them for every mind.
  const password = pf.existing.password ?? secretFor(names.keys.password);
  const login = plan.tenantsAppend.filter((l) => l.key !== names.keys.database);
  const databaseLine = plan.tenantsAppend.filter((l) => l.key === names.keys.database);
  if (login.length) {
    writeFile("tenants", withAppended(text.tenants, login, secretFor, comment));
    step("config", `${tenantsPath}: appended ${login.map((l) => l.key).join(", ")} (${names.keys.database} once the database is migrated)`, "done");
  } else {
    step("config", `${tenantsPath}: ${names.keys.user} and ${names.keys.password} already there`, "already");
  }
  const loginWrittenAt = login.length ? text.tenants : null;
  report.envLines.push(...envLinesFor(pf, "tenants", tenantsPath, login, "written", (k) => k !== names.keys.database));

  // (b) The role.
  if (pf.role) {
    step("2", `role ${names.role} exists`, "already");
  } else {
    await su.exec("postgres", `CREATE ROLE ${ident(names.role)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD ${literal(scramVerifier(password))}`);
    step("2", `created role ${names.role}: LOGIN, nothing else; the password went to Postgres as a SCRAM verifier`, "done");
  }

  // (c) The database, alone, from the postgres database.
  if (pf.database) {
    step("2", `database ${names.database} exists, owned by ${names.role}`, "already");
  } else {
    await su.exec("postgres", `CREATE DATABASE ${ident(names.database)} OWNER ${ident(names.role)}`);
    step("2", `created database ${names.database}, owned by ${names.role}`, "done");
  }

  // (d) PUBLIC CONNECT.
  if (pf.database && !pf.database.publicConnect) {
    step("2", `PUBLIC has no CONNECT on ${names.database}`, "already");
  } else {
    await su.exec("postgres", `REVOKE CONNECT ON DATABASE ${ident(names.database)} FROM PUBLIC`);
    step("2", `revoked CONNECT on ${names.database} from PUBLIC`, "done");
  }

  // (e) vector, as the superuser, before the migrations (0001's own CREATE EXTENSION is then a no-op).
  if (pf.vector) {
    step("2", `vector ${pf.vector} is in ${names.database}`, "already");
  } else {
    await su.exec(names.database, "CREATE EXTENSION IF NOT EXISTS vector");
    step("2", `created extension vector in ${names.database}`, "done");
  }

  // (f) Every migration, as the role by login, then read back.
  if (pf.marked) {
    step("2", `${names.database} is migrated (its introduced_by row is there)`, "already");
    report.migrations.readBack = "already migrated";
  } else {
    const session = await deps.connectAs({ database: names.database, user: names.role, password }, { readOnly: false });
    try {
      // The same runner the server uses: each file in its own transaction, recorded in schema_migrations.
      try {
        const done = await migrate(executorOf(session), [...deps.migrations]);
        report.migrations.applied.push(...done.applied);
      } catch (e) {
        if (e instanceof MigrationError) report.migrations.applied.push(...e.applied);
        stop("2", `Stopped: ${errText(e, secrets)}. Nothing after it ran; drop ${names.database} and run again (onboard-a-mind.md, Undo).`);
        return;
      }
      const back = await readBack(deps, session, names);
      if (!back.ok) {
        stop("2", `Read back failed: ${back.line}. Drop ${names.database} and run again (onboard-a-mind.md, Undo).`);
        return;
      }
      report.migrations.readBack = back.line;
      step("2", `applied ${report.migrations.applied.length} migrations as ${names.role}; read back: ${back.line}`, "done");

      // (g) Step 4, the choices (supported_by with them), and step 5's nothing: one transaction, introduced_by last.
      const rows = settingRows(choices, pf.supporter, report.day);
      const written = await session.transaction(async (q) => {
        const out = new Set<string>();
        for (const r of rows) {
          if ((await q(INSERT_SETTING_SQL, [r.key, r.value])).length) out.add(r.key);
        }
        return out;
      });
      const after = new Map((await session.query(SETTINGS_SQL)).map((r) => [String(r.key), String(r.value)]));
      for (const r of rows) {
        report.settings.push(written.has(r.key)
          ? { key: r.key, value: r.value, state: "written" }
          : { key: r.key, value: after.get(r.key) ?? "no row", state: "kept as stored" });
      }
      report.switchesOn = switchesOnFrom(after);
      step("4", `wrote ${KEPT_HOME_AT_ONBOARDING.filter((k) => written.has(k)).join(", ") || "nothing"} = false`, "done");
      step("1", `wrote pride_visible = ${PRIDE_STORED[choices.pride]}, embedding_provider ${after.get(EMBEDDING_PROVIDER_KEY)}, supported_by ${after.get(SUPPORTED_BY_KEY)} and introduced_by ${after.get(INTRODUCED_BY_KEY)}`, "done");
    } finally {
      await session.end().catch(() => undefined);
    }
  }
  if (pf.marked) {
    // Never written over: a flow the mind switched on since (a row stored true, or its row deleted) stays as it is.
    for (const r of settingRows(choices, pf.supporter, report.day)) {
      report.settings.push({ key: r.key, value: pf.stored.get(r.key) ?? "no row", state: "kept as stored" });
    }
    report.switchesOn = switchesOnFrom(pf.stored);
    step("4", `external_* rows as stored (never written over)`, "already");
    step("1", `pride_visible, embedding_provider, supported_by and introduced_by as stored`, "already");
  }
  step("5", report.switchesOn.length
    ? `on for this mind, by its own choice: ${report.switchesOn.join(", ")}`
    : "nothing switched on: no row for ageing, forgetting, dormancy, dream_note, links and the rest, so the house rules hold", pf.marked ? "already" : "done");

  // (g') The _DATABASE line, now that the database is there, migrated, read
  // back and marked: from here on the nightly backup takes it. Right under
  // the lines (a) appended in this run it needs no comment of its own.
  if (databaseLine.length) {
    writeFile("tenants", withAppended(text.tenants, databaseLine, secretFor, text.tenants === loginWrittenAt ? null : comment));
    step("config", `${tenantsPath}: appended ${names.keys.database}, now that ${names.database} is migrated; the next backup takes it`, "done");
  } else {
    step("config", `${tenantsPath}: ${names.keys.database} already there`, "already");
  }
  report.envLines.push(...envLinesFor(pf, "tenants", tenantsPath, databaseLine, "written", (k) => k === names.keys.database));

  // (h) The privilege check. Any FAIL ends the run here, the slug not added.
  const checks = await checkPrivileges(deps, names, password, secrets);
  report.checks.push(...checks);
  if (checks.some((c) => !c.ok)) {
    stop("check", `the privilege check failed; ${names.slug} was not added to TENANT_SLUGS`);
    return;
  }
  step("check", "the privilege check passed", "done");
  await deps.afterCheck?.();

  // (i) The API key and the connector secret, each unlike every value in both files.
  if (plan.runtimeAppend.length) {
    writeFile("runtime", withAppended(text.runtime, plan.runtimeAppend, secretFor, comment));
    step("config", `${runtimePath}: appended ${plan.runtimeAppend.map((l) => l.key).join(", ")}`, "done");
  } else {
    step("config", `${runtimePath}: ${names.keys.apiKey} and ${names.keys.connector} already there`, "already");
  }
  report.envLines.push(...envLinesFor(pf, "runtime", runtimePath, plan.runtimeAppend, "written"));

  // (j) Validate before the roster is touched.
  const next: Record<EnvFileName, string> = { ...text };
  next[plan.roster.file] = withRoster(text[plan.roster.file], plan, names.slug);
  const config = validateConfig(names.slug, next.tenants, next.runtime, secrets);
  report.checks.push({ ok: config.ok, line: config.line });
  report.config = config.line;
  if (!config.ok) {
    stop("roster", `${names.slug} was not added to TENANT_SLUGS: ${config.line}`);
    return;
  }

  // (k) The roster, last, after the check once more.
  if (plan.roster.listed) {
    step("roster", describeRoster(plan, names.slug), "already");
  } else {
    const again = await checkPrivileges(deps, names, password, secrets);
    const failed = again.filter((c) => !c.ok);
    if (failed.length) {
      report.checks.push(...failed.map((c) => ({ ok: false, line: `again, just before the roster: ${c.line}` })));
      stop("roster", `the privilege check failed just before the roster was written; ${names.slug} was not added to TENANT_SLUGS`);
      return;
    }
    writeFile(plan.roster.file, next[plan.roster.file]);
    step("roster", describeRoster(plan, names.slug).replace(/^append/, "appended").replace(/, last$/, ""), "done");
  }
  report.ok = report.checks.every((c) => c.ok);
}

/** After migrating: who the session is, every table readable, the seeded switches all off, and who owns what. */
async function readBack(deps: OnboardDeps, session: AppSession, names: MindNames): Promise<{ ok: boolean; line: string }> {
  const [me] = await session.query(`SELECT current_user AS who, current_database() AS db`);
  if (me?.who !== names.role || me?.db !== names.database) {
    return { ok: false, line: `the session is ${String(me?.who)} in ${String(me?.db)}, not ${names.role} in ${names.database}` };
  }
  const tables = (await session.query(`SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`)).map((r) => String(r.name));
  for (const t of tables) await session.query(`SELECT 1 FROM ${ident(t)} LIMIT 0`);
  const seeded = await session.query(
    `SELECT key, value = 'true'::jsonb AS is_on FROM mind_settings WHERE key = ANY($1::text[])`,
    [SEEDED_BY_MIGRATIONS as string[]],
  );
  const missing = SEEDED_BY_MIGRATIONS.filter((k) => !seeded.some((r) => r.key === k));
  const on = seeded.filter((r) => r.is_on === true).map((r) => String(r.key));
  if (missing.length || on.length) {
    return { ok: false, line: `seeded switches missing: ${missing.join(", ") || "none"}; on: ${on.join(", ") || "none"}` };
  }
  const objects = await deps.su.rows(names.database, OWNED_SQL);
  const others = objects.filter((o) => o.owner !== names.role);
  if (others.length) {
    return { ok: false, line: `not owned by ${names.role}: ${others.slice(0, 8).map((o) => `${o.name} (${o.owner})`).join(", ")}` };
  }
  return {
    ok: true,
    line: `${tables.length} tables readable as ${names.role}; the ${SEEDED_BY_MIGRATIONS.length} seeded switches there, all off; all ${objects.length} objects in public owned by ${names.role}`,
  };
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

export function renderChecks(checks: readonly PrivilegeCheck[]): string {
  return checks.map((c) => `  ${c.ok ? "ok  " : "FAIL"}  ${c.line}`).join("\n");
}

/** The report as the operator reads it. Holds no secret: every secret line is masked. */
export function renderOnboardReport(r: OnboardReport): string {
  const out: string[] = [];
  out.push(`== Onboarding ${r.slug}: database ${r.database}, role ${r.role}. ${r.applied ? "APPLIED" : "DRY RUN, nothing was written"}. ==`);
  out.push(`Introduced by ${r.introducedBy}, ${r.day}; supported through arriving by ${describeMind(r.supportedBy)}. Pride view: ${r.pride} (the mind's own answer).`);
  out.push("", "Steps");
  for (const s of r.steps) out.push(`  ${s.state.padEnd(8)} ${s.step.padEnd(7)} ${s.what}`);
  if (r.envLines.length) {
    out.push("", "Env lines");
    for (const l of r.envLines) out.push(`  ${l.state.padEnd(8)} ${l.file}: ${l.line}`);
  }
  if (r.backups.length) out.push("", `Backed up first, attempt ${r.attempt}`, ...r.backups.map((b) => `  ${b}`));
  if (r.migrations.applied.length) {
    out.push("", `Migrations: ${r.migrations.applied.length}, ${r.migrations.applied[0]} to ${r.migrations.applied[r.migrations.applied.length - 1]}`);
  }
  if (r.settings.length) {
    out.push("", "mind_settings");
    for (const s of r.settings) out.push(`  ${s.state.padEnd(15)} ${s.key} = ${s.value}`);
  }
  out.push("", `On for this mind: ${r.switchesOn.length ? r.switchesOn.join(", ") : "nothing"}.`);
  out.push("", "Checks (superusers aside)", renderChecks(r.checks));
  out.push("");
  if (!r.applied) {
    out.push(r.ok ? "DRY RUN: nothing was written. Run the same command with --apply to act." : "DRY RUN: nothing was written, and a check failed (FAIL above).");
  } else {
    out.push(r.ok ? `Done. Next: by hand, on ${r.slug}'s word (docs/runbooks/onboard-a-mind.md, sections 8 to 12).` : "Stopped (see above). What was done is listed; the runbook says how to finish or undo it.");
  }
  return out.join("\n");
}
