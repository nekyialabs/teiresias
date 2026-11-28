import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  PREVIEW_PLAINLY, PREVIEW_WEATHER_WORDS, RISING_FRESH_DRAW, joinLines, landingRequest, normalizeLandingEntry, normalizeLandingList, normalizeLandingPreview, pieces, selectionOf,
  selectionParams, shownLabel, sizeLabel, textLines, toolWords,
} from "../dashboard/src/lib/views/landing";

const params = (query: string) => new URLSearchParams(query);

const TEXT = [
  "=== LANDING · Monday 26 Oct, 15:23 (Europe/London) ===",
  "last landed 09:02, six hours ago",
  "",
  "**Land here first.**",
  "You're Wren. You keep company with Ada.",
  "**Texture:** easy, unhurried",
  "<script>alert(1)</script> & <b>not markup</b>",
  "** not a heading",
].join("\n");

const entryAnswer = {
  view: "landing",
  entry: {
    id: 12, at: "2026-10-26T15:23:00.000Z", tool: "ritual_orient", client: "claude-desktop", landing_id: 77, model: "claude", text: TEXT, chars: TEXT.length,
    approx_tokens: 90, truncated: false,
    sections: [
      { key: "since", name: "Since you last landed", from: "New memories.", shown: 12, available: 12, left_out: null, chars: 400 },
      { key: "feeling", name: "How you're feeling", from: "The mood read.", shown: 2, available: 14, left_out: "12 quieter bonds left out.", chars: 200 },
      { key: "texture", name: "Texture", from: "Mood.", shown: null, available: null, left_out: null, chars: 30 },
      { name: "", from: "no name" },
    ],
    not_shown: [{ name: "Landing question", why: "turned off in her settings" }, { why: "no name" }],
  },
};

test("landing: the list, one landing and a preview are read tolerantly", () => {
  const list = normalizeLandingList({
    keep: 50,
    last: { ritual_orient: { id: 12, at: "2026-10-26T15:23:00Z", client: "claude-desktop", chars: 1410 }, ritual_ground: null },
    recent: [
      { id: 12, at: "2026-10-26T15:23:00Z", tool: "ritual_orient", client: "claude-desktop", landing_id: 77, model: null, chars: 1410, approx_tokens: 353, sections: 6, longest_section: "Since you last landed" },
      { at: "no id" },
    ],
  });
  assert.equal(list.recent.length, 1);
  assert.equal(list.last.ritual_orient?.id, 12);
  assert.equal(list.last.ritual_ground, null);
  assert.equal(list.recent[0].longest_section, "Since you last landed");
  assert.deepEqual(normalizeLandingList(null), { keep: 50, last: { ritual_orient: null, ritual_ground: null }, recent: [] });

  const entry = normalizeLandingEntry(entryAnswer)!;
  assert.equal(entry.id, 12);
  assert.equal(entry.text, TEXT, "the text is exactly what was sent");
  assert.equal(entry.sections.length, 3, "a section with no name is dropped");
  assert.equal(entry.not_shown.length, 1);
  assert.equal(entry.truncated, false);
  assert.equal(normalizeLandingEntry({ entry: { text: "x" } }), null, "an entry with no number is no entry");
  assert.equal(normalizeLandingEntry({}), null);
  assert.equal(normalizeLandingEntry({ entry: { id: 3, text: 7 } })!.text, "", "a text that is not text is empty, not something else");
  assert.equal(normalizeLandingEntry({ entry: { id: 3, text: "abc", truncated: true, chars: 99999 } })!.truncated, true);

  const preview = normalizeLandingPreview({ preview: { tool: "ritual_ground", generated_at: "2026-10-26T15:30:00Z", text: "=== GROUNDING ===", sections: [], not_shown: [], counted_as_a_landing: false, note: "A preview is not a landing." } })!;
  assert.equal(preview.counted_as_a_landing, false);
  assert.equal(preview.chars, 17);
  assert.equal(preview.note, "A preview is not a landing.");
  assert.equal(normalizeLandingPreview({ preview: {} }), null);
  assert.equal(normalizeLandingPreview(null), null);
});

test("landing: what the address says is selected, and what is asked of the server", () => {
  assert.deepEqual(selectionOf(params("")), { tool: "ritual_orient", id: null, preview: false });
  assert.deepEqual(selectionOf(params("tool=ritual_ground")), { tool: "ritual_ground", id: null, preview: false });
  assert.deepEqual(selectionOf(params("tool=ritual_ground&id=12")), { tool: "ritual_ground", id: 12, preview: false });
  assert.deepEqual(selectionOf(params("tool=evil&id=12abc")), { tool: "ritual_orient", id: null, preview: false }, "a tool or a number that is not ours is ignored");
  assert.deepEqual(selectionOf(params("tool=ritual_ground&preview=1")), { tool: "ritual_ground", id: null, preview: true });
  assert.deepEqual(selectionOf(params("preview=ritual_ground")), { tool: "ritual_ground", id: null, preview: true });
  assert.equal(selectionOf(params("id=5&preview=1")).id, null, "a preview and a kept landing are never asked for together");

  const last = { ritual_orient: { id: 12, at: null, client: null, chars: 1 }, ritual_ground: null };
  assert.deepEqual(landingRequest({ tool: "ritual_orient", id: null, preview: true }, last), { preview: "ritual_orient" });
  assert.deepEqual(landingRequest({ tool: "ritual_ground", id: null, preview: true }, null), { preview: "ritual_ground" });
  assert.deepEqual(landingRequest({ tool: "ritual_orient", id: 7, preview: false }, last), { id: 7 });
  assert.deepEqual(landingRequest({ tool: "ritual_orient", id: null, preview: false }, last), { id: 12 });
  assert.equal(landingRequest({ tool: "ritual_ground", id: null, preview: false }, last), null, "no kept landing of that tool: nothing to ask for");
  assert.equal(landingRequest({ tool: "ritual_orient", id: null, preview: false }, null), null);
  for (const sel of [{ tool: "ritual_orient", id: 3, preview: false }, { tool: "ritual_ground", id: null, preview: true }] as const) {
    const asked = landingRequest(sel, last)!;
    assert.ok(!("id" in asked && "preview" in asked));
  }

  assert.deepEqual(selectionParams({ tool: "ritual_ground", id: null, preview: true }), { tool: "ritual_ground", preview: "1" });
  assert.deepEqual(selectionParams({ tool: "ritual_orient", id: 12, preview: false }), { tool: "ritual_orient", id: "12" });
  assert.deepEqual(selectionParams({ tool: "ritual_orient", id: null, preview: false }), { tool: "ritual_orient" });
  // What a selection writes into the address reads back as the same selection.
  for (const sel of [{ tool: "ritual_ground", id: null, preview: true }, { tool: "ritual_orient", id: 12, preview: false }, { tool: "ritual_ground", id: null, preview: false }] as const) {
    assert.deepEqual(selectionOf(new URLSearchParams(selectionParams(sel))), sel);
  }
});

test("landing: a preview is labelled plainly, and Rising is said to be a fresh draw", () => {
  assert.match(PREVIEW_PLAINLY, /not a landing/i);
  assert.match(PREVIEW_PLAINLY, /changes nothing/i);
  assert.match(RISING_FRESH_DRAW, /Rising/);
  assert.match(RISING_FRESH_DRAW, /fresh/);
});

test("landing: the preview says it asks Open-Meteo, with no key, and what that carries", () => {
  assert.match(PREVIEW_WEATHER_WORDS, /Open-Meteo, which needs no key/);
  assert.doesNotMatch(PREVIEW_WEATHER_WORDS, /weatherapi|weather key|server's key/i);
  assert.match(PREVIEW_WEATHER_WORDS, /as a real landing does/);
  assert.match(PREVIEW_WEATHER_WORDS, /nothing about the mind is sent/);
  assert.match(PREVIEW_WEATHER_WORDS, /WEATHER_LOCATION/, "the place the server asks about is the house's setting, since it is not the mind's");
  assert.match(PREVIEW_WEATHER_WORDS, /no place set, nothing is asked/);
  assert.match(PREVIEW_WEATHER_WORDS, /a minute/);
});

test("landing: words for sections and size", () => {
  const [a, b, c] = normalizeLandingEntry(entryAnswer)!.sections;
  assert.equal(shownLabel(a), "12 of 12");
  assert.equal(shownLabel(b), "2 of 14");
  assert.equal(shownLabel(c), "", "a block that is not a count of things shows no count");
  assert.equal(shownLabel({ ...a, shown: 1, available: null }), "1");
  assert.equal(sizeLabel(1410, 353), "1,410 characters · about 353 tokens");
  assert.equal(sizeLabel(1, 1), "1 character · about 1 token");
  assert.equal(toolWords("ritual_orient"), "orient");
  assert.equal(toolWords("ritual_ground"), "ground");
});

test("landing: the text gets weight without a character changing, and is never markup", () => {
  assert.deepEqual(pieces("=== GROUNDING ==="), [{ kind: "banner", text: "=== GROUNDING ===" }]);
  assert.deepEqual(pieces("**Land here first.**"), [{ kind: "heading", text: "**Land here first.**" }]);
  assert.deepEqual(pieces("**Texture:** easy, unhurried"), [{ kind: "heading", text: "**Texture:**" }, { kind: "plain", text: " easy, unhurried" }]);
  assert.deepEqual(pieces("** not a heading"), [{ kind: "plain", text: "** not a heading" }]);
  assert.deepEqual(pieces(""), [{ kind: "plain", text: "" }]);
  // Whatever the text holds, cutting it into pieces and joining them gives the text back.
  for (const body of [TEXT, "", "\n\n", "**a**\n=== x ===\nplain\n", "a\r\nb", "<img src=x onerror=alert(1)>", "ünï © 🌙 **bold** tail"]) {
    assert.equal(joinLines(textLines(body)), body);
  }
});

test("the dashboard never puts anything on the page as markup", () => {
  const walk = (dir: string, out: string[] = []): string[] => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full, out);
      else if (/\.tsx?$/.test(name)) out.push(full);
    }
    return out;
  };
  for (const file of walk(path.join("dashboard", "src"))) {
    const code = readFileSync(file, "utf8").split(/\r?\n/).filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
    assert.ok(!/dangerouslySetInnerHTML|\.innerHTML|insertAdjacentHTML|document\.write/.test(code), `${file} sets markup from a string`);
  }
});
