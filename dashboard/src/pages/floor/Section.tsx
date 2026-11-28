/**
 * One plain section of the floor: a margin label (the heading and a few words under it) and the body beside it. The ids are
 * the page's anchors (`#answering`, `#records`, `#database`, `#landing`, `#logs`), and `scroll-margin-top` keeps a section's
 * heading in view when an address scrolls to it.
 */

import type { ReactNode } from "react";
import type { FloorAnchor } from "../../lib/views/floor";

export function FloorSection({ id, title, sub, children }: { id: FloorAnchor; title: string; sub: string; children: ReactNode }) {
  return (
    <section className="floor-sec" id={id} aria-labelledby={`${id}-h`}>
      <div className="lab">
        <h2 id={`${id}-h`}>{title}</h2>
        <p>{sub}</p>
      </div>
      <div className="body">{children}</div>
    </section>
  );
}
