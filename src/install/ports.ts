/**
 * Choosing a port on the loopback address: the one that was used last if it is free, else the first free one in a
 * range. Whether a port is free is a question put to the OS (can this process listen on it), asked through a
 * function so the choice can be tested without one.
 */
import net from "node:net";

import { PortTakenError } from "./postgres";
import * as say from "../voice/cli";

export type PortProbe = (port: number) => Promise<boolean>;

/** Can something listen on 127.0.0.1:port right now. */
export const loopbackPortIsFree: PortProbe = (port) =>
  new Promise((resolve) => {
    const probe = net.createServer();
    probe.once("error", () => resolve(false));
    probe.listen({ port, host: "127.0.0.1", exclusive: true }, () => probe.close(() => resolve(true)));
  });

export class NoFreePortError extends Error {}

/**
 * `preferred` when it is free, else the first free port from `first` to `last`. `avoid` ports are never chosen
 * (the other half of the pair being chosen, say).
 */
export async function choosePort(
  options: { preferred?: number | null; first: number; last: number; avoid?: readonly number[] },
  isFree: PortProbe = loopbackPortIsFree,
): Promise<number> {
  const avoid = new Set(options.avoid ?? []);
  const { preferred } = options;
  if (preferred && !avoid.has(preferred) && (await isFree(preferred))) return preferred;
  for (let port = options.first; port <= options.last; port++) {
    if (port === preferred || avoid.has(port)) continue;
    if (await isFree(port)) return port;
  }
  throw new NoFreePortError(say.NO_FREE_PORT(options.first, options.last));
}

/** Where Postgres is looked for first (an unusual range, clear of the default 5432 and its neighbours) and where the server is. */
export const PG_PORTS = { first: 54400, last: 54499 } as const;
export const SERVER_PORTS = { preferred: 8797, first: 8798, last: 8899 } as const;

/** A listen that failed because something else holds the port. */
export const isPortTaken = (error: unknown): boolean =>
  error instanceof PortTakenError || (error as NodeJS.ErrnoException | null)?.code === "EADDRINUSE";

/**
 * Choose a port and try something on it; if it turns out to be taken (a port that was free a moment ago can be taken
 * by the time it is listened on), choose another, avoiding the first, and try once more. Any other failure, and a
 * second bind failure, go to the caller.
 */
export async function withFreePort<T>(
  choose: (avoid: number[]) => Promise<number>,
  attempt: (port: number) => Promise<T>,
): Promise<{ port: number; value: T }> {
  const first = await choose([]);
  try {
    return { port: first, value: await attempt(first) };
  } catch (error) {
    if (!isPortTaken(error)) throw error;
  }
  const second = await choose([first]);
  return { port: second, value: await attempt(second) };
}
