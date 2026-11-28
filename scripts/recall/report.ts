/**
 * The short markdown summary of a run, built only from the result object (so it can be rebuilt from the JSON).
 * It always says where the numbers came from: the seed, the commit, the database, the embedder and its caveat, and the
 * parameters of each set.
 */

import { QUERY_KINDS } from "./life";
import type { Summary } from "./metrics";
import type { GateSummary } from "./gate-eval";
import type { HarnessResult, SetResult } from "./harness";

const pct = (v: number | null): string => (v === null ? "-" : `${(v * 100).toFixed(0)}%`);
const num = (v: number | null, digits = 3): string => (v === null ? "-" : v.toFixed(digits));
const ms = (v: number | null): string => (v === null ? "-" : v < 10 ? v.toFixed(1) : v.toFixed(0));

function table(header: string[], rows: string[][], text = false): string {
  const line = (cells: string[]): string => `| ${cells.join(" | ")} |`;
  return [line(header), line(header.map((h, i) => (i === 0 || text ? "---" : "---:"))), ...rows.map(line)].join("\n");
}

function summaryRow(label: string, s: Summary): string[] {
  return [label, String(s.n), pct(s.recall1), pct(s.recall3), pct(s.recall10), num(s.mrr), pct(s.exactMatch), s.crowdN ? `${pct(s.crowdOut)} of ${s.crowdN}` : "-", s.emptyN ? `${pct(s.noise)} of ${s.emptyN}` : "-", ms(s.p50ms), ms(s.p95ms)];
}
const SUMMARY_HEAD = ["", "n", "recall@1", "recall@3", "recall@10", "MRR", "exact", "crowd-out", "noise", "p50 ms", "p95 ms"];

function gateRow(label: string, g: GateSummary): string[] {
  return [label, String(g.n), pct(g.silenceRate), pct(g.tooShortRate), pct(g.linePrecision), pct(g.topLinePrecision), pct(g.coverage), pct(g.silenceOnEmpty), pct(g.missed), num(g.avgLines, 2)];
}
const GATE_HEAD = ["", "n", "silent", "too short", "line precision", "top-line precision", "coverage", "silent on empty", "missed", "lines/fire"];

function gridRow(set: SetResult, stage: "search" | "fused"): string[] {
  const s = set[stage].byKind.all;
  return [set.name, pct(s.recall1), pct(s.recall3), pct(s.recall10), num(s.mrr), pct(s.exactMatch), s.crowdN ? pct(s.crowdOut) : "-", s.emptyN ? pct(s.noise) : "-", ms(s.p50ms), ms(s.p95ms), String(set[stage].queryEmbedTexts)];
}
const GRID_HEAD = ["set", "recall@1", "recall@3", "recall@10", "MRR", "exact", "crowd-out", "noise", "p50 ms", "p95 ms", "query embeds"];

export function markdownOf(r: HarnessResult): string {
  const m = r.meta;
  const base = r.sets[0];
  const out: string[] = [];
  out.push(`# Recall harness: seed ${m.seed}, ${m.size} life`);
  out.push("");
  out.push(`- **Traced to:** seed \`${m.seed}\`, size \`${m.size}\`, commit \`${m.commit}\`${m.dirty ? " (working tree had changes)" : ""}, Node ${m.node} on ${m.platform}.`);
  out.push(`- **Database:** ${m.backend}.`);
  out.push(`- **Embedder:** \`${m.embedder}\`. ${m.caveat}`);
  const l = m.life;
  out.push(`- **Life:** ${l.memories} memories (${l.observations} observations, ${l.journals} journals; ${l.superseded} superseded, ${l.expired} expired, ${l.archived} archived, ${l.twins} near-duplicate twins), ${l.entities} entities, ${l.links} links, ${l.threads} threads, over ${l.days} simulated days.`);
  out.push(`- **Questions:** ${l.queries} (${QUERY_KINDS.map((k) => `${k} ${l.queriesByKind[k]}`).join(", ")}).${l.dropped.length ? ` ${l.dropped.length} dropped for breaking a rule: ${l.dropped.join("; ")}.` : ""}`);
  out.push(`- **Loading** embedded ${m.load.documentTexts} document texts in ${m.load.documentCalls} calls.`);
  out.push("");
  out.push("## mind_search, per kind of question (baseline set)");
  out.push("");
  out.push("The whole call (`handleMindSearch`, ten results), read from the Memories section of its text.");
  out.push("");
  out.push(table(SUMMARY_HEAD, [...QUERY_KINDS.filter((k) => base.search.byKind[k]).map((k) => summaryRow(k, base.search.byKind[k])), summaryRow("all", base.search.byKind.all)]));
  out.push("");
  const x = base.search.extras;
  out.push(`Closest: a block on ${pct(x.closestBlock)} of answerable questions; its first line answers ${pct(x.closestTop1)}, one of its lines ${pct(x.closestAny)}. Connected: brought a linked memory that was not already shown on ${pct(x.connectedRate)} of ${x.connectedN} questions where it could.`);
  out.push("");
  out.push("## The grid: mind_search");
  out.push("");
  out.push(table(GRID_HEAD, r.sets.map((s) => gridRow(s, "search"))));
  out.push("");
  out.push("Sets that differ only in the fused-candidate or gate knobs repeat the baseline here by design: mind_search takes neither (see the parameter table).");
  out.push("");
  out.push("## The grid: fused candidates (the list the cue reads)");
  out.push("");
  out.push(table(GRID_HEAD, r.sets.map((s) => gridRow(s, "fused"))));
  out.push("");
  out.push("## The cue gate");
  out.push("");
  const g = base.gate.parameters;
  out.push(`Defaults: top ${g.topRank} of the fused recall; cosine at least ${g.cosineStrong}, or ${g.cosineWeak} with a shared rare word (in at most ${(g.rareShare * 100).toFixed(0)}% of memories, or one memory); never under ${g.minContentWords} content words; at most ${g.maxLines} lines.`);
  out.push("");
  out.push(table(GATE_HEAD, r.sets.map((s) => gateRow(s.name, s.gate.overall))));
  out.push("");
  out.push("Baseline gate, per kind of question:");
  out.push("");
  out.push(table(GATE_HEAD, QUERY_KINDS.filter((k) => base.gate.byKind[k]).map((k) => gateRow(k, base.gate.byKind[k]))));
  out.push("");
  out.push("*line precision*: of the lines shown, those that answer the question. *top-line precision*: of the questions where the gate fired, those whose first line answers. *coverage*: of the answerable questions, those where an answering line was shown. *missed*: of the questions with an answer in the top ten and enough words to be cued, those where it stayed silent. *too short*: silent by the four-word rule alone.");
  if (r.cue) {
    const c = r.cue;
    const p = c.parameters;
    out.push("");
    out.push("## The cue, on the real path");
    out.push("");
    out.push(`What the endpoint runs (\`cueFor\`, not the HTTP), every question sent as a message with a session of its own, the \`cue\` switch on, and the house's numbers: cosine at least ${p.cosineStrong}, or ${p.cosineWeak} with a shared rare word; a ${p.floor} floor on the fused candidates; at most ${p.maxLines} lines; ${p.minContentWords} content words at least; ${p.budgetMs} ms to answer. With the embedder off a candidate has no cosine and passes only by sharing ${p.wordsOnlySharedRare} rare words.`);
    out.push("");
    out.push(table(["", ...GATE_HEAD.slice(1), "not the gate's", "query embeds", "p50 ms", "p95 ms"], c.sides.map((s) => [
      s.mode, ...gateRow(s.mode, s.overall).slice(1), String(s.notTheGate), String(s.queryEmbedTexts), ms(s.p50ms), ms(s.p95ms),
    ])));
    out.push("");
    out.push("*not the gate's*: empty answers that were a timeout or an error, not the gate being quiet (should be 0). *query embeds*: questions sent to the embedder (0 when it is off). With the stand-in embedder the cosines run lower than the real model's, so the strict bars are quieter here than they will be; read this table for the plumbing, and run the real embedder for the numbers.");
    for (const s of c.sides) {
      out.push("");
      out.push(`${s.mode}, per kind of question:`);
      out.push("");
      out.push(table(GATE_HEAD, QUERY_KINDS.filter((k) => s.byKind[k]).map((k) => gateRow(k, s.byKind[k]))));
    }
    if (c.cast) {
      out.push("");
      out.push("## The cue's cast, before and after");
      out.push("");
      out.push(`The life also holds generic rows (lists, policy notes, routine check-ins written to be vaguely related to everything) and routine journals, some holding a lived moment written nowhere else (a question for each: \`lived_routine\`). The night pass made ${c.cast.hubs.computed} hubs in ${c.cast.hubs.ms} ms (median ${num(c.cast.hubs.median)}); commonness weighs with lambda ${c.cast.lambda}. The same questions are asked under four settings: **before** (journals all, no commonness: the cue as it was), **journals capped** alone, **hub** alone, and **combined** (what a mind gets by default).`);
      out.push("");
      out.push(`Mean hub by kind of memory: ${Object.entries(c.cast.hubs.byRole).map(([role, h]) => `${role} ${num(h.mean)} (${h.n})`).join(", ")}.`);
      for (const mode of ["embedding", "words-only"] as const) {
        out.push("");
        out.push(`${mode}:`);
        out.push("");
        out.push(table(["setting", ...GATE_HEAD.slice(1)], c.cast.variants.map((v) => {
          const s = v.sides.find((x) => x.mode === mode)!;
          return [v.name, ...gateRow(v.name, s.overall).slice(1)];
        })));
        out.push("");
        out.push(`Lines shown by kind of memory, ${mode}: ${c.cast.variants.map((v) => `${v.name}: ${Object.entries(v.sides.find((x) => x.mode === mode)!.linesByRole).sort((a, b) => b[1] - a[1]).map(([role, n]) => `${role} ${n}`).join(", ")}`).join("; ")}.`);
        const lived = c.cast.variants.filter((v) => v.sides.find((x) => x.mode === mode)!.byKind.lived_routine);
        if (lived.length) {
          out.push("");
          out.push(`${mode}, the questions about a lived moment in a routine journal:`);
          out.push("");
          out.push(table(["setting", ...GATE_HEAD.slice(1)], lived.map((v) => [v.name, ...gateRow(v.name, v.sides.find((x) => x.mode === mode)!.byKind.lived_routine).slice(1)])));
        }
      }
    }
  }
  if (r.cue?.rare) {
    const rare = r.cue.rare;
    out.push("");
    out.push("## The cue's rare-word pass, before and after");
    out.push("");
    out.push("The life also holds the cast's generic rows and routine journals, and the everyday-words rows: traps (a row that holds an everyday word such as hey, help or different beside a topic's words, and a question that says the same word beside the same words and is answered by nothing: `everyday_trap`) and answers (a made-up name that one fact holds, said among everyday words: `everyday_answer`). Every everyday word is rare in the mind's own memories, as in a mind written in a reporting voice. Six settings, the night pass's hubs in place: **before** (a word is rare by the mind's memories alone; the bars read the raw cosine), **rare uncommon** alone (a shared word must also not be a common English word; a number or a name still counts), **gate weighed** alone (the bars read the cosine weighed by commonness; \"lowers only\" is the house's, where the weighing can only hold a row back, and \"both ways\" lets it also lift a row over a bar), and **combined** (rare uncommon with the gate weighed; \"combined (lowers only)\" is what a mind gets by default).");
    for (const mode of ["embedding", "words-only"] as const) {
      out.push("");
      out.push(`${mode}:`);
      out.push("");
      out.push(table(["setting", ...GATE_HEAD.slice(1)], rare.variants.map((v) => [v.name, ...gateRow(v.name, v.sides.find((x) => x.mode === mode)!.overall).slice(1)])));
      for (const kind of ["everyday_trap", "everyday_answer"] as const) {
        const have = rare.variants.filter((v) => v.sides.find((x) => x.mode === mode)!.byKind[kind]);
        if (!have.length) continue;
        out.push("");
        out.push(`${mode}, \`${kind}\`:`);
        out.push("");
        out.push(table(["setting", ...GATE_HEAD.slice(1)], have.map((v) => [v.name, ...gateRow(v.name, v.sides.find((x) => x.mode === mode)!.byKind[kind]).slice(1)])));
      }
      out.push("");
      out.push(`Lines shown by kind of memory, ${mode}: ${rare.variants.map((v) => `${v.name}: ${Object.entries(v.sides.find((x) => x.mode === mode)!.linesByRole).sort((a, b) => b[1] - a[1]).map(([role, n]) => `${role} ${n}`).join(", ")}`).join("; ")}.`);
    }
  }
  if (r.cue?.passages) {
    const p = r.cue.passages;
    out.push("");
    out.push("## The cue's passages, before and after");
    out.push("");
    out.push(`The life also holds ${p.longRows} long journals of 800 to 1,500 characters in which one sentence answers a question and the rest is about nothing in the life (\`long_fact\`; the question carries most of that sentence's words and no rare name). The real night pass (\`runCuePassages\`) made ${p.night.passages} passages for ${p.night.rows} rows in ${p.night.ms} ms (${p.night.documentTexts} texts to the embedder in ${p.night.documentCalls} calls${p.night.skipped ? `, ${p.night.skipped} rows left` : ""}; each long row has ${p.meanPassagesPerLongRow === null ? "-" : p.meanPassagesPerLongRow.toFixed(1)} passages on average). The same questions are asked with passages off (**before**: a row is scored by its own cosine) and on (**after**: the better of that and its best passage's), the hubs in place.`);
    for (const mode of ["embedding", "words-only"] as const) {
      out.push("");
      out.push(`${mode}, all questions:`);
      out.push("");
      out.push(table(["setting", ...GATE_HEAD.slice(1)], p.variants.map((v) => [v.name, ...gateRow(v.name, v.sides.find((x) => x.mode === mode)!.overall).slice(1)])));
      const have = p.variants.filter((v) => v.sides.find((x) => x.mode === mode)!.byKind.long_fact);
      if (have.length) {
        out.push("");
        out.push(`${mode}, \`long_fact\` (the questions a long journal answers):`);
        out.push("");
        out.push(table(["setting", ...GATE_HEAD.slice(1)], have.map((v) => [v.name, ...gateRow(v.name, v.sides.find((x) => x.mode === mode)!.byKind.long_fact).slice(1)])));
      }
      out.push("");
      out.push(`Lines shown by kind of memory, ${mode}: ${p.variants.map((v) => `${v.name}: ${Object.entries(v.sides.find((x) => x.mode === mode)!.linesByRole).sort((a, b) => b[1] - a[1]).map(([role, n]) => `${role} ${n}`).join(", ")}`).join("; ")}.`);
    }
  }
  if (r.drift) {
    const d = r.drift;
    out.push("");
    out.push("## Drift");
    out.push("");
    out.push(`${d.options.sessions} sessions, each writing ${d.options.perSession} new memories in the same topics, then asking the same ${d.questions} early questions again with the real mind_search. ${d.collapsed ? "**Collapsed**" : "Held"}: recall@3 ended at ${pct(d.retained)} of where it began (the bar is ${pct(d.options.tolerance)}).`);
    out.push("");
    out.push(table(["session", "memories", "recall@1", "recall@3", "MRR", "new rows found (top 3)"], d.points.map((p) => [String(p.session), String(p.memories), pct(p.recall1), pct(p.recall3), num(p.mrr), pct(p.freshRecall3)])));
  }
  out.push("");
  out.push("## Parameters");
  out.push("");
  out.push(table(["set", "what it changes", "composite weights", "rrf k", "lanes", "floor", "gate overrides"], r.sets.map((s) => {
    const p = s.params;
    const w = p.scoring ? `${p.scoring.alpha}/${p.scoring.beta}/${p.scoring.gamma}/${p.scoring.delta}` : "shipped";
    return [s.name, s.description, w, String(p.rrfK ?? "shipped"), p.lanes ?? "both", p.floor !== undefined ? String(p.floor) : "0", p.gate ? JSON.stringify(p.gate) : "-"];
  }), true));
  out.push("");
  out.push("## What this run could not reach");
  out.push("");
  for (const line of m.notReached) out.push(`- ${line}`);
  out.push("");
  return out.join("\n");
}
