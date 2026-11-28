/**
 * Step 7's data and logic (and the last step of Add a mind): make a connector for the app the person picks, hold its
 * secret only until they say they have it, and watch the mind's connectors to see when the app first calls. The secret
 * is held in the same `SecretState` the Settings page uses: from the server's answer to the person saying they have
 * it, and nowhere else.
 */

import { useEffect, useState } from "react";
import { CONNECT_APPS, POLL_EVERY_MS, POLL_FOR_MS, isConnectApp, waitState, type ConnectApp } from "../../lib/setup/connect";
import { createConnector, getMindDetail } from "../../lib/views/calls";
import { dismissSecret, noSecret, revealSecret, secretOf, snippetOf, type SecretState } from "../../lib/views/settings";
import { useResource } from "../../state/useResource";
import { useDoing } from "../settings/useDoing";

export function useConnectStep(slug: string) {
  const detail = useResource((signal) => getMindDetail(slug, signal), [slug]);
  const doing = useDoing();
  const [app, setApp] = useState<ConnectApp>(CONNECT_APPS[0].app);
  const [secret, setSecret] = useState<SecretState>(noSecret);
  const [since] = useState(() => Date.now());

  const connectors = detail.data?.connectors ?? [];
  const wait = waitState(connectors);
  const showing = secret.phase === "shown";

  // While a connector exists and no app has called, ask now and then; stop after a while, quietly.
  const { reload } = detail;
  useEffect(() => {
    if (wait !== "waiting") return;
    const timer = window.setInterval(() => {
      if (Date.now() - since > POLL_FOR_MS) return window.clearInterval(timer);
      if (document.visibilityState === "visible") reload();
    }, POLL_EVERY_MS);
    return () => window.clearInterval(timer);
  }, [wait, reload, since]);

  async function make(): Promise<void> {
    const answer = await doing.run("make", () => createConnector(slug, app, ""));
    if (!answer.ok) return;
    setSecret(revealSecret(answer.value, "created") ?? noSecret);
    reload();
  }

  // Who called last: the live connector whose app was heard from most recently (for the ending: "first call from Claude Desktop").
  const called = connectors
    .filter((c) => !c.revokedAt && c.lastUsedAt)
    .sort((a, b) => Date.parse(b.lastUsedAt ?? "") - Date.parse(a.lastUsedAt ?? ""))[0];

  return {
    lastCall: called ? { app: called.app, at: called.lastUsedAt } : null,
    loading: detail.state === "loading",
    loadError: detail.state === "error" ? detail.error : null,
    name: detail.data?.name ?? null,
    app,
    pick: (next: string) => { if (isConnectApp(next)) setApp(next); },
    wait,
    liveCount: connectors.filter((c) => !c.revokedAt).length,
    secret,
    showing,
    secretText: secretOf(secret),
    snippetText: snippetOf(secret),
    /** The person has it: the secret leaves the page. */
    haveIt: () => setSecret((s) => dismissSecret(s)),
    make,
    makingAnother: () => setSecret(noSecret),
    busy: doing.busy !== null,
    error: doing.error,
    retry: reload,
  };
}
