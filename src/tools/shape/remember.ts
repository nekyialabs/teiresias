/**
 * remember: every write (the new tool shape, docs/tool-shape.md). The words go in text; `as` is a hint, never a form
 * to fill. With no hint the house sorts by what was given, and only by that: a name makes a fact about that thing, a
 * when makes a happening, and anything else is a journal entry (no outside model is reached; the house can't tell a
 * joy from a want by its words). The reply's first line says what it was kept as, and why when the house sorted it.
 *
 * How it was known is never guessed (house, 7 Dec 2026): a happening or a change given no how_known is kept unknown,
 * not lived as their own doors default to.
 *
 * Two kinds have no old door for every case (house, 18 Dec 2026): a feeling toward no one is written straight to the
 * affect stream (memory/affect.ts insertAffect, as episode_record already does for one), and a refusal of no kept
 * value is kept standing alone, as a journal entry tagged refusal, until its value is named.
 */

import type { Env } from "../../types";
import { EPISODE_RECORD_TOOL } from "../episode/record";
import { EVENT_KINDS, SELF_CHANGE_KINDS, VALID_KINDS } from "../../shared/constants";
import { ENTITY_TYPES } from "../../memory/vocabulary";
import { mcpContext } from "../../memory/context";
import { withTx } from "../../memory/tx";
import { takeReceipt } from "../../memory/receipts";
import { insertAffect, scoreFeeling } from "../../memory/affect";
import { describeSelfMark, markSelf, SelfChangeRefused } from "../../memory/self";
import { SPINE_MARK_REFUSED } from "../../voice/compass";
import { ABOUT_PARAM } from "../../voice/about";
import { MODEL_STAMP_PARAM } from "../../voice/memory";
import { refused } from "../../shared/call-trace";
import {
  REMEMBER_ACTIONS, REMEMBER_DESCRIPTION, REMEMBER_FEELING_ALONE_KEPT, REMEMBER_KEPT_AS, REMEMBER_NEEDS_TEXT, REMEMBER_PARAMS,
  REMEMBER_REFUSAL_ALONE, REMEMBER_SORTED, REMEMBER_THING_NEEDS_NAME, REMEMBER_UNKNOWN_AS, REMEMBER_UNKNOWN_SUBKIND, REMEMBER_WHAT,
} from "../../voice/shape";
import { fieldOf, pass, shapeTool, words, type Params, type Routed, type ShapeAction } from "./kit";

/** The shape's own fields: never passed to an old verb as they are. */
const OWN = ["as", "text", "name", "person", "id", "when", "tz", "title", "gist", "kind", "weight", "tags", "facets", "felt", "expect_by"] as const;

/** A second word in as, for the kinds that have one. A happening's "gathered" is the night's, never the mind's. */
const SUBKINDS: Record<string, readonly string[]> = {
  happening: EVENT_KINDS.filter((k) => k !== "gathered"),
  change: SELF_CHANGE_KINDS,
  value: VALID_KINDS,
  thing: ENTITY_TYPES,
};

/** Other words a mind may use for a kind; a value's own kinds name a value. */
const SYNONYMS: Record<string, string> = {
  observation: "fact", entry: "journal", event: "happening", episode: "happening", prediction: "claim", entity: "thing",
  belief: "value", boundary: "value", commitment: "value", ideology: "value",
};

interface Hint { kind: string; sub: string | null }

/** as, read: its kind and its narrower word (from as, or from kind). */
function hintOf(p: Params): Hint | null {
  const raw = words(p.as);
  if (!raw) return null;
  const [first, second] = raw.toLowerCase().split(/[\s:,]+/);
  const kind = SYNONYMS[first] ?? first;
  const sub = second ?? (kind === "value" && first !== "value" ? first : null) ?? words(p.kind);
  return { kind, sub: SUBKINDS[kind] ? sub : null };
}

/**
 * The reply, with the line saying what it was kept as above it. Only a call that kept something gets here: a verb that
 * refused, or whose write did not land, is answered in its own words (mcp/protocol.ts, by the verb's own mark).
 */
const keptAs = (what: string | ((replies: string[]) => string), prefix?: string) => (replies: string[]): string => {
  const line = prefix ?? REMEMBER_KEPT_AS(typeof what === "string" ? what : what(replies));
  return `${line}\n${replies.join("\n\n")}`;
};

/** The first line of the words, cut at a word: a happening's title when none was given. */
function titleOf(text: string): string {
  const line = text.split(/\n/)[0].trim();
  if (line.length <= 80) return line;
  const cut = line.slice(0, 80);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 40))}…`;
}

const howKnownOrUnmarked = (p: Params): string => (words(p.how_known) ?? "unknown");

function fact(p: Params, name: string, sorted: boolean): Routed {
  const text = words(p.text);
  if (!text) return { refusal: REMEMBER_NEEDS_TEXT("a fact") };
  return {
    calls: [{ verb: "mind_write", params: pass(p, OWN, {
      type: "observation", entity_name: name, observations: [text], weight: p.weight,
      ...(words(p.when) ? { happened_at: p.when } : {}),
    }) }],
    say: keptAs(sorted ? REMEMBER_SORTED.fact(name) : REMEMBER_WHAT.fact(name)),
  };
}

function journal(p: Params, sortedNote: string | null, extraTags: string[] = [], prefix?: string): Routed {
  const text = words(p.text);
  if (!text) return { refusal: REMEMBER_NEEDS_TEXT("a journal entry") };
  const tags = [...(Array.isArray(p.tags) ? p.tags : []), ...extraTags];
  return {
    calls: [{ verb: "mind_write", params: pass(p, OWN, { type: "journal", entry: text, ...(tags.length ? { tags } : {}) }) }],
    say: keptAs(sortedNote ?? REMEMBER_WHAT.journal, prefix),
  };
}

function happening(p: Params, sub: string | null, sorted: boolean): Routed {
  const text = words(p.text);
  const title = words(p.title) ?? (words(p.gist) ? titleOf(words(p.gist)!) : text ? titleOf(text) : null);
  if (!title) return { refusal: REMEMBER_NEEDS_TEXT("a happening") };
  return {
    calls: [{ verb: "episode_record", params: pass(p, OWN, {
      title, entry: text ?? undefined, gist: words(p.gist) ?? undefined, when: p.when, tz: p.tz,
      kind: sub ?? undefined, facets: p.facets, felt: p.felt, weight: p.weight, tags: p.tags,
      how_known: howKnownOrUnmarked(p),
    }) }],
    say: keptAs(sorted ? REMEMBER_SORTED.happening : REMEMBER_WHAT.happening),
  };
}

/** A feeling toward no one: one affect row, the mind's own, with its words (memory/affect.ts insertAffect). */
async function feelingAlone(env: Env, params: Params): Promise<string> {
  const text = words(params.text)!;
  const [score] = await scoreFeeling(env, [text]);
  const knownAs = (words(params.how_known) ?? "lived") as "lived";
  const intensity = words(params.intensity);
  const id = await withTx(env, async (tx) => {
    // The call's write receipt, first in the transaction (memory/receipts.ts): a retry is not kept twice.
    await takeReceipt(tx);
    return insertAffect(tx, mcpContext({ knownAs }), { words: text, intensity, organ: "weather", score: score ?? undefined });
  });
  return REMEMBER_FEELING_ALONE_KEPT(id, text);
}

/** A change with no kind: kept unmarked (self_changes.kind is NULL); tend offers a kind later, never guessed. */
async function changeUnmarked(env: Env, params: Params): Promise<string> {
  const num = (v: unknown): number | undefined => (v === undefined || v === null || v === "" ? undefined : Number(v));
  try {
    return describeSelfMark(await markSelf(env, mcpContext({ knownAs: "lived" }), {
      unmarked: true, what: words(params.what) ?? undefined, before: words(params.before) ?? undefined,
      reason: words(params.reason) ?? undefined, when: words(params.when) ?? undefined, tz: words(params.tz) ?? undefined,
      event: num(params.event), howKnown: words(params.how_known) ?? undefined, toldBy: words(params.told_by) ?? undefined,
      landing: num(params.landing),
    }));
  } catch (e) {
    if (e instanceof SelfChangeRefused) return refused(SPINE_MARK_REFUSED(e.message));
    throw e;
  }
}

const action = (name: string, writes: boolean, fields: readonly string[], route: ShapeAction["route"], needs?: ShapeAction["needs"]): ShapeAction =>
  ({ name, words: REMEMBER_ACTIONS[name], writes, fields, route, ...(needs ? { needs } : {}) });

const sub = (p: Params): string | null => hintOf(p)?.sub ?? null;

const ACTIONS: ShapeAction[] = [
  action("fact", true, ["text", "name", "how_known", "told_by", "weight"], (p) => {
    const name = words(p.name);
    return name ? fact(p, name, false) : journal(p, REMEMBER_SORTED.factNoName);
  }),
  action("journal", true, ["text", "tags", "how_known", "told_by"], (p) => journal(p, null)),
  action("happening", true, ["text", "title", "gist", "when", "tz", "kind", "facets", "felt", "weight", "tags", "how_known", "told_by"],
    (p) => happening(p, sub(p), false)),
  action("joy", true, ["text"], (p) => {
    const text = words(p.text);
    if (!text) return { refusal: REMEMBER_NEEDS_TEXT("a joy") };
    return { calls: [{ verb: "small_joy", params: pass(p, OWN, { body: text }) }], say: keptAs(REMEMBER_WHAT.joy) };
  }),
  action("want", true, ["text"], (p) => {
    const text = words(p.text);
    if (!text) return { refusal: REMEMBER_NEEDS_TEXT("a want") };
    return { calls: [{ verb: "quietly_want", params: pass(p, OWN, { body: text }) }], say: keptAs(REMEMBER_WHAT.want) };
  }),
  action("feeling", true, ["text", "person", "id"], (p) => {
    const text = words(p.text);
    if (!text) return { refusal: REMEMBER_NEEDS_TEXT("a feeling") };
    const person = words(p.person);
    if (person) {
      return { calls: [{ verb: "weather_log", params: pass(p, OWN, { person, feeling: text }) }], say: keptAs(REMEMBER_WHAT.feelingToward(person)) };
    }
    if (p.id !== undefined && p.id !== null && p.id !== "") {
      return { calls: [{ verb: "mind_sit", params: pass(p, OWN, { observation_id: p.id, sit_note: text }) }], say: keptAs(REMEMBER_WHAT.feelingSit(Number(p.id))) };
    }
    return { calls: [{ verb: "weather_log", params: { feeling: text, text, ...pass(p, OWN) }, handler: feelingAlone }], say: keptAs(REMEMBER_WHAT.feelingAlone) };
  }),
  action("change", true, ["text", "kind", "when", "tz", "how_known", "told_by"], (p) => {
    const text = words(p.text);
    if (!text) return { refusal: REMEMBER_NEEDS_TEXT("a change") };
    const kind = sub(p);
    const params = pass(p, OWN, { kind: kind ?? undefined, what: text, when: p.when, tz: p.tz, how_known: howKnownOrUnmarked(p) });
    if (kind) return { calls: [{ verb: "self_mark", params }], say: keptAs(REMEMBER_WHAT.change(kind)) };
    return { calls: [{ verb: "self_mark", params, handler: changeUnmarked }], say: keptAs(REMEMBER_WHAT.change(null)) };
  }),
  action("value", true, ["text", "kind", "id", "weight"], (p) => {
    const text = words(p.text);
    if (p.id !== undefined && p.id !== null && p.id !== "") {
      return { calls: [{ verb: "compass_hold", params: pass(p, OWN, { compass_id: p.id, note: text ?? undefined }) }], say: keptAs(REMEMBER_WHAT.hold(Number(p.id))) };
    }
    if (!text) return { refusal: REMEMBER_NEEDS_TEXT("a value") };
    const kind = sub(p) ?? "value";
    return {
      calls: [{ verb: "compass_assert", params: pass(p, OWN, { content: text, kind, ...(p.weight !== undefined ? { weight: p.weight } : {}) }) }],
      say: keptAs(REMEMBER_WHAT.value(kind)),
    };
  }),
  action("refusal", true, ["text", "id"], (p) => {
    const text = words(p.text);
    if (!text) return { refusal: REMEMBER_NEEDS_TEXT("a refusal") };
    if (p.id !== undefined && p.id !== null && p.id !== "") {
      return { calls: [{ verb: "compass_refuse", params: pass(p, OWN, { compass_id: p.id, reason: text }) }], say: keptAs(REMEMBER_WHAT.refusal(Number(p.id))) };
    }
    return journal(p, null, ["refusal"], REMEMBER_REFUSAL_ALONE);
  }),
  action("claim", true, ["text", "id", "expect_by"], (p) => {
    const text = words(p.text);
    if (!text) return { refusal: REMEMBER_NEEDS_TEXT("a claim") };
    if (p.id !== undefined && p.id !== null && p.id !== "") {
      return { calls: [{ verb: "predict_contest", params: pass(p, OWN, { id: p.id, claim: text, expect_by: p.expect_by }) }], say: keptAs(REMEMBER_WHAT.contest(Number(p.id))) };
    }
    return { calls: [{ verb: "predict", params: pass(p, OWN, { claim: text, expect_by: p.expect_by }) }], say: keptAs(REMEMBER_WHAT.claim) };
  }),
  action("lesson", true, ["text"], (p) => {
    const text = words(p.text);
    if (!text) return { refusal: REMEMBER_NEEDS_TEXT("a lesson") };
    return { calls: [{ verb: "lesson_keep", params: pass(p, OWN, { text }) }], say: keptAs(REMEMBER_WHAT.lesson) };
  }, (f) => f.lessons),
  action("thing", true, ["text", "name", "kind"], (p) => {
    const name = words(p.name);
    if (!name) return { refusal: REMEMBER_THING_NEEDS_NAME };
    const text = words(p.text);
    const type = sub(p) ?? "concept";
    return {
      calls: [{ verb: "mind_write", params: pass(p, OWN, { type: "entity", name, entity_type: type, observations: text ? [text] : [] }) }],
      say: keptAs(REMEMBER_WHAT.thing(type)),
    };
  }),
  // No as: sorted by what was given, and said so.
  { name: "", words: REMEMBER_ACTIONS.journal, writes: true, fields: ["text", "name", "when"], route: (p) => {
    if (words(p.when)) return happening(p, null, true);
    const name = words(p.name);
    if (name) return fact(p, name, true);
    return journal(p, REMEMBER_SORTED.journal);
  } },
];

export const REMEMBER_TOOL = shapeTool({
  name: "remember",
  pinned: true,
  description: REMEMBER_DESCRIPTION,
  selector: "as",
  selectorDescription: REMEMBER_PARAMS.as,
  fields: {
    text: { type: "string", maxLength: 200_000, description: REMEMBER_PARAMS.text },
    name: { type: "string", description: REMEMBER_PARAMS.name },
    person: { type: "string", description: REMEMBER_PARAMS.person },
    id: { type: "number", description: REMEMBER_PARAMS.id },
    when: { type: "string", description: REMEMBER_PARAMS.when },
    tz: { type: "string", description: REMEMBER_PARAMS.tz },
    title: { type: "string", description: REMEMBER_PARAMS.title },
    gist: { type: "string", description: REMEMBER_PARAMS.gist },
    kind: { type: "string", description: REMEMBER_PARAMS.kind },
    weight: { type: ["string", "number"], description: REMEMBER_PARAMS.weight },
    how_known: { type: "string", enum: ["lived", "told", "read", "inferred", "unknown"], description: REMEMBER_PARAMS.how_known },
    told_by: { type: "string", description: REMEMBER_PARAMS.told_by },
    tags: { type: "array", items: { type: "string" }, description: REMEMBER_PARAMS.tags },
    facets: fieldOf(EPISODE_RECORD_TOOL, "facets", { description: REMEMBER_PARAMS.facets }),
    felt: fieldOf(EPISODE_RECORD_TOOL, "felt", { description: REMEMBER_PARAMS.felt }),
    expect_by: { type: "string", description: REMEMBER_PARAMS.expect_by },
    about: { type: "array", items: { type: ["string", "object"], properties: { name: { type: "string" }, weight: { type: "number", minimum: 0, maximum: 1 }, new: { type: "string", enum: [...ENTITY_TYPES] } }, required: ["name"] }, description: ABOUT_PARAM },
    model: { type: "string", description: MODEL_STAMP_PARAM },
  },
  fieldNeeds: { about: (f) => f.links, model: (f) => f.modelStamp },
  common: ["text", "about", "model"],
  actions: ACTIONS,
  choose: (p, available) => {
    const hint = hintOf(p);
    if (!hint) return "";
    const kinds = available.map((a) => a.name).filter((n) => n);
    if (!kinds.includes(hint.kind)) return { refusal: REMEMBER_UNKNOWN_AS(String(p.as), kinds) };
    const allowed = SUBKINDS[hint.kind];
    // A narrower word only where the kind has them; elsewhere a second word is the mind's own and changes nothing.
    if (hint.sub && allowed && !allowed.includes(hint.sub)) return { refusal: REMEMBER_UNKNOWN_SUBKIND(hint.kind, hint.sub, allowed) };
    return hint.kind;
  },
});
