// Who may read what. The house (a house session or the admin key) reads any mind it shows; a mind's own session or
// key reads that mind only, on /api/self; nobody else reads anything; and nothing here can be changed by anyone.
import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";

import { SCREEN_VIEWS, handleScreenView } from "../src/http/handlers/screens";
import { failingDb } from "./helpers/spy-db";
import { startWorld, type Who, type World } from "./helpers/screens-world";
import type { Env } from "../src/types";

let w: World;
before(async () => { w = await startWorld(); });
after(async () => { await w.stop(); });

const real = { error: console.error };
afterEach(() => { console.error = real.error; });

const admin = (slug: string, view: string) => `/api/admin/pride/mind/${slug.toLowerCase()}/${view}`;

test("the house's route: the admin key and a house session yes; nobody, a mind's session, a mind's key no", async () => {
  const route = admin(w.slug, "room");
  const expected: Array<[Who, number]> = [
    ["nobody", 401], ["admin", 200], ["house", 200],
    ["base-session", 401], ["alpha-session", 401], ["base-key", 401], ["alpha-key", 401],
  ];
  for (const [who, status] of expected) assert.equal((await w.get(route, who)).status, status, who);
  // The same for another mind, and for the house's home.
  for (const route of [admin("alpha", "lab"), "/api/admin/pride/home"]) {
    for (const [who, status] of expected) assert.equal((await w.get(route, who)).status, status, `${route} ${who}`);
  }
});

test("the mind's route: its own session or key yes, and only its own mind; no one else", async () => {
  const expected: Array<[Who, number]> = [
    ["nobody", 401], ["admin", 401], ["house", 401], ["base-session", 200], ["alpha-session", 200], ["base-key", 200], ["alpha-key", 200],
  ];
  for (const view of SCREEN_VIEWS) {
    for (const [who, status] of expected) {
      const r = await w.get(`/api/self/${view}`, who);
      assert.equal(r.status, status, `${view} ${who}: ${r.text.slice(0, 200)}`);
    }
  }
});

test("a mind reads itself: each session and key gets its own mind, never another's", async () => {
  for (const who of ["base-session", "base-key"] as const) {
    const r = await w.get("/api/self/room", who);
    assert.equal(r.body.slug, w.slug, who);
    assert.equal(r.body.mind.name, "Wren");
    assert.equal((await w.get("/api/self/sky", who)).body.totals.memories, 9);
  }
  for (const who of ["alpha-session", "alpha-key"] as const) {
    const r = await w.get("/api/self/room", who);
    assert.equal(r.body.slug, "ALPHA", who);
    assert.equal(r.body.mind.name, "Orrin");
    assert.doesNotMatch(r.text, /Ada|Wren|kettle|pond/, "nothing of the other mind's");
    assert.equal((await w.get("/api/self/sky", who)).body.totals.memories, 2);
    const me = await w.get("/api/self/me", who);
    assert.deepEqual(me.body.who_can_reach.map((c: { client: string }) => c.client), ["other-client"]);
    const rows = (await w.get("/api/self/records?table=observations", who)).body;
    assert.equal(rows.total, 2);
    assert.ok(rows.rows.every((x: { entity: string }) => x.entity === "Sam"));
    const logs = (await w.get("/api/self/logs", who)).body;
    assert.equal(logs.calls.total, 1);
  }
});

test("a mind's session cannot name another mind: the self route has no slug, and the house's route is not its own", async () => {
  assert.equal((await w.get(admin("alpha", "room"), "base-session")).status, 401);
  assert.equal((await w.get(admin(w.slug, "room"), "alpha-session")).status, 401);
  // A slug in the self route is a view, and there is no such view.
  assert.equal((await w.get("/api/self/alpha/room", "base-session")).status, 404);
  assert.equal((await w.get("/api/self/alpha", "base-session")).status, 404);
});

test("nothing is changeable: a write to any view is refused, with a key, an admin key, or a session", async () => {
  for (const view of SCREEN_VIEWS) {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      assert.equal((await w.send(method, `/api/self/${view}`, "base-key")).status, 405, `${method} self ${view}`);
      assert.equal((await w.send(method, admin(w.slug, view), "admin")).status, 405, `${method} admin ${view}`);
      // A mind's session never writes; the router says so before any view is reached.
      assert.equal((await w.send(method, `/api/self/${view}`, "base-session")).status, 403, `${method} session ${view}`);
      // A house session changing anything needs the dashboard's own header as well.
      assert.equal((await w.send(method, admin(w.slug, view), "house")).status, 403, `${method} house ${view}`);
    }
  }
});

test("/api/self lists the views; an unknown view is a 404", async () => {
  const list = await w.get("/api/self", "base-key");
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.views, ["home", "self", "room", "sky", "lab", "records", "logs", "landing", "me"]);
  const unknown = await w.get("/api/self/nope", "base-key");
  assert.equal(unknown.status, 404);
  assert.deepEqual(unknown.body, { error: "unknown view" });
});

test("a failure inside a view is one plain sentence; the class goes to the log, never the message or the SQL", async () => {
  const logged: string[] = [];
  console.error = (...a: unknown[]) => { logged.push(a.map(String).join(" ")); };
  const secret = "Key (content)=(what I only told the garden) already exists";
  const env = { ...w.base.env, DB_OVERRIDE: failingDb(() => Object.assign(new Error(secret), { code: "23505", constraint: "observations_pkey" })) } as unknown as Env;
  const r = await handleScreenView(new Request("http://localhost/x"), env, w.slug, "lab");
  const text = await r.text();
  assert.equal(r.status, 500);
  assert.deepEqual(JSON.parse(text), { error: "That view could not be read just now; the cause is in the server log." });
  assert.doesNotMatch(text, /garden|SELECT/);
  assert.ok(logged.some((l) => new RegExp(`\\[screens\\] lab for ${w.slug} failed \\(23505:observations_pkey\\)`).test(l)), logged.join("\n"));
  assert.ok(!logged.some((l) => l.includes("garden")), "not the message");
});
