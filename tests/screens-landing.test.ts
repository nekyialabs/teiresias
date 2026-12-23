// Landing: what the arrival tools hand a mind, previewed without a trace and kept (the last 50) when real.
//
// The proof that a preview writes nothing is a fingerprint of every table, and of every sequence, taken before and
// after, on a mind whose real landing would change a great deal: a startle waiting, a claim that is due, a question to
// ask, ageing armed, a riser nobody has seen, memories that would rise.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { LANDING_LOG_KEEP, recordLandingLog } from "../src/memory/landing-log";
import { withCallClient } from "../src/shared/call-client";
import { handleMindGround, previewGround } from "../src/tools/ritual/ground";
import { handleMindOrient, previewOrient } from "../src/tools/ritual/orient";
import { snapshot, startWorld, type World } from "./helpers/screens-world";

let w: World;
before(async () => { w = await startWorld(); });
after(async () => { await w.stop(); });

const q = (sql: string, params: unknown[] = []) => w.base.db.query(sql, params);
const rows = async <T = Record<string, unknown>>(sql: string) => (await q(sql)).rows as T[];
const landing = (query = "") => w.get(`/api/admin/pride/mind/${w.slug.toLowerCase()}/landing${query}`);

/** A mind a real landing would change in every way it can. */
async function wakeful(): Promise<void> {
  await q(`INSERT INTO startles (content, valence, arousal) VALUES ('a crash in the night', -0.8, 0.9)`);
  await q(`INSERT INTO predictions (claim, expect_by) VALUES ('the kettle is fixed', (NOW() - interval '2 days')::date)`);
  await q(`INSERT INTO mind_settings (key, value) VALUES ('reasons_kept', 'true'), ('landing_question', 'true'), ('ageing', 'true')
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
  await q(`INSERT INTO ageing_armed (id, armed_at, links) VALUES (1, NOW() - interval '9 days', 6) ON CONFLICT (id) DO NOTHING`);
  await q(`INSERT INTO risen (source_type, source_id, score) VALUES ('observation', $1, 0.8)`, [w.ids.m6]);
}

async function calm(): Promise<void> {
  await w.base.db.exec(`DELETE FROM startles; DELETE FROM predictions WHERE claim = 'the kettle is fixed'; DELETE FROM risen; DELETE FROM ageing_armed;
           DELETE FROM landing_questions; DELETE FROM ageing_offers; DELETE FROM landing_log; DELETE FROM landings;
           DELETE FROM mind_settings WHERE key IN ('reasons_kept', 'landing_question', 'ageing')`);
}

beforeEach(calm);

/** The text with what differs between two draws of one moment taken out: the header (a landing's own number and minute), relative ages, and Rising (a weighted draw, and the last thing a landing's first half says). */
function steady(text: string): string {
  return text
    .split("\n").slice(1).join("\n")
    .replace(/\n\*\*Rising:\*\*[\s\S]*$/, "")
    .replace(/\b\d+[smhd]\b/g, "N");
}

const total = (sections: Array<{ chars: number }>) => sections.reduce((n, s) => n + s.chars, 0);

test("a preview writes nothing: every table, and every sequence, is as it was", async () => {
  await wakeful();
  const before = await snapshot(w.base);
  const orient = await previewOrient(w.env);
  const again = await previewOrient(w.env);
  const ground = await previewGround(w.env);
  const viaRoute = [await landing("?preview=ritual_orient"), await landing("?preview=ritual_ground")];
  assert.deepEqual(await snapshot(w.base), before, "nothing written, changed, deleted or numbered");

  // It was the real thing it drew: what a landing would have taken is in the text.
  assert.match(orient.text, /Startle/);
  assert.match(orient.text, /a crash in the night/);
  assert.match(orient.text, /Due to check:\*\* #\d+ "the kettle is fixed"/);
  assert.equal(steady(orient.text), steady(again.text), "twice the same, so the first took nothing");
  assert.equal(viaRoute[0].status, 200);
  assert.equal(viaRoute[1].status, 200);
  assert.ok(ground.text.startsWith("=== GROUNDING ==="));
});

test("every view of the dashboard writes nothing, for the house and for the mind itself", async () => {
  await wakeful();
  const before = await snapshot(w.base);
  const views = ["home", "self", "room", "sky", "lab", "records", "records?table=observations", "records?table=tool_log&q=mind", "logs", "logs?filter=failed", "landing",
    "landing?preview=ritual_orient", "landing?preview=ritual_ground", "me", "sky?memory_limit=2"];
  for (const view of views) {
    assert.equal((await w.get(`/api/admin/pride/mind/${w.slug.toLowerCase()}/${view}`, "house")).status, 200, view);
    assert.equal((await w.get(`/api/self/${view}`, "base-session")).status, 200, view);
    assert.equal((await w.get(`/api/self/${view}`, "base-key")).status, 200, view);
  }
  assert.equal((await w.get("/api/admin/pride/home", "admin")).status, 200);
  assert.deepEqual(await snapshot(w.base), before, "no access mark, no salience bump, no thread or carry update, no tick, no landing");
});

test("the preview is the real landing, word for word but for Rising, and what the real one then takes is what the preview showed", async () => {
  // A mind whose landing asks nothing and tells nothing as it goes: the two texts are one.
  await q(`INSERT INTO startles (content, valence, arousal) VALUES ('a crash in the night', -0.8, 0.9)`);
  await q(`INSERT INTO predictions (claim, expect_by) VALUES ('the kettle is fixed', (NOW() - interval '2 days')::date)`);
  await q(`INSERT INTO mind_settings (key, value) VALUES ('reasons_kept', 'true') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
  const preview = await previewOrient(w.env);
  const real = await handleMindOrient(w.env, {});
  assert.equal(steady(real), steady(preview.text), "everything but Rising, exactly");
  // Rising is a weighted draw, so a preview shows a fresh draw: the same kind of block, not necessarily the same pick.
  for (const text of [preview.text, real]) assert.match(text, /\*\*Rising:\*\*\n· \(/);
  assert.match(preview.text, /^=== LANDING — .* first landing on record ===/, "a preview has no landing number");
  assert.match(real, /^=== LANDING — .* landing #\d+ /, "a landing does");

  // The real landing took what the preview showed and left alone.
  assert.equal((await rows(`SELECT count(*)::int AS n FROM startles WHERE acknowledged_at IS NULL`))[0].n, 0);
  assert.equal((await rows(`SELECT count(*)::int AS n FROM predictions WHERE due_shown_at IS NOT NULL`))[0].n, 1);
  assert.equal((await rows(`SELECT count(*)::int AS n FROM landings`))[0].n, 1);

  // And the next preview does not show it again: the state moved on, as a real landing's does.
  const next = await previewOrient(w.env);
  assert.doesNotMatch(next.text, /a crash in the night/);
  assert.doesNotMatch(next.text, /the kettle is fixed/);

  const ground = await handleMindGround(w.env);
  assert.equal(steady(ground), steady((await previewGround(w.env)).text));
});

test("what a landing asks and tells as it goes is the one thing a preview does not have, and it says so", async () => {
  await wakeful();
  const preview = await previewOrient(w.env);
  const real = await handleMindOrient(w.env, {});
  assert.match(real, /\*\*One question, if you want it:\*\*/);
  assert.match(real, /\*\*Ageing is on\*\*/);
  assert.doesNotMatch(preview.text, /One question|Ageing is on/);
  const without = real.replace(/\*\*One question, if you want it:\*\*[^\n]*\n\n/, "").replace(/\*\*Ageing is on\*\*[^\n]*\n\n/, "");
  assert.equal(steady(without), steady(preview.text), "otherwise word for word");
  const named = preview.notShown.map((n) => n.name);
  assert.ok(named.includes("Landing question") && named.includes("Ageing notice"));
  // The kept landing has them, as the mind had them, and its sections account for them.
  const kept = (await rows<any>(`SELECT text, sections FROM landing_log`))[0];
  assert.equal(kept.text, real);
  assert.ok(kept.sections.some((x: { key: string; chars: number }) => x.key === "question" && x.chars > 0));
  assert.ok(kept.sections.some((x: { key: string; chars: number }) => x.key === "ageing" && x.chars > 0));
  assert.equal(total(kept.sections), real.length);
});

test("how it was built: the sections cover the text exactly, each says where it came from; what was not shown says why", async () => {
  await wakeful();
  for (const composed of [await previewOrient(w.env), await previewGround(w.env)]) {
    assert.ok(composed.sections.length >= 5);
    assert.equal(total(composed.sections), composed.text.length, "every character of the text is in exactly one section");
    for (const s of composed.sections) {
      assert.ok(s.key && s.name && s.from, JSON.stringify(s));
      assert.ok(s.chars > 0);
      assert.ok((s.shown === null) === (s.available === null) || s.shown !== null, JSON.stringify(s));
    }
    assert.equal(new Set(composed.sections.map((s) => s.key)).size, composed.sections.length, "a key once");
  }
  const orient = await previewOrient(w.env);
  const keys = orient.sections.map((s) => s.key);
  assert.deepEqual(keys.slice(0, 4), ["arrival", "identity", "conditions", "since"]);
  assert.ok(!keys.includes("closing"), "the landing ends once, after what you hold");
  assert.equal((await previewGround(w.env)).sections.at(-1)!.key, "closing");
  const since = orient.sections.find((s) => s.key === "since")!;
  assert.ok(since.shown !== null && since.available !== null && since.shown <= since.available);
  assert.deepEqual(orient.sections.find((s) => s.key === "due")!, {
    key: "due", name: "Due to check", from: "Open predictions whose date has passed and that no landing has shown yet.",
    shown: 1, available: 1, left_out: null, chars: orient.sections.find((s) => s.key === "due")!.chars,
  });
  // What a preview cannot give, it says: a question and an ageing notice are asked and recorded in one step.
  const notShown = Object.fromEntries(orient.notShown.map((n) => [n.name, n.why]));
  assert.match(notShown["Landing question"], /only at a real landing, so a preview never shows it/);
  assert.match(notShown["Ageing notice"], /only at a real landing/);
  assert.match(notShown["Notes from your person"], /Nothing has been written/);

  const ground = await previewGround(w.env);
  const holding = ground.sections.find((s) => s.key === "holding")!;
  assert.deepEqual({ shown: holding.shown, available: holding.available }, { shown: 3, available: 3 });
  assert.ok(ground.notShown.some((n) => n.name === "Texture"));
});

test("a thread the mind holds back from ground is counted, not hidden", async () => {
  await q(`INSERT INTO mind_settings (key, value) VALUES ('ground_holding', '{"days": 14, "max": 25}') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
  try {
    const ground = await previewGround(w.env);
    const holding = ground.sections.find((s) => s.key === "holding")!;
    assert.equal(holding.available, 3);
    assert.equal(holding.shown, 2, "the thread opened 20 days ago is held back");
    assert.match(holding.left_out!, /1 are held back by the mind's own ground_holding choice/);
    assert.match(holding.left_out!, /search \{view: "threads"\} lists every thread/);
  } finally {
    await q(`DELETE FROM mind_settings WHERE key = 'ground_holding'`);
  }
});

test("a landing that cannot be drawn is previewed as the real one answers it, and writes nothing", async () => {
  const bad = JSON.stringify({ mood: { dominant: "clear" }, living_surface: { strongest_co_surface: { length: 2 } } });
  const good = (await rows<{ data: string }>(`SELECT data FROM subconscious WHERE state_type = 'daemon'`))[0].data;
  await q(`UPDATE subconscious SET data = $1 WHERE state_type = 'daemon'`, [bad]);
  const realError = console.error;
  console.error = () => {};
  try {
    await wakeful();
    const before = await snapshot(w.base);
    const preview = await previewOrient(w.env);
    assert.match(preview.text, /^land: the landing could not be put together/);
    assert.deepEqual(preview.sections, []);
    assert.deepEqual(await snapshot(w.base), before);
  } finally {
    console.error = realError;
    await q(`UPDATE subconscious SET data = $1 WHERE state_type = 'daemon'`, [good]);
  }
});

test("a real landing is kept: its text, its sections, its size, its client, and the landing it made", async () => {
  const out = await withCallClient("claude-desktop", () => handleMindOrient(w.env, { model: "Opus 5.5" }));
  const grounded = await handleMindGround(w.env);
  const kept = await rows<any>(`SELECT * FROM landing_log ORDER BY id`);
  assert.equal(kept.length, 2);
  assert.equal(kept[0].tool, "ritual_orient");
  assert.equal(kept[0].text, out, "the text is what the mind was given, word for word");
  assert.equal(kept[0].chars, out.length);
  assert.equal(kept[0].client, "claude-desktop");
  assert.equal(kept[0].model, "Opus 5.5");
  assert.equal(Number(kept[0].landing_id), (await rows<{ id: string }>(`SELECT id FROM landings`))[0].id as unknown as number);
  assert.equal(total(kept[0].sections), out.length);
  assert.equal(kept[1].tool, "ritual_ground");
  assert.equal(kept[1].text, grounded);
  assert.equal(kept[1].client, null, "no client said");
  assert.equal(kept[1].landing_id, null, "a grounding is not a landing");
  assert.equal((await rows(`SELECT 1 FROM landings`)).length, 1, "and a preview made none");
});

test("the landing log keeps the last 50, pruned as each new one goes in", async () => {
  const one = (i: number) => recordLandingLog(w.env, { tool: i % 2 ? "ritual_ground" : "ritual_orient", client: null, text: `landing ${i}`, sections: [], notShown: [] });
  for (let i = 0; i < LANDING_LOG_KEEP + 5; i++) assert.ok(await one(i));
  const kept = await rows<{ text: string }>(`SELECT text FROM landing_log ORDER BY id`);
  assert.equal(kept.length, 50);
  assert.equal(kept[0].text, "landing 5", "the oldest five are gone");
  assert.equal(kept.at(-1)!.text, "landing 54");
  // A real landing goes in at the end and the oldest goes out.
  await handleMindGround(w.env);
  const after = await rows<{ text: string }>(`SELECT text FROM landing_log ORDER BY id`);
  assert.equal(after.length, 50);
  assert.equal(after[0].text, "landing 6");
  assert.match(after.at(-1)!.text, /^=== GROUNDING ===/);
  // The view lists those 50, newest first.
  const list = (await landing()).body;
  assert.equal(list.keep, 50);
  assert.equal(list.recent.length, 50);
  assert.equal(list.recent[0].tool, "ritual_ground");
  assert.equal(list.last.ritual_ground.id, list.recent[0].id);
});

test("a landing that cannot be logged is still handed over (the log never costs a landing)", async () => {
  const realError = console.error;
  const logged: string[] = [];
  console.error = (...a: unknown[]) => { logged.push(a.map(String).join(" ")); };
  try {
    await q(`ALTER TABLE landing_log RENAME TO landing_log_aside`);
    const out = await handleMindGround(w.env);
    assert.match(out, /^=== GROUNDING ===/);
    assert.ok(logged.some((l) => /the landing log was not kept \(42P01\)/.test(l)), logged.join("\n"));
  } finally {
    console.error = realError;
    await q(`ALTER TABLE landing_log_aside RENAME TO landing_log`);
  }
});

test("the landing view: the list, one kept landing, a preview; and what it refuses", async () => {
  await withCallClient("claude-code", () => handleMindOrient(w.env, {}));
  const list = (await landing()).body;
  assert.equal(list.recent.length, 1);
  const entry = list.recent[0];
  assert.deepEqual(Object.keys(entry).sort(), ["approx_tokens", "at", "chars", "client", "id", "landing_id", "longest_section", "model", "sections", "tool"]);
  assert.equal(entry.client, "claude-code");
  assert.ok(entry.sections >= 5);
  assert.ok(entry.longest_section);
  assert.equal(entry.approx_tokens, Math.round(entry.chars / 4));
  assert.deepEqual(list.last.ritual_ground, null);
  assert.equal(list.last.ritual_orient.client, "claude-code");

  const one = (await landing(`?id=${entry.id}`)).body.entry;
  assert.equal(one.text.length, one.chars);
  assert.equal(total(one.sections), one.chars);
  assert.ok(Array.isArray(one.not_shown));
  assert.equal(one.client, "claude-code");

  const preview = (await landing("?preview=ritual_orient")).body.preview;
  assert.equal(preview.tool, "ritual_orient");
  assert.equal(preview.counted_as_a_landing, false);
  assert.equal(preview.chars, preview.text.length);
  assert.equal(preview.approx_tokens, Math.round(preview.text.length / 4));
  assert.match(preview.note, /not a landing/);
  assert.equal((await rows(`SELECT 1 FROM landing_log`)).length, 1, "and it was not kept");

  const missing = await landing("?id=999999");
  assert.equal(missing.status, 404);
  assert.match(missing.body.error, /only the last 50 are kept/);
  for (const bad of ["?id=abc", "?id=-1", "?id=1&preview=ritual_orient", "?preview=ritual_tend", "?preview=1"]) {
    const r = await landing(bad);
    assert.equal(r.status, 400, bad);
    assert.deepEqual(Object.keys(r.body), ["error"]);
  }
});

test("the fingerprint can see a landing: a real one changes it, in many places (so 'unchanged' means something)", async () => {
  await wakeful();
  const before = await snapshot(w.base);
  await handleMindOrient(w.env, {});
  const after = await snapshot(w.base);
  const changed = Object.keys(after).filter((k) => after[k] !== before[k]);
  for (const expected of ["landings", "landing_log", "startles", "predictions", "landing_questions", "risen", "observations", "ageing_offers"]) {
    assert.ok(changed.includes(expected), `${expected} should have changed; changed: ${changed.join(", ")}`);
  }
});
