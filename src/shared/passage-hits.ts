/**
 * What the cue reads of a row's passages: the best one's cosine to the message (docs/cue.md, "Passages").
 *
 * The night pass (daemon/cue-passages.ts) keeps the pieces of long memories in `embedding_passages`. For the candidates the cue
 * already has, this takes one statement, using the message's vector as the search made it (nothing is embedded here, and no
 * message is stored): for each candidate, the cosine of its best passage and which passage it was. The statement runs on the cue's own
 * deadline-bound connection, so it counts against the cue's budget.
 *
 * A passage counts only if it can be compared and still describes the row:
 *   - it was embedded with the message's model, and the row's own vector is of that model (the two spaces are the same one);
 *   - the row's text is still the one it was cut from (text_hash is the md5 of that text): a row edited since has stale passages,
 *     which are ignored at once and rebuilt by the next night pass.
 * A row with none that count has no hit, and the cue treats it exactly as it did before passages.
 */

import { createHash } from "node:crypto";

import { dbOf } from "../db";
import type { Env } from "../types";
import { toSql } from "../vectors";
import { errClass } from "./err-class";

export interface PassageHit {
  /** The best passage's cosine to the message. */
  cosine: number;
  ordinal: number;
  /** Where the passage lies in the row's text (UTF-16 code units, start inclusive, end exclusive). */
  start: number;
  end: number;
  /** How many passages of this row were compared. */
  compared: number;
}

/** A candidate: its vector id and the text of the row it is, as the cue holds it. */
export interface PassageAsk {
  vectorId: string;
  text: string;
}

const md5 = (text: string): string => createHash("md5").update(text, "utf8").digest("hex");

/** For each candidate that has passages that count, its best. A candidate with none is not in the map. */
export async function readPassageHits(env: Env, vector: readonly number[], model: string, asks: readonly PassageAsk[]): Promise<Map<string, PassageHit>> {
  const hits = new Map<string, PassageHit>();
  if (!asks.length) return hits;
  const rows = await dbOf(env).many<{ embedding_id: string; ordinal: number; start_char: number; end_char: number; text_hash: string; cosine: number | string }>(
    `SELECT p.embedding_id, p.ordinal, p.start_char, p.end_char, p.text_hash, 1 - (p.embedding <=> $1::vector) AS cosine
       FROM embedding_passages p
       JOIN embeddings e ON e.id = p.embedding_id
      WHERE p.embedding_id = ANY($2::text[]) AND p.embedding_model = $3 AND e.embedding_model = p.embedding_model`,
    [toSql(vector), asks.map((a) => a.vectorId), model],
  );
  const hashOf = new Map(asks.map((a) => [a.vectorId, md5(a.text)]));
  for (const r of rows) {
    if (r.text_hash !== hashOf.get(r.embedding_id)) continue;
    const cosine = Number(r.cosine);
    if (!Number.isFinite(cosine)) continue;
    const best = hits.get(r.embedding_id);
    if (!best) hits.set(r.embedding_id, { cosine, ordinal: Number(r.ordinal), start: Number(r.start_char), end: Number(r.end_char), compared: 1 });
    else {
      best.compared++;
      if (cosine > best.cosine) Object.assign(best, { cosine, ordinal: Number(r.ordinal), start: Number(r.start_char), end: Number(r.end_char) });
    }
  }
  return hits;
}

/** readPassageHits, as an addition that is never a way for the cue to fail: a read that fails is logged by its class only and the rows are read as before. */
export async function readPassageHitsOrNone(env: Env, vector: readonly number[], model: string, asks: readonly PassageAsk[]): Promise<Map<string, PassageHit>> {
  try {
    return await readPassageHits(env, vector, model, asks);
  } catch (e) {
    console.error(`[cue] passages not read (${errClass(e)}); rows read by their own vector`);
    return new Map();
  }
}
