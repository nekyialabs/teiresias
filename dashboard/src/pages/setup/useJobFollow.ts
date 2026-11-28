/**
 * Follow a job the server is running (making a mind, here) until it is over: ask after it a second at a time, a little
 * longer after each failure to reach the server, and say plainly when the page has lost touch or the server has
 * forgotten it. The same rules the delete in Settings follows (lib/views/settings.ts `pollDelay`, `POLL_GIVE_UP`,
 * `keepPolling`).
 */

import { useEffect, useState } from "react";
import { isApiError } from "../../lib/apiCore";
import { LOST_TOUCH_WORDS, POLL_GIVE_UP, keepPolling, pollDelay, type JobView } from "../../lib/views/settings";
import { getJob } from "../../lib/views/calls";

export type Stalled = "forgotten" | "silent" | "unnamed" | null;

export function useJobFollow() {
  const [job, setJob] = useState<JobView | null>(null);
  const [stalled, setStalled] = useState<Stalled>(null);
  const [failures, setFailures] = useState(0);

  const id = job?.id;
  const running = keepPolling(job) && id !== undefined;

  useEffect(() => {
    if (!id || !running || stalled) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const next = await getJob(id, controller.signal);
        if (controller.signal.aborted) return;
        setFailures(0);
        if (next) setJob(next);
        else setStalled("forgotten");
      } catch (failure) {
        if (controller.signal.aborted) return;
        if (isApiError(failure) && failure.kind === "not_found") setStalled("forgotten");
        else if (failures + 1 >= POLL_GIVE_UP) setStalled("silent");
        else setFailures((n) => n + 1);
      }
    }, pollDelay(failures));
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
    // `job` itself (not just its id) moves the timer on: each answer schedules the next.
  }, [job, id, running, stalled, failures]);

  return {
    job,
    stalled,
    /** Begin following. A job the server did not name cannot be followed. */
    follow: (next: JobView | null) => {
      setFailures(0);
      setStalled(next ? null : "unnamed");
      setJob(next);
    },
    forget: () => {
      setJob(null);
      setStalled(null);
    },
    stalledWords: stalled === "silent" ? LOST_TOUCH_WORDS
      : stalled === "forgotten" ? "The server no longer remembers this job. Go back to your minds to see whether the mind was made."
      : stalled === "unnamed" ? "The server took the request but did not say how it is going, so this page cannot follow it. Go back to your minds to see whether the mind was made."
      : null,
  };
}
