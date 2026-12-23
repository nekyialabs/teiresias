/**
 * Gauge: the depth gauge on the left of a mind. A mind is one place you go down through, and the gauge says
 * where you are on the way: a mark for each level, the name in small capitals, and a whisper under it (a line
 * in the mind's own serif that says what is down there now). The level you are on is lit in the mind's colour.
 *
 *   <Gauge levels={[{ id: "self", label: "Self", whisper: "who they are", to: "/minds/WREN", current: true }, …]}
 *          side={{ label: "Their settings →", to: "/minds/WREN/settings" }} />
 *
 * The mind's colour comes from the element round it (--mind, lib/hues.ts). A whisper that is an empty string is
 * left out. On a tablet the gauge lies down as a row of names and the whispers go; on a phone it is a bar fixed at the
 * foot of the screen, the level you are on lit, and the side link sits at the top of the page instead.
 */

import { Link } from "react-router-dom";
import { cx } from "./basics";

export interface GaugeLevel {
  id: string;
  label: string;
  /** What is down there now, in a few words; "" says nothing. */
  whisper: string;
  to: string;
  /** The level the page is on. */
  current?: boolean;
  /** The floor's mark is square: it is the plain place, not another level of the mind. */
  floor?: boolean;
}

export function Gauge({ levels, side, label = "Depth" }: {
  levels: GaugeLevel[];
  /** A link under the levels, apart from them (a mind's settings). */
  side?: { label: string; to: string };
  label?: string;
}) {
  return (
    <>
    {side && <Link className="gauge-side-phone" to={side.to}>{side.label}</Link>}
    <nav className="gauge" aria-label={label}>
      {levels.map((level) => (
        <Link key={level.id} className="lv" to={level.to} aria-current={level.current ? "location" : undefined}>
          <span className={cx("mk", level.floor && "floor")} aria-hidden="true" />
          <span>
            <span className="nm">{level.label}</span>
            {level.whisper && <span className="wh">{level.whisper}</span>}
          </span>
        </Link>
      ))}
      {side && <Link className="side" to={side.to}>{side.label}</Link>}
    </nav>
    </>
  );
}
