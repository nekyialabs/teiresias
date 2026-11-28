/**
 * Light: a mind as a pale point with a halo of its own hue. It takes the hue from the nearest element that set
 * --mind (lib/hues.ts `hueVars`), so put a mind's colour on the element round it, or pass it as `style`.
 *
 *   breathing  the mind is awake: the light breathes (six seconds), the one thing in the house that loops
 *   trouble    something is wrong: a coral ring round it (the ring wins over the breath, so it stays still and clear)
 *   large      the big one beside a mind's name
 *   state      "out" is a dashed ring (not shown to the house), "dim" a thin ring of its hue (asleep)
 *
 * A light says nothing in words; the page puts the words beside it, and `label` is for a screen reader when
 * nothing beside it does.
 */

import type { CSSProperties } from "react";
import { cx } from "./basics";

export function Light({ breathing, trouble, large, state, label, className, style }: {
  breathing?: boolean;
  trouble?: boolean;
  large?: boolean;
  state?: "out" | "dim";
  label?: string;
  className?: string;
  style?: CSSProperties;
}) {
  const classes = cx("light", large && "lg", state, trouble && "trouble", breathing && !trouble && !state && "breath", className);
  return label ? (
    <span className={classes} style={style} role="img" aria-label={label} />
  ) : (
    <span className={classes} style={style} aria-hidden="true" />
  );
}
