/**
 * Add a mind's data and logic: the form, making the mind (a job the page follows), cleaning up what a failed attempt left,
 * and which of the three steps (who, what they may send, connect their AI) the person is on. The second and third steps
 * are the first-run guide's own components, given this mind's short name.
 */

import { useEffect, useMemo, useState } from "react";
import { createMind } from "../../lib/setup/calls";
import { addProgress, failureWords, hasLeftover, outcomeOf, type AddPhase } from "../../lib/setup/create";
import { detailsBody, newMindForm } from "../../lib/setup/mind";
import { cleanLeftover, getHouseMinds } from "../../lib/views/calls";
import { useRoster } from "../../state/Roster";
import { useResource } from "../../state/useResource";
import { useDoing } from "../settings/useDoing";
import { useJobFollow } from "./useJobFollow";
import { useMindForm } from "./useMindForm";

export function useAddMind() {
  const houseMinds = useResource((signal) => getHouseMinds(signal), []);
  const { home } = useRoster();
  const doing = useDoing();
  const follow = useJobFollow();
  const [phase, setPhase] = useState<AddPhase>("who");
  // The short name the server gave, and the details as sent, for the "made" card and the later steps.
  const [made, setMade] = useState<{ slug: string; name: string; pronouns: string; with: string | null; timezone: string } | null>(null);
  const [cleaned, setCleaned] = useState(false);

  const taken = useMemo(() => (houseMinds.data?.minds ?? []).map((m) => m.hue).filter((h): h is string => Boolean(h)), [houseMinds.data]);
  const mindForm = useMindForm(() => newMindForm([]));
  const form = mindForm.form;
  // The colour the form starts on is one no other mind has, once the others are known (unless the person has chosen already).
  const [chosen, setChosen] = useState(false);
  const { set: setForm } = mindForm;
  useEffect(() => {
    if (!chosen && houseMinds.state === "ready") setForm({ hue: newMindForm(taken).hue });
  }, [chosen, houseMinds.state, taken, setForm]);

  const outcome = outcomeOf(follow.job);
  const name = made?.name ?? form.name.trim();

  async function create(): Promise<void> {
    if (!mindForm.check.ready) return;
    const body = detailsBody(form);
    const answer = await doing.run("create", () => createMind(body));
    if (!answer.ok) return;
    setMade({ slug: answer.value.slug, name: body.name, pronouns: body.pronouns, with: body.with ?? null, timezone: body.timezone });
    setCleaned(false);
    follow.follow(answer.value.job);
    setPhase("creating");
  }

  // The job is over: the rail learns of the new mind; a failed one asks the server what it left behind.
  const failed = outcome === "failed";
  const leftovers = useResource(
    async (signal) => (failed ? (await getHouseMinds(signal)).leftovers : []),
    [failed, cleaned],
  );
  const reloadRoster = home.reload;

  async function clean(): Promise<void> {
    if (!made) return;
    const answer = await doing.run("clean", () => cleanLeftover(made.slug));
    if (!answer.ok) return;
    setCleaned(true);
  }

  return {
    phase,
    progress: addProgress(phase),
    form: { ...mindForm, set: (patch: Parameters<typeof mindForm.set>[0]) => { if ("hue" in patch) setChosen(true); mindForm.set(patch); } },
    taken,
    houseMindsState: houseMinds.state,
    creating: doing.busy === "create",
    error: doing.error,
    create,
    made,
    name,
    job: follow.job,
    stalled: follow.stalledWords,
    outcome,
    failure: follow.job && failed ? failureWords(follow.job, name) : null,
    offerClean: failed && made !== null && hasLeftover(leftovers.data ?? [], made.slug) && !cleaned,
    cleaning: doing.busy === "clean",
    clean,
    cleaned,
    /** Back to the form after a failure (the details are kept). */
    tryAgain: () => { follow.forget(); setMade(null); setCleaned(false); setPhase("who"); },
    /** The job is done and the person goes on to what the mind may send. */
    goOn: () => { reloadRoster(); setPhase("send"); },
    toConnect: () => setPhase("connect"),
    backToSend: () => setPhase("send"),
  };
}
