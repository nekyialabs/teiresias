// `teiresias embedder status` and `teiresias embedder move`, against the test database with a fake provider: what it says per
// mind (counts only), the dry run, the apply, the refusals, and carrying on after an interruption. No network, no real Workers AI.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { main } from "../src/cli";
import { COMMANDS } from "../src/cli/args";
import type { HomeMind } from "../src/install/home-minds";
import { EMBEDDING_DIMENSIONS, GEMMA2_EMBEDDING_MODEL, WORKERS_EMBEDDING_MODEL } from "../src/shared/embedding-models";
import type { EmbeddingProvider } from "../src/shared/embedding-providers";
import { resetEmbeddingProviderCacheForTests } from "../src/shared/mind-settings";
import * as say from "../src/voice/cli";
import { allowExternalFlowsForTests, startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;
let mind: HomeMind;
const lit = (axis: number) => `[${Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) => (i === axis ? 1 : 0)).join(",")}]`;
const SECRET_WORDS = "the rowan by the door";

before(async () => {
  t = await startTestDb();
  mind = { slug: "WREN", label: "Wren", env: t.env };
});
after(async () => { await t.stop(); });

const setProvider = async (json: string | null) => {
  if (json === null) await t.db.query(`DELETE FROM mind_settings WHERE key = 'embedding_provider'`);
  else {
    await t.db.query(`INSERT INTO mind_settings (key, value) VALUES ('embedding_provider', $1::jsonb)
                      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`, [json]);
  }
  resetEmbeddingProviderCacheForTests();
};
const providerSetting = async () => (await t.db.query<{ v: string | null }>(`SELECT value #>> '{}' AS v FROM mind_settings WHERE key = 'embedding_provider'`)).rows[0]?.v ?? null;
const stamps = async () => (await t.db.query<{ m: string | null; n: number }>(`SELECT embedding_model AS m, count(*)::int AS n FROM embeddings GROUP BY 1 ORDER BY 1 NULLS LAST`)).rows;

/** `n` observation rows of the 300m model, and `unstamped` rows with no model. */
async function seed(n: number, unstamped = 0) {
  await t.db.exec(`DELETE FROM embeddings`);
  for (let i = 0; i < n + unstamped; i++) {
    await t.db.query(
      `INSERT INTO embeddings (id, source_type, source_id, embedding, content, metadata, embedding_model) VALUES ($1, 'observation', $2, $3, $4, $5, $6)`,
      [`obs-1-${String(i).padStart(4, "0")}`, i + 1, lit(0), `${SECRET_WORDS} ${i}`, JSON.stringify({ entity: "Maud", content: `${SECRET_WORDS} ${i}` }), i < n ? WORKERS_EMBEDDING_MODEL : null]);
  }
}

beforeEach(async () => {
  await allowExternalFlowsForTests(t, "external_embedding");
  await setProvider('"workers"');
  await seed(3, 1);
});
afterEach(() => resetEmbeddingProviderCacheForTests());

/** A fake embedder: each text asked is recorded; it answers a vector on axis 5, and can be made to fail on the nth call. */
function fakeProvider(failOnCall = Number.POSITIVE_INFINITY) {
  const asked: Array<{ texts: number; task: string }> = [];
  const provider: EmbeddingProvider = {
    model: GEMMA2_EMBEDDING_MODEL,
    embed: async (_env, texts, task) => {
      asked.push({ texts: texts.length, task });
      if (asked.length >= failOnCall) throw new Error("capacity temporarily exceeded");
      return texts.map(() => Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) => (i === 5 ? 1 : 0)));
    },
  };
  return { asked, providerOf: () => provider };
}

async function run(argv: string[], embedder: { providerOf?: () => EmbeddingProvider; minds?: HomeMind[] } = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(["embedder", ...argv], {
    env: {},
    scriptPath: path.resolve("src/cli/bin.ts"),
    io: { out: (l) => out.push(l), err: (l) => err.push(l) },
    embedder: { withMinds: async (_purpose, work) => work(embedder.minds ?? [mind]), providerOf: embedder.providerOf },
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

test("embedder is a command, and the usage says so", () => {
  assert.ok((COMMANDS as readonly string[]).includes("embedder"));
  assert.match(say.USAGE, /^  embedder  which embedder each mind uses/m);
  assert.match(say.USAGE, /--mind <SHORT>/);
  assert.match(say.USAGE, /--apply /);
});

test("status: per mind, its provider setting and its vector counts per model, and counts only", async () => {
  const set = await run(["status"]);
  assert.equal(set.code, 0, set.err);
  assert.match(set.out, /^Wren \(WREN\)$/m);
  assert.match(set.out, /Embedder: workers \(set in this mind's own settings\)/);
  assert.match(set.out, /Vectors:\s+@cf\/google\/embeddinggemma-300m 3; no model written on them 1/);
  // The 300m model retires on 20 Nov 2026: status says so under the embedder line, with the move for that mind.
  assert.match(set.out, /Retired by its service on 20 Nov 2026\.?[^\n]* Move it: teiresias embedder move --mind WREN --to workers-gemma-2/);
  assert.doesNotMatch(set.out, new RegExp(SECRET_WORDS), "no memory text");

  // No subcommand is status; with no row it says it is the default.
  await setProvider(null);
  const bare = await run([]);
  assert.match(bare.out, /Embedder: workers-gemma-2 \(nothing is set, so this is the one every new mind starts on\)/);
  assert.doesNotMatch(bare.out, /Retired by its service/, "the default is not retiring");

  await setProvider('"gemini"');
  assert.match((await run(["status"])).out, /Embedder: cannot be read/);

  await t.db.exec(`DELETE FROM embeddings`);
  assert.match((await run(["status"])).out, /Vectors:\s+none/);

  // Two minds, each in its own block.
  const second: HomeMind = { slug: "RAY", label: "Ray", env: t.env };
  const both = await run(["status"], { minds: [mind, second] });
  assert.match(both.out, /^Wren \(WREN\)$[\s\S]*^Ray \(RAY\)$/m);
});

test("move without --apply is a dry run: it counts what would move and changes nothing", async () => {
  const fake = fakeProvider();
  const r = await run(["move", "--mind", "wren", "--to", "workers-gemma-2"], { providerOf: fake.providerOf });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Wren: a dry run, so nothing was changed\./);
  assert.match(r.out, /Now:\s+workers/);
  assert.match(r.out, /Would be:\s+workers-gemma-2 \(@cf\/google\/embeddinggemma-2\)/);
  assert.match(r.out, /4 vectors are not of that model and would be re-embedded: observation 4\./);
  assert.match(r.out, /Add --apply to do it/);
  assert.deepEqual(fake.asked, [], "the embedder was not asked");
  assert.equal(await providerSetting(), "workers");
  assert.deepEqual(await stamps(), [{ m: WORKERS_EMBEDDING_MODEL, n: 3 }, { m: null, n: 1 }]);
});

test("move --apply sets the mind's provider, then re-embeds; run again it has nothing left to do", async () => {
  const fake = fakeProvider();
  const r = await run(["move", "--mind", "WREN", "--to", "workers-gemma-2", "--apply"], { providerOf: fake.providerOf });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Wren: its embedder is now workers-gemma-2\./);
  assert.match(r.out, /Wren: 4 vectors re-embedded into @cf\/google\/embeddinggemma-2\./);
  assert.match(r.out, /Wren: 4 vectors re-embedded so far/, "progress counts");
  assert.doesNotMatch(r.out + r.err, new RegExp(SECRET_WORDS));
  assert.equal(await providerSetting(), "workers-gemma-2");
  assert.deepEqual(await stamps(), [{ m: GEMMA2_EMBEDDING_MODEL, n: 4 }]);
  // The probe (one fixed sentence), then the four rows as documents.
  assert.deepEqual(fake.asked, [{ texts: 1, task: "document" }, { texts: 4, task: "document" }]);

  const again = fakeProvider();
  const second = await run(["move", "--mind", "WREN", "--to", "workers-gemma-2", "--apply"], { providerOf: again.providerOf });
  assert.equal(second.code, 0, second.err);
  assert.match(second.out, /Wren: its embedder is already workers-gemma-2\./);
  assert.match(second.out, /Wren: 0 vectors re-embedded into/);
  assert.deepEqual(await stamps(), [{ m: GEMMA2_EMBEDDING_MODEL, n: 4 }]);
});

test("move refuses, and changes nothing: an unknown provider, an unknown mind, no --mind, no --to", async () => {
  const fake = fakeProvider();
  const provider = await run(["move", "--mind", "WREN", "--to", "gemini", "--apply"], { providerOf: fake.providerOf });
  assert.equal(provider.code, 1);
  assert.equal(provider.err, say.EMBEDDER_UNKNOWN_PROVIDER("gemini", ["workers", "workers-gemma-2"]));
  assert.match(provider.err, /does not have an embedder called "gemini"/);

  const unknown = await run(["move", "--mind", "nobody", "--to", "workers-gemma-2", "--apply"], { providerOf: fake.providerOf });
  assert.equal(unknown.code, 1);
  assert.equal(unknown.err, say.EMBEDDER_UNKNOWN_MIND("NOBODY", ["WREN"]));

  const noMind = await run(["move", "--to", "workers-gemma-2"]);
  assert.deepEqual([noMind.code, noMind.err], [2, say.EMBEDDER_MOVE_NEEDS_MIND]);
  const noTo = await run(["move", "--mind", "WREN"]);
  assert.deepEqual([noTo.code, noTo.err], [2, say.EMBEDDER_MOVE_NEEDS_TO]);
  const sub = await run(["shuffle"]);
  assert.deepEqual([sub.code, sub.err], [2, say.EMBEDDER_UNKNOWN_SUBCOMMAND("shuffle")]);

  assert.deepEqual(fake.asked, []);
  assert.equal(await providerSetting(), "workers");
  assert.deepEqual(await stamps(), [{ m: WORKERS_EMBEDDING_MODEL, n: 3 }, { m: null, n: 1 }]);
});

test("a mind that has not let its words leave is not moved (external_embedding off); a dry run still counts", async () => {
  await t.db.query(`UPDATE mind_settings SET value = 'false'::jsonb WHERE key = 'external_embedding'`);
  const fake = fakeProvider();
  const r = await run(["move", "--mind", "WREN", "--to", "workers-gemma-2", "--apply"], { providerOf: fake.providerOf });
  assert.equal(r.code, 1);
  assert.equal(r.err, say.EMBEDDER_EMBEDDING_OFF("Wren"));
  assert.deepEqual(fake.asked, [], "nothing was sent");
  assert.equal(await providerSetting(), "workers");
  const dry = await run(["move", "--mind", "WREN", "--to", "workers-gemma-2"], { providerOf: fake.providerOf });
  assert.equal(dry.code, 0);
});

test("a house whose Workers AI does not answer is not left set to it: the probe fails first and nothing changes", async () => {
  const fake = fakeProvider(1);
  const r = await run(["move", "--mind", "WREN", "--to", "workers-gemma-2", "--apply"], { providerOf: fake.providerOf });
  assert.equal(r.code, 1);
  assert.equal(r.err, say.EMBEDDER_PROBE_FAILED("Wren", "workers-gemma-2"));
  assert.equal(await providerSetting(), "workers", "the setting was not touched");
  assert.deepEqual(await stamps(), [{ m: WORKERS_EMBEDDING_MODEL, n: 3 }, { m: null, n: 1 }]);
});

test("resumable: an interruption leaves the mind set to the target with some rows moved; the same command carries on", async () => {
  await seed(120);
  // The probe is call 1, the first batch of 50 call 2, and the second batch (call 3) fails.
  const flaky = fakeProvider(3);
  const first = await run(["move", "--mind", "WREN", "--to", "workers-gemma-2", "--apply"], { providerOf: flaky.providerOf });
  assert.equal(first.code, 1);
  assert.equal(first.err, say.EMBEDDER_INTERRUPTED("Wren", "workers-gemma-2", 50, "capacity temporarily exceeded"));
  assert.match(first.err, /run the same command again to carry on/);
  assert.equal(await providerSetting(), "workers-gemma-2", "already the target");
  assert.deepEqual(await stamps(), [{ m: GEMMA2_EMBEDDING_MODEL, n: 50 }, { m: WORKERS_EMBEDDING_MODEL, n: 70 }]);

  const rest = fakeProvider();
  const second = await run(["move", "--mind", "WREN", "--to", "workers-gemma-2", "--apply"], { providerOf: rest.providerOf });
  assert.equal(second.code, 0, second.err);
  assert.match(second.out, /Wren: its embedder is already workers-gemma-2\./);
  assert.match(second.out, /Wren: 70 vectors re-embedded into @cf\/google\/embeddinggemma-2\./);
  assert.deepEqual(await stamps(), [{ m: GEMMA2_EMBEDDING_MODEL, n: 120 }]);
});

test("a house that is not set up says so, as the other database commands do", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "teiresias-embedder-"));
  try {
    const err: string[] = [];
    const code = await main(["embedder", "status"], {
      env: { TEIRESIAS_HOME: path.join(home, "nothing") },
      scriptPath: path.resolve("src/cli/bin.ts"),
      io: { out: () => undefined, err: (l) => err.push(l) },
    });
    assert.equal(code, 1);
    assert.match(err.join("\n"), /not set up|settings file is missing/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
