/** One section of the settings drawer: a small heading (h3, under the drawer's own h2) and what belongs to it. */

import { useId, type ReactNode } from "react";
import "./drawer.css";

export function Section({ title, careful, children }: { title: string; careful?: boolean; children: ReactNode }) {
  const id = useId();
  return (
    <section className={careful ? "dr-sec careful" : "dr-sec"} aria-labelledby={id}>
      <h3 id={id} className="dr-kicker">{title}</h3>
      {children}
    </section>
  );
}
