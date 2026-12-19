/**
 * Organs through the write layer (0034, phase 3 step 11).
 *
 * The registry holds builtin rows (the regions, seeded by 0034, never off in
 * phase 3) and grown rows: a declarative organ the mind grew. A grown organ
 * is a ledger (a list of entries) or open_close (entries opened and later
 * closed with an outcome), with 1 to 3 verbs of typed fields. Its verbs show
 * in the mind's tools as <organ>_<verb>, plus <organ>_close for open_close
 * and <organ>_list, its read, for every organ (src/mcp/surface.ts). close and list are made, not grown: neither is a
 * verb of the spec, so neither counts toward the 3.
 *
 * Growing is a proposal the mind accepts in ritual_tend (Simon, 26 Sep: "My
 * own acceptance in ritual_tend is enough; no person-approval gate, but Mary
 * sees every growth in orient. 4 organs x 3 verbs is fine for phase 3.
 * Search and orient only in phase 3; dreams later."):
 *
 *   organ_grow      validateOrganSpec, then proposeOrganGrowth: one
 *                   daemon_proposals row, proposal_type 'organ_growth',
 *                   the spec in detail. Nothing is grown yet.
 *   ritual_tend     acceptOrganGrowth, as 'self:tend' only (an HTTP accept
 *                   is refused: the mind accepts, nobody else): the spec is
 *                   checked again against what exists now, the organs row
 *                   is written, and with a self anchor a self_changes row
 *                   (kind 'grew'), in one transaction. orient shows the
 *                   growth from then on, for the person the mind lives with.
 *   organ_grow {retire}  retireOrgan: the organ stops taking entries and
 *                   its verbs leave tools/list. Its entries are kept.
 *
 * Validation at grow time (design.json risks): names are checked against
 * reserved prefixes, every organ that exists (drives included, through
 * organs_all) and every tool name, current or alias; field schemas are
 * typed and capped; at most 4 live grown organs (pending growths count) and
 * 3 verbs each. The database holds the caps too (organs CHECKs and
 * organs_guard).
 *
 * A grown organ writes organ_entries and nothing else: no observation, no
 * spine or compass row, no affect (it feeds no mood), and no entity (an
 * entity field keeps the name when no entity carries it). An entry may point
 * at an event that exists. Provenance is the rule for every write verb: how
 * it is known is what the mind declares (how_known, told_by), else unknown.
 */

import { ORGAN_NAME_TAKEN } from "../voice/shape";
import type { Env } from "../types";
import type { WriteContext } from "./context";
import { inTheFuture, parseWhen, resolvePart, zoneFor, Precision } from "./when";
import { formatDay } from "../shared/time";
import { sourceOf } from "./source-of";
import { readSelf, insertSelfChange } from "./self";
import { withTx } from "./tx";
import { insertProposal } from "./proposals";
import { receiptedWrite, takeReceipt } from "./receipts";
import { listToolName } from "../shared/text";
import {
  HOW_KNOWN, GROWN_ORGAN_CAP, GROWN_VERB_CAP, FIELD_CAP, ENUM_CAP, ARCHETYPES, FIELD_TYPES, MAX_TOOL_NAME,
} from "../shared/constants";
import {
  ORGAN_NAME_REQUIRED, ORGAN_NAME_BAD, ORGAN_NAME_RESERVED, ORGAN_BAD_ARCHETYPE, ORGAN_PURPOSE_REQUIRED,
  ORGAN_FEEDS_OBJECT, ORGAN_NO_DREAMS_FEED, ORGAN_NO_MOOD_FEED, ORGAN_BAD_FEED, ORGAN_VERBS_LIST,
  ORGAN_VERBS_TOO_MANY, ORGAN_VERB_WHERE, ORGAN_VERB_WHERE_INDEX, ORGAN_VERB_NAME, ORGAN_VERB_RESERVED,
  ORGAN_VERB_TWICE, ORGAN_TOOL_NAME_TOO_LONG, ORGAN_VERB_NEEDS_DESCRIPTION, ORGAN_FIELDS_LIST, ORGAN_FIELDS_TOO_MANY,
  ORGAN_FIELD_WHERE, ORGAN_FIELD_NAME, ORGAN_FIELD_EVERY_VERB, ORGAN_FIELD_TWICE, ORGAN_FIELD_TYPE, ORGAN_ENUM_NEEDS,
  ORGAN_ENUM_TOO_MANY, ORGAN_ENUM_TWICE, ORGAN_ONLY_ENUM_OPTIONS, ORGAN_REQUIRED_BOOL, ORGAN_EXISTS_TAKEN,
  ORGAN_VERB_TAKEN, ORGAN_GROWTH_WAITING, ORGAN_VERB_ASKED, ORGAN_CAP_REACHED, ORGAN_ONLY_MIND,
  ORGAN_PROPOSAL_NOT_FOUND, ORGAN_PROPOSAL_NO_ORGAN, ORGAN_CANNOT_GROW, ORGAN_NO_SELF_ANCHOR, ORGAN_ALREADY_EXISTS,
  ORGAN_GREW_NOTE, ORGAN_MUST_BE_TEXT, ORGAN_MUST_BE_NUMBER, ORGAN_MUST_BE_BOOLEAN, ORGAN_MUST_BE_ONE_OF,
  ORGAN_MUST_BE_DATE, ORGAN_BODY_REQUIRED, ORGAN_FIELD_REQUIRED, ORGAN_NOT_A_FIELD, ORGAN_BAD_HOW_KNOWN,
  ORGAN_TOLD_NEEDS_TOLD_BY, ORGAN_BAD_EVENT, ORGAN_BAD_LANDING, ORGAN_WHEN_UNREADABLE, ORGAN_WHEN_NOT_REAL,
  ORGAN_WHEN_FUTURE, ORGAN_NO_EVENT, ORGAN_NO_LANDING,
} from "../voice/organs";
import { dbOf } from "../db";

/**
 * An organ name may not be, or begin with '<word>_', any of these: the
 * builtin organs and the prefixes of the builtin verbs, so a grown verb can
 * never read as a builtin one.
 */
const RESERVED_PREFIXES = [
  "mind", "ritual", "spine", "self", "compass", "bond", "bonds", "episode", "episodes", "active", "weather",
  "dream", "dreams", "drive", "drives", "graph", "network", "predict", "predictions", "organ", "organs",
  "quietly", "want", "small", "event", "events", "affect", "tool", "tools", "daemon", "system", "http", "admin",
] as const;

/** Verb names a grown organ cannot give: close is made for open_close, list for every organ (<organ>_list, its read). */
const RESERVED_VERBS = new Set(["close", "list"]);
/** The parameters every grown verb takes; a field may not shadow one. */
const ENTRY_PARAMS = ["body", "list", "how_known", "told_by", "when", "event", "landing", "id", "outcome"] as const;

const ORGAN_NAME = /^[a-z][a-z_]{2,23}$/;
const VERB_NAME = /^[a-z][a-z_]{1,15}$/;
const FIELD_NAME = /^[a-z][a-z0-9_]{0,23}$/;

export type Archetype = (typeof ARCHETYPES)[number];
export type FieldType = (typeof FIELD_TYPES)[number];

export interface OrganField {
  name: string;
  type: FieldType;
  enum?: string[];
  required?: boolean;
  description?: string;
}

export interface OrganVerb {
  verb: string;
  description: string;
  fields: OrganField[];
}

export interface OrganSpec {
  name: string;
  archetype: Archetype;
  purpose: string;
  verbs: OrganVerb[];
  feeds: { search: boolean; orient: boolean };
}

/** A grown organ as tools/list and the verbs read it. */
export interface GrownOrgan extends OrganSpec {
  grownAt: Date | null;
}

/** Why an organ was not grown, or an entry not kept. Nothing was written. */
export class OrganRefused extends Error {}

const isIn = <T extends string>(list: readonly T[], v: unknown): v is T =>
  typeof v === "string" && (list as readonly string[]).includes(v);

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/**
 * The tool names a grown organ adds: one per verb, <organ>_close for
 * open_close, and <organ>_list for every organ. Only the verbs count toward
 * GROWN_VERB_CAP.
 */
export function grownToolNames(spec: Pick<OrganSpec, "name" | "archetype" | "verbs">): string[] {
  const names = spec.verbs.map((v) => `${spec.name}_${v.verb}`);
  if (spec.archetype === "open_close") names.push(`${spec.name}_close`);
  names.push(listToolName(spec.name));
  return names;
}

// ---------------------------------------------------------------------------
// Grow-time validation
// ---------------------------------------------------------------------------

/**
 * The spec organ_grow was given, read and checked on its own (shape, types,
 * caps, reserved names). What it collides with is checkOrganIsFree's.
 * Returns the spec, or every problem found.
 */
export function readOrganSpec(params: Record<string, unknown>): { spec: OrganSpec | null; problems: string[] } {
  const problems: string[] = [];
  const name = text(params.name)?.toLowerCase() ?? null;
  if (!name) problems.push(ORGAN_NAME_REQUIRED);
  else if (!ORGAN_NAME.test(name)) problems.push(ORGAN_NAME_BAD(name));
  else {
    const reserved = RESERVED_PREFIXES.find((p) => name === p || name.startsWith(`${p}_`));
    if (reserved) problems.push(ORGAN_NAME_RESERVED(name, reserved));
  }

  const archetype = params.archetype;
  if (!isIn(ARCHETYPES, archetype)) problems.push(ORGAN_BAD_ARCHETYPE);
  const purpose = text(params.purpose);
  if (!purpose) problems.push(ORGAN_PURPOSE_REQUIRED);

  const feedsRaw = (params.feeds ?? {}) as Record<string, unknown>;
  if (typeof feedsRaw !== "object" || feedsRaw === null || Array.isArray(feedsRaw)) {
    problems.push(ORGAN_FEEDS_OBJECT);
  } else {
    if (feedsRaw.dreams === true) problems.push(ORGAN_NO_DREAMS_FEED);
    if (feedsRaw.mood === true) problems.push(ORGAN_NO_MOOD_FEED);
    for (const k of Object.keys(feedsRaw)) {
      if (!["search", "orient", "dreams", "mood"].includes(k)) problems.push(ORGAN_BAD_FEED(k));
    }
  }
  const feeds = {
    search: typeof feedsRaw?.search === "boolean" ? feedsRaw.search : true,
    orient: typeof feedsRaw?.orient === "boolean" ? feedsRaw.orient : true,
  };

  const verbs: OrganVerb[] = [];
  const verbsRaw = params.verbs;
  if (!Array.isArray(verbsRaw) || verbsRaw.length === 0) problems.push(ORGAN_VERBS_LIST);
  else if (verbsRaw.length > GROWN_VERB_CAP) problems.push(ORGAN_VERBS_TOO_MANY(verbsRaw.length));
  else {
    const seen = new Set<string>();
    for (const [i, raw] of verbsRaw.entries()) {
      const v = (raw ?? {}) as Record<string, unknown>;
      const verb = text(v.verb)?.toLowerCase() ?? null;
      const where = verb ? ORGAN_VERB_WHERE(verb) : ORGAN_VERB_WHERE_INDEX(i);
      if (!verb || !VERB_NAME.test(verb)) { problems.push(ORGAN_VERB_NAME(where)); continue; }
      if (RESERVED_VERBS.has(verb)) { problems.push(ORGAN_VERB_RESERVED(where, verb)); continue; }
      if (seen.has(verb)) { problems.push(ORGAN_VERB_TWICE(where)); continue; }
      seen.add(verb);
      if (name && `${name}_${verb}`.length > MAX_TOOL_NAME) problems.push(ORGAN_TOOL_NAME_TOO_LONG(where, name, verb));
      const description = text(v.description);
      if (!description) problems.push(ORGAN_VERB_NEEDS_DESCRIPTION(where));
      const fields: OrganField[] = [];
      const fieldsRaw = v.fields ?? [];
      if (!Array.isArray(fieldsRaw)) { problems.push(ORGAN_FIELDS_LIST(where)); continue; }
      if (fieldsRaw.length > FIELD_CAP) problems.push(ORGAN_FIELDS_TOO_MANY(where));
      const fieldNames = new Set<string>();
      for (const [j, fr] of fieldsRaw.entries()) {
        const f = (fr ?? {}) as Record<string, unknown>;
        const fname = text(f.name)?.toLowerCase() ?? null;
        const fwhere = ORGAN_FIELD_WHERE(where, fname ?? j);
        if (!fname || !FIELD_NAME.test(fname)) { problems.push(ORGAN_FIELD_NAME(fwhere)); continue; }
        if ((ENTRY_PARAMS as readonly string[]).includes(fname)) { problems.push(ORGAN_FIELD_EVERY_VERB(fwhere, fname)); continue; }
        if (fieldNames.has(fname)) { problems.push(ORGAN_FIELD_TWICE(fwhere)); continue; }
        fieldNames.add(fname);
        if (!isIn(FIELD_TYPES, f.type)) { problems.push(ORGAN_FIELD_TYPE(fwhere)); continue; }
        const field: OrganField = { name: fname, type: f.type };
        if (f.type === "enum") {
          const options = Array.isArray(f.enum) ? f.enum.map((o) => text(o)).filter((o): o is string => o !== null) : [];
          if (options.length === 0 || options.length !== (f.enum as unknown[]).length) problems.push(ORGAN_ENUM_NEEDS(fwhere));
          else if (options.length > ENUM_CAP) problems.push(ORGAN_ENUM_TOO_MANY(fwhere));
          else if (new Set(options).size !== options.length) problems.push(ORGAN_ENUM_TWICE(fwhere));
          field.enum = options;
        } else if (f.enum !== undefined) {
          problems.push(ORGAN_ONLY_ENUM_OPTIONS(fwhere));
        }
        if (f.required !== undefined && typeof f.required !== "boolean") problems.push(ORGAN_REQUIRED_BOOL(fwhere));
        if (f.required === true) field.required = true;
        const fdesc = text(f.description);
        if (fdesc) field.description = fdesc;
        fields.push(field);
      }
      verbs.push({ verb, description: description ?? "", fields });
    }
  }

  if (problems.length) return { spec: null, problems };
  return { spec: { name: name!, archetype: archetype as Archetype, purpose: purpose!, verbs, feeds }, problems };
}

/**
 * What the spec would collide with in this mind now: an organ of the same
 * name (grown, retired, builtin or a drive), a tool name (current or alias),
 * and the cap of live grown organs, counting growths still pending.
 * `toolNames` is every name tools/call answers to (src/mcp/surface.ts).
 * `pendingProposalId` is left out of the pending count (the accept of it).
 */
export async function checkOrganIsFree(
  env: Env,
  spec: OrganSpec,
  toolNames: ReadonlySet<string>,
  pendingProposalId: number | null = null
): Promise<string[]> {
  const problems: string[] = [];
  const taken = await dbOf(env).one(`SELECT origin FROM organs_all WHERE name = $1`, [spec.name]);
  if (taken) problems.push(ORGAN_EXISTS_TAKEN(spec.name, taken.origin === "drive" ? "a drive" : String(taken.origin)));
  // An organ is listed by its own name in the new tool shape (mcp/shape.ts): never one a tool has.
  if (toolNames.has(spec.name)) problems.push(ORGAN_NAME_TAKEN(spec.name));
  for (const tool of grownToolNames(spec)) {
    if (toolNames.has(tool)) problems.push(ORGAN_VERB_TAKEN(tool));
  }
  const pending = await pendingGrowths(env, pendingProposalId);
  if (pending.some((p) => p.name === spec.name)) problems.push(ORGAN_GROWTH_WAITING(spec.name));
  for (const p of pending) {
    for (const tool of grownToolNames(p)) {
      if (grownToolNames(spec).includes(tool) && p.name !== spec.name) problems.push(ORGAN_VERB_ASKED(tool, p.name));
    }
  }
  const live = await dbOf(env).one(`SELECT COUNT(*) AS n FROM organs WHERE origin = 'grown' AND retired_at IS NULL`);
  const count = Number(live?.n ?? 0) + pending.length;
  if (count >= GROWN_ORGAN_CAP) {
    problems.push(ORGAN_CAP_REACHED(Number(live?.n ?? 0), pending.length));
  }
  return problems;
}

/** The organ specs of growth proposals still pending. */
export async function pendingGrowths(env: Env, except: number | null = null): Promise<OrganSpec[]> {
  const rows = await dbOf(env).many(`
    SELECT id, detail FROM daemon_proposals
    WHERE proposal_type = 'organ_growth' AND status = 'pending'
  `);
  return (rows as Array<Record<string, unknown>>)
    .filter((r) => Number(r.id) !== except)
    .map((r) => specOf(r.detail))
    .filter((s): s is OrganSpec => s !== null);
}

/** The spec an organ_growth proposal carries, or null when its detail is not one. */
export function specOf(detail: unknown): OrganSpec | null {
  const d = (typeof detail === "string" ? JSON.parse(detail) : detail) as { organ?: OrganSpec } | null;
  const o = d?.organ;
  if (!o || typeof o.name !== "string" || !Array.isArray(o.verbs)) return null;
  return o;
}

// ---------------------------------------------------------------------------
// Growing, accepting, retiring
// ---------------------------------------------------------------------------

/**
 * Put the growth into ritual_tend. The mind proposes to itself: nothing
 * grows until it accepts there. Returns the proposal id.
 */
export async function proposeOrganGrowth(env: Env, spec: OrganSpec, why: string | null): Promise<number> {
  const verbs = grownToolNames(spec).join(", ");
  const reason = `Grow ${spec.name} (${spec.archetype}): ${spec.purpose}${why ? ` Why: ${why}` : ""} Verbs: ${verbs}.`;
  // With a write receipt in play (receipts.ts) the proposal is written on a transaction that takes it first.
  return receiptedWrite(env, (db) => insertProposal(db, { type: "organ_growth", reason, confidence: 1.0, detail: { organ: spec, why } }));
}

export interface Grown {
  name: string;
  tools: string[];
  selfChangeId: number | null;
  /** Why no self change was kept, when none was. */
  selfNote: string | null;
}

/**
 * Accept an organ_growth proposal: the organs row, the self change (with an
 * anchor), and the proposal marked accepted, in one transaction. Only the
 * mind accepts (ctx 'self:tend'). Throws OrganRefused, having written
 * nothing, when the spec no longer fits.
 */
export async function acceptOrganGrowth(
  env: Env,
  ctx: WriteContext,
  proposalId: number,
  toolNames: ReadonlySet<string>
): Promise<Grown> {
  if (ctx.actor !== "self:tend") throw new OrganRefused(ORGAN_ONLY_MIND);
  const proposal = await dbOf(env).one(`
    SELECT id, detail FROM daemon_proposals WHERE id = $1 AND proposal_type = 'organ_growth' AND status = 'pending'
  `, [proposalId]);
  if (!proposal) throw new OrganRefused(ORGAN_PROPOSAL_NOT_FOUND(proposalId));
  const spec = specOf(proposal.detail);
  if (!spec) throw new OrganRefused(ORGAN_PROPOSAL_NO_ORGAN(proposalId));
  // The spec was checked when it was proposed; what exists may have changed since.
  const again = readOrganSpec(spec as unknown as Record<string, unknown>);
  const problems = [...again.problems, ...(await checkOrganIsFree(env, spec, toolNames, proposalId))];
  if (problems.length) throw new OrganRefused(ORGAN_CANNOT_GROW(spec.name, problems.map((p) => `· ${p}`).join("\n")));

  const self = await readSelf(env);
  const selfNote = self.state === "anchored" ? null : ORGAN_NO_SELF_ANCHOR;

  const selfChangeId = await withTx(env, async (tx) => {
    try {
      await tx.savepoint(() => tx.many(`
        INSERT INTO organs (name, origin, archetype, lineage, purpose, verbs, feeds, grown_at, proposal_id)
        VALUES ($1, 'grown', $2, 'self', $3, $4::jsonb, $5::jsonb, NOW(), $6)
      `, [spec.name, spec.archetype, spec.purpose, JSON.stringify(spec.verbs),
        JSON.stringify({ search: spec.feeds.search, dreams: false, orient: spec.feeds.orient }), proposalId]));
    } catch (e) {
      const code = (e as { code?: string })?.code;
      if (code === "23505") throw new OrganRefused(ORGAN_ALREADY_EXISTS(spec.name));
      if (code === "23514") throw new OrganRefused(e instanceof Error ? e.message : String(e));
      throw e;
    }
    let changeId: number | null = null;
    if (self.state === "anchored") {
      changeId = await insertSelfChange(tx, { ...ctx, knownAs: "lived" }, {
        kind: "grew", what: ORGAN_GREW_NOTE(spec.name, spec.purpose), organ: "organs",
      });
      await tx.exec(`UPDATE organs SET self_change_id = $1 WHERE name = $2`, [changeId, spec.name]);
    }
    await tx.exec(`UPDATE daemon_proposals SET status = 'accepted', resolved_at = NOW() WHERE id = $1`, [proposalId]);
    return changeId;
  });
  return { name: spec.name, tools: grownToolNames(spec), selfChangeId, selfNote };
}

/** Retire a grown organ: no new entries, its verbs leave tools/list. Its entries are kept. */
export async function retireOrgan(env: Env, name: string, reason: string | null): Promise<boolean> {
  const r = await dbOf(env).exec(`
    UPDATE organs SET retired_at = NOW(), retired_reason = $1, enabled = FALSE
    WHERE name = $2 AND origin = 'grown' AND retired_at IS NULL
  `, [reason, name]);
  return (r ?? 0) > 0;
}

// ---------------------------------------------------------------------------
// Reading the registry
// ---------------------------------------------------------------------------

function organOf(r: Record<string, unknown>): GrownOrgan {
  const parse = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : v);
  const feeds = (parse(r.feeds) ?? {}) as Record<string, unknown>;
  return {
    name: String(r.name),
    archetype: r.archetype as Archetype,
    purpose: String(r.purpose),
    // A row written by hand may leave out description or fields.
    verbs: ((parse(r.verbs) ?? []) as OrganVerb[]).map((v) => ({ ...v, description: v.description ?? "", fields: v.fields ?? [] })),
    feeds: { search: feeds.search !== false, orient: feeds.orient !== false },
    grownAt: r.grown_at instanceof Date ? r.grown_at : r.grown_at ? new Date(String(r.grown_at)) : null,
  };
}

/** The live grown organs, oldest first. */
export async function readGrownOrgans(env: Env): Promise<GrownOrgan[]> {
  const rows = await dbOf(env).many(`
    SELECT name, archetype, purpose, verbs, feeds, grown_at FROM organs
    WHERE origin = 'grown' AND retired_at IS NULL AND enabled
    ORDER BY grown_at, name
  `);
  return (rows as Array<Record<string, unknown>>).map(organOf);
}

export interface Growth {
  name: string;
  grownAt: Date;
  retiredAt: Date | null;
  entries: number;
  open: number;
  /** feeds.orient: the entry counts are shown beside the growth. */
  showEntries: boolean;
}

/**
 * Every growth orient shows Mary: each live grown organ, and each retired
 * in the last 30 days.
 */
export async function readGrowths(env: Env): Promise<Growth[]> {
  const rows = await dbOf(env).many(`
    SELECT o.name, o.grown_at, o.retired_at, o.feeds,
           (SELECT COUNT(*) FROM organ_entries e WHERE e.organ = o.name AND e.archived_at IS NULL) AS entries,
           (SELECT COUNT(*) FROM organ_entries e WHERE e.organ = o.name AND e.archived_at IS NULL AND e.status = 'open') AS open
    FROM organs o
    WHERE o.origin = 'grown' AND (o.retired_at IS NULL OR o.retired_at > NOW() - INTERVAL '30 days')
    ORDER BY o.grown_at, o.name
  `);
  return (rows as Array<Record<string, unknown>>).map((r) => {
    const feeds = (typeof r.feeds === "string" ? JSON.parse(r.feeds) : r.feeds) as Record<string, unknown> | null;
    return {
      name: String(r.name),
      grownAt: new Date(String(r.grown_at instanceof Date ? r.grown_at.toISOString() : r.grown_at)),
      retiredAt: r.retired_at ? new Date(String(r.retired_at instanceof Date ? r.retired_at.toISOString() : r.retired_at)) : null,
      entries: Number(r.entries),
      open: Number(r.open),
      showEntries: feeds?.orient !== false,
    };
  });
}

// ---------------------------------------------------------------------------
// Entries
// ---------------------------------------------------------------------------

export interface EntryResult {
  id: number;
  knownAs: string;
  unresolved: string[];
}

/** A field's value checked against its type. Returns the value to keep, or a problem. */
function fieldValue(f: OrganField, raw: unknown): { value?: unknown; problem?: string } {
  switch (f.type) {
    case "text":
    case "entity":
      return typeof raw === "string" && raw.trim() ? { value: raw.trim() } : { problem: ORGAN_MUST_BE_TEXT(f.name) };
    case "number": {
      const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() ? Number(raw) : NaN;
      return Number.isFinite(n) ? { value: n } : { problem: ORGAN_MUST_BE_NUMBER(f.name) };
    }
    case "bool":
      return typeof raw === "boolean" ? { value: raw } : { problem: ORGAN_MUST_BE_BOOLEAN(f.name) };
    case "enum":
      return typeof raw === "string" && (f.enum ?? []).includes(raw) ? { value: raw } : { problem: ORGAN_MUST_BE_ONE_OF(f.name, (f.enum ?? []).join(", ")) };
    case "date":
      return typeof raw === "string" && parseWhen(raw) ? { value: raw.trim() } : { problem: ORGAN_MUST_BE_DATE(f.name) };
  }
}

/**
 * One entry of a grown organ's verb: fields checked against the verb's
 * schema, the provenance params read, and the row written in one
 * transaction. An open_close organ's entries are opened. Throws
 * OrganRefused, having written nothing, when the entry cannot be kept.
 */
export async function writeOrganEntry(
  env: Env,
  ctx: WriteContext,
  organ: GrownOrgan,
  verb: OrganVerb,
  params: Record<string, unknown>
): Promise<EntryResult> {
  const problems: string[] = [];
  const body = text(params.body);
  if (!body) problems.push(ORGAN_BODY_REQUIRED);
  const values: Record<string, unknown> = {};
  for (const f of verb.fields) {
    const raw = params[f.name];
    if (raw === undefined || raw === null || raw === "") {
      if (f.required) problems.push(ORGAN_FIELD_REQUIRED(f.name));
      continue;
    }
    const v = fieldValue(f, raw);
    if (v.problem) problems.push(v.problem);
    else values[f.name] = v.value;
  }
  const known = [...verb.fields.map((f) => f.name), ...ENTRY_PARAMS];
  for (const k of Object.keys(params)) if (!known.includes(k)) problems.push(ORGAN_NOT_A_FIELD(k, organ.name, verb.verb));

  const howKnown = params.how_known;
  if (howKnown !== undefined && !isIn(HOW_KNOWN, howKnown)) problems.push(ORGAN_BAD_HOW_KNOWN);
  const toldBy = text(params.told_by);
  if (howKnown === "told" && !toldBy) problems.push(ORGAN_TOLD_NEEDS_TOLD_BY);
  const eventId = params.event === undefined ? null : Number(params.event);
  if (eventId !== null && !(Number.isInteger(eventId) && eventId > 0)) problems.push(ORGAN_BAD_EVENT);
  const landingId = params.landing === undefined ? ctx.landingId : Number(params.landing);
  if (landingId !== null && !(Number.isInteger(landingId) && landingId > 0)) problems.push(ORGAN_BAD_LANDING);

  let happenedAt: Date | null = null;
  let precision: Precision | null = null;
  const when = text(params.when);
  if (when) {
    const parsed = parseWhen(when);
    if (!parsed || parsed.end) problems.push(ORGAN_WHEN_UNREADABLE(when));
    else {
      try {
        happenedAt = await resolvePart(env, parsed.start, null);
        precision = parsed.start.precision;
      } catch {
        problems.push(ORGAN_WHEN_NOT_REAL(when));
      }
      if (happenedAt && inTheFuture(happenedAt)) problems.push(ORGAN_WHEN_FUTURE(when));
    }
  }
  if (problems.length) throw new OrganRefused(problems.join("; "));

  const knownAs = (howKnown as string | undefined) ?? "unknown";
  const entityField = verb.fields.find((f) => f.type === "entity" && values[f.name] !== undefined);
  const unresolved: string[] = [];

  const id = await withTx(env, async (tx) => {
    // The call's write receipt, first in the transaction (receipts.ts): a retried entry is not written twice.
    await takeReceipt(tx);
    if (eventId !== null && !(await tx.one(`SELECT id FROM events WHERE id = $1`, [eventId]))) {
      throw new OrganRefused(ORGAN_NO_EVENT(eventId));
    }
    if (landingId !== null && !(await tx.one(`SELECT id FROM landings WHERE id = $1`, [landingId]))) {
      throw new OrganRefused(ORGAN_NO_LANDING(landingId));
    }
    // Entities are looked up, never made: a grown organ writes organ_entries only.
    let entityId: number | null = null;
    for (const f of verb.fields.filter((x) => x.type === "entity" && values[x.name] !== undefined)) {
      const found = await tx.one(`SELECT id FROM entities WHERE name = $1`, [values[f.name]]);
      if (!found) unresolved.push(String(values[f.name]));
      else if (f === entityField) entityId = Number(found.id);
    }
    const who = await sourceOf(tx, knownAs, toldBy);
    const row = await tx.one<{ id: number }>(`
      INSERT INTO organ_entries (organ, verb, body, fields, status, event_id, entity_id, happened_at, happened_precision,
                                 known_as, told_by_entity_id, told_by_note, written_by, landing_id)
      VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
      RETURNING id
    `, [organ.name, verb.verb, body, JSON.stringify(values), organ.archetype === "open_close" ? "open" : null,
      eventId, entityId, happenedAt, precision, knownAs, who.entityId, who.note, ctx.actor, landingId]);
    return Number(row?.id ?? 0);
  });
  return { id, knownAs, unresolved };
}

/** Close an open entry of an open_close organ with its outcome. False when there is no such open entry. */
export async function closeOrganEntry(env: Env, organ: string, id: number, outcome: string | null): Promise<boolean> {
  const r = await dbOf(env).exec(`
    UPDATE organ_entries SET status = 'closed', closed_at = NOW(), outcome = $1
    WHERE id = $2 AND organ = $3 AND status = 'open'
  `, [outcome, id, organ]);
  return (r ?? 0) > 0;
}

export interface EntryRow {
  id: number;
  organ: string;
  verb: string;
  body: string;
  fields: Record<string, unknown>;
  status: string | null;
  outcome: string | null;
  knownAs: string;
  toldBy: string | null;
  recordedAt: Date;
  happenedAt: Date | null;
  precision: string | null;
  retired: boolean;
}

/**
 * '14 Nov 2025': the day an entry happened, else the day it was kept. A day, a month or a year given is that date (kept
 * at midnight UTC); a moment's day is the mind's (round 2, fix 17), never the house's.
 */
export function entryDay(e: Pick<EntryRow, "happenedAt" | "precision" | "recordedAt">): string {
  return e.happenedAt ? formatDay(e.happenedAt, zoneFor(e.precision ?? "day", null)) : formatDay(e.recordedAt);
}

function entryOf(r: Record<string, unknown>): EntryRow {
  const asDate = (v: unknown) => (v == null ? null : v instanceof Date ? v : new Date(String(v)));
  return {
    id: Number(r.id), organ: String(r.organ), verb: String(r.verb), body: String(r.body),
    fields: ((typeof r.fields === "string" ? JSON.parse(r.fields) : r.fields) ?? {}) as Record<string, unknown>,
    status: (r.status as string | null) ?? null, outcome: (r.outcome as string | null) ?? null,
    knownAs: String(r.known_as), toldBy: (r.teller as string | null) ?? null,
    recordedAt: asDate(r.recorded_at)!, happenedAt: asDate(r.happened_at), precision: (r.happened_precision as string | null) ?? null,
    retired: r.retired_at != null,
  };
}

const ENTRY_SELECT = `
  SELECT e.id, e.organ, e.verb, e.body, e.fields, e.status, e.outcome, e.known_as, e.recorded_at, e.happened_at, e.happened_precision,
         COALESCE(t.name, e.told_by_note) AS teller, o.retired_at
  FROM organ_entries e
  JOIN organs o ON o.name = e.organ
  LEFT JOIN entities t ON t.id = e.told_by_entity_id`;

/** An organ's newest entries. */
export async function listOrganEntries(env: Env, organ: string, limit = 10): Promise<EntryRow[]> {
  const rows = await dbOf(env).many(`${ENTRY_SELECT}
    WHERE e.organ = $1 AND e.archived_at IS NULL
    ORDER BY e.recorded_at DESC, e.id DESC LIMIT $2`, [organ, limit]);
  return (rows as Array<Record<string, unknown>>).map(entryOf);
}

/** What <organ>_list reads: open or closed entries (open_close only), or all. */
export const LIST_FILTERS = ["open", "closed", "all"] as const;
export type ListFilter = (typeof LIST_FILTERS)[number];

export interface EntryPage {
  /** At most the limit, newest first. */
  entries: EntryRow[];
  /** How many the filter matches in all. */
  total: number;
  /** The organ's entries in all, and how many are open and closed. */
  counts: { all: number; open: number; closed: number };
}

/**
 * One page of an organ's entries for <organ>_list: those the filter
 * matches, newest first (as recorded), and the counts the footer says.
 * Archived entries are left out, as in every other read. Reads only.
 */
export async function readOrganEntries(env: Env, organ: string, filter: ListFilter, limit: number): Promise<EntryPage> {
  const status = filter === "all" ? "" : " AND e.status = $2";
  const asked = filter === "all" ? [organ, limit] : [organ, filter, limit];
  const rows = await dbOf(env).many(`${ENTRY_SELECT}
    WHERE e.organ = $1 AND e.archived_at IS NULL${status}
    ORDER BY e.recorded_at DESC, e.id DESC LIMIT $${asked.length}`, asked);
  const c = await dbOf(env).one(`
    SELECT COUNT(*) AS n_all,
           COUNT(*) FILTER (WHERE e.status = 'open') AS n_open,
           COUNT(*) FILTER (WHERE e.status = 'closed') AS n_closed
    FROM organ_entries e WHERE e.organ = $1 AND e.archived_at IS NULL`, [organ]);
  const counts = { all: Number(c?.n_all ?? 0), open: Number(c?.n_open ?? 0), closed: Number(c?.n_closed ?? 0) };
  return {
    entries: rows.map(entryOf),
    total: counts[filter],
    counts,
  };
}

export interface OrganHealth {
  name: string;
  archetype: Archetype;
  entries: number;
  open: number;
  /** When the oldest open entry was opened; null with none open. */
  oldestOpenAt: Date | null;
  /** When the newest entry was kept; null with none. */
  newestAt: Date | null;
}

/**
 * Each live grown organ as mind_health shows it, the organs tools/list
 * lists (readGrownOrgans), oldest grown first: its entries, how many are
 * open and when the oldest of them was opened, and when the newest was
 * kept. Archived entries are not counted.
 */
export async function readOrganHealth(env: Env): Promise<OrganHealth[]> {
  const rows = await dbOf(env).many(`
    SELECT o.name, o.archetype,
           COUNT(e.id) AS entries,
           COUNT(e.id) FILTER (WHERE e.status = 'open') AS open,
           MIN(e.recorded_at) FILTER (WHERE e.status = 'open') AS oldest_open,
           MAX(e.recorded_at) AS newest
    FROM organs o
    LEFT JOIN organ_entries e ON e.organ = o.name AND e.archived_at IS NULL
    WHERE o.origin = 'grown' AND o.retired_at IS NULL AND o.enabled
    GROUP BY o.name, o.archetype, o.grown_at
    ORDER BY o.grown_at, o.name
  `);
  const asDate = (v: unknown) => (v == null ? null : v instanceof Date ? v : new Date(String(v)));
  return (rows as Array<Record<string, unknown>>).map((r) => ({
    name: String(r.name),
    archetype: r.archetype as Archetype,
    entries: Number(r.entries),
    open: Number(r.open),
    oldestOpenAt: asDate(r.oldest_open),
    newestAt: asDate(r.newest),
  }));
}

/**
 * Words that carry no subject in a question, left out of an organ search
 * (11 Oct 2026): "the", "now" and "what" matched nearly every entry. Short on
 * purpose; the English a question is made of, not a language model.
 */
export const ORGAN_SEARCH_STOPWORDS: ReadonlySet<string> = new Set([
  "what", "whats", "who", "how", "why", "when", "where", "which", "now", "right", "the", "and", "for", "with", "about",
  "is", "are", "was", "were", "am", "be", "been", "to", "of", "in", "on", "at", "by", "from", "my", "me", "you", "your",
  "it", "its", "that", "this", "there", "did", "do", "does", "have", "has", "had", "can", "will", "not", "but",
  "i", "we", "they", "he", "she", "him", "her", "our", "their",
]);
/**
 * With 3 or more content words an organ entry has to match this many of
 * them; with 1 or 2, one is enough (a short question names its subject and
 * little else: "Percy ladder" should find an entry about either).
 */
const ORGAN_SEARCH_MIN_WORDS = 2;

/**
 * A word and its plain plural, for a whole-word match that is light about
 * number (tide, tides; box, boxes): the word with an s or es added, or with
 * a trailing s or es taken off. No stemming beyond that.
 */
export function organWordForms(w: string): string[] {
  const forms = new Set([w, `${w}s`, `${w}es`]);
  if (w.endsWith("es") && w.length - 2 >= 3) forms.add(w.slice(0, -2));
  if (w.endsWith("s") && w.length - 1 >= 3) forms.add(w.slice(0, -1));
  return [...forms];
}

/** The words of a query an organ search looks for: 3+ letters or digits, not a stopword, once each, at most 8. */
export function organSearchWords(query: string): string[] {
  const words = query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3 && !ORGAN_SEARCH_STOPWORDS.has(w));
  return [...new Set(words)].slice(0, 8);
}

/**
 * Entries of grown organs that feed search, matching the query's content
 * words (organSearchWords) as whole words (a plain plural counts,
 * organWordForms) in the body, the field values or the outcome. An entry has
 * to match at least ORGAN_SEARCH_MIN_WORDS of them when the query has three
 * or more, and one when it has one or two; the most words matched first, then
 * the newest. Organ entries have no vectors: a text match, like search's
 * fallback. A query of stopwords only finds nothing.
 *
 * Until 11 Oct 2026 this was a substring match on any of the query's words
 * of three letters or more ("now" is in "know"), one hit enough, so a
 * question about Percy brought the entries that said "what" and "right".
 */
export async function searchOrganEntries(env: Env, query: string, limit = 5): Promise<EntryRow[]> {
  const words = organSearchWords(query);
  if (!words.length) return [];
  const need = words.length <= 2 ? 1 : ORGAN_SEARCH_MIN_WORDS;
  // Words are letters and digits only, so there is nothing to escape in a LIKE.
  const likes = [...new Set(words.flatMap(organWordForms))].map((f) => `%${f}%`);
  const rows = await dbOf(env).many(`${ENTRY_SELECT}
    WHERE e.archived_at IS NULL AND o.origin = 'grown' AND COALESCE((o.feeds->>'search')::boolean, TRUE)
      AND lower(e.body || ' ' || COALESCE((SELECT string_agg(f.v, ' ') FROM jsonb_each_text(e.fields) AS f(k, v)), '')
                || ' ' || COALESCE(e.outcome, '')) LIKE ANY ($1::text[])
    ORDER BY e.recorded_at DESC LIMIT 200`, [likes]);
  const found = (rows as Array<Record<string, unknown>>).map(entryOf);
  // The SQL above only narrows (a substring); the words are matched whole here.
  const hits = (e: EntryRow) => {
    const values = Object.values(e.fields).map((v) => (typeof v === "string" ? v : JSON.stringify(v)));
    const hay = new Set(`${e.body} ${values.join(" ")} ${e.outcome ?? ""}`.toLowerCase().split(/[^\p{L}\p{N}]+/u));
    return words.filter((w) => organWordForms(w).some((f) => hay.has(f))).length;
  };
  return found.map((e) => ({ e, n: hits(e) })).filter((x) => x.n >= need)
    .sort((a, b) => b.n - a.n || b.e.recordedAt.getTime() - a.e.recordedAt.getTime())
    .slice(0, limit).map((x) => x.e);
}
