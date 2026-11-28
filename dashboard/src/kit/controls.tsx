/**
 * Switch and Field. Both are plain, labelled and reachable by keyboard.
 */

import { forwardRef, useId, type InputHTMLAttributes, type ReactNode } from "react";
import { cx } from "./basics";

// ── Switch ──────────────────────────────────────────────────────────────

interface SwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  /** The name of the setting. */
  label: string;
  /** What it does, in a sentence. */
  description?: ReactNode;
  disabled?: boolean;
  /** Something on the right of the name (a chip saying who chose, and when). */
  aside?: ReactNode;
}

/**
 * A compact switch with its name and what it does. It is a button with role="switch" and aria-checked, so
 * Space and Enter flip it and a screen reader says "on" or "off"; the label and description are tied to it.
 * It is controlled: the page decides what a flip does (and may refuse it).
 */
export function Switch({ checked, onChange, label, description, disabled, aside }: SwitchProps) {
  const id = useId();
  return (
    <div className="opt">
      <div className="what">
        <span className="name" id={`${id}-n`}>{label}</span>
        {description && <span className="muted" id={`${id}-d`}>{description}</span>}
      </div>
      {aside}
      <button
        type="button"
        role="switch"
        className="switch"
        aria-checked={checked}
        aria-labelledby={`${id}-n`}
        aria-describedby={description ? `${id}-d` : undefined}
        disabled={disabled}
        onClick={() => onChange(!checked)}
      />
    </div>
  );
}

// ── Field ───────────────────────────────────────────────────────────────

interface FieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "className" | "id"> {
  label: string;
  hint?: ReactNode;
  /** A plain sentence; when set the input is marked invalid and the sentence is announced. */
  error?: string | null;
  mono?: boolean;
}

/** A label, an input, a hint and an error: wired together so a screen reader reads all four. */
export const Field = forwardRef<HTMLInputElement, FieldProps>(function Field({ label, hint, error, mono, ...input }, ref) {
  const id = useId();
  const described = [hint ? `${id}-h` : "", error ? `${id}-e` : ""].filter(Boolean).join(" ") || undefined;
  return (
    <div className="field">
      <label className="lbl" htmlFor={id}>{label}</label>
      <input
        ref={ref}
        id={id}
        className={cx("input", mono && "mono")}
        aria-invalid={error ? true : undefined}
        aria-describedby={described}
        {...input}
      />
      {hint && <span className="hint" id={`${id}-h`}>{hint}</span>}
      {error && <span className="field-error" id={`${id}-e`} role="alert">{error}</span>}
    </div>
  );
});
