/**
 * The fixes main made to the old pages, kept when the shade replaced them (27 Nov 2026). The logic is tested where it
 * lives (lib/views/*); this checks the new pages still use it, so a later restyle cannot drop one quietly.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const page = (file: string): string => readFileSync(path.join(__dirname, "..", "dashboard", "src", file), "utf8");

test("carried: an interrupted delete can be finished or put back from the settings drawer", () => {
  const src = page("pages/settings/Careful.tsx");
  assert.match(src, /interruptedPlan\(detail, name\)/);
  assert.match(src, /restoreMind\(detail\.slug\)/);
  assert.match(src, /Finish deleting/);
});

test("carried: the Pride cue tally says it is hidden when the mind hides Pride", () => {
  const src = page("pages/settings/Connectors.tsx");
  assert.match(src, /detail\.cueHidden/);
  assert.match(src, /CUE_TALLY_HIDDEN\(hiddenBy\)/);
});

test("carried: Rising shows memories on no thing apart from the unwoven, in their own colours", () => {
  const src = page("views/SkyPanel.tsx");
  assert.match(src, /lists\.onNoThing && <KindsGroup[^>]*title="Memories on no thing" tone="coral"/);
  assert.match(src, /title="Other memories with no links" tone="straw"/);
  assert.match(src, /title="Memories with no links" tone="straw"/);
});

test("carried: a mind's own nights say offers are waiting (not new) and mark a failed pass", () => {
  const src = page("pages/Self.tsx");
  assert.doesNotMatch(src, /offered_to_tend\} new/);
  assert.match(src, /offered_to_tend\} waiting/);
  assert.match(src, /passes_ok < nights\.last_tick\.passes \? "sf-state bad"/);
});
