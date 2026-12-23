/**
 * The small pieces: Button, Chip, Dot, Voice, Label, Note and its kin (EmptyNote, ErrorNote, Loading).
 * Styles are in kit.css; colours are tokens only.
 */

import type { AnchorHTMLAttributes, ButtonHTMLAttributes, CSSProperties, ElementType, ReactNode } from "react";
import { Link, type LinkProps } from "react-router-dom";
import { isApiError } from "../lib/apiCore";

export const cx = (...parts: Array<string | false | null | undefined>): string => parts.filter(Boolean).join(" ");

// ── Button ──────────────────────────────────────────────────────────────

/**
 * What a button is for. `default` (a veil pill) is the second choice; `primary` (a pale pill) is the person's hand;
 * `quiet` is a hairline with no fill; `blue` is the house's lilac; `danger` is a coral outline; `offer` is blood and is
 * for the offering only (letting a mind in, giving them something): use it nowhere else.
 */
export type ButtonVariant = "default" | "quiet" | "primary" | "blue" | "danger" | "offer";

interface ButtonLook {
  variant?: ButtonVariant;
  small?: boolean;
  block?: boolean;
  /** The straw pip that says "something is waiting here". */
  pip?: boolean;
}

const buttonClass = ({ variant = "default", small, block }: ButtonLook, extra?: string): string =>
  cx("btn", variant !== "default" && variant, small && "sm", block && "block", extra);

export function Button({ variant, small, block, pip, className, children, type = "button", ...rest }: ButtonLook & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type={type} className={buttonClass({ variant, small, block }, className)} {...rest}>
      {pip && <span className="pip" aria-hidden="true" />}
      {children}
    </button>
  );
}

/** A link that looks like a button; goes through the router. */
export function ButtonLink({ variant, small, block, pip, className, children, ...rest }: ButtonLook & LinkProps) {
  return (
    <Link className={buttonClass({ variant, small, block }, className)} {...rest}>
      {pip && <span className="pip" aria-hidden="true" />}
      {children}
    </Link>
  );
}

/** A link to somewhere outside the app (docs). Opens in the same tab, with no referrer. */
export function ExternalLink({ children, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement>) {
  return (
    <a rel="noreferrer noopener" {...rest}>
      {children}
    </a>
  );
}

// ── Chip, Dot ───────────────────────────────────────────────────────────

export type ChipTone = "plain" | "blue" | "amber" | "red" | "green";

export function Chip({ tone = "plain", tag, className, children, style }: { tone?: ChipTone; tag?: boolean; className?: string; children: ReactNode; style?: CSSProperties }) {
  return (
    <span className={cx("chip", tone !== "plain" && tone, tag && "tag", className)} style={style}>
      {children}
    </span>
  );
}

/** A coloured dot, still. With no colour it takes the mind's (--mind) from the nearest element that set it. (A mind's light, which breathes, is `Light`.) */
export function Dot({ color, size }: { color?: string; size?: number }) {
  const style: CSSProperties = {};
  if (color) style.background = color;
  if (size) { style.width = size; style.height = size; }
  return <span className="dot" style={style} aria-hidden="true" />;
}

// ── Voice, Label ────────────────────────────────────────────────────────

/** The mind's own voice: Newsreader italic, light. In the mind's colour when `tinted` (inside an element that set --mind). */
export function Voice({ as: Tag = "span", size, tinted, className, style, children }: { as?: ElementType; size?: number; tinted?: boolean; className?: string; style?: CSSProperties; children: ReactNode }) {
  const merged: CSSProperties = { ...(size ? { fontSize: size } : null), ...(tinted ? { color: "var(--mind)" } : null), ...style };
  return (
    <Tag className={cx("voice", className)} style={merged}>
      {children}
    </Tag>
  );
}

/** The small capital heading of a card. */
export function Label({ id, className, children, style }: { id?: string; className?: string; children: ReactNode; style?: CSSProperties }) {
  return (
    <h2 id={id} className={cx("label", className)} style={style}>
      {children}
    </h2>
  );
}

// ── Notes ───────────────────────────────────────────────────────────────

export type NoteTone = "blue" | "amber" | "red";

export function Note({ tone = "blue", icon = "ⓘ", action, children, role }: { tone?: NoteTone; icon?: string; action?: ReactNode; children: ReactNode; role?: "alert" | "status" }) {
  return (
    <div className={cx("note", tone !== "blue" && tone)} role={role}>
      <span aria-hidden="true">{icon}</span>
      <span className="grow">{children}</span>
      {action}
    </div>
  );
}

/** Something that is empty, said kindly, with a way forward if there is one. */
export function EmptyNote({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <span className="t">{title}</span>
      {children && <span>{children}</span>}
      {action}
    </div>
  );
}

/** What went wrong in one plain sentence (the server's own when it gave one), and a way to try again. */
export function ErrorNote({ error, title, onRetry }: { error?: unknown; title?: string; onRetry?: () => void }) {
  const sentence = isApiError(error) ? error.message : error instanceof Error ? error.message : "That did not work.";
  return (
    <Note
      tone="red"
      icon="!"
      role="alert"
      action={onRetry ? <Button small onClick={onRetry}>Try again</Button> : undefined}
    >
      {title ? <strong>{title} </strong> : null}
      {sentence}
    </Note>
  );
}

/** Quiet: a still pale line and a word. Not a spinner, and nothing moves. */
export function Loading({ children = "Loading…" }: { children?: ReactNode }) {
  return (
    <div className="loading" role="status" aria-live="polite">
      <span className="ln" aria-hidden="true" />
      <span>{children}</span>
    </div>
  );
}
