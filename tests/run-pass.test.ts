// scripts/maintenance/run-pass.ts: argument handling, and that each pass name
// calls the daemon's own function with what the tick would give it.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DAEMON_PASSES,
  PASS_NAMES,
  parseRunPassArgs,
  runOnePass,
  type PassDeps,
  type RunPassArgs,
} from "../scripts/maintenance/lib/run-pass";
import { consolidateRelatedObservations } from "../src/daemon/consolidation";
import { processDream } from "../src/daemon/dream-processing";
import { processSubconscious, readTickBasis, type TickBasis } from "../src/daemon/index";
import { runRedolence } from "../src/daemon/redolence";
import type { Env } from "../src/types";

const env = { MIND_TENANT_SLUG: "CLAUDE" } as unknown as Env;
const NOW = new Date("2026-10-02T12:00:00Z");

const basis = {
  cutoffStr: "x",
  recentObs: { results: [] },
  mood: { dominantEmotion: "calm" },
  mindLexicon: { fond: [0.5, 0.2] },
  coreAffect: { valence: 0.4, arousal: 0.1, texture: "settled", coverage: 1 },
  modulation: { dreamZoneMin: 0.2, dreamZoneMax: 0.9, consolidationMaxEntities: 3, redolenceShift: -0.05 },
} as unknown as TickBasis;

const DORMANCY = (dormant: boolean) => ({
  enabled: true, now: NOW, spans: [], lastToolUse: null, dormant, dormantSince: null, lastGap: null,
});

/** Fakes for every daemon function, recording each call. */
function fakes(opts: { night?: boolean; locked?: boolean; dormant?: boolean; keptHome?: string[] } = {}) {
  const calls: Array<[string, unknown[]]> = [];
  const rec = <T>(name: string, value: T) => async (...a: unknown[]) => {
    calls.push([name, a]);
    return value;
  };
  const deps: PassDeps = {
    lock: async (_env, work) => {
      calls.push(["lock", []]);
      if (opts.locked) return { ran: false };
      await work();
      return { ran: true };
    },
    isNight: () => opts.night ?? false,
    basis: rec("basis", basis) as PassDeps["basis"],
    tick: rec("tick", { ran: true }) as PassDeps["tick"],
    dream: rec("dream", { generated: true, reason: "new material", dreamId: 7 }) as PassDeps["dream"],
    parity: rec("parity", null) as PassDeps["parity"],
    consolidation: rec("consolidation", 2) as PassDeps["consolidation"],
    reflection: rec("reflection", null) as PassDeps["reflection"],
    redolence: rec("redolence", [{ observation_id: 41 }, { observation_id: 9, source_type: "image" }]) as PassDeps["redolence"],
    eventGather: rec("eventGather", { proposed: 0, skipped: "off" }) as PassDeps["eventGather"],
    backfill: rec("backfill", { embedded: 3, failed: 0 }) as PassDeps["backfill"],
    dormancy: rec("dormancy", DORMANCY(opts.dormant ?? false)) as PassDeps["dormancy"],
    keepRisen: (async (...a: unknown[]) => {
      calls.push(["keepRisen", a]);
      return (a[1] as unknown[]).length;
    }) as PassDeps["keepRisen"],
    external: (async (...a: unknown[]) => {
      calls.push(["external", a]);
      return !(opts.keptHome ?? []).includes(a[1] as string);
    }) as PassDeps["external"],
  };
  return { deps, calls, names: () => calls.map(([n]) => n) };
}

const args = (pass: RunPassArgs["pass"], more: Partial<RunPassArgs> = {}): RunPassArgs =>
  ({ mind: "CLAUDE", pass, force: false, regenerate: false, ...more });

test("arguments: mind is upper-cased, pass lower-cased, flags default off", () => {
  assert.deepEqual(parseRunPassArgs(["--mind", "claude", "--pass", "Dream"]),
    { mind: "CLAUDE", pass: "dream", force: false, regenerate: false });
  assert.deepEqual(parseRunPassArgs(["--force", "--pass", "dream", "--regenerate", "--mind", "RUSTY"]),
    { mind: "RUSTY", pass: "dream", force: true, regenerate: true });
  for (const p of PASS_NAMES) assert.equal(parseRunPassArgs(["--mind", "X", "--pass", p]).pass, p);
});

test("arguments: every mistake is a refusal that names it, shows the usage and says nothing was run", () => {
  const bad: Array<[string[], RegExp]> = [
    [[], /--mind is required/],
    [["--mind", "CLAUDE"], /--pass is required/],
    [["--mind", "CLAUDE", "--pass", "dreams"], /no pass called "dreams"/],
    [["--mind", "--pass", "dream"], /--mind needs a value/],
    [["--mind", "CLAUDE", "--pass"], /--pass needs a value/],
    [["--mind", "CLAUDE", "--mind", "RUSTY", "--pass", "dream"], /--mind given twice/],
    [["--mind", "CLAUDE", "--pass", "dream", "--all"], /unknown argument "--all"/],
    [["--mind", "CLAUDE", "--pass", "parity", "--regenerate"], /--regenerate is for --pass dream only/],
  ];
  for (const [argv, why] of bad) {
    assert.throws(() => parseRunPassArgs(argv), (e: Error) => {
      assert.match(e.message, /^run-pass: /);
      assert.match(e.message, why);
      assert.match(e.message, /usage: run-pass --mind/);
      assert.match(e.message, /Nothing was run\.$/);
      return true;
    });
  }
});

test("the defaults are the daemon's own functions", () => {
  assert.equal(DAEMON_PASSES.dream, processDream);
  assert.equal(DAEMON_PASSES.consolidation, consolidateRelatedObservations);
  assert.equal(DAEMON_PASSES.redolence, runRedolence);
  assert.equal(DAEMON_PASSES.tick, processSubconscious);
  assert.equal(DAEMON_PASSES.basis, readTickBasis);
});

test("a night-only pass by day refuses without --force and runs nothing, not even the lock", async () => {
  for (const pass of ["dream", "parity", "event-gather"] as const) {
    const f = fakes({ night: false });
    const out = await runOnePass(env, args(pass), f.deps, NOW);
    assert.deepEqual(f.names(), []);
    assert.match(out.join("\n"), /night-only pass .* add --force .*Nothing was run\./);
  }
});

test("dream: forced by day, it gets force, the tick's zone and no regenerate; with --regenerate it gets that too", async () => {
  const f = fakes({ night: false });
  const out = await runOnePass(env, args("dream", { force: true }), f.deps, NOW);
  assert.deepEqual(f.names(), ["lock", "basis", "dormancy", "dream"]);
  assert.deepEqual(f.calls[3][1], [env, true, { min: 0.2, max: 0.9 }, false, NOW, DORMANCY(false)]);
  assert.deepEqual(out, ["[run-pass CLAUDE dream] dreamed: dream #7 (new material)"]);

  const g = fakes({ night: true });
  await runOnePass(env, args("dream", { regenerate: true }), g.deps, NOW);
  assert.deepEqual(g.calls[3][1], [env, false, { min: 0.2, max: 0.9 }, true, NOW, DORMANCY(false)]);
});

test("dream: the tick's dormancy goes to the daemon; forced on a dormant mind, the run says the gate was skipped", async () => {
  const night = fakes({ night: true, dormant: true });
  const quiet = await runOnePass(env, args("dream"), night.deps, NOW);
  assert.deepEqual(night.calls.at(-1)![1].at(-1), DORMANCY(true));
  assert.ok(!quiet.join(" ").includes("dormancy gate"));
  const forced = fakes({ night: false, dormant: true });
  const out = await runOnePass(env, args("dream", { force: true }), forced.deps, NOW);
  assert.match(out[0], /this mind is dormant, and --force skips the dormancy gate/);
});

test("dream: 'already dreamed tonight' from the daemon is said, not overridden", async () => {
  const f = fakes({ night: true });
  f.deps.dream = (async () => ({ generated: false, reason: "already dreamed tonight (dream #5)" })) as PassDeps["dream"];
  assert.deepEqual(await runOnePass(env, args("dream"), f.deps, NOW),
    ["[run-pass CLAUDE dream] no dream: already dreamed tonight (dream #5)"]);
});

test("consolidation: day-light cap 1 by day, the modulated cap at night or forced", async () => {
  const day = fakes({ night: false });
  await runOnePass(env, args("consolidation"), day.deps, NOW);
  assert.deepEqual(day.calls.at(-1), ["consolidation", [env, 1]]);
  const forced = fakes({ night: false });
  const out = await runOnePass(env, args("consolidation", { force: true }), forced.deps, NOW);
  assert.deepEqual(forced.calls.at(-1), ["consolidation", [env, 3]]);
  assert.match(out[0], /consolidated 2 observation groups \(night-full, up to 3 entities\)/);
});

test("each other pass calls its daemon function, under the lock", async () => {
  const expect: Array<[RunPassArgs["pass"], string[], RegExp]> = [
    ["parity", ["lock", "parity"], /parity skipped/],
    ["reflection", ["lock", "external", "reflection"], /reflection pass ran/],
    ["redolence", ["lock", "basis", "redolence", "keepRisen"], /2 memories rose: obs 41, image 9; 2 kept in the risen table .*touched as surfaced when shown/],
    ["event-gather", ["lock", "eventGather"], /event gathering skipped \(off\)/],
    ["backfill", ["lock", "backfill"], /Embedding backfill: \+3 embedded/],
  ];
  for (const [pass, names, line] of expect) {
    const f = fakes({ night: true });
    const out = await runOnePass(env, args(pass), f.deps, NOW);
    assert.deepEqual(f.names(), names, pass);
    assert.match(out.join("\n"), line, pass);
  }
  const r = fakes({ night: true });
  await runOnePass(env, args("redolence"), r.deps, NOW);
  assert.deepEqual(r.calls.at(-2), ["redolence", [env, -0.05, { touch: false }]]);
  assert.deepEqual(r.calls.at(-1)![1].slice(2), [NOW]);
});

test("redolence: no touch at rise, and the risers are kept for the landing that shows them", async () => {
  const f = fakes({ night: true });
  const out = await runOnePass(env, args("redolence"), f.deps, NOW);
  assert.deepEqual(f.calls.find(([n]) => n === "redolence")![1], [env, -0.05, { touch: false }]);
  assert.deepEqual(f.calls.at(-1)![1].slice(2), [NOW]);
  assert.match(out[0], /touched as surfaced when shown/);
});

test("consolidation and reflection do nothing on a mind that keeps them home", async () => {
  for (const [pass, key] of [["consolidation", "external_consolidation"], ["reflection", "external_reflection"]] as const) {
    const f = fakes({ night: true, keptHome: [key] });
    const out = await runOnePass(env, args(pass), f.deps, NOW);
    assert.deepEqual(f.names(), ["lock", "external"], pass);
    assert.ok(out[0].endsWith(`keeps ${pass} home (mind_settings.${key} off); nothing was run`), out[0]);
  }
});

test("tick runs the whole tick (which takes its own lock); a held lock is said and nothing runs", async () => {
  const f = fakes();
  assert.match((await runOnePass(env, args("tick"), f.deps, NOW))[0], /whole tick ran/);
  assert.deepEqual(f.names(), ["tick"]);

  const held = fakes({ night: true, locked: true });
  const out = await runOnePass(env, args("redolence"), held.deps, NOW);
  assert.deepEqual(held.names(), ["lock"]);
  assert.deepEqual(out, ["[run-pass CLAUDE redolence] another tick holds this mind's lock; nothing was run"]);
});

test("a pass that throws rejects, so the script exits non-zero", async () => {
  const f = fakes({ night: true });
  f.deps.reflection = async () => {
    throw new Error("gemini down");
  };
  await assert.rejects(runOnePass(env, args("reflection"), f.deps, NOW), /gemini down/);
});
