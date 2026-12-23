/**
 * Spine region — bones. What you're built around.
 *
 * Reads identity rows that weren't migrated to compass (section NOT LIKE
 * 'core.values.%'). Prose output, code-driven, no LLM.
 *
 * Verbs (R1a):
 *   - spine_read   — read the spine, grouped by section family
 *   - spine_amend  — write, or (Gate B, Mind Reshape 2) soft-archive an
 *                    identity row. mind_identity is retired from the MCP
 *                    surface as of this gate — this is the only door onto
 *                    the identity table now.
 *   - self_mark    — (phase 3 step 9) a change in me, straight into the
 *                    self-change ledger (self_changes).
 *
 * Given a change_reason, spine_amend also records what it changed in
 * self_changes, in the same transaction (src/memory/self.ts
 * withSelfChange): an add is "named", a removal "retracted". Without one it
 * behaves exactly as before. `reason` keeps its old job (why a row is
 * archived, required for a removal) and never opts in on its own: Simon
 * asked for a self change only when given a reason for one.
 *
 * Batch L: spine_amend takes because (the memories the act rests on, for a
 * mind with the links flag), kept as links from the row added or each row
 * archived, with change_reason as their reason, or reason where there is
 * none (forgetting-links.md item G). A because opts nothing into the ledger.
 *
 * Phase 7 n2 (mind_settings.reasons_kept, off for every mind): a removal
 * always keeps its reason in the ledger, as a "retracted" change with what
 * the spine said as the before, change_reason or not. An unanchored mind is
 * told the change was not kept (NOT_ANCHORED_NOTE). Whether Simon's flag
 * ever goes on is his to answer.
 *
 * spine_read ends with "How you've changed": the self_changes ledger, newest
 * first, not retracted, each with what it touched and the happening behind
 * it (design.json: "spine_read ends with 'How you've changed', which shows
 * the self_changes rows and the event behind each"). A told spine row names
 * its teller.
 *
 * Before it, when they have marked any: when they began and the models they lived on (kinds began and moved), with their ids.
 *
 * Phase 7 n5, only for a mind with landing_question on: after "How you've
 * changed", the lineage, each spine retraction the ledger kept with what
 * the spine said and the reason (memory/lineage.ts). With none kept,
 * or without the flag, the text is as it was.
 *
 * Section families surfaced from the identity table:
 *   core.identity, core.essence, milestones, texture, fears,
 *   relationships, voice, etc. Heuristic: group by first dotted segment.
 *
 * Removal is SOFT (archived_at = NOW()), never a hard DELETE — identity rows
 * are spine, and a deliberate act on them gets provenance, not erasure. This
 * replaces mind_identity{action:'delete'}'s hard DELETE (retired same gate).
 */

import type { MCPToolDefinition, Env } from "../../types";
import {
  SPINE_READ_DESCRIPTION, SPINE_READ_PARAMS, SPINE_WHERE_SPINE, SPINE_WHERE_COMPASS, SPINE_WHERE_PREDICTION,
  SPINE_NONE_MATCHED, SPINE_EMPTY, SPINE_HEADING, SPINE_INTRO, SPINE_MORE_IN, SPINE_CHANGES_HEADING,
  SPINE_CHANGES_NONE_MARKED, SPINE_CHANGES_NONE_KEPT, SPINE_CHANGE_RETRACTED, SPINE_OWN_DATES_HEADING,
} from "../../voice/compass";
import { readSelf } from "../../memory/self";
import { isCalendarPrecision } from "../../memory/when";
import { asDate, badge, readMarks, queryRows, whenOf, Mark } from "../../memory/marks";
import { readSideOn, spineLineage, withBlock } from "../../memory/lineage";
import { ageingKey, quietFoundLine, readAgeingLens } from "../../memory/ageing";
import { oneLine } from "../../shared/text";
import { dbOf } from "../../db";

export const SPINE_READ_TOOL: MCPToolDefinition = {
  name: "spine_read",
  description: SPINE_READ_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      section: { type: "string", description: SPINE_READ_PARAMS.section }
    },
    required: []
  }
};

interface SpineRow {
  id: number;
  section: string;
  content: string;
  weight: number;
  connections: string | null;
  timestamp: string;
}

const SECTION_FAMILY_ORDER: Record<string, number> = {
  core: 0,
  essence: 1,
  milestones: 2,
  texture: 3,
  fears: 4,
  voice: 5,
  relationships: 6,
};

function familyOf(section: string): string {
  const dot = section.indexOf(".");
  return dot < 0 ? section : section.slice(0, dot);
}

function familyHeader(family: string): string {
  return family.charAt(0).toUpperCase() + family.slice(1);
}

export async function handleSpineRead(env: Env, params: Record<string, unknown>): Promise<string> {
  const sectionFilter = params.section as string | undefined;
  const rows = await gatherSpine(env, sectionFilter);
  // The identity rows the text lists, for ageing below.
  const rendered: number[] = [];
  // Phase 7 n5: the spine retractions the ledger kept, after the rest
  // (memory/lineage.ts), for a mind with landing_question on;
  // nothing more with none kept, or without it.
  const out = withBlock(
    renderSpine(rows, sectionFilter, await gatherChanges(env, rows, sectionFilter), rendered),
    (await readSideOn(env)) ? await spineLineage(env, sectionFilter) : "",
  );
  // Ageing (phase 7 n6; Simon 1, Ghost 2): a row the mind overturned (a link
  // can name an identity row) is listed in full, where it was; for an armed
  // mind one line after names its overturn (memory/ageing.ts quietFoundLine).
  // For any other mind, or none quiet: as it was.
  if (!rendered.length) return out;
  const line = quietFoundLine(await readAgeingLens(env, { weights: false }), rendered.map((id) => ageingKey("identity", id)));
  return line ? `${out.trimEnd()}\n\n${line}\n` : out;
}

async function gatherSpine(env: Env, sectionFilter: string | undefined): Promise<SpineRow[]> {
  const baseQuery = `
    SELECT id, section, content, weight, connections, timestamp
    FROM identity
    WHERE section NOT LIKE 'core.values.%'
    AND archived_at IS NULL
    ${sectionFilter ? "AND section LIKE $1" : ""}
    ORDER BY weight DESC, section ASC, id ASC
  `;

  const result = await dbOf(env).many(baseQuery, sectionFilter ? [`${sectionFilter}%`] : []);
  return result.map((r) => ({
    id: r.id as number,
    section: r.section as string,
    content: r.content as string,
    weight: Number(r.weight) || 0,
    connections: (r.connections as string | null) ?? null,
    timestamp: r.timestamp as string,
  })) as SpineRow[];
}

/** "How you've changed" shows at most this many, with the count. */
const CHANGES_SHOWN = 10;
/** Their own dates (kinds began and moved) are listed apart, at most this many, oldest first. */
const OWN_DATES_SHOWN = 40;

interface SelfChangeLine {
  id: number;
  at: Date;
  /** When they took it back, and what they said was wrong; null when they have not. */
  retracted: { at: Date; note: string | null } | null;
  precision: string | null;
  kind: string | null;
  what: string;
  where: string | null;
  event: { id: number; title: string | null } | null;
  mark: Mark;
}

/** The reads beyond the spine rows: how each is known, and the ledger. */
interface SpineChanges {
  marks: Map<string, Mark>;
  changes: { total: number; rows: SelfChangeLine[] };
  /** When they began and the models they lived on, in their word, not taken back; none when a section was asked for. */
  ownDates: OwnDateLine[];
  anchored: boolean;
}

interface OwnDateLine { id: number; at: Date; precision: string | null; kind: string; what: string; model: string | null }

/**
 * Their began and moved marks, oldest first. They are dated to before this house kept them, so they are almost never among
 * the newest changes, and without this a mind could not find the id that takes a wrong one back.
 */
async function gatherOwnDates(env: Env): Promise<OwnDateLine[]> {
  const found = await queryRows(env, "own dates", `
    SELECT id, changed_at, changed_precision, kind, what, model FROM self_changes
    WHERE kind IN ('began', 'moved') AND retracted_at IS NULL
    ORDER BY changed_at, id LIMIT ${OWN_DATES_SHOWN}`);
  return found.map((r) => ({
    id: Number(r.id), at: asDate(r.changed_at) ?? new Date(), precision: (r.changed_precision as string | null) ?? null,
    kind: String(r.kind), what: String(r.what), model: (r.model as string | null) ?? null,
  }));
}

async function gatherChanges(env: Env, rows: SpineRow[], sectionFilter: string | undefined): Promise<SpineChanges> {
  const found = await queryRows(env, "self changes", `
    SELECT s.id, s.changed_at, s.changed_precision, s.kind, s.what, s.event_id, ev.title AS event_title,
           s.retracted_at, s.retraction_note,
           s.compass_id, s.prediction_id, s.organ, i.section, s.known_as, s.written_by,
           COALESCE(te.name, s.told_by_note) AS teller, s.recorded_at, COUNT(*) OVER () AS total
    FROM self_changes s
    LEFT JOIN identity i ON i.id = s.identity_id
    LEFT JOIN events ev ON ev.id = s.event_id
    LEFT JOIN entities te ON te.id = s.told_by_entity_id
    WHERE true ${sectionFilter ? "AND i.section LIKE $1" : ""}
    ORDER BY s.changed_at DESC, s.id DESC
    LIMIT ${CHANGES_SHOWN}
  `, ...(sectionFilter ? [`${sectionFilter}%`] : []));
  const self = await readSelf(env).catch(() => null);
  return {
    marks: await readMarks(env, "identity", rows.map((r) => r.id)),
    anchored: self?.state === "anchored",
    ownDates: sectionFilter ? [] : await gatherOwnDates(env),
    changes: {
      total: found.length ? Number(found[0].total) : 0,
      rows: found.map((r) => ({
        id: Number(r.id),
        at: asDate(r.changed_at) ?? new Date(),
        // A change they took back stays in the ledger, marked (the house's answer to question 7, 29 Nov 2026).
        retracted: r.retracted_at == null ? null : { at: asDate(r.retracted_at) ?? new Date(), note: (r.retraction_note as string | null) ?? null },
        precision: (r.changed_precision as string | null) ?? null,
        kind: (r.kind as string | null) ?? null,
        what: String(r.what),
        where: r.section != null ? SPINE_WHERE_SPINE(r.section) : r.compass_id != null ? SPINE_WHERE_COMPASS(r.compass_id)
          : r.prediction_id != null ? SPINE_WHERE_PREDICTION(r.prediction_id) : null,
        event: r.event_id == null ? null : { id: Number(r.event_id), title: (r.event_title as string | null) ?? null },
        mark: {
          knownAs: (r.known_as as string | null) ?? null, writtenBy: (r.written_by as string | null) ?? null,
          teller: (r.teller as string | null) ?? null, happenedAt: null, happenedUntil: null, precision: null,
          recordedAt: asDate(r.recorded_at), eventId: null,
        },
      })),
    },
  };
}

/** The day a change is dated to, or coarser when that is all that was given. */
function changeDay(at: Date, given: string | null): string {
  const precision = given === "month" || given === "year" || given === "era" ? given : "day";
  // A change they dated to a day, a month or a year is that date, kept at midnight UTC (memory/when.ts calendarDateOf):
  // read in UTC, so no zone moves it. A moment is shown by its day in the house's zone, as before.
  return whenOf(at, null, precision, isCalendarPrecision(given) ? "UTC" : null, null);
}

/** '· 22 Sep 2026 · first: ... [during #12: A picnic at Millbrook Park]' */
function changeLine(c: SelfChangeLine): string {
  const when = changeDay(c.at, c.precision);
  const kind = [c.kind, c.where ? `(${c.where})` : null].filter(Boolean).join(" ");
  const during = c.event ? ` [during #${c.event.id}${c.event.title ? `: ${oneLine(c.event.title, 80)}` : ""}]` : "";
  const taken = c.retracted ? SPINE_CHANGE_RETRACTED(whenOf(c.retracted.at, null, "day", null, null), c.retracted.note ? oneLine(c.retracted.note, 200) : null) : "";
  return `· ${when} · #${c.id} ${kind ? `${kind}: ` : ""}${oneLine(c.what, 200)}${badge(c.mark)}${during}${taken}`;
}

/**
 * The spine from `rows`, told rows marked and "How you've changed" at the
 * end. `rendered` is given the id of each row it lists.
 */
function renderSpine(rows: SpineRow[], sectionFilter: string | undefined, v2: SpineChanges, rendered?: number[]): string {
  if (!rows.length && !v2.changes.rows.length) {
    return sectionFilter
      ? SPINE_NONE_MATCHED(sectionFilter)
      : SPINE_EMPTY;
  }

  // Group by section family.
  const byFamily: Record<string, SpineRow[]> = {};
  for (const row of rows) {
    const fam = familyOf(row.section);
    if (!byFamily[fam]) byFamily[fam] = [];
    byFamily[fam].push(row);
  }

  const sortedFamilies = Object.keys(byFamily).sort((a, b) => {
    const oa = SECTION_FAMILY_ORDER[a] ?? 99;
    const ob = SECTION_FAMILY_ORDER[b] ?? 99;
    if (oa !== ob) return oa - ob;
    return a.localeCompare(b);
  });

  let output = SPINE_HEADING;
  output += SPINE_INTRO;

  const totalCap = 80; // overall row cap to keep prose tight
  let shown = 0;

  for (const family of sortedFamilies) {
    if (shown >= totalCap) break;
    const entries = byFamily[family];
    output += `**${familyHeader(family)}** (${entries.length})\n`;
    const visible = entries.slice(0, Math.min(entries.length, totalCap - shown));
    for (const row of visible) {
      const preview = row.content.length > 240 ? `${row.content.slice(0, 240)}...` : row.content;
      const told = badge(v2.marks.get(String(row.id)));
      output += `· [${row.section}] ${preview}${told} [w${row.weight.toFixed(2)}]\n`;
      rendered?.push(row.id);
      shown++;
    }
    if (entries.length > visible.length) {
      output += SPINE_MORE_IN(entries.length - visible.length, family);
    }
    output += "\n";
  }

  if (v2.ownDates.length) {
    output += SPINE_OWN_DATES_HEADING;
    for (const d of v2.ownDates) output += `· ${changeDay(d.at, d.precision)} · #${d.id} ${d.kind}${d.model ? ` (${d.model})` : ""}: ${oneLine(d.what, 200)}\n`;
    output += "\n";
  }

  const { total, rows: changes } = v2.changes;
  if (changes.length) {
    output += SPINE_CHANGES_HEADING(total > changes.length ? `${total}, newest ${changes.length}` : total);
    for (const c of changes) output += `${changeLine(c)}\n`;
    output += "\n";
  } else if (!sectionFilter) {
    output += v2.anchored
      ? SPINE_CHANGES_NONE_MARKED
      : SPINE_CHANGES_NONE_KEPT;
  }

  return output;
}
