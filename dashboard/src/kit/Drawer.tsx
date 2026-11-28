/**
 * Drawer: a panel that slides in from the right over the page, with the page behind blurred. It is a Modal
 * (kit/Modal.tsx) drawn at the side, so it keeps everything the Modal keeps: focus goes in and stays in, Escape
 * (and a press on the page behind) closes it, the page behind is inert and does not scroll, and focus goes back
 * to what opened it. A mind's settings are a drawer over its Self.
 *
 *   {open && <Drawer labelledBy="set-title" onClose={close}><h2 id="set-title">…</h2>…</Drawer>}
 */

import type { CSSProperties, ReactNode } from "react";
import { Modal } from "./Modal";

export function Drawer({ labelledBy, onClose, returnFocus, className, style, children }: {
  /** The id of the heading inside that names the drawer. */
  labelledBy: string;
  onClose: () => void;
  returnFocus?: () => HTMLElement | null;
  className?: string;
  /** Custom properties (a mind's colour). */
  style?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <Modal drawer labelledBy={labelledBy} onClose={onClose} returnFocus={returnFocus} className={className} style={style}>
      {children}
    </Modal>
  );
}
