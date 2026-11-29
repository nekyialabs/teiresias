/**
 * Where The deep reads from: the same two sources as the Room and the Sky (lib/views/mindSource.ts), the house looking at a
 * mind or a mind looking at itself. Reads only, through lib/api.ts. The lab view is the one the page cannot do without; the
 * two lists of records (memories in the deep, and who moved what down) are asked for alongside it, and a page of them that
 * cannot be read is left null, so the page says so in its own place and the rest stands.
 */

import { getMindView, getSelfView, isApiError } from "../api";
import { normalizeLab } from "./lab";
import type { MindSource } from "./mindSource";
import { normalizeRecordsPage, type RecordsPage } from "./records";
import type { DeepData } from "./deep";

const read = (s: MindSource, view: string, query: Record<string, string | number | undefined> | undefined, signal: AbortSignal): Promise<unknown> =>
  s.kind === "house" ? getMindView(s.slug, view, query, signal) : getSelfView(view, query, signal);

/** A page of records, or null when the server would not give it; an aborted read is still an abort. */
async function page(s: MindSource, query: Record<string, string | number>, signal: AbortSignal): Promise<RecordsPage | null> {
  try {
    return normalizeRecordsPage(await read(s, "records", query, signal));
  } catch (error) {
    if (signal.aborted) throw error;
    if (isApiError(error)) return null;
    throw error;
  }
}

export async function loadDeep(s: MindSource, signal: AbortSignal): Promise<DeepData> {
  const [lab, archived, moves] = await Promise.all([
    read(s, "lab", undefined, signal).then(normalizeLab),
    page(s, { table: "observations", state: "archived", sort: "archived", dir: "desc", size: 100 }, signal),
    // What is let go now, each memory once (the server's let_go state); newest first.
    page(s, { table: "deep_moves", state: "let_go", sort: "at", dir: "desc", size: 100 }, signal),
  ]);
  const at = Date.parse(lab.generated_at);
  return { lab, archived, moves, nowMs: Number.isFinite(at) && at > 0 ? at : Date.now() };
}
