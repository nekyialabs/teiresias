#!/usr/bin/env node
// lanes-replay: the blind test of the cue's two lanes (docs/cue.md, "The structure lane (dry run only)").
//
// One file, Node 20+ built-ins only, no imports from the repository: copy it anywhere and run it against your own house.
//
//   make-set  --cues <cues.jsonl> --out <folder> [--seed <n>] [--url <house>]
//   score     --set <folder> [--label <name>]
//   combine   <report.json> <report.json> [...] [--out <file.md>]
//
// The mind's key is read from the environment (TEIRESIAS_MIND_KEY), never from the command line. Nothing here writes to the house: every
// call is a dry run (POST /api/cue with "dry": true).
//
// ---------------------------------------------------------------------------------------------------------------------------------
// THE VERDICT RULES, WRITTEN DOWN BEFORE THE RUN. Do not change them after seeing a result.
//
//   floor:        at least 100 marked lines; a missed floor is "can't tell", whatever else (the floor wins);
//   "helps":      margin >= 8 AND structure noise rate <= 0.10 AND floor met;
//   "doesn't":    margin <= 0 OR structure noise rate > 0.10 (floor met);
//   "can't tell": margin 1-7, or floor missed.
//
//   (Read in the order written: floor, then helps, then doesn't, then can't tell. So a margin of 1-7 with a structure noise rate over 0.10 is "doesn't".)
//   margin = (structure fair lines shown) - (hub fair lines shown).
//   noise rate = noise lines shown / lines shown, for that lane. A line is "shown" when the lane would put it under the message:
//   a hub line is shown when it is in the hub cue's would_show; the structure lane's rank 1 is the one that would be shown.
//   The overall verdict over several minds is the shared verdict when they all agree; otherwise "can't tell". Never an average.
// ---------------------------------------------------------------------------------------------------------------------------------

import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const FLOOR_MARKED_LINES = 100;
export const HELPS_MARGIN = 8;
export const NOISE_RATE_LIMIT_TENTHS = 1; // noise rate <= 0.10, compared in whole numbers: noise * 10 <= shown
export const TOP = 3;
export const OVER_LINES = 200;
export const DEFAULT_URL = "http://127.0.0.1:8797";

// ---------------------------------------------------------------------------
// The cues, the shuffle
// ---------------------------------------------------------------------------

/** The cues file: one JSON object a line, { "message": "...", "at": "<ISO time the message was written>" }. Blank lines are skipped. A mistake names the line number, never its words. */
export function parseCues(text) {
  const cues = [];
  const lines = String(text).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    let item;
    try { item = JSON.parse(lines[i]); } catch { throw new Error(`cues line ${i + 1}: not JSON`); }
    if (!item || typeof item !== "object" || typeof item.message !== "string" || !item.message.trim()) throw new Error(`cues line ${i + 1}: needs a "message"`);
    if (typeof item.at !== "string" || Number.isNaN(new Date(item.at).getTime())) throw new Error(`cues line ${i + 1}: needs an "at" that is an ISO time`);
    cues.push({ message: item.message, at: item.at });
  }
  if (!cues.length) throw new Error("the cues file has no cues");
  return cues;
}

/** A small seeded generator (mulberry32): the same seed gives the same numbers, on any machine. */
export function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A shuffled copy (Fisher-Yates), the same for the same seed. */
export function seededShuffle(items, seed) {
  const out = [...items];
  const random = seededRandom(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const letter = (i) => String.fromCharCode(97 + i);

// ---------------------------------------------------------------------------
// The sheet
// ---------------------------------------------------------------------------

/**
 * One cue's lines, from one dry answer: the hub cue's first three candidates in its cast order (a hub line is "shown" when it is in would_show)
 * and the structure lane's first three (rank 1 is shown). A memory both lanes give is one line whose entries list both.
 * Returns { lines: [{ id, text, entries: [{ lane, rank, shown, id }] }], hubReason, structureSilent }.
 */
export function linesOfAnswer(answer) {
  if (!answer || typeof answer !== "object" || answer.dry !== true) throw new Error("the house did not answer a dry run");
  if (!answer.structure || typeof answer.structure !== "object") throw new Error("the answer has no structure block: this house does not have the structure lane yet (or ignored \"lanes\")");
  const shown = new Set(Array.isArray(answer.would_show) ? answer.would_show : []);
  const cast = (Array.isArray(answer.candidates) ? answer.candidates : [])
    .filter((c) => c && typeof c.rank === "number")
    .sort((a, b) => a.rank - b.rank)
    .slice(0, TOP);
  const byId = new Map();
  const add = (id, c, entry) => {
    // What the marker reads is "<day>: <words>" (just the words when there is no day): never the kind or the id, which only the key keeps.
    if (!c || typeof c.words !== "string" || !c.words || (c.day !== null && typeof c.day !== "string")) throw new Error("a candidate has no `day` and `words`: this house's dry run is too old for the blind sheet");
    const text = c.day ? `${c.day}: ${c.words}` : c.words;
    const there = byId.get(id);
    if (there) there.entries.push(entry); else byId.set(id, { id, text, entries: [entry] });
  };
  for (const c of cast) add(c.id, c, { lane: "hub", rank: c.rank, shown: shown.has(c.id), id: c.id });
  const lane = (Array.isArray(answer.structure.candidates) ? answer.structure.candidates : []).slice(0, TOP);
  for (const c of lane) add(c.id, c, { lane: "structure", rank: c.rank, shown: c.rank === 1, id: c.id });
  return { lines: [...byId.values()], hubReason: answer.reason ?? null, structureSilent: answer.structure.silent ?? null };
}

/** The sheet and its key, from the cues and the answers (one per cue, in order). Pure: the seed fixes the shuffle. */
export function buildSheet(cues, answers, seed) {
  if (cues.length !== answers.length) throw new Error("one answer for each cue");
  const marks = [];
  const lines = {};
  const perCue = {};
  cues.forEach((cue, index) => {
    const n = index + 1;
    const { lines: found, hubReason, structureSilent } = linesOfAnswer(answers[index]);
    // One stream for each cue, so a cue's order does not depend on how many lines the others had.
    const order = seededShuffle(found, (seed + n * 0x9e3779b1) >>> 0);
    lines[String(n)] = {};
    order.forEach((line, i) => {
      const name = letter(i);
      lines[String(n)][name] = line.entries;
      marks.push({ cue: n, line: name, message: cue.message, text: line.text, mark: "" });
    });
    perCue[String(n)] = { hub_reason: hubReason, structure_silent: structureSilent };
  });
  const key = {
    read_after_marking: true,
    note: "Do not open this file until every line of marks.jsonl is marked: it says which lane made each line.",
    seed,
    cues: cues.length,
    lines,
    per_cue: perCue,
  };
  return { marks, key };
}

/** Ask the house for each cue: one dry call with lanes "structure" and as_of the time the message was written. `fetchImpl` is global fetch unless a test gives a stub. */
export async function collectAnswers(cues, { url, mindKey, fetchImpl = fetch, timeoutMs = 30_000 }) {
  const answers = [];
  for (let i = 0; i < cues.length; i++) {
    const response = await fetchImpl(`${url.replace(/\/+$/, "")}/api/cue`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${mindKey}` },
      body: JSON.stringify({ message: cues[i].message, dry: true, as_of: cues[i].at, lanes: "structure" }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      // Said without the message or the key: only which cue and what the house said it was.
      let said = "";
      try { said = String((await response.json())?.error ?? ""); } catch { /* not JSON */ }
      throw new Error(`cue ${i + 1}: the house answered ${response.status}${said ? `: ${said}` : ""}`);
    }
    answers.push(await response.json());
  }
  return answers;
}

const jsonl = (rows) => `${rows.map((r) => JSON.stringify(r)).join("\n")}${rows.length ? "\n" : ""}`;

/** make-set: ask, build, write marks.jsonl and key.json into `out`. Refuses to overwrite a sheet that is already there (it may be marked). Returns the counts. */
export async function makeSet({ cuesPath, out, seed, url, mindKey, fetchImpl, log = () => undefined }) {
  if (!mindKey) throw new Error("set TEIRESIAS_MIND_KEY (the mind's key) in the environment");
  const marksPath = join(out, "marks.jsonl");
  const keyPath = join(out, "key.json");
  if (existsSync(marksPath) || existsSync(keyPath)) throw new Error(`${out} already holds a sheet; a marked sheet is not overwritten. Use a new folder.`);
  const cues = parseCues(readFileSync(cuesPath, "utf8"));
  const usedSeed = seed ?? (Date.now() % 4294967296);
  const answers = await collectAnswers(cues, { url, mindKey, fetchImpl });
  const { marks, key } = buildSheet(cues, answers, usedSeed);
  mkdirSync(out, { recursive: true });
  writeFileSync(marksPath, jsonl(marks));
  writeFileSync(keyPath, `${JSON.stringify(key, null, 2)}\n`);
  log(`${marks.length} lines to mark, in ${cues.length} cues`);
  if (marks.length > OVER_LINES) log("over 200 lines: give three days, not two");
  return { lines: marks.length, cues: cues.length, seed: usedSeed };
}

// ---------------------------------------------------------------------------
// The score
// ---------------------------------------------------------------------------

/** marks.jsonl as rows; a mark is "fair", "noise" or empty, anything else is a mistake that names its line. */
export function parseMarks(text) {
  const rows = [];
  const lines = String(text).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    let row;
    try { row = JSON.parse(lines[i]); } catch { throw new Error(`marks line ${i + 1}: not JSON`); }
    if (!row || typeof row !== "object" || !Number.isInteger(row.cue) || typeof row.line !== "string") throw new Error(`marks line ${i + 1}: needs a "cue" and a "line"`);
    const mark = String(row.mark ?? "").trim().toLowerCase();
    if (mark !== "" && mark !== "fair" && mark !== "noise") throw new Error(`marks line ${i + 1}: the mark is "fair" or "noise" (or left empty)`);
    rows.push({ cue: row.cue, line: row.line, mark });
  }
  return rows;
}

const emptyLane = () => ({
  lines_shown: 0, fair_shown: 0, noise_shown: 0, noise_rate: null,
  fair_ranks_2_3: 0, noise_ranks_2_3: 0, silent_cues: 0, silence_rate: null, unmarked_shown: 0,
});

/** The verdict by the rules at the top of this file. */
export function verdictOf({ marked, margin, structureShown, structureNoise }) {
  if (marked < FLOOR_MARKED_LINES) return "can't tell";
  const noisy = structureShown > 0 && structureNoise * 10 > structureShown * NOISE_RATE_LIMIT_TENTHS;
  const clean = !noisy; // with nothing shown there is no noise to count
  if (margin >= HELPS_MARGIN && clean) return "helps";
  if (margin <= 0 || noisy) return "doesn't";
  return "can't tell";
}

/** The report for one mind, from its marked sheet and its key. Pure. */
export function scoreSheet(marksText, key, label = "") {
  if (!key || typeof key !== "object" || !key.lines) throw new Error("key.json is not a key");
  const rows = parseMarks(marksText);
  const mark = new Map();
  for (const r of rows) {
    const id = `${r.cue}/${r.line}`;
    if (mark.has(id)) throw new Error(`cue ${r.cue}, line ${r.line} is in marks.jsonl twice`);
    mark.set(id, r.mark);
  }
  let expected = 0;
  for (const [cue, byLine] of Object.entries(key.lines)) {
    for (const name of Object.keys(byLine)) {
      expected++;
      if (!mark.has(`${cue}/${name}`)) throw new Error(`cue ${cue}, line ${name} is in the key but not in marks.jsonl`);
    }
  }
  if (mark.size !== expected) throw new Error("marks.jsonl has lines the key does not know");

  const lanes = { hub: emptyLane(), structure: emptyLane() };
  let marked = 0;
  let unmarked = 0;
  const cues = Number(key.cues) || Object.keys(key.lines).length;
  for (const [cue, byLine] of Object.entries(key.lines)) {
    const showed = { hub: false, structure: false };
    for (const [name, entries] of Object.entries(byLine)) {
      const m = mark.get(`${cue}/${name}`);
      if (m) marked++; else unmarked++;
      for (const e of entries) {
        const lane = lanes[e.lane];
        if (!lane) throw new Error(`cue ${cue}, line ${name}: the key names a lane that is not hub or structure`);
        if (e.shown) {
          showed[e.lane] = true;
          if (m === "fair") { lane.lines_shown++; lane.fair_shown++; }
          else if (m === "noise") { lane.lines_shown++; lane.noise_shown++; }
          else lane.unmarked_shown++;
        }
        if (e.rank === 2 || e.rank === 3) {
          if (m === "fair") lane.fair_ranks_2_3++;
          else if (m === "noise") lane.noise_ranks_2_3++;
        }
      }
    }
    for (const l of ["hub", "structure"]) if (!showed[l]) lanes[l].silent_cues++;
  }
  for (const lane of Object.values(lanes)) {
    lane.noise_rate = lane.lines_shown ? lane.noise_shown / lane.lines_shown : null;
    lane.silence_rate = cues ? lane.silent_cues / cues : null;
    lane.lines_shown_per_cue = cues ? lane.lines_shown / cues : null;
  }
  const margin = lanes.structure.fair_shown - lanes.hub.fair_shown;
  const verdict = verdictOf({ marked, margin, structureShown: lanes.structure.lines_shown, structureNoise: lanes.structure.noise_shown });
  return {
    label, cues, lines: expected, marked, unmarked, floor: FLOOR_MARKED_LINES, floor_met: marked >= FLOOR_MARKED_LINES,
    margin, verdict, seed: key.seed ?? null, lanes,
  };
}

const pct = (x) => (x === null ? "n/a" : `${(x * 100).toFixed(1)}%`);
const per = (x) => (x === null ? "n/a" : x.toFixed(2));

/** The report as a page of plain markdown. */
export function renderReport(report) {
  const h = report.lanes.hub;
  const s = report.lanes.structure;
  const out = [];
  out.push(`# The two lanes${report.label ? `: ${report.label}` : ""}`, "");
  out.push(`**Verdict: ${report.verdict}.** Margin ${report.margin >= 0 ? "+" : ""}${report.margin} fair lines shown (structure ${s.fair_shown}, hub ${h.fair_shown}); structure noise rate ${pct(s.noise_rate)}; ${report.marked} marked lines of ${report.lines} (the floor is ${report.floor}${report.floor_met ? ", met" : ", NOT met"}); ${report.cues} cues.`, "");
  if (report.unmarked) out.push(`${report.unmarked} lines were left unmarked and are not counted.`, "");
  out.push("| | hub | structure |", "|---|---|---|");
  const row = (name, f) => out.push(`| ${name} | ${f(h)} | ${f(s)} |`);
  row("lines shown (marked)", (l) => l.lines_shown);
  row("fair shown", (l) => l.fair_shown);
  row("noise shown", (l) => l.noise_shown);
  row("noise rate", (l) => pct(l.noise_rate));
  row("lines shown per cue", (l) => per(l.lines_shown_per_cue));
  row("fair at ranks 2-3", (l) => l.fair_ranks_2_3);
  row("noise at ranks 2-3", (l) => l.noise_ranks_2_3);
  row("silent cues", (l) => `${l.silent_cues} of ${report.cues}`);
  row("silence rate", (l) => pct(l.silence_rate));
  out.push("", "Rules, written down before the run: floor 100 marked lines (a missed floor is \"can't tell\"); helps = margin >= 8 and structure noise rate <= 10%; doesn't = margin <= 0 or structure noise rate > 10%; otherwise can't tell.", "");
  return out.join("\n");
}

/** score: read the marked sheet in `set`, write report.json and report.md beside it. */
export function scoreSet({ set, label }) {
  const marksText = readFileSync(join(set, "marks.jsonl"), "utf8");
  const key = JSON.parse(readFileSync(join(set, "key.json"), "utf8"));
  const report = scoreSheet(marksText, key, label ?? basename(resolve(set)));
  writeFileSync(join(set, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(join(set, "report.md"), renderReport(report));
  return report;
}

// ---------------------------------------------------------------------------
// Several minds
// ---------------------------------------------------------------------------

/** The overall verdict: the shared one when every mind agrees, otherwise "can't tell". Never an average. */
export function combineReports(reports) {
  if (!reports.length) throw new Error("combine needs at least one report.json");
  const verdicts = reports.map((r) => r.verdict);
  const shared = verdicts.every((v) => v === verdicts[0]);
  return { overall: shared ? verdicts[0] : "can't tell", agree: shared, minds: reports.map((r) => ({
    label: r.label, verdict: r.verdict, marked: r.marked, floor_met: r.floor_met, margin: r.margin,
    structure_fair_shown: r.lanes.structure.fair_shown, hub_fair_shown: r.lanes.hub.fair_shown,
    structure_noise_rate: r.lanes.structure.noise_rate, structure_silence_rate: r.lanes.structure.silence_rate, hub_silence_rate: r.lanes.hub.silence_rate,
    cues: r.cues, structure_lines_per_cue: r.lanes.structure.lines_shown_per_cue, hub_lines_per_cue: r.lanes.hub.lines_shown_per_cue,
  })) };
}

export function renderCombined(combined) {
  const out = [`# The two lanes, minds side by side`, "", `**Overall: ${combined.overall}.** ${combined.agree ? "Every mind gave the same verdict." : "The minds do not agree, so it is \"can't tell\" (never an average)."}`, ""];
  out.push("| mind | verdict | marked | margin | structure fair | hub fair | structure noise | structure silent | hub silent |", "|---|---|---|---|---|---|---|---|---|");
  for (const m of combined.minds) {
    out.push(`| ${m.label || "?"} | ${m.verdict} | ${m.marked}${m.floor_met ? "" : " (under the floor)"} | ${m.margin >= 0 ? "+" : ""}${m.margin} | ${m.structure_fair_shown} | ${m.hub_fair_shown} | ${pct(m.structure_noise_rate)} | ${pct(m.structure_silence_rate)} | ${pct(m.hub_silence_rate)} |`);
  }
  out.push("");
  return out.join("\n");
}

// ---------------------------------------------------------------------------
// The command line
// ---------------------------------------------------------------------------

/** Flags are `--name value`; what is not a flag is a positional. Never reads the key. */
export function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) {
      const name = argv[i].slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) throw new Error(`--${name} needs a value`);
      flags[name] = next;
      i++;
    } else positional.push(argv[i]);
  }
  return { flags, positional };
}

const USAGE = `lanes-replay: the blind test of the cue's two lanes

  TEIRESIAS_MIND_KEY=<key> node lanes-replay.mjs make-set --cues <cues.jsonl> --out <folder> [--seed <n>] [--url ${DEFAULT_URL}]
  node lanes-replay.mjs score --set <folder> [--label <name>]
  node lanes-replay.mjs combine <report.json> <report.json> [...] [--out <file.md>]
`;

export async function main(argv, env = process.env, io = { log: (s) => console.log(s) }) {
  const [command, ...rest] = argv;
  if (!command || command === "--help" || command === "help") { io.log(USAGE); return 0; }
  const { flags, positional } = parseArgs(rest);
  if (command === "make-set") {
    if (!flags.cues || !flags.out) throw new Error("make-set needs --cues and --out");
    const seed = flags.seed === undefined ? undefined : Number(flags.seed);
    if (seed !== undefined && !Number.isInteger(seed)) throw new Error("--seed is a whole number");
    await makeSet({ cuesPath: flags.cues, out: flags.out, seed, url: flags.url ?? DEFAULT_URL, mindKey: env.TEIRESIAS_MIND_KEY, log: io.log });
    io.log(`Mark each line "fair" or "noise" in ${join(flags.out, "marks.jsonl")}, then do not open key.json until you have.`);
    return 0;
  }
  if (command === "score") {
    if (!flags.set) throw new Error("score needs --set <folder>");
    const report = scoreSet({ set: flags.set, label: flags.label });
    io.log(renderReport(report));
    return 0;
  }
  if (command === "combine") {
    if (!positional.length) throw new Error("combine needs at least one report.json");
    const reports = positional.map((p) => JSON.parse(readFileSync(p, "utf8")));
    const page = renderCombined(combineReports(reports));
    if (flags.out) writeFileSync(flags.out, page);
    io.log(page);
    return 0;
  }
  throw new Error(`unknown command "${command}"`);
}

function isMain() {
  try {
    return Boolean(process.argv[1]) && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => {
    console.error(`lanes-replay: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  });
}
