/**
 * The gate: what to do with an address, given what the server says about the house and about you.
 * Pure (tests/dashboard-gate.test.ts). The React side (state/Session.tsx, shell/Gate.tsx) only asks it and obeys.
 *
 *   no password set yet      everything goes to /setup (the first-run guide)
 *   password set, /setup     public only before a password. After it, /setup is the guide's remaining steps (3 to 7), for a signed-in
 *                            house whose guide is not finished; for anyone else the door is closed: on to sign in, or home
 *   guide not finished       a signed-in house that opens "/" is taken to /setup to carry on; every other address is let through,
 *                            and the guide can be left (finished) from any of its steps, so nobody is held in it
 *   signed out               /signin only; anything else goes there, remembering where you were going
 *   house session            the house shell; /signin and a mind's own view (/self, /self/now, /self/rising, /self/deep) send you home
 *   mind session             the mind's own view (/self and the levels under it) and nothing else; its bar has no other mind in it
 *   an old address           (/minds/:slug/room, /sky, /lab and the lab's tabs) is decided as a house address; the page then moves on to where it went
 */

import { matchRoute } from "./routes";
import type { Session, SetupStatus } from "./types";

export type Shell = "public" | "house" | "mind";

export type GateDecision =
  | { action: "allow"; shell: Shell }
  | { action: "redirect"; to: string };

export interface GateInput {
  status: SetupStatus;
  /** null when signed out. */
  session: Session | null;
  /** The address: the path, and the query if there is one (a sign-in address carries where to go next). */
  pathname: string;
  /**
   * Whether the first-run guide is open to a signed-in house: it has one and it is not finished (GET /api/admin/setup).
   * undefined when the server has not said (still asking, or it could not): then /setup stays closed and "/" is not redirected.
   */
  guideOpen?: boolean;
}

/**
 * Where to go after signing in. Only a path inside this app is taken: it must start with one "/", and not
 * "//" (another site), not "\" (some browsers read it as "/"), and carry no scheme. Anything else is home.
 */
export function safeNext(next: string | null | undefined): string {
  if (!next) return "/";
  if (!next.startsWith("/") || next.startsWith("//") || next.includes("\\")) return "/";
  if (/[\u0000-\u001f]/.test(next)) return "/";
  // Not back to the door you are leaving.
  const where = matchRoute(next).route.view;
  if (where === "signin" || where === "setup") return "/";
  return next;
}

/** The sign-in address that remembers where you were going (nothing is remembered for the home page). */
export function signInPath(from: string): string {
  const next = safeNext(from);
  return next === "/" ? "/signin" : `/signin?next=${encodeURIComponent(next)}`;
}

/** The `next` the sign-in address carries (already made safe), or home. `pathWithSearch` is the address as the router has it. */
export function nextOf(pathWithSearch: string): string {
  const q = pathWithSearch.indexOf("?");
  if (q < 0) return "/";
  const raw = new URLSearchParams(pathWithSearch.slice(q + 1).split("#")[0]).get("next");
  return safeNext(raw);
}

export function homeFor(session: Session | null): string {
  if (!session) return "/signin";
  return session.kind === "mind" ? "/self" : "/";
}

export function decideGate(input: GateInput): GateDecision {
  const { status, session, pathname, guideOpen } = input;
  const { route } = matchRoute(pathname);

  if (!status.passwordSet) {
    return route.view === "setup" ? { action: "allow", shell: "public" } : { action: "redirect", to: "/setup" };
  }

  if (route.view === "setup") {
    // The guide's steps after the password are for the house that has just set it (or comes back to finish).
    if (session?.kind === "house" && guideOpen === true) return { action: "allow", shell: "public" };
    return { action: "redirect", to: homeFor(session) };
  }

  if (!session) {
    if (route.view === "signin") return { action: "allow", shell: "public" };
    return { action: "redirect", to: signInPath(pathname) };
  }

  if (session.kind === "mind") {
    return route.access === "mind" ? { action: "allow", shell: "mind" } : { action: "redirect", to: "/self" };
  }

  // The house. Having just signed in at /signin goes on to where it was headed.
  if (route.view === "signin") {
    const next = nextOf(pathname);
    // Not on to a page that is only for a mind.
    return { action: "redirect", to: matchRoute(next).route.access === "mind" ? "/" : next };
  }
  if (route.access === "mind") return { action: "redirect", to: "/" };
  // Home is where an unfinished guide is picked up again; nothing else is held back.
  if (route.view === "home" && guideOpen === true) return { action: "redirect", to: "/setup" };
  return { action: "allow", shell: "house" };
}
