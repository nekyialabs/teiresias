/**
 * Episodes region — texture. What's happened.
 *
 * Verbs (R2):
 *   - episode_record    — a happening (event form, phase 3 step 6), or the
 *                         old forms: a journal or observations on an entity
 *   - episode_recall    — read recent episodes (scope: recent / context / by entity);
 *                         also a happening whole (event_id), the happenings
 *                         with a person or at a place, and a theme through
 *                         time (query), in tools/episode/recall.ts
 *
 * Wraps mind_write (journal type) and mind_read. The wrap is
 * thin — same data shape, just stable verb names that survive R3.
 *
 * Batch L, for a mind with the links flag: episode_record takes because (the
 * memories the episode cites, kept as links from the happening, or from the
 * journal or observations the old forms write) and changed.reason (why it
 * changed you, kept as the change reason). An episode that cites a memory
 * touches it, for a mind whose forgetting row names link (Simon and Ghost,
 * answer 5). Without the flag both are ignored, as they always were.
 *
 * Ageing (phase 7 n6; Simon 1, Ghost 2): episode_recall {scope:
 * 'observation', observation_id} returns a belief the mind overturned in
 * full. For an armed mind, when that one is quiet where memories come
 * unprompted, the JSON carries one more key, ageing, naming its overturn
 * (memory/ageing.ts quietFoundLine). The same for the search through time,
 * episode_recall {query} (one line after the thread), when a memory it shows
 * is quiet. Any other recall is what it was.
 */

import type { Env, MCPToolDefinition } from "../../types";
import { handleMindWrite } from "../mind/write";
import { mcpContext } from "../../memory/context";
import { SelfChangeRefused } from "../../memory/self";
import { describeEvent, EventInputError, recordEvent, type EventInput, type FacetInput } from "../../memory/events";
import { checkContext, checkViolation, emotionWords, OBSERVATION_CONTEXTS } from "../../memory/vocabulary";
import { becauseOf, linkBecause } from "../../memory/links";
import { aboutOf, describeAbout, resolveAbout, writeAbout, type AboutOutcome, type Memory } from "../../memory/memory-entities";
import { readMindFlag } from "../../shared/mind-settings";
import {
  EPISODE_REFUSED, EPISODE_RECORD_NO_LANDING, EPISODE_RECORD_NEEDS, EPISODE_RECORD_DESCRIPTION, EPISODE_RECORD_PARAMS,
} from "../../voice/episodes";
import { dbOf } from "../../db";
import { refused } from "../../shared/call-trace";

// Any of these makes the call the event form. `weight`, `emotion`, `context`,
// `tags`, `entry` and `entity_name` + `observations` belong to the old forms
// too, and join the event when one is being written.
const EVENT_PARAMS = [
  "title", "kind", "when", "tz", "where", "who", "me", "gist", "how_known", "told_by",
  "facets", "felt", "changed", "links",
];

/** MCP clients sometimes send an array or object as a JSON string. */
function structured(v: unknown): unknown {
  if (typeof v !== "string") return v;
  const s = v.trim();
  if (!s.startsWith("[") && !s.startsWith("{")) return v;
  try { return JSON.parse(s); } catch { return v; }
}

function list(v: unknown): unknown[] {
  const x = structured(v);
  if (x === undefined || x === null) return [];
  return Array.isArray(x) ? x : [x];
}

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const num = (v: unknown): number | undefined =>
  v === undefined || v === null || v === "" ? undefined : Number(v);

/** The event form's params, as src/memory/events.ts takes them. Values are checked there. */
export function eventInputFromParams(params: Record<string, unknown>): EventInput {
  const entityName = str(params.entity_name);
  const facets: FacetInput[] = list(params.facets).map((f) => {
    if (typeof f === "string") return { about: entityName ?? "", note: f };
    const o = (f ?? {}) as Record<string, unknown>;
    return {
      about: str(o.about) ?? entityName ?? "", note: str(o.note) ?? "",
      howKnown: str(o.how_known), toldBy: str(o.told_by), channel: str(o.channel),
      weight: str(o.weight), emotion: str(o.emotion),
    };
  });
  // The old observation form inside an event: each observation is a facet of it.
  if (entityName) {
    for (const note of list(params.observations)) {
      if (typeof note === "string") facets.push({ about: entityName, note });
    }
  }
  const me = structured(params.me) as Record<string, unknown> | undefined;
  const changed = structured(params.changed);
  return {
    title: str(params.title) ?? "",
    kind: str(params.kind),
    when: str(params.when),
    tz: str(params.tz),
    where: str(params.where),
    who: list(params.who).map((w) => {
      if (typeof w === "string") return { name: w };
      const o = (w ?? {}) as Record<string, unknown>;
      return { name: str(o.name) ?? "", role: str(o.role), presence: str(o.presence) };
    }),
    me: me && typeof me === "object" ? { presence: str(me.presence), channel: str(me.channel) } : undefined,
    gist: str(params.gist),
    howKnown: str(params.how_known),
    toldBy: str(params.told_by),
    facets,
    felt: list(params.felt).map((f) => {
      if (typeof f === "string") return { words: f };
      const o = (f ?? {}) as Record<string, unknown>;
      return { words: str(o.words) ?? "", intensity: str(o.intensity), toward: str(o.toward), at: str(o.at) };
    }),
    changed: changed === undefined ? undefined
      : typeof changed === "string" ? { what: changed }
      : { kind: str((changed as Record<string, unknown>).kind), what: str((changed as Record<string, unknown>).what) ?? "",
          before: str((changed as Record<string, unknown>).before),
          // Batch L: why it changed you, kept with the change (read only with the links flag).
          ...(str((changed as Record<string, unknown>).reason) !== undefined ? { reason: str((changed as Record<string, unknown>).reason) } : {}) },
    weight: str(params.weight),
    landing: num(params.landing),
    links: list(params.links).map((l) => {
      const o = (l ?? {}) as Record<string, unknown>;
      return { to: Number(o.to), link: str(o.link) ?? "" };
    }),
    entry: str(params.entry),
    tags: params.tags,
    emotion: str(params.emotion),
    context: str(params.context),
  };
}

export async function handleEpisodeRecord(env: Env, params: Record<string, unknown>): Promise<string> {
  // emotion as words, before any form writes anything (memory/vocabulary.ts).
  // context is checked only where it reaches observations.context, the
  // column with the CHECK: an event's facets here, and the observation form
  // in handleMindWrite. A journal keeps no context, and an event without
  // facets puts it only on entities.primary_context, which has no CHECK:
  // both write as they always have, whatever context says.
  const emotion0 = emotionWords("episode_record", params.emotion);
  if (typeof emotion0 === "string") return refused(emotion0);
  params = { ...params, emotion: emotion0.emotion };

  const entry = params.entry as string | undefined;
  const entity = params.entity_name as string | undefined;
  const observations = params.observations as string[] | undefined;
  const weight = (params.weight as string | undefined) ?? "medium";
  const context = (params.context as string | undefined) ?? "episodic";
  const emotion = params.emotion as string | undefined;
  const tags = params.tags as string[] | undefined;
  // A first-person verb: what the mind records here it lived (design.json
  // tool_surface defaults). mind_write itself declares nothing: 'unknown'.
  const ctx = mcpContext({ knownAs: "lived" });

  // An explicit null is absent, as the old forms have always read it.
  if (EVENT_PARAMS.some((k) => params[k] != null)) {
    const input = eventInputFromParams(params);
    if (input.facets?.length) {
      const checked = checkContext("episode_record", params.context);
      if (typeof checked === "string") return refused(checked);
      input.context = checked.context;
    }
    // Batch L, for a mind with the links flag: why it changed you
    // (changed.reason), and because, the memories this happening rests on,
    // checked before anything is written and linked from the happening.
    // Without the flag both are ignored, as they always were.
    if (input.changed?.reason !== undefined && !(await readMindFlag(env, "links"))) delete input.changed.reason;
    const because = await becauseOf(env, params, "episode_record", input.changed?.reason);
    if (typeof because === "string") return refused(because);
    // about (memory_entities, 0011): what the happening is about, beyond who was there and where; checked before anything is written.
    const about = await aboutOf(env, params, "episode_record");
    if (typeof about === "string") return refused(about);
    try {
      // One happening, one set of things: the telling journal written beside the event is about the same things, at the same weights,
      // and the rows of both are written inside recordEvent's own transaction (writeAbout takes both memories), so the event, its
      // telling and what they are about stand together or not at all. Names are resolved first (a `new` thing is made by the same
      // entity write as anywhere); an unknown name is offered in the reply, as about does everywhere.
      const resolved = about ? await resolveAbout(env, ctx, about.items, true) : null;
      let outcome: AboutOutcome | null = null;
      const recorded = await recordEvent(env, ctx, input, resolved ? async (tx, w) => {
        const mems: Memory[] = [{ table: "events", id: String(w.eventId) }, ...(w.journalId != null ? [{ table: "journals" as const, id: String(w.journalId) }] : [])];
        outcome = await writeAbout(tx, ctx, mems, resolved);
      } : undefined);
      const from = [{ table: "events" as const, id: String(recorded.eventId) }];
      return describeEvent(recorded) + await linkBecause(env, ctx, from, because) + (outcome ? describeAbout(outcome) : "");
    } catch (e) {
      if (e instanceof EventInputError || e instanceof SelfChangeRefused) return refused(EPISODE_REFUSED(e.message));
      const violated = checkViolation("episode_record", e);
      if (violated) return refused(violated);
      throw e;
    }
  }

  // The old forms may name the landing they belong to.
  if (params.landing !== undefined && params.landing !== null) {
    const landing = Number(params.landing);
    const found = Number.isInteger(landing) && landing > 0
      ? await dbOf(env).one(`SELECT id FROM landings WHERE id = $1`, [landing]).catch(() => null)
      : null;
    if (!found) return refused(EPISODE_RECORD_NO_LANDING(params.landing));
    ctx.landingId = landing;
  }

  // because (batch L) goes through with the old forms: mind_write checks it
  // before writing and links from what it wrote. Absent, nothing is added.
  const linked = {
    ...(params.because != null ? { because: params.because, reason: params.reason } : {}),
    ...(params.about != null ? { about: params.about } : {}),
  };

  if (entry && !entity && !observations) {
    // Journal-flavored episode. It keeps its emotion now (design.json
    // tool_surface); it was dropped before.
    return handleMindWrite(env, {
      type: "journal",
      entry,
      context,
      tags,
      emotion,
      ...linked,
    }, ctx, "episode_record");
  }

  if (entity && observations?.length) {
    // Observation-flavored episode
    return handleMindWrite(env, {
      type: "observation",
      entity_name: entity,
      observations,
      weight,
      context,
      emotion,
      tags,
      ...linked,
    }, ctx, "episode_record");
  }

  return refused(EPISODE_RECORD_NEEDS);
}

export const EPISODE_RECORD_TOOL: MCPToolDefinition = {
  name: "episode_record",
  description: EPISODE_RECORD_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      entry: { type: "string", description: EPISODE_RECORD_PARAMS.entry },
      entity_name: { type: "string", description: EPISODE_RECORD_PARAMS.entity_name },
      observations: { type: "array", items: { type: "string" } },
      weight: { type: "string", enum: ["light", "medium", "heavy"] },
      emotion: { type: "string" },
      context: { type: "string", enum: [...OBSERVATION_CONTEXTS] },
      tags: { type: "array", items: { type: "string" } },
      title: { type: "string", description: EPISODE_RECORD_PARAMS.title },
      kind: { type: "string", enum: ["happening", "conversation", "session", "reading", "making", "milestone"], description: EPISODE_RECORD_PARAMS.kind },
      when: { type: "string", description: EPISODE_RECORD_PARAMS.when },
      tz: { type: "string", description: EPISODE_RECORD_PARAMS.tz },
      where: { type: "string", description: EPISODE_RECORD_PARAMS.where },
      who: {
        type: "array",
        description: EPISODE_RECORD_PARAMS.who,
        items: {
          type: "object",
          properties: {
            name: { type: "string" },
            role: { type: "string", enum: ["with", "present", "spoken_of"], description: EPISODE_RECORD_PARAMS.who_item_role },
            presence: { type: "string", enum: ["in_person", "remote", "via_photo", "via_voice", "via_text"] }
          },
          required: ["name"]
        }
      },
      me: {
        type: "object",
        description: EPISODE_RECORD_PARAMS.me,
        properties: {
          presence: { type: "string", enum: ["in_person", "remote", "via_photo", "via_voice", "via_text"] },
          channel: { type: "string", enum: ["conversation", "photo", "voice", "text", "tool", "sensor", "archive"] }
        }
      },
      gist: { type: "string", description: EPISODE_RECORD_PARAMS.gist },
      how_known: { type: "string", enum: ["lived", "told", "read", "inferred", "unknown"], description: EPISODE_RECORD_PARAMS.how_known },
      told_by: { type: "string", description: EPISODE_RECORD_PARAMS.told_by },
      facets: {
        type: "array",
        description: EPISODE_RECORD_PARAMS.facets,
        items: {
          type: "object",
          properties: {
            about: { type: "string", description: EPISODE_RECORD_PARAMS.facets_item_about },
            note: { type: "string" },
            how_known: { type: "string", enum: ["lived", "told", "read", "inferred", "unknown"], description: EPISODE_RECORD_PARAMS.facets_item_how_known },
            told_by: { type: "string", description: EPISODE_RECORD_PARAMS.facets_item_told_by },
            channel: { type: "string", enum: ["conversation", "photo", "voice", "text", "tool", "sensor", "archive"], description: EPISODE_RECORD_PARAMS.facets_item_channel }
          },
          required: ["about", "note"]
        }
      },
      felt: {
        type: "array",
        description: EPISODE_RECORD_PARAMS.felt,
        items: {
          type: "object",
          properties: {
            words: { type: "string" },
            intensity: { type: "string", enum: ["whisper", "present", "strong", "overwhelming"] },
            toward: { type: "string", description: EPISODE_RECORD_PARAMS.felt_item_toward },
            at: { type: "string" }
          },
          required: ["words"]
        }
      },
      changed: {
        type: "object",
        description: EPISODE_RECORD_PARAMS.changed,
        properties: {
          kind: { type: "string", enum: ["first", "named", "chose", "learned", "noticed", "shifted", "retracted", "lost", "grew", "began"] },
          what: { type: "string" },
          before: { type: "string" }
        },
        required: ["what"]
      },
      landing: { type: "number", description: EPISODE_RECORD_PARAMS.landing },
      links: {
        type: "array",
        description: EPISODE_RECORD_PARAMS.links,
        items: {
          type: "object",
          properties: {
            to: { type: "number", description: EPISODE_RECORD_PARAMS.links_item_to },
            link: { type: "string", enum: ["led_to", "about", "recalls", "same_as"] }
          },
          required: ["to", "link"]
        }
      }
    },
    required: []
  }
};
