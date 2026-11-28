/**
 * Re-embed one whole mind into the model of a provider: the one implementation behind scripts/maintenance/reembed-mind.ts
 * and `teiresias embedder move` (src/install/embedder.ts). It lives in src so the installed program can reach it; the script's
 * old place (scripts/maintenance/lib/reembed-mind.ts) re-exports it. The row-by-row work is src/daemon/reembed.ts,
 * which the daemon's backfill also uses; this adds the refusals and the report around a one-off run.
 */

import type { Env } from "../types";
import { DEFAULT_EMBEDDING_PROVIDER, embeddingModelOf, type EmbeddingProviderName } from "../shared/embedding-providers";
import { InvalidEmbeddingProvider, readEmbeddingProviderName } from "../shared/mind-settings";
import type { Db } from "../shared/rebuild-text";
import { countForeign, reembedRows, writtenCount, type ReembedCandidates, type ReembedOptions, type ReembedResult } from "./reembed";
import { dbOf } from "../db";
import { vectorRestamp } from "../vectors";

// --- one whole mind (scripts/maintenance/reembed-mind.ts) ---

/** The script declined to run; nothing was read or written. */
export class ReembedRefused extends Error {}

export interface MindReembedOptions {
  /** The provider this run moves the mind into; the mind's setting must already be it. The default provider if absent. */
  provider?: EmbeddingProviderName;
  /** Write. Absent, a dry run: counts only, no embedder called, nothing written. */
  apply?: boolean;
  limit?: number;
  onProgress?: ReembedOptions["onProgress"];
}

export interface MindReembed {
  target: string;
  dryRun: boolean;
  /** Rows not of the target model when the run began. */
  before: ReembedCandidates;
  /** Present when applied. */
  result?: ReembedResult;
}

/**
 * Re-embed one mind's vectors into the model of `options.provider`. The order
 * of a switch is:
 *   1. the setting flipped (mind_settings embedding_provider);
 *   2. this, at once, with --apply.
 * So it refuses unless the setting is already that provider; there is no way
 * round it. Between 1 and 2 the mind's vector search sees
 * only the rows already re-embedded (a short recall dip, never a wrong
 * ranking, since it compares only its own space), and the daemon's backfill
 * catches up under its cap meanwhile. Dry run unless `apply`.
 */
export async function reembedMind(
  env: Env,
  db: Db,
  embedOwn: (texts: string[]) => Promise<number[][]>,
  options: MindReembedOptions = {},
): Promise<MindReembed> {
  const provider = options.provider ?? DEFAULT_EMBEDDING_PROVIDER;
  // An absent setting reads as the default provider.
  let current: string | undefined;
  let invalid = "";
  try {
    current = await readEmbeddingProviderName(env);
  } catch (e) {
    if (!(e instanceof InvalidEmbeddingProvider)) throw e;
    invalid = ` (${e.message})`;
  }
  if (current !== provider) {
    throw new ReembedRefused(
      `this mind's embedding_provider is not ${provider}${invalid}. Switch in this order: the setting flipped to "${provider}", ` +
      `then this script at once (until it has run, the mind's vector search sees only the rows already re-embedded)`);
  }
  const target = embeddingModelOf(provider);
  const before = await countForeign(db, target);
  if (!options.apply) return { target, dryRun: true, before };
  const result = await reembedRows(db, {
    targetModel: target,
    ...(options.limit !== undefined ? { limit: options.limit } : {}),
    embed: embedOwn,
    restamp: (items) => vectorRestamp(dbOf(env), items),
    ...(options.onProgress ? { onProgress: options.onProgress } : {}),
  });
  return { target, dryRun: false, before, result };
}

/** The counts per source type, as the script prints them. */
export function formatMindReembed(r: MindReembed): string {
  const lines = [`${r.dryRun ? "DRY RUN" : "APPLIED"}: vectors not of ${r.target}: ${r.before.total}`];
  for (const [type, n] of Object.entries(r.before.bySource)) {
    const done = r.result?.written[type];
    lines.push(`  ${type.padEnd(12)} ${String(n).padStart(6)}${r.result ? `   re-embedded ${done ?? 0}` : ""}`);
  }
  if (r.result) lines.push(`re-embedded ${writtenCount(r.result)}; no text to embed ${r.result.noText}; changed meanwhile ${r.result.changed} (run again to pick those up)`);
  else lines.push("nothing was embedded or written. Add --apply to re-embed (resumable: run again after an interruption).");
  return lines.join("\n");
}
