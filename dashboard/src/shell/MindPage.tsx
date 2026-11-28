/**
 * The descent: the frame of every page about one mind in the house. A mind is one place you go down through (Self,
 * Now, Rising, The deep, The floor), and the frame is the depth gauge on the left with the page beside it:
 *
 *   <MindPage view="mindNow">{(card) => <NowPage card={card} />}</MindPage>
 *
 * It sets the mind's colour on everything inside, waits for the roster, says plainly when the address names a mind
 * the house does not show, and gives the page's <main> the way it came (came-down, came-up, came-across: shell/useDepthEntry.ts).
 *
 * The gauge's whispers (the few words under each level) come from what the house already knows of the mind
 * (lib/mindPage.ts `whispersFor`, from its card on Home, no call of its own). A page that knows better passes its own:
 * `whispers={{ rising: "sixteen offers wait" }}`. An empty whisper is not drawn. The link under the gauge opens the
 * mind's settings, a drawer over Self.
 */

import { useEffect, type ReactNode } from "react";
import { useParams } from "react-router-dom";
import { ButtonLink, EmptyNote, ErrorNote, Gauge, Loading, cx, type GaugeLevel } from "../kit";
import { isReadable } from "../lib/home";
import { hueVars } from "../lib/hues";
import { mindPageCopy, settingsLinkLabel, whispersFor, type Whispers } from "../lib/mindPage";
import { MIND_LEVELS, documentTitle, levelOf, mindPath, type FloorTab, type ViewId } from "../lib/routes";
import type { HomeCardOk } from "../lib/types";
import { useRoster } from "../state/Roster";
import { widthClass, widthOf } from "../lib/width";
import { ArrivalMain } from "./ArrivalMain";
import { useWidthChoice } from "./PageWidth";
import "./shell.css";

export function MindPage({ view, whispers, children }: { view: ViewId; whispers?: Whispers; children: (card: HomeCardOk) => ReactNode }) {
  const { slug = "" } = useParams();
  const { home, find } = useRoster();
  const card = find(slug);
  const choice = useWidthChoice();

  useEffect(() => {
    document.title = documentTitle(view, card && isReadable(card) ? card.mind.name : null);
  }, [view, card]);

  // What is said in place of the descent when there is no mind to descend into.
  const plain = (page: ReactNode): ReactNode => (
    <main id="main" className="main" tabIndex={-1}>
      <div className="wrap">{page}</div>
    </main>
  );
  if (home.state === "loading") return plain(<Loading>Finding {slug.toLowerCase() || "the mind"}…</Loading>);
  if (home.state === "error" && !card) return plain(<ErrorNote error={home.error} title="The minds could not be listed." onRetry={home.reload} />);
  if (!card) {
    return plain(
      <EmptyNote
        title="No mind by that name is shown here."
        action={<ButtonLink small to="/">Back to your minds</ButtonLink>}
      >
        Either the name is mistyped, or that mind has chosen not to be shown to the house.
      </EmptyNote>,
    );
  }
  if (!isReadable(card)) {
    return plain(
      <EmptyNote
        title={`${card.slug.charAt(0) + card.slug.slice(1).toLowerCase()} could not be read just now.`}
        action={<ButtonLink small to="/">Back to your minds</ButtonLink>}
      >
        {card.reason}. It is still listed, and its data is untouched.
      </EmptyNote>,
    );
  }

  const { name, pronouns, hue } = card.mind;
  const here = levelOf(view);
  const said: Whispers = { ...whispersFor(card), ...whispers };
  const levels: GaugeLevel[] = MIND_LEVELS.map((level) => ({
    id: level.id,
    label: level.label,
    whisper: said[level.id] ?? "",
    to: mindPath(card.slug, level.id),
    current: level.id === here,
    floor: level.id === "floor",
  }));

  return (
    <div className={cx("descent", widthClass(widthOf(choice, view)))} style={hueVars(hue, card.slug)}>
      <Gauge levels={levels} side={{ label: settingsLinkLabel(name, pronouns), to: mindPath(card.slug, "settings") }} label={`Depth of ${name}`} />
      <ArrivalMain className="page">{children(card)}</ArrivalMain>
    </div>
  );
}

/**
 * The head of a page that is not built yet: the mind's name or the page's title in Bodoni italic, and its doctrine line.
 * The page builders drop it when they replace the stub.
 */
export function StubHead({ view, card, tab }: { view: ViewId; card: HomeCardOk; tab?: FloorTab }) {
  const copy = mindPageCopy(view, card.mind.name, card.mind.pronouns, tab);
  return (
    <div className="stub">
      <h1 className={cx("title", copy.small && "sm")}>{copy.title}</h1>
      {copy.voice && <p className="stub-line">{copy.voice}</p>}
    </div>
  );
}
