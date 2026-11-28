/**
 * One subconscious tick per mind at a time.
 *
 * The daemon is a fresh process every 30 minutes, and /process + /api/process
 * can trigger a tick from the HTTP service at any moment. Nothing stopped two
 * of those overlapping on the same mind: two consolidations, two drive ticks,
 * two mood_log rows for one moment. A Postgres advisory lock on the mind's own
 * database makes the overlap impossible across processes.
 *
 * Advisory locks are SESSION-scoped: taken and released on one connection,
 * and dropped by the server if that connection dies. With pooled connections
 * that means a dedicated client is checked out and held for the whole tick —
 * never dbOf(env), whose statements land on whichever pooled client is free.
 */

import type { Pool, PoolClient } from "pg";

import type { Env } from "../types";
import { getPool } from "../pool";
import { assertTickHeld, currentTickSignal, DaemonLockLost, withTickCancellation } from "../shared/tick-cancellation";

// Fixed key for "the subconscious tick" — ASCII "MINDTICK" as a bigint.
// Each tenant has its own database and advisory locks are per-database, so
// one key serves every mind without them blocking each other.
const DAEMON_LOCK_KEY = "5569068469599159115";

type ClientSource = Pick<Pool, "connect">;

// A half-open connection (peer gone, no FIN/RST) raises neither 'error' nor
// 'end', so loss detection needs two nudges. TCP keepalive on the lock's own
// socket (not the shared pool's) makes the kernel notice a dead peer, and a
// cheap SELECT 1 every minute makes the client notice a dead session even
// where the socket looks alive. A heartbeat that fails or stalls is a loss.
const KEEPALIVE_INITIAL_DELAY_MS = 10_000;
const HEARTBEAT_MS = 60_000;
const HEARTBEAT_TIMEOUT_MS = 10_000;

/** Turn on TCP keepalive for this client's socket; a no-op on test doubles. */
function keepSocketAlive(client: PoolClient): void {
  const stream = (client as { connection?: { stream?: { setKeepAlive?: (on: boolean, delay: number) => void } } }).connection?.stream;
  stream?.setKeepAlive?.(true, KEEPALIVE_INITIAL_DELAY_MS);
}

export interface DaemonLock {
  readonly signal: AbortSignal;
  /** Treat the lock as lost because the tick is being cancelled from outside: fence its statements and drop the session. */
  abort(reason: Error): void;
  release(): Promise<void>;
}

/**
 * Try to take the tick lock. Returns null (without waiting) when another
 * session holds it. The returned lock owns a checked-out client until release.
 */
export async function tryDaemonLock(pool: ClientSource): Promise<DaemonLock | null> {
  const client: PoolClient = await pool.connect();
  // pg-pool drops its own idle 'error' listener while a client is checked
  // out, and this one sits idle between statements for the whole tick —
  // every LLM and embedding wait. A connection dropped then (server restart,
  // pg_terminate_backend on a lock that looks stuck, a network blip) emits
  // 'error' on the client, and with no listener Node throws it as an
  // uncaught exception: the whole process dies, every mind's tick with it.
  // The server has already dropped the session's advisory lock by then, so
  // all there is to do is note it and discard the connection on release.
  let lost: Error | undefined;
  const controller = new AbortController();
  const onError = (error: Error) => {
    if (lost) return;
    lost = error;
    controller.abort(new DaemonLockLost(error));
    console.error(`daemon lock connection lost mid-tick (lock no longer held): ${error.message}`);
  };
  client.on("error", onError);
  const onEnd = () => onError(new Error("lock session ended"));
  client.on("end", onEnd);
  keepSocketAlive(client);
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  const stopHeartbeat = () => { if (heartbeat) clearInterval(heartbeat); heartbeat = undefined; };
  const giveBack = (destroy?: Error | boolean) => {
    stopHeartbeat();
    client.removeListener("error", onError);
    client.removeListener("end", onEnd);
    client.release(destroy);
  };

  let acquired = false;
  try {
    const result = await client.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_lock($1::bigint) AS locked",
      [DAEMON_LOCK_KEY]
    );
    acquired = result.rows[0]?.locked === true;
  } catch (error) {
    giveBack(error instanceof Error ? error : true);
    throw error;
  }
  if (!acquired) {
    giveBack(lost);
    return null;
  }
  // The pool ends a transaction left open and silent for IDLE_IN_TRANSACTION_TIMEOUT_MS (src/pool.ts).
  // This session never opens one - it sits between single statements for the whole tick - but it is the
  // one session whose loss costs the mind its night, so it is told so: no idle timeout of any kind
  // applies to it while it holds the lock (the unlock RESETs it to the pool's setting).
  try {
    await client.query("SELECT set_config('idle_in_transaction_session_timeout', $1, false)", ["0"]);
  } catch (error) {
    // The lock goes with the connection.
    giveBack(error instanceof Error ? error : true);
    throw error;
  }
  // Idle between statements for the whole tick, so probe it. unref: the
  // heartbeat must never be what keeps the process alive.
  heartbeat = setInterval(() => {
    if (lost) return stopHeartbeat();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stalled = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error("lock heartbeat timed out")), HEARTBEAT_TIMEOUT_MS);
    });
    Promise.race([client.query("SELECT 1"), stalled])
      .catch((error) => { onError(error instanceof Error ? error : new Error(String(error))); stopHeartbeat(); })
      .finally(() => clearTimeout(timer));
  }, HEARTBEAT_MS);
  heartbeat.unref?.();
  let released = false;
  return {
    signal: controller.signal,
    abort(reason: Error) {
      if (!lost) lost = reason;
      if (!controller.signal.aborted) controller.abort(reason);
    },
    async release() {
      if (released) return;
      released = true;
      // A dead connection cannot unlock and must not go back to the pool.
      if (lost) {
        giveBack(lost);
        return;
      }
      try {
        await client.query("SELECT pg_advisory_unlock($1::bigint)", [DAEMON_LOCK_KEY]);
        // RESET, not set_config(..., NULL): that is a no-op, and the connection would go back to the pool with no
        // idle limit. RESET returns the session to what the pool started it with.
        await client.query("RESET idle_in_transaction_session_timeout");
        giveBack();
      } catch (error) {
        // Could not unlock cleanly: destroy the connection instead, which
        // ends the session and so drops the lock server-side. Returning it
        // to the pool would leave the mind locked until the client idled out.
        console.error(`daemon lock unlock failed, dropping connection: ${error}`);
        giveBack(true);
      }
    },
  };
}

/**
 * Run `work` under the mind's tick lock. Resolves { ran: false } without
 * running it when another tick holds the lock.
 *
 * The fence is CLIENT-SIDE and there is no fencing token. On lock loss this
 * rejects and releases at once, but work() is not interrupted: model calls
 * already in flight (text 20 s, embedding provider timeouts) run to their own
 * deadline, because this branch does not hand them the signal. What stops
 * their effects is the pool: any statement issued after the loss is refused
 * (src/pool.ts). A statement already sent when the lock dropped still
 * completes and returns its result, and the server cannot tell a stale
 * holder's write from a live one, so another tick may overlap with that one
 * in-flight statement.
 */
/** How long a tick that was cancelled from outside is given to finish what it is doing before it is let go of. */
export const CANCEL_SETTLE_MS = 120_000;

export async function withDaemonLock(
  env: Env,
  work: () => Promise<void>,
  pool?: ClientSource,
  options: { settleMs?: number } = {}
): Promise<{ ran: boolean }> {
  const connectionString = env.POSTGRES?.connectionString;
  // No Postgres behind the env: nothing to lock on, run as before.
  if (!pool && !connectionString) {
    await work();
    return { ran: true };
  }
  const lock = await tryDaemonLock(pool ?? getPool(connectionString!));
  if (!lock) {
    // Six minds tick in one daemon process; name the one that skipped.
    const mind = env.MIND_TENANT_SLUG ?? "default";
    console.log(`subconscious tick skipped for ${mind}: another tick holds this mind's lock`);
    return { ran: false };
  }
  let onAbort: () => void = () => {};
  const stopped = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(lock.signal.reason);
    if (lock.signal.aborted) onAbort();
    else lock.signal.addEventListener("abort", onAbort, { once: true });
  });
  // A cancellation handed in from outside (the in-process scheduler's time limit) is the same thing to this tick as a
  // lost lock: its statements are fenced and the session is dropped when it is released.
  const outer = currentTickSignal();
  let cancelledFromOutside = false;
  const cancelFromOutside = () => {
    cancelledFromOutside = true;
    lock.abort(outer?.reason instanceof Error ? outer.reason : new Error("the tick was cancelled"));
  };
  if (outer?.aborted) cancelFromOutside();
  else outer?.addEventListener("abort", cancelFromOutside, { once: true });
  let running: Promise<unknown> = Promise.resolve();
  try {
    return await withTickCancellation(lock.signal, async () => {
      running = Promise.resolve().then(() => { assertTickHeld(); return work(); });
      await Promise.race([running, stopped]);
      assertTickHeld();
      return { ran: true };
    });
  } finally {
    lock.signal.removeEventListener("abort", onAbort);
    outer?.removeEventListener("abort", cancelFromOutside);
    // A tick cancelled from outside stops at its next statement, but what it is doing now (a model call) runs on to its
    // own deadline. Its caller is not told it is over, and the lock is not let go of, until that has finished or this
    // much time has passed (said, if it has not): a new tick for the mind is not started on top of it.
    if (cancelledFromOutside) {
      const settleMs = options.settleMs ?? CANCEL_SETTLE_MS;
      let giveUp: ReturnType<typeof setTimeout> | undefined;
      const outcome = await Promise.race([
        running.then(() => "settled" as const, () => "settled" as const),
        new Promise<"late">((resolve) => { giveUp = setTimeout(() => resolve("late"), settleMs); }),
      ]);
      clearTimeout(giveUp);
      if (outcome === "late") {
        console.error(`cancelled subconscious tick for ${env.MIND_TENANT_SLUG ?? "default"} is still running after ${Math.round(settleMs / 1000)} s; letting go of it`);
      }
    }
    await lock.release();
  }
}
