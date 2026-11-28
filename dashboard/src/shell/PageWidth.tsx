/**
 * The person's choice of how wide a mind's page is drawn (lib/width.ts), and the small switch in the bar that sets it. The
 * choice lives in memory for as long as the page is open (a module-level value, so it outlasts a shell being drawn again) and
 * is never written to the browser's storage.
 */

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { WIDTH_CHOICES, WIDTH_HINTS, WIDTH_LABELS, type WidthChoice } from "../lib/width";

let remembered: WidthChoice = "auto";

const WidthCtx = createContext<{ choice: WidthChoice; choose: (c: WidthChoice) => void }>({ choice: "auto", choose: () => {} });

export function WidthProvider({ children }: { children: ReactNode }) {
  const [choice, setChoice] = useState<WidthChoice>(remembered);
  const choose = useCallback((c: WidthChoice) => {
    remembered = c;
    setChoice(c);
  }, []);
  const value = useMemo(() => ({ choice, choose }), [choice, choose]);
  return <WidthCtx.Provider value={value}>{children}</WidthCtx.Provider>;
}

export function useWidthChoice(): WidthChoice {
  return useContext(WidthCtx).choice;
}

/** Four small buttons in the bar: Auto, Reading, Wide, Full. */
export function WidthSwitch() {
  const { choice, choose } = useContext(WidthCtx);
  return (
    <div className="width-switch" role="group" aria-label="Page width">
      <span className="width-label" aria-hidden="true">Width</span>
      {WIDTH_CHOICES.map((c) => (
        <button key={c} type="button" aria-pressed={choice === c} title={WIDTH_HINTS[c]} onClick={() => choose(c)}>
          {WIDTH_LABELS[c]}
          <span className="sr-only">: {WIDTH_HINTS[c]}</span>
        </button>
      ))}
    </div>
  );
}
