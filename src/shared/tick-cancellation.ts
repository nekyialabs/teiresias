import { AsyncLocalStorage } from "node:async_hooks";

// A tick's cancellation belongs to its async call tree, not to a shared pool:
// another tenant or an ordinary HTTP request must remain unaffected.
const tickSignal = new AsyncLocalStorage<AbortSignal>();
export class DaemonLockLost extends Error {
  constructor(cause: Error) { super(`daemon lock lost: ${cause.message}`, { cause }); this.name = "DaemonLockLost"; }
}
export function assertTickHeld(): void { tickSignal.getStore()?.throwIfAborted(); }
/** The cancellation of the tick this call is part of, if any: the caller's, so a tick can be cancelled from outside. */
export function currentTickSignal(): AbortSignal | undefined { return tickSignal.getStore(); }
export function withTickCancellation<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  return tickSignal.run(signal, work);
}

/** Fence statements and commits, but permit transaction rollback after loss. */
export function assertTickQuery(sql: string): void {
  if (/^\s*ROLLBACK(?:\s+TO(?:\s+SAVEPOINT)?\s+[a-zA-Z_][a-zA-Z0-9_]*)?\s*;?\s*$/.test(sql.toUpperCase())) return;
  assertTickHeld();
}
