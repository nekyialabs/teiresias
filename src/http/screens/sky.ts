/**
 * Sky: a mind's memory drawn as a graph. Entities are the stars, relations the lines between
 * them, memories the points that orbit the entity they are about, and the links the mind has
 * confirmed between memories a second kind of line.
 *
 * Three lists beside the graph say where to look when something seems wrong:
 *
 *   alone       an entity that no relation names, on either end;
 *   unlinked    a live memory (not archived, not superseded) with no confirmed link to or from any
 *               other memory, journal, event, spine or compass row. A link the daemon only
 *               OFFERED (status proposed) is not a link: the mind has not decided, and a shadow
 *               link is the daemon's private working. Some are normal, in small numbers (that is
 *               "woven to no other memory" in memory/unlinked.ts, which a mind with the links
 *               switch also gets for every kind as `unlinked_kinds` and `unlinked_more`; its
 *               other half, "on no thing", comes as `on_no_thing_kinds` and `on_no_thing_more`);
 *   unembedded  a memory not in the deep with no vector yet, so it is found by words only, and is
 *               absent from any arrangement by meaning. An archived one is left out: the backfill
 *               does not embed the deep, so it would wait for ever.
 *
 * Caps, so a mind with ten thousand memories answers in a few statements and a response of
 * ordinary size: the graph carries at most ENTITY_CAP entities (the ones with most memories),
 * RELATION_CAP relations among them, one page of memories (memory_limit, default MEMORY_DEFAULT,
 * at most MEMORY_MAX, from memory_offset; live ones first, newest first), and at most LINK_CAP links
 * among that page. Each list is cut at LIST_CAP and carries its true total. Whatever was cut
 * says so in `truncated`, and `totals` always has the whole mind's numbers.
 */

import { dbOf } from "../../db";
import { readMindFlag } from "../../shared/mind-settings";
import { linkCounts, linkRows, ORPHAN_KINDS, THING_LIVE, thingOnNoThing, UNWOVEN_KINDS } from "../../memory/unlinked";
import { MAX_OFFSET, intParam, iso, num, oneLine, type ScreenCtx } from "./common";

export const ENTITY_CAP = 2000;
export const RELATION_CAP = 10_000;
export const MEMORY_DEFAULT = 1500;
export const MEMORY_MAX = 5000;
export const LINK_CAP = 20_000;
export const LIST_CAP = 200;

/** The five colours of the legend, from an entity's type. */
function groupOf(type: string): "people" | "places" | "projects" | "ideas" | "self" {
  switch (type) {
    case "person": case "peer_ai": case "relationship": return "people";
    case "place": return "places";
    case "project": case "infrastructure": case "artifact": case "practice": case "research": case "community": return "projects";
    case "self": return "self";
    default: return "ideas";
  }
}

/** A confirmed link, as a live end of a memory: the mind decided it, and it is not the daemon's private working. */
const CONFIRMED = `status = 'confirmed' AND NOT shadow`;

export async function skyView(ctx: ScreenCtx): Promise<Record<string, unknown>> {
  const db = dbOf(ctx.env);
  const limit = intParam(ctx.url, "memory_limit", MEMORY_DEFAULT, 1, MEMORY_MAX);
  const offset = intParam(ctx.url, "memory_offset", 0, 0, MAX_OFFSET);

  const [totals, entities, memories] = await Promise.all([
    db.one(
      `SELECT (SELECT count(*) FROM entities) AS entities, (SELECT count(*) FROM relations) AS relations,
              (SELECT count(*) FROM observations) AS memories,
              (SELECT count(*) FROM memory_links WHERE ${CONFIRMED}) AS memory_links,
              (SELECT entity_id FROM mind_self LIMIT 1) AS self_entity`,
    ),
    db.many(
      `SELECT e.id, e.name, e.entity_type, e.salience, e.closed_at,
              count(o.id) FILTER (WHERE o.archived_at IS NULL AND o.superseded_by IS NULL) AS memories,
              count(o.id) AS memories_all
       FROM entities e LEFT JOIN observations o ON o.entity_id = e.id
       GROUP BY e.id ORDER BY memories DESC, memories_all DESC, e.id LIMIT $1`,
      [ENTITY_CAP],
    ),
    db.many(
      `SELECT o.id, o.entity_id, left(o.content, 400) AS text, o.archived_at IS NOT NULL AS archived,
              o.superseded_by IS NOT NULL AS superseded, o.superseded_by, o.added_at,
              NOT EXISTS (SELECT 1 FROM embeddings em WHERE em.source_type = 'observation' AND em.source_id = o.id) AS unembedded
       FROM observations o
       ORDER BY (o.archived_at IS NOT NULL OR o.superseded_by IS NOT NULL), o.id DESC
       LIMIT $1 OFFSET $2`,
      [limit, offset],
    ),
  ]);

  const entityIds = entities.map((e) => Number(e.id));
  const memoryIds = memories.map((m) => String(m.id));
  const [relations, degrees, links] = await Promise.all([
    entityIds.length
      ? db.many(
          `SELECT id, from_entity_id AS source, to_entity_id AS target, relation_type FROM relations
           WHERE from_entity_id = ANY($1::int[]) AND to_entity_id = ANY($1::int[]) ORDER BY id LIMIT $2`,
          [entityIds, RELATION_CAP + 1],
        )
      : Promise.resolve([]),
    memoryIds.length
      ? db.many<{ id: string; c: string }>(
          `SELECT id, count(*) AS c FROM (
             SELECT from_id AS id FROM memory_links WHERE from_table = 'observations' AND ${CONFIRMED} AND from_id = ANY($1::text[])
             UNION ALL
             SELECT to_id FROM memory_links WHERE to_table = 'observations' AND ${CONFIRMED} AND to_id = ANY($1::text[])
           ) ends GROUP BY id`,
          [memoryIds],
        )
      : Promise.resolve([]),
    memoryIds.length
      ? db.many(
          `SELECT id, from_id, to_id, kind, family FROM memory_links
           WHERE from_table = 'observations' AND to_table = 'observations' AND ${CONFIRMED}
             AND from_id = ANY($1::text[]) AND to_id = ANY($1::text[]) ORDER BY id LIMIT $2`,
          [memoryIds, LINK_CAP + 1],
        )
      : Promise.resolve([]),
  ]);
  const degree = new Map(degrees.map((d) => [d.id, num(d.c)]));

  // Links round 1, for a mind with the links switch: the unlinked list is widened to the kinds memory/unlinked.ts defines, and the
  // orphans of those kinds are sent beside it. Without the switch the unlinked statement below is the one it was.
  const linksOn = await readMindFlag(ctx.env, "links");
  const [alone, unlinked, unembedded] = await Promise.all([
    // Standing alone: a live thing on no thing (memory/unlinked.ts, thingOnNoThing), with the links switch on or off.
    db.many(
      `SELECT e.id, e.name, e.entity_type, count(*) OVER () AS total
       FROM entities e
       WHERE ${THING_LIVE("e")} AND ${thingOnNoThing("e", { about: linksOn })}
       ORDER BY e.id DESC LIMIT $1`,
      [LIST_CAP],
    ),
    // Two index probes a memory (idx_memory_links_from, idx_memory_links_to): a join on the cast id was a nested loop over every link.
    db.many(
      `SELECT o.id, e.name AS entity, left(o.content, 120) AS text, count(*) OVER () AS total
       FROM observations o JOIN entities e ON e.id = o.entity_id
       WHERE o.archived_at IS NULL AND o.superseded_by IS NULL${linksOn ? " AND (o.valid_until IS NULL OR o.valid_until > now())" : ""}
         AND NOT EXISTS (SELECT 1 FROM memory_links l WHERE l.from_table = 'observations' AND l.from_id = o.id::text AND l.status = 'confirmed' AND NOT l.shadow)
         AND NOT EXISTS (SELECT 1 FROM memory_links l WHERE l.to_table = 'observations' AND l.to_id = o.id::text AND l.status = 'confirmed' AND NOT l.shadow)
       ORDER BY o.id DESC LIMIT $1`,
      [LIST_CAP],
    ),
    db.many(
      `SELECT o.id, e.name AS entity, left(o.content, 120) AS text, count(*) OVER () AS total
       FROM observations o JOIN entities e ON e.id = o.entity_id
       WHERE o.archived_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM embeddings em WHERE em.source_type = 'observation' AND em.source_id = o.id)
       ORDER BY o.id DESC LIMIT $1`,
      [LIST_CAP],
    ),
  ]);

  // The kinds besides observations (which the list above holds, as it always did): counts for every kind, and the newest rows of the rest.
  // The one number "unlinked" is two (memory/unlinked.ts): `unlinked_kinds` and `unlinked_more` (the keys the dashboard reads) now carry
  // the rows woven to no other memory, and `on_no_thing_kinds` and `on_no_thing_more` the orphans, the ones to fix. Observations are
  // never on no thing, so they are not in the second pair.
  let widened: Record<string, unknown> = {};
  if (linksOn) {
    const [counts, unwovenMore, orphanMore] = await Promise.all([
      linkCounts(db),
      linkRows(db, { view: "unwoven", except: ["observations"], limit: LIST_CAP }),
      linkRows(db, { view: "orphans", except: ["things"], limit: LIST_CAP }),
    ]);
    const items = (rows: typeof unwovenMore.rows) => rows.map((r) => ({ kind: r.kind, id: num(r.id), label: oneLine(`${r.label} #${r.id}: ${r.words}`, 120), day: r.day }));
    const orphanKinds = counts.filter((c) => c.kind !== "things" && ORPHAN_KINDS.includes(c.kind));
    const others = counts.filter((c) => c.kind !== "observations" && UNWOVEN_KINDS.includes(c.kind)).reduce((n, c) => n + c.unwoven, 0);
    widened = {
      unlinked_kinds: counts.filter((c) => UNWOVEN_KINDS.includes(c.kind)).map((c) => ({ kind: c.kind, unlinked: c.unwoven, total: c.total })),
      unlinked_more: { total: others, shown: unwovenMore.rows.length, items: items(unwovenMore.rows) },
      // Things are in `alone` above (the same definition); these are the other kinds' orphans.
      on_no_thing_kinds: orphanKinds.map((c) => ({ kind: c.kind, on_no_thing: c.orphans, total: c.total })),
      on_no_thing_more: { total: orphanKinds.reduce((n, c) => n + c.orphans, 0), shown: orphanMore.rows.length, items: items(orphanMore.rows) },
    };
  }

  const list = <T extends Record<string, unknown>>(rows: T[], item: (r: T) => Record<string, unknown>) => ({
    total: rows.length ? num(rows[0].total) : 0,
    shown: rows.length,
    items: rows.map(item),
  });
  const total = (n: unknown) => num(n);
  return {
    caps: {
      entities: ENTITY_CAP, relations: RELATION_CAP, memories_default: MEMORY_DEFAULT, memories_max: MEMORY_MAX,
      links: LINK_CAP, list: LIST_CAP,
    },
    totals: {
      entities: total(totals?.entities), relations: total(totals?.relations), memories: total(totals?.memories),
      memory_links: total(totals?.memory_links),
    },
    self_entity: totals?.self_entity == null ? null : num(totals.self_entity),
    entities: entities.map((e) => ({
      id: num(e.id), name: e.name, kind: e.entity_type, group: groupOf(String(e.entity_type)),
      tier: e.salience ?? "active", memories: num(e.memories), memories_all: num(e.memories_all), closed: e.closed_at != null,
    })),
    relations: relations.slice(0, RELATION_CAP).map((r) => ({ id: num(r.id), from: num(r.source), to: num(r.target), type: r.relation_type })),
    memories: {
      offset, limit, returned: memories.length, total: total(totals?.memories),
      items: memories.map((m) => ({
        id: num(m.id), entity_id: num(m.entity_id), label: oneLine(m.text, 120), archived: m.archived === true,
        superseded: m.superseded === true, superseded_by: m.superseded_by == null ? null : num(m.superseded_by),
        embedded: m.unembedded !== true, links: degree.get(String(m.id)) ?? 0, added_at: iso(m.added_at),
      })),
    },
    links: links.slice(0, LINK_CAP).map((l) => ({ id: num(l.id), from: num(l.from_id), to: num(l.to_id), kind: l.kind ?? null, family: l.family })),
    truncated: {
      entities: total(totals?.entities) > entities.length,
      relations: relations.length > RELATION_CAP,
      memories: total(totals?.memories) > offset + memories.length,
      links: links.length > LINK_CAP,
    },
    check: {
      alone: list(alone, (e) => ({ id: num(e.id), name: e.name, kind: e.entity_type })),
      unlinked: list(unlinked, (m) => ({ id: num(m.id), entity: m.entity, label: oneLine(m.text, 120) })),
      unembedded: list(unembedded, (m) => ({ id: num(m.id), entity: m.entity, label: oneLine(m.text, 120) })),
      ...widened,
    },
  };
}
