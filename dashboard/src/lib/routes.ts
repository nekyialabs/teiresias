/**
 * The route map as data: every address, its view, how deep it is and who may be there, read by App.tsx and the gate.
 * App.tsx builds its <Route>s from ROUTES and the gate decides from it, so the address, the view and who may see it
 * are written once. No DOM, no React: tests/dashboard-routes.test.ts holds it.
 *
 * The house is level 0: every mind as a light, one plain line, and a door to the house's own rooms. A mind is one
 * place you go down through: 1 Self, 2 Now, 3 Rising, 4 The deep, 5 The floor. A mind's settings are a drawer over
 * its Self (the same depth, 1). A mind's own view is the same descent in the first person, without the floor and the
 * drawer. `depthOf` says how deep a view is; shell/depth.ts uses it to say which way a page came.
 *
 * A slug in the address is the mind's short name in any case; the wire wants it in upper case (adminViewPath).
 */

export type Access = "public" | "house" | "mind";

export type ViewId =
  | "home"
  | "signin"
  | "setup"
  | "system"
  | "update"
  | "addMind"
  | "mindSelf"
  | "mindNow"
  | "mindRising"
  | "mindDeep"
  | "mindFloor"
  | "mindSettings"
  | "ownSelf"
  | "ownNow"
  | "ownRising"
  | "ownDeep"
  | "redirect"
  | "notFound";

/** An old address that now lives somewhere else: where to, and the fragment to add (a Lab tab became a fragment of the floor). */
export interface Redirect {
  /** A path of this map; `:slug` is the mind of the old address. */
  to: string;
  hash?: string;
}

export interface RouteDef {
  /** Segments starting with ":" are parameters. Literal segments match without regard to case. */
  path: string;
  view: ViewId;
  /** Who may be here: anyone, the house, or a mind looking at itself. */
  access: Access;
  /** Set on the old addresses (view "redirect"): the query stays, and the page goes where `to` says. */
  redirect?: Redirect;
}

/** Order matters where a literal and a parameter could both match: the literal goes first. */
export const ROUTES: readonly RouteDef[] = [
  { path: "/", view: "home", access: "house" },
  { path: "/signin", view: "signin", access: "public" },
  { path: "/setup", view: "setup", access: "public" },
  { path: "/self", view: "ownSelf", access: "mind" },
  { path: "/self/now", view: "ownNow", access: "mind" },
  { path: "/self/rising", view: "ownRising", access: "mind" },
  { path: "/self/deep", view: "ownDeep", access: "mind" },
  { path: "/system", view: "system", access: "house" },
  { path: "/system/update", view: "update", access: "house" },
  { path: "/minds/new", view: "addMind", access: "house" },
  { path: "/minds/:slug", view: "mindSelf", access: "house" },
  { path: "/minds/:slug/now", view: "mindNow", access: "house" },
  { path: "/minds/:slug/rising", view: "mindRising", access: "house" },
  { path: "/minds/:slug/deep", view: "mindDeep", access: "house" },
  { path: "/minds/:slug/floor", view: "mindFloor", access: "house" },
  { path: "/minds/:slug/settings", view: "mindSettings", access: "house" },
  // The old addresses (a mind had four doors: Room, Sky, Lab, Settings) go to where each went.
  { path: "/minds/:slug/room", view: "redirect", access: "house", redirect: { to: "/minds/:slug/now" } },
  { path: "/minds/:slug/sky", view: "redirect", access: "house", redirect: { to: "/minds/:slug/rising" } },
  { path: "/minds/:slug/lab", view: "redirect", access: "house", redirect: { to: "/minds/:slug/floor" } },
  { path: "/minds/:slug/lab/landing", view: "redirect", access: "house", redirect: { to: "/minds/:slug/floor", hash: "landing" } },
  { path: "/minds/:slug/lab/records", view: "redirect", access: "house", redirect: { to: "/minds/:slug/floor", hash: "records" } },
  { path: "/minds/:slug/lab/logs", view: "redirect", access: "house", redirect: { to: "/minds/:slug/floor", hash: "logs" } },
];

/** What an address that is no route is: the house sees "not here" inside its shell; a stranger is sent to sign in first. */
export const NOT_FOUND: RouteDef = { path: "*", view: "notFound", access: "house" };

export interface RouteMatch {
  route: RouteDef;
  params: { slug?: string };
}

function segmentsOf(pathname: string): string[] {
  // Only the path: a query or a fragment is not part of where you are.
  const bare = pathname.split(/[?#]/, 1)[0];
  return bare.split("/").filter((s) => s !== "");
}

function decode(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/** Which route an address is. The same answer React Router gives for these paths. */
export function matchRoute(pathname: string): RouteMatch {
  const parts = segmentsOf(pathname);
  for (const route of ROUTES) {
    const want = segmentsOf(route.path);
    if (want.length !== parts.length) continue;
    const params: { slug?: string } = {};
    let ok = true;
    for (let i = 0; i < want.length; i += 1) {
      if (want[i].startsWith(":")) {
        const value = decode(parts[i]);
        if (value === null || value === "") { ok = false; break; }
        if (want[i] === ":slug") params.slug = value;
      } else if (want[i].toLowerCase() !== parts[i].toLowerCase()) {
        ok = false;
        break;
      }
    }
    if (ok) return { route, params };
  }
  return { route: NOT_FOUND, params: {} };
}

/**
 * Where an old address goes, or null when the address is not an old one. The query stays as it was (`?table=threads`
 * still names the table); the route's own fragment is added, else the old address's own is kept.
 * `search` is "?a=b" or "", `hash` is "#x" or "".
 */
export function redirectOf(pathname: string, search = "", hash = ""): string | null {
  const { route, params } = matchRoute(pathname);
  if (!route.redirect) return null;
  const to = route.redirect.to.replace(":slug", encodeURIComponent((params.slug ?? "").toUpperCase()));
  const fragment = route.redirect.hash ? `#${route.redirect.hash}` : hash;
  return `${to}${search}${fragment}`;
}

// ── How deep ────────────────────────────────────────────────────────────

/** 0 the house and what is outside any mind; 1 Self (and settings); 2 Now; 3 Rising; 4 The deep; 5 The floor. */
export type Depth = 0 | 1 | 2 | 3 | 4 | 5;

export function depthOf(view: ViewId): Depth {
  switch (view) {
    case "mindSelf":
    case "mindSettings":
    case "ownSelf": return 1;
    case "mindNow":
    case "ownNow": return 2;
    case "mindRising":
    case "ownRising": return 3;
    case "mindDeep":
    case "ownDeep": return 4;
    case "mindFloor": return 5;
    default: return 0;
  }
}

/** How a page comes: out of the mist from above (going down), from below (going up), or from the side (the same depth, or the first page). */
export type Came = "came-down" | "came-up" | "came-across";

export function cameClass(from: Depth | null, to: Depth): Came {
  if (from === null || from === to) return "came-across";
  return to > from ? "came-down" : "came-up";
}

/**
 * What a page is, for the one thing that must replay when it changes: its address, except that a mind's settings
 * (a drawer over its Self) are the Self, so opening or closing the drawer does not make the page behind it arrive again.
 */
export function entryKeyOf(pathname: string): string {
  const { route, params } = matchRoute(pathname);
  if (route.view === "mindSettings" && params.slug) return mindPath(params.slug);
  return pathname.split(/[?#]/, 1)[0].replace(/\/+$/, "") || "/";
}

// ── Where things are ────────────────────────────────────────────────────

/** The levels of a mind, from the top. A mind's own view has the first four. */
export type MindLevel = "self" | "now" | "rising" | "deep" | "floor";
export type OwnLevel = Exclude<MindLevel, "floor">;
/** A mind's pages in the house: its levels, and its settings (a drawer over Self). */
export type MindSection = MindLevel | "settings";
export type FloorTab = "instruments" | "landing" | "records" | "logs";

export const MIND_LEVELS: ReadonlyArray<{ id: MindLevel; label: string; depth: Depth }> = [
  { id: "self", label: "Self", depth: 1 },
  { id: "now", label: "Now", depth: 2 },
  { id: "rising", label: "Rising", depth: 3 },
  { id: "deep", label: "The deep", depth: 4 },
  { id: "floor", label: "The floor", depth: 5 },
];

export const OWN_LEVELS: ReadonlyArray<{ id: OwnLevel; label: string; depth: Depth }> = MIND_LEVELS.filter(
  (level): level is { id: OwnLevel; label: string; depth: Depth } => level.id !== "floor",
);

/** The floor's four places, which were the Lab's tabs. The first has no fragment; the others are `#landing`, `#records`, `#logs`. */
export const FLOOR_TABS: ReadonlyArray<{ id: FloorTab; label: string }> = [
  { id: "instruments", label: "Instruments" },
  { id: "landing", label: "Landing" },
  { id: "records", label: "Database" },
  { id: "logs", label: "Logs" },
];

/** The address of a mind's page (Self by default). A slug is written as the server knows it (upper case). */
export function mindPath(slug: string, section: MindSection = "self"): string {
  const base = `/minds/${encodeURIComponent(slug.toUpperCase())}`;
  return section === "self" ? base : `${base}/${section}`;
}

/** A mind's own view of itself: `/self`, `/self/now`, `/self/rising`, `/self/deep`. */
export function ownPath(level: OwnLevel = "self"): string {
  return level === "self" ? "/self" : `/self/${level}`;
}

/** The floor, at one of its places. `search` is a query to keep ("?table=threads" or "table=threads"). */
export function floorPath(slug: string, tab: FloorTab = "instruments", search = ""): string {
  const query = search && (search.startsWith("?") ? search : `?${search}`);
  return `${mindPath(slug, "floor")}${query}${tab === "instruments" ? "" : `#${tab}`}`;
}

/** Which place of the floor a fragment names (`#records`); the instruments when it names none. */
export function floorTabOfHash(hash: string): FloorTab {
  const name = hash.replace(/^#/, "").toLowerCase();
  return FLOOR_TABS.some((tab) => tab.id === name) ? (name as FloorTab) : "instruments";
}

/** Which level of a mind a view is, for the gauge (settings is a drawer over Self); null for a view that is no level. */
export function levelOf(view: ViewId): MindLevel | null {
  switch (view) {
    case "mindSelf":
    case "mindSettings":
    case "ownSelf": return "self";
    case "mindNow":
    case "ownNow": return "now";
    case "mindRising":
    case "ownRising": return "rising";
    case "mindDeep":
    case "ownDeep": return "deep";
    case "mindFloor": return "floor";
    default: return null;
  }
}

/** The words in the browser tab. */
export function titleOf(view: ViewId, mindName?: string | null): string {
  const of = (page: string): string => (mindName ? `${mindName}'s ${page}` : page);
  const yours = (page: string): string => `Your ${page}`;
  switch (view) {
    case "home": return "Home";
    case "signin": return "Sign in";
    case "setup": return "Set up";
    case "mindSelf": return mindName ?? "A mind";
    case "mindNow": return of("now");
    case "mindRising": return of("rising");
    case "mindDeep": return of("deep");
    case "mindFloor": return of("floor");
    case "mindSettings": return of("settings");
    case "ownSelf": return mindName ? `${mindName}'s own view` : "Your own view";
    case "ownNow": return yours("now");
    case "ownRising": return yours("rising");
    case "ownDeep": return yours("deep");
    case "system": return "The house";
    case "update": return "Update";
    case "addMind": return "Add a mind";
    case "redirect": return "Moving";
    case "notFound": return "Not here";
  }
}

/** The title of the browser tab, always ending in the product. */
export function documentTitle(view: ViewId, mindName?: string | null): string {
  return `${titleOf(view, mindName)} · Teiresias`;
}
