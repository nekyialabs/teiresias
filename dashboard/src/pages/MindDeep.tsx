/**
 * A mind's deep (/minds/:slug/deep), level 4. The body is pages/DeepBody.tsx, shared with a mind's own view. The page reads
 * above the frame, so the depth gauge can whisper whether they dream under "The deep".
 */

import { useParams } from "react-router-dom";
import { floorPath, mindPath } from "../lib/routes";
import { mindPageCopy, settingsLinkLabel } from "../lib/mindPage";
import { deepWhisper } from "../lib/views/deep";
import { loadDeep } from "../lib/views/deepSource";
import { MindPage } from "../shell/MindPage";
import { LIVE_MS, useResource } from "../state/useResource";
import { DeepBody } from "./DeepBody";
import { floorLine } from "../lib/views/now";

export default function MindDeep() {
  const { slug = "" } = useParams();
  const deep = useResource((signal) => loadDeep({ kind: "house", slug }, signal), [slug.toUpperCase()], { everyMs: LIVE_MS });
  const whisper = deep.data ? deepWhisper(deep.data.lab) : undefined;
  return (
    <MindPage view="mindDeep" whispers={whisper ? { deep: whisper } : undefined}>
      {(card) => (
        <DeepBody
          deep={deep}
          who={{ you: false, name: card.mind.name, pronouns: card.mind.pronouns }}
          timezone={card.mind.timezone}
          title={mindPageCopy("mindDeep", card.mind.name, card.mind.pronouns).title}
          up={mindPath(card.slug, "rising")}
          down={{ to: floorPath(card.slug), label: "The floor ↓", line: floorLine({ you: false, name: card.mind.name, pronouns: card.mind.pronouns }) }}
          settings={{ to: mindPath(card.slug, "settings"), label: settingsLinkLabel(card.mind.name, card.mind.pronouns) }}
        />
      )}
    </MindPage>
  );
}
