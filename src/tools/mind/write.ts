/**
 * handleMindWrite — entry point for entity/observation/relation/journal writes.
 * Parses mind_write's params and words its replies; the writing itself goes
 * through the write layer (src/memory) as the mind ('self', channel 'mcp').
 *
 * because (batch L, for a mind with the links flag): the memories a write
 * rests on, checked before anything is written and kept as links from each
 * observation or the journal written (src/memory/links.ts), with reason as
 * their reason. A relation is not a memory a link can be from.
 */

import type { Env, MCPToolDefinition } from "../../types";
import { mcpContext, type WriteContext } from "../../memory/context";
import { writeEntity as writeEntityRows } from "../../memory/entities";
import { addObservations, type ObservationFields } from "../../memory/observations";
import { writeRelation as writeRelationRow } from "../../memory/relations";
import { readHappened, HAPPENED_PRECISIONS } from "../../memory/when";
import { whenOf } from "../../memory/marks";
import { writeJournal as writeJournalRow } from "../../memory/journals";
import {
  checkViolation, checkWriteFields, emotionWords, sayWhatWasKept, ENTITY_TYPES, MIND_SOURCES, OBSERVATION_CONTEXTS,
  SALIENCES,
} from "../../memory/vocabulary";
import { becauseOf, linkBecause, Endpoint } from "../../memory/links";
import { aboutOf, linkAbout, type Memory } from "../../memory/memory-entities";
import { ABOUT_REFUSED } from "../../voice/about";
import { keptByEarlierCall } from "../../memory/receipts";
import {
  SAME_NAME_ATTACHED, READ_NO_SOURCE_REPLY, BECAUSE_NOT_A_MEMORY, HELD_COUNT_NOTE, MERGED_NAME_ATTACHED,
  observationsWord, WRITE_DECLARE_REFUSED, WRITE_UNKNOWN_TYPE, WRITE_TOLD_BY_GOES_WITH,
  WRITE_HOW_KNOWN_ONE_OF, WRITE_TOLD_NEEDS_TOLD_BY, WRITE_ENTITY_NEEDS_NAME, WRITE_VECTORIZED, WRITE_VECTORIZED_SOME,
  WRITE_ENTITY_DONE, WRITE_OBSERVATIONS_NOT_LIST, WRITE_OBSERVATION_NOT_TEXT, WRITE_IDS_NOTE,
  WRITE_OBSERVATION_NEEDS_ENTITY, WRITE_OBSERVATIONS_NEEDED, WRITE_ADDED, WRITE_NOTE_VECTORIZED,
  WRITE_NOTE_VECTORIZED_SOME, WRITE_NOTE_NO_VECTORS, WRITE_NOTE_KEPT_HOME, WRITE_ENTITY_NO_VECTOR, WRITE_SUPERSEDED, WRITE_SUPERSEDE_PROPOSED, WRITE_NEW_ENTITY_NEAR, WRITE_RELATION_NEEDS,
  WRITE_RELATION_NO_ENTITY, WRITE_RELATION_CREATED, WRITE_JOURNAL_NEEDS_ENTRY, WRITE_JOURNAL_RECORDED,
  MIND_WRITE_DESCRIPTION, MIND_WRITE_PARAMS,
} from "../../voice/memory";
import { BECAUSE_REFUSED } from "../../voice/links";
import { KEPT_HOME_NO_VECTOR } from "../../voice/common";
import { RECEIPT_ALL_ALREADY_KEPT, RECEIPT_ALREADY_KEPT } from "../../voice/receipts";
import { MIND_WRITE_HOW_KNOWN } from "../../shared/constants";
import { dbOf } from "../../db";
import { refused } from "../../shared/call-trace";

export async function handleMindWrite(
  env: Env,
  params: Record<string, unknown>,
  ctx: WriteContext = mcpContext(),
  tool = "mind_write"
): Promise<string> {
  const declared = declareHowKnown(ctx, params);
  if (typeof declared === "string") return refused(WRITE_DECLARE_REFUSED(declared));
  // The database's CHECKs, said to the mind before any statement runs
  // (memory/vocabulary.ts). A journal keeps none of these columns but emotion.
  const type = params.type as string;
  let checked: Record<string, unknown> | string = params;
  if (type === "entity" || type === "observation") {
    checked = checkWriteFields(tool, params, declared);
  } else if (type === "journal") {
    const emotion = emotionWords(tool, params.emotion);
    checked = typeof emotion === "string" ? emotion : { ...params, emotion: emotion.emotion };
  }
  if (typeof checked === "string") return refused(checked);
  // because (batch L): the memories this rests on, read and checked before
  // anything is written; linked from each observation or the journal written.
  const because = await becauseOf(env, params, tool);
  if (typeof because === "string") return refused(because);
  if (because && type !== "entity" && type !== "observation" && type !== "journal") {
    return refused(BECAUSE_REFUSED(tool, BECAUSE_NOT_A_MEMORY(String(type))));
  }
  // about (memory_entities, 0011): the things this is about, read before anything is written and kept after, from each
  // observation or the journal written. An entity write takes it for the observations it carries.
  const about = await aboutOf(env, params, tool);
  if (typeof about === "string") return refused(about);
  if (about && type !== "entity" && type !== "observation" && type !== "journal") {
    return refused(ABOUT_REFUSED(tool, BECAUSE_NOT_A_MEMORY(String(type))));
  }
  // A reading with nothing named is kept, and said back, so the gap is the
  // mind's to fill (Ghost, 2 Oct: orient could only say "no source").
  const unnamedRead = declared.knownAs === "read" && !declared.toldBy ? READ_NO_SOURCE_REPLY : "";
  const from: Endpoint[] = [];
  // Observations an earlier call of a resend had kept: the about is for them too (a because stays the first call's).
  const earlier: Endpoint[] = [];
  const aboutLines = () => linkAbout(env, declared, [...from, ...earlier] as Memory[], about);
  try {
    switch (type) {
      case "entity": return (await writeEntity(env, checked, declared, from, earlier)) + unnamedRead + await linkBecause(env, declared, from, because) + await aboutLines();
      case "observation": return (await writeObservation(env, checked, declared, from, earlier)) + unnamedRead + await linkBecause(env, declared, from, because) + await aboutLines();
      case "relation": return await writeRelation(env, checked, declared);
      case "journal": return (await writeJournal(env, checked, declared, from)) + unnamedRead + await linkBecause(env, declared, from, because) + await aboutLines();
      default: return refused(WRITE_UNKNOWN_TYPE(params.type));
    }
  } catch (e) {
    // Backstop: a CHECK the words above missed is still a refusal, not a -32603.
    const violated = checkViolation(tool, e);
    if (violated) return refused(violated);
    // Any other failure part-way through several observations says which were kept.
    sayWhatWasKept(e);
    throw e;
  }
}

/**
 * ctx with the mind's own declaration of how it knows, or why it cannot be
 * kept. Only the mind declares: a caller that is not 'self' keeps its ctx
 * whatever the params say (an HTTP write stays unknown).
 */
export function declareHowKnown(ctx: WriteContext, params: Record<string, unknown>): WriteContext | string {
  const how = params.how_known;
  const toldBy = typeof params.told_by === "string" && params.told_by.trim() ? params.told_by.trim() : null;
  if (how === undefined || how === null || how === "") {
    return toldBy ? WRITE_TOLD_BY_GOES_WITH : ctx;
  }
  if (ctx.actor !== "self") return ctx;
  if (typeof how !== "string" || !(MIND_WRITE_HOW_KNOWN as readonly string[]).includes(how)) {
    return WRITE_HOW_KNOWN_ONE_OF;
  }
  if (how === "told" && !toldBy) return WRITE_TOLD_NEEDS_TOLD_BY;
  if (toldBy && how !== "told" && how !== "read") return WRITE_TOLD_BY_GOES_WITH;
  return { ...ctx, knownAs: how as WriteContext["knownAs"], toldBy };
}

function observationFields(params: Record<string, unknown>, context: string): ObservationFields {
  return {
    salience: params.salience, emotion: params.emotion as string, weight: params.weight,
    certainty: params.certainty, source: params.source, context,
  };
}

async function writeEntity(env: Env, params: Record<string, unknown>, ctx: WriteContext, from: Endpoint[] = [], earlier: Endpoint[] = []): Promise<string> {
  const name = params.name as string;
  if (!name) return refused(WRITE_ENTITY_NEEDS_NAME);

  const entity_type = (params.entity_type as string) || "concept";
  const listed = observationList(params.observations);
  if (typeof listed === "string") return refused(listed);
  // A corrected resend of a call that stopped part-way does not write again what that call kept.
  const { todo: observations, said } = await withoutKept(env, name, listed, earlier);
  if (listed.length && !observations.length) return `${RECEIPT_ALL_ALREADY_KEPT} ${said}`;
  const context = (params.context as string) || "default";

  const { vectorizationFailures, keptHome, entityVectorFailed, observationIds, merged } = await writeEntityRows(env, ctx, {
    name, entityType: entity_type, contents: observations, fields: observationFields(params, context),
  });
  for (const id of observationIds) from.push({ table: "observations", id: String(id) });

  const vectorNote = keptHome
    ? (observations.length ? KEPT_HOME_NO_VECTOR(observations.length) : KEPT_HOME_NO_VECTOR(1, "entity"))
    : entityVectorFailed
    ? WRITE_ENTITY_NO_VECTOR
    : vectorizationFailures === 0
    ? WRITE_VECTORIZED
    : WRITE_VECTORIZED_SOME(observations.length - vectorizationFailures, observations.length);
  // A name merged away went to the entity it was merged into, and says so (review R5B-1).
  const named = merged ? `'${merged.name}'${MERGED_NAME_ATTACHED(merged)}` : `'${name}'`;
  return WRITE_ENTITY_DONE(named, observationsWord(observations.length), vectorNote, await idsNote(env, observationIds), said ? `\n${said}` : "");
}

/**
 * The observations of a write, as the list of strings they must be, or the reply that refuses them. Tolerates what
 * minds send: a JSON-encoded array in a string, and a plain string (one observation). Every element must be a
 * non-empty string, checked here, before the first write: a list with a number or an empty line in it is refused
 * whole, with nothing written, rather than failing part-way with some of it kept.
 */
function observationList(raw: unknown): string[] | string {
  let list: unknown[];
  if (raw === undefined || raw === null) {
    list = [];
  } else if (typeof raw === "string") {
    const trimmed = raw.trim();
    let parsed: unknown = [raw];
    if (trimmed.startsWith("[")) {
      // Tolerate JSON-encoded arrays AND plain strings (a single string is a one-item array).
      try { parsed = JSON.parse(trimmed); } catch { parsed = [raw]; }
    }
    list = Array.isArray(parsed) ? parsed : [raw];
  } else if (Array.isArray(raw)) {
    list = raw;
  } else {
    return WRITE_OBSERVATIONS_NOT_LIST;
  }
  const bad = list.findIndex((item) => typeof item !== "string" || !item.trim());
  if (bad >= 0) {
    return WRITE_OBSERVATION_NOT_TEXT(bad + 1);
  }
  return list as string[];
}

/**
 * The observations of this call that an earlier call of the same tool, which stopped part-way, had already kept
 * for this entity (memory/receipts.ts keptByEarlierCall), left out of what is written, and the line saying so
 * (empty when none). Nothing is left out when no receipt is in play.
 */
async function withoutKept(
  env: Env, entityName: string, observations: string[], earlierOut?: Endpoint[],
): Promise<{ todo: string[]; said: string }> {
  const earlier = await keptByEarlierCall(env, entityName, observations);
  if (!earlier.size) return { todo: observations, said: "" };
  const kept = [...new Set(observations.filter((o) => earlier.has(o)))].map((text) => ({ text, id: earlier.get(text)! }));
  // The ids that call kept are the observations this one is about too: an about on a resend reaches them (not a because: that is the first call's).
  for (const k of kept) earlierOut?.push({ table: "observations", id: String(k.id) });
  return { todo: observations.filter((o) => !earlier.has(o)), said: RECEIPT_ALREADY_KEPT(kept) };
}

/**
 * The new rows' ids, so the mind can edit, sit with or cite what it just
 * wrote without searching for it (review 2026-09-29 item 12d), and the count
 * beside them. Empty when nothing was added. A count that cannot be read
 * leaves its note out: the write has already happened.
 */
async function idsNote(env: Env, ids: number[]): Promise<string> {
  if (!ids.length) return "";
  let held = "";
  try {
    // Two counts on the archived_at index, not one pass over every row of the table: the numbers are the same.
    const row = await dbOf(env).one(`SELECT (SELECT COUNT(*) FROM observations WHERE archived_at IS NULL) AS held,
              (SELECT COUNT(*) FROM observations WHERE archived_at IS NOT NULL) AS deep`);
    held = HELD_COUNT_NOTE(ids.length, Number(row?.held ?? 0), Number(row?.deep ?? 0));
  } catch (e) {
    console.error(`mind_write: count beside the ids not read: ${e instanceof Error ? e.message : e}`);
  }
  return WRITE_IDS_NOTE(ids, held);
}

async function writeObservation(env: Env, params: Record<string, unknown>, ctx: WriteContext, from: Endpoint[] = [], earlier: Endpoint[] = []): Promise<string> {
  // Accept either 'entity_name' or 'name' — the same concept across entity/observation paths
  const entity_name = (params.entity_name || params.name) as string;
  if (!entity_name) return refused(WRITE_OBSERVATION_NEEDS_ENTITY);

  const listed = observationList(params.observations);
  if (typeof listed === "string") return refused(listed);
  if (!listed.length) return refused(WRITE_OBSERVATIONS_NEEDED);
  // A corrected resend of a call that stopped part-way does not write again what that call kept.
  const { todo: observations, said } = await withoutKept(env, entity_name, listed, earlier);
  if (!observations.length) return `${RECEIPT_ALL_ALREADY_KEPT} ${said}`;

  const context = (params.context as string) || "default";

  const { vectorizationFailures, keptHome, superseded: totalSuperseded, proposed: totalProposed, ids, nearNames, attachedTo, merged } = await addObservations(
    env, ctx, entity_name, observations, observationFields(params, context)
  );
  for (const id of ids) from.push({ table: "observations", id: String(id) });

  const vectorizedCount = observations.length - vectorizationFailures;
  let msg = WRITE_ADDED(observationsWord(observations.length), attachedTo ?? merged?.name ?? entity_name);
  if (attachedTo) msg += SAME_NAME_ATTACHED(entity_name);
  if (merged) msg += MERGED_NAME_ATTACHED(merged);
  if (vectorizationFailures === 0) {
    msg += WRITE_NOTE_VECTORIZED;
  } else if (keptHome) {
    msg += WRITE_NOTE_KEPT_HOME(vectorizationFailures);
  } else if (vectorizedCount > 0) {
    msg += WRITE_NOTE_VECTORIZED_SOME(vectorizedCount, vectorizationFailures);
  } else {
    msg += WRITE_NOTE_NO_VECTORS;
  }
  msg += await idsNote(env, ids);
  if (totalSuperseded > 0) {
    msg += WRITE_SUPERSEDED(totalSuperseded);
  }
  if (totalProposed > 0) {
    msg += WRITE_SUPERSEDE_PROPOSED(totalProposed, totalSuperseded > 0);
  }
  if (nearNames.length) {
    // Only asked, never moved (review 2026-09-29 item 12d).
    msg += WRITE_NEW_ENTITY_NEAR(totalSuperseded + totalProposed, entity_name, nearNames);
  }
  return said ? `${msg}\n${said}` : msg;
}

async function writeRelation(env: Env, params: Record<string, unknown>, ctx: WriteContext): Promise<string> {
  const from_entity = params.from_entity as string;
  const to_entity = params.to_entity as string;
  const relation_type = params.relation_type as string;

  const missing: string[] = [];
  if (!from_entity) missing.push("from_entity");
  if (!to_entity) missing.push("to_entity");
  if (!relation_type) missing.push("relation_type");
  if (missing.length) {
    return refused(WRITE_RELATION_NEEDS(missing.join(", ")));
  }

  // The date, read as `when` is read and refused before anything is written.
  const happened = await readHappened(env, {
    at: params.happened_at, until: params.happened_until, precision: params.happened_precision,
  });
  if (typeof happened === "string") return refused(happened);

  const result = await writeRelationRow(env, ctx, {
    from: from_entity, to: to_entity, type: relation_type,
    fromContext: params.from_context, toContext: params.to_context, storeIn: params.store_in,
    happenedAt: happened.at, happenedUntil: happened.until, happenedPrecision: happened.precision,
  });
  if (result.status === "missing") {
    const absent = result.absent;
    const names = absent.map((n) => `'${n}'`).join(" and ");
    return refused(WRITE_RELATION_NO_ENTITY(names, absent));
  }

  // A name merged away is the entity it went into, and the reply says so (review R5B-1).
  const when = happened.at ? whenOf(happened.at, happened.until, happened.precision, null, null) : "";
  return WRITE_RELATION_CREATED(result.from, relation_type, result.to, result.merged.map(MERGED_NAME_ATTACHED).join(""), when);
}

async function writeJournal(env: Env, params: Record<string, unknown>, ctx: WriteContext, from: Endpoint[] = []): Promise<string> {
  const entry = params.entry as string;
  if (!entry || typeof entry !== "string" || !entry.trim()) {
    return refused(WRITE_JOURNAL_NEEDS_ENTRY);
  }

  const { id, entryDate, vectorized, keptHome } = await writeJournalRow(env, ctx, {
    entry, tags: params.tags, emotion: params.emotion as string,
  });
  from.push({ table: "journals", id: String(id) });

  return WRITE_JOURNAL_RECORDED(entryDate, vectorized, keptHome === true);
}

export const MIND_WRITE_TOOL: MCPToolDefinition = {
  name: "mind_write",
  description: MIND_WRITE_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      type: { type: "string", enum: ["entity", "observation", "relation", "journal"] },
      name: { type: "string", description: MIND_WRITE_PARAMS.name },
      entity_type: { type: "string", enum: [...ENTITY_TYPES], description: MIND_WRITE_PARAMS.entity_type },
      entity_name: { type: "string", description: MIND_WRITE_PARAMS.entity_name },
      observations: { type: "array", items: { type: "string" }, description: MIND_WRITE_PARAMS.observations },
      context: { type: "string", enum: [...OBSERVATION_CONTEXTS] },
      salience: { type: "string", enum: [...SALIENCES] },
      emotion: { type: "string" },
      weight: { type: "string", enum: ["light", "medium", "heavy"], description: MIND_WRITE_PARAMS.weight },
      certainty: { type: "string", enum: ["tentative", "believed", "known"], description: MIND_WRITE_PARAMS.certainty },
      source: { type: "string", enum: [...MIND_SOURCES], description: MIND_WRITE_PARAMS.source },
      from_entity: { type: "string", description: MIND_WRITE_PARAMS.from_entity },
      to_entity: { type: "string", description: MIND_WRITE_PARAMS.to_entity },
      relation_type: { type: "string", description: MIND_WRITE_PARAMS.relation_type },
      happened_at: { type: "string", description: MIND_WRITE_PARAMS.happened_at },
      happened_until: { type: "string", description: MIND_WRITE_PARAMS.happened_until },
      happened_precision: { type: "string", enum: [...HAPPENED_PRECISIONS], description: MIND_WRITE_PARAMS.happened_precision },
      entry: { type: "string", description: MIND_WRITE_PARAMS.entry },
      tags: { type: "array", items: { type: "string" } },
      how_known: { type: "string", enum: ["lived", "told", "read", "inferred", "unknown"], description: MIND_WRITE_PARAMS.how_known },
      told_by: { type: "string", description: MIND_WRITE_PARAMS.told_by }
    },
    required: ["type"]
  }
};
