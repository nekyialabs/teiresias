/**
 * A status strip: a few labelled numbers in a row, for a glance under the words. A fact's tone is a colour and,
 * for trouble, a word beside it too, so colour is never the only sign. `compact` is the size on a mind's card.
 */

export interface FactView {
  label: string;
  value: string;
  note: string | null;
  tone: "ok" | "bad" | "plain";
}

export function Facts({ facts, label, compact }: { facts: readonly FactView[]; label: string; compact?: boolean }) {
  return (
    <dl className={compact ? "facts compact" : "facts"} aria-label={label}>
      {facts.map((f) => (
        <div key={f.label} className={`fact ${f.tone}`}>
          <dt>{f.label}</dt>
          <dd>
            <span className="v">{f.value}</span>
            {f.note && <span className="n">{f.note}</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}
