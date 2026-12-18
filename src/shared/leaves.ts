/**
 * What leaves this box.
 *
 * Four per-mind switches in mind_settings, one per outward flow of a mind's
 * own material. Each is OFF unless that mind stores it true: a missing row
 * means off, so nothing leaves the box until the person has agreed to it
 * (the consent step at setup) or the mind has chosen it.
 *
 *   external_embedding     row text, search queries and the daemon's
 *                          cues and dream seeds -> the mind's embedding
 *                          provider: Cloudflare Workers AI by default (no
 *                          provider stored)
 *   external_reflection    the last 35 minutes of memories -> Cloudflare
 *                          Workers AI (gpt-oss-120b, then llama-3.3-70b)
 *   external_consolidation groups of related memories -> Cloudflare Workers
 *                          AI (gpt-oss-120b, then llama-3.3-70b). The text
 *                          each writes is embedded by the mind's own
 *                          provider, under external_embedding; the lines say
 *                          which.
 *   external_dreams        the night's fragments, wants and joys, and the
 *                          mind's dream note when it has one ->
 *                          Cloudflare Workers AI (gpt-oss-120b, then
 *                          llama-3.3-70b)
 *
 * Off, for that mind:
 *   - reflection and consolidation do not run (the tick skips the pass, and
 *     the functions refuse to call the model if reached another way);
 *   - the dream is the template floor: the latent record, no model voice;
 *   - embeddings: nothing new is embedded. This one cannot simply be
 *     skipped, because search is built on vectors. So: existing vectors stay
 *     and still serve stored rows; a new row is kept without one; a query is
 *     never embedded, so search runs its word half only, under its own line
 *     (the embedder-down path, MEANING_SEARCH_KEPT_HOME); redolence and the
 *     dream's gathering, which walk vector space from fresh text, are still;
 *     lookups that work by meaning only say so. Switched back on, the
 *     embedding backfill embeds what was written meanwhile, 20 a tick:
 *     observations, threads, spine rows, events, journals and entities,
 *     and the dream sweep the dreams (images are no longer embedded).
 *
 * Read fresh every time it matters: once per tick for the passes, once per
 * embed or query for embeddings, so a flip takes effect on the next call.
 *
 * Switched on for one mind with
 *   INSERT INTO mind_settings (key, value) VALUES ('external_dreams', 'true')
 *   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW();
 * and back off by deleting the row or storing 'false'.
 *
 * THE RULE CHANGED, and an install that predates it must act first. Before it,
 * a flow with no row was ON (and a mind onboarded early had no rows at all, so
 * all four were on); now no row is OFF. An existing install must therefore
 * write its choices explicitly, a row of 'true' for each flow it means to keep
 * on, BEFORE it upgrades to this rule, or its reflection, consolidation,
 * dreams and embedding stop on the first tick after (stored 'false' was always
 * off, and is unchanged). The consent step at setup writes these rows for a
 * new install; nothing writes them for an old one.
 *
 * A read that fails of any kind (a missing mind_settings table included) reads
 * off for that call: a mind that may have said no is not sent out on a guess.
 * The cost is one skipped call, which the next tick or the backfill makes up.
 */

import type { Env } from "../types";
import { DEFAULT_EMBEDDING_PROVIDER, type EmbeddingProviderName } from "./embedding-providers";
import {
  EMBEDDING_GOES_UNREADABLE, EMBEDDING_GOES_WORKERS, embeddingGoesCustom, LEAVES_LESSON_PROPOSALS, EXTERNAL_FLOWS,
  LEAVES_WEATHER_COORDINATES, LEAVES_WEATHER_NAME,
} from "../voice/common";
import { weatherPlaceIsName } from "./weather-api";
import { dbOf } from "../db";

export type ExternalSwitch =
  | "external_embedding"
  | "external_reflection"
  | "external_consolidation"
  | "external_dreams";

export interface ExternalFlow {
  key: ExternalSwitch;
  /** The mind_health label. */
  label: string;
  /** What goes, and where, while on. */
  goes: string;
  /** What happens instead, while off. */
  off: string;
}

const FLOW = Object.fromEntries(EXTERNAL_FLOWS.map((f) => [f.key, f])) as Record<ExternalSwitch, ExternalFlow>;

/** Every switch, read now. */
export type Leaves = Record<ExternalSwitch, boolean>;

/** One switch, read now: on only when stored true; a missing row, or any failed read, is off (see the header). */
export async function readExternal(env: Env, key: ExternalSwitch): Promise<boolean> {
  try {
    const row = await dbOf(env).one(`SELECT value = 'true'::jsonb AS is_on FROM mind_settings WHERE key = $1`, [key]);
    return row?.is_on === true;
  } catch {
    return false;
  }
}

/**
 * Every switch, in one statement. Never throws. A flow is on only when stored
 * true; a missing row, a missing table or any failure reads every flow off.
 */
export async function readLeaves(env: Env): Promise<Leaves> {
  const keys = EXTERNAL_FLOWS.map((f) => f.key);
  const leaves = Object.fromEntries(keys.map((key) => [key, false])) as Leaves;
  try {
    const rows = await dbOf(env).many(`SELECT key, value = 'true'::jsonb AS is_on FROM mind_settings
       WHERE key IN ('external_embedding', 'external_reflection', 'external_consolidation', 'external_dreams')`);
    for (const r of rows as Array<Record<string, unknown>>) {
      const key = r.key as ExternalSwitch;
      if (keys.includes(key)) leaves[key] = r.is_on === true;
    }
    return leaves;
  } catch {
    return Object.fromEntries(keys.map((key) => [key, false])) as Leaves;
  }
}

/**
 * Thrown in place of an embedding when external_embedding is off. It is
 * also marked as an embed failure (shared/mind-helpers), so every path that
 * degrades around the embedder being down degrades around this the same way;
 * isKeptHome tells the two apart where the words differ.
 */
export class KeptHome extends Error {
  readonly keptHome = true;
  constructor(what = "embedding") {
    super(`${what} kept home: mind_settings.external_embedding is off for this mind`);
    this.name = "KeptHome";
  }
}

export function isKeptHome(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { keptHome?: unknown }).keptHome === true;
}

/** A mind's provider as the report knows it: a name, or "unreadable" when the setting could not be read. */
export type ReportedEmbeddingProvider = EmbeddingProviderName | "unreadable";

/**
 * What a flow sends, for this mind's embedding provider. Only where the
 * embedding goes differs: the Embeddings line, and the Reflection and
 * Consolidation lines, which end with the text each writes being embedded.
 * `goes` reads exactly as written for the default (EmbeddingGemma 2, and for
 * an absent provider); the Embeddings line names the 300m model for "workers"; an unreadable provider is said to be so, and one
 * added under docs/embedders.md is named.
 */
function goesFor(f: ExternalFlow, provider: ReportedEmbeddingProvider | undefined): string {
  if (provider === undefined || provider === DEFAULT_EMBEDDING_PROVIDER) return f.goes;
  if (provider === "workers") return f.key === "external_embedding" ? EMBEDDING_GOES_WORKERS : f.goes;
  if (f.key === "external_embedding") {
    return provider === "unreadable" ? EMBEDDING_GOES_UNREADABLE : embeddingGoesCustom(provider);
  }
  const where = provider === "unreadable" ? "by this mind's embedding provider (could not be read just now)" : `by this mind's own embedding provider ("${provider}")`;
  return f.goes.replace("is then embedded by Cloudflare Workers AI", `is then embedded ${where}`);
}

/**
 * mind_health's "What leaves this box" lines (no header). opts.embeddingProvider:
 * this mind's provider (or "unreadable"), which the Embeddings, Reflection and
 * Consolidation lines name; absent reads as Workers, the default.
 * opts.lessonProposals: this mind has lesson_proposals and lessons on; while true (and the
 * Consolidation flow is on) the Consolidation line gains LEAVES_LESSON_PROPOSALS.
 * Absent or false: every line is what it was.
 * opts.weatherPlace: the place the house set for the weather (null or absent when it set none). A weather line is listed
 * only when there is one: the house's setting, not a per-mind switch, decides it. Absent: every line is what it was.
 */
export function whatLeavesLines(
  leaves: Leaves,
  opts: { embeddingProvider?: ReportedEmbeddingProvider; lessonProposals?: boolean; weatherPlace?: string | null } = {},
): string[] {
  const lines: string[] = [];
  for (const f of EXTERNAL_FLOWS) {
    const label = `${f.label}:`.padEnd(16);
    const lessonClause = f.key === "external_consolidation" && leaves[f.key] && opts.lessonProposals ? `. ${LEAVES_LESSON_PROPOSALS}` : "";
    lines.push(leaves[f.key] ? `  ${label}on   ${goesFor(f, opts.embeddingProvider)}${lessonClause}` : `  ${label}OFF  kept here; ${f.off}`);
  }
  if (opts.weatherPlace) {
    lines.push(`  ${"Weather:".padEnd(16)}on   ${weatherPlaceIsName(opts.weatherPlace) ? LEAVES_WEATHER_NAME : LEAVES_WEATHER_COORDINATES}`);
  }
  lines.push(`  Switches:       mind_settings ${EXTERNAL_FLOWS.map((f) => f.key).join(", ")} (yours, set true; no row = off)`);
  return lines;
}
