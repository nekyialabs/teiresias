/**
 * The pieces the front desk is made of: a line the house says, a blank inside a sentence, a word to click, the rows of
 * detail under a sentence, a list of steps with their times, and the one quiet line a long piece of work rewrites.
 * Markup only. The look is in desk.css; what each step does is in its hook beside it.
 *
 *   Lines rise in one after another: `rise(n)` gives the nth line its place.
 */

import { useId, type CSSProperties, type ElementType, type InputHTMLAttributes, type ReactNode, type Ref } from "react";
import { cx } from "../../kit";
import { stepFill } from "../../lib/setup/words";
import "./desk.css";

/** The nth line to rise (0 is the first); each is about a third of a second after the one before. */
export const rise = (n: number): CSSProperties => ({ "--i": n }) as CSSProperties;

/** A line the house says. `q` is the quieter, grey kind; `size` is the headline (`big`) or the smaller kind (`mid`). */
export function Say({ as: Tag = "p", size, q, line, className, children }: { as?: ElementType; size?: "big" | "mid"; q?: boolean; line?: number; className?: string; children: ReactNode }) {
  return (
    <Tag className={cx("say", size, q && "q", line !== undefined && "rise", className)} style={line !== undefined ? rise(line) : undefined}>
      {children}
    </Tag>
  );
}

/** Where the person is, as a still line that fills and the words beside it. Nothing moves but the width, once, as a step is taken. */
export function Fill({ at, total, label, name }: { at: number; total: number; label?: string; name: string }) {
  const f = stepFill(at, total, label);
  return (
    <div className="fill" role="progressbar" aria-label={name} aria-valuemin={1} aria-valuemax={f.total} aria-valuenow={f.now} aria-valuetext={f.words}>
      <div className="track"><span style={{ width: `${f.percent}%` }} /></div>
      <span className="words-beside">{f.words}</span>
    </div>
  );
}

/** The grey second half of a sentence. */
export const Quiet2 = ({ children }: { children: ReactNode }) => <span className="q">{children}</span>;

interface BlankProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size" | "className" | "id" | "value" | "onChange"> {
  /** What the blank is, for a screen reader (a real label, only not drawn). */
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** Characters wide, at least; it grows with what is typed. */
  min?: number;
  mono?: boolean;
  /** A sentence about this blank that a screen reader should hear with it (a problem, a hint). */
  describedBy?: string;
  invalid?: boolean;
  inputRef?: Ref<HTMLInputElement>;
}

/**
 * A blank inside a sentence: an underlined input with a real, visually hidden label (the sr-only pattern: clipped, never
 * display:none, so it stays in the accessible name). It is also given as `aria-label`, so the name is the same in every
 * browser and tool: some read a placeholder in preference to a label.
 */
export function Blank({ label, value, onChange, min = 8, mono, describedBy, invalid, inputRef, ...rest }: BlankProps) {
  const id = useId();
  return (
    <>
      <label htmlFor={id} className="sr-only">{label}</label>
      <input
        id={id}
        ref={inputRef}
        aria-label={label}
        className={cx("blank", mono && "mono")}
        size={Math.min(40, Math.max(min, value.length + 1))}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-describedby={describedBy}
        aria-invalid={invalid ? true : undefined}
        {...rest}
      />
    </>
  );
}

/** One word of a choice inside a sentence: a real button that says whether it is the one chosen. */
export function Word({ pressed, onClick, disabled, children }: { pressed: boolean; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <button type="button" className="word" aria-pressed={pressed} onClick={onClick} disabled={disabled}>
      {children}
    </button>
  );
}

/** Detail under the sentences. A flat list of rows; there are no cards. */
export function Aside({ line, label, children }: { line?: number; label?: string; children: ReactNode }) {
  return (
    <dl className={cx("aside", line !== undefined && "rise")} style={line !== undefined ? rise(line) : undefined} aria-label={label}>
      {children}
    </dl>
  );
}

export type Tone = "ok" | "warn" | "bad";

/** A row: a key in mono capitals, the value, and on the right a mark or a button. `tone` colours the value. */
export function Row({ k, tone, mono, id, alert, children, mark, markTone, action }: { k: string; tone?: Tone; mono?: boolean; id?: string; /** A problem: a screen reader is told at once. */ alert?: boolean; children: ReactNode; mark?: string; markTone?: Tone; action?: ReactNode }) {
  return (
    <div className="r">
      <dt className="k">{k}</dt>
      <dd className={cx("v", tone, mono && "mono")} id={id} role={alert ? "alert" : undefined}>{children}</dd>
      <dd className="x">{action ?? (mark ? <span className={cx("mark", markTone)} aria-hidden="true">{mark}</span> : null)}</dd>
    </div>
  );
}

export type StageState = "done" | "run" | "wait" | "failed";
export interface StageItem {
  state: StageState;
  text: ReactNode;
  /** How long it took; "now" while it runs. */
  took?: string;
}

const MARK: Record<StageState, string> = { done: "✓", run: "•", wait: "·", failed: "✗" };
const SAID: Record<StageState, string> = { done: "done", run: "working", wait: "waiting", failed: "failed" };

/** The steps of a piece of work with their times. A screen reader hears each step's state. */
export function Stages({ items, label, line }: { items: readonly StageItem[]; label: string; line?: number }) {
  return (
    <ol className={cx("stages", line !== undefined && "rise")} style={line !== undefined ? rise(line) : undefined} aria-label={label}>
      {items.map((item, index) => (
        <li key={index} className={cx("stage", item.state)}>
          <span className="m" aria-hidden="true">{MARK[item.state]}</span>
          <span className="t"><span className="sr-only">{SAID[item.state]}: </span>{item.text}</span>
          <span className="w">{item.took ?? ""}</span>
        </li>
      ))}
    </ol>
  );
}

/**
 * The one quiet line: a dot in the mind's colour and a few words, rewritten as the work goes on. It is a status
 * region, so a screen reader hears each new line. `lit`: the work is done and the dot glows.
 */
export function QuietLine({ children, working = true, lit }: { children: ReactNode; working?: boolean; lit?: boolean }) {
  return (
    <div className="quiet" role="status" aria-live="polite">
      <span className={cx("pip-dot", working && "working", lit && "lit")} aria-hidden="true" />
      <span className="t">{children}</span>
    </div>
  );
}
