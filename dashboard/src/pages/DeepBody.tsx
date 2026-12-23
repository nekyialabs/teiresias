/**
 * The deep: what has gone quiet and what lies under it. Fading (memories moved down, the first sinking once as the page
 * opens), Let go (what they chose to put down, with their own reason), Dreams (on or off, in plain words) and The night (when
 * the nightly work last ran, how it went, when it runs next). Read through lib/views/deepSource.ts, said by lib/views/deep.ts.
 * The same body is the house's page about a mind (pages/MindDeep.tsx) and a mind's own (pages/SelfDeep.tsx).
 */

import { Link } from "react-router-dom";
import { ErrorNote, Loading, Freshness } from "../kit";
import { dreamsOf, fadingOf, letGoOf, nightOf, type DeepData } from "../lib/views/deep";
import { her, she, type Who } from "../lib/views/now";
import type { Resource } from "../state/useResource";
import "./now.css";

interface Props {
  deep: Resource<DeepData>;
  who: Who;
  /** The mind's zone, for the time of the night's work. */
  timezone: string;
  /** The page's own title (the house's "Her deep"); the own view has a longer one of its own. */
  title: string;
  /** Where "↑ Rising" goes. */
  up: string;
  down: { to: string; label: string; line: string };
  /** The mind's settings, where the house may turn dreams on; the own view has none. */
  settings?: { to: string; label: string };
}

export function DeepBody({ deep, who, timezone, title, up, down, settings }: Props) {
  if (deep.state === "loading") return <Loading>{who.you ? "Reading what lies under…" : `Reading what lies under ${who.name}…`}</Loading>;
  if (!deep.data) return <ErrorNote error={deep.error} title={who.you ? "Your deep could not be read." : `${who.name}'s deep could not be read.`} onRetry={deep.reload} />;

  const d = deep.data;
  const fading = fadingOf(d, 3, timezone);
  const letGo = letGoOf(who, d, 3, timezone);
  const dreams = dreamsOf(who, d.lab.counts.dreams);
  const night = nightOf(d, timezone);

  return (
    <>
      <div className="nd-top">
        <Link className="nd-up" to={up}>↑ Rising</Link>
        <Freshness readAt={deep.readAt} reloading={deep.reloading} />
      </div>

      {who.you ? (
        <div className="nd-head">
          <p className="nd-kicker">You · the deep</p>
          <h1 className="nd-title">{title}</h1>
          {/* worded: DRAFT (Fable), awaiting Simon */}
          <p className="nd-say">Nothing here is lost. It is only further down.</p>
        </div>
      ) : (
        <h1 className="nd-title nd-sm">{title}</h1>
      )}

      <section className="nd-sec" aria-labelledby="nd-fading">
        <div className="nd-lab"><h2 id="nd-fading">Fading</h2><p>{who.you ? "old memories, gone quiet" : "old and quiet"}</p></div>
        <div className="nd-body nd-wide">
          <p className="nd-say nd-md">{fading.said}</p>
          {fading.unread && <p className="nd-fine">{fading.unread}</p>}
          {fading.items.length > 0 && (
            <ul className="nd-list">
              {fading.items.map((m, i) => (
                <li key={m.id} className={`nd-item${i === 0 ? " sink" : ""}`}>
                  <span className="nd-say nd-sm nd-muted">{m.text}</span>
                  <span className="nd-small nd-faint">{m.note}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section className="nd-sec" aria-labelledby="nd-letgo">
        <div className="nd-lab"><h2 id="nd-letgo">Let go</h2><p>{who.you ? "what you chose to put down" : `things ${she(who)} chose to release`}</p></div>
        <div className="nd-body nd-wide">
          {letGo.unread && <p className="nd-fine">{letGo.unread}</p>}
          {letGo.empty && <p className="nd-say nd-md nd-muted">{letGo.empty}</p>}
          {letGo.items.length > 0 && (
            <ul className="nd-list nd-loose">
              {letGo.items.map((m) => (
                <li key={`letgo-${m.id}`} className="nd-item">
                  <span className="nd-say nd-md">{m.text ?? (who.you ? "A memory you let go." : `A memory ${she(who)} let go.`)}</span>
                  {m.reason && <p className="nd-quote">“{m.reason}”</p>}
                  <span className="nd-small nd-faint">{m.note}</span>
                </li>
              ))}
            </ul>
          )}
          {letGo.more && <p className="nd-fine">{letGo.more}</p>}
        </div>
      </section>

      <section className="nd-sec" aria-labelledby="nd-dreams">
        <div className="nd-lab"><h2 id="nd-dreams">Dreams</h2><p>{who.you ? "loose thinking, when it is on" : "loose night-time links"}</p></div>
        <div className="nd-body">
          <p className="nd-say nd-md">{dreams.said}</p>
          <p className="nd-lede">{dreams.note}</p>
          {settings && <Link className="nd-link" to={settings.to}>{settings.label}</Link>}
        </div>
      </section>

      <section className="nd-sec" aria-labelledby="nd-night">
        <div className="nd-lab"><h2 id="nd-night">The night</h2><p>{who.you ? "the work done while you were away" : `${her(who)} nightly work`}</p></div>
        <div className="nd-body nd-wide">
          <p className="nd-say nd-md">{night.said}{night.next ? ` ${night.next}` : ""}</p>
          {night.passes.length > 0 && (
            <ol className="nd-list">
              {night.passes.map((p, i) => (
                <li key={`${i}:${p.doing}`} className={`nd-pass${p.failed ? " nd-failed" : ""}`}>
                  <span className="nd-when">{i + 1}</span>
                  <span>
                    <span className="nd-doing nd-muted">{p.doing}</span>
                    {p.note && <> <span className="nd-faint">{p.note}</span></>}
                  </span>
                </li>
              ))}
            </ol>
          )}
          {night.shown && <p className="nd-fine">{night.shown}</p>}
        </div>
      </section>

      <Link className="nd-down" to={down.to}>
        <span className="nd-carve">{down.label}</span>
        <span className="nd-line">{down.line}</span>
      </Link>
    </>
  );
}
