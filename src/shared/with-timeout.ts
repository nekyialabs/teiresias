/**
 * A deadline for a call that may hang. Shared by the Workers AI embedder
 * (src/shared/embedding-providers.ts) and the daemon's text voices
 * (src/daemon/text-model.ts), so none of them has to import another's SDK to
 * get it.
 */

/** How long one text-generation call may take; daemon/text-model.ts keeps this deadline for Workers AI. */
export const GENERATION_TIMEOUT_MS = 20000;

/**
 * Race a call against a deadline, and clear the deadline when the call
 * settles. An uncleared timer is a live handle: the short-lived daemon tick
 * process stayed up for the rest of it (EMBEDDING_TIMEOUT_MS, ~10 s) after a
 * tick that embedded anything, long after its work and pools were done.
 */
export async function withTimeout<T>(p: Promise<T>, ms: number, label: string, controller?: AbortController): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`${label} timed out after ${ms}ms`);
      // Settle the deadline first, then stop its producer with the same reason.
      reject(error);
      controller?.abort(error);
    }, ms);
  });
  try {
    return await Promise.race([p, deadline]);
  } finally {
    clearTimeout(timer);
  }
}
