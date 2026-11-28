/**
 * Confirm: the frame every "are you sure?" in the dashboard is drawn in. When it opens, focus moves into it, so a
 * keyboard or screen-reader person is where the question is and hears what it says (its `label`). Escape closes it,
 * and when it closes focus goes back to what opened it, if that is still on the page. It does not trap focus and
 * does not cover the page: it is a question beside the thing it is about, not a dialog over it.
 *
 * The opener is whatever had focus when the question appeared (the button that was pressed). Some browsers do not
 * focus a button on a mouse click; there the focus is simply not returned.
 *
 *   {asking && <Confirm label="Revoke Claude Code" onCancel={() => setAsking(false)}>…buttons…</Confirm>}
 */

import { createElement, useEffect, useRef, type CSSProperties, type FormEventHandler, type KeyboardEvent, type ReactNode } from "react";
import { cx } from "./basics";

interface ConfirmProps {
  /** What is being asked, in a few words: it is the question's accessible name. */
  label: string;
  /** Called on Escape. The cancel button calls the same thing. */
  onCancel: () => void;
  /** A form when the question has a field to fill in (typing a name to confirm). */
  as?: "div" | "form";
  onSubmit?: FormEventHandler<HTMLElement>;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}

export function Confirm({ label, onCancel, as = "div", onSubmit, className, style, children }: ConfirmProps) {
  const frame = useRef<HTMLElement | null>(null);
  const cancel = useRef(onCancel);
  cancel.current = onCancel;

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    frame.current?.focus();
    return () => {
      // Back to what opened it, unless the page has since moved focus somewhere on purpose.
      const now = document.activeElement;
      const lost = !now || now === document.body || frame.current?.contains(now) === true || now === frame.current;
      if (opener && opener.isConnected && lost) opener.focus();
    };
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key === "Escape") {
      event.stopPropagation();
      cancel.current();
    }
  };

  return createElement(
    as,
    {
      ref: (el: HTMLElement | null) => { frame.current = el; },
      className: cx("confirm", className),
      style,
      role: as === "form" ? undefined : "group",
      "aria-label": label,
      tabIndex: -1,
      onKeyDown,
      onSubmit,
    },
    children,
  );
}
