/**
 * The tick, inside the server's own process. On a VPS a systemd timer starts src/local/daemon-main.ts every thirty
 * minutes; an installed Teiresias has no timer to lean on and runs one process, so this does what the timer does:
 * every half hour, on the half hour, it runs each mind's subconscious tick (src/daemon) and, when every mind got
 * through, writes the heartbeat (heartbeat.ts) the same way the daemon does.
 *
 * Each mind has a mutex: a tick for a mind that is still running (a slow night, a round that began before the last
 * finished) is not started a second time but skipped and said. That is in addition to the lock each tick takes in
 * the mind's own database (daemon/lock.ts), which also keeps this process and a `local:daemon` run from
 * overlapping. A paused mind is not in the roster (daemonRoster), so it is not ticked.
 *
 * A tick that hangs does not freeze the rest. Each tick has a wall-clock limit; when it is reached the tick is
 * cancelled (the signal handed to it is aborted, and the daemon's tick cancellation stops its next statement), that
 * mind is marked failed for the round, and the round finishes without it. The mind's mutex is kept until its work
 * has really settled, so a cancelled tick that is still winding down is not started over. The next round is armed
 * when a round begins, not when it ends, so a slow round never delays the one after it.
 *
 * `status()` is what /health shows: an aggregate only, no mind named and no error text, because /health is public.
 */
import type { Env } from "../types";
import * as say from "../voice/cli";

export const TICK_INTERVAL_MS = 30 * 60_000;
/** The longest a single mind's tick may take before it is cancelled. */
export const TICK_TIMEOUT_MS = 20 * 60_000;
/**
 * How many minds tick at once. Each mind draws from its own pool of up to 5 connections (pool.ts), so a house of many
 * minds ticking all together would pass Postgres's default max_connections of 100 at about 19 minds. The rest wait their
 * turn in the same round.
 */
export const MAX_CONCURRENT_TICKS = 4;

export interface SchedulerStatus {
  /** starting: no round has finished yet; ok: the last round succeeded and is recent; late: nothing has succeeded for over two intervals; failing: the last round had a failure. */
  state: "starting" | "ok" | "late" | "failing";
  intervalMinutes: number;
  /** When the last round finished, and when the last one in which every mind succeeded did. */
  lastRoundAt: string | null;
  lastOkAt: string | null;
  nextRoundAt: string | null;
  /** How many minds are in a tick right now. */
  running: number;
}

export interface RoundResult {
  ticked: string[];
  /** Already in a tick of their own; not started again. */
  skipped: string[];
  failed: string[];
}

/** What a tick that ran out of time is aborted with. */
export class TickTimeout extends Error {
  constructor(readonly limitMs: number) {
    super(`the tick took longer than ${Math.round(limitMs / 60_000)} minutes`);
    this.name = "TickTimeout";
  }
}

export interface SchedulerOptions {
  roster(): Array<{ slug: string; env: Env }>;
  /** Run one mind's tick. `signal` is aborted if it runs out of time; honouring it is what stops the work. */
  tick(env: Env, signal: AbortSignal): Promise<{ ran: boolean }>;
  /** Called after a round in which every mind succeeded. A failure to write it is said, not thrown. */
  beat?(at: Date): Promise<unknown>;
  intervalMs?: number;
  tickTimeoutMs?: number;
  /** How many minds tick at once (default MAX_CONCURRENT_TICKS). */
  maxConcurrent?: number;
  now?: () => number;
  /** What a mind is called in a warning (a person reads them); the slug if not given. */
  label?(slug: string): string;
  log?: (line: string) => void;
  warn?: (line: string) => void;
}

/** Milliseconds from `now` to the next multiple of the interval since the epoch (the half hour, for thirty minutes). */
export function msUntilNextBoundary(now: number, intervalMs: number = TICK_INTERVAL_MS): number {
  return intervalMs - (now % intervalMs);
}

export class Scheduler {
  /** Per mind: resolves when its tick's work has really settled, however the round saw it end. */
  private readonly inFlight = new Map<string, Promise<void>>();
  /** Minds a round has queued but not yet started: a later round must not start them a second time. */
  private readonly waiting = new Set<string>();
  private timer: NodeJS.Timeout | null = null;
  private stopped = true;
  private lastRound: number | null = null;
  private lastOk: number | null = null;
  private lastRoundFailed = false;
  private nextAt: number | null = null;
  private readonly startedAt: number;
  private readonly intervalMs: number;
  private readonly tickTimeoutMs: number;
  private readonly maxConcurrent: number;
  private readonly now: () => number;

  constructor(private readonly options: SchedulerOptions) {
    this.intervalMs = options.intervalMs ?? TICK_INTERVAL_MS;
    this.tickTimeoutMs = options.tickTimeoutMs ?? TICK_TIMEOUT_MS;
    this.maxConcurrent = Math.max(1, Math.floor(options.maxConcurrent ?? MAX_CONCURRENT_TICKS));
    this.now = options.now ?? Date.now;
    this.startedAt = this.now();
  }

  private nameOf(slug: string): string {
    return this.options.label?.(slug) ?? slug;
  }

  status(): SchedulerStatus {
    const now = this.now();
    let state: SchedulerStatus["state"];
    if (this.lastRound === null) state = now - this.startedAt > 2 * this.intervalMs ? "late" : "starting";
    else if (this.lastRoundFailed) state = "failing";
    else state = this.lastOk !== null && now - this.lastOk <= 2 * this.intervalMs ? "ok" : "late";
    const iso = (t: number | null) => (t === null ? null : new Date(t).toISOString());
    return {
      state,
      intervalMinutes: Math.round(this.intervalMs / 60_000),
      lastRoundAt: iso(this.lastRound),
      lastOkAt: iso(this.lastOk),
      nextRoundAt: this.stopped ? null : iso(this.nextAt),
      running: this.inFlight.size,
    };
  }

  /** One mind's tick, held to its time limit. Resolves to how it ended; never rejects. */
  private async tickOne(slug: string, env: Env): Promise<"done" | "failed"> {
    const controller = new AbortController();
    const work = Promise.resolve().then(() => this.options.tick(env, controller.signal));
    // The mutex is released when the work has settled, not when the round gave up on it.
    const settled = work.then(() => undefined, () => undefined).finally(() => this.inFlight.delete(slug));
    this.inFlight.set(slug, settled);

    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), this.tickTimeoutMs);
      // The limit is not what keeps the process alive; the server is.
      timer.unref();
    });
    const outcome = await Promise.race([work.then(() => "done" as const, (error: unknown) => ({ error })), limit]);
    clearTimeout(timer);
    if (outcome === "done") return "done";
    if (outcome === "timeout") {
      controller.abort(new TickTimeout(this.tickTimeoutMs));
      this.options.warn?.(say.CHECK_TIMED_OUT(this.nameOf(slug), Math.round(this.tickTimeoutMs / 60_000)));
      return "failed";
    }
    // The class of the error only: a database error's message can carry more than a log should keep.
    const error = outcome.error;
    this.options.warn?.(say.CHECK_FAILED(this.nameOf(slug), error instanceof Error ? error.name : "error"));
    return "failed";
  }

  /**
   * One round: a tick for every mind in the roster that is not already in one, at most maxConcurrent at a time, then
   * the heartbeat if they all got through. Never throws; what went wrong is in the result and the log.
   */
  async runRound(): Promise<RoundResult> {
    const result: RoundResult = { ticked: [], skipped: [], failed: [] };
    const queue: Array<{ slug: string; env: Env }> = [];
    for (const mind of this.options.roster()) {
      if (this.inFlight.has(mind.slug) || this.waiting.has(mind.slug)) {
        result.skipped.push(mind.slug);
        this.options.warn?.(say.CHECK_SKIPPED(this.nameOf(mind.slug)));
        continue;
      }
      this.waiting.add(mind.slug);
      queue.push(mind);
    }
    const started = queue.length;
    const worker = async (): Promise<void> => {
      for (let mind = queue.shift(); mind; mind = queue.shift()) {
        this.waiting.delete(mind.slug);
        const how = await this.tickOne(mind.slug, mind.env);
        (how === "done" ? result.ticked : result.failed).push(mind.slug);
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.maxConcurrent, queue.length) }, worker));

    const at = this.now();
    this.lastRound = at;
    this.lastRoundFailed = result.failed.length > 0;
    if (started > 0 && result.failed.length === 0 && result.skipped.length === 0) {
      this.lastOk = at;
      try {
        await this.options.beat?.(new Date(at));
      } catch (error) {
        this.options.warn?.(say.HEARTBEAT_NOT_WRITTEN(error instanceof Error ? error.name : "error"));
      }
    }
    this.options.log?.(say.CHECK_ROUND(result.ticked.length, result.skipped.length, result.failed.length));
    return result;
  }

  /** Begin: the first round after `firstDelayMs` (when the heartbeat is stale, to catch up), then on the interval's boundaries. */
  start(firstDelayMs: number | null = null): void {
    if (!this.stopped) return;
    this.stopped = false;
    const arm = (delay: number): void => {
      this.nextAt = this.now() + delay;
      this.timer = setTimeout(() => {
        // The next round is armed first: how long this one takes does not move it.
        if (!this.stopped) arm(msUntilNextBoundary(this.now(), this.intervalMs));
        void this.runRound();
      }, delay);
      this.timer.unref();
    };
    arm(firstDelayMs ?? msUntilNextBoundary(this.now(), this.intervalMs));
  }

  /** Stop beginning rounds and wait (up to `waitMs`) for the ticks that are running. */
  async stop(waitMs = 30_000): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.nextAt = null;
    if (this.inFlight.size === 0) return;
    let giveUp: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.allSettled([...this.inFlight.values()]),
      new Promise((resolve) => {
        giveUp = setTimeout(resolve, waitMs);
      }),
    ]);
    clearTimeout(giveUp);
  }
}
