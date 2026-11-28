/**
 * A mind's floor (/minds/:slug/floor), level 5: one plain page, "Instruments", where the Lab was. It is the one place that is
 * not the mind's own: sans and mono, solid and sharp, nothing blurred. Its sections are Answering (is she there), what she was
 * handed (the landing, word for word), Records (what is kept), the Database (every table, read-only) and the Logs. They are on
 * the page one after another; the address's fragment scrolls to one: `#landing`, `#records`, `#logs` (and `#database`). The old
 * addresses (/lab, /lab/landing...) come here (lib/routes.ts).
 *
 * When she is not answering (the newest calls refused or failed, a long silence, or a night pass that failed) the page opens
 * with the plain story and its steps (lib/views/floor.ts). Only what the views hold is said: whether a connector was turned
 * away at the door is not kept, and the page says so.
 */

import "./floor.css";
import { lazy, Suspense, useEffect } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import { Chip, ErrorNote, Loading } from "../kit";
import { isReadable } from "../lib/home";
import { mindPath } from "../lib/routes";
import type { HomeCardOk } from "../lib/types";
import { getLab, getLogs } from "../lib/views/calls";
import { anchorOf, answeringOf, downWords, floorTitle, floorWhisper, landingHeading, lastCallParts, storyOf, thereWords } from "../lib/views/floor";
import { MindPage } from "../shell/MindPage";
import { useRoster } from "../state/Roster";
import { useResource } from "../state/useResource";
import { InstrumentLines, RecordsTable } from "./lab/Instruments";
import { FloorNav } from "./floor/FloorNav";
import { FloorSection } from "./floor/Section";
import { StoryBlock } from "./floor/Story";
import { useScrollToAnchor } from "./floor/useScrollToAnchor";

// The heavy bodies load as the page opens, each in its own section.
const Landing = lazy(() => import("./lab/Landing").then((m) => ({ default: m.LandingBody })));
const Records = lazy(() => import("./lab/Records").then((m) => ({ default: m.RecordsBody })));
const Logs = lazy(() => import("./lab/Logs").then((m) => ({ default: m.LogsBody })));

/** How often the calls are read again while she is not answering, so the page notices her first call by itself. */
const WAIT_MS = 20_000;

export default function MindFloor() {
  const { slug = "" } = useParams();
  const { find, nowMs } = useRoster();
  const known = find(slug);
  // The gauge says "not answering" under The floor when the card alone shows a long silence.
  const whisper = known && isReadable(known) ? floorWhisper(known, nowMs) : null;
  return (
    <MindPage view="mindFloor" whispers={whisper ? { floor: whisper } : undefined}>
      {(card) => <Floor card={card} />}
    </MindPage>
  );
}

function Floor({ card }: { card: HomeCardOk }) {
  const { nowMs } = useRoster();
  const { hash, search } = useLocation();
  const name = card.mind.name;
  const tz = card.mind.timezone;

  const calls = useResource((signal) => getLogs(card.slug, {}, signal), [card.slug]);
  const lab = useResource((signal) => getLab(card.slug, signal), [card.slug]);
  useScrollToAnchor(anchorOf(hash, new URLSearchParams(search)));

  const answering = calls.data ? answeringOf({ card, calls: calls.data.calls, nowMs }) : null;
  const waiting = answering?.verdict === "not-answering";
  const { reload } = calls;
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") reload();
    }, WAIT_MS);
    return () => window.clearInterval(timer);
  }, [waiting, reload]);

  const story = answering && calls.data
    ? storyOf({ name, a: answering, memories: card.memories.total, client: answering.last?.client ?? null, nextTick: calls.data.ticks.next_expected, timezone: tz, nowMs })
    : null;
  const last = answering ? lastCallParts(answering, card, nowMs) : null;
  const heading = landingHeading(card, nowMs);
  const down = downWords(card, answering);

  return (
    <>
      <Link className="floor-up" to={mindPath(card.slug, "deep")}>↑ The deep</Link>
      <h1 className="floor-title">{answering ? floorTitle(name, answering) : "Instruments"}</h1>

      <FloorNav />

      {story && <StoryBlock story={story} card={card} />}

      <FloorSection id="answering" title="Answering" sub={thereWords(card)}>
        {calls.state === "loading" && <Loading>Reading {name}&rsquo;s last calls…</Loading>}
        {calls.state === "error" && <ErrorNote error={calls.error} title="The calls could not be read." onRetry={calls.reload} />}
        {answering && (
          <div className="floor-col">
            <div className="row">
              <Chip tone={answering.chip.tone}>{answering.chip.word}</Chip>
              {last ? (
                <span>
                  Last call <span className="mono">{last.when}</span>
                  {last.from ? ` from ${last.from}` : ""}
                </span>
              ) : (
                <span>{name} has not made a call yet.</span>
              )}
            </div>
            <p className="muted floor-flat">
              <span className="mono">{answering.today}</span> {answering.today === 1 ? "call" : "calls"} today · <span className="mono">{answering.failedToday}</span> refused or failed
            </p>
          </div>
        )}
        {lab.state === "ready" && lab.data && <InstrumentLines view={lab.data} reload={lab.reload} reloading={lab.reloading} />}
        {lab.state === "error" && <ErrorNote error={lab.error} title="The instruments could not be read." onRetry={lab.reload} />}
      </FloorSection>

      <FloorSection id="landing" title={heading.title} sub={heading.sub}>
        <Suspense fallback={<Loading>Opening the landing…</Loading>}>
          <Landing card={card} />
        </Suspense>
      </FloorSection>

      <FloorSection id="records" title="Records" sub="what is kept">
        {lab.state === "loading" && <Loading>Counting {name}&rsquo;s records…</Loading>}
        {lab.state === "error" && <ErrorNote error={lab.error} title="The records could not be counted." onRetry={lab.reload} />}
        {lab.data && <RecordsTable view={lab.data} card={card} />}
      </FloorSection>

      <FloorSection id="database" title="Database" sub="every table, read-only">
        <Suspense fallback={<Loading>Opening the database…</Loading>}>
          <Records card={card} />
        </Suspense>
      </FloorSection>

      <FloorSection id="logs" title="Logs" sub="calls and the night's work">
        <Suspense fallback={<Loading>Opening the logs…</Loading>}>
          <Logs card={card} />
        </Suspense>
      </FloorSection>

      <Link className="floor-down" to={down.to === "house" ? "/" : mindPath(card.slug)}>
        <span className="carve">{down.carve}</span>
        <span className="say">{down.say}</span>
      </Link>
    </>
  );
}
