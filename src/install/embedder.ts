/**
 * `teiresias embedder`: which embedder each mind of a house is on, and moving one mind to another. The work behind
 * src/cli/embedder.ts; it takes the minds as envs (src/install/home-minds.ts), so a test can hand it a test database.
 *
 *   status  per mind: its embedding_provider (or that it has none and is on the default) and how many vectors it holds of each model
 *   move    dry run by default: counts what would move. With apply: sets the mind's embedding_provider to the target, then re-embeds
 *           with the one implementation scripts/maintenance/reembed-mind.ts also uses (src/daemon/reembed-mind.ts): resumable, and
 *           safe to run again after an interruption (rows already of the target model are not selected).
 *
 * A mind moves on its own yes: nothing here runs unless a person runs it, naming the mind and the target. A mind whose
 * external_embedding switch is off is refused (moving it would send its words to Workers AI, which it has not allowed), and the
 * target is asked once for a fixed sentence BEFORE the setting is changed, so a house whose Workers AI does not answer is not left
 * set to an embedder it cannot reach.
 */

import { dbOf } from "../db";
import { countForeign, type ReembedCandidates, type ReembedResult } from "../daemon/reembed";
import { reembedMind } from "../daemon/reembed-mind";
import { getPool } from "../pool";
import { EMBEDDING_PROVIDER_KEY } from "../shared/embedding-models";
import { DEFAULT_EMBEDDING_PROVIDER, EMBEDDING_PROVIDERS, embeddingModelOf, type EmbeddingProvider } from "../shared/embedding-providers";
import { readExternal } from "../shared/leaves";
import { resetEmbeddingProviderCacheForTests } from "../shared/mind-settings";
import type { Db } from "../shared/rebuild-text";
import type { HomeMind } from "./home-minds";

/** The move was declined; nothing was changed. The message is the sentence (src/voice/cli.ts). */
export class EmbedderRefused extends Error {}

/** The move began and stopped part-way (the embedder failed): the setting is already the target, and running the same command again carries on. */
export class EmbedderInterrupted extends Error {
  constructor(message: string, readonly written: number) {
    super(message);
    this.name = "EmbedderInterrupted";
  }
}

const rawDb = (mind: HomeMind): Db => getPool(mind.env.POSTGRES.connectionString) as unknown as Db;

export interface VectorCount {
  /** The model that stamped them; null for vectors with no stamp (of no space). */
  model: string | null;
  count: number;
}

export interface MindEmbedderStatus {
  slug: string;
  label: string;
  /** The provider setting: its name and whether a row says so, or why it cannot be read. */
  provider: { name: string; how: "set" | "default" } | { unreadable: true };
  counts: VectorCount[];
  total: number;
}

/** The counts only: no row, no text. */
export async function embedderStatus(mind: HomeMind): Promise<MindEmbedderStatus> {
  const db = dbOf(mind.env);
  const row = await db.one(`SELECT jsonb_typeof(value) AS kind, value #>> '{}' AS name FROM mind_settings WHERE key = $1`, [EMBEDDING_PROVIDER_KEY]);
  const provider: MindEmbedderStatus["provider"] =
    !row ? { name: DEFAULT_EMBEDDING_PROVIDER, how: "default" }
    : row.kind === "string" && typeof row.name === "string" && Object.hasOwn(EMBEDDING_PROVIDERS, row.name) ? { name: row.name, how: "set" }
    : { unreadable: true };
  const rows = await db.many(`SELECT embedding_model AS model, count(*)::int AS n FROM embeddings GROUP BY embedding_model ORDER BY embedding_model NULLS LAST`);
  const counts = (rows as Array<{ model: string | null; n: number | string }>).map((r) => ({ model: r.model, count: Number(r.n) }));
  return { slug: mind.slug, label: mind.label, provider, counts, total: counts.reduce((n, c) => n + c.count, 0) };
}

export interface MoveOptions {
  /** The provider to move into: a name in EMBEDDING_PROVIDERS. */
  to: string;
  /** Write. Absent, a dry run: counts only. */
  apply?: boolean;
  /** The provider to ask (tests pass a fake); the registry's by default. */
  providerOf?: (name: string) => EmbeddingProvider;
  /** Called after each batch with how many rows have been given a vector so far. */
  onProgress?: (written: number) => void;
}

export interface MoveResult {
  slug: string;
  label: string;
  to: string;
  target: string;
  dryRun: boolean;
  /** The provider the mind was on when this began (null: its setting could not be read). */
  from: { name: string; how: "set" | "default" } | null;
  /** Whether this run changed the mind's embedding_provider row. */
  settingChanged: boolean;
  /** Vectors not of the target model when it began. */
  before: ReembedCandidates;
  /** Present when applied. */
  result?: ReembedResult;
}

/** The sentence a probe embeds: fixed, and no mind's own words. */
const PROBE_TEXT = "Teiresias is checking that this embedder answers.";

export async function moveMind(mind: HomeMind, options: MoveOptions): Promise<MoveResult> {
  const { to } = options;
  if (!Object.hasOwn(EMBEDDING_PROVIDERS, to)) throw new EmbedderRefused(`unknown provider:${to}`);
  const provider = (options.providerOf ?? ((name: string) => EMBEDDING_PROVIDERS[name]))(to);
  const target = embeddingModelOf(to);
  const status = await embedderStatus(mind);
  const from = "unreadable" in status.provider ? null : status.provider;
  const base = { slug: mind.slug, label: mind.label, to, target, from };
  const db = rawDb(mind);

  if (!options.apply) return { ...base, dryRun: true, settingChanged: false, before: await countForeign(db, target) };

  if (!(await readExternal(mind.env, "external_embedding"))) throw new EmbedderRefused("embedding off");
  // Asked before anything is changed: if Workers AI does not answer, the mind is not left set to an embedder it cannot reach.
  try {
    const probe = await provider.embed(mind.env, [PROBE_TEXT], "document");
    if (probe.length !== 1) throw new Error("the probe was not answered");
  } catch {
    throw new EmbedderRefused("probe failed");
  }
  const settingChanged = from === null || from.name !== to || from.how !== "set";
  if (settingChanged) {
    await dbOf(mind.env).exec(
      `INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [EMBEDDING_PROVIDER_KEY, JSON.stringify(to)],
    );
  }
  // The provider name is kept 60 s per mind; this process has just changed it, so it is read again.
  resetEmbeddingProviderCacheForTests();
  let written = 0;
  try {
    const moved = await reembedMind(mind.env, db, (texts) => provider.embed(mind.env, texts, "document"), {
      provider: to,
      apply: true,
      onProgress: (done) => {
        written = Object.values(done.written).reduce((n, x) => n + x, 0);
        options.onProgress?.(written);
      },
    });
    return { ...base, dryRun: false, settingChanged, before: moved.before, result: moved.result };
  } catch (error) {
    throw new EmbedderInterrupted(error instanceof Error ? error.message.split("\n")[0].slice(0, 300) : "the embedder failed", written);
  }
}
