// HTTP handler for /api/bonds — aggregated per-person view (the field).
// GET /api/bonds         — all people with warmth, current feeling, counts.
// GET /api/bonds/:name   — drill-in: full bond detail. A name merged away
//                          (0050) that no live entity has is the person it
//                          went into, before the prefix guess, as bond_enter
//                          finds them; merged_name says so (memory/aliases.ts).

import { jsonResponse } from "../response";
import { getSubconsciousState } from "../../daemon/state";
import type { Env } from "../../types";
import { mergedInto, type MergedName } from "../../memory/aliases";
import { dbOf } from "../../db";

/** What the reply says of a name merged away: asked for, kept as, and where it went. */
function mergedNameJson(m: MergedName): Record<string, unknown> {
  return { asked_for: m.written, alias: m.alias, merged_into: m.name, merged_into_id: m.id };
}

type WarmthRow = { id: number; state: string; days_since: number | null; last_observed_at: string | null };

function warmthIndex(env: { living_surface?: unknown } | null): Record<number, WarmthRow> {
  const surface = env?.living_surface as Record<string, unknown> | undefined;
  const list = (surface?.bond_warmth as WarmthRow[] | undefined) || [];
  const idx: Record<number, WarmthRow> = {};
  for (const w of list) idx[w.id] = w;
  return idx;
}

export async function handleApiBonds(_request: Request, env: Env, pathParts: string[]): Promise<Response> {
  if (pathParts[2]) {
    return handleSingleBond(env, decodeURIComponent(pathParts[2]));
  }
  return handleAllBonds(env);
}

async function handleAllBonds(env: Env): Promise<Response> {
  // By link (0028), name as the fallback. Retracted feelings (0030) are history.
  const byLink = "(rs.entity_id = p.id OR (rs.entity_id IS NULL AND rs.person = p.name))";
  const peopleSql = `
    SELECT
      p.id, p.name, p.kind, p.salience, p.primary_context,
      (SELECT COUNT(*) FROM observations o WHERE o.person_id = p.id AND o.archived_at IS NULL) AS obs_count,
      (SELECT MAX(added_at) FROM observations o WHERE o.person_id = p.id AND o.archived_at IS NULL) AS last_obs_at,
      (SELECT content FROM observations o WHERE o.person_id = p.id AND o.archived_at IS NULL ORDER BY added_at DESC LIMIT 1) AS last_obs_content,
      (SELECT feeling   FROM relational_state rs WHERE ${byLink} AND rs.retracted_at IS NULL ORDER BY timestamp DESC LIMIT 1) AS current_feeling,
      (SELECT intensity FROM relational_state rs WHERE ${byLink} AND rs.retracted_at IS NULL ORDER BY timestamp DESC LIMIT 1) AS current_intensity,
      (SELECT COUNT(*) FROM thread_entities te JOIN threads t ON t.id = te.thread_id
         WHERE te.entity_id = p.id AND t.status = 'active') AS open_threads
    FROM people p
    ORDER BY p.salience DESC, last_obs_at DESC NULLS LAST
  `;
  const peopleResult = await dbOf(env).many(peopleSql);

  const rows = peopleResult as Array<Record<string, unknown>>;
  const warmth = warmthIndex(await getSubconsciousState(env));

  return jsonResponse({
    count: rows.length,
    bonds: rows.map((r) => {
      const w = warmth[r.id as number];
      return {
        ...r,
        warmth_state: w?.state ?? "unknown",
        days_since: w?.days_since ?? null,
      };
    }),
  });
}

async function handleSingleBond(env: Env, name: string): Promise<Response> {
  let person = (await dbOf(env).one(`SELECT id, name, kind, salience, primary_context FROM people
     WHERE name = $1 OR name ILIKE $2
     ORDER BY (name = $1) DESC, LENGTH(name) ASC LIMIT 1`, [name, `${name}%`])) as Record<string, unknown> | null;

  // No exact name: a name merged away goes before the prefix guess. Merged
  // into an entity that is not a person, it is a 404 that says where it
  // went, even where the prefix guess found someone.
  let merged: MergedName | null = null;
  if (!person || person.name !== name) {
    const went = await mergedInto(env, name);
    const into = went ? (await dbOf(env).one(`SELECT id, name, kind, salience, primary_context FROM people WHERE id = $1`, [went.id])) as Record<string, unknown> | null : null;
    if (into) [person, merged] = [into, went];
    else if (went) return jsonResponse({ error: `No bond matched '${name}'`, merged_name: mergedNameJson(went) }, 404);
  }

  if (!person) return jsonResponse({ error: `No bond matched '${name}'` }, 404);

  const personId = person.id as number;
  const personName = person.name as string;
  const [obs, feelings, threads, relations] = await Promise.all([
    dbOf(env).many(`
      SELECT id, content, weight, emotion, charge, added_at
      FROM observations
      WHERE person_id = $1 AND archived_at IS NULL
      ORDER BY added_at DESC LIMIT 30
    `, [personId]),

    dbOf(env).many(`
      SELECT feeling, intensity, timestamp
      FROM relational_state
      WHERE person = $1 AND retracted_at IS NULL
      ORDER BY timestamp DESC LIMIT 20
    `, [personName]),

    dbOf(env).many(`
      SELECT t.id, t.thread_type, t.content, t.priority, t.status, t.updated_at
      FROM threads t
      JOIN thread_entities te ON te.thread_id = t.id
      WHERE te.entity_id = $1 AND t.status = 'active'
      ORDER BY t.updated_at DESC LIMIT 20
    `, [personId]),

    dbOf(env).many(`
      SELECT from_entity, to_entity, relation_type
      FROM relations
      WHERE from_entity = $1 OR to_entity = $1
    `, [personName]),
  ]);

  const warmth = warmthIndex(await getSubconsciousState(env));
  const w = warmth[personId];

  return jsonResponse({
    person: {
      ...person,
      warmth_state: w?.state ?? "unknown",
      days_since: w?.days_since ?? null,
      last_observed_at: w?.last_observed_at ?? null,
    },
    ...(merged ? { merged_name: mergedNameJson(merged) } : {}),
    observations: obs,
    feelings: feelings,
    threads: threads,
    relations: relations,
  });
}
