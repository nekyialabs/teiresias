/**
 * ArrivalMain: the page's <main>, arriving out of the mist the way it came (shell/useDepthEntry.ts). Whatever draws a
 * page's <main> draws it through this, so the depth is written down only when a page is really on screen: a page
 * that is still loading (a lazy one) has not arrived, and the one before it is still the last depth.
 */

import type { ReactNode } from "react";
import { cx } from "../kit";
import { useDepthEntry } from "./useDepthEntry";

export function ArrivalMain({ className, children }: { className: string; children: ReactNode }) {
  const entry = useDepthEntry();
  return (
    <main id="main" key={entry.key} className={cx(className, entry.className)} tabIndex={-1}>
      {children}
    </main>
  );
}
