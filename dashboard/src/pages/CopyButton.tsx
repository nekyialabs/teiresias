/**
 * A button that copies a piece of text to the clipboard and says that it did. If the browser will not let the
 * page copy (it does not offer the clipboard on a plain-http address that is not this machine), it says so and
 * leaves the text selectable. The text is only ever handed to the clipboard; it is not stored anywhere.
 */

import { useEffect, useRef, useState } from "react";
import { Button } from "../kit";

export function CopyButton({ value, label = "Copy", what }: { value: string; label?: string; what?: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(value);
      setState("copied");
    } catch {
      setState("failed");
    }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState("idle"), 3000);
  }

  return (
    <>
      <Button small onClick={() => void copy()} aria-label={what ? `${label} ${what}` : undefined}>
        {state === "copied" ? "Copied" : label}
      </Button>
      <span className="sr-only" role="status">{state === "copied" ? "Copied to the clipboard." : state === "failed" ? "Could not copy." : ""}</span>
      {state === "failed" && <span className="small red">The browser would not copy it. Select it and copy by hand.</span>}
    </>
  );
}
