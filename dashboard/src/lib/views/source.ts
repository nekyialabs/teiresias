/**
 * Where the Room and the Sky read from. The same two bodies serve the house (a person looking at one of the
 * minds, `/api/admin/pride/mind/<slug>/...`) and a mind looking at itself (`/api/self/...`, read-only), so
 * each is given a source: who is looking, and how to read. Reads only, through lib/api.ts (which is the
 * only place that calls the server). The Meaning picture is for the house: a mind's own session is refused
 * it by the server, so a mind's source never asks.
 */

import { getMeaning, getMindView, getSelfView, isApiError } from "../api";
import { mergeMore, moreMemoryPage, normalizeMeaning, normalizeSky, readSky, type MeaningView, type SkyLoad, type SkyView } from "./sky";
import { normalizeRoom, type RoomView } from "./room";
import type { MindSource } from "./mindSource";

const read = (s: MindSource, view: string, query: Record<string, string | number | undefined> | undefined, signal: AbortSignal): Promise<unknown> =>
  s.kind === "house" ? getMindView(s.slug, view, query, signal) : getSelfView(view, query, signal);

export async function loadRoom(s: MindSource, signal: AbortSignal): Promise<RoomView> {
  return normalizeRoom(await read(s, "room", undefined, signal));
}

/**
 * The sky, with as many pages of memories as the draw budget allows (see readSky in sky.ts). The first ask is
 * for the most the server will give a page; a server that refuses that with a 400 is asked again plainly.
 */
export function loadSky(s: MindSource, signal: AbortSignal): Promise<SkyLoad> {
  return readSky((query) => read(s, "sky", query, signal), (error) => isApiError(error) && error.status === 400, () => signal.aborted);
}

/** The Meaning picture for the house; null when the server does not have it, or when a mind is looking (it may not). */
export async function loadMeaning(s: MindSource, signal: AbortSignal): Promise<MeaningView | null> {
  if (s.kind !== "house") return null;
  const raw = await getMeaning(s.slug, signal);
  return raw === null ? null : normalizeMeaning(raw);
}

/** One more page of memories beyond the draw budget, for a person who asked to draw them all (a bigger sky is slower to move). `added` is 0 when the page brought nothing new. */
export async function loadMoreMemories(s: MindSource, sky: SkyView, signal: AbortSignal): Promise<{ sky: SkyView; added: number }> {
  const page = moreMemoryPage(sky);
  if (!page) return { sky, added: 0 };
  const more = normalizeSky(await read(s, "sky", { memory_limit: page.limit, memory_offset: page.offset }, signal));
  return mergeMore(sky, more);
}
