import type { Env } from "../types";

export interface ScheduledWorkerModule {
  scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void>;
}

/** Log a scheduled failure without converting it into success. */
export async function scheduledTask(
  label: string,
  promise: Promise<unknown>,
  log: (message: string) => void = console.error,
): Promise<void> {
  try {
    await promise;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    log(`${label} failed: ${detail}`);
    throw error;
  }
}

export async function runLocalScheduledTick(
  worker: ScheduledWorkerModule,
  env: Env,
  scheduledTime = Date.now(),
): Promise<void> {
  const pending: Promise<unknown>[] = [];
  const context = {
    waitUntil(promise: Promise<unknown>) {
      pending.push(Promise.resolve(promise));
    },
    passThroughOnException() {},
    props: {},
  } as unknown as ExecutionContext;
  const event = {
    scheduledTime,
    cron: "*/30 * * * *",
    type: "scheduled",
    noRetry() {},
  } as unknown as ScheduledEvent;

  await worker.scheduled(event, env, context);
  const results = await Promise.allSettled(pending);
  const failures = results
    .filter((result): result is PromiseRejectedResult => result.status === "rejected")
    .map(({ reason }) => reason);
  if (failures.length) {
    throw new AggregateError(failures, `${failures.length} local Mind scheduled task(s) failed`);
  }
}
