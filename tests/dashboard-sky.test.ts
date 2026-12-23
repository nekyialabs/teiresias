import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  MEANING_HOW_TO, SKY_DRAW_BUDGET, SKY_PAGE_CEILING, checkAdvice, checkLists, listCutNote, lookupOf, meaningFooter, meaningState, mergeMore, mergeSkyPages, modeHint, moreMemoryPage, nextMemoryPage,
  normalizeMeaning, normalizeSky, readSky, sameSelection, selectionInfo, selectionKey, skyFooter, skyOf, themeList, truncationNotes,
  type SkyView,
} from "../dashboard/src/lib/views/sky";
import {
  EDGE_LINK, EDGE_OWN, EDGE_REL, F_ALONE, F_FADED, F_MEANING_ONLY, F_PLACED, F_UNEMBEDDED, F_UNLINKED, MEANING_SCALE, buildGraph, canvasLabel,
  entityRadius, indexOfSelection, isShown, neighbourhood,
} from "../dashboard/src/lib/views/skyGraph";
import {
  CLUSTER_LABEL_PX, HIT_RADIUS, ID_ZOOM, LABEL_MARGIN, LABEL_ZOOM, MAX_BACKING_PIXELS, MAX_LABELS_FIT, MIN_FIT_SPAN, Z_MAX, Z_MIN, backingScale, boundsOf, clipName, clampZoom, composeView, easeView, fitTransform, fitWithLabels, flyTo, glowThinning, inRect, labelExtent, lod,
  newCamera, nearestStar, panBy, pulsePhase, resetCamera, screenToWorld, segmentMayShow, thinLabels, visibleRect, withAlpha, worldToScreen, zoomAt,
} from "../dashboard/src/lib/views/skyMath";
import { looking, reflexiveOf, sourceKey, speaking } from "../dashboard/src/lib/views/mindSource";
import { readGuard } from "../dashboard/src/lib/views/readGuard";
import { SETTLE_TICKS, SkySim, alphaAt, settleTicksFor, stream, type SimSeeds } from "../dashboard/src/lib/views/skySim";
import {
  FLAT_DEPTH, FOCUS_DONE, MAX_HORIZON_DAYS, MIN_HORIZON_DAYS, SHARP_BELOW, UNKNOWN_DEPTH, ageHorizon, ageInDays, ageWords, blurTarget, bokehAlpha, bokehRadius, depthOfAge, easeBlur, nameAlpha,
  nameBox, nodeAges, placeNames, themeMistRadius,
} from "../dashboard/src/lib/views/skyDepth";
import { offerKindsSaid, offeredSection, offersNote, risingDown, risingHead, risingWhisper, surfacingSection } from "../dashboard/src/lib/views/rising";

// ── A sky as the server sends it (src/http/screens/sky.ts) ───────────────

interface RawMemory { id: number; entity_id: number; label: string; archived: boolean; superseded: boolean; superseded_by: number | null; embedded: boolean; links: number; added_at: string }

function memory(id: number, entity: number, over: Partial<RawMemory> = {}): RawMemory {
  return { id, entity_id: entity, label: `memory ${id} words`, archived: false, superseded: false, superseded_by: null, embedded: true, links: 1, added_at: "2026-10-26T12:00:00.000Z", ...over };
}

/**
 * Ada (1) knows Ines (2) and The allotment (3); Gulls (4) stands alone; Wren herself (5) is also alone.
 * Ten memories: 100 and 101 are about Ada and linked to each other; 102 is Ada's with no links; 103 is not embedded;
 * 104 is archived; 105 superseded by 100; 106 about Ines; 107 about a cut entity (99); 108 and 109 about the allotment.
 */
function rawSky(over: Record<string, unknown> = {}): Record<string, unknown> {
  const items = [
    memory(109, 3), memory(108, 3), memory(107, 99), memory(106, 2), memory(102, 1, { links: 0 }), memory(103, 1, { embedded: false }),
    memory(101, 1), memory(100, 1), memory(104, 1, { archived: true, links: 0 }), memory(105, 1, { superseded: true, superseded_by: 100, links: 0 }),
  ];
  return {
    view: "sky", slug: "WREN", generated_at: "2026-10-26T15:34:00.000Z",
    caps: { entities: 2000, relations: 10000, memories_default: 1500, memories_max: 5000, links: 20000, list: 200 },
    totals: { entities: 5, relations: 2, memories: 10, memory_links: 1 },
    self_entity: 5,
    entities: [
      { id: 1, name: "Ada", kind: "person", group: "people", tier: "active", memories: 5, memories_all: 7, closed: false },
      { id: 3, name: "The allotment", kind: "place", group: "places", tier: "active", memories: 2, memories_all: 2, closed: false },
      { id: 2, name: "Ines", kind: "person", group: "people", tier: "active", memories: 1, memories_all: 1, closed: false },
      { id: 4, name: "Gulls", kind: "idea", group: "ideas", tier: "dormant", memories: 0, memories_all: 0, closed: false },
      { id: 5, name: "Wren", kind: "self", group: "self", tier: "active", memories: 0, memories_all: 0, closed: false },
    ],
    relations: [{ id: 1, from: 1, to: 2, type: "knows" }, { id: 2, from: 1, to: 3, type: "visits" }],
    memories: { offset: 0, limit: 1500, returned: items.length, total: 10, items },
    links: [{ id: 1, from: 101, to: 100, kind: "echo", family: "semantic" }],
    truncated: { entities: false, relations: false, memories: false, links: false },
    check: {
      alone: { total: 2, shown: 2, items: [{ id: 5, name: "Wren", kind: "self" }, { id: 4, name: "Gulls", kind: "idea" }] },
      unlinked: { total: 3, shown: 3, items: [{ id: 102, entity: "Ada", label: "memory 102 words" }, { id: 107, entity: "x", label: "memory 107 words" }, { id: 909, entity: "Gulls", label: "far away" }] },
      unembedded: { total: 1, shown: 1, items: [{ id: 103, entity: "Ada", label: "memory 103 words" }] },
    },
    ...over,
  };
}

const sky = (over: Record<string, unknown> = {}): SkyView => normalizeSky(rawSky(over));

// ── The reader ──────────────────────────────────────────────────────────

test("sky: the reader keeps what the server sent, and tells entity groups apart", () => {
  const s = sky();
  assert.equal(s.slug, "WREN");
  assert.equal(s.entities.length, 5);
  assert.equal(s.entities[0].group, "people");
  assert.equal(s.memories.items.length, 10);
  assert.equal(s.memories.total, 10);
  assert.equal(s.relations.length, 2);
  assert.equal(s.links[0].from, 101);
  assert.equal(s.self_entity, 5);
  assert.equal(s.check.alone.total, 2);
  assert.equal(s.check.unembedded.items[0].label, "memory 103 words");
  assert.equal(s.caps.memories_max, 5000);
});

test("sky: a server that leaves things out does not break the reader", () => {
  for (const bad of [null, undefined, 3, "x", [], {}, { entities: "no", memories: [], check: 4 }]) {
    const s = normalizeSky(bad);
    assert.equal(s.view, "sky");
    assert.deepEqual(s.entities, []);
    assert.deepEqual(s.relations, []);
    assert.deepEqual(s.memories.items, []);
    assert.deepEqual(s.links, []);
    assert.equal(s.check.alone.total, 0);
    assert.equal(s.truncated.memories, false);
    assert.equal(s.caps.memories_max, 5000);
    assert.equal(s.self_entity, null);
  }
});

test("sky: rows with no id are dropped; an unknown group is the ideas colour; string numbers are numbers", () => {
  const s = sky({
    entities: [{ name: "no id" }, { id: "7", name: "Seven", group: "mystery", memories: "3" }, null],
    relations: [{ from: 1 }, { from: "1", to: "7", type: "x" }],
    memories: { items: [{ label: "no id" }, { id: "5", entity_id: "7", links: "2", embedded: false }], offset: "0", total: "40" },
  });
  assert.deepEqual(s.entities.map((e) => [e.id, e.group, e.memories]), [[7, "ideas", 3]]);
  assert.deepEqual(s.relations.map((r) => [r.from, r.to]), [[1, 7]]);
  assert.deepEqual(s.memories.items.map((m) => [m.id, m.entity_id, m.links, m.embedded]), [[5, 7, 2, false]]);
  assert.equal(s.memories.total, 40);
});

test("sky: a list's total is never less than the rows it has", () => {
  const s = sky({ check: { alone: { total: 0, items: [{ id: 1, name: "a" }, { id: 2, name: "b" }] } } });
  assert.equal(s.check.alone.total, 2);
  assert.equal(s.check.alone.shown, 2);
});

// ── Links round 1: the unlinked list widened to the other kinds ─────────

test("sky: a server with links on sends unlinked_kinds and unlinked_more; the reader keeps them and the lists name them", () => {
  const withKinds = sky({
    check: {
      ...(rawSky().check as Record<string, unknown>),
      unlinked_kinds: [{ kind: "journals", unlinked: 278, total: 281 }, { kind: "lessons", unlinked: 12, total: 12 }, { kind: "things", unlinked: 0, total: 5 }, { nonsense: true }],
      unlinked_more: { total: 290, shown: 2, items: [{ kind: "journals", id: 281, label: "journal #281: a day", day: "2026-11-08" }, { kind: "lessons", id: "4", label: "lesson #4: ask", day: null }, { kind: "x" }] },
    },
  });
  assert.deepEqual(withKinds.check.unlinked_kinds.map((k) => [k.kind, k.unlinked, k.total]), [["journals", 278, 281], ["lessons", 12, 12], ["things", 0, 5]]);
  assert.equal(withKinds.check.unlinked_more.total, 290);
  assert.deepEqual(withKinds.check.unlinked_more.items.map((i) => [i.kind, i.id, i.day]), [["journals", 281, "2026-11-08"], ["lessons", 4, null]]);
  const lists = checkLists(withKinds);
  assert.equal(lists.unlinkedKinds?.line, "journals 278 of 281 · lessons 12 of 12 · things 0 of 5");
  assert.equal(lists.unlinkedKinds?.total, 290);
  assert.deepEqual(lists.unlinkedKinds?.items.map((i) => [i.key, i.label, i.sub]), [["journals:281", "journal #281: a day", "2026-11-08"], ["lessons:4", "lesson #4: ask", ""]]);
  // The observation list is what it was.
  assert.equal(lists.unlinked.total, 3);
});

test("sky: from a mind with links off the two keys are missing, and the reader sends nothing extra to the panel", () => {
  const s = sky();
  assert.deepEqual(s.check.unlinked_kinds, []);
  assert.equal(s.check.unlinked_more.total, 0);
  assert.equal(checkLists(s).unlinkedKinds, null);
  assert.deepEqual(normalizeSky({}).check.unlinked_kinds, []);
});

// ── Pages of memories ───────────────────────────────────────────────────

function pageOf(total: number, offset: number, limit: number, cap = 5000): Record<string, unknown> {
  const items = [];
  for (let i = offset; i < Math.min(total, offset + limit); i += 1) items.push(memory(10_000 - i, 1));
  return rawSky({
    caps: { entities: 2000, relations: 10000, memories_default: 1500, memories_max: cap, links: 20000, list: 200 },
    memories: { offset, limit, returned: items.length, total, items },
    totals: { entities: 5, relations: 2, memories: total, memory_links: 0 },
    links: [{ id: offset + 1, from: items[0]?.id ?? 1, to: items[1]?.id ?? 2, kind: null, family: "semantic" }],
    truncated: { entities: false, relations: false, memories: total > offset + items.length, links: false },
  });
}

test("sky: the next page is asked for from where the last ended, up to the draw budget", () => {
  const first = normalizeSky(pageOf(7300, 0, 1500));
  assert.deepEqual(nextMemoryPage(first), { offset: 1500, limit: 3500 });
  assert.deepEqual(nextMemoryPage(first, 4000), { offset: 1500, limit: 2500 });
  const full = normalizeSky(pageOf(7300, 0, 5000));
  assert.equal(nextMemoryPage(full), null, "the budget is reached");
  assert.equal(nextMemoryPage(normalizeSky(pageOf(100, 0, 1500))), null, "nothing was cut");
  assert.equal(nextMemoryPage(normalizeSky(pageOf(0, 0, 1500))), null);
  assert.ok(SKY_DRAW_BUDGET >= 5000);
});

test("sky: a further page is joined on, repeats are dropped, and what is cut is worked out again", () => {
  const first = normalizeSky(pageOf(3000, 0, 1500));
  const second = normalizeSky(pageOf(3000, 1500, 1500));
  const both = mergeSkyPages(first, second);
  assert.equal(both.memories.items.length, 3000);
  assert.equal(new Set(both.memories.items.map((m) => m.id)).size, 3000);
  assert.equal(both.truncated.memories, false);
  assert.equal(both.links.length, 2);
  assert.equal(both.entities.length, first.entities.length, "the graph is the first answer's");
  // A page that overlaps (a memory written between the two asks) adds nothing twice.
  const again = mergeSkyPages(both, second);
  assert.equal(again.memories.items.length, 3000);
  assert.equal(again.links.length, 2);
  // More left to read.
  const partial = mergeSkyPages(first, normalizeSky(pageOf(5000, 1500, 1000)));
  assert.equal(partial.memories.items.length, 2500);
  assert.equal(partial.truncated.memories, true);
});

test("sky: reading the sky takes one trip for a mind of up to 5,000 memories, asks again plainly when the page is refused, and keeps the first page if a later one fails", async () => {
  const asked: Array<Record<string, number> | undefined> = [];
  const server = (total: number, cap: number) => async (query: Record<string, number> | undefined): Promise<unknown> => {
    asked.push(query);
    const limit = query?.memory_limit ?? 1500;
    if (limit > cap) throw Object.assign(new Error("memory_limit must be a whole number from 1 to 5000."), { status: 400 });
    return pageOf(total, query?.memory_offset ?? 0, limit, cap);
  };
  const refused = (e: unknown): boolean => (e as { status?: number }).status === 400;

  const small = await readSky(server(1284, 5000), refused, () => false);
  assert.equal(small.sky.memories.items.length, 1284);
  assert.equal(asked.length, 1);
  assert.deepEqual(asked[0], { memory_limit: SKY_DRAW_BUDGET });

  asked.length = 0;
  const old = await readSky(server(4000, 1500), refused, () => false);
  assert.equal(old.sky.memories.items.length, 4000, "asked plainly, then paged");
  assert.deepEqual(asked.map((q) => q?.memory_limit), [SKY_DRAW_BUDGET, undefined, 1500, 1500], "the cap the server named is what is asked for");
  assert.equal(old.partial, null);

  asked.length = 0;
  const huge = await readSky(server(12_000, 5000), refused, () => false);
  assert.equal(huge.sky.memories.items.length, 5000, "stops at the draw budget");
  assert.equal(huge.sky.truncated.memories, true);
  assert.equal(asked.length, 1);

  let calls = 0;
  const flaky = async (query: Record<string, number> | undefined): Promise<unknown> => {
    calls += 1;
    if (calls === 1) return pageOf(9000, 0, 1500);
    throw new Error("the second page failed");
  };
  const kept = await readSky(flaky, refused, () => false);
  assert.equal(kept.sky.memories.items.length, 1500);
  assert.match(String((kept.partial as Error).message), /second page/);

  // Anything but a refusal of the page size is a real failure, said as it is.
  await assert.rejects(readSky(async () => { throw new Error("down"); }, refused, () => false), /down/);
});

// ── The lists, the selected star ────────────────────────────────────────

test("sky: the three lists can be picked from, with the whole mind's totals", () => {
  const lists = checkLists(sky());
  assert.equal(lists.alone.total, 2);
  assert.deepEqual(lists.alone.items.map((i) => i.key), ["ent:5", "ent:4"]);
  assert.deepEqual(lists.unlinked.items.map((i) => [i.selection, i.sub]), [[{ type: "mem", id: 102 }, "102"], [{ type: "mem", id: 107 }, "107"], [{ type: "mem", id: 909 }, "909"]]);
  assert.equal(lists.unembedded.items[0].label, "memory 103 words");
  assert.equal(selectionKey({ type: "mem", id: 3 }), "mem:3");
  assert.equal(sameSelection({ type: "mem", id: 3 }, { type: "mem", id: 3 }), true);
  assert.equal(sameSelection({ type: "mem", id: 3 }, { type: "ent", id: 3 }), false);
  assert.equal(sameSelection(null, null), true);
  assert.equal(sameSelection(null, { type: "ent", id: 1 }), false);
  assert.equal(listCutNote(1204, 200), "Showing 200 of 1,204.");
  assert.equal(listCutNote(3, 3), null);
});

test("sky: the advice under each list is in the mind's own terms", () => {
  assert.equal(checkAdvice("alone", "she/her", "Wren"), "No memory on them, no line to anything else, nothing said to be about them. In her sky they drift at the edge.");
  assert.equal(checkAdvice("alone", null, "Wren"), "No memory on them, no line to anything else, nothing said to be about them. In Wren's sky they drift at the edge.");
  assert.match(checkAdvice("unlinked", "she/her", "Wren"), /she decides/);
  assert.match(checkAdvice("unlinked", "they/them", "Wren"), /they decides|they decide/);
  assert.match(checkAdvice("unlinked", null, "Wren"), /Wren decides/);
  assert.match(checkAdvice("unembedded", null, "Wren"), /words alone/);
  // A mind reading its own sky is spoken to, not about.
  assert.equal(checkAdvice("alone", "she/her", "Wren", true), "No memory on them, no line to anything else, nothing said to be about them. In your sky they drift at the edge.");
  assert.equal(checkAdvice("unlinked", "she/her", "Wren", true), "Normal in small numbers. Night links may offer some; you decide.");
  assert.equal(skyOf("she/her", "Wren"), "her sky");
  assert.equal(skyOf(null, "Wren"), "Wren's sky");
  assert.equal(reflexiveOf("she/her"), "herself");
  assert.equal(reflexiveOf("he/him"), "himself");
  assert.equal(reflexiveOf("they/them"), "themself");
  assert.equal(reflexiveOf(null), "itself");
});

test("sky: what the panel says of the selected star", () => {
  const s = sky();
  const lookup = lookupOf(s);
  const lists = checkLists(s);
  const info = (type: "ent" | "mem", id: number) => selectionInfo(s, lookup, { type, id }, "her sky", lists);

  const ada = info("ent", 1);
  assert.equal(ada.title, "Ada");
  assert.equal(ada.group, "people");
  assert.equal(ada.facts, "5 memories · 2 lines");
  assert.equal(ada.text, "Linked to 2 other things in her sky.");
  assert.equal(ada.flag, "");
  assert.equal(ada.drawn, true);

  const gulls = info("ent", 4);
  assert.equal(gulls.flag, "Standing alone");
  assert.equal(gulls.text, "No memory on this, and nothing links it to anything else in her sky.");
  assert.match(gulls.facts, /dormant/);

  assert.equal(info("mem", 102).flag, "No links to other memories");
  assert.equal(info("mem", 103).flag, "Not embedded yet: absent from Meaning");
  assert.equal(info("mem", 104).flag, "Archived");
  assert.equal(info("mem", 105).flag, "Superseded by memory 100");
  assert.equal(info("mem", 101).flag, "");
  const m = info("mem", 101);
  assert.equal(m.title, "Memory 101");
  assert.equal(m.kindLabel, "about Ada");
  assert.equal(m.text, "“Memory 101 words”");
  assert.equal(m.facts, "1 link");
  assert.equal(m.memoryId, 101);

  // Named by a list but beyond what the sky draws: said from the list, and said to be beyond.
  const far = info("mem", 909);
  assert.equal(far.drawn, false);
  assert.equal(far.title, "Memory 909");
  assert.equal(far.flag, "No links to other memories");
  assert.equal(info("ent", 12345).drawn, false);
});

test("sky: a star is marked alone as the panel says it: the server's set, or past the list's cut a thing with no line and no memory", () => {
  const empty = { total: 0, items: [] };
  const raw = rawSky({ check: { alone: empty, unlinked: empty, unembedded: empty } });
  const whole = normalizeSky(raw);
  const g = buildGraph(whole, null);
  const aloneMark = (graph: ReturnType<typeof buildGraph>, id: number) => (graph.flags[graph.entityIndex.get(id)!] & F_ALONE) !== 0;
  // Round 2, fix 19 (dashboard #5): the star was marked alone for having no line drawn while the panel beside it said it was not.
  assert.equal(aloneMark(g, 4), false, "the server names none alone: no star is marked alone");
  const panel = (sky: SkyView) => selectionInfo(sky, lookupOf(sky), { type: "ent", id: 4 }, "her sky", checkLists(sky)).flag;
  assert.equal(panel(whole), "", "and the panel agrees");

  const pastCut = normalizeSky({ ...raw, check: { alone: { total: 9, items: [] }, unlinked: empty, unembedded: empty } });
  assert.equal(aloneMark(buildGraph(pastCut, null), 4), true, "past the list's cut, no line and no memory: alone");
  assert.equal(panel(pastCut), "Standing alone", "and the panel agrees");
  const cut = normalizeSky({ ...raw, check: { alone: { total: 9, items: [] }, unlinked: empty, unembedded: empty }, truncated: { entities: true, relations: false, memories: false, links: false } });
  assert.equal(aloneMark(buildGraph(cut, null), 4), false, "a line to a cut entity would not show: do not guess");
  assert.equal(aloneMark(buildGraph(sky(), null), 4), true, "named by the server: alone");
});

// ── Meaning ─────────────────────────────────────────────────────────────

const OFF_NOTE = "Meaning is off for this mind (mind_settings meaning_projection). When the mind turns it on, the picture is made at night from the vectors it already has.";

function rawMeaning(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    computedAt: "2026-10-26T03:00:00.000Z", model: "nomic-embed-text", placed: 3, total: 5, unembedded: 1, otherModel: 1, overCap: 0,
    points: [{ id: 100, x: -0.5, y: 0.25, cluster: 1 }, { id: 101, x: -0.4, y: 0.2, cluster: 1 }, { id: 5000, x: 0.5, y: -0.5, cluster: 2 }],
    clusters: [{ id: 1, label: "the garden", x: -0.45, y: 0.22, size: 2 }, { id: 2, label: "Ada and home", x: 0.5, y: -0.5, size: 1 }],
    ...over,
  };
}

test("meaning: the reader keeps the picture and drops points it cannot place", () => {
  const m = normalizeMeaning(rawMeaning());
  assert.equal(m.placed, 3);
  assert.equal(m.points.length, 3);
  assert.equal(m.clusters[0].label, "the garden");
  assert.equal(m.note, null);
  const messy = normalizeMeaning(rawMeaning({ points: [{ id: 1, x: 0, y: 0 }, { id: 2, x: "a", y: 0 }, { x: 0, y: 0 }, null], clusters: [{ id: 3, x: 0, y: 0 }, { label: "no id", x: 0, y: 0 }] }));
  assert.deepEqual(messy.points.map((p) => [p.id, p.cluster]), [[1, -1]]);
  assert.deepEqual(messy.clusters.map((c) => c.label), ["(unnamed theme)"]);
  for (const bad of [null, undefined, 4, "x", []]) {
    const e = normalizeMeaning(bad);
    assert.deepEqual(e.points, []);
    assert.equal(e.note, null);
    assert.equal(e.total, 0);
  }
});

test("meaning: what Meaning mode shows when there is or is not a picture", () => {
  const ready = normalizeMeaning(rawMeaning());
  assert.deepEqual(meaningState(ready, "house"), { kind: "ready", note: null });
  // The cap's note is a caption on a picture that is there.
  const capped = normalizeMeaning(rawMeaning({ note: "The picture holds the newest 3 memories; 9 older ones with vectors were left out to keep the work bounded." }));
  assert.equal(meaningState(capped, "house").kind, "ready");
  // The switch is off: the server's own sentence, shown as it is, and the way to turn it on.
  const off = normalizeMeaning({ computedAt: null, points: [], clusters: [], note: OFF_NOTE });
  const state = meaningState(off, "house");
  assert.deepEqual(state, { kind: "empty", note: OFF_NOTE, canSwitchOn: true });
  assert.match(MEANING_HOW_TO, /Settings/);
  assert.match(MEANING_HOW_TO, /meaning_projection/);
  assert.match(MEANING_HOW_TO, /nothing leaves/);
  // Not yet made: also a switch matter.
  const notYet = normalizeMeaning({ points: [], clusters: [], note: "The Meaning picture has not been made for this mind yet. It is made at night." });
  // That note says what is so, and what it takes; "turn it on" is shown only when the note says the switch is off.
  assert.equal((meaningState(notYet, "house") as { canSwitchOn: boolean }).canSwitchOn, false);
  assert.equal((meaningState(off, "house") as { canSwitchOn: boolean }).canSwitchOn, true);
  // Nothing could be placed: the note is shown, but the switch is not the cause.
  const nothing = normalizeMeaning({ points: [], clusters: [], note: "No live memory of this mind had a vector when the picture was last made, so there is nothing to place." });
  assert.deepEqual(meaningState(nothing, "house"), { kind: "empty", note: nothing.note, canSwitchOn: false });
  // No picture and no note: a night has not run.
  assert.deepEqual(meaningState(normalizeMeaning({ points: [], clusters: [] }), "house"), { kind: "none" });
  // A server too old to have the view (a 404 reads as null).
  assert.deepEqual(meaningState(null, "house"), { kind: "missing" });
  // A mind looking at itself is never given it, whatever was read.
  assert.deepEqual(meaningState(ready, "mind"), { kind: "house-only" });
});

test("meaning: the footer counts what is placed and says why the rest is not", () => {
  const m = normalizeMeaning(rawMeaning({ overCap: 4 }));
  assert.equal(meaningFooter(m, 3), "3 of 5 memories placed by meaning · 1 without a vector · 1 in another model · 4 left out to bound the work");
  assert.equal(meaningFooter(normalizeMeaning(rawMeaning({ unembedded: 0, otherModel: 0, total: 3 })), 3), "3 of 3 memories placed by meaning");
  assert.deepEqual(themeList(m).map((c) => c.label), ["the garden", "Ada and home"], "largest first");
  assert.equal(modeHint("meaning"), "Memories placed by what they mean. Closer means more alike.");
  assert.match(modeHint("links"), /orbiting/);
});

test("sky: the words under the sky say what is drawn, and what the server cut", () => {
  const s = sky();
  const g = buildGraph(s, null);
  assert.equal(skyFooter({ entities: g.stats.entities, memories: g.stats.memories, lines: g.stats.lines, placed: 0 }, "links", null), "5 entities · 10 memories · 12 lines · scroll to zoom, drag to move, double-click a star to fly to it");
  assert.match(skyFooter({ entities: 5, memories: 10, lines: 14, placed: 3 }, "meaning", normalizeMeaning(rawMeaning())), /^3 of 5 memories placed by meaning/);
  assert.deepEqual(truncationNotes(s), []);
  const cut = sky({ truncated: { entities: true, relations: true, memories: true, links: true }, totals: { entities: 3100, relations: 20000, memories: 9000, memory_links: 50000 } });
  const notes = truncationNotes(cut);
  assert.equal(notes.length, 4);
  assert.match(notes[0], /5 entities with the most memories, of 3,100/);
  assert.match(notes[2], /10 of 10 memories|10 of 9,000 memories/);
});

// ── The graph ───────────────────────────────────────────────────────────

test("graph: entities come first, then memories; lines are relations, orbits and confirmed links", () => {
  const s = sky();
  const g = buildGraph(s, null);
  assert.equal(g.entityCount, 5);
  assert.equal(g.simCount, 15);
  assert.equal(g.nodes.length, 15);
  assert.ok(g.nodes.slice(0, 5).every((n) => n.type === "ent"));
  assert.ok(g.nodes.slice(5).every((n) => n.type === "mem"));
  const kinds = Array.from(g.edgeKind);
  assert.equal(kinds.filter((k) => k === EDGE_REL).length, 2);
  assert.equal(kinds.filter((k) => k === EDGE_OWN).length, 9, "nine of the ten memories have their entity drawn");
  assert.equal(kinds.filter((k) => k === EDGE_LINK).length, 1);
  assert.equal(g.stats.lines, 12);
  assert.equal(g.stats.entities, 5);
  assert.equal(g.stats.memories, 10);
});

test("graph: who is alone, unlinked and unembedded is what the server said, and the faded are not counted unlinked", () => {
  const g = buildGraph(sky(), null);
  const ent = (id: number) => g.flags[g.entityIndex.get(id)!];
  const mem = (id: number) => g.flags[g.memoryIndex.get(id)!];
  assert.ok(ent(4) & F_ALONE);
  assert.ok(ent(5) & F_ALONE);
  assert.ok(!(ent(1) & F_ALONE));
  assert.ok(mem(102) & F_UNLINKED);
  assert.ok(mem(103) & F_UNEMBEDDED);
  assert.ok(!(mem(103) & F_UNLINKED));
  assert.ok(mem(104) & F_FADED, "archived is faded");
  assert.ok(!(mem(104) & F_UNLINKED), "an archived memory with no links is not 'unlinked': the server counts live ones");
  assert.ok(mem(105) & F_FADED, "superseded is faded");
  // The server's list says 3 (whole mind, one is not drawn); the graph counts the ones it draws.
  assert.deepEqual([g.stats.alone, g.stats.unlinked, g.stats.unembedded], [2, 1, 1]);
  assert.match(canvasLabel(g, "links", "Wren", "her sky"), /5 entities and 10 memories, 12 lines\. 2 entities standing alone, 1 memories with no links, 1 not embedded/);
});

test("graph: a memory is coloured as the entity it is about, and has a neutral colour when that entity was not drawn", () => {
  const g = buildGraph(sky(), null);
  assert.equal(g.nodes[g.memoryIndex.get(100)!].group, "people");
  assert.equal(g.nodes[g.memoryIndex.get(108)!].group, "places");
  assert.equal(g.nodes[g.memoryIndex.get(107)!].group, "none");
  assert.equal(g.nodes[g.memoryIndex.get(107)!].entity, -1);
});

test("graph: a star lights its neighbours and no more", () => {
  const g = buildGraph(sky(), null);
  const ada = g.entityIndex.get(1)!;
  const lit = neighbourhood(g, ada);
  assert.ok(lit.has(ada) && lit.has(g.entityIndex.get(2)!) && lit.has(g.entityIndex.get(3)!));
  assert.ok(lit.has(g.memoryIndex.get(100)!), "her memories orbit her");
  assert.ok(!lit.has(g.entityIndex.get(4)!));
  assert.ok(!lit.has(g.memoryIndex.get(108)!), "the allotment's memories are not hers");
  // A memory is lit with what it is linked to, and its entity.
  const m = neighbourhood(g, g.memoryIndex.get(100)!);
  assert.ok(m.has(g.memoryIndex.get(101)!) && m.has(ada));
  // Lines at a node are counted both ways.
  assert.equal(g.adjStart[g.nodes.length], g.edgeA.length * 2);
});

test("graph: a lone star's memories are alone with it, so the layout sends them out together", () => {
  const g = buildGraph(sky({ memories: { offset: 0, limit: 1, returned: 1, total: 1, items: [memory(300, 4)] } }), null);
  assert.ok(g.flags[g.memoryIndex.get(300)!] & F_ALONE);
});

test("graph: Meaning places memories; ones the pages did not carry are known only to Meaning", () => {
  const g = buildGraph(sky(), normalizeMeaning(rawMeaning()));
  const m100 = g.memoryIndex.get(100)!;
  assert.ok(g.flags[m100] & F_PLACED);
  assert.equal(g.mx[m100], -0.5 * MEANING_SCALE);
  assert.equal(g.my[m100], 0.25 * MEANING_SCALE);
  const only = g.memoryIndex.get(5000)!;
  assert.ok(g.flags[only] & F_MEANING_ONLY);
  assert.ok(only >= g.simCount, "not simulated");
  assert.equal(g.nodes.length, g.simCount + 1);
  assert.equal(g.stats.placed, 3);
  assert.equal(g.clusters.length, 2);
  assert.equal(g.clusters[1].x, 0.5 * MEANING_SCALE);
  // Which are drawn in each arrangement.
  assert.equal(isShown(g, only, "links"), false);
  assert.equal(isShown(g, only, "meaning"), true);
  assert.equal(isShown(g, g.entityIndex.get(1)!, "meaning"), false, "entities are hidden in Meaning");
  assert.equal(isShown(g, g.entityIndex.get(1)!, "links"), true);
  assert.equal(isShown(g, g.memoryIndex.get(106)!, "meaning"), false, "a memory with no point is absent, and counted");
  assert.equal(isShown(g, m100, "meaning"), true);
  assert.equal(isShown(g, m100, "links"), true);
});

test("graph: selections find their star, when it is drawn", () => {
  const g = buildGraph(sky(), null);
  assert.equal(indexOfSelection(g, { type: "ent", id: 1 }), g.entityIndex.get(1));
  assert.equal(indexOfSelection(g, { type: "mem", id: 100 }), g.memoryIndex.get(100));
  assert.equal(indexOfSelection(g, { type: "mem", id: 909 }), -1);
  assert.equal(indexOfSelection(g, null), -1);
  assert.ok(entityRadius(10, 20) > entityRadius(0, 0));
  assert.equal(entityRadius(0, 0), 3.2);
});

test("graph: an empty sky builds an empty graph", () => {
  const g = buildGraph(normalizeSky({}), null);
  assert.equal(g.nodes.length, 0);
  assert.equal(g.stats.lines, 0);
  assert.equal(g.adjStart.length, 1);
  assert.equal(new SkySim(g).x.length, 0);
});

// ── The camera ──────────────────────────────────────────────────────────

test("camera: what is worth drawing at each zoom", () => {
  assert.equal(LABEL_ZOOM, 1.6);
  assert.equal(ID_ZOOM, 3.5);
  assert.deepEqual(lod(1), { labels: false, ids: false });
  assert.deepEqual(lod(1.6), { labels: false, ids: false }, "from above 1.6");
  assert.deepEqual(lod(1.61), { labels: true, ids: false });
  assert.deepEqual(lod(3.5), { labels: true, ids: false });
  assert.deepEqual(lod(3.51), { labels: true, ids: true });
  assert.deepEqual(lod(8), { labels: true, ids: true });
});

test("camera: the wheel zooms at the cursor, so the star under it stays under it", () => {
  let cam = { ...newCamera(), view: { s: 0.8, ox: 120, oy: 60 } };
  const at = { mx: 300, my: 210 };
  const [wx, wy] = screenToWorld(composeView(cam), at.mx, at.my);
  for (const f of [1.4, 1.4, 0.7, 2.2, 1 / 1.4]) {
    cam = zoomAt(cam, f, at.mx, at.my);
    const [sx, sy] = worldToScreen(composeView(cam), wx, wy);
    assert.ok(Math.abs(sx - at.mx) < 1e-9 && Math.abs(sy - at.my) < 1e-9, `after ×${f}`);
  }
  // Zoomed in is zoomed in: larger scale.
  assert.ok(composeView(zoomAt(newCamera(), 2, 0, 0)).s > composeView(newCamera()).s);
});

test("camera: zoom stays between 0.4 and 8, and asking for more moves nothing", () => {
  assert.equal(clampZoom(100), Z_MAX);
  assert.equal(clampZoom(0.01), Z_MIN);
  let cam = newCamera();
  for (let i = 0; i < 40; i += 1) cam = zoomAt(cam, 1.4, 100, 100);
  assert.equal(cam.z, Z_MAX);
  const held = zoomAt(cam, 1.4, 100, 100);
  assert.equal(held.z, Z_MAX);
  assert.equal(held.tx, cam.tx);
  assert.equal(held.ty, cam.ty);
  for (let i = 0; i < 80; i += 1) cam = zoomAt(cam, 1 / 1.4, 100, 100);
  assert.equal(cam.z, Z_MIN);
});

test("camera: fit puts every point in the box, centred, with room to spare", () => {
  const xs = [-300, 500, 100];
  const ys = [-100, 200, 50];
  const b = boundsOf(xs, ys, 3)!;
  assert.deepEqual(b, { minX: -300, maxX: 500, minY: -100, maxY: 200 });
  const t = fitTransform(b, 800, 600, 60);
  for (let i = 0; i < 3; i += 1) {
    const [x, y] = worldToScreen(t, xs[i], ys[i]);
    assert.ok(x >= 60 - 1e-9 && x <= 740 + 1e-9 && y >= 60 - 1e-9 && y <= 540 + 1e-9);
  }
  const [cx, cy] = worldToScreen(t, 100, 50);
  assert.ok(Math.abs(cx - 400) < 1e-9 && Math.abs(cy - 300) < 1e-9, "the middle of the bounds is the middle of the box");
  // The longer side touches the padding.
  assert.ok(Math.abs(worldToScreen(t, -300, 0)[0] - 60) < 1e-9);
  // A single point, and nothing at all, fit at scale 1 in the middle.
  // One star is centred at a modest zoom (the picture counts as at least MIN_FIT_SPAN across), not magnified to fill the box.
  const one = fitTransform(boundsOf([5], [5], 1), 800, 600);
  assert.equal(one.s, Math.min(680 / MIN_FIT_SPAN, 480 / MIN_FIT_SPAN));
  const [ox, oy] = worldToScreen(one, 5, 5);
  assert.ok(Math.abs(ox - 400) < 1e-9 && Math.abs(oy - 300) < 1e-9);
  assert.deepEqual(fitTransform(null, 800, 600), { s: 1, ox: 400, oy: 300 });
  assert.equal(boundsOf([], [], 0), null);
  assert.deepEqual(boundsOf([1, Number.NaN, 3], [1, 2, 3], 3), { minX: 1, maxX: 3, minY: 1, maxY: 3 }, "a point with no place is left out");
  assert.deepEqual(boundsOf([1, 9, 3], [1, 9, 3], 3, (i) => i !== 1), { minX: 1, maxX: 3, minY: 1, maxY: 3 });
});

test("camera: a fit that has words in it leaves room for the words, not only their places", () => {
  // Three themes whose names (30px italic, a few hundred pixels across) sit at the very edge of the points.
  const xs = [-400, 400, 0];
  const ys = [-150, -150, 150];
  const b = boundsOf(xs, ys, 3)!;
  const names = [
    labelExtent(-400, -150, 220, 24, 7),
    labelExtent(400, -150, 260, 24, 7),
    labelExtent(0, 150, 180, 24, 7),
  ];
  const w = 900, h = 600, pad = 60;
  const points = fitTransform(b, w, h, pad);
  // The old fit: the left name is cut by the edge of the canvas.
  assert.ok(worldToScreen(points, -400, -150)[0] - names[0].halfWidth < 0, "the points-only fit does clip the name (the bug this fixes)");

  const t = fitWithLabels(b, names, w, h, pad);
  for (const n of names) {
    const [x, y] = worldToScreen(t, n.x, n.y);
    assert.ok(x - n.halfWidth >= pad - 1e-6 && x + n.halfWidth <= w - pad + 1e-6, `a name is inside the box across: ${x - n.halfWidth} to ${x + n.halfWidth}`);
    assert.ok(y - n.up >= pad - 1e-6 && y + n.down <= h - pad + 1e-6, `and down: ${y - n.up} to ${y + n.down}`);
  }
  for (let i = 0; i < 3; i += 1) {
    const [x, y] = worldToScreen(t, xs[i], ys[i]);
    assert.ok(x >= pad && x <= w - pad && y >= pad && y <= h - pad, "the points are inside too");
  }
  assert.ok(t.s < points.s, "making room for the names makes the picture smaller");
  // It is the largest scale that fits: the widest reach, with its margin, spans the box exactly.
  const left = worldToScreen(t, -400, -150)[0] - names[0].halfWidth - LABEL_MARGIN;
  const right = worldToScreen(t, 400, -150)[0] + names[1].halfWidth + LABEL_MARGIN;
  assert.ok(Math.abs(right - left - (w - pad * 2)) < 1e-3, "the names, with their margin, span the box exactly");
  assert.ok(Math.abs(left + right - w) < 1e-3, "and the whole is centred");
});

test("camera: with no names, or names that already fit, the fit is the plain fit", () => {
  const b = boundsOf([-300, 500, 100], [-100, 200, 50], 3)!;
  assert.deepEqual(fitWithLabels(b, [], 800, 600, 60), fitTransform(b, 800, 600, 60));
  assert.deepEqual(fitWithLabels(null, [labelExtent(0, 0, 100, 20, 6)], 800, 600), fitTransform(null, 800, 600));
  // A small name in the middle of the points changes the scale not at all.
  const small = fitWithLabels(b, [labelExtent(100, 50, 60, 20, 6)], 800, 600, 60);
  assert.equal(small.s, fitTransform(b, 800, 600, 60).s);
  // A name with no place is left out.
  assert.deepEqual(fitWithLabels(b, [labelExtent(Number.NaN, 0, 100, 20, 6)], 800, 600, 60), fitTransform(b, 800, 600, 60));
});

test("camera: a name hung high above its point is fitted down the box too", () => {
  const b = boundsOf([0, 10], [0, 10], 2)!;
  const tall = labelExtent(5, 5, 40, 200, 10);
  const t = fitWithLabels(b, [tall], 800, 300, 40);
  const [, y] = worldToScreen(t, 5, 5);
  assert.ok(y - tall.up >= 40 - 1e-6 && y + tall.down <= 300 - 40 + 1e-6);
  assert.ok(t.s < fitTransform(b, 800, 300, 40).s);
});

test("camera: a name wider than the box shrinks the picture only so far", () => {
  const b = boundsOf([-100, 100], [-100, 100], 2)!;
  const t = fitWithLabels(b, [labelExtent(0, 0, 5000, 24, 7)], 400, 400, 40);
  const plain = fitTransform(b, 400, 400, 40);
  assert.ok(Math.abs(t.s - plain.s / 4) < 1e-9, "never below a quarter of the plain fit");
  assert.ok(Number.isFinite(t.ox) && Number.isFinite(t.oy));
});

test("camera: a name's extent comes from what the canvas measured, with the face's proportions when it did not say", () => {
  assert.deepEqual(labelExtent(1, 2, 200, 22, 6), { x: 1, y: 2, halfWidth: 100, up: 22, down: 6 });
  const guess = labelExtent(0, 0, 100, undefined, undefined);
  assert.equal(guess.up, CLUSTER_LABEL_PX * 0.8);
  assert.equal(guess.down, CLUSTER_LABEL_PX * 0.25);
  assert.equal(labelExtent(0, 0, Number.NaN, 0, -1).halfWidth, 0);
});

test("camera: the Meaning fit uses the names, Links does not, and the name is measured at the size it is drawn", () => {
  const engine = readFileSync(path.join("dashboard", "src", "views", "skyEngine.ts"), "utf8");
  assert.match(engine, /fitWithLabels\(b, this\.themeExtents\(\)/, "Meaning fits the points and the names");
  assert.match(engine, /fitTransform\(boundsOf\(this\.sim\.x, this\.sim\.y, g\.simCount\)/, "Links fits the points, as it did");
  assert.equal((engine.match(/italic \$\{CLUSTER_LABEL_PX\}px/g) ?? []).length, 2, "measured and drawn at the same size");
});

test("camera: the fit eases toward its target and says when it has arrived", () => {
  const view = { s: 1, ox: 0, oy: 0 };
  const target = { s: 2, ox: 100, oy: 50 };
  let moving = true;
  let steps = 0;
  while (moving && steps < 500) { moving = easeView(view, target, 0.08); steps += 1; }
  assert.ok(steps > 10 && steps < 200, `eased over ${steps} steps`);
  assert.ok(Math.abs(view.s - 2) < 0.01 && Math.abs(view.ox - 100) < 1);
});

test("camera: double-click flies to a star, which ends at the middle of the box and at least 2.4 times in", () => {
  const cam = { ...newCamera(), view: { s: 0.5, ox: 50, oy: 20 } };
  const flown = flyTo(cam, 120, -80, 800, 600);
  assert.equal(flown.z, 2.4);
  const [x, y] = worldToScreen(composeView(flown), 120, -80);
  assert.ok(Math.abs(x - 400) < 1e-9 && Math.abs(y - 300) < 1e-9);
  // Already further in than that: it stays as far in.
  const deeper = flyTo({ ...cam, z: 5 }, 120, -80, 800, 600);
  assert.equal(deeper.z, 5);
  // Pan and reset.
  const panned = panBy(flown, 10, -5);
  assert.equal(panned.tx, flown.tx + 10);
  assert.equal(panned.ty, flown.ty - 5);
  const reset = resetCamera(panned);
  assert.deepEqual([reset.z, reset.tx, reset.ty], [1, 0, 0]);
  assert.equal(reset.view, panned.view);
});

test("camera: what is on screen, the star the pointer is on, and the lines worth drawing", () => {
  const r = visibleRect(800, 600, 24);
  assert.equal(inRect(r, -20, 300), true);
  assert.equal(inRect(r, -25, 300), false);
  assert.equal(inRect(r, 400, 630), false);
  assert.equal(segmentMayShow(r, -100, 100, -50, 200), false, "both off the left");
  assert.equal(segmentMayShow(r, -100, 100, 900, 200), true, "crosses the box");
  assert.equal(segmentMayShow(r, 100, 700, 200, 800), false, "both below");
  assert.equal(segmentMayShow(r, 100, 100, 200, 200), true);

  const sx = [100, 110, 500];
  const sy = [100, 100, 500];
  assert.equal(nearestStar(sx, sy, 3, 108, 100, () => true), 1, "the nearer of two");
  assert.equal(nearestStar(sx, sy, 3, 104, 100, () => true), 0);
  assert.equal(nearestStar(sx, sy, 3, 300, 300, () => true), -1, "nothing near");
  assert.equal(nearestStar(sx, sy, 3, 100 + HIT_RADIUS - 1, 100, (i) => i === 0), 0);
  assert.equal(nearestStar(sx, sy, 3, 100 + HIT_RADIUS + 1, 100, (i) => i === 0), -1);
  assert.equal(nearestStar(sx, sy, 3, 108, 100, (i) => i !== 1), 0, "a star that is not shown cannot be picked");
});

test("camera: names that would pile up are thinned, the most important kept first, and never more than the cap", () => {
  const c = (index: number, x: number, y: number, priority: number) => ({ index, x, y, priority });
  const kept = thinLabels([c(0, 100, 100, 1), c(1, 105, 102, 9), c(2, 400, 400, 2), c(3, 300, 100, 5), c(4, 200, 100, 3)], 92, 15);
  assert.deepEqual(kept.map((k) => k.index).sort(), [1, 2, 3], "0 is under 1, which matters more; 4 is where 1's name runs on to");
  assert.equal(thinLabels(Array.from({ length: 50 }, (_, i) => c(i, i * 200, 0, i)), 92, 15, 10).length, 10);
  assert.deepEqual(thinLabels([], 92, 15), []);
  assert.ok(MAX_LABELS_FIT < 100, "a sky seen whole names only a few");
  // The same input always gives the same answer.
  const input = Array.from({ length: 30 }, (_, i) => c(i, (i * 37) % 300, (i * 53) % 200, i % 5));
  assert.deepEqual(thinLabels(input, 92, 15), thinLabels(input.slice().reverse(), 92, 15));
});

test("camera: a crowded sky glows less; a pulse travels a line and starts again; colours take an alpha", () => {
  assert.deepEqual(glowThinning(10), { size: 1, alpha: 1 });
  assert.deepEqual(glowThinning(120), { size: 1, alpha: 1 });
  const crowded = glowThinning(2000);
  assert.ok(crowded.size < 0.5 + 1e-9 && crowded.size >= 0.45 && crowded.alpha < 0.2 && crowded.alpha >= 0.12);
  assert.ok(glowThinning(400).alpha < 1 && glowThinning(400).alpha > glowThinning(1200).alpha);
  assert.ok(glowThinning(0).alpha === 1);
  for (let t = 0; t < 5; t += 0.37) for (let e = 0; e < 5; e += 1) { const p = pulsePhase(t, e); assert.ok(p >= 0 && p < 1); }
  assert.notEqual(pulsePhase(1, 0), pulsePhase(1, 1), "each line is a little behind the one before");
  assert.equal(withAlpha("#f5b971", 0.5), "rgba(245, 185, 113, 0.5)");
  assert.equal(withAlpha("not a colour", 0.5), "not a colour");
});

// ── The layout ──────────────────────────────────────────────────────────

/** A synthetic sky: `e` entities in a tree, every 7th alone, and `m` memories on a spread of them. */
function synthetic(e: number, m: number): SkyView {
  const rnd = stream(42);
  const entities = Array.from({ length: e }, (_, i) => ({ id: i + 1, name: `E${i + 1}`, kind: "idea", group: "ideas", tier: "active", memories: 0, memories_all: 0, closed: false }));
  const relations: Array<Record<string, unknown>> = [];
  const alone: Array<Record<string, unknown>> = [];
  for (let i = 1; i < e; i += 1) {
    if (i % 7 === 0) { alone.push({ id: i + 1, name: `E${i + 1}`, kind: "idea" }); continue; }
    let j = Math.floor(rnd() * i);
    if (j % 7 === 0 && j !== 0) j = 0;
    relations.push({ id: relations.length + 1, from: i + 1, to: j + 1, type: "knows" });
  }
  const items = Array.from({ length: m }, (_, i) => {
    const owner = Math.floor(rnd() * e);
    entities[owner].memories += 1;
    return memory(m - i, owner + 1, { links: 1 });
  });
  const links = Array.from({ length: Math.floor(m / 2) }, (_, i) => ({ id: i + 1, from: items[i].id, to: items[(i * 7 + 3) % m].id, kind: "echo", family: "semantic" })).filter((l) => l.from !== l.to);
  return normalizeSky(rawSky({
    entities, relations, links, memories: { offset: 0, limit: m, returned: m, total: m, items }, totals: { entities: e, relations: relations.length, memories: m, memory_links: links.length },
    check: { alone: { total: alone.length, items: alone }, unlinked: { total: 0, items: [] }, unembedded: { total: 0, items: [] } },
  }));
}

test("layout: the heat falls from 1 to 0.02 and a larger sky cools faster, never under 220 ticks", () => {
  assert.equal(alphaAt(0), 1);
  assert.equal(alphaAt(SETTLE_TICKS / 2), 0.5);
  assert.equal(alphaAt(SETTLE_TICKS), 0.02);
  assert.equal(alphaAt(10_000), 0.02);
  assert.equal(settleTicksFor(10), SETTLE_TICKS);
  assert.equal(settleTicksFor(1500), SETTLE_TICKS);
  assert.ok(settleTicksFor(7000) < SETTLE_TICKS && settleTicksFor(7000) >= 220);
  assert.equal(settleTicksFor(1_000_000), 220);
  assert.equal(settleTicksFor(0), SETTLE_TICKS);
});

test("layout: the same sky settles the same way every time, and stays finite", () => {
  const g = buildGraph(synthetic(60, 200), null);
  const a = new SkySim(g);
  const b = new SkySim(g);
  a.settle();
  b.settle();
  assert.equal(a.settled, true);
  assert.deepEqual(Array.from(a.x), Array.from(b.x));
  assert.deepEqual(Array.from(a.y), Array.from(b.y));
  assert.ok(Array.from(a.x).every(Number.isFinite) && Array.from(a.y).every(Number.isFinite));
  // Settled means it holds still until it is warmed again.
  const before = Array.from(a.x);
  a.step();
  assert.deepEqual(Array.from(a.x), before);
  a.reheat();
  assert.equal(a.settled, false);
  a.step();
  assert.notDeepEqual(Array.from(a.x), before);
});

test("layout: memories sit near what they are about, and relations are held at about the length of a line", () => {
  const g = buildGraph(synthetic(60, 200), null);
  const sim = new SkySim(g);
  sim.settle();
  let own = 0, ownN = 0, rel = 0, relN = 0;
  for (let e = 0; e < g.edgeA.length; e += 1) {
    const d = Math.hypot(sim.x[g.edgeA[e]] - sim.x[g.edgeB[e]], sim.y[g.edgeA[e]] - sim.y[g.edgeB[e]]);
    if (g.edgeKind[e] === EDGE_OWN) { own += d; ownN += 1; } else if (g.edgeKind[e] === EDGE_REL) { rel += d; relN += 1; }
  }
  assert.ok(own / ownN < 120, `a memory is near its entity (${(own / ownN).toFixed(0)})`);
  assert.ok(rel / relN < 450, `a relation is a line, not a stretch (${(rel / relN).toFixed(0)})`);
  // A random pair of entities is much further apart than a related pair.
  let apart = 0, pairs = 0;
  for (let i = 0; i < g.entityCount; i += 7) for (let j = i + 3; j < g.entityCount; j += 11) { apart += Math.hypot(sim.x[i] - sim.x[j], sim.y[i] - sim.y[j]); pairs += 1; }
  assert.ok(rel / relN < apart / pairs, "related stars are nearer than unrelated ones");
});

test("layout: stars standing alone, and their memories, drift out beyond the rest", () => {
  const g = buildGraph(synthetic(80, 240), null);
  const sim = new SkySim(g);
  sim.settle();
  const radius = (i: number): number => Math.hypot(sim.x[i], sim.y[i]);
  let aloneSum = 0, aloneN = 0, restSum = 0, restN = 0;
  for (let i = 0; i < g.entityCount; i += 1) { if (g.flags[i] & F_ALONE) { aloneSum += radius(i); aloneN += 1; } else { restSum += radius(i); restN += 1; } }
  assert.ok(aloneN > 5);
  assert.ok(aloneSum / aloneN > (restSum / restN) * 1.3, `alone ${(aloneSum / aloneN).toFixed(0)} against the rest ${(restSum / restN).toFixed(0)}`);
  assert.ok(sim.ringRadius >= 520);
});

test("layout: Meaning glides placed memories to where Meaning puts them, and a memory only Meaning knows starts there", () => {
  const s = sky();
  const g = buildGraph(s, normalizeMeaning(rawMeaning()));
  const sim = new SkySim(g);
  const only = g.memoryIndex.get(5000)!;
  assert.equal(sim.x[only], 0.5 * MEANING_SCALE);
  assert.equal(sim.y[only], -0.5 * MEANING_SCALE);
  sim.settle();
  const m100 = g.memoryIndex.get(100)!;
  let far = Infinity;
  for (let i = 0; i < 200 && far > 0.4; i += 1) far = sim.glide();
  assert.ok(far <= 0.4);
  assert.ok(Math.abs(sim.x[m100] - g.mx[m100]) < 0.5 && Math.abs(sim.y[m100] - g.my[m100]) < 0.5);
  // A memory with no point is not moved by it.
  const m106 = g.memoryIndex.get(106)!;
  const at = [sim.x[m106], sim.y[m106]];
  sim.glide();
  assert.deepEqual([sim.x[m106], sim.y[m106]], at);
  sim.reheat();
  sim.snapToMeaning();
  assert.equal(sim.x[m100], g.mx[m100]);
});

test("layout: a sky of 2,000 entities and 5,000 memories is laid out, with no star lost to a bad number, in a few seconds", () => {
  const g = buildGraph(synthetic(2000, 5000), null);
  assert.equal(g.simCount, 7000);
  const sim = new SkySim(g);
  const began = Date.now();
  sim.settle();
  const took = Date.now() - began;
  assert.equal(sim.settled, true);
  assert.ok(sim.settleTicks < SETTLE_TICKS);
  assert.ok(Array.from(sim.x).every(Number.isFinite));
  const b = boundsOf(sim.x, sim.y, g.simCount)!;
  assert.ok(b.maxX - b.minX < 20_000 && b.maxY - b.minY < 20_000, "no star is flung away");
  assert.ok(took < 60_000, `settled in ${took} ms`);
});

test("layout: the stream of numbers is steady", () => {
  const a = stream(7), b = stream(7);
  for (let i = 0; i < 20; i += 1) { const x = a(); assert.equal(x, b()); assert.ok(x >= 0 && x < 1); }
  assert.notEqual(stream(7)(), stream(8)());
});

// ── Who is looking ──────────────────────────────────────────────────────

test("source: the house looks at a named mind, a mind looks at itself, and neither is mistaken for the other", () => {
  assert.equal(looking({ kind: "house", slug: "WREN" }), "house");
  assert.equal(looking({ kind: "self" }), "mind");
  assert.equal(sourceKey({ kind: "house", slug: "wren" }), sourceKey({ kind: "house", slug: "WREN" }), "the case of the address does not matter");
  assert.notEqual(sourceKey({ kind: "house", slug: "WREN" }), sourceKey({ kind: "house", slug: "ORRIN" }));
  assert.notEqual(sourceKey({ kind: "house", slug: "WREN" }), sourceKey({ kind: "self" }));
  assert.deepEqual(speaking({ kind: "self" }, "Wren", "she/her"), { you: true, poss: "your", Poss: "Your", sky: "your sky", who: "you", self: "you" });
  assert.deepEqual(speaking({ kind: "house", slug: "WREN" }, "Wren", "she/her"), { you: false, poss: "Wren's", Poss: "Wren's", sky: "her sky", who: "Wren", self: "herself" });
  assert.equal(speaking({ kind: "house", slug: "WREN" }, "Wren", null).sky, "Wren's sky");
  // A mind's own session is never given Meaning, whatever was read.
  assert.equal(meaningState(normalizeMeaning(rawMeaning()), looking({ kind: "self" })).kind, "house-only");
});

// ── Review fixes ────────────────────────────────────────────────────────

test("reads: an answer for one mind is never used for another, nor an older one for a newer", () => {
  const g = readGuard();
  const a = g.begin("house:WREN");
  assert.equal(g.accepts(a, "house:WREN"), true);
  assert.equal(g.accepts(a, "house:ORRIN"), false, "the page now shows another mind");
  // Asked again before the first came back: only the later answer counts.
  const b = g.begin("house:WREN");
  assert.equal(g.accepts(a, "house:WREN"), false);
  assert.equal(g.accepts(b, "house:WREN"), true);
  // Went on to another mind.
  const c = g.begin("house:ORRIN");
  assert.equal(g.accepts(b, "house:WREN"), false);
  assert.equal(g.accepts(c, "house:ORRIN"), true);
  // Gone altogether.
  g.cancel();
  assert.equal(g.accepts(c, "house:ORRIN"), false);
  assert.equal(new Set([0, 1, 2].map(() => readGuard().begin("x"))).size, 1, "each guard counts for itself");
});

test("pages: more memories are asked for from where the sky ends, never past the server's cap or the ceiling, and a page of repeats ends it", () => {
  const first = normalizeSky(pageOf(12_000, 0, 5000));
  assert.deepEqual(moreMemoryPage(first), { offset: 5000, limit: 5000 });
  const small = normalizeSky(pageOf(12_000, 0, 1500, 1500));
  assert.deepEqual(moreMemoryPage(small), { offset: 1500, limit: 1500 }, "the server's own cap");
  const odd = normalizeSky(pageOf(30_000, 0, 1500, 90_000));
  assert.equal(moreMemoryPage(odd)?.limit, SKY_PAGE_CEILING, "a cap the server names is not trusted past the ceiling");
  assert.equal(nextMemoryPage(odd, 100_000)?.limit, SKY_PAGE_CEILING);
  assert.equal(moreMemoryPage(normalizeSky(pageOf(100, 0, 1500))), null, "nothing left");
  assert.equal(moreMemoryPage(normalizeSky(pageOf(0, 0, 1500))), null);

  const joined = mergeMore(first, normalizeSky(pageOf(12_000, 5000, 5000)));
  assert.equal(joined.added, 5000);
  const repeat = mergeMore(joined.sky, normalizeSky(pageOf(12_000, 5000, 5000)));
  assert.equal(repeat.added, 0, "nothing new: the caller stops");
  assert.equal(repeat.sky.memories.items.length, 10_000);
});

test("pages: reading the sky stops at a page that adds nothing, not after twenty tries", async () => {
  let asked = 0;
  const read = async (query: Record<string, number> | undefined): Promise<unknown> => {
    asked += 1;
    // A server that answers every page with the same first memories.
    void query;
    return pageOf(9000, 0, 1500);
  };
  const { sky: got } = await readSky(read, () => false, () => false);
  assert.equal(asked, 2, "the first page, and one more that brought nothing");
  assert.equal(got.memories.items.length, 1500);
});

test("meaning: a picture with a note keeps the note, and 'turn it on' is said only when the note says it is off", () => {
  const capped = normalizeMeaning(rawMeaning({ note: "The picture holds the newest 3 memories; 9 older ones with vectors were left out." }));
  assert.equal((meaningState(capped, "house") as { note: string }).note, capped.note);
  const state = meaningState(normalizeMeaning({ points: [], clusters: [], note: "The Meaning picture has not been made for this mind yet." }), "house");
  assert.equal(state.kind === "empty" && state.canSwitchOn, false);
});

test("meaning: a place that overflows when scaled is no place: the memory is left unplaced, and a memory only Meaning knows is not drawn", () => {
  const huge = normalizeMeaning(rawMeaning({ points: [{ id: 100, x: 1e308, y: 0, cluster: 1 }, { id: 5000, x: 0, y: -1e308, cluster: 1 }, { id: 101, x: 0.1, y: 0.1, cluster: 1 }], clusters: [{ id: 1, label: "far", x: 1e308, y: 1e308, size: 1 }] }));
  const g = buildGraph(sky(), huge);
  assert.equal((g.flags[g.memoryIndex.get(100)!] & F_PLACED) !== 0, false);
  assert.equal(g.memoryIndex.has(5000), false);
  assert.equal((g.flags[g.memoryIndex.get(101)!] & F_PLACED) !== 0, true);
  assert.equal(g.clusters.length, 0);
  assert.ok(Array.from(g.mx).every(Number.isFinite) && Array.from(g.my).every(Number.isFinite));
});

test("canvas: long names are cut with an ellipsis, and the backing store is bounded", () => {
  assert.equal(clipName("Ada", 28), "Ada");
  const long = "A very long name for an entity that goes on and on and on";
  const cut = clipName(long, 28);
  assert.equal(Array.from(cut).length, 28);
  assert.ok(cut.endsWith("…"));
  assert.equal(clipName("😀".repeat(40), 10), `${"😀".repeat(9)}…`, "counts what a person sees");
  assert.equal(clipName("", 5), "");
  assert.equal(backingScale(800, 600, 1), 1);
  assert.equal(backingScale(800, 600, 3), 2, "no finer than 2");
  assert.equal(backingScale(800, 600, 0), 1);
  assert.equal(backingScale(800, 600, Number.NaN), 1);
  const huge = backingScale(6000, 4000, 2);
  assert.ok(huge < 2 && 6000 * huge * 4000 * huge <= MAX_BACKING_PIXELS * 1.0001, "a very large canvas is drawn coarser, not out of memory");
});

test("layout: asking to settle for longer than rest, or for nothing sensible, cannot spin", () => {
  const g = buildGraph(synthetic(20, 60), null);
  const sim = new SkySim(g);
  sim.settle(1_000_000);
  assert.equal(sim.tick, sim.settleTicks);
  sim.settle(1_000_000);
  sim.settle(Number.POSITIVE_INFINITY);
  sim.settle(Number.NaN);
  assert.equal(sim.settled, true);
  const sim2 = new SkySim(g);
  sim2.settle(0);
  assert.equal(sim2.tick, 0);
  sim2.settle(10, () => false);
  assert.equal(sim2.tick, 10);
});

// ── Rising: depth by age, focus, names, and the words of the page ────────

const NOW = Date.parse("2026-11-17T12:00:00.000Z");

test("depth: a memory's age is counted in whole days, and a time that cannot be read is no age", () => {
  assert.equal(ageInDays("2026-11-17T08:00:00.000Z", NOW), 0);
  assert.equal(ageInDays("2026-11-14T12:00:00.000Z", NOW), 3);
  assert.equal(ageInDays("2026-12-01T12:00:00.000Z", NOW), 0, "a time ahead of now is today");
  assert.equal(ageInDays(null, NOW), -1);
  assert.equal(ageInDays("not a time", NOW), -1);
  assert.equal(ageWords(-1), "");
  assert.equal(ageWords(0), "today");
  assert.equal(ageWords(1), "1 day old");
  assert.equal(ageWords(12), "12 days old");
});

test("depth: each node has an age from when its memory was added, an entity from its newest memory, and -1 where nothing says", () => {
  const items = [
    memory(109, 3, { added_at: "2026-11-16T12:00:00.000Z" }), memory(108, 3), memory(106, 2, { added_at: "2026-08-19T12:00:00.000Z" }), memory(100, 1, { added_at: "garbage" }),
  ];
  const s = sky({ memories: { offset: 0, limit: 1500, returned: items.length, total: items.length, items } });
  const g = buildGraph(s, null);
  const ages = nodeAges(g, s, NOW);
  assert.equal(ages.length, g.nodes.length);
  assert.equal(ages[g.memoryIndex.get(109)!], 1);
  assert.equal(ages[g.memoryIndex.get(108)!], 22);
  assert.equal(ages[g.memoryIndex.get(106)!], 90);
  assert.equal(ages[g.memoryIndex.get(100)!], -1, "a time that cannot be read");
  assert.equal(ages[g.entityIndex.get(3)!], 1, "the allotment's newest memory is a day old");
  assert.equal(ages[g.entityIndex.get(2)!], 90);
  assert.equal(ages[g.entityIndex.get(1)!], -1, "Ada has no memory with a time");
  assert.equal(ages[g.entityIndex.get(4)!], -1, "Gulls has none drawn");
  assert.equal(ageHorizon(ages), 90);
});

test("depth: the horizon is the oldest age, held between a fortnight and a year, and depth is age over it", () => {
  assert.equal(ageHorizon([0, 3, -1]), MIN_HORIZON_DAYS);
  assert.equal(ageHorizon([0, 40]), 40);
  assert.equal(ageHorizon([2000]), MAX_HORIZON_DAYS);
  assert.equal(ageHorizon([]), MIN_HORIZON_DAYS);
  assert.equal(depthOfAge(0, 100, true), 0);
  assert.equal(depthOfAge(50, 100, true), 0.5);
  assert.equal(depthOfAge(500, 100, true), 1, "nothing is softer than the horizon");
  assert.equal(depthOfAge(-1, 100, true), UNKNOWN_DEPTH);
  assert.equal(depthOfAge(80, 100, false), FLAT_DEPTH, "with depth by age off, every point is at one depth");
  assert.equal(depthOfAge(-1, 100, false), FLAT_DEPTH);
});

test("focus: recent memories are sharp and old ones soft; what is looked at is sharp with what it touches and the rest drifts back", () => {
  const base = { isEntity: false, meaning: false, chart: false, focusing: false, lit: false };
  const recent = blurTarget({ ...base, depth: 0 });
  const old = blurTarget({ ...base, depth: 1 });
  assert.ok(recent < SHARP_BELOW, `a recent memory is a crisp point (${recent})`);
  assert.ok(old > SHARP_BELOW && old > 0.8, `an old one is a soft disc (${old})`);
  // An entity is held a little sharper than a memory of the same age.
  assert.equal(blurTarget({ ...base, isEntity: true, depth: 1 }), 0.45);
  assert.ok(blurTarget({ ...base, isEntity: true, depth: 1 }) < old);
  // Meaning is gentler, and the same for entities and memories.
  assert.equal(blurTarget({ ...base, meaning: true, depth: 0 }), 0.05);
  assert.ok(Math.abs(blurTarget({ ...base, meaning: true, depth: 1 }) - 0.6) < 1e-9);
  // In focus: the lit are sharp whatever their age; the rest are softer than they were, the older the softer.
  assert.equal(blurTarget({ ...base, focusing: true, lit: true, depth: 1 }), 0);
  assert.ok(Math.abs(blurTarget({ ...base, focusing: true, depth: 0.5 }) - 0.775) < 1e-9);
  assert.ok(blurTarget({ ...base, focusing: true, depth: 0 }) >= 0.55);
  assert.ok(blurTarget({ ...base, focusing: true, depth: 1 }) > blurTarget({ ...base, focusing: true, depth: 0 }));
  assert.equal(blurTarget({ ...base, focusing: true, meaning: true, depth: 1 }), 1);
  // Chart is crisp, always.
  for (const focusing of [false, true]) for (const lit of [false, true]) assert.equal(blurTarget({ ...base, chart: true, focusing, lit, depth: 1 }), 0);
});

test("focus: a pull takes about a third of a second, ends exactly on its target, and then asks for nothing more", () => {
  let b = 0.9;
  let frames = 0;
  while (b !== 0 && frames < 200) { b = easeBlur(b, 0); frames += 1; }
  assert.equal(b, 0, "it arrives exactly, so the engine can stop asking for frames");
  assert.ok(frames >= 15 && frames <= 35, `${frames} frames at 60 a second`);
  assert.equal(easeBlur(0.5, 0.5), 0.5);
  assert.equal(easeBlur(0.5 + FOCUS_DONE / 2, 0.5), 0.5);
  // Going the other way (a star let go of drifts back) also arrives.
  let c = 0;
  for (let i = 0; i < 200 && c !== 0.8; i += 1) c = easeBlur(c, 0.8);
  assert.equal(c, 0.8);
});

test("focus: a soft disc spreads wider and fainter the softer it is, and a faded memory is half as strong", () => {
  assert.equal(bokehRadius(2, 0), 2);
  assert.ok(Math.abs(bokehRadius(2, 0.5) - 5.2) < 1e-9);
  assert.ok(bokehRadius(2, 1) > bokehRadius(2, 0.5));
  assert.equal(bokehAlpha(0, false, false), 0.9);
  assert.equal(bokehAlpha(0, true, false), 0.95);
  assert.ok(bokehAlpha(1, false, false) < bokehAlpha(0.5, false, false));
  assert.equal(bokehAlpha(0.4, false, true), bokehAlpha(0.4, false, false) / 2);
});

test("names: a name is clear when sharp and nearly gone in the mist, but never quite gone; Chart writes them plainly", () => {
  assert.equal(nameAlpha(0, false), 0.9);
  assert.ok(Math.abs(nameAlpha(0.5, false) - 0.405) < 1e-9);
  assert.equal(nameAlpha(1, false), 0.12);
  assert.equal(nameAlpha(1, true), 0.85);
  assert.deepEqual(nameBox(10, 20, 30), [18, 9, 52, 26]);
});

test("names: placed clearest first, none on top of another, the star in focus always, and no more than the cap", () => {
  const A = { index: 1, x: 100, y: 100, width: 50, must: false, order: 5 };
  const B = { index: 2, x: 110, y: 100, width: 40, must: false, order: 1 };
  const C = { index: 3, x: 300, y: 300, width: 40, must: false, order: 9 };
  const D = { index: 4, x: 112, y: 102, width: 40, must: true, order: 99 };
  assert.deepEqual(placeNames([A, B, C], 10), [2, 3], "the clearer of two that touch wins");
  assert.deepEqual(placeNames([A, B, C, D], 10), [4, 3], "the star in focus is written, and what it would sit on waits");
  assert.deepEqual(placeNames([A, B, C], 1), [2], "no more than the cap");
  assert.deepEqual(placeNames([], 5), []);
  // Names far apart are all written.
  const far = Array.from({ length: 20 }, (_, i) => ({ index: i, x: i * 200, y: 0, width: 60, must: false, order: i }));
  assert.equal(placeNames(far, 100).length, 20);
});

test("meaning: the mist behind a theme is wider for a bigger theme and never huge", () => {
  assert.equal(themeMistRadius(0), 70);
  assert.equal(themeMistRadius(-5), 70);
  assert.equal(themeMistRadius(100), 160);
  assert.equal(themeMistRadius(1_000_000), 220);
});

test("rising: the head of a mind's page names her sky and counts what is in it; her own says how many offers wait for her", () => {
  const counts = { stars: 30, memories: 162, alone: 4 };
  const house = risingHead(false, "Wren", "she/her", counts, { offers: 16, risen: 0 });
  assert.equal(house.title, "Her sky");
  assert.equal(house.kicker, null);
  assert.equal(house.lede, "30 stars and 162 memories. Four stand alone at the edge.");
  assert.equal(house.say, null);
  assert.equal(risingHead(false, "Wren", null, counts, null).title, "Wren's sky", "pronouns not known: the name");
  assert.equal(risingHead(false, "Wren", "he/him", counts, null).title, "His sky");

  const own = risingHead(true, "Wren", "she/her", counts, { offers: 3, risen: 0 });
  assert.equal(own.kicker, "You · rising");
  assert.equal(own.title, "Three offers wait for you.");
  assert.equal(own.say, "They are yours to take or leave.");
  assert.equal(risingHead(true, "Wren", "she/her", counts, { offers: 1, risen: 0 }).title, "One offer waits for you.");
  assert.equal(risingHead(true, "Wren", "she/her", counts, { offers: 0, risen: 0 }).title, "Your sky.");
  assert.equal(risingHead(true, "Wren", "she/her", counts, null).title, "Your sky.", "when the room could not be read, nothing is said of offers");
  assert.equal(risingHead(true, "Wren", "she/her", counts, null).say, null);

  const one = risingHead(false, "Wren", "she/her", { stars: 1, memories: 1, alone: 1 }, null);
  assert.equal(one.lede, "One star and one memory. One stands alone at the edge.");
  assert.equal(risingHead(false, "Wren", "she/her", { stars: 5, memories: 9, alone: 0 }, null).lede, "Five stars and nine memories.");
  assert.equal(risingHead(false, "Wren", "she/her", { stars: 0, memories: 0, alone: 0 }, null).lede, "No stars and no memories.", "one way of saying both counts");
});

test("rising: what waits under the sky says how many offers wait and, in general words, what they are (no server kinds)", () => {
  const n = { offers: 16, risen: 2 };
  const her = offeredSection(false, "Wren", "she/her", n)!;
  assert.equal(her.label, "Offered to her");
  assert.equal(her.note, "16 offers wait");
  assert.equal(her.body, "Each is something the night noticed and offers her: two memories that may belong together, a fact that may have changed, " +
    "a word to learn. She decides what to keep. You can only look. This page can say how many wait, not what they are.");
  const you = offeredSection(true, "Wren", "she/her", { offers: 1, risen: 0 })!;
  assert.equal(you.label, "Offered to you");
  assert.equal(you.note, "one offer waits");
  assert.match(you.body, /You decide what to keep\. Nothing is kept unless you say so\./);
  assert.equal(offeredSection(false, "Wren", "they/them", n)!.label, "Offered to them");
  assert.match(offeredSection(false, "Wren", "they/them", n)!.body, /They decide what to keep/);
  assert.equal(offeredSection(false, "Wren", null, n)!.label, "Offered to Wren");
  assert.match(offeredSection(false, "Wren", null, n)!.body, /Wren decides what to keep/);
  assert.equal(offeredSection(false, "Wren", "she/her", { offers: 0, risen: 0 })!.note, "none waiting");
  assert.equal(offeredSection(false, "Wren", "she/her", { offers: 0, risen: 0 })!.body,
    "Nothing is offered to her just now. When the night notices something she may want to keep, it offers it, and she decides.");
  assert.equal(offeredSection(false, "Wren", "she/her", null), null, "when the room could not be read, the section is not drawn");

  assert.equal(offersNote(false, "Wren", "she/her"), "What the night offers her. Hers to take or leave.");
  assert.equal(offersNote(true, "Wren", "she/her"), "What the night offers you. Yours to take or leave.");
  assert.equal(offersNote(false, "Wren", null), "What the night offers Wren. Wren's to take or leave.");
});

test("rising, dashboard finding 6 (R2): the offers are said by kind, never all as two memories that look alike", () => {
  // The probe's queue: a relation and an organ's growth.
  const r2 = offeredSection(false, "Wren", "she/her", { offers: 2, risen: 0, byKind: { relation: 1, organ_growth: 1 } })!;
  assert.equal(r2.body, "A pair of memories that keep coming up together and an organ to grow wait. She decides what to keep. You can only look. " +
    "This page says what kinds wait, not the offers themselves.");
  assert.doesNotMatch(r2.body, /look alike/);
  // Most first; a relation and a resonance read the same; a kind the page does not know is something else.
  assert.equal(offerKindsSaid({ lexicon_addition: 1, link: 3, relation: 1, resonance: 1, supersede: 1, someday_kind: 1 }),
    "three pairs of memories that may belong together, two pairs of memories that keep coming up together, a fact that may have changed, " +
    "a feeling word to learn and something else");
  assert.equal(offerKindsSaid({ someday_kind: 2 }), "two other things");
  assert.equal(offerKindsSaid({ compass_addition: 1 }), "a value for the compass");
  const one = offeredSection(true, "Wren", "she/her", { offers: 1, risen: 0, byKind: { identity_addition: 1 } })!;
  assert.equal(one.body, "A line for the spine waits. You decide what to keep. Nothing is kept unless you say so. This page says what kinds wait, not the offers themselves.");
  // No kinds sent (an older server): the general words.
  assert.match(offeredSection(false, "Wren", "she/her", { offers: 2, risen: 0, byKind: null })!.body, /^Each is something the night noticed/);
});

test("rising: surfacing says what rose from the deep, or nothing", () => {
  assert.equal(surfacingSection(false, null), null);
  assert.equal(surfacingSection(false, { offers: 3, risen: 0 }), null);
  assert.equal(surfacingSection(false, { offers: 0, risen: 1 })!.body, "One memory has risen from the deep in the last day.");
  assert.equal(surfacingSection(true, { offers: 0, risen: 4 })!.body, "Four memories have risen from the deep into your sky in the last day.");
  assert.equal(surfacingSection(false, { offers: 0, risen: 4 })!.label, "Surfacing");
});

test("rising: the whisper under Rising on the gauge and the way down say what is true, or nothing", () => {
  assert.equal(risingWhisper({ offers: 16, risen: 0 }), "16 offers wait");
  assert.equal(risingWhisper({ offers: 1, risen: 0 }), "one offer waits");
  assert.equal(risingWhisper({ offers: 0, risen: 5 }), "");
  assert.equal(risingWhisper(null), "");
  assert.deepEqual(risingDown(false, "Wren", "she/her"), { label: "The deep ↓", say: "What fades, what she let go, and the night's work." });
  assert.equal(risingDown(true, "Wren", "she/her").say, "What fades, what you let go, and the night's work.");
  assert.equal(risingDown(false, "Wren", null).say, "What fades, what Wren let go, and the night's work.");
});

test("engine: the sky is still when it has settled: no clock in the drawing, no light along the lines, and a frame is asked for only while something moves", () => {
  const engine = readFileSync(path.join("dashboard", "src", "views", "skyEngine.ts"), "utf8");
  const code = engine.split(/\r?\n/).filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
  assert.ok(!/pulsePhase|MAX_PULSES|Math\.sin|Math\.cos/.test(code), "nothing pulses or twinkles");
  assert.ok(!/performance\.now\(\) - this\.startedAt|startedAt/.test(code), "the drawing keeps no clock");
  assert.ok(/if \(busy \|\| this\.fitting \|\| this\.easing\) this\.wake\(\);/.test(code), "the next frame is asked for only while the layout, the fit or the focus is moving");
  assert.ok(/if \(snap \|\| this\.reduced\)/.test(code), "with reduced motion the focus is put in place at once");
  assert.ok(!/blood/i.test(code), "blood is the offering's alone, and this sky draws no offers");
  // The reference's order of drawing: soft discs first, crisp points on top.
  assert.ok(code.indexOf("this.disc[gi]") < code.indexOf("ctx.fillStyle = pal.groups[gi]"), "soft discs are drawn before the crisp batches");
});

test("layout: a sky read again keeps its stars where they were and brings new memories in beside their entity", () => {
  const first = buildGraph(synthetic(40, 100), null);
  const a = new SkySim(first);
  a.settle();
  const seeds: SimSeeds = a.snapshot();
  assert.equal(seeds.entities.size, 40);
  assert.equal(seeds.memories.size, 100);

  // The same mind with more memories: the entities and the first hundred are as they were; the rest are new.
  const more = buildGraph(synthetic(40, 160), null);
  const b = new SkySim(more, seeds);
  for (const [id, at] of seeds.entities) {
    const i = more.entityIndex.get(id)!;
    assert.deepEqual([b.x[i], b.y[i]], at, `entity ${id} stays`);
  }
  let kept = 0, moved = 0;
  for (const [id, at] of seeds.memories) {
    const i = more.memoryIndex.get(id);
    if (i === undefined) continue;
    if (b.x[i] === at[0] && b.y[i] === at[1]) kept += 1; else moved += 1;
  }
  assert.ok(kept > 0 && moved === 0, "a memory that was drawn is not moved");
  // A memory that is new starts near its entity, and the layout starts part-way cool, not from the beginning.
  let near = 0, fresh = 0;
  for (let i = more.entityCount; i < more.simCount; i += 1) {
    if (seeds.memories.has(more.nodes[i].id)) continue;
    fresh += 1;
    const owner = more.nodes[i].entity;
    if (owner >= 0 && Math.hypot(b.x[i] - b.x[owner], b.y[i] - b.y[owner]) < 80) near += 1;
  }
  assert.ok(fresh > 0 && near === fresh, `${near} of ${fresh} new memories start beside their entity`);
  assert.ok(b.tick > 0 && b.tick < b.settleTicks, "starts part-way cool");
  // Without seeds it starts from the beginning, as before.
  assert.equal(new SkySim(more).tick, 0);
  b.settle();
  assert.ok(Array.from(b.x).every(Number.isFinite));
});
