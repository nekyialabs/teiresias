/**
 * The panel beside the Sky: the star in focus, the themes of the Meaning picture, and the lists that say where
 * to look when something seems wrong (entities standing alone, memories with no links, memories not embedded),
 * and how many offers wait. It is the accessible twin of the canvas: everything here is a real button or real
 * text. Picking an item selects it (and the sky flies to it if it is drawn). In a list, the arrow keys move from
 * one item to the next, Home and End go to the ends, and Enter or Space picks.
 */

import { useState, type KeyboardEvent } from "react";
import { Link } from "react-router-dom";
import { Chip, Dot } from "../kit";
import { clockTime, groupDigits } from "../lib/format";
import { listCutNote, type CheckItem, type CheckLists, type KindsList, type MeaningCluster, type SelectedInfo, type SkySelection } from "../lib/views/sky";

interface Props {
  /** "Wren's own memories", or "your own memories". */
  ownMemories: string;
  info: SelectedInfo | null;
  /** "3 days old" for the star in focus, when it has an age. */
  ageNote: string;
  selectedKey: string | null;
  lists: CheckLists;
  advice: { alone: string; unlinked: string; unembedded: string };
  themes: MeaningCluster[];
  readAt: string;
  databaseLink?: string;
  /** How many offers wait, and what to say of them; null when that is not known. */
  offers: { count: number; note: string } | null;
  onPick: (selection: SkySelection) => void;
  onTheme: (x: number, y: number) => void;
}

const kindColour = (group: string): string => (group === "none" ? "var(--text-2)" : `var(--kind-${group})`);

/** Move focus between the buttons of a list with the arrow keys. */
function roving(e: KeyboardEvent<HTMLElement>): void {
  const keys = ["ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft", "Home", "End"];
  if (!keys.includes(e.key)) return;
  const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button[data-pick]"));
  const at = items.indexOf(document.activeElement as HTMLButtonElement);
  if (at < 0) return;
  const next = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : e.key === "ArrowDown" || e.key === "ArrowRight" ? Math.min(items.length - 1, at + 1) : Math.max(0, at - 1);
  items[next]?.focus();
  e.preventDefault();
}

type CountTone = "coral" | "straw";
const countClass = (tone?: CountTone): string => (tone === "coral" ? "sky-count c" : tone === "straw" ? "sky-count s" : "sky-count");

function CheckGroup({
  title, tone, list, advice, selectedKey, onPick, chips, first,
}: {
  title: string;
  /** The count's colour: coral for the ones to fix soon, straw for slow work that is not an alarm, else the pale of an ordinary number. */
  tone?: CountTone;
  list: { total: number; items: CheckItem[] };
  advice: string;
  selectedKey: string | null;
  onPick: (s: SkySelection) => void;
  /** Show the items as pills in a wrap (names), or as rows (a number and some words). */
  chips?: boolean;
  first: number;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? list.items : list.items.slice(0, first);
  const cut = listCutNote(list.total, list.items.length);
  return (
    <div className="sky-check">
      <div className="sky-row"><span>{title}</span><span className={countClass(tone)}>{groupDigits(list.total)}</span></div>
      {list.items.length > 0 && (
        <div className={chips ? "sky-names" : "sky-rows"} role="group" aria-label={title} onKeyDown={roving}>
          {shown.map((item) =>
            chips ? (
              <button key={item.key} type="button" data-pick className="sky-pill" aria-pressed={selectedKey === item.key} onClick={() => onPick(item.selection)}>
                {item.label}
              </button>
            ) : (
              <button key={item.key} type="button" data-pick className="sky-chk" aria-pressed={selectedKey === item.key} onClick={() => onPick(item.selection)}>
                <span className="m">{item.sub}</span>
                <span>{item.label}</span>
              </button>
            ),
          )}
        </div>
      )}
      {list.items.length > first && (
        <button type="button" className="linkbtn" style={{ alignSelf: "flex-start" }} onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${groupDigits(list.items.length)}`}
        </button>
      )}
      {cut && <span className="sky-note">{cut}</span>}
      <span className="sky-note">{advice}</span>
    </div>
  );
}

/**
 * Links on: the kinds besides observations that reach no thing and no other memory. Counted per kind (the line), and the newest
 * named; they are not stars, so a row cannot be picked. The same definitions as search {view: "thing", survey: "unlinked"}.
 */
function KindsGroup({ list, first, title, tone, note }: { list: KindsList; first: number; title: string; tone: CountTone; note: string }) {
  const [all, setAll] = useState(false);
  const shown = all ? list.items : list.items.slice(0, first);
  const cut = listCutNote(list.total, list.items.length);
  return (
    <div className="sky-check">
      <div className="sky-row"><span>{title}</span><span className={countClass(tone)}>{groupDigits(list.total)}</span></div>
      <span className="small">{list.line}</span>
      {shown.length > 0 && (
        <div className="sky-rows" role="list" aria-label={title}>
          {shown.map((item) => (
            <div key={item.key} role="listitem" className="sky-chk still">
              <span className="m">{item.sub}</span>
              <span>{item.label}</span>
            </div>
          ))}
        </div>
      )}
      {list.items.length > first && (
        <button type="button" className="linkbtn" style={{ alignSelf: "flex-start" }} onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${groupDigits(list.items.length)}`}
        </button>
      )}
      {cut && <span className="sky-note">{cut}</span>}
      <span className="sky-note">{note}</span>
    </div>
  );
}

export function SkyPanel({ ownMemories, info, ageNote, selectedKey, lists, advice, themes, readAt, databaseLink, offers, onPick, onTheme }: Props) {
  return (
    <aside className="sky-side" aria-label="Selected, and what to check">
      <div className="sky-sel" aria-live="polite">
        {info ? (
          <>
            <p className="sky-lab">In focus</p>
            <p className="sky-selname">{info.title}</p>
            <div className="sky-chips">
              <Chip><Dot color={kindColour(info.group)} />{info.kindLabel}</Chip>
              <Chip>{info.facts}</Chip>
              {ageNote && <Chip>{ageNote}</Chip>}
            </div>
            <p className="sky-say">{info.text}</p>
            {info.flag && <span className="sky-flag">{info.flag}</span>}
            {info.drawn === false && <span className="sky-note">The list names it; it is beyond what this sky draws.</span>}
            {databaseLink && <Link className="sky-linky" to={databaseLink}>Open in the database →</Link>}
          </>
        ) : (
          <p className="sky-say dim">Hover a star to bring it into focus with what it touches. Click to keep it there; double-click to go to it.</p>
        )}
      </div>
      <div className="sep" />

      {themes.length > 0 && (
        <>
          <div className="sky-check">
            <div className="sky-row"><p className="sky-lab">Themes</p><span className="sky-count">{themes.length}</span></div>
            <div className="sky-rows" role="group" aria-label="Themes found in the memories" onKeyDown={roving}>
              {themes.map((t) => (
                <button key={t.id} type="button" data-pick className="sky-chk" onClick={() => onTheme(t.x, t.y)}>
                  <span className="m">{groupDigits(t.size)}</span>
                  <span className="sky-theme">{t.label}</span>
                </button>
              ))}
            </div>
            <span className="sky-note">Words from {ownMemories}, gathered by how alike the memories read. Choosing one moves the sky to it.</span>
          </div>
          <div className="sep" />
        </>
      )}

      <div className="sky-row"><p className="sky-lab">To check</p><span className="sky-note">read {clockTime(readAt)}</span></div>
      <CheckGroup title="Entities standing alone" tone="coral" list={lists.alone} advice={advice.alone} selectedKey={selectedKey} onPick={onPick} chips first={14} />
      <CheckGroup title="Memories with no links" tone="straw" list={lists.unlinked} advice={advice.unlinked} selectedKey={selectedKey} onPick={onPick} first={6} />
      {lists.onNoThing && <KindsGroup list={lists.onNoThing} first={6} title="Memories on no thing" tone="coral"
        note={'Journals, lessons, events, wants and predictions about no thing: the ones to fix soon. search {view: "thing", survey: "orphans"} names each with the call that puts it on a thing.'} />}
      {lists.unlinkedKinds && <KindsGroup list={lists.unlinkedKinds} first={6} title="Other memories with no links" tone="straw"
        note={'Journals, lessons, events, wants and predictions woven to no other memory: slow work, not an alarm. search {view: "thing", survey: "unwoven"} names each with the call that links it.'} />}
      <CheckGroup title="Not embedded" list={lists.unembedded} advice={advice.unembedded} selectedKey={selectedKey} onPick={onPick} first={6} />
      {offers && (
        <div className="sky-check">
          <div className="sky-row"><span>Offers waiting</span><span className="sky-count">{groupDigits(offers.count)}</span></div>
          <span className="sky-note">{offers.note}</span>
        </div>
      )}
    </aside>
  );
}
