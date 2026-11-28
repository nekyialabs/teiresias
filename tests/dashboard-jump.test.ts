import assert from "node:assert/strict";
import test from "node:test";

import { filterJumps, fit, jumpTargets } from "../dashboard/src/lib/jump";

const targets = jumpTargets([{ slug: "WREN", name: "Wren" }, { slug: "ORRIN", name: "Orrin" }]);

test("jump: every place is listed, the house's first, then each mind's levels, settings and the floor's places", () => {
  assert.deepEqual(targets.slice(0, 3).map((t) => t.to), ["/", "/system", "/minds/new"]);
  const wren = targets.filter((t) => t.id.startsWith("WREN:")).map((t) => t.to);
  assert.deepEqual(wren, [
    "/minds/WREN", "/minds/WREN/now", "/minds/WREN/rising", "/minds/WREN/deep", "/minds/WREN/floor", "/minds/WREN/settings",
    "/minds/WREN/floor#landing", "/minds/WREN/floor#records", "/minds/WREN/floor#logs",
  ]);
});

test("jump: a few letters find the place, best fit first", () => {
  assert.equal(filterJumps(targets, "orrin deep")[0].to, "/minds/ORRIN/deep");
  assert.equal(filterJumps(targets, "wr now")[0].to, "/minds/WREN/now");
  assert.equal(filterJumps(targets, "wren logs")[0].to, "/minds/WREN/floor#logs");
  assert.equal(filterJumps(targets, "rooms")[0].to, "/system");
  assert.deepEqual(filterJumps(targets, "zzz"), []);
  assert.equal(filterJumps(targets, "").length, 12);
});

test("jump: letters must come in order; a word's start counts for more", () => {
  assert.equal(fit("Wren", "wr"), 5 + 3);
  assert.equal(fit("Wren", "nw"), null);
  assert.equal(fit("Wren · Rising", "ri"), 5 + 3, "the r that starts Rising, with the i after it");
});
