/**
 * The Database's reading card, the table that carries it, and the rules behind both: which column is a row's own
 * text, the labelled details, moving between the rows of a page, and what the kit's Modal and Table promise (their
 * source is scanned, as the dashboard's other look tests do, because the suite has no browser).
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { normalizeRecordsPage, type Cell, type ColumnInfo } from "../dashboard/src/lib/views/records";
import {
  buildDetails, cardTitle, clampIndex, mainText, mainTextColumn, mainTextCut, opensRow, positionLabel, rowName, rowState, samePage, stepIndex, stepOfKey,
} from "../dashboard/src/lib/views/reading";

const NOW = Date.parse("2026-10-26T15:34:00Z");

/** An observations page as the server sends it: `memory` is flagged long. */
const observations = normalizeRecordsPage({
  table: "observations", label: "observations", group: "memory",
  columns: [
    { key: "id", type: "number", sortable: true },
    { key: "entity", type: "text", sortable: true },
    { key: "memory", type: "text", sortable: true, long: true },
    { key: "known_as", type: "text", sortable: true },
    { key: "added", type: "time", sortable: true },
    { key: "state", type: "text", sortable: false },
    { key: "versions", type: "number", sortable: false },
  ],
  states: ["all", "live"], state: "all", sort: "id", dir: "desc", q: null, page: 1, size: 25, total: 3, pages: 1, long_text_cut_at: 1000,
  rows: [
    { id: 1302, entity: "Ada", memory: "Ada laughed when the kettle whistled.", known_as: null, added: "2026-10-26T15:24:00Z", state: "live", versions: 2 },
    { id: 1214, entity: "Ines", memory: "<b>not markup</b>", known_as: "the swimmer", added: "2026-10-12T08:00:00Z", state: "superseded", versions: 1284 },
    { id: 1100, entity: "Gulls", memory: "", known_as: null, added: null, state: "archived", versions: 0 },
  ],
});

/** A table with no long column: the mood log. */
const mood = normalizeRecordsPage({
  table: "mood_log", label: "mood", group: "feeling",
  columns: [{ key: "id", type: "number", sortable: true }, { key: "dominant", type: "text", sortable: true }, { key: "valence", type: "number", sortable: true }],
  rows: [{ id: 7, dominant: "settled", valence: 0.25 }],
  total: 1, pages: 1, page: 1, size: 25,
});

test("reading: the server's long flag is read, and only the server's: no flag, no main text", () => {
  assert.deepEqual(observations.columns.find((c) => c.key === "memory"), { key: "memory", type: "text", sortable: true, long: true });
  assert.equal("long" in observations.columns[0], false, "a column that is not flagged carries no flag at all");
  assert.equal(mainTextColumn(observations.columns)?.key, "memory");
  assert.equal(mainTextColumn(mood.columns), null, "a table with no flagged column has no main text");
  assert.equal(mainTextColumn([]), null);
  // A flag on a column that is not text is not a main text.
  assert.equal(mainTextColumn([{ key: "n", type: "number", sortable: false, long: true }]), null);
  // The first flagged column is the main one (a prediction has a claim, a resolution and a lesson).
  const many: ColumnInfo[] = [{ key: "claim", type: "text", sortable: false, long: true }, { key: "resolution", type: "text", sortable: false, long: true }];
  assert.equal(mainTextColumn(many)?.key, "claim");
});

test("reading: the main text is the row's words, kept as text; an empty one is none", () => {
  assert.deepEqual(mainText(observations.columns, observations.rows[0]), { column: observations.columns[2], text: "Ada laughed when the kettle whistled." });
  assert.equal(mainText(observations.columns, observations.rows[1])?.text, "<b>not markup</b>", "markup stays the characters it is");
  assert.equal(mainText(observations.columns, observations.rows[2]), null, "a row with no text has no main text");
  assert.equal(mainText(mood.columns, mood.rows[0]), null);
  assert.equal(mainTextCut("a".repeat(1000), 1000), true);
  assert.equal(mainTextCut("a".repeat(999), 1000), false);
  assert.equal(mainTextCut("é".repeat(1000), 1000), true, "characters are counted as a person sees them");
});

test("reading: every other column is a labelled detail, in the server's order, formatted as the table formats it", () => {
  const details = buildDetails(observations.columns, observations.rows[0], NOW, "UTC", 1000);
  assert.deepEqual(details.map((d) => d.key), ["id", "entity", "known_as", "added", "state", "versions"], "the main text is not repeated, and nothing is added");
  assert.deepEqual(details.map((d) => d.label), ["id", "entity", "known as", "added", "state", "versions"], "a label is the column's name with spaces");
  const by = (key: string) => details.find((d) => d.key === key)!.view;
  assert.deepEqual(by("id"), { text: "1302", kind: "mono", cut: false });
  assert.deepEqual(by("known_as"), { text: "—", kind: "empty", cut: false }, "what is empty stays in the list, as a dash");
  assert.deepEqual(by("added"), { text: "today 15:24", kind: "mono", cut: false });
  assert.deepEqual(by("state"), { text: "live", kind: "state", cut: false }, "a state is a chip");
  assert.equal(buildDetails(observations.columns, observations.rows[1], NOW, "UTC", 1000).find((d) => d.key === "versions")!.view.text, "1,284");
  // A table with no main text is all details.
  assert.deepEqual(buildDetails(mood.columns, mood.rows[0], NOW, "UTC", 1000).map((d) => d.key), ["id", "dominant", "valence"]);
  // A value the page did not send is empty, not invented.
  assert.equal(buildDetails(mood.columns, { id: 7 } as Record<string, Cell>, NOW, "UTC", 1000)[1].view.kind, "empty");
});

test("reading: the header's words: the row's number, its state, its table", () => {
  assert.equal(rowName(observations.columns, observations.rows[0], 0), "#1302");
  assert.equal(rowName(observations.columns, { ...observations.rows[0], id: "t-9" }, 0), "#t-9", "a thread's id is text");
  const drives: ColumnInfo[] = [{ key: "drive", type: "text", sortable: true }];
  assert.equal(rowName(drives, { drive: "curiosity" }, 3), "row 4 on this page", "a table with no id is named by its place on the page");
  assert.equal(cardTitle("observations", "#1302"), "observations · #1302");
  assert.equal(rowState(observations.columns, observations.rows[1]), "superseded");
  assert.equal(rowState(mood.columns, mood.rows[0]), null);
  const threads: ColumnInfo[] = [{ key: "status", type: "text", sortable: true }];
  assert.equal(rowState(threads, { status: "active" }), "active", "a thread's status stands in for a state");
  assert.equal(rowState(threads, { status: null }), null);
});

test("reading: previous and next stay on the page that is open, and stop at its edges", () => {
  assert.equal(stepIndex(0, 3, 1), 1);
  assert.equal(stepIndex(1, 3, -1), 0);
  assert.equal(stepIndex(0, 3, -1), null, "the first row has nothing before it");
  assert.equal(stepIndex(2, 3, 1), null, "the last row has nothing after it");
  assert.equal(stepIndex(0, 1, 1), null);
  assert.equal(stepIndex(0, 0, 1), null);
  assert.equal(stepIndex(5, 3, -1), null, "an index outside the page moves nowhere");
  assert.equal(stepIndex(Number.NaN, 3, 1), null);
  assert.equal(clampIndex(2, 3), 2);
  assert.equal(clampIndex(3, 3), null, "a row that is no longer on the page closes the card");
  assert.equal(clampIndex(null, 3), null);
  assert.equal(clampIndex(-1, 3), null);
  assert.equal(positionLabel(0, 25), "1 of 25 on this page");
  assert.equal(positionLabel(1299, 2000), "1,300 of 2,000 on this page");
});

test("reading: the keys: arrows move, Enter and Space open, a chord is left alone", () => {
  assert.equal(stepOfKey("ArrowLeft", {}), -1);
  assert.equal(stepOfKey("ArrowRight", {}), 1);
  assert.equal(stepOfKey("ArrowRight", { alt: true }), null, "Alt+Right is the browser's");
  assert.equal(stepOfKey("ArrowLeft", { meta: true }), null);
  assert.equal(stepOfKey("ArrowLeft", { ctrl: true }), null);
  assert.equal(stepOfKey("ArrowLeft", { shift: true }), null, "Shift+Left selects text");
  assert.equal(stepOfKey("ArrowDown", {}), null);
  assert.equal(stepOfKey("Escape", {}), null);
  assert.equal(opensRow("Enter"), true);
  assert.equal(opensRow(" "), true);
  assert.equal(opensRow("a"), false);
  assert.equal(opensRow("Tab"), false);
});

test("reading: the card belongs to the page it was opened on", () => {
  const same = { ...observations };
  assert.equal(samePage(observations, same), true);
  for (const change of [{ page: 2 }, { table: "journals" }, { sort: "added" }, { dir: "asc" as const }, { state: "live" }, { q: "kettle" }, { size: 50 }]) {
    assert.equal(samePage(observations, { ...observations, ...change }), false, JSON.stringify(change));
  }
});

// ── What the kit promises, from its source ───────────────────────────────

const read = (...parts: string[]): string => readFileSync(path.join("dashboard", "src", ...parts), "utf8").replace(/\r\n/g, "\n");

test("the Modal is a dialog that traps focus, closes on Escape and holds the page still", () => {
  const modal = read("kit", "Modal.tsx");
  assert.match(modal, /role="dialog"/);
  assert.match(modal, /aria-modal="true"/);
  assert.match(modal, /aria-labelledby=\{labelledBy\}/);
  assert.match(modal, /event\.key === "Escape"/);
  assert.match(modal, /event\.key === "Tab"/, "Tab is kept inside");
  assert.match(modal, /setAttribute\("inert"/, "the page behind is out of reach");
  assert.match(modal, /body\.style\.overflow = "hidden"/, "the page behind does not scroll");
  assert.match(modal, /returnFocus/, "focus goes back to the row");
  assert.match(modal, /createPortal/);
  assert.doesNotMatch(modal, /dangerouslySetInnerHTML|innerHTML/);
  const css = read("kit", "kit.css");
  assert.match(css, /\.modal-layer \{[^}]*backdrop-filter: blur\(/);
  assert.match(css, /@supports not \(\(backdrop-filter: blur\(1px\)\)/, "a dim where blur is not supported");
  assert.match(css, /prefers-reduced-transparency: reduce/);
  assert.match(css, /@media \(max-width: 600px\) \{\s*\.modal-layer \{[^}]*\}\s*\.modal \{ width: 100%; max-height: none/, "a sheet on a phone");
  assert.match(css, /\.modal \{[^}]*max-height: 85vh; overflow-y: auto/, "the card scrolls inside itself");
  assert.match(css, /\.modal \{[^}]*width: min\(720px, 100%\)/);
});

test("the reading card reads and changes nothing: no call, no edit, no delete; its one extra button copies words", () => {
  const card = read("pages", "lab", "ReadingCard.tsx");
  assert.doesNotMatch(card, /fetch\(|\bapi\b|\bPUT\b|\bPOST\b|\bDELETE\b|PATCH/, "the card makes no call");
  assert.doesNotMatch(card, />\s*(Edit|Delete|Remove|Save|Archive|Retract|Supersede)\b/i, "no control that changes a row");
  assert.doesNotMatch(card, /dangerouslySetInnerHTML|innerHTML/, "text is text");
  assert.match(card, /Copy text/);
  assert.match(card, /clipboard\.writeText/);
  const rows = read("pages", "lab", "Records.tsx");
  assert.match(rows, /tabIndex=\{0\}/, "a row can be reached with the keyboard");
  assert.match(rows, /opensRow\(event\.key\)/);
  assert.doesNotMatch(rows, /dangerouslySetInnerHTML|innerHTML/);
});

test("a wide table is held to a height so its sideways scroll is in view, with a sticky header and edge fades", () => {
  const css = read("kit", "kit.css");
  assert.match(css, /\.tbl-shell\[data-wide\] \.tbl-wrap \{[^}]*max-height: min\(70vh, 720px\)[^}]*overflow-y: auto/);
  assert.match(css, /\.tbl th \{[^}]*position: sticky; top: 0/);
  assert.match(css, /\.tbl-fade\.right/);
  assert.match(css, /\.tbl-fade\.left/);
  assert.match(css, /data-more-right/);
  const layout = read("kit", "layout.tsx");
  assert.match(layout, /scrollLeft/);
  assert.match(layout, /toggleAttribute\("data-wide"/, "a table that fits keeps its natural height");
  const panels = read("pages", "panels.css");
  assert.match(panels, /\.tbl td\.long \{[^}]*min-width: 28ch/, "the table's own words get room and wrap");
});
