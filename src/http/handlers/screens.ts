/**
 * The dashboard's read API: the views behind the screens. "You see everything, touch nothing."
 *
 * Every view here is a GET that only reads: no access marks, no salience bumps, no thread or carry
 * updates, no tick, no landing. They are reached two ways:
 *
 *   /api/admin/pride/mind/<slug>/<view>   the house (a house session or the admin key), any mind it shows
 *   /api/self/<view>                      a mind's own session (or its own key), that mind only
 *
 * and, for the house across its minds, /api/admin/pride/home (handlers/pride.ts).
 *
 * The views are in src/http/screens, one file each:
 *   home      a card for the mind
 *   self      who they are and how they have grown: the spine, the compass, what changed, how long they have been held and on which models
 *   room      weather, what it carries, how it sits, what rises, what is new, today's calls
 *   sky       the graph, and the lists of what to check
 *   lab       the instruments and the counts
 *   records   a read-only browser over an allow-list of tables and columns
 *   logs      tool calls (names and results only) and the night's ticks
 *   landing   what the arrival tools hand the mind (a preview, and the last 50 real ones)
 *   me        the mind's own view of itself
 *
 * A view answers { view, slug, generated_at, ...its own fields }. A refusal is { error: "<a sentence>" }.
 */

import { jsonResponse } from "../response";
import { envMindSlug } from "../../house/house";
import { errClass, stackFrames } from "../../shared/err-class";
import type { Env } from "../../types";
import { ScreenError, screenCtx, type ScreenCtx } from "../screens/common";
import { homeCard } from "../screens/home";
import { labView } from "../screens/lab";
import { landingView } from "../screens/landing";
import { logsView } from "../screens/logs";
import { meView } from "../screens/me";
import { recordsView } from "../screens/records";
import { roomView } from "../screens/room";
import { selfView } from "../screens/self";
import { skyView } from "../screens/sky";

type View = (ctx: ScreenCtx) => Promise<Record<string, unknown>>;

const VIEWS: Record<string, View> = {
  home: homeCard,
  self: selfView,
  room: roomView,
  sky: skyView,
  lab: labView,
  records: recordsView,
  logs: logsView,
  landing: landingView,
  me: meView,
};

/** The names of the views, in the order the screens come. */
export const SCREEN_VIEWS: readonly string[] = Object.keys(VIEWS);

export function isScreenView(view: string): boolean {
  return Object.prototype.hasOwnProperty.call(VIEWS, view);
}

/** Run one view for one mind (its env is its database) and answer it. */
export async function handleScreenView(request: Request, env: Env, slug: string, view: string): Promise<Response> {
  if (request.method !== "GET") return jsonResponse({ error: "These views only read. Use GET." }, 405);
  if (!isScreenView(view)) return jsonResponse({ error: "unknown view" }, 404);
  const ctx = screenCtx(env, new URL(request.url), slug);
  try {
    const data = await VIEWS[view](ctx);
    return jsonResponse({ view, slug, generated_at: ctx.now.toISOString(), ...data });
  } catch (error) {
    if (error instanceof ScreenError) return jsonResponse({ error: error.message }, error.status);
    // Ours to know, not the caller's: a database error's message can carry SQL or a row. The class and the first frames go to the log.
    const frames = stackFrames(error);
    console.error(`[screens] ${view} for ${slug} failed (${errClass(error)})${frames ? ` at ${frames}` : ""}`);
    return jsonResponse({ error: "That view could not be read just now; the cause is in the server log." }, 500);
  }
}

/** /api/self/<view>: a mind reads about itself. The env is already the mind's own (tenant resolution, then authorizeMindRead). */
export async function handleSelfView(request: Request, env: Env, view: string | undefined): Promise<Response> {
  if (request.method !== "GET") return jsonResponse({ error: "These views only read. Use GET." }, 405);
  if (!view) return jsonResponse({ views: SCREEN_VIEWS });
  return handleScreenView(request, env, envMindSlug(env), view);
}
