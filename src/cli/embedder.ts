/**
 * `teiresias embedder`: which embedder each mind uses (status), and moving one mind to another (move). A thin reading of the
 * arguments around src/install/embedder.ts; everything it says is in src/voice/cli.ts. A database command like backup: it
 * uses the Postgres a running Mind has up, or starts the home's own for the duration (src/install/home-minds.ts), and says
 * what the other commands say when the house is not set up or its database cannot be reached.
 */
import type { CliIO } from "./index";
import type { Flags } from "./args";
import { EMBEDDING_PROVIDERS, retirementDay, retirementOf, type EmbeddingProvider } from "../shared/embedding-providers";
import { EmbedderInterrupted, EmbedderRefused, embedderStatus, moveMind } from "../install/embedder";
import { withHomeMinds, type HomeMind, type WithMinds } from "../install/home-minds";
import type { InstallContext } from "../install/target";
import * as say from "../voice/cli";

/** Tests only: stands in for the home's minds and for the embedder asked. */
export interface EmbedderDeps {
  withMinds?: WithMinds;
  providerOf?: (name: string) => EmbeddingProvider;
}

export async function embedderCommand(sub: string | undefined, ctx: InstallContext, flags: Flags, io: CliIO, deps: EmbedderDeps = {}): Promise<number> {
  if (sub !== undefined && sub !== "status" && sub !== "move") {
    io.err(say.EMBEDDER_UNKNOWN_SUBCOMMAND(sub));
    return 2;
  }
  const withMinds: WithMinds = deps.withMinds ?? ((purpose, work) => withHomeMinds(ctx, purpose, work));
  if (sub === "move") return move(withMinds, flags, io, deps);
  return withMinds("embedder", async (minds) => {
    if (minds.length === 0) {
      io.out(say.EMBEDDER_NO_MINDS);
      return 0;
    }
    for (const mind of minds) {
      const status = await embedderStatus(mind);
      const retiring = "unreadable" in status.provider ? null : retirementOf(status.provider.name);
      for (const line of say.EMBEDDER_STATUS({
        label: status.label, slug: status.slug, counts: status.counts,
        provider: "unreadable" in status.provider ? null : status.provider,
        retiring: retiring && { day: retirementDay(retiring.retiresOn), moveTo: retiring.moveTo, retired: retiring.retired },
      })) io.out(line);
    }
    return 0;
  });
}

async function move(withMinds: WithMinds, flags: Flags, io: CliIO, deps: EmbedderDeps): Promise<number> {
  // What can be refused from the arguments alone is, before a database is touched.
  if (!flags.mind) {
    io.err(say.EMBEDDER_MOVE_NEEDS_MIND);
    return 2;
  }
  if (!flags.to) {
    io.err(say.EMBEDDER_MOVE_NEEDS_TO);
    return 2;
  }
  if (!Object.hasOwn(EMBEDDING_PROVIDERS, flags.to)) {
    io.err(say.EMBEDDER_UNKNOWN_PROVIDER(flags.to, Object.keys(EMBEDDING_PROVIDERS)));
    return 1;
  }
  const slug = flags.mind.trim().toUpperCase();
  const to = flags.to;
  return withMinds("embedder", async (minds: HomeMind[]) => {
    const mind = minds.find((m) => m.slug.toUpperCase() === slug);
    if (!mind) {
      io.err(say.EMBEDDER_UNKNOWN_MIND(slug, minds.map((m) => m.slug)));
      return 1;
    }
    try {
      const done = await moveMind(mind, {
        to,
        apply: flags.apply,
        providerOf: deps.providerOf,
        onProgress: (written) => io.out(say.EMBEDDER_PROGRESS(mind.label, written)),
      });
      if (done.dryRun) {
        for (const line of say.EMBEDDER_DRY_RUN({ label: done.label, from: done.from, to: done.to, target: done.target, total: done.before.total, bySource: done.before.bySource })) io.out(line);
        return 0;
      }
      io.out(say.EMBEDDER_SET(done.label, done.to, done.settingChanged));
      const r = done.result!;
      for (const line of say.EMBEDDER_MOVED({
        label: done.label, target: done.target, written: Object.values(r.written).reduce((n, x) => n + x, 0), noText: r.noText, changed: r.changed, failed: r.failed ?? 0,
      })) io.out(line);
      return 0;
    } catch (error) {
      if (error instanceof EmbedderInterrupted) {
        io.err(say.EMBEDDER_INTERRUPTED(mind.label, to, error.written, error.message));
        return 1;
      }
      if (error instanceof EmbedderRefused) {
        io.err(error.message === "embedding off" ? say.EMBEDDER_EMBEDDING_OFF(mind.label) : say.EMBEDDER_PROBE_FAILED(mind.label, to));
        return 1;
      }
      throw error;
    }
  });
}
