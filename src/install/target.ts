/**
 * Getting at the cluster for a piece of work: init, backup, restore and doctor all need Postgres up for a while.
 * If a Mind is running here, its Postgres is used as it is. If not, one is started for the duration under the
 * home's lock (so nothing else starts at the same moment) and stopped after, and also if the command is interrupted
 * (Ctrl-C, the console closing, a polite kill): a Postgres is never left running because a person gave up on a
 * command. With a Postgres of the person's own (TEIRESIAS_POSTGRES=external) there is nothing to start: the work is
 * given its address.
 */
import { existsSync } from "node:fs";

import { loadHouseConfig, isExternal } from "./house-config";
import { liveHolder, takeLock, type HeldLock } from "./instance";
import { choosePort, PG_PORTS, withFreePort } from "./ports";
import { PostgresError, PostgresManager, canLogIn, type PgBundle } from "./postgres";
import { defaultSignals, onStopSignals } from "./signals";
import { readState, writeState, type InstallState } from "./state";
import type { Layout } from "./paths";
import * as say from "../voice/cli";

export { canLogIn };

export interface InstallContext {
  layout: Layout;
  bundle: PgBundle | null;
  appRoot: string | null;
  log: (line: string) => void;
}

export interface PgTarget {
  host: string;
  port: number;
  /** The login that may make roles and databases. */
  user: string;
  password: string;
  /** Where pg_dump and pg_restore are; null to look on the PATH. */
  binDir: string | null;
  external: boolean;
}

export class NotSetUpError extends Error {}

export function requireState(layout: Layout): InstallState {
  const state = readState(layout.stateFile);
  if (!state) throw new NotSetUpError(say.NOT_SET_UP);
  return state;
}

export function externalTarget(entries: Record<string, string>, bundle: PgBundle | null): PgTarget {
  return {
    host: entries.LOCAL_POSTGRES_HOST || "127.0.0.1",
    port: Number(entries.LOCAL_POSTGRES_PORT || 5432),
    user: entries.LOCAL_POSTGRES_ADMIN_USER || "postgres",
    password: entries.LOCAL_POSTGRES_ADMIN_PASSWORD || "",
    binDir: bundle?.binDir ?? null,
    external: true,
  };
}

export interface WithPostgresOptions {
  /** The caller already holds the home's lock (init, restore); it is not taken again. */
  holdingLock?: boolean;
  entries?: Record<string, string>;
  /** Signals that stop the work; the platform's own unless a test names one. */
  signals?: NodeJS.Signals[];
  /** What ends the process after an interrupted command has put Postgres away (a test replaces it). */
  exit?: (code: number) => void;
  /** Run after Postgres is stopped and before the process ends: a command with more to put right (restore) does it here. */
  afterInterrupt?: () => Promise<void> | void;
}

/** Run `work` with a Postgres to talk to. */
export async function withPostgres<T>(
  ctx: InstallContext,
  purpose: string,
  work: (target: PgTarget) => Promise<T>,
  options: WithPostgresOptions = {},
): Promise<T> {
  const state = requireState(ctx.layout);
  const entries = options.entries ?? (existsSync(ctx.layout.configFile) ? loadHouseConfig(ctx.layout) : {});
  if (isExternal(entries)) return work(externalTarget(entries, ctx.bundle));
  if (!ctx.bundle) throw new PostgresError(say.NO_BUNDLE);
  const bundle = ctx.bundle;

  const manager = new PostgresManager(ctx.layout, bundle);
  const target = (port: number): PgTarget => ({ ...manager.adminConnection(port), binDir: bundle.binDir, external: false });

  if (!options.holdingLock) {
    const holder = liveHolder(ctx.layout.lockFile);
    if (holder) {
      // A Mind (or another job) has Postgres up; use it as it is.
      return work(target(state.pgPort));
    }
  }
  const lock: HeldLock | null = options.holdingLock ? null : takeLock(ctx.layout.lockFile, purpose);
  let interrupted = false;
  const removeSignals = onStopSignals(options.signals ?? defaultSignals(), () => {
    if (interrupted) return;
    interrupted = true;
    ctx.log(say.INTERRUPTED);
    // The Postgres this command started is stopped before the process goes; the lock goes with it (instance.ts lets
    // go of what a process holds when it exits).
    void manager.stop().finally(async () => {
      lock?.release();
      try {
        await options.afterInterrupt?.();
      } catch {
        /* the process is ending; what could not be tidied is left where it is */
      }
      (options.exit ?? ((code: number) => process.exit(code)))(130);
    });
  });
  try {
    // A leftover is dealt with before a port is chosen, so the port it held counts as free.
    await manager.reclaim();
    const { port } = await withFreePort(
      (avoid) => choosePort({ preferred: state.pgPort, ...PG_PORTS, avoid: [state.serverPort, ...avoid] }),
      (p) => manager.start(p),
    );
    if (port !== state.pgPort) writeState(ctx.layout.stateFile, { ...state, pgPort: port });
    try {
      return await work(target(port));
    } finally {
      await manager.stop();
    }
  } finally {
    removeSignals();
    lock?.release();
  }
}
