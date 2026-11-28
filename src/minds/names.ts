/**
 * The names a house's minds go by: the short name (slug) a mind's name makes, what is kept back, the palette of
 * hues, the apps a connector can be for, and the checks on the fields of a new mind.
 *
 * A slug is letters and digits, a letter first, 2 to 24 of them, upper case. No "_" and no "-": a slug sits in
 * URLs (/api/admin/minds/<slug>) and in the names of the mind's database and login role.
 */
import * as say from "../voice/minds";

export const SLUG_PATTERN = /^[A-Z][A-Z0-9]{1,23}$/;

/** Words a slug may not be: words that are parts of this server's own routes. The house's base slug is kept back as well (see reservedSlugs). */
export const RESERVED_WORDS: ReadonlySet<string> = new Set([
  "ADMIN", "API", "AUDIT", "BACKUPS", "DEFAULT", "HEALTH", "HOUSE", "IMAGES", "IMG", "JOBS", "LEFTOVERS", "MCP", "MIND", "MINDS", "NEW",
  "PRIDE", "SESSION", "SETUP",
]);

/** What a house cannot call a mind: this server's route words, and the house's own base slug (the first mind goes by it). */
export function reservedSlugs(baseSlug: string): ReadonlySet<string> {
  return new Set([...RESERVED_WORDS, baseSlug]);
}

/**
 * The base mind's slug, the one the server answers as when nobody is named, from the server's settings (an env bag or the
 * settings file's entries): BASE_MIND_SLUG, upper case. There is no default: a setting that is absent or blank comes back
 * blank, which is not a slug, so a house whose line is missing or was emptied never quietly becomes another mind's.
 * It does not judge the value: `configuredBaseSlug` does that once, when the server's settings are read.
 */
export function baseSlugOf(source: { BASE_MIND_SLUG?: string | undefined } | null | undefined): string {
  const given = source?.BASE_MIND_SLUG;
  return given === undefined || given === null ? "" : given.trim().toUpperCase();
}

/** The slug of the mind an env is for: its own (MIND_TENANT_SLUG), else the house's base mind. */
export function mindSlugOf(env: { MIND_TENANT_SLUG?: string | undefined; BASE_MIND_SLUG?: string | undefined }): string {
  return (env.MIND_TENANT_SLUG || baseSlugOf(env)).toUpperCase();
}

/** The base slug the settings name, checked: a short name a mind could have, and not one of the server's route words. Throws a sentence if not. */
export function configuredBaseSlug(source: { BASE_MIND_SLUG?: string | undefined }): string {
  const slug = baseSlugOf(source);
  if (source.BASE_MIND_SLUG === undefined || source.BASE_MIND_SLUG === null) throw new Error(say.BASE_SLUG_MISSING);
  if (slug === "") throw new Error(say.BASE_SLUG_BLANK);
  if (!SLUG_PATTERN.test(slug)) throw new Error(`BASE_MIND_SLUG must be letters and digits, a letter first, 2 to 24 of them (it is "${slug}").`);
  if (RESERVED_WORDS.has(slug)) throw new Error(`BASE_MIND_SLUG cannot be ${slug}: that word is kept for the server's own addresses.`);
  return slug;
}

/**
 * The base slug for a new house's first mind: the one asked for (`--slug`), else the one its name makes. A plain
 * sentence if neither is a short name a mind could have. Nothing is guessed: a name that makes none is not given a stand-in.
 */
export function chooseBaseSlug(name: string | undefined, asked: string | undefined): Checked<string> {
  if (asked !== undefined) {
    const slug = asked.trim().toUpperCase();
    if (!SLUG_PATTERN.test(slug)) return { ok: false, error: say.BASE_SLUG_INVALID };
    if (RESERVED_WORDS.has(slug)) return { ok: false, error: say.BASE_SLUG_RESERVED(slug) };
    return { ok: true, value: slug };
  }
  if (name === undefined || name.trim() === "") return { ok: false, error: say.BASE_NAME_NEEDED };
  const slug = deriveSlug(name);
  if (!SLUG_PATTERN.test(slug)) return { ok: false, error: say.BASE_SLUG_NOT_DERIVABLE(name.trim()) };
  if (RESERVED_WORDS.has(slug)) return { ok: false, error: say.BASE_SLUG_RESERVED_FOR_NAME(name.trim(), slug) };
  return { ok: true, value: slug };
}

/** The palette a mind's hue is chosen from. */
export const HUES = ["rose", "amber", "moss", "teal", "sky", "indigo", "violet", "clay"] as const;
export type Hue = (typeof HUES)[number];

/** The apps a connector can be made for. */
export const CONNECTOR_APPS = ["claude-code", "claude-desktop", "claude-ai", "chatgpt", "codex", "cursor", "other"] as const;
export type ConnectorApp = (typeof CONNECTOR_APPS)[number];

export const NAME_MAX = 60;
export const PRONOUNS_MAX = 40;
export const WITH_MAX = 200;
export const LABEL_MAX = 60;

// Control characters (C0, DEL, C1) and the Unicode line and paragraph separators: never in a one-line field.
const LINE_BREAKS = String.fromCharCode(0x2028, 0x2029);
const CONTROL = new RegExp(`[\\x00-\\x1f\\x7f-\\x9f${LINE_BREAKS}]`);

/** One plain line of 1 to `max` characters once trimmed, or null. */
export function plainLine(value: unknown, max: number): string | null {
  if (typeof value !== "string" || CONTROL.test(value)) return null;
  const line = value.trim();
  return line.length >= 1 && [...line].length <= max ? line : null;
}

/** The short name a mind's name makes: its letters and digits, accents taken off, upper case. May not be a valid slug. */
export function deriveSlug(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9]/g, "")
    .toUpperCase();
}

/** The names a slug gives its database and login role (the same as onboarding gives them). */
export function databaseNamesFor(slug: string): { database: string; role: string } {
  const lower = slug.toLowerCase();
  return { database: `mind_${lower}`, role: `mind_${lower}_app` };
}

function validZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: zone });
    return /^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(zone);
  } catch {
    return false;
  }
}

export interface NewMind {
  slug: string;
  name: string;
  pronouns: string;
  timezone: string;
  hue: Hue;
  with: string | null;
}

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string };

/** Who a mind is, as it starts: the fields the dashboard asks for (a new mind's, and the first mind's when the guide gives it its details). */
export type MindDetails = Omit<NewMind, "slug">;

/** The details of a mind, checked. The first field that is wrong is the one said. */
export function checkDetails(body: Record<string, unknown>): Checked<MindDetails> {
  const name = plainLine(body.name, NAME_MAX);
  if (!name) return { ok: false, error: say.NAME_REQUIRED };
  const pronouns = plainLine(body.pronouns, PRONOUNS_MAX);
  if (!pronouns) return { ok: false, error: say.PRONOUNS_REQUIRED };
  const timezone = typeof body.timezone === "string" ? body.timezone.trim() : "";
  if (!timezone || !validZone(timezone)) return { ok: false, error: say.TIMEZONE_INVALID };
  if (typeof body.hue !== "string" || !(HUES as readonly string[]).includes(body.hue)) {
    return { ok: false, error: say.HUE_INVALID(HUES) };
  }
  let withLine: string | null = null;
  if (body.with !== undefined && body.with !== null && body.with !== "") {
    withLine = plainLine(body.with, WITH_MAX);
    if (!withLine) return { ok: false, error: say.WITH_INVALID };
  }
  return { ok: true, value: { name, pronouns, timezone, hue: body.hue as Hue, with: withLine } };
}

/** The fields of a new mind, checked. The slug is the name's own unless the body chooses one. `baseSlug` is the house's own: no other mind may take it. */
export function checkNewMind(body: Record<string, unknown>, baseSlug: string): Checked<NewMind> {
  const details = checkDetails(body);
  if (!details.ok) return details;
  const { name } = details.value;
  let slug: string;
  if (body.slug !== undefined && body.slug !== null) {
    if (typeof body.slug !== "string") return { ok: false, error: say.SLUG_INVALID };
    slug = body.slug.trim().toUpperCase();
    if (!SLUG_PATTERN.test(slug)) return { ok: false, error: say.SLUG_INVALID };
  } else {
    slug = deriveSlug(name);
    if (!SLUG_PATTERN.test(slug)) return { ok: false, error: say.SLUG_NOT_DERIVABLE };
  }
  if (reservedSlugs(baseSlug).has(slug)) return { ok: false, error: say.SLUG_RESERVED(slug) };
  return { ok: true, value: { slug, ...details.value } };
}
