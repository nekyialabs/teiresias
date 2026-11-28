/**
 * A mind's own deep (/self/deep), level 4 of its own view: the same descent as the house's, in the first person.
 */

import { ErrorNote, Loading } from "../kit";
import { ownPath } from "../lib/routes";
import { loadDeep } from "../lib/views/deepSource";
import { useSelf } from "../shell/MindShell";
import { usePageTitle } from "../shell/usePageTitle";
import { LIVE_MS, useResource } from "../state/useResource";
import { DeepBody } from "./DeepBody";

export default function SelfDeep() {
  const me = useSelf();
  usePageTitle("ownDeep", me.data?.mind.name);
  const deep = useResource((signal) => loadDeep({ kind: "self" }, signal), [], { everyMs: LIVE_MS });
  if (me.state === "loading") return <Loading>Reading your view…</Loading>;
  if (!me.data) return <ErrorNote error={me.error} title="Your view could not be read." onRetry={me.reload} />;
  const { name, pronouns, timezone } = me.data.mind;
  return (
    <DeepBody
      deep={deep}
      who={{ you: true, name, pronouns }}
      timezone={timezone}
      title="What is quiet in you."
      up={ownPath("rising")}
      down={{ to: ownPath("self"), label: "Back up to yourself ↑", line: "Who you are, as you are kept here." }}
    />
  );
}
