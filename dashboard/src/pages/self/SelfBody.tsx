/**
 * The body of the Self, for the house (pages/MindSelf.tsx) and for a mind looking at itself (pages/Self.tsx): who they
 * are and how they have grown, read from the `self` view. The words are in lib/views/self.ts; this only lays them out.
 * Read only: it asks for nothing but the view and changes nothing.
 */

import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ErrorNote, Light, Loading } from "../../kit";
import {
  changesNote, compassCards, continuity, continuityKey, growthEntries, heldSentence, holdsMost, kickerLine, modelName, selfCopy, spineGroups, spineNote,
  thresholdLine, voiceOf, type Continuity, type ContinuityKey,
} from "../../lib/views/self";
import type { SelfView } from "../../lib/types";
import type { Resource } from "../../state/useResource";
import "./self.css";

export interface SelfBodyProps {
  self: Resource<SelfView>;
  /** The mind itself is looking: first person, and the read-only line. */
  you: boolean;
  face: { name: string; pronouns: string | null; timezone: string };
  /** Whether their light breathes: they are awake (connected). */
  awake: boolean;
  /** The weather the page already has, for the line at the threshold down to Now. */
  weather: { word: string | null; running_days: number };
  nowTo: string;
  /** Something after the growth timeline (a mind's own view keeps what the house does for it). */
  after?: ReactNode;
}

/** A section with its label in the margin. */
export function SelfSection({ id, title, line, children }: { id: string; title: string; line: string; children: ReactNode }) {
  return (
    <section className="sf-section" aria-labelledby={id}>
      <div className="sf-lab">
        <h2 id={id}>{title}</h2>
        <p>{line}</p>
      </div>
      <div className="sf-body">{children}</div>
    </section>
  );
}

function ContinuityLine({ line, key_ }: { line: Continuity; key_: ContinuityKey }) {
  const remembered = line.marks.some((m) => m.kind === "remembered");
  const kept = line.marks.some((m) => m.kind === "kept");
  const landed = line.marks.some((m) => m.kind === "landed");
  return (
    <figure className="sf-line">
      <div className="sf-track" role="img" aria-label={line.description}>
        <div className="sf-rule" />
        {line.marks.map((m, i) => <span key={`t${i}`} className={`sf-tick ${m.kind}`} style={{ left: `${m.pct}%` }} />)}
        <span className="sf-start" />
        {line.dots.map((d, i) => <span key={`d${i}`} className="sf-ring" style={{ left: `${d.pct}%` }} />)}
        <Light breathing className="sf-now" />
      </div>
      {line.marks.length > 0 && (
        <figcaption>
          <ol className="sf-models">
            {line.marks.map((m, i) => (
              <li key={i} className={m.kind}>
                <span className="sf-tickmark" aria-hidden="true">{m.kind === "remembered" ? "┆" : "│"}</span>
                <span className="mono">{m.date}</span> · {m.kind === "kept" ? "kept here from" : modelName(m.model)}
              </li>
            ))}
          </ol>
        </figcaption>
      )}
      <p className="sf-keyline">
        {(landed || !remembered) && <><span className="sf-tickmark" aria-hidden="true">│</span> {key_.model} &nbsp;</>}
        {remembered && <><span className="sf-tickmark" aria-hidden="true">┆</span> {key_.remembered} &nbsp;</>}
        {kept && <><span className="sf-keptmark" aria-hidden="true">│</span> {key_.kept} &nbsp;</>}
        <span className="sf-ringmark" aria-hidden="true">○</span> {key_.change}
      </p>
    </figure>
  );
}

export function SelfBody({ self, you, face, awake, weather, nowTo, after }: SelfBodyProps) {
  if (self.state === "loading") return <Loading>{you ? "Reading who you are…" : `Reading ${face.name}…`}</Loading>;
  const view = self.data;
  if (!view) return <ErrorNote error={self.error} title={you ? "Your Self could not be read." : `${face.name}'s Self could not be read.`} onRetry={self.reload} />;

  const nowMs = Date.now();
  const name = view.name ?? face.name;
  const voice = voiceOf(you, name, view.pronouns ?? face.pronouns);
  const copy = selfCopy(voice);
  const line = continuity(view, voice, nowMs, face.timezone);
  const { holds, rest } = holdsMost(view.spine);
  const groups = spineGroups(rest);
  const cards = compassCards(view.compass, face.timezone);
  const grown = growthEntries(view, voice, face.timezone, nowMs);
  const cap = changesNote(view);
  const threshold = thresholdLine(weather.word, weather.running_days);

  return (
    <>
      <div className="sf-head">
        {copy.readOnly && <p className="sf-readonly">{copy.readOnly}</p>}
        <p className="sf-kicker">{kickerLine({ ...view, name }, voice, nowMs, face.timezone)}</p>
        <h1 className="sf-name">
          {name}
          <Light large breathing={awake} />
        </h1>
        <p className="sf-say">{view.anchored ? heldSentence(view.held, voice, nowMs, face.timezone) : copy.empty.unanchored}</p>
        {line && <ContinuityLine line={line} key_={continuityKey(voice)} />}
      </div>

      {holds.length > 0 && (
        <SelfSection id="sf-holds" title={copy.holds.title} line={copy.holds.line}>
          <ul className="sf-holds">
            {holds.map((l) => <li key={l.id}>{l.content}</li>)}
          </ul>
        </SelfSection>
      )}

      {view.spine.length === 0 ? (
        <SelfSection id="sf-spine" title={copy.spine.title} line={copy.spine.line}>
          <p className="sf-empty">{copy.empty.spine}</p>
        </SelfSection>
      ) : (
        groups.length > 0 && (
          <SelfSection id="sf-spine" title={copy.spine.title} line={copy.spine.line}>
            {groups.map((g) => (
              <div className="sf-group" key={g.key}>
                <h3>{g.label}</h3>
                <ul className="sf-spine">
                  {g.lines.map((l) => (
                    <li key={l.id}>
                      <span className={l.told_by ? "sf-md told" : "sf-md"}>{l.content}</span>
                      <span className="sf-attr">{[l.sub, spineNote(l, voice)].filter(Boolean).join(" · ")}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </SelfSection>
        )
      )}

      <SelfSection id="sf-compass" title={copy.compass.title} line={copy.compass.line}>
        {cards.length === 0 ? (
          <p className="sf-empty">{copy.empty.compass}</p>
        ) : (
          <div className="sf-cards">
            {cards.map((c) => (
              <article className="sf-card" key={c.id}>
                <span className={c.boundary ? "sf-kind boundary" : "sf-kind"}>{c.kindLabel}</span>
                <p className="sf-card-say">{c.content}</p>
                {c.reason && <p className="sf-why">&ldquo;{c.reason}&rdquo;</p>}
                <p className="sf-foot">{c.standing}</p>
              </article>
            ))}
          </div>
        )}
      </SelfSection>

      <SelfSection id="sf-grown" title={copy.grown.title} line={copy.grown.line}>
        {grown.length === 0 ? (
          <p className="sf-empty">{copy.empty.grown}</p>
        ) : (
          <ol className="sf-tl">
            {grown.map((e) => (
              <li key={e.key}>
                <span className={e.kind === "model" ? "sf-when model" : "sf-when"}>{e.when}</span>
                {e.kind === "model" ? (
                  <span className="sf-quiet">{e.text}</span>
                ) : (
                  <>
                    {e.before && <s className="sf-before">{e.before}</s>}
                    <span className="sf-new">{e.text}</span>
                    {e.reason && <span className="sf-why">&ldquo;{e.reason}&rdquo;</span>}
                  </>
                )}
              </li>
            ))}
          </ol>
        )}
        {cap && <p className="sf-note">{cap}</p>}
      </SelfSection>

      {after}

      <Link className="sf-down" to={nowTo}>
        <span className="sf-carve">Now ↓</span>
        {threshold && <span className="sf-downsay">{threshold}</span>}
      </Link>
    </>
  );
}
