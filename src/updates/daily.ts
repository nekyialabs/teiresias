/**
 * The daily look: a house-level job, beside the tick (src/local/scheduler.ts) and not part of it, because it belongs to
 * the house and not to any mind. Every few minutes it asks whether a look is due (Updates.dueForDailyLook) and, when it
 * is, looks, pull only. It is due about once a day (the time after each look is a day plus a random part, so houses do
 * not ask the host at the same minute), never while the switch is off, no host is named, the house is being set up or an
 * update is running. A look that fails is a look that is said, not a job that dies.
 */
import type { Updates } from "./updates";

export const POLL_MS = 10 * 60_000;

export class DailyLook {
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly updates: Updates,
    private readonly options: { pollMs?: number; warn?: (line: string) => void } = {},
  ) {}

  /** Begin polling. A house that has never looked is given a first look at a random time soon. */
  start(): void {
    if (this.timer) return;
    try {
      this.updates.scheduleFirstLookIfNone();
    } catch (error) {
      this.options.warn?.(`updates: the first look could not be scheduled (${error instanceof Error ? error.name : "error"})`);
    }
    this.timer = setInterval(() => void this.tick(), this.options.pollMs ?? POLL_MS);
    // The server is what keeps the process alive, not this.
    this.timer.unref();
  }

  /** One poll: a look if one is due. Resolves to whether one was made. Never rejects. */
  async tick(): Promise<boolean> {
    try {
      if (!this.updates.dueForDailyLook()) return false;
      await this.updates.look("daily");
      return true;
    } catch (error) {
      this.options.warn?.(`updates: the daily look failed (${error instanceof Error ? error.name : "error"})`);
      return false;
    }
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
