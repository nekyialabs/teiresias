/**
 * How wide a mind's page is drawn. The descent (the gauge and the page) is always centred; the person chooses how wide it
 * may grow: Auto (each page its natural width: reading for the levels that are words, wide for the sky and the floor),
 * Reading, Wide or Full. The choice is kept while the page is open and is never written to the browser's storage.
 * No DOM, no React: tests/dashboard-width.test.ts holds it.
 */

import type { ViewId } from "./routes";

export type WidthChoice = "auto" | "reading" | "wide" | "full";
export type Width = "reading" | "wide" | "full";

export const WIDTH_CHOICES: readonly WidthChoice[] = ["auto", "reading", "wide", "full"];

export const WIDTH_LABELS: Record<WidthChoice, string> = { auto: "Auto", reading: "Reading", wide: "Wide", full: "Full" };

/** Said to a screen reader for each choice. worded: DRAFT (Fable), awaiting Simon */
export const WIDTH_HINTS: Record<WidthChoice, string> = {
  auto: "each page at its own width",
  reading: "a narrow column for reading",
  wide: "a wider page",
  full: "as wide as the window",
};

/** The pages whose natural width is wide: the sky needs room, and the floor's tables do. */
const WIDE_VIEWS: ReadonlySet<ViewId> = new Set<ViewId>(["mindRising", "ownRising", "mindFloor"]);

export function naturalWidthOf(view: ViewId | null | undefined): Exclude<Width, "full"> {
  return view && WIDE_VIEWS.has(view) ? "wide" : "reading";
}

/** The width a page is drawn at: the person's choice, or the page's own when the choice is Auto. */
export function widthOf(choice: WidthChoice, view: ViewId | null | undefined): Width {
  return choice === "auto" ? naturalWidthOf(view) : choice;
}

/** The class the descent wears for a width. */
export function widthClass(width: Width): string {
  return `w-${width}`;
}

export function isWidthChoice(value: unknown): value is WidthChoice {
  return typeof value === "string" && (WIDTH_CHOICES as readonly string[]).includes(value);
}
