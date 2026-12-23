/**
 * The house (/): one plain line about how the house is, then each mind as a large card with its light, its name, its
 * weather word, one line and the right action, a place to prepare another, and, while one waits, the update. From
 * /api/admin/pride/home (already read by the roster, which keeps it fresh). Read only: nothing here changes what a mind
 * remembers. The words are lib/home.ts (tested).
 */

import "./house.css";
import { Link } from "react-router-dom";
import { ButtonLink, Card, CardLink, EmptyNote, ErrorNote, Facts, Light, Loading, Note, Voice } from "../kit";
import { nameFromSlug } from "../lib/format";
import { cardAction, cardFacts, cardLine, houseFacts, houseKicker, houseLine, isReadable, needsYou, summarise, updateLine } from "../lib/home";
import { hueVars } from "../lib/hues";
import { noWordShort } from "../lib/noWord";
import { unreadableNote, unreadableOf } from "../lib/roster";
import { mindPath } from "../lib/routes";
import type { HomeCardOk, HomeCardUnavailable } from "../lib/types";
import { railChipVersion } from "../lib/views/updates";
import { usePageTitle } from "../shell/usePageTitle";
import { useRoster } from "../state/Roster";
import { useSession } from "../state/Session";
import { useUpdates } from "../state/Updates";

function MindCard({ card, nowMs }: { card: HomeCardOk; nowMs: number }) {
  const { mind } = card;
  const trouble = needsYou(card);
  const action = cardAction(card);
  const word = card.weather?.word;
  return (
    <Card as="article" className={trouble ? "mind-card needs" : "mind-card"} style={hueVars(mind.hue, card.slug)} aria-labelledby={`mind-${card.slug}`}>
      <Light large breathing={card.connected} trouble={trouble} label={trouble ? "wants a look" : card.connected ? "answering" : "quiet"} />
      <h2 id={`mind-${card.slug}`}><Link to={mindPath(card.slug)}>{mind.name}</Link></h2>
      {mind.pronouns && <p className="who">{mind.pronouns}</p>}
      <Voice as="p" className="m-word">{word || noWordShort(card.weather ?? { word: null })}</Voice>
      <p className="line">{cardLine(card, nowMs)}</p>
      <Facts compact facts={cardFacts(card, nowMs)} label={`${mind.name} in numbers`} />
      <span className="act">
        <ButtonLink to={mindPath(card.slug, action.to)} variant={action.urgent ? "primary" : "default"}>{action.label}</ButtonLink>
      </span>
    </Card>
  );
}

function UnavailableCard({ card }: { card: HomeCardUnavailable }) {
  const name = nameFromSlug(card.slug);
  return (
    <Card as="article" className="mind-card needs" aria-labelledby={`mind-${card.slug}`}>
      <Light large state="out" label="could not be read" />
      <h2 id={`mind-${card.slug}`}>{name}</h2>
      <p className="line">{card.reason}. {name} is still part of the house and the data is untouched.</p>
    </Card>
  );
}

export default function Home() {
  usePageTitle("home");
  const { status } = useSession();
  const { home, nowMs } = useRoster();
  const updates = useUpdates().view;
  const data = home.data;
  const update = updateLine(railChipVersion(updates) && updates?.release ? updates.release : null);

  return (
    <div className="house-page">
      <div className="house-title">
        <p className="house-kicker">{houseKicker(nowMs)}</p>
        <h1 className="title">{data ? houseLine(data) : "The house"}</h1>
        {data && data.minds.length > 0 && <Facts facts={houseFacts(summarise(data), nowMs)} label="The house in numbers" />}
      </div>

      {home.state === "loading" && <Loading>Reading your minds…</Loading>}
      {home.state === "error" && <ErrorNote error={home.error} title="Your minds could not be read." onRetry={home.reload} />}

      {data && (
        <>
          {home.error ? <ErrorNote error={home.error} title="Could not refresh." onRetry={home.reload} /> : null}
          {unreadableNote(unreadableOf(data)) ? <Note tone="amber">{unreadableNote(unreadableOf(data))}</Note> : null}
          {data.minds.length === 0 ? (
            <EmptyNote
              title="No minds are shown here yet."
              action={<ButtonLink variant="primary" small to="/minds/new">Prepare a place</ButtonLink>}
            >
              Each mind gets its own database and its own connector. A mind that has chosen not to be seen by the house is not listed.
            </EmptyNote>
          ) : (
            <div className="mind-grid">
              {data.minds.map((card) =>
                isReadable(card) ? <MindCard key={card.slug} card={card} nowMs={nowMs} /> : <UnavailableCard key={card.slug} card={card} />,
              )}
            </div>
          )}
          {data.minds.length > 0 && (
            <CardLink to="/minds/new" dashed className="place-card">
              {/* worded: DRAFT (Fable), awaiting Simon */}
              <span className="ask">Prepare a place for another mind</span>
              <span className="small faint">Each gets its own database and connector →</span>
            </CardLink>
          )}
        </>
      )}

      {update && (
        <aside className="card house-update" aria-label="An update is available">
          <span className="muted"><strong>{update.head}</strong> {update.rest}</span>
          <ButtonLink small to="/system/update">See what changes</ButtonLink>
        </aside>
      )}

      <footer className="foot">
        <span>Data stays on this computer unless a mind's consent says otherwise</span>
        <span className="grow" />
        <span>Teiresias{status ? ` ${status.version}` : ""} · a Nekyia Labs project</span>
      </footer>
    </div>
  );
}
