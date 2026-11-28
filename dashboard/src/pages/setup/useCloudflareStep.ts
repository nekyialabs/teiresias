/**
 * Step 4's data and logic: a Cloudflare account, optional. Test what is typed (or what is saved), save it, or skip.
 * The token is held in the form only until it is saved, and is never read back: after a save the page knows only
 * that an account is saved.
 */

import { useState } from "react";
import { markProgress, saveCloudflare, testCloudflare } from "../../lib/setup/calls";
import { checkCloudflareForm, restartWords, type CloudflareTest } from "../../lib/setup/cloudflare";
import type { SetupState } from "../../lib/setup/state";
import type { GuideHandle } from "./guideHandle";
import { useDoing } from "../settings/useDoing";

export function useCloudflareStep(state: SetupState | null, onDone: () => void, guide: GuideHandle) {
  const doing = useDoing();
  const [accountId, setAccountId] = useState("");
  const [apiToken, setApiToken] = useState("");
  const [replacing, setReplacing] = useState(false);
  const [tested, setTested] = useState<CloudflareTest | null>(null);
  const [savedNow, setSavedNow] = useState(false);
  const [restart, setRestart] = useState<string | null>(null);

  const check = checkCloudflareForm({ accountId, apiToken });
  /** An account is saved already (before this visit, or just now) and the person is not replacing it. */
  const saved = (state?.cloudflare.configured === true || savedNow) && !replacing;
  const typedAny = accountId.trim() !== "" || apiToken.trim() !== "";

  async function test(): Promise<void> {
    setTested(null);
    // Typed values are tested as they are; with nothing typed the server tests what was saved.
    const answer = await doing.run("test", () => testCloudflare(saved ? undefined : { accountId, apiToken }));
    if (answer.ok) setTested(answer.value);
  }

  /** Save what is typed. True when it was saved. */
  async function save(): Promise<boolean> {
    if (!check.ready) return false;
    const answer = await doing.run("save", () => saveCloudflare(accountId, apiToken));
    if (!answer.ok || !answer.value.saved) return false;
    // The token leaves the form the moment it is saved.
    setApiToken("");
    setAccountId("");
    setSavedNow(true);
    setReplacing(false);
    setRestart(restartWords(answer.value.restartNeeded));
    guide.reload();
    return true;
  }

  async function saveAndContinue(): Promise<void> {
    if (saved && !typedAny) return onDone();
    if (await save()) onDone();
  }

  async function skip(): Promise<void> {
    const answer = await doing.run("skip", () => markProgress("cloudflare-skipped"));
    if (!answer.ok) return;
    guide.apply(answer.value);
    onDone();
  }

  return {
    accountId,
    setAccountId: (v: string) => { setAccountId(v); setTested(null); },
    apiToken,
    setApiToken: (v: string) => { setApiToken(v); setTested(null); },
    check,
    saved,
    replacing,
    replace: () => { setReplacing(true); setTested(null); },
    canSave: state?.cloudflare.canSave !== false,
    tested,
    restart,
    busy: doing.busy,
    error: doing.error,
    test,
    save,
    saveAndContinue,
    skip,
    canTest: saved || check.ready,
  };
}
