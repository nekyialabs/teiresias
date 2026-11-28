/**
 * The jump box: Ctrl-K (⌘K on a Mac) anywhere in the house, or the "Jump" button in the bar, opens a small card with a
 * line to type in and the places that fit (lib/jump.ts). The arrows move, Enter goes, Escape closes. Read-only like
 * everything else: it only moves you about.
 */

import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useNavigate } from "react-router-dom";
import { Modal } from "../kit";
import { filterJumps, jumpTargets } from "../lib/jump";
import { useRoster } from "../state/Roster";

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const JUMP_KEYS = isMac ? "⌘K" : "Ctrl K";

export function JumpButton() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    function onKey(e: KeyboardEvent): void {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((was) => !was);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <>
      <button type="button" className="jump-open" onClick={() => setOpen(true)} aria-keyshortcuts={isMac ? "Meta+K" : "Control+K"}>
        Jump <kbd>{JUMP_KEYS}</kbd>
      </button>
      {open && <JumpBox onClose={() => setOpen(false)} />}
    </>
  );
}

function JumpBox({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const { mindsForRail } = useRoster();
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement | null>(null);
  const targets = useMemo(() => jumpTargets(mindsForRail.map((m) => ({ slug: m.slug, name: m.name }))), [mindsForRail]);
  const found = useMemo(() => filterJumps(targets, query), [targets, query]);
  const chosen = Math.min(at, Math.max(0, found.length - 1));

  useEffect(() => input.current?.focus(), []);

  function go(to: string): void {
    onClose();
    navigate(to);
  }

  function onKey(e: ReactKeyboardEvent<HTMLInputElement>): void {
    if (e.key === "ArrowDown") { setAt((chosen + 1) % Math.max(1, found.length)); e.preventDefault(); }
    else if (e.key === "ArrowUp") { setAt((chosen - 1 + found.length) % Math.max(1, found.length)); e.preventDefault(); }
    else if (e.key === "Enter" && found[chosen]) { go(found[chosen].to); e.preventDefault(); }
  }

  return (
    <Modal labelledBy="jump-title" onClose={onClose} className="jump">
      <h2 id="jump-title" className="sr-only">Jump to a place</h2>
      <input
        ref={input}
        className="jump-input"
        type="text"
        role="combobox"
        aria-expanded="true"
        aria-controls="jump-list"
        aria-activedescendant={found[chosen] ? `jump-${chosen}` : undefined}
        aria-autocomplete="list"
        placeholder="Go to… (a mind, a level, Logs, Settings)"
        value={query}
        onChange={(e) => { setQuery(e.target.value); setAt(0); }}
        onKeyDown={onKey}
        autoComplete="off"
        spellCheck={false}
      />
      <ul id="jump-list" className="jump-list" role="listbox" aria-label="Places">
        {found.map((t, i) => (
          <li
            key={t.id}
            id={`jump-${i}`}
            role="option"
            aria-selected={i === chosen}
            className="jump-row"
            onMouseMove={() => setAt(i)}
            onClick={() => go(t.to)}
          >
            <span className="jump-label">{t.label}</span>
            <span className="jump-hint">{t.hint}</span>
          </li>
        ))}
        {found.length === 0 && <li className="jump-none">No place by that name.</li>}
      </ul>
      <p className="jump-keys">↑ ↓ to move · Enter to go · Esc to close</p>
    </Modal>
  );
}
