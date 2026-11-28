/**
 * The floor's own contents: one row of links to its sections, held at the top of the window while you read, with the
 * section you are in lit. The links change only the address's fragment, so the Database, the landing and the logs keep
 * their own place in the address (pages/floor/useSectionParams.ts).
 */

import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { FLOOR_NAV, type FloorAnchor } from "../../lib/views/floor";

export function FloorNav() {
  const { search } = useLocation();
  const [here, setHere] = useState<FloorAnchor>(FLOOR_NAV[0].id);

  useEffect(() => {
    if (typeof IntersectionObserver !== "function") return;
    const seen = new Map<string, number>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) seen.set(e.target.id, e.isIntersecting ? e.boundingClientRect.top : Number.POSITIVE_INFINITY);
        // The section in view is the highest one whose top is on the screen (or just above it).
        let best: FloorAnchor | null = null;
        let bestTop = Number.POSITIVE_INFINITY;
        for (const { id } of FLOOR_NAV) {
          const top = seen.get(id);
          if (top !== undefined && top !== Number.POSITIVE_INFINITY && Math.abs(top) < Math.abs(bestTop)) { best = id; bestTop = top; }
        }
        if (best) setHere(best);
      },
      { rootMargin: "-64px 0px -55% 0px", threshold: 0 },
    );
    for (const { id } of FLOOR_NAV) {
      const el = document.getElementById(id);
      if (el) observer.observe(el);
    }
    return () => observer.disconnect();
  }, []);

  return (
    <nav className="floor-nav" aria-label="On this floor">
      {FLOOR_NAV.map(({ id, label }) => (
        <Link key={id} to={{ search, hash: `#${id}` }} aria-current={here === id ? "location" : undefined} onClick={() => setHere(id)}>
          {label}
        </Link>
      ))}
    </nav>
  );
}
