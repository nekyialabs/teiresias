/**
 * Step 6's data and logic (and the middle step of Add a mind): what a mind may send out of the house. Reads the mind's
 * four outward switches and flips one at a time through the same call the Settings page uses. They start as the server
 * has them (off); nothing here turns one on by itself. The mind is told at its next landing.
 */

import { useState } from "react";
import { getSetupState } from "../../lib/setup/calls";
import { consentRows } from "../../lib/setup/consent";
import { getMindDetail, setSwitch } from "../../lib/views/calls";
import { useResource } from "../../state/useResource";
import { useDoing } from "../settings/useDoing";

export function useConsentStep(slug: string, onReviewed: () => Promise<void> | void) {
  const detail = useResource((signal) => getMindDetail(slug, signal), [slug]);
  // Whether a Cloudflare account is saved, so a switch turned on can say it has nothing to send to yet.
  const setup = useResource((signal) => getSetupState(signal), []);
  const doing = useDoing();
  // The state of each switch as the server last said it (a flip is not shown until the server has said it took).
  const [seen, setSeen] = useState<Record<string, boolean>>({});

  const rows = consentRows(detail.data?.switches ?? null).map((row) => ({ ...row, on: seen[row.key] ?? row.on }));

  async function flip(key: string, on: boolean): Promise<void> {
    const answer = await doing.run(key, () => setSwitch(slug, key, on));
    if (!answer.ok || !answer.value.switch) return;
    setSeen((s) => ({ ...s, [key]: answer.value.switch!.on }));
  }

  async function review(): Promise<void> {
    await doing.run("review", async () => void (await onReviewed()));
  }

  return {
    state: detail.state,
    loadError: detail.error,
    reloadMind: detail.reload,
    mindName: detail.data?.name ?? null,
    rows,
    cloudflareConfigured: setup.data?.cloudflare.configured ?? null,
    busy: doing.busy,
    error: doing.error,
    flip,
    review,
  };
}
