/**
 * episode_recall v2 (phase 3 step 10; design.json tool_surface:
 * "episode_recall: person, place, event_id; ordered by happened_at", and
 * "episode_recall {query}: a theme through time").
 *
 * The forms, first match wins:
 *   - event_id: one happening whole: when, where, who and how each was
 *     there, its gist, the memories, journals, feelings and changes kept
 *     with it, and its links.
 *   - person / place: the happenings with that person, or at that place,
 *     newest first by when they happened ("by at least" the recorded day
 *     where nothing says when). A name merged away (0050) is the entity it
 *     went into, and the header line says so (memory/aliases.ts).
 *   - query: a theme traced through time,
 *     by month, dated by when each memory happened, and by recorded time
 *     only where nothing says when; happenings found by their own vector
 *     are in the thread too. start_date / end_date bound it the same way.
 *   - scope 'recent' (the default): today's JSON, each observation and
 *     journal with its id and happening, a told or derived one marked, and
 *     the happenings of the window. 'observation' adds how the one row is
 *     known. 'context' and 'all' are today's.
 *
 * Badges are the part B rule (marks.ts): only told and derived rows.
 *
 * Phase 7 n5, for a mind with landing_question on: event_id ends with one
 * line for each link the mind made, or accepted in ritual_tend, that
 * touches the happening, its memories or its journals, and each gist of
 * them it accepted there; the one-observation JSON lists that observation's,
 * each under the key for what the mind did (lineage.ts LINKED_KEYS: linked
 * by it, linked by it in tend, confirmed by it, accepted by it): never a
 * link only proposed, or a shadow row. With none, or without the flag, each
 * reads as it did.
 */

import type { Env, MCPToolDefinition } from "../../types";
import { MAX_N_RESULTS, RECALL_ABOUT_MAX, RECALL_PARTS_MAX } from "../../shared/constants";
import { readMindFlag } from "../../shared/mind-settings";
import { readAboutOfMany } from "../../memory/memory-entities";
import { readStructureOfEvent } from "../../memory/link-read";
import { endpointName } from "../../voice/links";
import { handleMindRead } from "./read";
import { searchVectorsOrWords, wordsOnlyLine } from "../../shared/mind-helpers";
import { thresholdsForResult } from "../../shared/thresholds";
import { OBSERVATION_CURRENT } from "../../memory/unlinked";
import { feelingOwnership } from "../../memory/feeling-marks";
import {
  asDate, badge, happeningLine, happeningOf, HAPPENING_JOINS, HAPPENING_SELECT, markOf, markWhen, readHappenings,
  readMarks, queryRows, whenOf, Happening, Mark,
} from "../../memory/marks";
import { linkedJson, linkedLines, readLinkedOfEvent, readLinkedOfObservation, readSideOn, withLinked, withLinkedJson } from "../../memory/lineage";
import { onFirstLine, viaAlias, MergedName } from "../../memory/aliases";
import { MERGED_NAME_READ, SEARCH_TAG_ARCHIVED, SEARCH_TAG_SUPERSEDED } from "../../voice/memory";
import { oneLine } from "../../shared/text";
import { localDay, mindTimeZone } from "../../shared/time";
import { isCalendarPrecision } from "../../memory/when";
import {
  RECALL_NO_HAPPENING, RECALL_TOLD_AT_LENGTH, RECALL_CHANGED_HEADING, RECALL_NO_PERSON,
  RECALL_NONE_KEPT, RECALL_MEMORIES, RECALL_FEELINGS, RECALL_OPEN_ONE, RECALL_RANGE, RECALL_THREAD_HEADING,
  RECALL_NOTHING_ALONG, RECALL_HAPPENING_STRAND, RECALL_LAST_HOURS, RECALL_TELLER_UNKNOWN, EPISODE_RECALL_DESCRIPTION,
  EPISODE_RECALL_PARAMS, RECALL_ABOUT, RECALL_ABOUT_ITEM, RECALL_PARTS_HEADING, RECALL_PARTS_MORE, RECALL_PART_LINE, RECALL_PART_OF,
} from "../../voice/episodes";
import { ageingKey, quietFoundLine, readAgeingLens } from "../../memory/ageing";
import { dbOf, marks, param } from "../../db";

/** Happenings listed by person or place, at most. */
const RECALL_HAPPENINGS = 20;

type Row = Record<string, unknown>;

export async function recallEpisodes(
  env: Env,
  params: Record<string, unknown>,
  opts: { rendered?: string[] } = {},
): Promise<string> {
  const eventId = params.event_id == null || params.event_id === "" ? null : Number(params.event_id);
  const person = typeof params.person === "string" && params.person.trim() ? params.person.trim() : null;
  const place = typeof params.place === "string" && params.place.trim() ? params.place.trim() : null;
  const query = typeof params.query === "string" && params.query.trim() ? params.query.trim() : null;

  // Phase 7 n5: a happening whole, and one observation, end with the links
  // the mind made or accepted, and its accepted gists (lineage.ts), for a
  // mind with landing_question on; nothing more with none, or without it.
  if (eventId !== null) {
    const shown = await recallEvent(env, eventId);
    return Number.isFinite(eventId) && (await readSideOn(env))
      ? withLinked(shown, linkedLines(await readLinkedOfEvent(env, eventId)))
      : shown;
  }
  if (person || place) return recallWith(env, person, place);
  if (query) return threadBack(env, query, params, opts.rendered);

  const scope = (params.scope as string | undefined) ?? "recent";
  const hours = (params.hours as number | undefined) ?? 48;
  const legacy = async () => handleMindRead(env, {
    scope, context: params.context, observation_id: params.observation_id,
  });
  if (scope === "recent") return recallRecent(env, hours);
  if (scope === "observation") {
    const id = Number(params.observation_id);
    const shown = await recallObservation(env, await legacy(), id);
    return Number.isSafeInteger(id) && id > 0 && (await readSideOn(env))
      ? withLinkedJson(shown, linkedJson(await readLinkedOfObservation(env, id)))
      : shown;
  }
  return legacy();
}

// ============================================================================
// event_id: one happening whole
// ============================================================================

async function recallEvent(env: Env, id: number): Promise<string> {
  const [row] = await queryRows(env, "recall event", `SELECT ${HAPPENING_SELECT}, e.archived_at FROM events e ${HAPPENING_JOINS} WHERE e.id = $1`, id);
  if (!row) return RECALL_NO_HAPPENING(id);
  const h = happeningOf(row);
  const [who, facets, journals, feelings, changes, links] = [
    await queryRows(env, "recall who", `
      SELECT en.name, p.role, p.presence FROM event_participants p JOIN entities en ON en.id = p.entity_id
      WHERE p.event_id = $1 ORDER BY CASE p.role WHEN 'self' THEN 1 WHEN 'with' THEN 0 ELSE 2 END, en.name
    `, id),
    await queryRows(env, "recall facets", `
      SELECT o.id, o.content, en.name AS entity, o.known_as, o.written_by, COALESCE(te.name, o.told_by_note) AS teller,
             o.happened_at, o.happened_until, o.happened_precision, o.added_at AS recorded_at, o.event_id, o.channel
      FROM observations o JOIN entities en ON en.id = o.entity_id LEFT JOIN entities te ON te.id = o.told_by_entity_id
      WHERE o.event_id = $1 ORDER BY o.id
    `, id),
    await queryRows(env, "recall journals", `
      SELECT j.id, j.content, j.known_as, j.written_by, COALESCE(te.name, j.told_by_note) AS teller, j.created_at AS recorded_at
      FROM journals j LEFT JOIN entities te ON te.id = j.told_by_entity_id WHERE j.event_id = $1 ORDER BY j.id
    `, id),
    await queryRows(env, "recall feelings", `
      SELECT a.words, a.intensity, COALESCE(a.felt_at, a.recorded_at) AS at, a.known_as, a.written_by, a.event_id,
             en.name AS toward, COALESCE(te.name, a.told_by_note) AS teller
      FROM affect a LEFT JOIN entities en ON en.id = a.target_entity_id LEFT JOIN entities te ON te.id = a.told_by_entity_id
      WHERE a.event_id = $1 AND a.retracted_at IS NULL ORDER BY COALESCE(a.felt_at, a.recorded_at), a.id
    `, id),
    await queryRows(env, "recall changes", `
      SELECT s.kind, s.what FROM self_changes s WHERE s.event_id = $1 AND s.retracted_at IS NULL ORDER BY s.changed_at, s.id
    `, id),
    await queryRows(env, "recall links", `
      SELECT l.link, 'to' AS dir, ev.id, ev.title FROM event_links l JOIN events ev ON ev.id = l.to_event_id WHERE l.from_event_id = $1
      UNION ALL
      SELECT l.link, 'from', ev.id, ev.title FROM event_links l JOIN events ev ON ev.id = l.from_event_id WHERE l.to_event_id = $2
    `, id, id),
  ];

  let out = `=== HAPPENING #${h.id}${row.archived_at ? " (archived)" : ""} ===\n`;
  out += `${happeningLine(h)}\n`;
  if (who.length) {
    const name = (r: Row) => (r.role === "self" ? "you" : String(r.name));
    const how = (r: Row) => [r.role !== "self" && r.role !== "with" ? String(r.role).replace("_", " ") : null,
      r.presence ? String(r.presence).replace("_", " ") : null].filter(Boolean).join(", ");
    out += `Who: ${who.map((r) => `${name(r)}${how(r) ? ` (${how(r)})` : ""}`).join("; ")}\n`;
  }
  if (h.gist) out += `Gist: ${h.gist}\n`;
  // Links round 6 (links on): what it is kept as about, and its parts. Read-only, and no link is stamped as followed: this reader never did.
  const structure = (await readMindFlag(env, "links")) ? await structureOf(env, id, facets.map((f) => Number(f.id)), journals.map((j) => Number(j.id))) : null;
  if (structure?.about) out += structure.about;
  if (facets.length) {
    out += `\n**Memories (${facets.length}):**\n`;
    for (const f of facets) {
      const via = f.channel && f.known_as !== "told" ? ` (via ${f.channel})` : "";
      out += `· (${f.entity}) ${oneLine(f.content, 200)}${via}${badge(markOf(f))} [#${f.id}]\n`;
    }
  }
  if (journals.length) {
    out += RECALL_TOLD_AT_LENGTH(journals.length);
    for (const j of journals) out += `· #${j.id}${badge(markOf(j))}: ${oneLine(j.content, 240)}\n`;
  }
  if (feelings.length) {
    out += `\n**Feelings (${feelings.length}):**\n`;
    const now = new Date();
    for (const f of feelings) {
      const at = asDate(f.at) ?? now;
      const whose = feelingOwnership({
        knownAs: String(f.known_as), writtenBy: String(f.written_by ?? ""), at, eventId: null, teller: (f.teller as string | null) ?? null,
      }, now) ?? "";
      out += `· ${f.words}${f.intensity ? ` (${f.intensity})` : ""}${f.toward ? `, toward ${f.toward}` : ""}${whose}\n`;
    }
  }
  if (changes.length) {
    out += RECALL_CHANGED_HEADING;
    for (const c of changes) out += `· ${c.kind ? `${c.kind}: ` : ""}${oneLine(c.what, 200)}\n`;
  }
  if (links.length) {
    out += `\n**Linked:**\n`;
    for (const l of links) {
      out += l.dir === "to"
        ? `· ${l.link} → #${l.id} "${oneLine(l.title, 100)}"\n`
        : `· #${l.id} "${oneLine(l.title, 100)}" ${l.link} this\n`;
    }
  }
  if (structure) out += structure.parts;
  return out;
}

/**
 * Links round 6, for a mind with links on: the things the happening is kept as about (standing rows, strongest first, at most
 * RECALL_ABOUT_MAX, the rest counted) and its parts (memories kept part_of it, strongest link first, at most RECALL_PARTS_MAX, the rest
 * counted; a part listed above as one of its memories or journals is not listed twice), then the larger memory it is part of. Each is
 * "" when there is none. A failed read is logged and leaves the happening as it was.
 */
async function structureOf(env: Env, id: number, memberObs: number[], memberJournals: number[]): Promise<{ about: string; parts: string }> {
  const none = { about: "", parts: "" };
  try {
    const stands = ((await readAboutOfMany(env, [{ table: "events", id: String(id) }])).get(`events:${id}`) ?? []).filter((r) => r.status === "confirmed");
    const aboutShown = stands.slice(0, RECALL_ABOUT_MAX).map((r) => RECALL_ABOUT_ITEM(r.entity, r.weight, r.role === "mentions"));
    const about = aboutShown.length ? RECALL_ABOUT(aboutShown, stands.length - aboutShown.length) : "";
    const { parts, whole } = await readStructureOfEvent(env, id);
    const listed = new Set([...memberObs.map((n) => `observations:${n}`), ...memberJournals.map((n) => `journals:${n}`)]);
    const fresh = parts.filter((p) => !listed.has(`${p.end.table}:${p.end.id}`));
    let text = "";
    if (fresh.length) {
      text += RECALL_PARTS_HEADING(fresh.length);
      for (const p of fresh.slice(0, RECALL_PARTS_MAX)) text += RECALL_PART_LINE(endpointName(p.end), oneLine(p.words, 200));
      if (fresh.length > RECALL_PARTS_MAX) text += RECALL_PARTS_MORE(fresh.length - RECALL_PARTS_MAX);
    }
    for (const w of whole.slice(0, 2)) text += RECALL_PART_OF(endpointName(w.end), oneLine(w.words, 120));
    return { about, parts: text };
  } catch (e) {
    console.error(`[recall] what the happening is about, and its parts, were not read: ${e instanceof Error ? e.message : e}`);
    return none;
  }
}

// ============================================================================
// person / place: the happenings with them, or there
// ============================================================================

async function recallWith(env: Env, person: string | null, place: string | null): Promise<string> {
  const conditions: string[] = [];
  const values: unknown[] = [];
  const said: string[] = [];
  // Names merged away that were read as the entity they went into, said on the header line.
  const merged: MergedName[] = [];
  const header = (out: string) => (merged.length ? onFirstLine(out, merged.map(MERGED_NAME_READ).join("")) : out);
  if (person) {
    const who = await resolveEntity(env, person);
    if (!who) return RECALL_NO_PERSON(person);
    conditions.push(`EXISTS (SELECT 1 FROM event_participants p WHERE p.event_id = e.id AND p.entity_id = ${param(values, who.id)} AND p.role <> 'self')`);
    said.push(`WITH ${who.name}`);
    if (who.merged) merged.push(who.merged);
  }
  if (place) {
    const where = await resolveEntity(env, place);
    conditions.push(`(${where ? `e.place_entity_id = ${param(values, where.id)} OR ` : ""}e.place_note ILIKE ${param(values, `%${place}%`)})`);
    said.push(`AT ${where?.name ?? place}`);
    if (where?.merged) merged.push(where.merged);
  }
  const found = await queryRows(env, "recall with", `
    SELECT ${HAPPENING_SELECT},
           (SELECT COUNT(*) FROM observations o WHERE o.event_id = e.id)
             + (SELECT COUNT(*) FROM journals j WHERE j.event_id = e.id) AS memories,
           (SELECT COUNT(*) FROM affect a WHERE a.event_id = e.id AND a.retracted_at IS NULL) AS feelings,
           COUNT(*) OVER () AS total
    FROM events e ${HAPPENING_JOINS}
    WHERE e.archived_at IS NULL AND ${conditions.join(" AND ")}
    ORDER BY COALESCE(e.happened_at, e.recorded_at) DESC, e.id DESC
    LIMIT ${RECALL_HAPPENINGS}
  `, ...values);
  const total = found.length ? Number(found[0].total) : 0;
  let out = `=== HAPPENINGS ${said.join(" ")} (${total > found.length ? `${total}, newest ${found.length}` : total}) ===\n`;
  if (!found.length) return header(RECALL_NONE_KEPT(out));
  for (const r of found) {
    const extra: string[] = [];
    const m = Number(r.memories ?? 0);
    const f = Number(r.feelings ?? 0);
    if (m) extra.push(RECALL_MEMORIES(m));
    if (f) extra.push(RECALL_FEELINGS(f));
    out += `- ${happeningLine(happeningOf(r), extra)}\n`;
  }
  out += RECALL_OPEN_ONE;
  return header(out);
}

/**
 * An entity by exact name, then the one a name merged away went into
 * (memory/aliases.ts, `merged`), then by case-insensitive prefix, as
 * bond_enter finds a person.
 */
async function resolveEntity(env: Env, name: string): Promise<{ id: number; name: string; merged: MergedName | null } | null> {
  const byName = async (n: string) => (await queryRows(env, "recall entity", `SELECT id, name FROM entities WHERE name = $1`, n))[0] ?? null;
  const exact = await byName(name);
  const via = exact ? null : await viaAlias(env, name, byName);
  const r = exact ?? via?.found ?? (await queryRows(env, "recall entity", `SELECT id, name FROM entities WHERE name ILIKE $1 ORDER BY LENGTH(name) LIMIT 1`, `${name}%`))[0];
  return r ? { id: Number(r.id), name: String(r.name), merged: !exact && via?.found ? via.merged : null } : null;
}

// ============================================================================
// query: a theme through time
// ============================================================================

interface Strand {
  at: Date;
  /** Its day: a date kept as one is that date; a moment's is the mind's day (round 2, fix 17; reads L1), never the UTC day. */
  day: string;
  when: string;
  line: string;
  /** The memory, as ageing names it ("observations:7"). */
  key: string;
}

/**
 * `rendered`, when given, gets the key of each memory the text shows
 * (ageing, n6: episode_recall names a quiet belief among them); the text is
 * the same with it or without.
 */
async function threadBack(env: Env, query: string, params: Record<string, unknown>, rendered?: string[]): Promise<string> {
  // At least one (round 2, fix 18; reads L2), as mind_search.
  const nResults = Math.min(Math.max(1, Math.floor(Number(params.n_results)) || 50), MAX_N_RESULTS);
  const start = typeof params.start_date === "string" && params.start_date ? params.start_date : null;
  const end = typeof params.end_date === "string" && params.end_date ? params.end_date : null;
  // With the embedder down, matched by their words, and the first line says so.
  const found = await searchVectorsOrWords(env, query, nResults * 2, { sourceTypes: ["observation", "journal", "event"] });
  // The nearest first, and only those close enough to be on the theme (the carried floor; words alone have no score
  // to hold to one). Round 2, reads H2: until then every match was sorted by date and the newest n kept, so a theme
  // through time threw its oldest half away, and with nothing near, the newest unrelated memories filled the thread.
  const floor = found.wordsOnly ? null : thresholdsForResult(found).carriedMinScore;
  const matches = (found.matches || []).filter((m) => floor === null || m.score >= floor);

  const idOf = (id: string) => Number(id.split("-").pop());
  const obsIds = matches.filter((m) => m.id.startsWith("obs-")).map((m) => idOf(m.id));
  const journalIds = matches.filter((m) => m.id.startsWith("journal-")).map((m) => idOf(m.id));
  const eventIds = matches.filter((m) => m.id.startsWith("event-")).map((m) => idOf(m.id));
  const [obsMarks, journalMarks, happenings, obsRows, journalRows] = [
    await readMarks(env, "observations", obsIds),
    await readMarks(env, "journals", journalIds),
    await readHappenings(env, eventIds),
    // The memory as it now reads (round 2, reads M4), and whether it is replaced or in the deep (conflict 2).
    await rowsById(env, "recall theme memories", `SELECT o.id, o.content, e.name AS entity, o.archived_at,
       NOT (${OBSERVATION_CURRENT}) AS replaced
       FROM observations o LEFT JOIN entities e ON e.id = o.entity_id WHERE o.id`, obsIds),
    await rowsById(env, "recall theme journals", `SELECT j.id, j.content FROM journals j WHERE j.id`, journalIds),
  ];

  const strands: Strand[] = [];
  const tz = mindTimeZone(env);
  const dayOf = (at: Date, precision: string | null, given: string | null): string =>
    localDay(at, given ?? (isCalendarPrecision(precision) ? "UTC" : tz));
  const inRange = (day: string) => (!start || day >= start.slice(0, 10)) && (!end || day <= end.slice(0, 10));
  const add = (mark: Mark | undefined, text: string, key: string) => {
    const at = mark?.happenedAt ?? mark?.recordedAt;
    if (!at) return;
    const day = mark?.happenedAt ? dayOf(at, mark.precision ?? "day", null) : dayOf(at, null, null);
    if (!inRange(day)) return;
    strands.push({ at, day, when: markWhen(mark), line: text, key });
  };
  for (const m of matches) {
    if (strands.length >= nResults) break;
    const id = idOf(m.id);
    if (m.id.startsWith("obs-")) {
      const row = obsRows.get(id);
      if (!row) continue;
      const mark = obsMarks.get(String(id));
      const tags = `${row.replaced ? SEARCH_TAG_SUPERSEDED : ""}${row.archived_at != null ? SEARCH_TAG_ARCHIVED : ""}`;
      add(mark, `(${row.entity ?? "?"}) ${oneLine(String(row.content ?? ""), 200)}${tags}${badge(mark)} [#${id}]`, `observations:${id}`);
    } else if (m.id.startsWith("journal-")) {
      const row = journalRows.get(id);
      if (!row) continue;
      const mark = journalMarks.get(String(id));
      add(mark, `journal #${id}: ${oneLine(String(row.content ?? ""), 200)}${badge(mark)}`, `journals:${id}`);
    } else if (m.id.startsWith("event-")) {
      const h = happenings.get(id);
      if (!h) continue;
      const at = h.at ?? h.recordedAt;
      if (!at) continue;
      const day = h.at ? dayOf(h.at, h.precision, h.tz) : dayOf(at, null, null);
      if (!inRange(day)) continue;
      strands.push({ at, day, when: whenOf(h.at, h.until, h.precision, h.tz, h.recordedAt), line: happeningStrand(h), key: `events:${id}` });
    }
  }
  // The n nearest, then told in the order they happened.
  strands.sort((a, b) => a.at.getTime() - b.at.getTime());
  const shown = strands;
  rendered?.push(...shown.map((s) => s.key));


  const range = start || end ? RECALL_RANGE(start, end) : "";
  let out = RECALL_THREAD_HEADING(found.wordsOnly ? `${wordsOnlyLine(found)}\n\n` : "", oneLine(query, 80), range, shown.length);
  if (!shown.length) return RECALL_NOTHING_ALONG(out);
  let month = "";
  for (const s of shown) {
    const m = s.day.slice(0, 7);
    if (m !== month) {
      out += `\n**${m}**\n`;
      month = m;
    }
    out += `· ${s.when} · ${s.line}\n`;
  }
  return out;
}

/** Rows of one table by id (`sql` ends at "WHERE <alias>.id"), keyed by id. */
async function rowsById(env: Env, where: string, sql: string, ids: number[]): Promise<Map<number, Record<string, unknown>>> {
  const out = new Map<number, Record<string, unknown>>();
  const unique = [...new Set(ids)].filter(Number.isFinite);
  if (!unique.length) return out;
  for (const r of await queryRows(env, where, `${sql} IN (${marks(unique.length)})`, ...unique)) out.set(Number(r.id), r);
  return out;
}

function happeningStrand(h: Happening): string {
  return RECALL_HAPPENING_STRAND(h.id, oneLine(h.title, 120), h.withNames, h.knownAs, h.teller);
}

// ============================================================================
// scope: recent / observation
// ============================================================================

/** Today's recent JSON, each row with its id and happening, marked where told or derived, and the window's happenings. */
async function recallRecent(env: Env, hours: number): Promise<string> {
  const cutoff = new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
  const recent = await dbOf(env).many(`SELECT o.id, e.name, e.entity_type, o.context, o.content, o.added_at, o.event_id, o.source
     FROM observations o
     JOIN entities e ON o.entity_id = e.id
     WHERE o.added_at > $1
     ORDER BY o.added_at DESC`, [cutoff]);
  const journals = await dbOf(env).many(`SELECT id, entry_date, content, tags, emotion, journal_type, created_at, event_id
     FROM journals
     WHERE created_at > $1
     ORDER BY created_at DESC`, [cutoff]);
  const obsRows = recent as Row[];
  const journalRows = journals as Row[];
  const obsMarks = await readMarks(env, "observations", obsRows.map((r) => Number(r.id)));
  const journalMarks = await readMarks(env, "journals", journalRows.map((r) => Number(r.id)));
  const happened = await queryRows(env, "recall recent happenings", `
    SELECT ${HAPPENING_SELECT} FROM events e ${HAPPENING_JOINS}
    WHERE e.archived_at IS NULL AND (e.recorded_at > $1 OR e.happened_at > $2)
    ORDER BY COALESCE(e.happened_at, e.recorded_at) DESC, e.id DESC
  `, cutoff, cutoff);

  /** 'told by Sam' / the derived words, or nothing: the part B badge, as a field. */
  const known = (mark: Mark | undefined, derivedShape: boolean) => badge(mark, derivedShape).trim().replace(/^\[|\]$/g, "") || undefined;
  const withMarks = (r: Row, mark: Mark | undefined, derivedShape: boolean) => {
    const { source: _source, ...rest } = r;
    const out: Row = { ...rest };
    if (out.event_id == null) delete out.event_id;
    else out.event_id = Number(out.event_id);
    const k = known(mark, derivedShape);
    if (k) out.known = k;
    if (mark?.happenedAt) out.happened = markWhen(mark);
    return out;
  };
  return JSON.stringify({
    query: RECALL_LAST_HOURS(hours),
    cutoff,
    happenings: happened.map((r) => happeningLine(happeningOf(r))),
    observations: obsRows.map((r) => withMarks(r, obsMarks.get(String(r.id)), r.source === "consolidated")),
    observation_count: obsRows.length,
    journals: journalRows.map((r) => withMarks(r, journalMarks.get(String(r.id)), r.journal_type === "reflection")),
    journal_count: journalRows.length,
  }, null, 2);
}

/** Today's one-observation JSON, with how it is known and when it happened. */
export async function recallObservation(env: Env, shown: string, id: number): Promise<string> {
  let parsed: Row;
  try {
    parsed = JSON.parse(shown) as Row;
  } catch {
    return shown;
  }
  if (parsed.error || !Number.isFinite(id)) return shown;
  const mark = (await readMarks(env, "observations", [id])).get(String(id));
  // unknown carries no badge (Simon: "backfill as unknown with no badge"):
  // a row not marked, or marked unknown, says nothing of how it is known.
  const provenance: Row = {};
  if (mark?.knownAs && mark.knownAs !== "unknown") provenance.how_known = mark.knownAs;
  if (mark?.knownAs === "told") provenance.told_by = mark.teller ?? RECALL_TELLER_UNKNOWN;
  if (mark?.knownAs === "read" && mark.teller) provenance.read = mark.teller;
  provenance.happened = markWhen(mark) || null;
  if (mark?.eventId != null) {
    const h = (await readHappenings(env, [mark.eventId])).get(mark.eventId);
    provenance.happening = h ? happeningLine(h) : `#${mark.eventId}`;
  }
  return JSON.stringify({ ...parsed, provenance }, null, 2);
}

export async function handleEpisodeRecall(env: Env, params: Record<string, unknown>): Promise<string> {
  const scope = (params.scope as string | undefined) ?? "recent";
  const observation_id = params.observation_id as number | undefined;
  // The memories the text lists for a query, for ageing below.
  const rendered: string[] = [];

  const out = await recallEpisodes(env, params, { rendered });
  // Ageing (n6): a thread through time, when one it shows is a quiet belief of an armed mind.
  if (rendered.length) {
    const line = quietFoundLine(await readAgeingLens(env, { weights: false }), rendered);
    return line ? `${out.trimEnd()}\n\n${line}` : out;
  }
  // Ageing (n6): one memory recalled by id, when it is a quiet belief of an armed mind.
  const id = Number(observation_id);
  if (scope !== "observation" || !Number.isSafeInteger(id) || id <= 0) return out;
  const line = quietFoundLine(await readAgeingLens(env, { weights: false }), [ageingKey("observations", id)]);
  return line ? withAgeing(out, id, line) : out;
}

/**
 * The recalled observation's JSON with the ageing line as one more key,
 * when it is that observation; otherwise as it was.
 */
function withAgeing(out: string, id: number, line: string): string {
  try {
    const parsed = JSON.parse(out) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || Number(parsed.id) !== id) return out;
    return JSON.stringify({ ...parsed, ageing: line }, null, 2);
  } catch {
    return out;
  }
}

export const EPISODE_RECALL_TOOL: MCPToolDefinition = {
  name: "episode_recall",
  description: EPISODE_RECALL_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      scope: { type: "string", enum: ["recent", "context", "observation", "all"] },
      hours: { type: "number" },
      context: { type: "string" },
      observation_id: { type: "number" },
      event_id: { type: "number", description: EPISODE_RECALL_PARAMS.event_id },
      person: { type: "string", description: EPISODE_RECALL_PARAMS.person },
      place: { type: "string", description: EPISODE_RECALL_PARAMS.place },
      query: { type: "string", description: EPISODE_RECALL_PARAMS.query },
      start_date: { type: "string", description: EPISODE_RECALL_PARAMS.start_date },
      end_date: { type: "string", description: EPISODE_RECALL_PARAMS.end_date },
      n_results: { type: "number", description: EPISODE_RECALL_PARAMS.n_results }
    },
    required: []
  }
};
