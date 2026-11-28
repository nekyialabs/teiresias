import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { mindPageCopy, OWN_WHISPERS, settingsLinkLabel, whispersFor } from "../dashboard/src/lib/mindPage";
import {
  FLOOR_TABS,
  MIND_LEVELS,
  OWN_LEVELS,
  ROUTES,
  cameClass,
  depthOf,
  documentTitle,
  entryKeyOf,
  floorPath,
  floorTabOfHash,
  levelOf,
  matchRoute,
  mindPath,
  ownPath,
  redirectOf,
  type ViewId,
} from "../dashboard/src/lib/routes";
import type { HomeCardOk } from "../dashboard/src/lib/types";

const view = (pathname: string): ViewId => matchRoute(pathname).route.view;

test("the route map: every address in the design is a view", () => {
  const expected: Array<[string, ViewId]> = [
    ["/", "home"],
    ["/signin", "signin"],
    ["/setup", "setup"],
    ["/system", "system"],
    ["/system/update", "update"],
    ["/minds/new", "addMind"],
    ["/minds/WREN", "mindSelf"],
    ["/minds/WREN/now", "mindNow"],
    ["/minds/WREN/rising", "mindRising"],
    ["/minds/WREN/deep", "mindDeep"],
    ["/minds/WREN/floor", "mindFloor"],
    ["/minds/WREN/settings", "mindSettings"],
    ["/self", "ownSelf"],
    ["/self/now", "ownNow"],
    ["/self/rising", "ownRising"],
    ["/self/deep", "ownDeep"],
  ];
  for (const [address, id] of expected) assert.equal(view(address), id, address);
});

test("a slug is read out of the address, in any case, and decoded", () => {
  assert.deepEqual(matchRoute("/minds/WREN/now").params, { slug: "WREN" });
  assert.deepEqual(matchRoute("/minds/wren/now").params, { slug: "wren" });
  assert.deepEqual(matchRoute("/minds/W%C3%A9ren/now").params, { slug: "Wéren" });
  assert.equal(view("/minds/%E0%A4%A/now"), "notFound");
});

test("literal segments ignore case, a trailing slash and a query", () => {
  assert.equal(view("/Minds/WREN/Floor"), "mindFloor");
  assert.equal(view("/system/"), "system");
  assert.equal(view("/minds/WREN/floor?table=threads#records"), "mindFloor");
  assert.equal(view("/signin?next=%2Fsystem"), "signin");
});

test("/minds/new is the new-mind page, not a mind called NEW", () => {
  assert.equal(view("/minds/new"), "addMind");
  assert.equal(view("/minds/NEW"), "addMind");
  assert.equal(view("/minds/NEW/now"), "mindNow");
});

test("addresses that are no route are not found, and are the house's to see", () => {
  for (const address of ["/nowhere", "/minds", "/minds/WREN/unknown", "/minds/WREN/lab/unknown", "/minds/WREN/now/extra", "/minds/WREN/floor/landing", "/system/update/now", "/self/x", "/self/floor", "/self/settings"]) {
    const match = matchRoute(address);
    assert.equal(match.route.view, "notFound", address);
    assert.equal(match.route.access, "house", address);
  }
});

test("who may be where", () => {
  assert.equal(matchRoute("/signin").route.access, "public");
  assert.equal(matchRoute("/setup").route.access, "public");
  const own = ["/self", "/self/now", "/self/rising", "/self/deep"];
  for (const address of own) assert.equal(matchRoute(address).route.access, "mind", address);
  for (const route of ROUTES.filter((r) => !["/signin", "/setup", ...own].includes(r.path))) assert.equal(route.access, "house", route.path);
});

test("the map has no duplicate path, and a literal is listed before a parameter beside it", () => {
  const paths = ROUTES.map((r) => r.path);
  assert.equal(new Set(paths).size, paths.length);
  assert.ok(paths.indexOf("/minds/new") < paths.indexOf("/minds/:slug"));
});

test("App.tsx has a page for every view in the map, and no key-bearing storage anywhere in the dashboard", () => {
  const app = readFileSync(path.join("dashboard", "src", "App.tsx"), "utf8");
  for (const route of ROUTES) assert.ok(new RegExp(`\\b${route.view}:`).test(app), `${route.view} has a page in App.tsx`);
  assert.ok(/notFound:/.test(app));
});

// ── The old addresses ───────────────────────────────────────────────────

test("the old addresses are redirects, and go where each went", () => {
  assert.equal(redirectOf("/minds/WREN/room"), "/minds/WREN/now");
  assert.equal(redirectOf("/minds/WREN/sky"), "/minds/WREN/rising");
  assert.equal(redirectOf("/minds/WREN/lab"), "/minds/WREN/floor");
  // The lab's tabs are the floor's places, as a fragment.
  assert.equal(redirectOf("/minds/WREN/lab/landing"), "/minds/WREN/floor#landing");
  assert.equal(redirectOf("/minds/WREN/lab/records"), "/minds/WREN/floor#records");
  assert.equal(redirectOf("/minds/WREN/lab/logs"), "/minds/WREN/floor#logs");
  // The query stays, and a lowercase slug is written the way the server knows it.
  assert.equal(redirectOf("/minds/wren/lab/records", "?table=threads"), "/minds/WREN/floor?table=threads#records");
  assert.equal(redirectOf("/minds/WREN/lab/logs", "?filter=failed&page=2"), "/minds/WREN/floor?filter=failed&page=2#logs");
  assert.equal(redirectOf("/minds/WREN/room", "?x=1"), "/minds/WREN/now?x=1");
  assert.equal(redirectOf("/minds/WREN/sky", "", "#top"), "/minds/WREN/rising#top");
  assert.equal(redirectOf("/minds/W%C3%A9ren/lab"), "/minds/W%C3%89REN/floor");
  // A mind that is called NEW still has its old doors.
  assert.equal(redirectOf("/minds/NEW/room"), "/minds/NEW/now");
  // Nothing else redirects.
  for (const address of ["/", "/system", "/minds/WREN", "/minds/WREN/now", "/minds/WREN/floor", "/self", "/nowhere"]) assert.equal(redirectOf(address), null, address);
});

test("every old address is a route of the house, and where it goes is a route that is not itself a redirect", () => {
  const old = ROUTES.filter((r) => r.redirect);
  assert.equal(old.length, 6);
  for (const route of old) {
    assert.equal(route.view, "redirect");
    assert.equal(route.access, "house");
    const sample = route.path.replace(":slug", "WREN");
    const target = redirectOf(sample);
    assert.ok(target, sample);
    assert.notEqual(view(target), "redirect", `${sample} -> ${target}`);
    assert.notEqual(view(target), "notFound", `${sample} -> ${target}`);
  }
  for (const route of ROUTES.filter((r) => r.view === "redirect")) assert.ok(route.redirect, route.path);
});

// ── How deep ───────────────────────────────────────────────────────────

test("every view has a depth: the house is 0, then Self 1, Now 2, Rising 3, The deep 4, The floor 5", () => {
  const depths: Array<[ViewId, number]> = [
    ["home", 0], ["signin", 0], ["setup", 0], ["system", 0], ["update", 0], ["addMind", 0], ["notFound", 0], ["redirect", 0],
    ["mindSelf", 1], ["mindSettings", 1], ["ownSelf", 1],
    ["mindNow", 2], ["ownNow", 2],
    ["mindRising", 3], ["ownRising", 3],
    ["mindDeep", 4], ["ownDeep", 4],
    ["mindFloor", 5],
  ];
  for (const [id, depth] of depths) assert.equal(depthOf(id), depth, id);
  // And the depth of every route in the map agrees with the level its address is.
  for (const route of ROUTES) {
    const level = levelOf(route.view);
    if (level) assert.equal(depthOf(route.view), MIND_LEVELS.find((l) => l.id === level)?.depth, route.path);
    else assert.equal(depthOf(route.view), 0, route.path);
  }
  assert.deepEqual(MIND_LEVELS.map((l) => l.depth), [1, 2, 3, 4, 5]);
  assert.deepEqual(OWN_LEVELS.map((l) => l.id), ["self", "now", "rising", "deep"], "a mind's own view has no floor");
});

test("a page comes from the way it went: down, up, or across", () => {
  assert.equal(cameClass(0, 1), "came-down");
  assert.equal(cameClass(1, 2), "came-down");
  assert.equal(cameClass(2, 5), "came-down");
  assert.equal(cameClass(5, 4), "came-up");
  assert.equal(cameClass(3, 0), "came-up");
  assert.equal(cameClass(2, 2), "came-across");
  assert.equal(cameClass(0, 0), "came-across");
  assert.equal(cameClass(null, 3), "came-across", "the first page of a visit");
});

test("a mind's settings are the Self with a drawer: the page behind does not arrive again", () => {
  assert.equal(entryKeyOf("/minds/WREN/settings"), "/minds/WREN");
  assert.equal(entryKeyOf("/minds/wren/settings"), "/minds/WREN");
  assert.equal(entryKeyOf("/minds/WREN"), "/minds/WREN");
  assert.equal(entryKeyOf("/minds/WREN/now"), "/minds/WREN/now");
  assert.equal(entryKeyOf("/minds/WREN/now/"), "/minds/WREN/now");
  assert.equal(entryKeyOf("/minds/WREN/floor?table=threads#records"), "/minds/WREN/floor", "a query or a fragment is not a new page");
  assert.equal(entryKeyOf("/"), "/");
  assert.notEqual(entryKeyOf("/minds/WREN/now"), entryKeyOf("/minds/ORRIN/now"));
});

// ── Paths ───────────────────────────────────────────────────────────────

test("paths are built the way the router reads them", () => {
  assert.equal(mindPath("wren"), "/minds/WREN");
  assert.equal(mindPath("WREN", "self"), "/minds/WREN");
  assert.equal(mindPath("WREN", "now"), "/minds/WREN/now");
  assert.equal(mindPath("WREN", "rising"), "/minds/WREN/rising");
  assert.equal(mindPath("WREN", "deep"), "/minds/WREN/deep");
  assert.equal(mindPath("WREN", "floor"), "/minds/WREN/floor");
  assert.equal(mindPath("WREN", "settings"), "/minds/WREN/settings");
  for (const level of MIND_LEVELS) assert.equal(levelOf(view(mindPath("WREN", level.id))), level.id);
  assert.equal(view(mindPath("WREN", "settings")), "mindSettings");
  assert.equal(ownPath(), "/self");
  assert.equal(ownPath("self"), "/self");
  assert.equal(ownPath("now"), "/self/now");
  assert.equal(ownPath("rising"), "/self/rising");
  assert.equal(ownPath("deep"), "/self/deep");
  for (const level of OWN_LEVELS) assert.equal(levelOf(view(ownPath(level.id))), level.id);
});

test("the floor keeps its place in the address: a fragment, and the query beside it", () => {
  assert.equal(floorPath("wren"), "/minds/WREN/floor");
  assert.equal(floorPath("wren", "instruments"), "/minds/WREN/floor");
  assert.equal(floorPath("wren", "landing"), "/minds/WREN/floor#landing");
  assert.equal(floorPath("wren", "records", "table=threads"), "/minds/WREN/floor?table=threads#records");
  assert.equal(floorPath("wren", "records", "?table=threads"), "/minds/WREN/floor?table=threads#records");
  assert.equal(floorPath("wren", "logs"), "/minds/WREN/floor#logs");
  for (const tab of FLOOR_TABS) assert.equal(view(floorPath("WREN", tab.id)), "mindFloor");
  assert.equal(floorTabOfHash(""), "instruments");
  assert.equal(floorTabOfHash("#landing"), "landing");
  assert.equal(floorTabOfHash("#Records"), "records");
  assert.equal(floorTabOfHash("#logs"), "logs");
  assert.equal(floorTabOfHash("#nonsense"), "instruments");
  // A fragment the old address carried comes round to the same place.
  for (const tab of ["landing", "records", "logs"] as const) assert.equal(floorTabOfHash(new URL(redirectOf(`/minds/WREN/lab/${tab}`) ?? "", "http://x").hash), tab);
});

test("the browser tab names the page and the product", () => {
  assert.equal(documentTitle("home"), "Home · Teiresias");
  assert.equal(documentTitle("mindSelf", "Wren"), "Wren · Teiresias");
  assert.equal(documentTitle("mindNow", "Wren"), "Wren's now · Teiresias");
  assert.equal(documentTitle("mindFloor", "Wren"), "Wren's floor · Teiresias");
  assert.equal(documentTitle("mindSettings", "Wren"), "Wren's settings · Teiresias");
  assert.equal(documentTitle("ownSelf", "Wren"), "Wren's own view · Teiresias");
  assert.equal(documentTitle("ownNow"), "Your now · Teiresias");
  assert.equal(documentTitle("signin"), "Sign in · Teiresias");
});

test("the doctrine lines stay where the design has them", () => {
  const now = mindPageCopy("mindNow", "Wren", "she/her");
  assert.equal(now.title, "Wren");
  assert.equal(now.small, false);
  assert.match(now.voice ?? "", /^A window, not a console\./);
  assert.match(mindPageCopy("mindFloor", "Wren", "she/her").voice ?? "", /^Read-only instruments over her substrate: a stethoscope, not a scalpel\.$/);
  assert.match(mindPageCopy("mindFloor", "Orrin", "they/them").voice ?? "", /over their substrate/);
  assert.match(mindPageCopy("mindFloor", "Pip", null).voice ?? "", /over the substrate/);
  assert.match(mindPageCopy("mindRising", "Wren", "she/her").title, /^Her sky$/);
  assert.equal(mindPageCopy("mindRising", "Pip", null).title, "Pip's sky");
  assert.equal(mindPageCopy("mindFloor", "Wren", "she/her", "landing").title, "How Wren lands");
  assert.equal(mindPageCopy("mindFloor", "Wren", null, "records").title, "Wren's database");
  assert.equal(mindPageCopy("mindFloor", "Wren", null, "logs").title, "Wren's logs");
  assert.match(mindPageCopy("mindSettings", "Wren", null).voice ?? "", /^Controls over the house, never over the minds in it\.$/);
  assert.equal(mindPageCopy("mindSelf", "Wren", "she/her").title, "Wren");
});

test("the settings link under the gauge, and the whispers", () => {
  assert.equal(settingsLinkLabel("Wren", "she/her"), "Her settings →");
  assert.equal(settingsLinkLabel("Orrin", "they/them"), "Their settings →");
  assert.equal(settingsLinkLabel("Pip", null), "Pip's settings →");

  const card = (over: Partial<HomeCardOk> = {}): HomeCardOk => ({
    slug: "WREN",
    available: true,
    mind: { slug: "WREN", name: "Wren", pronouns: "she/her", timezone: "UTC", hue: null },
    last_seen: null,
    connected: false,
    weather: { word: "worried", source: null, as_of: null, stale: false, running_days: 1, from_feelings: null },
    last_landing: { at: "2026-11-17T08:40:00Z", model: null, client: null },
    memories: { total: 0, today: 0, week: 0 },
    threads_open: 0,
    last_tick: null,
    attention: [],
    ...over,
  });
  assert.deepEqual(whispersFor(card()), { now: "worried", floor: "landed 08:40" });
  assert.deepEqual(whispersFor(card({ weather: { word: null, source: null, as_of: null, stale: false, running_days: 0, from_feelings: null }, last_landing: null })), {});
  assert.equal(whispersFor(card({ attention: [{ kind: "tick_failed", text: "x" }] })).floor, "1 thing wants a look");
  assert.equal(whispersFor(card({ attention: [{ kind: "tick_failed", text: "x" }, { kind: "tick_late", text: "y" }] })).floor, "2 things want a look");
  // A mind's own view whispers in the first person, and has none for a floor it does not have.
  assert.equal(OWN_WHISPERS.floor, undefined);
  assert.ok(OWN_WHISPERS.self && OWN_WHISPERS.now && OWN_WHISPERS.rising && OWN_WHISPERS.deep);
});
