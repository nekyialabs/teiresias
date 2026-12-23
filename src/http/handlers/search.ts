// HTTP handler for /api/search — extracted from src/index.ts.
import { jsonResponse } from "../response";
import { getSubconsciousState } from "../../daemon/state";
import { emotionMatchesMood } from "../../daemon/mood";
import { searchHybrid, wordsOnlyLine } from "../../shared/mind-helpers";
import { thresholdsForResult } from "../../shared/thresholds";
import { CARRIED_SOURCE_TYPES } from "../../shared/carried-vectors";
import { compositeScore, isDemoted, isDerivedRow, quietKeys, rowId } from "../../tools/mind/search";
import { readMarks, queryRows } from "../../memory/marks";
import type { Env } from "../../types";
import { marks } from "../../db";

export async function handleApiSearch(request: Request, env: Env): Promise<Response> {
  const query = new URL(request.url).searchParams.get("q");
  if (!query) return jsonResponse({ error: "Missing query parameter 'q'" }, 400);

  const subconscious = await getSubconsciousState(env);
  const mood = subconscious?.mood?.dominant;
  const confidence = subconscious?.mood?.confidence;
  const steering = mood && confidence !== "low" && confidence !== "insufficient" ? mood : undefined;

  // The query is embedded as written. Mood used to be appended to the text
  // ("joy" → "… (happiness, delight, celebration)"), so the same question
  // fetched different memories by mood; now it only re-orders what the plain
  // question found, the same small boost mind_search uses. Candidates come
  // from the same hybrid core as mind_search (vector + full-text, fused), so
  // an exact name is found here too; the composite (recency/importance/
  // access) stays mind_search's. Threads and spine rows are shown by
  // mind_search in their own sections, not here. Capped at the same 20 this
  // endpoint always returned: fusion can yield up to 2×topK candidates.
  // A superseded or expired observation is left out, inside the search, as mind_search leaves it out (audit, 27 Nov 2026:
  // this endpoint returned "lives in Leeds" first after it had been replaced by "lives in York").
  const fused = await searchHybrid(env, query, 20, { excludeSourceTypes: CARRIED_SOURCE_TYPES, currentObservationsOnly: true });
  const results = { matches: fused.matches.slice(0, 20) };
  // The gaps of the space the query was embedded in (item 10).
  const bars = thresholdsForResult(fused);
  const matches = results.matches || [];

  // Item 19 (25 Oct 2026): what each memory is. `score` is the row's OWN
  // composite, the one mind_search ranks it by (similarity, recency, weight,
  // access, the archived and record-first demotions), not another row's. It
  // used to be the rank-scale value (the i-th place was worth the i-th highest
  // cosine of the list), which belonged to whichever memory sat at that place.
  // The entity-named boost is mind_search's, for a query that names an entity,
  // and is not applied here. A row with no recency or weight (an entity, an
  // image) has no composite: its score is its own similarity.
  const idsOf = (prefix: string) => matches.filter((m) => m.id.startsWith(prefix)).map((m) => rowId(m.id)).filter((id): id is number => id !== null);
  const obsIds = idsOf("obs-");
  const journalIds = idsOf("journal-");
  const dreamIds = idsOf("dream-");
  type Facts = { added: string | null; weight: string | null; access: number; archivedAt: string | null; source: string | null; journalType: string | null; emotion: string | null };
  const factsOf = new Map<string, Facts>();
  let obsMarks = new Map<string, Awaited<ReturnType<typeof readMarks>> extends Map<string, infer M> ? M : never>();
  let quiet: ReadonlySet<string> = new Set();
  try {
    const [obsRows, journalRows, dreamRows] = await Promise.all([
      obsIds.length ? queryRows(env, "api search observations",
        `SELECT id, source, weight, archived_at, COALESCE(access_count, 0) AS access_count, added_at, emotion FROM observations WHERE id IN (${marks(obsIds.length)})`, ...obsIds) : [],
      journalIds.length ? queryRows(env, "api search journals",
        `SELECT id, created_at, journal_type FROM journals WHERE id IN (${marks(journalIds.length)})`, ...journalIds) : [],
      dreamIds.length ? queryRows(env, "api search dreams",
        `SELECT id, created_at FROM dreams WHERE id IN (${marks(dreamIds.length)})`, ...dreamIds) : [],
    ]);
    const at = (v: unknown) => (v == null ? null : String(v));
    for (const r of obsRows) {
      factsOf.set(`obs:${Number(r.id)}`, { added: at(r.added_at), weight: at(r.weight), access: Number(r.access_count) || 0, archivedAt: at(r.archived_at), source: at(r.source), journalType: null, emotion: at(r.emotion) });
    }
    for (const r of journalRows) factsOf.set(`journal:${Number(r.id)}`, { added: at(r.created_at), weight: null, access: 0, archivedAt: null, source: null, journalType: at(r.journal_type), emotion: null });
    for (const r of dreamRows) factsOf.set(`dream:${Number(r.id)}`, { added: at(r.created_at), weight: null, access: 0, archivedAt: null, source: null, journalType: null, emotion: null });
    obsMarks = obsIds.length ? await readMarks(env, "observations", obsIds) : obsMarks;
    if (obsRows.some((r) => r.archived_at != null)) quiet = await quietKeys(env);
  } catch (e) {
    console.error(`[api search] facts not read, every score is its own similarity: ${e instanceof Error ? e.message : e}`);
  }
  const now = Date.now();
  const composite = new Map<string, number>();
  /** The rows scored on the composite (a memory whose facts were read); the rest keep their own similarity. */
  const onScale = new Set<string>();
  for (const m of matches) {
    const id = rowId(m.id);
    const kind = m.id.startsWith("obs-") ? "obs" : m.id.startsWith("journal-") ? "journal" : m.id.startsWith("dream-") ? "dream" : null;
    const f = kind && id !== null ? factsOf.get(`${kind}:${id}`) : undefined;
    if (!kind || !f) { composite.set(m.id, m.score); continue; }
    const derived = isDerivedRow({
      kind: kind === "obs" ? "observation" : kind, source: f.source, journalType: f.journalType, mark: kind === "obs" ? obsMarks.get(String(id)) : undefined,
    });
    onScale.add(m.id);
    composite.set(m.id, compositeScore(m.score, {
      addedAt: f.added, weight: f.weight, accessCount: f.access, derived,
      archived: kind === "obs" && isDemoted(f.archivedAt, id, quiet),
    }, now, bars));
  }

  const boost = new Map<string, number>();
  if (steering) {
    for (const m of matches) {
      const id = rowId(m.id);
      const f = m.id.startsWith("obs-") && id !== null ? factsOf.get(`obs:${id}`) : undefined;
      if (f && emotionMatchesMood(f.emotion, steering)) boost.set(m.id, bars.searchMoodBoost);
    }
  }
  // The list is in the order of its `score` (each row's own composite with the mood boost, as mind_search ranks its
  // memories), ties kept in fused order; `rank` is the place, 1 first. It used to be the fused order with the boost laid
  // on "the i-th highest cosine", another row's number, so rank and score could disagree (audit, 27 Nov 2026). The
  // result's own cosine is `cosine` (null for a word match that has none).
  const scoreOf = (m: (typeof matches)[number]): number => (composite.get(m.id) ?? m.score) + (boost.get(m.id) ?? 0);
  // A row with no composite (an entity) is scored by its own similarity, on another scale: a raw cosine sat above every
  // memory of the same closeness (round 2, fix 18; reads L4). The memories come first, by their composite, as mind_search
  // lists them, and the rest after, by their own; `scale` says which a score is on.
  const onComposite = (m: (typeof matches)[number]): boolean => onScale.has(m.id);
  const ranked = matches.map((m, i) => ({ m, i }))
    .sort((a, b) => Number(onComposite(b.m)) - Number(onComposite(a.m)) || scoreOf(b.m) - scoreOf(a.m) || a.i - b.i)
    .map((x) => x.m);

  return jsonResponse({
    mood,
    query,
    // Only when the embedder was down and these are word matches alone.
    ...(fused.wordsOnly ? { note: wordsOnlyLine(fused) } : {}),
    results: ranked.map((m, i) => ({
      id: m.id,
      rank: i + 1,
      score: scoreOf(m),
      scale: onComposite(m) ? "composite" : "similarity",
      cosine: m.wordMatch ? null : m.score,
      // A word match with no similarity of its own: no cosine to give.
      ...(m.wordMatch ? { word_match: true } : {}),
      ...m.metadata
    }))
  });
}
