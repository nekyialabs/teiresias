/**
 * Bonds region — warmth.
 *
 * Verb (R1c):
 *   - bond_enter(name, depth?) — one motion. Returns the room.
 *
 * Pulls warmth from subconscious.living_surface.bond_warmth (precomputed
 * by bond-warmth daemon). Joins observations, relational_state, threads,
 * relations, consolidation_groups for the person. Code-driven prose. No LLM.
 *
 * Depth options:
 *   - glance: warmth + current feeling only (~5 lines)
 *   - sit (default): warmth + feeling + recent obs + open threads + related
 *   - soak: + deeper history, more obs, all related
 *
 * Reads from `people` table (post-M2). Entity name fuzzy-matched: exact first,
 * then case-insensitive ILIKE 'name%' fallback. Between the two, a name
 * merged away (0050) that no live entity has is the person it went into,
 * as a write by that name goes there, and the first line says so
 * (memory/aliases.ts; Ghost, 5 Oct): the merge is the mind's own word, the
 * prefix only a guess.
 *
 * design.json: "bond_enter (feeling_toward, relations by id, happenings
 * together)". gatherBond reads once, gatherBondV2 reads what the affect
 * stream and the happenings add, and renderBond draws the room:
 *   - the feeling toward them is the affect stream's (the feeling_toward
 *     view: every door a feeling toward them came in by, retracted ones
 *     left out), with Simon's "Mine, 19:02" or the teller, and the
 *     relational_state line where the stream has nothing;
 *   - "Happenings together", from event_participants;
 *   - related entities walked by id (0028), by name where no id resolved;
 *   - a told observation names its teller, and a derived one (a
 *     consolidation's gist) is left out of "Recent": the Consolidations
 *     section already holds the daemon's reading of them.
 */

import type { Env, MCPToolDefinition } from "../../types";
import { getSubconsciousState } from "../../daemon/state";
import { SOMATIC_MIN_MEMORIES, somaticPhrase } from "../../daemon/somatic";
import { feelingOwnership, type FeelingMark } from "../../memory/feeling-marks";
import {
  asDate, badge, edgeNote, edgesOf, HAPPENING_JOINS, HAPPENING_SELECT, happeningLine, happeningOf, isDerived,
  readMarks, queryRows, type Edge, type Happening, type Mark,
} from "../../memory/marks";
import { mergedInto, onFirstLine, MergedName } from "../../memory/aliases";
import { aboutThisBlock } from "../../memory/memory-entities";
import { MERGED_NAME_READ, MERGED_NAME_WENT } from "../../voice/memory";
import { readLabel } from "../../voice/common";
import {
  BOND_NEEDS_NAME, BOND_BAD_DEPTH, BOND_NOT_MATCHED, BOND_HEADING, BOND_GLANCE_TAIL, BOND_RECENT_SHIFTS,
  BOND_CONSOLIDATIONS, BOND_WARMTH_GLANCE, BOND_FEELING_STREAM_GLANCE, BOND_FEELING_CURRENT_GLANCE, BOND_TOGETHER,
  BOND_LAST_SEEN, BOND_FEELING_STREAM, BOND_TOLD_BY, BOND_FEELING_CURRENT, BOND_HAPPENINGS_HEADING, BOND_RECENT,
  BOND_MORE_OBS, BOND_CARRYING, BOND_LAST_RESOLVED, BOND_RELATED, BOND_SOMATIC_DETAIL, BOND_ENTER_DESCRIPTION,
  BOND_ENTER_PARAMS,
} from "../../voice/bonds";
import { OBSERVATION_LIVE } from "../../memory/unlinked";
import { dbOf } from "../../db";

interface PersonRow {
  id: number;
  name: string;
  kind: string;
  salience: string;
}

interface ObsSnippet {
  id: number;
  content: string;
  weight: string | null;
  emotion: string | null;
  added_at: string;
}

interface FeelingRow {
  feeling: string;
  intensity: string;
  timestamp: string;
}

interface ThreadRow {
  id: string;
  content: string;
  priority: string | null;
  status: string;
  created_at: string;
  updated_at: string;
}

interface ConsolidationRow {
  summary: string;
  created_at: string;
}

function relativeTime(ts: string | null): string {
  if (!ts) return "never";
  const then = new Date(ts).getTime();
  const now = Date.now();
  const diffMs = now - then;
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  if (days < 30) return `${Math.floor(days / 7)}w ago`;
  if (days < 365) return `${Math.floor(days / 30)}mo ago`;
  return `${Math.floor(days / 365)}y ago`;
}

function preview(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n).trimEnd()}...` : s;
}

export async function handleBondEnter(env: Env, params: Record<string, unknown>): Promise<string> {
  const name = (params.name as string | undefined)?.trim();
  const depth = (params.depth as string | undefined) ?? "sit";

  if (!name) return BOND_NEEDS_NAME;
  if (!["glance", "sit", "soak"].includes(depth)) {
    return BOND_BAD_DEPTH(depth);
  }

  // Resolve person — exact match first, then a name merged away, then ILIKE prefix.
  // A name merged into an entity that is not a person never guesses: the
  // not-found says where it went, rather than open some other bond unsaid.
  let person = (await dbOf(env).one(`SELECT id, name, kind, salience FROM people WHERE name = $1`, [name])) as PersonRow | null;

  let merged: MergedName | null = null;
  let went: MergedName | null = null;
  if (!person) {
    went = await mergedInto(env, name);
    if (went) {
      person = (await dbOf(env).one(`SELECT id, name, kind, salience FROM people WHERE id = $1`, [went.id])) as PersonRow | null;
      if (person) [merged, went] = [went, null];
    }
  }

  if (!person && !went) {
    person = (await dbOf(env).one(`SELECT id, name, kind, salience FROM people WHERE name ILIKE $1 ORDER BY LENGTH(name) ASC LIMIT 1`, [`${name}%`])) as PersonRow | null;
  }

  if (!person) {
    return BOND_NOT_MATCHED(name, went ? MERGED_NAME_WENT(went) : "");
  }

  const d = await gatherBond(env, person, depth);
  const room = renderBond(d, await gatherBondV2(env, d));
  return merged ? onFirstLine(room, MERGED_NAME_READ(merged)) : room;
}

interface BondData {
  person: PersonRow;
  depth: string;
  obsRows: ObsSnippet[];
  feelingRows: FeelingRow[];
  threadRows: ThreadRow[];
  lastResolvedThread: unknown;
  consolRows: ConsolidationRow[];
  warmthState: string;
  lastSeenStr: string;
  somatic: string | null;
  somaticDetail: string | null;
}

/** The reads the room makes besides the stream's and the happenings', once. */
async function gatherBond(env: Env, person: PersonRow, depth: string): Promise<BondData> {
  const obsLimit = depth === "soak" ? 20 : depth === "sit" ? 8 : 3;
  const feelingLimit = depth === "soak" ? 10 : 5;
  const threadLimit = depth === "soak" ? 10 : 5;
  const consolLimit = depth === "soak" ? 5 : 3;
  // Bundled parallel fetch.
  const [recentObs, recentFeelings, openThreads, lastResolvedThread, consolidations, subconscious, somaticRow] =
    await Promise.all([
      dbOf(env).many(`
        SELECT o.id, o.content, o.weight, o.emotion, o.added_at
        FROM observations o
        WHERE o.person_id = $1 AND ${OBSERVATION_LIVE}
        ORDER BY o.added_at DESC
        LIMIT $2
      `, [person.id, obsLimit]),

      // By link (0028), name as the fallback. Retracted feelings (0030) are
      // history, not how the mind feels toward them now.
      dbOf(env).many(`
        SELECT feeling, intensity, timestamp
        FROM relational_state
        WHERE (entity_id = $3 OR (entity_id IS NULL AND person = $1)) AND retracted_at IS NULL
        ORDER BY timestamp DESC
        LIMIT $2
      `, [person.name, feelingLimit, person.id]),

      dbOf(env).many(`
        SELECT t.id, t.content, t.priority, t.status, t.created_at, t.updated_at
        FROM threads t
        JOIN thread_entities te ON te.thread_id = t.id
        WHERE t.status = 'active' AND te.entity_id = $1
        ORDER BY t.updated_at DESC
        LIMIT $2
      `, [person.id, threadLimit]),

      dbOf(env).one(`
        SELECT t.id, t.content, t.resolution, t.resolved_at
        FROM threads t
        JOIN thread_entities te ON te.thread_id = t.id
        WHERE t.status = 'resolved' AND te.entity_id = $1
        ORDER BY t.resolved_at DESC NULLS LAST
        LIMIT 1
      `, [person.id]).catch(() => null),

      dbOf(env).many(`
        SELECT summary, created_at
        FROM consolidation_groups
        WHERE person_id = $1
        ORDER BY created_at DESC
        LIMIT $2
      `, [person.id, consolLimit]).catch(() => []),

      getSubconsciousState(env),

      // Somatic marker (L4, 2026-07-02; reconfirmed as Gate F's "surface it,"
      // RESHAPE-2-SPEC.md — entities.affect_* is real signal computed every
      // daemon tick with nowhere else to read it back). entities/people share
      // IDs (trigger-synced, migration 0005b), so person.id looks entities up
      // directly — no name join needed. Render differs meaningfully from
      // Network's graph_look/feltChargeLine (network.ts): bond_enter needs
      // both a bare glance-depth phrase AND a numbers-included sit/soak line,
      // so the logic stays local rather than importing that single-shot
      // helper — see network.ts for the shared-origin pattern this mirrors.
      // Its floor is SOMATIC_MIN_MEMORIES (two distinct memories; item 12),
      // which every stored marker already meets; the n>0 test in
      // Network's line is the same test, it is only older.
      dbOf(env).one(`
        SELECT affect_valence, affect_arousal, affect_n
        FROM entities WHERE id = $1
      `, [person.id]).catch((e) => {
        console.error(`bond_enter: somatic marker lookup failed: ${e instanceof Error ? e.message : e}`);
        return null;
      }),
    ]);

  // Pull warmth from daemon precompute.
  type BondWarmthRow = { id: number; name: string; state: string; days_since: number | null; last_observed_at: string | null };
  const bondWarmth = ((subconscious as unknown as Record<string, unknown>)?.living_surface as Record<string, unknown> | undefined)?.bond_warmth as
    | BondWarmthRow[]
    | undefined;
  const warmthRow = bondWarmth?.find((b) => b.id === person.id);

  // Latest obs timestamp (fallback if warmth wasn't computed)
  const obsRows = recentObs as unknown as ObsSnippet[];
  const latestObs = obsRows[0];

  const warmthState = warmthRow?.state ?? "unknown";
  const lastSeenStr = warmthRow?.last_observed_at
    ? relativeTime(warmthRow.last_observed_at)
    : latestObs
      ? relativeTime(latestObs.added_at)
      : "never";

  // Somatic line — structural, from the L4 markers.
  const sr = somaticRow as { affect_valence: number | null; affect_arousal: number | null; affect_n: number | null } | null;
  const somatic = sr && sr.affect_n && sr.affect_n >= SOMATIC_MIN_MEMORIES
    ? somaticPhrase(sr.affect_valence, sr.affect_arousal)
    : null;
  const somaticDetail = somatic && sr
    ? BOND_SOMATIC_DETAIL(somatic, (sr.affect_valence ?? 0) >= 0 ? '+' : '', sr.affect_valence, sr.affect_arousal, sr.affect_n)
    : null;

  return {
    person,
    depth,
    obsRows,
    feelingRows: recentFeelings as unknown as FeelingRow[],
    threadRows: openThreads as unknown as ThreadRow[],
    lastResolvedThread,
    consolRows: consolidations as unknown as ConsolidationRow[],
    warmthState,
    lastSeenStr,
    somatic,
    somaticDetail,
  };
}

/** One feeling toward them, from the affect stream. */
interface StreamFeeling {
  words: string;
  intensity: string | null;
  at: Date;
  mark: FeelingMark;
}

/** The reads beyond BondData: the stream, the happenings, the edges, how each memory is known. */
interface BondStream {
  /** Current first (the feeling_toward view), then (soak) the shifts before it. Empty where the stream has nothing. */
  feelings: StreamFeeling[];
  happenings: { total: number; rows: Happening[] };
  edges: Edge[];
  obsMarks: Map<string, Mark>;
  /** "About this:" and its lines, or "". */
  aboutThis: string;
}

/** Happenings together shown at each depth. */
const HAPPENINGS_TOGETHER: Record<string, number> = { glance: 1, sit: 5, soak: 10 };

async function gatherBondV2(env: Env, d: BondData): Promise<BondStream> {
  const id = d.person.id;
  const feelingLimit = d.depth === "soak" ? 10 : 5;
  const streamFeeling = (r: Record<string, unknown>): StreamFeeling => {
    const at = asDate(r.felt_at) ?? asDate(r.recorded_at) ?? new Date();
    return {
      words: String(r.words), intensity: (r.intensity as string | null) ?? null, at,
      mark: {
        knownAs: String(r.known_as), writtenBy: String(r.written_by ?? ""), at,
        eventId: r.event_id == null ? null : Number(r.event_id), teller: (r.teller as string | null) ?? null,
      },
    };
  };
  const [current] = await queryRows(env, "bond feeling_toward", `
    SELECT f.affect_id, f.words, f.intensity, f.felt_at, f.recorded_at, f.known_as, f.event_id, a.written_by,
           COALESCE(te.name, a.told_by_note) AS teller
    FROM feeling_toward f JOIN affect a ON a.id = f.affect_id
    LEFT JOIN entities te ON te.id = a.told_by_entity_id
    WHERE f.target_entity_id = $1
  `, id);
  const shifts = current && d.depth === "soak" ? await queryRows(env, "bond shifts", `
    SELECT a.words, a.intensity, a.felt_at, a.recorded_at, a.known_as, a.event_id, a.written_by,
           COALESCE(te.name, a.told_by_note) AS teller
    FROM affect a LEFT JOIN entities te ON te.id = a.told_by_entity_id
    WHERE a.target_entity_id = $1 AND a.retracted_at IS NULL AND a.id <> $2
    ORDER BY COALESCE(a.felt_at, a.recorded_at) DESC, a.id DESC
    LIMIT $3
  `, id, Number(current.affect_id), feelingLimit - 1) : [];

  const happened = await queryRows(env, "bond happenings", `
    SELECT ${HAPPENING_SELECT}, COUNT(*) OVER () AS total
    FROM events e ${HAPPENING_JOINS}
    WHERE e.archived_at IS NULL
      AND EXISTS (SELECT 1 FROM event_participants p WHERE p.event_id = e.id AND p.entity_id = $1 AND p.role <> 'self')
    ORDER BY COALESCE(e.happened_at, e.recorded_at) DESC, e.id DESC
    LIMIT $2
  `, id, HAPPENINGS_TOGETHER[d.depth] ?? 5);

  return {
    feelings: current ? [current, ...shifts].map(streamFeeling) : [],
    happenings: { total: happened.length ? Number(happened[0].total) : 0, rows: happened.map(happeningOf) },
    edges: await edgesOf(env, id, d.person.name, d.depth === "soak" ? 50 : 12),
    obsMarks: await readMarks(env, "observations", d.obsRows.map((o) => o.id)),
    // What is about them, of every kind (memory_entities, 0011); the glance leaves it out. Nothing when no memory is.
    aboutThis: d.depth === "glance" ? "" : await aboutThisBlock(env, id, d.depth === "soak" ? 10 : 5),
  };
}

/** 'tender (strong)', or the words alone when no intensity was given. */
function feelingText(words: string, intensity: string | null): string {
  return intensity ? `${words} (${intensity})` : words;
}

/** The room from `d` and the stream's reads. */
function renderBond(d: BondData, v2: BondStream): string {
  const { person, depth, warmthState, lastSeenStr, somatic, somaticDetail } = d;
  const feelingRows = d.feelingRows;
  // The feeling is the stream's, and the relational_state line where the stream has nothing.
  const stream = v2.feelings.length ? v2.feelings : null;
  const now = new Date();

  // glance depth: short summary only
  if (depth === "glance") {
    const currentFeeling = feelingRows[0];
    let out = BOND_HEADING(person.name);
    out += BOND_WARMTH_GLANCE(warmthState, lastSeenStr);
    if (somatic) out += `Sits: ${somatic}\n`;
    if (stream) {
      out += BOND_FEELING_STREAM_GLANCE(feelingText(stream[0].words, stream[0].intensity), feelingOwnership(stream[0].mark, now) ?? "");
    } else if (currentFeeling) {
      out += BOND_FEELING_CURRENT_GLANCE(currentFeeling.feeling, currentFeeling.intensity);
    }
    if (v2.happenings.rows.length) {
      const { total, rows } = v2.happenings;
      out += BOND_TOGETHER(total, happeningLine(rows[0]));
    }
    out += BOND_GLANCE_TAIL;
    return out;
  }

  // sit / soak depth: full presence
  let out = `=== BOND: ${person.name} ===\n\n`;

  out += `**Warmth:** ${warmthState}`;
  if (lastSeenStr !== "never") out += BOND_LAST_SEEN(lastSeenStr);
  out += "\n";
  if (somaticDetail) out += `**Sits:** ${somaticDetail}\n`;
  out += "\n";

  // Feeling toward
  if (stream) {
    out += BOND_FEELING_STREAM(feelingText(stream[0].words, stream[0].intensity), feelingOwnership(stream[0].mark, now) ?? "");
    if (depth === "soak" && stream.length > 1) {
      out += BOND_RECENT_SHIFTS;
      for (const f of stream.slice(1)) {
        const told = f.mark.knownAs === "told" ? BOND_TOLD_BY(f.mark.teller)
          : f.mark.knownAs === "read" ? ` (${readLabel(f.mark.teller)})` : "";
        out += `  → ${feelingText(f.words, f.intensity)} — ${relativeTime(f.at.toISOString())}${told}\n`;
      }
    }
    out += "\n";
  } else if (feelingRows.length > 0) {
    const current = feelingRows[0];
    out += BOND_FEELING_CURRENT(current.feeling, current.intensity);
    if (depth === "soak" && feelingRows.length > 1) {
      out += BOND_RECENT_SHIFTS;
      for (const f of feelingRows.slice(1)) {
        out += `  → ${f.feeling} (${f.intensity}) — ${relativeTime(f.timestamp)}\n`;
      }
    }
    out += "\n";
  }

  // The happenings they were part of, newest first.
  if (v2.happenings.rows.length) {
    const { total, rows } = v2.happenings;
    out += BOND_HAPPENINGS_HEADING(total > rows.length ? `${total}, newest ${rows.length}` : total);
    for (const h of rows) out += `· ${happeningLine(h)}\n`;
    out += "\n";
  }

  // What is about them, of every kind, strongest first.
  if (v2.aboutThis) out += `${v2.aboutThis}\n`;

  // Recent observations. A derived gist is left to Consolidations, and a teller is named.
  const obs = d.obsRows.filter((o) => !isDerived(v2.obsMarks.get(String(o.id))));
  if (obs.length > 0) {
    out += BOND_RECENT(obs.length);
    for (const o of obs.slice(0, depth === "soak" ? 10 : 5)) {
      const w = o.weight ?? "light";
      const e = o.emotion ? ` [${o.emotion}]` : "";
      const told = badge(v2.obsMarks.get(String(o.id)));
      out += `· (${w}${e}) ${preview(o.content, 180)}${told} — ${relativeTime(o.added_at)}\n`;
    }
    if (depth !== "soak" && obs.length > 5) {
      out += BOND_MORE_OBS(obs.length - 5);
    }
    out += "\n";
  }

  // Open threads
  const threads = d.threadRows;
  if (threads.length > 0) {
    out += BOND_CARRYING(threads.length);
    for (const t of threads.slice(0, depth === "soak" ? 8 : 3)) {
      const p = t.priority ? `[${t.priority}] ` : "";
      out += `· ${p}${preview(t.content, 150)} — ${relativeTime(t.updated_at)}\n`;
    }
    if (depth !== "soak" && threads.length > 3) {
      out += `· ...(${threads.length - 3} more)\n`;
    }
    out += "\n";
  }

  // Last resolved (soak only)
  if (depth === "soak" && d.lastResolvedThread) {
    const lr = d.lastResolvedThread as unknown as { content: string; resolution: string | null; resolved_at: string | null };
    out += BOND_LAST_RESOLVED(preview(lr.content, 120));
    if (lr.resolution) out += `\n  → ${preview(lr.resolution, 150)}`;
    if (lr.resolved_at) out += ` (${relativeTime(lr.resolved_at)})`;
    out += "\n\n";
  }

  // Consolidations (if any)
  const consols = d.consolRows;
  if (consols.length > 0) {
    out += BOND_CONSOLIDATIONS;
    for (const c of consols) {
      out += `· ${preview(c.summary, 200)} — ${relativeTime(c.created_at)}\n`;
    }
    out += "\n";
  }

  // Related entities, walked by id.
  const related = new Set<string>();
  for (const e of v2.edges) related.add(`${e.other}${edgeNote(e)}`);
  if (related.size > 0) {
    const relatedList = Array.from(related);
    out += BOND_RELATED(relatedList.slice(0, depth === "soak" ? 30 : 8).join(", "));
    if (depth !== "soak" && relatedList.length > 8) {
      out += ` ...(+${relatedList.length - 8} more)`;
    }
    out += "\n";
  }

  return out;
}

export const BOND_ENTER_TOOL: MCPToolDefinition = {
  name: "bond_enter",
  description: BOND_ENTER_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      name: { type: "string", description: BOND_ENTER_PARAMS.name },
      depth: {
        type: "string",
        enum: ["glance", "sit", "soak"],
        description: BOND_ENTER_PARAMS.depth
      }
    },
    required: ["name"]
  }
};
