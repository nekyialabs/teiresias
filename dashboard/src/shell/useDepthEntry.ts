/**
 * useDepthEntry: which way a page came, so it can arrive out of the mist in that direction.
 *
 * The house is level 0 and a mind is five levels down (lib/routes.ts `depthOf`). Going down the page comes from
 * below (came-down), going up from above (came-up), and the same depth, or the first page of the visit, from the
 * side (came-across). The depth of the page you were on is kept in a variable of this module, not in the browser's
 * storage: it lives as long as the page does and is gone with it.
 *
 *   const entry = useDepthEntry();
 *   <main key={entry.key} className={entry.className}>…</main>
 *
 * Only shell/ArrivalMain.tsx calls it, so the depth is written down by the page that is really on screen, not by a
 * shell that has already been told to go to a page whose code is still on its way.
 *
 * The key changes with the address, so the arrival plays again on every page; the class is fixed for as long as the
 * page stays (so a page that re-renders, or a settings drawer opening over it, does not arrive twice). base.css
 * has the three motions, and with reduced motion they are cross-fades.
 */

import { useEffect, useMemo } from "react";
import { useLocation } from "react-router-dom";
import { cameClass, depthOf, entryKeyOf, matchRoute, type Came, type Depth } from "../lib/routes";

/** The depth of the page that was last on screen; null before the first. */
let lastDepth: Depth | null = null;

export interface DepthEntry {
  /** Put on the page's <main> so the arrival plays again for each address. */
  key: string;
  className: Came;
  depth: Depth;
}

export function useDepthEntry(): DepthEntry {
  const { pathname } = useLocation();
  const key = entryKeyOf(pathname);
  const depth = depthOf(matchRoute(pathname).route.view);
  // Read the last depth while drawing, write it after the page is on screen, so drawing twice (StrictMode) says the same thing twice.
  const className = useMemo(() => cameClass(lastDepth, depth), [key]);
  useEffect(() => {
    lastDepth = depth;
  }, [key, depth]);
  return { key, className, depth };
}
