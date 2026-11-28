/**
 * The body of the Rising page: a mind's memory drawn as a sky in the shade (entities the stars, relations the lines
 * between them, memories the points that orbit what they are about), in two arrangements, Links and Meaning, and two
 * ways of drawing, Veil (soft: depth by age, focus pulled to what is looked at) and Chart (crisp). Beside it a panel
 * names the star in focus and says where to look when something seems wrong (standing alone, no links, not embedded,
 * offers waiting); under it, what surfaced and what was offered. From `GET .../sky` (pages of memories joined up to
 * the draw budget) and, for the house, `GET .../meaning`. The canvas has an accessible twin: everything it can show is
 * also in the panel's lists and selected card, which are plain buttons and text. The same body serves the house and a
 * mind looking at itself (which is never given the Meaning arrangement: the server refuses it that).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Button, Dot, ErrorNote, Loading, Note } from "../kit";
import { groupDigits } from "../lib/format";
import { MEANING_SCALE, buildGraph, canvasLabel, indexOfSelection, type Graph } from "../lib/views/skyGraph";
import {
  MEANING_HOW_TO, checkAdvice, checkLists, lookupOf, meaningState, modeHint, selectionInfo, selectionKey, skyFooter, themeList, truncationNotes,
  type MeaningView, type SkySelection, type SkyView,
} from "../lib/views/sky";
import { ageWords, nodeAges } from "../lib/views/skyDepth";
import { offeredSection, offersNote, risingHead, surfacingSection, type RisingNumbers, type RisingSection } from "../lib/views/rising";
import { looking, sourceKey, speaking, type MindSource } from "../lib/views/mindSource";
import { readGuard } from "../lib/views/readGuard";
import { loadMeaning, loadMoreMemories, loadSky } from "../lib/views/source";
import { isApiError } from "../lib/apiCore";
import { useResource } from "../state/useResource";
import { SkyCanvas, type SkyCanvasHandle } from "./SkyCanvas";
import { SkyPanel } from "./SkyPanel";
import "./views.css";

export interface SkyLinks {
  /** Where the database is (for "Open in the database"), if the person looking may go there. */
  database?: string;
  /** This mind's settings, where Meaning is switched on. */
  settings?: string;
}

interface Props {
  source: MindSource;
  name: string;
  pronouns: string | null;
  links?: SkyLinks;
  /** What the room says of offers and of what rose; null where it is not known (the page then says nothing of it). */
  numbers?: RisingNumbers | null;
}

interface Loaded {
  sky: SkyView;
  partial: unknown;
  meaning: MeaningView | null;
  /** Why the Meaning picture is not here, when it could not be read (a 404 is "not served", not a failure). */
  meaningError: unknown;
}

async function loadAll(source: MindSource, signal: AbortSignal): Promise<Loaded> {
  const [{ sky, partial }, meaningRead] = await Promise.all([
    loadSky(source, signal),
    loadMeaning(source, signal).then(
      (meaning) => ({ meaning, error: null as unknown }),
      (error: unknown) => {
        if (signal.aborted) throw error;
        return { meaning: null as MeaningView | null, error };
      },
    ),
  ]);
  return { sky, partial, meaning: meaningRead.meaning, meaningError: meaningRead.error };
}

function MeaningMessage({ loaded, link, onRetry }: { loaded: Loaded; link?: string; onRetry: () => void }) {
  const state = meaningState(loaded.meaning, "house");
  if (loaded.meaningError) {
    return (
      <div className="sky-message">
        <ErrorNote error={loaded.meaningError} title="Meaning could not be read just now." onRetry={onRetry} />
      </div>
    );
  }
  let title = "";
  let body = "";
  let howTo = false;
  switch (state.kind) {
    case "empty":
      title = "There is no picture to show.";
      body = state.note;
      howTo = state.canSwitchOn;
      break;
    case "none":
      title = "Nothing is placed yet.";
      body = "The picture is made at night, from the vectors a mind already has. No night has made one yet.";
      break;
    case "missing":
      title = "This server does not have the Meaning view yet.";
      body = "Update Teiresias to see memories arranged by what they mean. Links mode shows everything else.";
      break;
    default:
      return null;
  }
  return (
    <div className="sky-message">
      <strong>{title}</strong>
      <span>{body}</span>
      {howTo && <span className="muted">{MEANING_HOW_TO}</span>}
      {howTo && link && <Link className="btn sm" to={link}>Open Settings →</Link>}
    </div>
  );
}

/** A margin-labelled section under the sky: the label and its italic note on the left, the words on the right. */
function Margin({ id, section }: { id: string; section: RisingSection }) {
  return (
    <section className="sky-ms" aria-labelledby={id}>
      <div className="sky-ms-lab"><h2 id={id}>{section.label}</h2><p>{section.note}</p></div>
      <p className="sky-ms-body">{section.body}</p>
    </section>
  );
}

/**
 * The Sky of one mind. Keyed by who is being looked at, so moving from one mind's sky to another's (the
 * route keeps the same page mounted) starts a clean body: nothing read for the one can land on the other.
 */
export function SkyBody(props: Props) {
  return <SkyBodyFor key={sourceKey(props.source)} {...props} />;
}

function SkyBodyFor({ source, name, pronouns, links, numbers = null }: Props) {
  const key = sourceKey(source);
  const res = useResource((signal) => loadAll(source, signal), [key]);
  const [extra, setExtra] = useState<SkyView | null>(null);
  const [moreBusy, setMoreBusy] = useState(false);
  const [moreError, setMoreError] = useState<unknown>(null);
  const [exhausted, setExhausted] = useState(false);
  const [mode, setMode] = useState<"links" | "meaning">("links");
  const [look, setLook] = useState<"veil" | "chart">("veil");
  const [depth, setDepth] = useState(true);
  const [rings, setRings] = useState(true);
  const [sel, setSel] = useState<SkySelection | null>(null);
  const [settling, setSettling] = useState(false);
  const canvas = useRef<SkyCanvasHandle>(null);
  // Draw-more reads are cancelled when this sky goes (or is read afresh), and an answer is used only if it is still the one asked for, for this mind.
  const guard = useRef(readGuard()).current;
  const aborter = useRef<AbortController | null>(null);
  useEffect(() => () => { guard.cancel(); aborter.current?.abort(); }, [guard, key]);

  const loaded = res.data;
  // Another mind, or a fresh read: start again from what the server says now.
  useEffect(() => { setExtra(null); setSel(null); setMoreError(null); setExhausted(false); }, [loaded]);

  const sky = extra ?? loaded?.sky ?? null;
  const meaning = loaded?.meaning ?? null;
  const who = looking(source);
  const say = speaking(source, name, pronouns);
  const mState = meaningState(meaning, who);
  const meaningReady = mState.kind === "ready" && !loaded?.meaningError;
  const engineMode: "links" | "meaning" = mode === "meaning" && meaningReady ? "meaning" : "links";

  const graph: Graph | null = useMemo(() => (sky ? buildGraph(sky, meaningReady ? meaning : null) : null), [sky, meaning, meaningReady]);
  // How old each star is, counted from when the sky was read (the server's clock), or from now if it did not say.
  const ages = useMemo(() => {
    if (!sky || !graph) return null;
    const read = Date.parse(sky.generated_at);
    return nodeAges(graph, sky, read > 1e12 ? read : Date.now());
  }, [sky, graph]);
  const lookup = useMemo(() => (sky ? lookupOf(sky) : null), [sky]);
  const lists = useMemo(() => (sky ? checkLists(sky) : null), [sky]);
  const ownerSky = say.sky;
  const info = useMemo(() => (sky && lookup && lists && sel ? selectionInfo(sky, lookup, sel, ownerSky, lists) : null), [sky, lookup, lists, sel, ownerSky]);
  const selIndex = useMemo(() => (graph ? indexOfSelection(graph, sel) : -1), [graph, sel]);

  const onCanvasSelect = useCallback((index: number) => {
    if (!graph || index < 0) { setSel(null); return; }
    const node = graph.nodes[index];
    setSel({ type: node.type, id: node.id });
  }, [graph]);

  const pick = useCallback((selection: SkySelection) => {
    setSel(selection);
    if (graph) {
      const index = indexOfSelection(graph, selection);
      if (index >= 0) canvas.current?.flyToStar(index);
    }
  }, [graph]);

  const drawMore = useCallback(() => {
    if (!sky) return;
    aborter.current?.abort();
    const controller = new AbortController();
    aborter.current = controller;
    const token = guard.begin(key);
    setMoreBusy(true);
    setMoreError(null);
    loadMoreMemories(source, sky, controller.signal).then(
      (next) => {
        if (!guard.accepts(token, key)) return;
        setExtra(next.sky);
        // A page of nothing new ends it: asking again would only repeat.
        if (next.added === 0) setExhausted(true);
        setMoreBusy(false);
      },
      (error: unknown) => {
        if (!guard.accepts(token, key)) return;
        setMoreError(error);
        setMoreBusy(false);
      },
    );
  }, [source, sky, guard, key]);

  if (res.state === "loading") return <Loading>Reading {say.poss} sky…</Loading>;
  if (!loaded || !sky || !graph || !ages || !lists || !lookup) return <ErrorNote error={res.error} title={`${say.Poss} sky could not be read.`} onRetry={res.reload} />;

  const empty = sky.entities.length === 0 && sky.memories.items.length === 0;
  const notes = truncationNotes(sky);
  const themes = engineMode === "meaning" && meaning ? themeList(meaning) : [];
  const overlay = mode === "meaning" && !meaningReady;
  const footer = skyFooter({ entities: graph.stats.entities, memories: graph.stats.memories, lines: graph.stats.lines, placed: graph.stats.placed }, engineMode, meaningReady ? meaning : null);
  const head = risingHead(say.you, name, pronouns, { stars: graph.stats.entities, memories: graph.stats.memories, alone: graph.stats.alone }, numbers);
  const offered = offeredSection(say.you, name, pronouns, numbers);
  const surfacing = surfacingSection(say.you, numbers);
  const selAge = selIndex >= 0 ? ageWords(ages[selIndex]) : "";
  const ageNote = selAge && info && selIndex >= 0 && graph.nodes[selIndex].type === "ent" ? `newest memory ${selAge}` : selAge;

  return (
    <>
      <div className="sky-head">
        {head.kicker && <p className="label">{head.kicker}</p>}
        <h1 className="title">{head.title}</h1>
        {head.say && <p className="sky-headsay">{head.say}</p>}
        <p className="lede">{head.lede}</p>
      </div>

      {res.error ? <ErrorNote error={res.error} title="Could not refresh." onRetry={res.reload} /> : null}
      {loaded.partial ? <Note tone="amber" role="status">Some memories could not be read, so this sky is drawn without them. The rest is as the server gave it.</Note> : null}

      <div className="sky-body">
        <div className="sky-controls">
          <div className="sky-seg" role="group" aria-label={`How to arrange ${ownerSky}`}>
            <button type="button" aria-pressed={mode === "links"} onClick={() => setMode("links")}>Links</button>
            <button
              type="button"
              aria-pressed={mode === "meaning"}
              aria-disabled={who === "mind" ? true : undefined}
              title={who === "mind" ? "The arrangement by meaning is shown to the person who looks after you; your own session is not given it." : undefined}
              onClick={() => { if (who !== "mind") setMode("meaning"); }}
            >
              Meaning
            </button>
          </div>
          <div className="sky-seg" role="group" aria-label="How to draw it">
            <button type="button" aria-pressed={look === "veil"} onClick={() => setLook("veil")}>Veil</button>
            <button type="button" aria-pressed={look === "chart"} onClick={() => setLook("chart")}>Chart</button>
          </div>
          <button type="button" className="sky-pill" aria-pressed={depth} onClick={() => setDepth(!depth)}>
            <Dot color="var(--lilac)" />depth by age
          </button>
          <button type="button" className="sky-pill" aria-pressed={rings} onClick={() => setRings(!rings)}>
            <Dot color="var(--red)" />ring unlinked
          </button>
          <span className="grow" />
          <span className="sky-legend">
            <span><Dot color="var(--kind-people)" />people</span>
            <span><Dot color="var(--kind-places)" />places</span>
            <span><Dot color="var(--kind-projects)" />projects</span>
            <span><Dot color="var(--kind-ideas)" />ideas</span>
            <span><Dot color="var(--kind-self)" />{say.self}</span>
          </span>
        </div>
        <span className="sky-note">{who === "mind" && mode === "links" ? `${modeHint("links")} Meaning is for your person's view.` : modeHint(mode)}</span>

        {notes.map((n) => <span key={n} className="sky-note">{n}</span>)}
        {engineMode === "meaning" && mState.kind === "ready" && mState.note ? <span className="sky-note">{mState.note}</span> : null}
        {sky.truncated.memories && (
          <div className="row small">
            {exhausted ? (
              <span className="faint">No further memories came back, so this is as many as can be drawn.</span>
            ) : (
              <>
                <Button small onClick={drawMore} disabled={moreBusy}>{moreBusy ? "Reading…" : "Draw more memories"}</Button>
                <span className="faint">A bigger sky is slower to move.</span>
              </>
            )}
            {moreError ? <span className="red">{isApiError(moreError) ? moreError.message : "That page could not be read."}</span> : null}
          </div>
        )}

        {empty ? (
          <div className="empty">
            <span className="t">{say.Poss} sky is empty.</span>
            <span>No entities and no memories yet. When {say.who} {say.you ? "start" : "starts"} to write, the stars appear here.</span>
          </div>
        ) : (
          <div className="sky-split">
            <section className={`sky-stage${look === "chart" ? " chart" : ""}`} aria-label={`${ownerSky}, drawn as a graph`}>
              <SkyCanvas
                ref={canvas}
                graph={graph}
                ages={ages}
                mode={engineMode}
                look={look}
                depth={depth}
                rings={rings}
                selected={selIndex}
                label={canvasLabel(graph, engineMode, say.you ? "Your" : name, ownerSky)}
                describedBy="sky-keys"
                onSelect={onCanvasSelect}
                onSettling={setSettling}
              />
              <div className="sky-tools">
                <button type="button" aria-label="Zoom in" onClick={() => canvas.current?.zoomIn()}>+</button>
                <button type="button" aria-label="Zoom out" onClick={() => canvas.current?.zoomOut()}>−</button>
                <button type="button" className="fit" onClick={() => canvas.current?.fit()}>Fit</button>
              </div>
              <span className="mono sky-foot">{footer}{settling ? " · settling…" : ""}</span>
              {overlay && <MeaningMessage loaded={loaded} link={links?.settings} onRetry={res.reload} />}
            </section>

            <SkyPanel
              ownMemories={say.you ? "your own memories" : `${name}'s own memories`}
              info={info}
              ageNote={ageNote}
              selectedKey={sel ? selectionKey(sel) : null}
              lists={lists}
              advice={{
                alone: checkAdvice("alone", pronouns, name, say.you),
                unlinked: checkAdvice("unlinked", pronouns, name, say.you),
                unembedded: checkAdvice("unembedded", pronouns, name, say.you),
              }}
              themes={themes}
              readAt={sky.generated_at}
              databaseLink={links?.database}
              offers={numbers ? { count: numbers.offers, note: offersNote(say.you, name, pronouns) } : null}
              onPick={pick}
              onTheme={(x, y) => canvas.current?.flyToPoint(x * MEANING_SCALE, y * MEANING_SCALE)}
            />
          </div>
        )}
        <p id="sky-keys" className="sky-note">
          With the sky focused: <kbd>+</kbd> and <kbd>−</kbd> zoom, <kbd>0</kbd> fits it, the arrow keys move it, <kbd>Esc</kbd> clears the selection.
          Everything in it is also in the lists and the selected card beside it. {graph.stats.entities > 0 && `${groupDigits(graph.stats.entities)} entities, ${groupDigits(graph.stats.memories)} memories.`}
        </p>
      </div>

      {surfacing && <Margin id="sky-surfacing" section={surfacing} />}
      {offered && <Margin id="sky-offered" section={offered} />}
    </>
  );
}
