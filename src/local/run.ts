/**
 * The server as one process, for the installed app (src/cli): migrate every mind's database, listen, serve the
 * dashboard, and run the half-hourly tick in-process (scheduler.ts). `local:start` (main.ts) and `local:daemon`
 * (daemon-main.ts) are unchanged and remain how the house's VPS runs: a server under systemd and a timer.
 *
 * Nothing is held open that `close()` does not end, so the caller can stop it and then stop Postgres.
 */
import { stat } from "node:fs/promises";
import type { Server } from "node:http";

import worker, { daemonRoster } from "../index";
import { processSubconscious } from "../daemon";
import { migrateMinds } from "../db/migrate-database";
import { migrateRegistryMinds } from "../minds/startup";
import { closeAllPools } from "../pool";
import { withTickCancellation } from "../shared/tick-cancellation";
import * as say from "../voice/cli";
import type { LocalRuntimeConfig } from "./config";
import { buildLocalEnv, type LocalEnvOptions } from "./env";
import { writeHeartbeat } from "./heartbeat";
import { Scheduler, TICK_INTERVAL_MS, type SchedulerStatus } from "./scheduler";
import { createLocalMindServer } from "./server";
import { DailyLook } from "../updates/daily";
import type { Environment } from "./config";
import { join } from "node:path";

export interface RunningRuntime {
  server: Server;
  scheduler: Scheduler;
  /** The house's own daily look for a newer version; null when nothing was scheduled (a run made with schedule: false). */
  dailyLook: DailyLook | null;
  port: number;
  close(): Promise<void>;
}

export interface RunOptions {
  /** Where the built dashboard is. */
  assetsDir?: string;
  /** Run the tick in-process (default). */
  schedule?: boolean;
  /** Passed on to the env: how a delete's backup is given its password (the installed app uses a private file). */
  passfile?: LocalEnvOptions["passfile"];
  /** The app's folder, so the house can tell an installed release from a checkout (see LocalEnvOptions). */
  appRoot?: LocalEnvOptions["appRoot"];
  /** Tests only: see LocalEnvOptions. */
  updates?: LocalEnvOptions["updates"];
  /** The installed home, so the Update page can start an update (see LocalEnvOptions). */
  update?: LocalEnvOptions["update"];
  /** What a mind is called in a line a person reads (the slug, which is for machines, if not given). */
  label?: (slug: string) => string;
  log?: (line: string) => void;
  warn?: (line: string) => void;
}

/**
 * Migrate, then listen. A mind named in the settings that cannot be brought up to date stops the start (the error
 * is thrown); a mind added from the dashboard that cannot is left out of this run and said.
 */
export async function startRuntime(config: LocalRuntimeConfig, source: Environment, options: RunOptions = {}): Promise<RunningRuntime> {
  const log = options.log ?? (() => {});
  const warn = options.warn ?? (() => {});
  const env = buildLocalEnv(config, source, { passfile: options.passfile, appRoot: options.appRoot, updates: options.updates, update: options.update });
  const label = options.label ?? ((slug: string) => slug);
  // The migration runner and the registry's startup say "<SLUG>: ..." and "<SLUG> is not being served ...", which are
  // shared with the VPS path and stay as they are; here the short name is turned into what the mind is called.
  const named = (line: string): string => {
    const slugs = [...config.minds.map((m) => m.slug), ...(env.MINDS?.list().map((m) => m.slug) ?? [])];
    for (const slug of slugs) {
      if (line.startsWith(`${slug}: `) || line.startsWith(`${slug} `)) return label(slug) + line.slice(slug.length);
    }
    return line;
  };

  await migrateMinds(config.minds, { log: (line) => log(say.SCHEMA_LINE(named(line))) });
  if (env.MINDS) await migrateRegistryMinds(env.MINDS, { log: (line) => log(say.SCHEMA_LINE(named(line))), warn: (line) => warn(named(line)) });

  const scheduler = new Scheduler({
    roster: () => daemonRoster(env),
    // The signal is the tick's cancellation: if the scheduler's time limit aborts it, the daemon's own cancellation
    // (src/daemon/lock.ts) fences its next statement and drops its lock.
    tick: (mindEnv, signal) => withTickCancellation(signal, () => processSubconscious(mindEnv)),
    beat: (at) => writeHeartbeat(config.dataDir, at),
    label,
    log,
    warn,
  });

  const server = createLocalMindServer(worker, env, {
    assetsDir: options.assetsDir,
    trustProxy: config.trustProxy,
    // The router's /health says ok and the service name; this adds the scheduler's state to it.
    healthExtra: () => ({ scheduler: scheduler.status() satisfies SchedulerStatus }),
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  // A listening server that later errors is said; it is not an unhandled event.
  server.on("error", (error) => warn(`server error: ${error instanceof Error ? error.name : "error"}`));

  let dailyLook: DailyLook | null = null;
  if (options.schedule !== false) {
    // A heartbeat older than a round (or none: a first start) means ticks were missed while the app was off, so the
    // first round is soon rather than at the next half hour.
    const age = await heartbeatAge(config.dataDir);
    scheduler.start(age === null || age > TICK_INTERVAL_MS ? 30_000 : null);
    // The house's own once-a-day look for a newer version: pull only, never on a mind's account, never an update.
    if (env.UPDATES) {
      dailyLook = new DailyLook(env.UPDATES, { warn });
      dailyLook.start();
    }
  }

  return {
    server,
    scheduler,
    dailyLook,
    port: config.port,
    async close() {
      dailyLook?.stop();
      await scheduler.stop();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeIdleConnections();
        // A connection still busy gets a few seconds; then it is closed.
        setTimeout(() => server.closeAllConnections(), 5000).unref();
      });
      await closeAllPools();
    },
  };
}

/** Milliseconds since the heartbeat file was written, or null if there is none. */
async function heartbeatAge(dataDir: string): Promise<number | null> {
  try {
    return Date.now() - (await stat(join(dataDir, "heartbeat"))).mtimeMs;
  } catch {
    return null;
  }
}
