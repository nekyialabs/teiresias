/**
 * A mind's Self (/minds/:slug), level 1, and its settings (/minds/:slug/settings): the settings are a drawer over the
 * Self, so both addresses are this one page, and opening or closing the drawer does not draw the Self again.
 * The Self itself is who they are and how they have grown (pages/self/SelfBody.tsx, read from the `self` view).
 */

import { useLocation, useNavigate, useParams } from "react-router-dom";
import { isReadable } from "../lib/home";
import { getMindSelf } from "../lib/api";
import { matchRoute, mindPath } from "../lib/routes";
import type { HomeCardOk } from "../lib/types";
import { selfWhisper, voiceOf } from "../lib/views/self";
import { MindPage } from "../shell/MindPage";
import { useRoster } from "../state/Roster";
import { useResource } from "../state/useResource";
import { SettingsDrawer } from "./Settings";
import { SelfBody } from "./self/SelfBody";

/** The Self of one mind of the house. Reads its own view; the drawer is outside it, so it is not read again when the drawer opens. */
function HouseSelf({ card }: { card: HomeCardOk }) {
  const self = useResource((signal) => getMindSelf(card.slug, signal), [card.slug]);
  const { mind } = card;
  return (
    <SelfBody
      self={self}
      you={false}
      face={{ name: mind.name, pronouns: mind.pronouns, timezone: mind.timezone }}
      awake={card.connected}
      weather={{ word: card.weather?.word ?? null, running_days: card.weather?.running_days ?? 0 }}
      nowTo={mindPath(card.slug, "now")}
    />
  );
}

export default function MindSelf() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { slug } = useParams();
  const { find } = useRoster();
  const drawer = matchRoute(pathname).route.view === "mindSettings";
  const known = find(slug);
  // The gauge whispers who they are, in their own pronouns, once the roster knows them.
  const whispers = known && isReadable(known) ? { self: selfWhisper(voiceOf(false, known.mind.name, known.mind.pronouns)) } : undefined;
  return (
    <MindPage view={drawer ? "mindSettings" : "mindSelf"} whispers={whispers}>
      {(card) => (
        <>
          <HouseSelf card={card} />
          {drawer && <SettingsDrawer card={card} onClose={() => navigate(mindPath(card.slug), { replace: true })} />}
        </>
      )}
    </MindPage>
  );
}
