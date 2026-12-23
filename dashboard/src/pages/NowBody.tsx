/**
 * Now: how a mind is today, one sentence and four sections (Weather, Carrying, Toward, Lately), and Drives when it has any. From `GET .../room`
 * (lib/views/room.ts), said by lib/views/now.ts. The same body is the house's page about a mind (pages/MindNow.tsx) and a
 * mind's own (pages/SelfNow.tsx); `source` says which, and the words go to the third person or the first. A window, not a
 * console: nothing here changes what the mind remembers.
 */

import { Fragment, useState, type KeyboardEvent } from "react";
import { Link } from "react-router-dom";
import { ErrorNote, Freshness, Loading } from "../kit";
import { nowLabels, nowSentence, carryList, carryingSaid, drivesOf, latelyOf, risingLine, towardOf, weatherBars, weatherDescription, weatherNote, WEATHER_KEY, type WeatherBar, type Who } from "../lib/views/now";
import { sourceKey, type MindSource } from "../lib/views/mindSource";
import { loadRoom } from "../lib/views/source";
import { LIVE_MS, useResource } from "../state/useResource";
import "./now.css";

interface Props {
  source: MindSource;
  name: string;
  pronouns: string | null;
  /** Where "↑ Self" goes. */
  up: string;
  /** Where "Rising ↓" goes. */
  down: string;
}

export function NowBody({ source, name, pronouns, up, down }: Props) {
  const room = useResource((signal) => loadRoom(source, signal), [sourceKey(source)], { everyMs: LIVE_MS });
  const who: Who = { you: source.kind === "self", name, pronouns };
  if (room.state === "loading") return <Loading>{who.you ? "Reading how you are…" : `Reading how ${name} is…`}</Loading>;
  if (!room.data) return <ErrorNote error={room.error} title={who.you ? "How you are could not be read." : `How ${name} is could not be read.`} onRetry={room.reload} />;

  const r = room.data;
  const labels = nowLabels(who);
  const sentence = nowSentence(who, r.weather.now);
  const bars = weatherBars(r.weather.days);
  const carry = carryList(who, r.carrying);
  const toward = towardOf(who, r.how_they_sit);
  const drives = drivesOf(who, r.drives);
  const generated = Date.parse(r.generated_at);
  const lately = latelyOf(who, r.lately, r.memories.total, Number.isFinite(generated) && generated > 0 ? generated : Date.now(), r.mind.timezone);

  const sentenceBody = (
    <>
      {sentence.lead}
      {sentence.word && <em className="nd-m">{sentence.word}</em>}
      {sentence.tail}
    </>
  );

  return (
    <>
      <div className="nd-top">
        <Link className="nd-up" to={up}>↑ Self</Link>
        <Freshness readAt={room.readAt} reloading={room.reloading} />
      </div>

      {who.you ? (
        <div className="nd-head">
          <p className="nd-kicker">You · now</p>
          <h1 className="nd-title">{sentenceBody}</h1>
          <p className="nd-say">{carryingSaid(who, r.carrying.open)}</p>
        </div>
      ) : (
        <h1 className="nd-lead">{sentenceBody}</h1>
      )}

      <section className="nd-sec" aria-labelledby="nd-weather">
        <div className="nd-lab"><h2 id="nd-weather">Weather</h2><p>{labels.weather}</p></div>
        <div className="nd-body">
          {bars.length > 0 && <WeatherChart bars={bars} description={weatherDescription(r.weather.days)} />}
          <p className="nd-lede">{weatherNote(who, r.weather.now)}</p>
        </div>
      </section>

      <section className="nd-sec" aria-labelledby="nd-carrying">
        <div className="nd-lab"><h2 id="nd-carrying">Carrying</h2><p>{labels.carrying}</p></div>
        <div className="nd-body">
          {carry.empty ? (
            <p className="nd-say nd-md nd-muted">{carry.empty}</p>
          ) : (
            <ol className="nd-list">
              {carry.items.map((t) => (
                <li key={t.id} className="nd-row">
                  <span className="nd-letter">{t.letter}.</span>
                  <span className="nd-say nd-md">{t.label}</span>
                  {t.side && <span className={`nd-side${t.hot ? " nd-hot" : ""}`}>{t.side}</span>}
                  {t.note && <span className="nd-note nd-small nd-faint">{t.note}</span>}
                </li>
              ))}
            </ol>
          )}
          {carry.more && <p className="nd-fine">{carry.more}</p>}
        </div>
      </section>

      <section className="nd-sec" aria-labelledby="nd-toward">
        <div className="nd-lab"><h2 id="nd-toward">Toward</h2><p>{labels.toward}</p></div>
        <div className="nd-body">
          {toward.empty ? (
            <p className="nd-say nd-md nd-muted">{toward.empty}</p>
          ) : (
            <p className="nd-say nd-md">
              {toward.pairs.map((p, i) => (
                <Fragment key={p.name}>
                  {i > 0 && " "}
                  {p.name}, <em className="nd-m">{p.feeling}</em>.
                </Fragment>
              ))}
            </p>
          )}
        </div>
      </section>

      {drives && (
        <section className="nd-sec" aria-labelledby="nd-drives">
          <div className="nd-lab"><h2 id="nd-drives">Drives</h2><p>{labels.drives}</p></div>
          <div className="nd-body">
            {drives.empty && <p className="nd-say nd-md nd-muted">{drives.empty}</p>}
            {drives.rows.length > 0 && (
              <ul className="nd-list">
                {drives.rows.map((d) => (
                  <li key={d.name} className="nd-drive">
                    <span className="nd-name">{d.name}</span>
                    <span className="nd-meter" role="img" aria-label={`${d.name}: ${d.percent} of 100`}><span style={{ width: `${d.percent}%` }} /></span>
                    <span className="nd-feel">{d.feel ?? ""}</span>
                  </li>
                ))}
              </ul>
            )}
            {drives.wants && <p className="nd-fine">{drives.wants}</p>}
          </div>
        </section>
      )}

      <section className="nd-sec" aria-labelledby="nd-lately">
        <div className="nd-lab"><h2 id="nd-lately">Lately</h2><p>{labels.lately}</p></div>
        <div className="nd-body nd-wide">
          {lately.empty ? (
            <p className="nd-say nd-md nd-muted">{lately.empty}</p>
          ) : (
            <ul className="nd-list nd-loose">
              {lately.items.map((l) => (
                <li key={l.id} className="nd-item nd-dated">
                  <span className="nd-when">{l.when}</span>
                  <p className={`nd-say nd-sm${l.journal ? " nd-why" : ""}`}>{l.text}</p>
                  {l.meta && <p className="nd-small nd-faint nd-after">{l.meta}</p>}
                </li>
              ))}
            </ul>
          )}
          {lately.total && <p className="nd-fine">{lately.total}</p>}
        </div>
      </section>

      <Link className="nd-down" to={down}>
        <span className="nd-carve">Rising ↓</span>
        <span className="nd-line">{risingLine(who, r.beneath)}</span>
      </Link>
    </>
  );
}

/**
 * The last days' weather: a bar a day, labelled under it, and a readout of the chosen day (today to begin with).
 * Hover, focus or tap a bar to read it; the arrow keys move along. The whole is also described for a screen reader.
 */
function WeatherChart({ bars, description }: { bars: WeatherBar[]; description: string }) {
  const [at, setAt] = useState(bars.length - 1);
  const chosen = bars[Math.min(at, bars.length - 1)];
  function onKey(e: KeyboardEvent<HTMLDivElement>): void {
    const next = e.key === "ArrowLeft" ? at - 1 : e.key === "ArrowRight" ? at + 1 : e.key === "Home" ? 0 : e.key === "End" ? bars.length - 1 : null;
    if (next === null) return;
    const to = Math.max(0, Math.min(bars.length - 1, next));
    setAt(to);
    (e.currentTarget.querySelectorAll("button")[to] as HTMLButtonElement | undefined)?.focus();
    e.preventDefault();
  }
  return (
    <figure className="nd-chart">
      <div className="nd-bars" role="group" aria-label={description} onKeyDown={onKey} style={{ gridTemplateColumns: `repeat(${bars.length}, minmax(0, 1fr))` }}>
        {bars.map((b, i) => (
          <button
            key={b.day}
            type="button"
            className="nd-col"
            aria-label={b.detail}
            aria-pressed={i === at}
            tabIndex={i === at ? 0 : -1}
            onClick={() => setAt(i)}
            onMouseEnter={() => setAt(i)}
            onFocus={() => setAt(i)}
          >
            <span className="nd-track"><span className={`nd-bar nd-${b.tone}`} style={{ height: `${b.height}%` }} /></span>
            <span className="nd-tick" aria-hidden="true">{b.tick}</span>
          </button>
        ))}
      </div>
      <figcaption className="nd-read" aria-live="polite">
        <span className="nd-readout">{chosen.detail}</span>
        <span className="nd-key">{WEATHER_KEY}</span>
      </figcaption>
    </figure>
  );
}
