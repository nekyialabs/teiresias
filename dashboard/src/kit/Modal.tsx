/**
 * Modal: a card laid over the page, with the page behind it blurred and faded. It is what a person opens to read
 * something at length (the Database's reading card) and closes to go back to exactly where they were.
 *
 * What it keeps for whoever is using it, so no page has to remember:
 *   - `role="dialog"`, `aria-modal="true"`, named by the heading whose id is `labelledBy`;
 *   - focus moves into the card when it opens and cannot leave it (Tab and Shift+Tab go round; the page behind is
 *     marked `inert` too, so a screen reader does not wander off into it);
 *   - Escape closes it, and so does a press on the faded page behind; when it closes focus goes back to
 *     `returnFocus()` (the row that was being read), else to whatever had focus when it opened;
 *   - the page behind does not scroll (and does not shift sideways when its scrollbar goes);
 *   - on a phone it is a full-screen sheet, and the card scrolls inside itself, never past the screen.
 *
 * The blur is `backdrop-filter`; where that is not supported, or the person asked for less transparency or less
 * motion, the page behind is simply dimmed (kit.css). The card's own children are the page's: it brings no buttons.
 * The card is the scroller, so the keyboard scrolls it from the moment it opens.
 *
 *   {open && <Modal labelledBy="rc-title" onClose={close}>…<h2 id="rc-title">…</h2>…</Modal>}
 */

import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cx } from "./basics";

interface ModalProps {
  /** The id of the heading inside that names the card. */
  labelledBy: string;
  /** Called on Escape, on a press on the faded page behind, and by whatever close button the page draws. */
  onClose: () => void;
  /** Where focus goes when the card closes. Called then, so it can look at what is current by then. Else: what had focus on opening. */
  returnFocus?: () => HTMLElement | null;
  /** Any other key press while the card is open (the reading card's arrows). Called after the card has had its own say (Escape, Tab). */
  onKeyDown?: (event: KeyboardEvent) => void;
  className?: string;
  /** Slide in from the right as a drawer, not a card in the middle (kit/Drawer.tsx sets this). */
  drawer?: boolean;
  /** Custom properties for the card (a mind's colour): set on the layer, so the card inherits them. */
  style?: CSSProperties;
  children: ReactNode;
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

const visible = (el: HTMLElement): boolean => el.getClientRects().length > 0;

export function Modal({ labelledBy, onClose, returnFocus, onKeyDown, className, drawer, style, children }: ModalProps) {
  const layer = useRef<HTMLDivElement | null>(null);
  const frame = useRef<HTMLDivElement | null>(null);
  const close = useRef(onClose);
  const back = useRef(returnFocus);
  const keys = useRef(onKeyDown);
  close.current = onClose;
  back.current = returnFocus;
  keys.current = onKeyDown;

  useEffect(() => {
    const body = document.body;
    const opener = document.activeElement instanceof HTMLElement && document.activeElement !== body ? document.activeElement : null;

    // The page behind does not scroll, and does not jump when its scrollbar goes.
    const was = { overflow: body.style.overflow, paddingRight: body.style.paddingRight };
    const bar = Math.max(0, window.innerWidth - document.documentElement.clientWidth);
    body.style.overflow = "hidden";
    if (bar > 0) body.style.paddingRight = `${bar}px`;

    // Everything else on the page is out of reach while the card is open.
    const inerted: Element[] = [];
    for (const child of Array.from(body.children)) {
      if (child === layer.current || child.hasAttribute("inert")) continue;
      child.setAttribute("inert", "");
      inerted.push(child);
    }

    frame.current?.focus();

    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close.current();
        return;
      }
      if (event.key === "Tab" && frame.current) {
        const items = Array.from(frame.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(visible);
        const active = document.activeElement;
        if (items.length === 0) {
          event.preventDefault();
          frame.current.focus();
        } else if (!frame.current.contains(active) || active === frame.current) {
          event.preventDefault();
          (event.shiftKey ? items[items.length - 1] : items[0]).focus();
        } else if (event.shiftKey && active === items[0]) {
          event.preventDefault();
          items[items.length - 1].focus();
        } else if (!event.shiftKey && active === items[items.length - 1]) {
          event.preventDefault();
          items[0].focus();
        }
        return;
      }
      keys.current?.(event);
    };
    document.addEventListener("keydown", onKey);

    return () => {
      document.removeEventListener("keydown", onKey);
      for (const child of inerted) child.removeAttribute("inert");
      body.style.overflow = was.overflow;
      body.style.paddingRight = was.paddingRight;
      // Back to the row that was being read, unless the page has since put focus somewhere on purpose.
      const now = document.activeElement;
      const lost = !now || now === body || frame.current?.contains(now) === true || now === frame.current;
      const target = back.current?.() ?? opener;
      if (target && target.isConnected && lost) target.focus();
    };
  }, []);

  return createPortal(
    <div
      ref={layer}
      className={cx("modal-layer", drawer && "is-drawer")}
      style={style}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close.current();
      }}
    >
      <div ref={frame} className={cx("modal", drawer && "drawer", className)} role="dialog" aria-modal="true" aria-labelledby={labelledBy} tabIndex={-1}>
        {children}
      </div>
    </div>,
    document.body,
  );
}
