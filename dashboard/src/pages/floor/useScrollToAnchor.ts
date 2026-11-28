/**
 * Scroll to the section an address names (lib/views/floor.ts `anchorOf`) when the page opens on it and when the fragment
 * changes. The sections above it load as it opens and move it down, so it is brought into view again once they have
 * settled, unless the person has already scrolled or pressed a key. Nothing happens for an address with no section.
 */

import { useEffect } from "react";
import type { FloorAnchor } from "../../lib/views/floor";

export function useScrollToAnchor(anchor: FloorAnchor | null): void {
  useEffect(() => {
    if (!anchor) return;
    let moved = false;
    const mark = (): void => {
      moved = true;
    };
    const go = (): void => document.getElementById(anchor)?.scrollIntoView({ block: "start" });
    const first = window.requestAnimationFrame(go);
    const settle = window.setTimeout(() => {
      if (!moved) go();
    }, 600);
    window.addEventListener("wheel", mark, { passive: true, once: true });
    window.addEventListener("touchmove", mark, { passive: true, once: true });
    window.addEventListener("keydown", mark, { once: true });
    return () => {
      window.cancelAnimationFrame(first);
      window.clearTimeout(settle);
      window.removeEventListener("wheel", mark);
      window.removeEventListener("touchmove", mark);
      window.removeEventListener("keydown", mark);
    };
  }, [anchor]);
}
