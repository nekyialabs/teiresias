/**
 * Bring observations an older rule retired ("superseded") back as "possible supersede" offers in the mind's own
 * ritual_tend, a small batch at a time, on the mind's word. scripts/maintenance/lib/reoffer-supersede.ts says what it
 * writes; docs/supersede-check.md, "Bringing some back as offers", says when to use it.
 *
 * A dry run unless --apply. --mind is required. --apply also needs --expect (the old ids the dry run listed, in its
 * order, so what is applied is what was looked at) and --log FILE (one JSON line per write is appended there after the
 * run commits). The run is one transaction, and it refuses a batch that would put the pending queue over its cap.
 *
 *   npx tsx scripts/maintenance/reoffer-supersede.ts --mind WREN --ids 60,72,79
 *   npx tsx scripts/maintenance/reoffer-supersede.ts --mind WREN --ids 9845 --next 9
 *   npx tsx scripts/maintenance/reoffer-supersede.ts --mind WREN --ids 60,72,79 --apply --expect 60,72,79 --log reoffer.jsonl
 *   ... --home DIR | --installed       an installed house (as check-supersede.ts)
 *
 * --ids: old (retired) observation ids, offered in the order given. --next N: N more, chosen as long pairs with word
 * overlap under 0.3 first, then the other long pairs, then short ones, oldest retired first within each. It prints ids,
 * lengths, dates, overlap and similarity, never a memory's words. Exit code 0 when done (or dry run), 1 when refused or failed.
 */

import { appendFileSync } from "node:fs";
import { realpathSync } from "node:fs";
import { applyReoffer, planReofferReadOnly, renderReofferPlan, type ReofferWrite } from "./lib/reoffer-supersede";
import { withScriptMinds } from "./lib/mind-source";

const USAGE = "usage: npx tsx scripts/maintenance/reoffer-supersede.ts --mind SLUG [--ids A,B,...] [--next N] [--apply --expect A,B,... --log FILE] [--installed | --home DIR]";

function value(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  if (v === undefined || v.startsWith("--")) throw new Error(`${name} needs a value. Nothing was changed. ${USAGE}`);
  return v;
}

export function idList(raw: string | undefined, name: string): number[] {
  if (raw === undefined) return [];
  const ids = raw.split(",").map((s) => s.trim()).filter(Boolean).map(Number);
  if (!ids.length || ids.some((n) => !Number.isInteger(n) || n <= 0)) throw new Error(`${name} takes observation ids separated by commas. Nothing was changed.`);
  return ids;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const only = value(argv, "--mind")?.toUpperCase();
  if (!only) throw new Error(`--mind is required. Nothing was changed. ${USAGE}`);
  const ids = idList(value(argv, "--ids"), "--ids");
  const nextRaw = value(argv, "--next");
  const next = nextRaw === undefined ? 0 : Number(nextRaw);
  if (!Number.isInteger(next) || next < 0) throw new Error("--next takes a whole number. Nothing was changed.");
  if (!ids.length && !next) throw new Error(`name pairs with --ids, or ask for --next N. Nothing was changed. ${USAGE}`);
  const apply = argv.includes("--apply");
  const expectRaw = value(argv, "--expect");
  const logFile = value(argv, "--log");
  if (apply && (expectRaw === undefined || !logFile)) throw new Error("--apply needs --expect (the ids the dry run listed) and --log FILE. Nothing was changed.");
  const expected = apply ? idList(expectRaw, "--expect") : null;

  await withScriptMinds({ home: value(argv, "--home"), installed: argv.includes("--installed"), scriptPath: process.argv[1] ? realpathSync(process.argv[1]) : process.cwd(), purpose: "reoffer-supersede" }, async (minds) => {
    const mind = minds.find((m) => m.slug === only);
    if (!mind) throw new Error(`no mind ${only} is configured on this runtime. Nothing was changed.`);
    if (!apply) {
      const plan = await planReofferReadOnly(mind.env, ids, next);
      console.log(renderReofferPlan(mind.slug, plan, false));
      if (plan.pairs.length) console.log(`\nTo apply exactly these: --apply --expect ${plan.pairs.map((p) => p.old_id).join(",")} --log FILE`);
      if (plan.refused) process.exitCode = 1;
      return;
    }
    const written: ReofferWrite[] = [];
    const plan = await applyReoffer(mind.env, mind.slug, ids, next, expected, (w) => {
      written.push(w);
      appendFileSync(logFile!, `${JSON.stringify(w)}\n`, { mode: 0o600 });
    });
    console.log(renderReofferPlan(mind.slug, plan, !plan.refused));
    if (plan.refused) { process.exitCode = 1; return; }
    console.log(`\n${written.length} writes, logged to ${logFile}: ${written.filter((w) => w.write === "unretire").length} brought back, ${written.filter((w) => w.write === "offer").length} offers.`);
  });
}

if (process.argv[1] && /reoffer-supersede\.(ts|mjs|js)$/.test(process.argv[1])) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
