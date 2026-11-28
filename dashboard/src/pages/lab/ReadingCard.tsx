/**
 * The Database's reading card: one row of a table, opened over the page to be read, the page behind blurred and faded.
 *
 * Where the server says a table has its own text (a memory, an entry, a thread: the column it flagged `long`), that
 * text is set large in the mind's serif voice with its colour beside it, and every other column follows as a labelled
 * detail. A table with no such column is all labelled details. Values are formatted as the table formats them (a date
 * as a date, a state as a chip). The card moves between the rows of the page that is open with the left and right arrows
 * or its Previous and Next buttons, and stops at the edge of the page (it does not ask the server for another).
 * Escape closes it and focus goes back to the row. Nothing in it edits, copies to edit, or deletes a row: the one
 * button besides closing and moving is "Copy text", which puts the words on the clipboard and changes nothing.
 *
 * Everything is text: a value is never put on the page as markup. The frame, focus and scroll rules are the kit's Modal.
 * The choices (which column is the text, the details, the neighbours) are lib/views/reading.ts.
 */

import { useEffect, useId, useRef, useState } from "react";
import { Button, Chip, Modal } from "../../kit";
import { hueVars } from "../../lib/hues";
import type { HomeCardOk } from "../../lib/types";
import { groupDigits } from "../../lib/format";
import { buildDetails, cardTitle, mainText, mainTextColumn, mainTextCut, positionLabel, rowName, rowState, stepIndex, stepOfKey } from "../../lib/views/reading";
import { columnLabel, stateTone, type RecordsPage } from "../../lib/views/records";

interface ReadingCardProps {
  page: RecordsPage;
  /** Which row of `page.rows` is open. */
  index: number;
  /** The mind whose database this is: its colour, its name and its zone. */
  card: HomeCardOk;
  nowMs: number;
  /** Move to another row of the same page. */
  onIndex: (index: number) => void;
  onClose: () => void;
  /** The row to give focus back to when the card closes. */
  returnFocus: () => HTMLElement | null;
}

type Copy = "idle" | "done" | "failed";

export function ReadingCard({ page, index, card, nowMs, onIndex, onClose, returnFocus }: ReadingCardProps) {
  const titleId = useId();
  const body = useRef<HTMLDivElement | null>(null);
  const [copy, setCopy] = useState<Copy>("idle");

  const row = page.rows[index] ?? {};
  const count = page.rows.length;
  const main = mainText(page.columns, row);
  const mainColumn = mainTextColumn(page.columns);
  const details = buildDetails(page.columns, row, nowMs, card.mind.timezone, page.long_text_cut_at);
  const state = rowState(page.columns, row);
  const previous = stepIndex(index, count, -1);
  const next = stepIndex(index, count, 1);
  const cut = main ? mainTextCut(main.text, page.long_text_cut_at) : false;

  // A new row starts at its top, and a button that has just become unavailable (the edge of the page) does not leave focus nowhere.
  useEffect(() => {
    setCopy("idle");
    const frame = body.current?.closest<HTMLElement>('[role="dialog"]');
    if (!frame) return;
    frame.scrollTop = 0;
    const active = document.activeElement;
    if (!active || active === document.body || (active instanceof HTMLButtonElement && active.disabled)) frame.focus();
  }, [index]);

  useEffect(() => {
    if (copy === "idle") return;
    const timer = window.setTimeout(() => setCopy("idle"), 2500);
    return () => window.clearTimeout(timer);
  }, [copy]);

  const copyText = async (): Promise<void> => {
    if (!main) return;
    try {
      await navigator.clipboard.writeText(main.text);
      setCopy("done");
    } catch {
      setCopy("failed");
    }
  };

  const onKey = (event: KeyboardEvent): void => {
    const step = stepOfKey(event.key, { ctrl: event.ctrlKey, meta: event.metaKey, alt: event.altKey, shift: event.shiftKey });
    if (step === null) return;
    event.preventDefault();
    const to = stepIndex(index, count, step);
    if (to !== null) onIndex(to);
  };

  return (
    <Modal labelledBy={titleId} onClose={onClose} returnFocus={returnFocus} onKeyDown={onKey} className="rc" style={hueVars(card.mind.hue, card.slug)}>
      <div className="rc-head">
        <h2 id={titleId}>{cardTitle(page.label, rowName(page.columns, row, index))}</h2>
        {state && <Chip tone={stateTone(state)}>{state}</Chip>}
        <Button small onClick={onClose}>Close</Button>
      </div>

      <div className="rc-body" ref={body}>
        {mainColumn && (
          <>
            {main ? <p className="voice rc-main">{main.text}</p> : <p className="voice rc-main none">There is no text in this row.</p>}
            <div className="rc-sub small muted">
              <span>{columnLabel(mainColumn.key)}</span>
              {main && <Button small onClick={() => void copyText()}>Copy text</Button>}
              <span role="status" aria-live="polite">{copy === "done" ? "Copied." : copy === "failed" ? "Could not copy; select the text and copy it." : ""}</span>
              {cut && <span className="faint">The list keeps the first {groupDigits(page.long_text_cut_at)} characters of a text; the database holds all of it.</span>}
            </div>
          </>
        )}

        <dl className="rc-details">
          {details.map((d) => {
            const wide = d.view.kind === "long" || d.column.long === true;
            return (
              <div key={d.key} className={wide ? "wide" : undefined}>
                <dt>{d.label}</dt>
                {d.view.kind === "state" ? (
                  <dd><Chip tone={stateTone(d.view.text)}>{d.view.text}</Chip></dd>
                ) : (
                  <dd className={d.view.kind === "mono" ? "m" : d.view.kind === "empty" ? "empty-cell" : undefined}>
                    {d.view.text}
                    {d.view.cut && <span className="faint"> … cut at {groupDigits(page.long_text_cut_at)} characters</span>}
                  </dd>
                )}
              </div>
            );
          })}
        </dl>
      </div>

      <div className="rc-foot">
        <span className="row" style={{ gap: 8 }}>
          <Button small disabled={previous === null} onClick={() => previous !== null && onIndex(previous)}>Previous</Button>
          <span className="small muted" role="status" aria-live="polite">{positionLabel(index, count)}</span>
          <Button small disabled={next === null} onClick={() => next !== null && onIndex(next)}>Next</Button>
        </span>
        <span className="keys"><kbd>←</kbd> <kbd>→</kbd> move between rows · <kbd>Esc</kbd> closes</span>
      </div>
    </Modal>
  );
}
