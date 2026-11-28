import assert from "node:assert/strict";
import test from "node:test";

import { decideGate, homeFor, nextOf, safeNext, signInPath, type GateDecision } from "../dashboard/src/lib/gate";
import { ROUTES } from "../dashboard/src/lib/routes";
import type { Session, SetupStatus } from "../dashboard/src/lib/types";

const fresh: SetupStatus = { passwordSet: false, minds: 1, version: "3.1.0" };
const set: SetupStatus = { passwordSet: true, minds: 2, version: "3.1.0" };
const house: Session = { kind: "house" };
const wren: Session = { kind: "mind", mind: "wren" };

const gate = (status: SetupStatus, session: Session | null, pathname: string): GateDecision => decideGate({ status, session, pathname });
const to = (target: string): GateDecision => ({ action: "redirect", to: target });
const allow = (shell: "public" | "house" | "mind"): GateDecision => ({ action: "allow", shell });

/** A mind's own view: the descent in the first person, the only addresses a mind may be at. */
const OWN = ["/self", "/self/now", "/self/rising", "/self/deep"];

const ADDRESSES = [
  "/", "/signin", "/setup", ...OWN, "/system", "/system/update", "/minds/new", "/minds/WREN", "/minds/WREN/now",
  "/minds/WREN/rising", "/minds/WREN/deep", "/minds/WREN/floor", "/minds/WREN/settings",
  // The old addresses (a mind's room, sky and lab) are the house's too, until they move on.
  "/minds/WREN/room", "/minds/WREN/sky", "/minds/WREN/lab", "/minds/WREN/lab/landing", "/minds/WREN/lab/records", "/minds/WREN/lab/logs",
  "/nowhere", "/minds/WREN/lab/unknown", "/self/floor",
];

test("no password set: everything goes to setup, and setup is open", () => {
  for (const address of ADDRESSES.filter((a) => a !== "/setup")) assert.deepEqual(gate(fresh, null, address), to("/setup"), address);
  assert.deepEqual(gate(fresh, null, "/setup"), allow("public"));
  // A stale cookie from before a reset makes no difference: with no password there is no one to be.
  assert.deepEqual(gate(fresh, house, "/"), to("/setup"));
});

test("password set: setup is closed", () => {
  assert.deepEqual(gate(set, null, "/setup"), to("/signin"));
  assert.deepEqual(gate(set, house, "/setup"), to("/"));
  assert.deepEqual(gate(set, wren, "/setup"), to("/self"));
});

test("signed out: sign-in only, and anything else goes there remembering where it was going", () => {
  assert.deepEqual(gate(set, null, "/signin"), allow("public"));
  assert.deepEqual(gate(set, null, "/"), to("/signin"));
  assert.deepEqual(gate(set, null, "/system"), to("/signin?next=%2Fsystem"));
  assert.deepEqual(gate(set, null, "/minds/WREN/lab/logs?filter=failed"), to("/signin?next=%2Fminds%2FWREN%2Flab%2Flogs%3Ffilter%3Dfailed"));
  assert.deepEqual(gate(set, null, "/minds/WREN/floor?table=threads#records"), to("/signin?next=%2Fminds%2FWREN%2Ffloor%3Ftable%3Dthreads%23records"));
  assert.deepEqual(gate(set, null, "/self"), to("/signin?next=%2Fself"));
  assert.deepEqual(gate(set, null, "/self/rising"), to("/signin?next=%2Fself%2Frising"));
  assert.deepEqual(gate(set, null, "/nowhere"), to("/signin?next=%2Fnowhere"));
});

test("a house session sees the house shell, and is sent home from the doors that are not for it", () => {
  for (const address of ADDRESSES.filter((a) => !["/signin", "/setup", ...OWN].includes(a))) {
    assert.deepEqual(gate(set, house, address), allow("house"), address);
  }
  assert.deepEqual(gate(set, house, "/signin"), to("/"));
  for (const address of OWN) assert.deepEqual(gate(set, house, address), to("/"), address);
});

test("having just signed in goes on to where it was headed", () => {
  assert.deepEqual(gate(set, house, "/signin?next=%2Fsystem"), to("/system"));
  assert.deepEqual(gate(set, house, "/signin?next=%2Fminds%2FWREN%2Fnow"), to("/minds/WREN/now"));
  // An old address is let through as it was written; the page then moves on.
  assert.deepEqual(gate(set, house, "/signin?next=%2Fminds%2FWREN%2Froom"), to("/minds/WREN/room"));
  // Not on to a page that is only for a mind.
  assert.deepEqual(gate(set, house, "/signin?next=%2Fself%2Fnow"), to("/"));
  assert.deepEqual(gate(set, house, "/signin?next=https%3A%2F%2Fevil.example"), to("/"));
  assert.deepEqual(gate(set, house, "/signin?next=%2F%2Fevil.example"), to("/"));
  // A mind goes to its own view whatever it asked for.
  assert.deepEqual(gate(set, wren, "/signin?next=%2Fsystem"), to("/self"));
});

test("a mind session sees its own view and nothing else: no other mind, no floor, nothing house-wide", () => {
  for (const address of OWN) assert.deepEqual(gate(set, wren, address), allow("mind"), address);
  for (const address of ADDRESSES.filter((a) => !OWN.includes(a))) {
    assert.deepEqual(gate(set, wren, address), to("/self"), address);
  }
});

test("every redirect lands somewhere the same person is let in (no loops)", () => {
  const statuses = [fresh, set];
  const sessions: Array<Session | null> = [null, house, wren];
  const paths = [...ADDRESSES, "/signin?next=%2Fsystem", "/signin?next=%2Fself", "/signin?next=%2Fsetup", "/x/y/z"];
  for (const status of statuses) {
    for (const session of sessions) {
      for (const pathname of paths) {
        const first = gate(status, session, pathname);
        if (first.action !== "redirect") continue;
        const second = gate(status, session, first.to);
        assert.notEqual(second.action, "redirect", `${status.passwordSet} ${session?.kind ?? "out"} ${pathname} -> ${first.to} -> ${JSON.stringify(second)}`);
      }
    }
  }
});

test("every route in the map is decided for every kind of caller", () => {
  for (const route of ROUTES) {
    const sample = route.path.replace(":slug", "WREN");
    for (const session of [null, house, wren]) {
      const decision = gate(set, session, sample);
      assert.ok(decision.action === "allow" || decision.action === "redirect", sample);
    }
  }
});

test("where you go next: only a path inside this app", () => {
  assert.equal(safeNext("/system"), "/system");
  assert.equal(safeNext("/minds/WREN/floor?x=1#y"), "/minds/WREN/floor?x=1#y");
  for (const bad of ["", null, undefined, "system", "//evil.example", "/\\evil.example", "https://evil.example", "javascript:alert(1)", "/a\nb", "/signin", "/setup", "/signin?next=/x"]) {
    assert.equal(safeNext(bad as string | null | undefined), "/", String(bad));
  }
  assert.equal(signInPath("/"), "/signin");
  assert.equal(signInPath("/system"), "/signin?next=%2Fsystem");
  assert.equal(signInPath("//evil.example"), "/signin");
  assert.equal(nextOf("/signin"), "/");
  assert.equal(nextOf("/signin?next=%2Fsystem"), "/system");
  assert.equal(nextOf("/signin?next=%2Fsystem#top"), "/system");
});

test("home for each kind of caller", () => {
  assert.equal(homeFor(null), "/signin");
  assert.equal(homeFor(house), "/");
  assert.equal(homeFor(wren), "/self");
});
