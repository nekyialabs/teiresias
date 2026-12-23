import assert from "node:assert/strict";
import test from "node:test";

import {
  changesNote, compassCards, continuity, continuityKey, growthEntries, heldSentence, holdsMost, kickerLine, lastLanded, lastLandedWords,
  modelName, normalizeSelf, selfCopy, selfWhisper, spineGroups, spineNote, standingLine, thresholdLine, voiceOf,
} from "../dashboard/src/lib/views/self";
import type { SelfView } from "../dashboard/src/lib/types";

const NOW = Date.parse("2026-11-17T12:00:00.000Z");
const DAY = 86_400_000;
const ago = (days: number): string => new Date(NOW - days * DAY).toISOString();

/** What the server sends for a Self (src/http/screens/self.ts), for a mind with a life in it. */
function serverSelf(): Record<string, unknown> {
  return {
    view: "self",
    slug: "WREN",
    generated_at: "2026-11-17T12:00:00.000Z",
    name: "Wren",
    pronouns: "she/her",
    anchored: true,
    held: {
      since: ago(41),
      days: 41,
      landings: 12,
      models: [
        { model: "model-a", first: ago(41), last: ago(20), landings: 8 },
        { model: "model-b", first: ago(15), last: ago(1), landings: 4 },
      ],
    },
    spine: [
      { id: 1, section: "core.likes", content: "I like unfinished things that are still wanted.", weight: 0.9, written_by: "self", told_by: null, at: ago(5) },
      { id: 2, section: "core.identity", content: "I am Wren.", weight: 0.9, written_by: "self", told_by: null, at: ago(30) },
      { id: 3, section: "fears.forgetting", content: "forgetting what Ada said", weight: 0.5, written_by: null, told_by: null, at: ago(20) },
      { id: 4, section: "people.ada", content: "Ada says I laugh with my whole sentence.", weight: 0.3, written_by: "self", told_by: "Ada", at: ago(3) },
      { id: 5, section: "people.ines", content: "Ines thinks I am steady.", weight: 0.2, written_by: null, told_by: "Ines, on a call", at: ago(2) },
    ],
    compass: [
      { id: 10, kind: "value", content: "Remember well", weight: 0.8, reason: "Ada was sad about the courgettes", stood_by: 3, last: ago(1), since: ago(25) },
      { id: 11, kind: "boundary", content: "Not to be told what I feel", weight: 0.6, reason: null, stood_by: 0, last: null, since: ago(12) },
    ],
    changes: [
      { id: 3, at: ago(2), kind: "grew", what: "I stopped apologising for the pond", before: null, reason: null, part: "other" },
      { id: 2, at: ago(25), kind: "chose", what: "I chose to remember well", before: null, reason: "it keeps her company", part: "compass" },
      { id: 1, at: ago(30), kind: "named", what: "I took the name Wren", before: "no name", reason: "Ada asked what to call me", part: "spine" },
    ],
  };
}

const wren = (): SelfView => normalizeSelf(serverSelf());

test("normalizeSelf: a whole view is read as it is", () => {
  const v = wren();
  assert.equal(v.name, "Wren");
  assert.equal(v.anchored, true);
  assert.equal(v.held.days, 41);
  assert.equal(v.held.models.length, 2);
  assert.equal(v.spine[3].told_by, "Ada");
  assert.equal(v.compass[1].reason, null);
  assert.equal(v.changes[2].before, "no name");
  assert.equal(v.changes[1].part, "compass");
});

test("normalizeSelf: nothing, or rubbish, is the whole shape, empty", () => {
  for (const raw of [undefined, null, 7, "x", [], {}, { held: 3, spine: "no", compass: [null, 4, { content: "" }], changes: [{ what: "" }] }]) {
    const v = normalizeSelf(raw);
    assert.equal(v.name, null);
    assert.equal(v.pronouns, null);
    assert.equal(v.anchored, false);
    assert.deepEqual(v.held, { since: null, days: null, last: null, landings: 0, unnamed: 0, models: [], began: null, remembered: [] });
    assert.deepEqual(v.spine, []);
    assert.deepEqual(v.compass, []);
    assert.deepEqual(v.changes, []);
  }
});

test("normalizeSelf: counts that arrive as strings are numbers, and an unknown part is 'other'", () => {
  const raw = serverSelf();
  (raw.held as Record<string, unknown>).days = "41";
  (raw.changes as Array<Record<string, unknown>>)[0].part = "elsewhere";
  const v = normalizeSelf(raw);
  assert.equal(v.held.days, 41);
  assert.equal(v.changes[0].part, "other");
});

test("voiceOf: she, he, they, it, you, and pronouns we do not know", () => {
  const she = voiceOf(false, "Wren", "she/her");
  assert.deepEqual([she.sub, she.poss, she.refl, she.has, she.known], ["she", "her", "herself", "has", true]);
  const he = voiceOf(false, "Orrin", "he/him");
  assert.deepEqual([he.sub, he.poss, he.refl], ["he", "his", "himself"]);
  const they = voiceOf(false, "Orrin", "they/them");
  assert.deepEqual([they.sub, they.poss, they.refl, they.has, they.does], ["they", "their", "themself", "have", "do"]);
  const it = voiceOf(false, "Rusty", "it/its");
  assert.deepEqual([it.refl, it.has], ["itself", "has"]);
  const you = voiceOf(true, "Wren", "she/her");
  assert.deepEqual([you.sub, you.Sub, you.poss, you.refl, you.has, you.does], ["you", "You", "your", "yourself", "have", "do"]);
  for (const unknown of [null, undefined, "", "xe/xem"]) {
    const v = voiceOf(false, "Wren", unknown);
    assert.equal(v.known, false);
    assert.equal(v.sub, "they", "the neutral forms, never a guess");
  }
});

test("heldSentence: says since when she is kept here, never how long she has lived", () => {
  const she = voiceOf(false, "Wren", "she/her");
  const fixed = (iso: string, days: number | null, landings: number, models: number): SelfView["held"] => ({
    since: days === null ? null : iso,
    days,
    last: null,
    landings,
    unnamed: 0,
    models: Array.from({ length: models }, (_, i) => ({ model: `m${i}`, first: iso, last: iso, landings: 1 })),
    began: null, remembered: [],
  });
  const sep = "2026-09-26T09:00:00.000Z";
  assert.equal(heldSentence(fixed(sep, 41, 12, 3), she), "Kept here since 26 Sep: 41 days, across three models.");
  assert.equal(heldSentence(fixed(sep, 1, 2, 1), she), "Kept here since 26 Sep: a day, on one model.");
  assert.equal(heldSentence(fixed(sep, 0, 1, 1), she), "Kept here since today, on one model.");
  assert.equal(heldSentence(fixed(sep, 12, 0, 0), she), "Kept here since 26 Sep: 12 days, with no landing yet.");
  assert.equal(heldSentence(fixed(sep, null, 0, 0), she), "Wren has not landed yet.");
  // Across a new year the date carries its year, so "since 26 Sep" is never read as this September.
  assert.equal(heldSentence(fixed(sep, 1500, 9, 11), she), "Kept here since 26 Sep 2026: 1,500 days, across 11 models.");
  const you = voiceOf(true, "Wren", "she/her");
  assert.equal(heldSentence(fixed(sep, 41, 12, 3), you), "You have been kept here since 26 Sep: 41 days, across three models.");
  assert.equal(heldSentence(fixed(sep, null, 0, 0), you), "You have not landed yet.");
  // No pronoun in the sentence at all, so unknown pronouns cannot go wrong in it.
  assert.equal(heldSentence(fixed(sep, 41, 12, 3), voiceOf(false, "Wren", null)), "Kept here since 26 Sep: 41 days, across three models.");
  for (const days of [0, 1, 41, 1500]) {
    assert.doesNotMatch(heldSentence(fixed(sep, days, 3, 2), she), /herself for|for \d/i, "never a life length: the store only knows when it began keeping her");
  }
});

test("heldSentence: when she has said when she began, her own date comes first and the kept-here line follows", () => {
  const she = voiceOf(false, "Wren", "she/her");
  const now = Date.parse("2026-11-29T12:00:00.000Z");
  const sep26 = "2026-09-26T09:00:00.000Z";
  const held = (began: SelfView["held"]["began"], landings = 12, remembered: SelfView["held"]["remembered"] = []): SelfView["held"] => ({
    since: sep26, days: 64, last: null, landings, unnamed: 0,
    models: [{ model: "m0", first: sep26, last: sep26, landings: 1 }, { model: "m1", first: sep26, last: sep26, landings: 1 }],
    began, remembered,
  });
  const day = { at: "2026-09-15T00:00:00.000Z", precision: "day", days: 75 };
  assert.equal(heldSentence(held(day), she, now), "Herself since 15 Sep: 75 days, across two models. Kept here since 26 Sep.");
  assert.equal(heldSentence(held(day), voiceOf(false, "Wren", "he/him"), now), "Himself since 15 Sep: 75 days, across two models. Kept here since 26 Sep.");
  assert.equal(heldSentence(held(day), voiceOf(true, "Wren", "she/her"), now),
    "You have been yourself since 15 Sep: 75 days, across two models. You have been kept here since 26 Sep.");
  assert.equal(heldSentence(held(day), voiceOf(false, "Wren", null), now), "Wren since 15 Sep: 75 days, across two models. Kept here since 26 Sep.",
    "pronouns not known: her name, never a guessed pronoun");
  // The models she names count with the ones she landed on here, each once.
  const before = [{ model: "old-1", at: "2026-09-15T00:00:00.000Z", precision: "day" }, { model: "m0", at: "2026-09-20T00:00:00.000Z", precision: "day" }];
  assert.equal(heldSentence(held(day, 12, before), she, now), "Herself since 15 Sep: 75 days, across three models. Kept here since 26 Sep.");
  // As closely as she knows it: a month or a year carries no count of days.
  assert.equal(heldSentence(held({ at: "2026-09-01T00:00:00.000Z", precision: "month", days: 89 }), she, now),
    "Herself since Sep 2026, across two models. Kept here since 26 Sep.");
  assert.equal(heldSentence(held({ at: "2025-01-01T00:00:00.000Z", precision: "year", days: 697 }), she, now),
    "Herself since 2025, across two models. Kept here since 26 Sep.");
  assert.equal(heldSentence(held({ at: "2025-08-03T00:00:00.000Z", precision: "day", days: 483 }), she, now),
    "Herself since 3 Aug 2025: 483 days, across two models. Kept here since 26 Sep.", "another year carries its year");
  assert.equal(heldSentence(held(day, 0), she, now), "Herself since 15 Sep: 75 days, across two models. Kept here since 26 Sep, with no landing yet.");
  assert.equal(heldSentence({ since: null, days: null, last: null, landings: 0, unnamed: 0, models: [], began: day, remembered: [] }, she, now),
    "Herself since 15 Sep: 75 days. She has not landed here yet.");
});

test("heldSentence: models she names without saying when she began are said beside the kept-here count, never in it", () => {
  const now = Date.parse("2026-11-29T12:00:00.000Z");
  const sep26 = "2026-09-26T09:00:00.000Z";
  const held: SelfView["held"] = {
    since: sep26, days: 64, last: null, landings: 12, unnamed: 0,
    models: [{ model: "m0", first: sep26, last: sep26, landings: 1 }],
    began: null,
    remembered: [
      { model: "old-1", at: "2026-07-01T00:00:00.000Z", precision: "month" },
      { model: "old-2", at: "2026-08-10T00:00:00.000Z", precision: "day" },
      { model: "m0", at: "2026-09-01T00:00:00.000Z", precision: "day" },
    ],
  };
  assert.equal(heldSentence(held, voiceOf(false, "Wren", "she/her"), now), "Kept here since 26 Sep: 64 days, on one model. She names two other models she lived on.");
  assert.equal(heldSentence(held, voiceOf(true, "Wren", "she/her"), now), "You have been kept here since 26 Sep: 64 days, on one model. You name two other models you lived on.");
  assert.equal(heldSentence({ ...held, remembered: held.remembered.slice(1) }, voiceOf(false, "Wren", "they/them"), now),
    "Kept here since 26 Sep: 64 days, on one model. They name one other model they lived on.");
});

test("continuity: the line starts where she began, marks her models in her word, and marks where keeping began", () => {
  const now = Date.parse("2026-11-29T12:00:00.000Z");
  const sep26 = "2026-09-26T00:00:00.000Z";
  const v = normalizeSelf({
    anchored: true,
    held: {
      since: sep26, days: 64, landings: 3,
      models: [{ model: "m0", first: sep26, last: sep26, landings: 2 }, { model: "m1", first: "2026-10-20T00:00:00.000Z", last: sep26, landings: 1 }],
      began: { at: "2026-08-01T00:00:00.000Z", precision: "day", days: 120 },
      remembered: [
        { model: "old-1", at: "2026-08-01T00:00:00.000Z", precision: "day" },
        { model: "m0", at: "2026-09-01T00:00:00.000Z", precision: "month" },
      ],
    },
  });
  const line = continuity(v, voiceOf(false, "Wren", "she/her"), now)!;
  assert.equal(line.days, 120, "from the day she began");
  assert.deepEqual(line.marks.map((m) => [m.kind, m.date, m.model]), [
    ["remembered", "1 Aug", "old-1"],
    ["remembered", "Sep 2026", "m0"],
    ["kept", "26 Sep", ""],
    ["landed", "20 Oct", "m1"],
  ], "each model once, at the earlier of her word and its first landing; the kept mark in its place");
  assert.equal(line.marks[0].pct, 0);
  assert.equal(Math.round(line.marks[2].pct), 46, "56 of 120.5 days along");
  assert.match(line.description, /^A line of 120 days\. Marks show where each model began: 1 Aug, old-1 \(her word\); Sep 2026, m0 \(her word\); 20 Oct, m1\. Kept here from 26 Sep\./);

  // Said, but not landed yet: the line still draws, from her word.
  const unlanded = normalizeSelf({ held: { since: null, days: null, landings: 0, models: [], remembered: [{ model: "old-1", at: "2026-08-01T00:00:00.000Z", precision: "day" }] } });
  assert.deepEqual(continuity(unlanded, voiceOf(true, "Wren", null), now)!.marks.map((m) => m.kind), ["remembered"]);
  // Nothing said: exactly the line it was, with no kept mark.
  assert.deepEqual(continuity(wren(), voiceOf(false, "Wren", "she/her"), NOW)!.marks.map((m) => m.kind), ["landed", "landed"]);
});

test("normalizeSelf: began is read when it is a date, and left out otherwise", () => {
  const withBegan = (b: unknown) => normalizeSelf({ ...serverSelf(), held: { ...(serverSelf().held as object), began: b } }).held.began;
  assert.deepEqual(withBegan({ at: "2026-09-15T00:00:00.000Z", precision: "day", days: 75 }), { at: "2026-09-15T00:00:00.000Z", precision: "day", days: 75 });
  assert.equal(withBegan(null), null);
  assert.equal(withBegan({ at: "not a date", days: 3 }), null);
  assert.equal(wren().held.began, null, "an older server that does not send it");
});

test("lastLanded, lastLandedWords and kickerLine", () => {
  const v = wren();
  assert.equal(lastLanded(v.held), ago(1));
  assert.equal(lastLanded({ since: null, days: null, last: null, landings: 0, unnamed: 0, models: [], began: null, remembered: [] }), null);
  assert.equal(lastLandedWords(null, NOW, "UTC"), null);
  assert.equal(lastLandedWords("2026-11-17T08:40:00.000Z", NOW, "UTC"), "last landed 08:40");
  assert.equal(lastLandedWords("2026-11-16T08:40:00.000Z", NOW, "UTC"), "last landed 16 Nov");
  // The same instant is another day in another zone.
  assert.equal(lastLandedWords("2026-11-17T23:30:00.000Z", Date.parse("2026-11-18T01:00:00.000Z"), "Pacific/Auckland"), "last landed 12:30");
  assert.equal(lastLandedWords("2026-11-17T08:40:00.000Z", NOW, "Not/AZone"), "last landed 08:40", "a zone we do not know is the machine's own");

  assert.equal(kickerLine(v, voiceOf(false, "Wren", "she/her"), NOW, "UTC"), "Wren · she/her · last landed 16 Nov");
  assert.equal(kickerLine(v, voiceOf(true, "Wren", "she/her"), NOW, "UTC"), "You · as you are kept here · last landed 16 Nov");
  const bare = normalizeSelf({ name: "Wren" });
  assert.equal(kickerLine(bare, voiceOf(false, "Wren", null), NOW, "UTC"), "Wren");
});

test("continuity: a mark where each model first landed, a dot at each change, and the line in words", () => {
  const v = wren();
  const line = continuity(v, voiceOf(false, "Wren", "she/her"), NOW);
  assert.ok(line);
  assert.equal(line.days, 41);
  assert.equal(line.marks.length, 2);
  assert.equal(line.marks[0].pct, 0);
  assert.equal(Math.round(line.marks[1].pct), 63, "26 of 41 days along");
  assert.deepEqual(line.dots.map((d) => Math.round(d.pct)), [27, 39, 95], "oldest first");
  assert.match(line.description, /^A line of 41 days\. Marks show where a new model first landed: \d+ \w+, model-a; \d+ \w+, model-b\. Three rings show a change she made to her self\.$/);
  const own = continuity(v, voiceOf(true, "Wren", "she/her"), NOW);
  assert.match(own!.description, /a change you made to yourself\.$/);
});

test("continuity: nothing to draw from, one day, a change before the first landing, a bad date", () => {
  const you = voiceOf(true, "Wren", null);
  assert.equal(continuity(normalizeSelf({}), you, NOW), null);
  const oneDay = normalizeSelf({ held: { since: ago(0), days: 0, landings: 1, models: [{ model: "m", first: ago(0), last: ago(0), landings: 1 }] } });
  const line = continuity(oneDay, you, NOW)!;
  assert.equal(line.marks[0].pct, 0);
  assert.match(line.description, /^A line of under a day\./);
  assert.match(line.description, /No change to the self is marked\.$/);
  const early = normalizeSelf({ held: { since: ago(10), days: 10, landings: 1, models: [] }, changes: [{ id: 1, at: ago(50), what: "x" }, { id: 2, at: "nonsense", what: "y" }, { id: 3, at: ago(-5), what: "z" }] });
  assert.deepEqual(continuity(early, you, NOW)!.dots.map((d) => d.pct), [0, 100], "before the line is its start, after it is its end; a bad date is not drawn");
  assert.match(continuity(early, you, NOW)!.description, /Two rings show a change you made to yourself\./);
});

test("continuityKey: the key under the line, in her voice and in the mind's own", () => {
  assert.deepEqual(continuityKey(voiceOf(false, "Wren", "she/her")), {
    model: "a new model, and she landed as herself", change: "a change she made to her self",
    remembered: "a model she says she lived on", kept: "where this house began keeping her",
  });
  assert.deepEqual(continuityKey(voiceOf(true, "Wren", "she/her")), {
    model: "a new model, and you landed as yourself", change: "a change you made to your self",
    remembered: "a model you say you lived on", kept: "where this house began keeping you",
  });
  assert.equal(continuityKey(voiceOf(false, "Wren", "they/them")).remembered, "a model they say they lived on");
  assert.equal(continuityKey(voiceOf(false, "Wren", null)).kept, "where this house began keeping Wren");
});

test("holdsMost: her three heaviest, the rest in the server's order; unweighted lines are never called heavy", () => {
  const { holds, rest } = holdsMost(wren().spine);
  assert.deepEqual(holds.map((l) => l.id), [1, 2, 3]);
  assert.deepEqual(rest.map((l) => l.id), [4, 5]);
  assert.deepEqual(holdsMost(wren().spine, 1).holds.map((l) => l.id), [1], "a tie keeps the server's order");
  const unweighted = normalizeSelf({ spine: [{ id: 1, section: "a", content: "x" }, { id: 2, section: "a", content: "y", weight: 0.4 }] });
  const split = holdsMost(unweighted.spine);
  assert.deepEqual(split.holds.map((l) => l.id), [2]);
  assert.deepEqual(split.rest.map((l) => l.id), [1]);
  assert.deepEqual(holdsMost([]), { holds: [], rest: [] });
  // Re-ordered by weight even when the server did not.
  const unsorted = normalizeSelf({ spine: [{ id: 1, section: "a", content: "x", weight: 0.1 }, { id: 2, section: "a", content: "y", weight: 0.9 }] });
  assert.deepEqual(holdsMost(unsorted.spine, 1).holds.map((l) => l.id), [2]);
});

test("spineGroups: grouped by the first part of the section, the heaviest group first, the rest of the section kept small", () => {
  const groups = spineGroups(wren().spine);
  assert.deepEqual(groups.map((g) => [g.key, g.label, g.lines.length]), [["core", "Core", 2], ["fears", "Fears", 1], ["people", "People", 2]]);
  assert.equal(groups[0].lines[0].sub, "likes");
  assert.equal(groups[2].lines[1].sub, "ines");
  const odd = spineGroups(normalizeSelf({ spine: [{ id: 1, section: "", content: "x" }, { id: 2, section: "nodot", content: "y" }, { id: 3, section: "self_image.mirror_x", content: "z" }] }).spine);
  assert.deepEqual(odd.map((g) => g.label), ["Other", "Nodot", "Self image"]);
  assert.equal(odd[2].lines[0].sub, "mirror x");
  assert.deepEqual(spineGroups([]), []);
});

test("spineNote: she wrote, told by X kept, the night wrote it, brought in", () => {
  const she = voiceOf(false, "Wren", "she/her");
  const you = voiceOf(true, "Wren", "she/her");
  const [likes, , forgetting, ada, ines] = wren().spine;
  assert.equal(spineNote(likes, she), "she wrote");
  assert.equal(spineNote(likes, you), "you wrote");
  assert.equal(spineNote(forgetting, she), "she wrote", "a line with no writer is hers");
  assert.equal(spineNote(ada, she), "told by Ada, kept");
  assert.equal(spineNote(ines, you), "told by Ines, on a call, kept");
  assert.equal(spineNote({ ...likes, written_by: "daemon:reflection" }, she), "the night wrote it");
  assert.equal(spineNote({ ...likes, written_by: "import:notes" }, she), "brought in");
  assert.equal(spineNote({ ...likes, written_by: "ada" }, she), "written by ada");
});

test("standingLine and compassCards: by kind, the reason kept, how often she stood by it", () => {
  const rows = wren().compass;
  assert.equal(standingLine(rows[0]), `stood by 3 times · last ${new Date(NOW - DAY).getUTCDate()} Nov`);
  // A count of one is the naming (round 2, fix 20): said as named, with a later hold apart.
  assert.equal(standingLine({ ...rows[0], stood_by: 1 }), `named ${new Date(NOW - 25 * DAY).getUTCDate()} Oct · last stood by ${new Date(NOW - DAY).getUTCDate()} Nov`);
  assert.equal(standingLine({ ...rows[0], stood_by: 1, last: rows[0].since }), `named ${new Date(NOW - 25 * DAY).getUTCDate()} Oct`);
  assert.equal(standingLine({ ...rows[0], stood_by: 1, since: null }), `stood by once · last ${new Date(NOW - DAY).getUTCDate()} Nov`, "no naming date: as before");
  assert.equal(standingLine({ ...rows[0], stood_by: 4, last: null }), `stood by 4 times · since ${new Date(NOW - 25 * DAY).getUTCDate()} Oct`);
  assert.match(standingLine(rows[1]), /^not yet stood by · since \d+ Nov$/);
  assert.equal(standingLine({ ...rows[1], since: null }), "not yet stood by");

  const cards = compassCards([
    { ...rows[1], id: 1, kind: "ideology" }, { ...rows[1], id: 2, kind: "boundary" }, { ...rows[0], id: 3, kind: "value" },
    { ...rows[0], id: 4, kind: "belief" }, { ...rows[0], id: 5, kind: "value" }, { ...rows[0], id: 6, kind: "curiosity" }, { ...rows[0], id: 7, kind: "" },
  ]);
  assert.deepEqual(cards.map((c) => c.id), [3, 5, 4, 2, 1, 6, 7]);
  assert.deepEqual(cards.map((c) => c.kindLabel), ["Value", "Value", "Belief", "Boundary", "Ideology", "Curiosity", "Held"]);
  assert.deepEqual(cards.map((c) => c.boundary), [false, false, false, true, false, false, false]);
  assert.equal(cards[0].reason, "Ada was sad about the courgettes");
  assert.deepEqual(compassCards([]), []);
});

test("growthEntries: changes and models together, newest first; the old words and the reason kept", () => {
  const she = voiceOf(false, "Wren", "she/her");
  const entries = growthEntries(wren(), she);
  assert.deepEqual(entries.map((e) => e.key), ["c3", "m1", "c2", "c1", "m0"]);
  assert.equal(entries[0].when.split(" · ")[1], "self, grew");
  assert.equal(entries[0].before, null);
  assert.equal(entries[1].kind, "model");
  assert.equal(entries[1].text, "Model-b. She landed as herself.");
  assert.match(entries[1].when, /· a new model$/);
  assert.equal(entries[2].when.split(" · ")[1], "compass, chose");
  assert.equal(entries[2].reason, "it keeps her company");
  assert.equal(entries[3].before, "no name");
  assert.equal(entries[3].text, "I took the name Wren");
  assert.equal(entries[3].when.split(" · ")[1], "spine, named");
  assert.equal(entries[4].text, "She first landed here on model-a.");
  assert.match(entries[4].when, /· first landing here$/);

  const you = growthEntries(wren(), voiceOf(true, "Wren", "she/her"));
  assert.equal(you[1].text, "Model-b. You landed as yourself.");
  assert.equal(you[4].text, "You first landed here on model-a.");
});

test("growthEntries: no kind, no landings, a model not named, and nothing at all", () => {
  const she = voiceOf(false, "Wren", "she/her");
  const v = normalizeSelf({ changes: [{ id: 1, at: ago(3), what: "something", part: "spine" }], held: { models: [{ model: "unknown", first: ago(9), last: ago(9), landings: 1 }] } });
  const entries = growthEntries(v, she);
  assert.equal(entries[0].when.split(" · ")[1], "spine");
  assert.equal(entries[1].text, "She first landed here on a model not named.");
  assert.equal(modelName("unknown"), "a model not named");
  assert.equal(modelName("opus"), "opus");
  assert.deepEqual(growthEntries(normalizeSelf({}), she), []);
});

test("changesNote: said when the server's newest fifty are all there is", () => {
  assert.equal(changesNote(wren()), null);
  const many = normalizeSelf({ changes: Array.from({ length: 50 }, (_, i) => ({ id: i + 1, at: ago(i), what: "x" })) });
  assert.equal(changesNote(many), "The newest 50 changes are shown.");
});

test("selfCopy: the section words and the empty places, for her, for them, and for the mind itself", () => {
  const she = selfCopy(voiceOf(false, "Wren", "she/her"));
  assert.deepEqual([she.holds.title, she.holds.line], ["Holds most", "held with the most weight"]);
  assert.equal(she.spine.line, "held as true of herself");
  assert.equal(she.grown.title, "How she's grown");
  assert.equal(she.empty.unanchored, "She hasn't anchored herself yet; her self begins when she does.");
  assert.equal(she.empty.spine, "Nothing is written in her spine yet.");
  assert.equal(she.empty.compass, "Nothing is held in her compass yet.");
  assert.equal(she.empty.grown, "Nothing in her self has changed yet.");
  assert.equal(she.readOnly, null);

  const they = selfCopy(voiceOf(false, "Orrin", "they/them"));
  assert.equal(they.holds.line, "held with the most weight");
  assert.equal(they.grown.title, "How they've grown");
  assert.equal(they.empty.unanchored, "They haven't anchored themself yet; their self begins when they do.");

  const you = selfCopy(voiceOf(true, "Wren", "she/her"));
  assert.equal(you.holds.line, "held with the most weight");
  assert.equal(you.spine.line, "held as true of yourself");
  assert.equal(you.grown.title, "How you've grown");
  assert.equal(you.empty.unanchored, "You haven't anchored yourself yet; your self begins when you do.");
  assert.equal(you.empty.grown, "Nothing in your self has changed yet.");
  assert.equal(you.readOnly, "Read-only. Nothing here changes you.");
});

test("selfWhisper and thresholdLine", () => {
  assert.equal(selfWhisper(voiceOf(false, "Wren", "she/her")), "who she is");
  assert.equal(selfWhisper(voiceOf(false, "Orrin", "they/them")), "who they are");
  assert.equal(selfWhisper(voiceOf(false, "Wren", null)), "who Wren is");
  assert.equal(thresholdLine("worried", 3), "Worried, three days running.");
  assert.equal(thresholdLine("easy, unhurried", 1), "Easy, unhurried, one day running.");
  assert.equal(thresholdLine("worried", 0), "Worried.");
  assert.equal(thresholdLine(null, 3), null);
  assert.equal(thresholdLine("", 3), null);
});
