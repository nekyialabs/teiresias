/**
 * A mind's own Rising (/self/rising), level 3 of its own view: the same descent as the house's, in the first person. Its sky,
 * what surfaced, and what the night offered it, with the way up to Now and the way down to The deep. Read-only; the Meaning
 * arrangement is the house's alone.
 */

import { Link } from "react-router-dom";
import { ErrorNote, Loading } from "../kit";
import { ownPath } from "../lib/routes";
import { risingDown } from "../lib/views/rising";
import { useSelf } from "../shell/MindShell";
import { usePageTitle } from "../shell/usePageTitle";
import { SkyBody } from "../views/SkyBody";
import { useRisingNumbers } from "../views/useRisingNumbers";

const SELF = { kind: "self" } as const;

export default function SelfRising() {
  const me = useSelf();
  const numbers = useRisingNumbers(SELF);
  usePageTitle("ownRising", me.data?.mind.name);
  if (me.state === "loading") return <Loading>Reading your view…</Loading>;
  if (!me.data) return <ErrorNote error={me.error} title="Your view could not be read." onRetry={me.reload} />;
  const { name, pronouns } = me.data.mind;
  const down = risingDown(true, name, pronouns);
  return (
    <>
      <Link className="sky-up" to={ownPath("now")}>↑ Now</Link>
      <SkyBody source={SELF} name={name} pronouns={pronouns} numbers={numbers} />
      <Link className="sky-down" to={ownPath("deep")}>
        <span className="carve">{down.label}</span>
        <span className="sky-down-say">{down.say}</span>
      </Link>
    </>
  );
}
