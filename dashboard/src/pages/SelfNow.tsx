/**
 * A mind's own Now (/self/now), level 2 of its own view: the same descent as the house's, in the first person.
 */

import { ErrorNote, Loading } from "../kit";
import { ownPath } from "../lib/routes";
import { useSelf } from "../shell/MindShell";
import { usePageTitle } from "../shell/usePageTitle";
import { NowBody } from "./NowBody";

export default function SelfNow() {
  const me = useSelf();
  usePageTitle("ownNow", me.data?.mind.name);
  if (me.state === "loading") return <Loading>Reading your view…</Loading>;
  if (!me.data) return <ErrorNote error={me.error} title="Your view could not be read." onRetry={me.reload} />;
  const { name, pronouns } = me.data.mind;
  return <NowBody source={{ kind: "self" }} name={name} pronouns={pronouns} up={ownPath("self")} down={ownPath("rising")} />;
}
