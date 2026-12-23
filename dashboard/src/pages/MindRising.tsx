/**
 * A mind's Rising (/minds/:slug/rising), level 3: their sky in the shade, what surfaced, and what the night offered them. The
 * body is views/SkyBody.tsx, shared with a mind's own view; this page puts it in the descent, with the way up to Now over
 * it and the way down to The deep under it.
 */

import { Link, useParams } from "react-router-dom";
import { floorPath, mindPath } from "../lib/routes";
import { risingDown, risingWhisper } from "../lib/views/rising";
import { MindPage } from "../shell/MindPage";
import { useRoster } from "../state/Roster";
import { SkyBody } from "../views/SkyBody";
import { useRisingNumbers } from "../views/useRisingNumbers";

export default function MindRising() {
  const { slug } = useParams();
  const card = useRoster().find(slug);
  const numbers = useRisingNumbers(card ? { kind: "house", slug: card.slug } : null);
  return (
    <MindPage view="mindRising" whispers={{ rising: risingWhisper(numbers) }}>
      {(shown) => {
        const down = risingDown(false, shown.mind.name, shown.mind.pronouns);
        return (
          <>
            <Link className="sky-up" to={mindPath(shown.slug, "now")}>↑ Now</Link>
            <SkyBody
              source={{ kind: "house", slug: shown.slug }}
              name={shown.mind.name}
              pronouns={shown.mind.pronouns}
              links={{ database: floorPath(shown.slug, "records"), settings: mindPath(shown.slug, "settings") }}
              numbers={numbers}
            />
            <Link className="sky-down" to={mindPath(shown.slug, "deep")}>
              <span className="carve">{down.label}</span>
              <span className="sky-down-say">{down.say}</span>
            </Link>
          </>
        );
      }}
    </MindPage>
  );
}
