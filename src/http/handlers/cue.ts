// HTTP handler for POST /api/cue: the memory or two a Claude Code hook puts under the person's message (docs/cue.md).
// The caller is judged before it gets here, exactly as /mcp is: the mind's key or a connector's secret as a Bearer token
// picks the mind and passes (http/auth.ts authorizeMindRead); a mind's own browser session cannot write, and this is a POST.
import { jsonResponse } from "../response";
import { readCapped } from "../read-capped";
import { cueFor } from "../../shared/cue";
import { parseAsOf } from "../../shared/cue-cast";
import { CUE_JOURNALS_MODES, type CueJournalsMode } from "../../shared/cue-defaults";
import { CUE_HINT_NO_LANES, CUE_LANES_BAD, CUE_LANES_NOT_BUILT, CUE_MODE_BAD, CUE_POOL_NEEDS_STRUCTURE } from "../../voice/cue";
import type { Env } from "../../types";
import { sayToMind } from "../../mcp/surface";

/** The largest body read: a pasted page is cut to a thousand characters later, and nothing here needs more than a few kilobytes. */
const MAX_BODY_CHARS = 200_000;

/**
 * Body { message, session? }. Answers { lines, text, reason } with zero to two lines. A request that is not that shape is
 * a 400 (a mistake of the caller's, not a failure of the cue); everything else answers 200, and an error or a deadline
 * answers empty with the reason, so the hook always has something it can print or not print.
 */
export async function handleApiCue(request: Request, env: Env): Promise<Response> {
  const declared = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_CHARS) return jsonResponse({ error: "That body is too large for a cue." }, 413);
  let body: unknown;
  try {
    const text = await readCapped(request, MAX_BODY_CHARS);
    body = text === null ? undefined : JSON.parse(text);
    if (body === undefined) return jsonResponse({ error: "That body is too large for a cue." }, 413);
  } catch {
    body = null;
  }
  const given = body !== null && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  if (!given || typeof given.message !== "string") {
    return jsonResponse({ error: "Send a JSON body of the form { \"message\": \"…\", \"session\": \"…\" }." }, 400);
  }
  if (given.dry !== undefined && typeof given.dry !== "boolean") return jsonResponse({ error: "\"dry\" is true or false." }, 400);
  if (given.dry === true) return handleDry(given, env);
  const answer = await cueFor(env, { message: given.message, session: typeof given.session === "string" ? given.session : undefined });
  return jsonResponse({
    reason: answer.reason,
    // With tool_shape_only, the cue names the new tools (mcp/shape.ts): the mind is no longer listed the old ones.
    text: answer.text ? await sayToMind(env, answer.text) : answer.text,
    // A name hint's line (kind "hint") is a pointer: `row` is the thing's id and `day` the day it was last touched; `thing` names it.
    // A topic's line (kind "topic", only with the index on): `row` is its place in the index tonight; `topic` names it.
    lines: answer.lines.map((l) => ({
      id: l.vectorId, kind: l.kind, row: l.id, day: l.day, text: l.text, ...(l.thing ? { thing: l.thing } : {}), ...(l.topic ? { topic: l.topic } : {}),
    })),
  });
}

/**
 * The dry run (docs/cue.md, "Testing your own cue"): body { message, dry: true, mode?, as_of?, hub?, cue_journals?, rare_uncommon?, lowers_only?, passages?, lanes?, pool? }.
 * `mode: "hint"` shows what the name hint would print (docs/cue.md, "The name hint") and nothing else. The same caller as
 * the cue (the mind's key or connector Bearer, for that mind only), but no `cue` switch is needed: it shows a mind its own memories,
 * as mind_search does. It surfaces nothing: no session's seen set is touched and nothing is counted. as_of, hub, cue_journals, rare_uncommon, lowers_only and passages
 * are read here and nowhere else; a live cue ignores them. A mistake in them is a 400.
 * `passages` is off by the house default (CUE_PASSAGES_ON, cue-defaults.ts: a replay found they change nothing): `passages: true` reads
 * any passages that exist, to compare; `passages: false`, or leaving it out, reads none.
 */
async function handleDry(given: Record<string, unknown>, env: Env): Promise<Response> {
  let asOf: string | undefined;
  if (given.as_of !== undefined && given.as_of !== null) {
    const parsed = parseAsOf(given.as_of);
    if (!parsed) {
      return jsonResponse({ error: "\"as_of\" is an ISO 8601 date or timestamp with a real day and a year from 1 to 9999, such as \"2026-10-14\" or \"2026-10-14T09:30:00Z\"." }, 400);
    }
    asOf = parsed;
  }
  if (given.hub !== undefined && typeof given.hub !== "boolean") return jsonResponse({ error: "\"hub\" is true or false." }, 400);
  if (given.rare_uncommon !== undefined && typeof given.rare_uncommon !== "boolean") return jsonResponse({ error: "\"rare_uncommon\" is true or false." }, 400);
  if (given.lowers_only !== undefined && typeof given.lowers_only !== "boolean") return jsonResponse({ error: "\"lowers_only\" is true or false." }, 400);
  if (given.passages !== undefined && typeof given.passages !== "boolean") return jsonResponse({ error: "\"passages\" is true or false." }, 400);
  // `lanes`: "off" (or left out) is the dry run as it was; "structure" adds the structure lane's block. "lesson" and "both" are named but not built.
  let lanes: "structure" | undefined;
  if (given.lanes !== undefined && given.lanes !== null) {
    if (given.lanes === "lesson" || given.lanes === "both") return jsonResponse({ error: CUE_LANES_NOT_BUILT }, 400);
    if (given.lanes !== "off" && given.lanes !== "structure") return jsonResponse({ error: CUE_LANES_BAD }, 400);
    if (given.lanes === "structure") lanes = "structure";
  }
  // `pool: true` (with the structure lane only): the lane's whole pool, ids and how each row got there, no words.
  if (given.pool !== undefined && typeof given.pool !== "boolean") return jsonResponse({ error: "\"pool\" is true or false." }, 400);
  if (given.pool === true && lanes !== "structure") return jsonResponse({ error: CUE_POOL_NEEDS_STRUCTURE }, 400);
  // `mode: "hint"`: show what the name hint would print for this message (cue-hint.ts), and only that. "memory" is the dry run as it was.
  if (given.mode !== undefined && given.mode !== null && given.mode !== "memory" && given.mode !== "hint") return jsonResponse({ error: CUE_MODE_BAD }, 400);
  if (given.mode === "hint") {
    if (lanes || given.pool !== undefined) return jsonResponse({ error: CUE_HINT_NO_LANES }, 400);
    return handleDryHint(given.message as string, env);
  }
  let journals: CueJournalsMode | undefined;
  if (given.cue_journals !== undefined && given.cue_journals !== null) {
    if (typeof given.cue_journals !== "string" || !(CUE_JOURNALS_MODES as readonly string[]).includes(given.cue_journals)) {
      return jsonResponse({ error: `"cue_journals" is one of ${CUE_JOURNALS_MODES.join(", ")}.` }, 400);
    }
    journals = given.cue_journals as CueJournalsMode;
  }
  const answer = await cueFor(env, { message: given.message as string }, {
    dry: { ...(asOf ? { asOf } : {}) },
    ...(lanes ? { lanes } : {}),
    ...(given.pool === true ? { structurePool: true } : {}),
    cast: {
      ...(given.hub === false ? { hub: false } : {}), ...(journals ? { journals } : {}),
      ...(typeof given.rare_uncommon === "boolean" ? { rareUncommon: given.rare_uncommon } : {}),
      ...(typeof given.lowers_only === "boolean" ? { gateLowersOnly: given.lowers_only } : {}),
      ...(typeof given.passages === "boolean" ? { passages: given.passages } : {}),
    },
  });
  return dryReport(answer, asOf, journals);
}

/** The dry run of the name hint: what it would print, the things it would point at, and what it left out and why. It writes and marks nothing. */
async function handleDryHint(message: string, env: Env): Promise<Response> {
  const answer = await cueFor(env, { message }, { dry: {}, mode: "hint" });
  const h = answer.hint;
  return jsonResponse({
    dry: true,
    mode: "hint",
    reason: answer.reason,
    would_show: answer.lines.map((l) => l.vectorId),
    text: answer.text,
    things: (h?.things ?? []).map((t) => ({ id: t.id, name: t.name, type: t.type, kept: t.kept, last_touched: t.lastTouched })),
    // Only with the index on (cue_index): the topics the message points at, with the words of each it holds.
    ...(h?.topics ? { topics: h.topics.map((t) => ({ id: t.id, label: t.label, kept: t.kept, journals: t.journals, last_touched: t.lastTouched, words: t.shared })) } : {}),
    skipped: h?.skipped ?? [],
  });
}

function dryReport(answer: Awaited<ReturnType<typeof cueFor>>, asOf: string | undefined, journals: CueJournalsMode | undefined): Response {
  const d = answer.dry;
  return jsonResponse({
    dry: true,
    reason: answer.reason,
    would_show: answer.lines.map((l) => l.vectorId),
    as_of: d?.asOf ?? asOf ?? null,
    cue_journals: d?.journals ?? journals ?? null,
    // Whether a shared word had to be uncommon in English as well as rare in the memories for this call.
    rare_uncommon: d?.rareUncommon ?? null,
    // Whether the weighed cosine could only lower what the bars read for this call (false: it may also lift a candidate over a bar).
    lowers_only: d?.lowersOnly ?? null,
    hub:d?.hub ? { on: d.hub.on, median: d.hub.median, lambda: d.hub.lambda } : null,
    // When the night last computed the hubs. The hubs are as of then; as_of does not rewind them.
    hub_computed_at: d?.hub.computedAt ?? null,
    // Whether the candidates' passages were read for this call (false by default, with `passages: false`, and when the search used no vector: external_embedding off or the embedder down), and how many candidates had some that counted.
    passages: d?.passages ? { on: d.passages.on, with_passages: d.passages.withPassages } : null,
    floor: d?.floor ?? null,
    below_floor: d?.belowFloor ?? null,
    not_live: d?.notLive ?? null,
    candidates: (d?.candidates ?? []).map((c) => ({
      id: c.id, kind: c.kind, row: c.row, day: c.day, rank: c.rank, search_rank: c.searchRank, cosine: c.cosine,
      // The best passage's cosine and which passage (ordinal, offsets in the row's text), the better of the two (`score`) and which decided it.
      passage_cosine: c.passageCosine, passage: c.passage, score: c.score, decided_by: c.decidedBy,
      word_lane: c.wordLane, shared_rare: c.sharedRare, commonness: c.commonness, adjusted: c.adjusted,
      text: c.text, line: c.line, words: c.words, verdict: c.verdict, reason: c.reason,
      // The things the memory is linked to (memory_entities), strongest first. Display only: the ranking does not read it.
      about: c.about,
    })),
    // Only with `lanes: "structure"`: the structure lane's block for the same message at the same as_of (links and relations as they are now).
    ...(d?.structure ? { structure: d.structure } : {}),
  });
}
