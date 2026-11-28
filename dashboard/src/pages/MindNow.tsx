/**
 * A mind's Now (/minds/:slug/now), level 2. The body is pages/NowBody.tsx, shared with a mind's own view.
 */

import { mindPath } from "../lib/routes";
import { MindPage } from "../shell/MindPage";
import { NowBody } from "./NowBody";

export default function MindNow() {
  return (
    <MindPage view="mindNow">
      {(card) => (
        <NowBody
          source={{ kind: "house", slug: card.slug }}
          name={card.mind.name}
          pronouns={card.mind.pronouns}
          up={mindPath(card.slug, "self")}
          down={mindPath(card.slug, "rising")}
        />
      )}
    </MindPage>
  );
}
