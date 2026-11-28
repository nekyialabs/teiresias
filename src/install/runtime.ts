/**
 * `teiresias start`: the Mind as one foreground process. Takes the home's lock, starts the Postgres it owns, brings
 * every mind's schema up to date, serves the API and the dashboard on the loopback address and runs the tick in
 * process (src/local/run.ts). It runs until it is asked to stop: Ctrl-C, SIGTERM, `teiresias stop`, or Postgres
 * going away under it. Then, in this order: the tick stops, the server drains, the connections close, Postgres is
 * stopped with a fast shutdown, the lock is let go.
 */
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";

import { dashboardDirOf } from "../cli/app-root";
import { isExternal, loadHouseConfig, runtimeConfig, runtimeSettings } from "./house-config";
import { clearStaleStopRequest, clearStopRequest, stopRequested, takeLock } from "./instance";
import { howIWasStarted } from "../updates/house";
import { mindLabels, registryNames } from "./labels";
import { choosePort, PG_PORTS, SERVER_PORTS, withFreePort } from "./ports";
import { PostgresError, PostgresManager } from "./postgres";
import { inspectHome } from "./setup";
import { defaultSignals } from "./signals";
import { postgresFile } from "./winpath";
import { readState, writeState } from "./state";
import { NotSetUpError, type InstallContext } from "./target";
import * as say from "../voice/cli";

export interface RunHooks {
  /** Called once the server is listening. */
  onReady?(info: { url: string; pgPort: number | null }): void;
  /** Signals to listen for; tests pass none. */
  signals?: NodeJS.Signals[];
  /** Resolves when something outside asks for a stop (tests). */
  stopWhen?: Promise<unknown>;
}

/** Run until stopped. Returns the exit code: 0 for a requested stop, 1 for anything that went wrong. */
export async function runMind(ctx: InstallContext, hooks: RunHooks = {}): Promise<number> {
  const { layout, log } = ctx;
  const status = inspectHome(layout);
  if (status === "partial") throw new NotSetUpError(say.START_PARTIAL);
  if (status !== "initialized") throw new NotSetUpError(say.NOT_SET_UP);
  const entries = loadHouseConfig(layout);
  const external = isExternal(entries);
  if (!external && !ctx.bundle) throw new PostgresError(say.NO_BUNDLE);

  const lock = takeLock(layout.lockFile, "start", {
    // How it was started goes in the lock, for an update to read: it leaves the house running the way it was.
    how: howIWasStarted(process.env, process.stdout.isTTY === true || process.stdin.isTTY === true),
    // If this Mind is found to have lost its lock (the computer slept and another took over, or the file was removed
    // and taken), it stands aside and stops cleanly rather than serve without it.
    onLost: () => {
      log(say.LOCK_LOST);
      askStop("request");
    },
  });
  let manager: PostgresManager | null = null;
  // Asked to stop: from the first moment, so a Ctrl-C while Postgres is starting still ends in an orderly stop, and a
  // second one while it is stopping is told so rather than killing this process half way.
  type Reason = "signal" | "request" | "postgres";
  let askStop: (why: Reason) => void = () => undefined;
  let asked = false;
  const stopAsked = new Promise<Reason>((resolve) => {
    askStop = (why) => {
      asked = true;
      resolve(why);
    };
  });
  const signals = hooks.signals ?? defaultSignals();
  const onSignal = (): void => {
    if (asked) log(say.STOP_ALREADY);
    askStop("signal");
  };
  for (const signal of signals) process.on(signal, onSignal);
  const poll = setInterval(() => {
    if (!stopRequested(layout.stopFile)) return;
    // Heard: the file is taken away at once, which is how `teiresias stop` knows something is listening.
    clearStopRequest(layout.stopFile);
    askStop("request");
  }, 500);
  void hooks.stopWhen?.then(() => askStop("request"));
  let runtime: Awaited<ReturnType<typeof import("../local/run").startRuntime>> | null = null;
  const onExit = (): void => {
    manager?.stopNow();
    lock.release();
  };
  process.on("exit", onExit);
  try {
    // A request left by an earlier run goes; one made since this process began is a stop that came while it was starting.
    clearStaleStopRequest(layout.stopFile);
    mkdirSync(layout.dataDir, { recursive: true, mode: 0o700 });
    let state = readState(layout.stateFile)!;

    let pgPort: number | null = null;
    if (!external) {
      manager = new PostgresManager(layout, ctx.bundle!);
      // A database an earlier run left up is dealt with first, so the port it held counts as free.
      const reclaimed = await manager.reclaim();
      if (reclaimed === "stopped") log(say.START_RECLAIMED);
      const started = await withFreePort(
        (avoid) => choosePort({ preferred: state.pgPort, ...PG_PORTS, avoid: [state.serverPort, ...avoid] }),
        async (port) => {
          log(say.START_POSTGRES(port));
          await manager!.start(port);
        },
      );
      pgPort = started.port;
      if (pgPort !== state.pgPort) {
        state = { ...state, pgPort };
        writeState(layout.stateFile, state);
      }
    }

    const assetsDir = entries.LOCAL_MIND_ASSETS_DIR || (ctx.appRoot ? dashboardDirOf(ctx.appRoot) : null);
    const hasAssets = assetsDir !== null && existsSync(path.join(assetsDir, "index.html"));
    if (!hasAssets) log(say.START_NO_DASHBOARD);
    const { startRuntime } = await import("../local/run");
    // The server's port is chosen free and then listened on; if something takes it in between, one more is tried.
    const listening = await withFreePort(
      (avoid) => choosePort({ preferred: state.serverPort, first: SERVER_PORTS.first, last: SERVER_PORTS.last, avoid: [...(pgPort ? [pgPort] : []), ...avoid] }),
      async (port) => {
        const settings = runtimeSettings({
          layout, state: { ...state, serverPort: port }, entries,
          adminPassword: manager ? manager.superuserPassword() : null,
          pgBinDir: ctx.bundle?.binDir ?? null,
          assetsDir: hasAssets ? assetsDir : null,
        });
        const config = runtimeConfig(settings);
        const started = await startRuntime(config, settings, {
          assetsDir: hasAssets ? assetsDir! : undefined,
          appRoot: ctx.appRoot,
          // The Update page can start an update of this home (src/updates/starter.ts).
          update: { layout },
          // A delete's backup, made from the dashboard, gets the password in a private file like the commands' own.
          passfile: (file) => postgresFile(file),
          // Read from the registry each time, so a mind added from the dashboard is called by its name.
          label: (slug) => mindLabels(entries, registryNames(layout.dataDir)).of(slug),
          log: (line) => log(line),
          warn: (line) => log(line),
        });
        return { config, started };
      },
    );
    runtime = listening.value.started;
    const config = listening.value.config;
    if (listening.port !== state.serverPort) {
      state = { ...state, serverPort: listening.port };
      writeState(layout.stateFile, state);
      log(say.START_PORT_MOVED(listening.port));
    }

    const url = `http://${config.host}:${config.port}/`;
    hooks.onReady?.({ url, pgPort });

    void manager?.exited.then(() => {
      if (manager?.exitedOnItsOwn) askStop("postgres");
    });
    const reason = await stopAsked;

    log(reason === "postgres" ? say.STOP_POSTGRES_DIED : say.STOP_STOPPING);
    await runtime.close();
    runtime = null;
    await manager?.stop();
    manager = null;
    clearStopRequest(layout.stopFile);
    return reason === "postgres" ? 1 : 0;
  } catch (error) {
    // Whatever started is stopped; the error goes to the caller to say.
    await runtime?.close().catch(() => undefined);
    await manager?.stop().catch(() => undefined);
    throw error;
  } finally {
    clearInterval(poll);
    for (const signal of signals) process.off(signal, onSignal);
    process.off("exit", onExit);
    lock.release();
  }
}
