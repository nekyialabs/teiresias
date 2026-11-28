/**
 * Card, Bento, Table, LogList, Tabs, PageTop: the page's furniture.
 */

import { useEffect, useRef, type CSSProperties, type ElementType, type HTMLAttributes, type ReactNode } from "react";
import { Link, NavLink, type LinkProps } from "react-router-dom";
import { cx } from "./basics";

// ── Card ────────────────────────────────────────────────────────────────

interface CardProps extends Omit<HTMLAttributes<HTMLElement>, "style"> {
  as?: ElementType;
  /** No padding: for a table or a picture that runs to the edge. */
  flush?: boolean;
  dashed?: boolean;
  /** Spans in the bento: columns 2-4, and two rows. */
  span?: 2 | 3 | 4;
  tall?: boolean;
  /** This card is waiting on something: it wears a still lilac edge. */
  waiting?: boolean;
  style?: CSSProperties;
}

const spanClass = (span?: 2 | 3 | 4, tall?: boolean): string | false => cx(span && `s${span}`, tall && "r2") || false;

/** A bento module. `waiting` wraps it in a still lilac edge (it does not move). */
export function Card({ as: Tag = "section", flush, dashed, span, tall, waiting, className, style, children, ...rest }: CardProps) {
  const card = (
    <Tag className={cx("card", flush && "flush", dashed && "dashed", !waiting && spanClass(span, tall), className)} style={waiting ? undefined : style} {...rest}>
      {children}
    </Tag>
  );
  if (!waiting) return card;
  return (
    <div className={cx("beam", spanClass(span, tall))} style={style}>
      {card}
    </div>
  );
}

/** A whole card that is a link (a mind's card on Home). */
export function CardLink({ span, tall, flush, dashed, className, style, children, ...rest }: Omit<LinkProps, "style"> & { span?: 2 | 3 | 4; tall?: boolean; flush?: boolean; dashed?: boolean; style?: CSSProperties }) {
  return (
    <Link className={cx("card", flush && "flush", dashed && "dashed", spanClass(span, tall), className)} style={style} {...rest}>
      {children}
    </Link>
  );
}

/** The grid modules sit in: four columns, two on a narrow screen, one on a phone. */
export function Bento({ cols = 4, className, children }: { cols?: 2 | 3 | 4; className?: string; children: ReactNode }) {
  const cls = cols === 4 ? "bento" : cols === 3 ? "grid3" : "grid2";
  return <div className={cx(cls, className)}>{children}</div>;
}

// ── Table ───────────────────────────────────────────────────────────────

/**
 * A table that scrolls sideways rather than break the page. `caption` is for screen readers.
 *
 * A table wider than its card is told apart from one that fits (`data-wide`): it is kept to about 70% of the screen
 * tall, so its sideways scrollbar is always in view and not under the last of many rows, and its header row stays
 * at the top while the rows scroll. A soft fade at the right edge (and the left, once scrolled) says there is more
 * that way. A table that fits keeps its natural height and looks as it always did. A table is only a reader of
 * what it is given: the fade and the scrollbar are drawn by the browser from the table's own size.
 */
export function Table({ caption, children }: { caption?: string; children: ReactNode }) {
  const shell = useRef<HTMLDivElement | null>(null);
  const wrap = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const outer = shell.current;
    const scroller = wrap.current;
    if (!outer || !scroller) return;
    const update = (): void => {
      const room = scroller.scrollWidth - scroller.clientWidth;
      const wide = room > 1;
      outer.toggleAttribute("data-wide", wide);
      outer.toggleAttribute("data-more-right", wide && scroller.scrollLeft < room - 1);
      outer.toggleAttribute("data-more-left", wide && scroller.scrollLeft > 1);
      // The fades stop short of the scrollbars, which belong to the table's own box.
      outer.style.setProperty("--tbl-bar-x", `${Math.max(0, scroller.offsetWidth - scroller.clientWidth)}px`);
      outer.style.setProperty("--tbl-bar-y", `${Math.max(0, scroller.offsetHeight - scroller.clientHeight)}px`);
    };
    update();
    scroller.addEventListener("scroll", update, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(scroller);
    if (scroller.firstElementChild) observer?.observe(scroller.firstElementChild);
    window.addEventListener("resize", update);
    return () => {
      scroller.removeEventListener("scroll", update);
      observer?.disconnect();
      window.removeEventListener("resize", update);
    };
  }, []);

  return (
    <div className="tbl-shell" ref={shell}>
      <div className="tbl-wrap" ref={wrap}>
        <table className="tbl">
          {caption && <caption className="sr-only">{caption}</caption>}
          {children}
        </table>
      </div>
      <span className="tbl-fade left" aria-hidden="true" />
      <span className="tbl-fade right" aria-hidden="true" />
    </div>
  );
}

// ── LogList ─────────────────────────────────────────────────────────────

export type LogState = "done" | "running" | "waiting" | "failed";

export interface LogItem {
  state: LogState;
  text: ReactNode;
  /** How long it took, or "…" while it runs. */
  took?: string;
}

const LOG_CLASS: Record<LogState, string> = { done: "ok", running: "run", waiting: "wait", failed: "fail" };

/** Steps of something that is happening: a state word, what it is, how long. `waiting` puts a still lilac edge around it. */
export function LogList({ items, waiting, label }: { items: LogItem[]; waiting?: boolean; label?: string }) {
  const list = (
    <ol className="log" aria-live="polite" aria-label={label}>
      {items.map((item, index) => (
        <li key={index}>
          <span className={LOG_CLASS[item.state]}>{item.state}</span>
          <span>{item.text}</span>
          <span className="faint">{item.took ?? ""}</span>
        </li>
      ))}
    </ol>
  );
  if (!waiting) return list;
  return (
    <div className="beam">
      {list}
    </div>
  );
}

// ── Tabs ────────────────────────────────────────────────────────────────

export interface TabItem {
  to: string;
  label: string;
  /** Only the exact address is current (for a tab whose siblings live below it). */
  end?: boolean;
}

/** Pills of links. The router marks the current one with aria-current="page". */
export function Tabs({ label, items }: { label: string; items: TabItem[] }) {
  return (
    <nav className="tabs" aria-label={label}>
      {items.map((item) => (
        <NavLink key={item.to} to={item.to} end={item.end}>
          {item.label}
        </NavLink>
      ))}
    </nav>
  );
}

// ── PageTop ─────────────────────────────────────────────────────────────

export interface Crumb {
  label: string;
  to?: string;
}

export interface PageTopProps {
  crumbs: Crumb[];
  title: ReactNode;
  small?: boolean;
  /** Chips under the title. */
  meta?: ReactNode;
  /** The mind's or the house's voice line, on the right (or under the title when `voiceBelow`). */
  voice?: ReactNode;
  voiceBelow?: boolean;
  /** Tabs, on the right. */
  tabs?: ReactNode;
}

/** The head of a page: crumbs, the title in the serif, and a voice line and tabs. */
export function PageTop({ crumbs, title, small, meta, voice, voiceBelow, tabs }: PageTopProps) {
  return (
    <>
      <div className="top">
        <div className="stack">
          <nav className="crumbs" aria-label="Where you are">
            {crumbs.map((crumb, index) => (
              <span key={index}>
                {index > 0 && " / "}
                {crumb.to ? <Link to={crumb.to}>{crumb.label}</Link> : crumb.label}
              </span>
            ))}
          </nav>
          <h1 className={cx("title", small && "sm")}>{title}</h1>
          {meta && <div className="row" style={{ gap: 6 }}>{meta}</div>}
          {voice && voiceBelow && <p className="voice muted" style={{ margin: 0, fontSize: 17 }}>{voice}</p>}
        </div>
        {voice && !voiceBelow && <p className="voice muted" style={{ margin: 0, maxWidth: "40ch", fontSize: 18 }}>{voice}</p>}
        {tabs}
      </div>
    </>
  );
}
