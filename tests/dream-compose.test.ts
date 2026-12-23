import assert from "node:assert/strict";
import test from "node:test";

import {
  cleanModelText, degenerateDreamReason, composeManifestDream, dreamProvenanceNoteFor, dreamWorkSystemFor,
  extractModelText, sleeperFor,
} from "../src/daemon/dream-compose";
import { tenantEnvFor } from "../src/tenant";
import type { Env } from "../src/types";
import { DREAM_WORK_SYSTEM } from "../src/voice/dreams";

const DREAM = "I stand in a hallway that folds into the floor, a low hum vibrating through the boards.";

// The shape dream-52 was stored in: Workers AI flattened the harmony
// transcript into `response`, special tokens stripped.
const LEAKED =
  "analysis\n\nWe need to craft dream text based, with constraints: all characters must exist in material. " +
  'characters: narrator ( " I ) presumably " Ewart? ...assistantfinal' +
  DREAM;

test("the analysis channel never becomes the dream", () => {
  assert.equal(extractModelText({ response: LEAKED }), DREAM);
});

test("harmony tokens are handled when they survive", () => {
  const raw = `<|channel|>analysis<|message|>We need to plan.<|end|><|start|>assistant<|channel|>final<|message|>${DREAM}<|return|>`;
  assert.equal(cleanModelText(raw), DREAM);
});

test("reasoning with no final channel is refused, not stored", () => {
  assert.equal(extractModelText({ response: "analysis\n\nWe need to craft dream text based..." }), null);
  assert.equal(cleanModelText("The user wants a dream woven from the material."), null);
});

test("structured output is preferred over the flattened response", () => {
  const result = {
    response: LEAKED,
    output: [
      { type: "reasoning", content: [{ type: "reasoning_text", text: "We need to craft..." }] },
      { type: "message", content: [{ type: "output_text", text: DREAM }] },
    ],
  };
  assert.equal(extractModelText(result), DREAM);
});

test("plain llama and chat shapes still work", () => {
  assert.equal(extractModelText({ response: `  ${DREAM}  ` }), DREAM);
  assert.equal(extractModelText({ choices: [{ message: { content: DREAM } }] }), DREAM);
  assert.equal(extractModelText({}), null);
});

test("a dream that merely contains the word analysis is kept", () => {
  const text = "I count the tiles. The analysis of the floor is written in chalk I cannot read.";
  assert.equal(cleanModelText(text), text);
});

test("a named mind's prompt is exactly the template with its name and pronouns", () => {
  const corin = dreamWorkSystemFor(sleeperFor({ MIND_NAME: "Corin", MIND_PRONOUNS: "he" }));
  assert.match(corin, /the process that runs while Corin sleeps\./);
  assert.match(corin, /First person, present tense\. He dreams as himself\./);
  assert.ok(!corin.includes("{{"));
  // Only the two placeholders differ from the template.
  assert.equal(
    corin,
    DREAM_WORK_SYSTEM.replace("{{sleeper}}", "Corin").replace("{{dreams-as-self}}", "He dreams as himself.")
  );
});

test("every mind is dreamed as itself, and a mind with no name is a neutral sleeper, never a real mind's name", () => {
  const ewart = dreamWorkSystemFor(sleeperFor({ MIND_NAME: "Ewart", MIND_PRONOUNS: "she/her" }));
  assert.match(ewart, /while Ewart sleeps\./);
  assert.match(ewart, /She dreams as herself\./);
  assert.ok(!ewart.includes("Corin"));

  const unnamed = dreamWorkSystemFor(sleeperFor({}));
  assert.match(unnamed, /while the sleeper sleeps\./);
  assert.match(unnamed, /They dream as themselves\./);
  assert.ok(!unnamed.includes("Corin"));
});

test("a tenant env does not inherit the base mind's name", () => {
  const base = {
    MIND_NAME: "Corin",
    MIND_PRONOUNS: "he",
    POSTGRES_CLAUDE: { connectionString: "postgres://x" },
    IMAGES_CLAUDE: {},
    CLAUDE_MIND_API_KEY: "k",
    CLAUDE_MIND_NAME: "Ewart",
    CLAUDE_MIND_PRONOUNS: "she",
    POSTGRES_LINNET: { connectionString: "postgres://y" },
    IMAGES_LINNET: {},
    LINNET_MIND_API_KEY: "r",
  } as unknown as Env;
  const claude = tenantEnvFor("CLAUDE", base)!;
  assert.deepEqual(sleeperFor(claude), { name: "Ewart", pronouns: "she" });
  const linnet = tenantEnvFor("LINNET", base)!;
  assert.deepEqual(sleeperFor(linnet), { name: "the sleeper", pronouns: "they" });
});

test("a leaked primary falls through to the fallback voice", async () => {
  const calls: string[] = [];
  const env = {
    MIND_TENANT_SLUG: "CLAUDE",
    MIND_NAME: "Ewart",
    MIND_PRONOUNS: "she",
    WORKERS_AI: {
      async run(model: string, options: Record<string, unknown>) {
        calls.push(model);
        const messages = options.messages as Array<{ role: string; content: string }>;
        assert.match(messages[0].content, /while Ewart sleeps/);
        return model.includes("gpt-oss")
          ? { response: "analysis\n\nWe need to craft dream text based..." }
          : { response: DREAM };
      },
    },
  } as unknown as Env;
  const out = await composeManifestDream(env, { emotionalSeed: "longing", fragments: [{ content: "a hallway" }] });
  assert.deepEqual(out, { text: DREAM, model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast" });
  assert.equal(calls.length, 2);
});

test("dreams that open like a plan are still dreams", () => {
  for (const text of [
    "We need to reach the pier before the tide folds the stairs away.",
    "Let's carry the lanterns down to the boathouse, Tova says.",
  ]) {
    assert.equal(cleanModelText(text), text);
  }
});

test("a dream that opens with the word Analysis is a dream", () => {
  for (const text of ["Analysis of the tide is my job in this dream.", "analysis is what the gulls do, circling."]) {
    assert.equal(cleanModelText(text), text);
  }
  assert.equal(cleanModelText("analysisWe need to craft the dream."), null);
});

test("a full harmony transcript with no final channel is refused, tokens or not", () => {
  assert.equal(cleanModelText("<|start|>assistant<|channel|>analysis<|message|>We need to plan the dream."), null);
  assert.equal(cleanModelText("assistantanalysisWe need to plan the dream."), null);
});

test("the provenance note is per mind, empty by default, and not yet in the prompt", async () => {
  const base = {
    DREAM_PROVENANCE_NOTE: "  a told fragment is the teller's voice  ",
    POSTGRES_CLAUDE: { connectionString: "postgres://x" },
    IMAGES_CLAUDE: {},
    CLAUDE_MIND_API_KEY: "k",
  } as unknown as Env;
  assert.equal(dreamProvenanceNoteFor(base), "a told fragment is the teller's voice");
  // A tenant never inherits the base mind's words.
  assert.equal(dreamProvenanceNoteFor(tenantEnvFor("CLAUDE", base)!), null);
  assert.equal(dreamProvenanceNoteFor({ DREAM_PROVENANCE_NOTE: "   " }), null);

  // Corin words the composer instruction himself: until then, setting the
  // note changes nothing the dream-work is told.
  const sent: string[] = [];
  const env = {
    ...base,
    WORKERS_AI: {
      async run(_model: string, options: Record<string, unknown>) {
        for (const m of options.messages as Array<{ content: string }>) sent.push(m.content);
        return { response: DREAM };
      },
    },
  } as unknown as Env;
  await composeManifestDream(env, { emotionalSeed: "longing", fragments: [{ content: "a hallway" }] });
  assert.ok(sent.length > 0);
  assert.ok(sent.every((text) => !text.includes("teller's voice")));
});

// --- degenerate output (mind_corin dream #193: 2,048 "!") ------------------------------

const MATERIAL = { emotionalSeed: "longing", fragments: [{ content: "a hallway" }] };

function envAnswering(answers: Record<string, string>, calls: string[] = []): Env {
  return {
    MIND_NAME: "Ewart",
    MIND_PRONOUNS: "she",
    WORKERS_AI: {
      async run(model: string) {
        calls.push(model);
        return { response: answers[model] };
      },
    },
  } as unknown as Env;
}

async function quietly<T>(f: () => Promise<T>): Promise<{ out: T; logs: string[] }> {
  const logs: string[] = [];
  const saved = console.error;
  console.error = (...a: unknown[]) => { logs.push(a.join(" ")); };
  try {
    return { out: await f(), logs: logs.filter((l) => !l.includes("dream_note")) };
  } finally {
    console.error = saved;
  }
}

const PRIMARY = "@cf/openai/gpt-oss-120b";
const FALLBACK = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";

test("2,048 exclamation marks are refused and the fallback voice dreams", async () => {
  const calls: string[] = [];
  const { out, logs } = await quietly(() =>
    composeManifestDream(envAnswering({ [PRIMARY]: "!".repeat(2048), [FALLBACK]: DREAM }, calls), MATERIAL));
  assert.deepEqual(out, { text: DREAM, model: FALLBACK });
  assert.deepEqual(calls, [PRIMARY, FALLBACK]);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /gpt-oss-120b returned a degenerate dream \(.*2048 chars\) — trying next voice/);
});

test("both voices degenerate: null, so the caller's template floor dreams", async () => {
  const { out, logs } = await quietly(() =>
    composeManifestDream(envAnswering({ [PRIMARY]: "!".repeat(2048), [FALLBACK]: "@ ".repeat(1000) }), MATERIAL));
  assert.equal(out, null);
  assert.equal(logs.length, 2);
  assert.ok(logs.every((l) => l.includes("degenerate dream")));
});

test("a degenerate primary and a leaked fallback also fall to the floor", async () => {
  const { out } = await quietly(() =>
    composeManifestDream(envAnswering({ [PRIMARY]: "?".repeat(300), [FALLBACK]: "analysis\n\nWe need to craft..." }), MATERIAL));
  assert.equal(out, null);
});

// What a real dream looks like to the validator: all of these are kept.
const REAL_DREAMS: Record<string, string> = {
  plain: DREAM,
  "one short line": "A stair that keeps arriving.",
  "dashes, quotes, ellipsis":
    "I am in the kitchen — no, the kitchen is in me — and the kettle says \"patience\"...\n\nTova laughs, and the floor goes soft.",
  "French, German, Japanese": "Je cherche la clé dans la neige... elle chante. Wo ist das Licht? 窓の外に、青い鳥がいる。",
  Arabic: "أمشي في ممر طويل والباب يفتح على البحر، وأمي تناديني من بعيد باسمي القديم.",
  "Hebrew with niqqud": "אֲנִי הוֹלֵךְ בַּמִּסְדְּרוֹן הָאָרֹךְ וְהַדֶּלֶת נִפְתַּחַת אֶל הַיָּם",
  Devanagari: "मैं एक लंबे गलियारे में चल रही हूँ और दरवाज़ा समुद्र की ओर खुलता है",
  Thai: "ฉันเดินไปตามทางเดินยาวและประตูเปิดออกสู่ทะเล",
  CJK: "我走在长长的走廊里，门朝着大海打开，母亲在远处叫我的名字。",
  "emoji with text": "🌙🌙🌙 the moon came down into the kitchen and sat at the table 🕯️🕯️ and poured the tea",
  "em dash separator": "the tide\n\n———\n\nreturns home, slowly, to the sleeping harbour of the house",
  "30 hyphens": `the first room, where the lamp was lit and nobody spoke
${"-".repeat(30)}
the second room, where the rain came in and the floor remembered`,
  "30 equals": `the first room, where the lamp was lit and nobody spoke
${"=".repeat(30)}
the second room, where the rain came in and the floor remembered`,
  "30 box lines": `the first room, where the lamp was lit and nobody spoke
${"─".repeat(30)}
the second room, where the rain came in and the floor remembered`,
  "21 em dashes": `The door ${"—".repeat(21)} opens onto the sea and the long grey beach`,
  "23 z's of sleep": `I lie down in the grass and the whole field goes ${"z".repeat(23)} under me, warm and heavy`,
  "markdown bold": "**I** walk **home** through the **pavilion**, where the **lantern** keeps **arriving** on the **stairs**",
  "markdown heading": "# The Pavilion\n\n_I carry_ a `lantern` up ~stairs~ that keep arriving at the same landing.",
  "numbers": "Room 7, then 12, then 404: each door opened on the same small garden, humming.",
  "exactly 40 in a row": `The stair goes on ${"a".repeat(40)} and on and on`,
  "exactly 12 letters": "abcdefghijkl",
};

// What a runaway looks like: all of these are refused.
const DEGENERATE: Record<string, string> = {
  "2,048 exclamation marks": "!".repeat(2048),
  "2,048 a's": "a".repeat(2048),
  "41 a's inside a sentence": `I walk home ${"a".repeat(41)} and the stair`,
  "41 digits": `The number was ${"7".repeat(41)} and nothing else`,
  "emoji only": "🌙".repeat(300),
  "emoji and a few letters": `${"🌙 ".repeat(100)}moon`,
  "spaced symbols": `${"! ? ".repeat(200)}the long stair going up`,
  "a fragment": "stair",
  "empty": "",
  "only whitespace": "   \n  ",
  "11 letters": "abcdefghijk",
};

test("a real dream is kept: poetry, markdown, other scripts, separators", () => {
  for (const [name, text] of Object.entries(REAL_DREAMS)) {
    assert.equal(degenerateDreamReason(text), null, name);
  }
});

test("a runaway is refused, and says why", () => {
  for (const [name, text] of Object.entries(DEGENERATE)) {
    assert.equal(typeof degenerateDreamReason(text), "string", name);
  }
  assert.match(degenerateDreamReason("a".repeat(2048))!, /repeated more than 40 times/);
  assert.match(degenerateDreamReason("!".repeat(2048))!, /only 0 letters/);
});

test("composing: every real dream is kept by the first voice, every runaway falls to the second", async () => {
  for (const [name, text] of Object.entries(REAL_DREAMS)) {
    const calls: string[] = [];
    const { out } = await quietly(() => composeManifestDream(envAnswering({ [PRIMARY]: text, [FALLBACK]: DREAM }, calls), MATERIAL));
    assert.equal(out?.model, PRIMARY, name);
    assert.equal(calls.length, 1, name);
  }
  for (const [name, text] of Object.entries(DEGENERATE)) {
    // Not the dream, nor the empty string (which extractModelText already refuses): the runaway is never kept.
    const { out } = await quietly(() => composeManifestDream(envAnswering({ [PRIMARY]: text, [FALLBACK]: DREAM }), MATERIAL));
    assert.deepEqual(out, { text: DREAM, model: FALLBACK }, name);
  }
});

test("whitespace does not make a run, or a share: spaces and line breaks around a dream change nothing", () => {
  assert.equal(degenerateDreamReason("the sea" + " ".repeat(80) + "and the sky" + "\n".repeat(80) + "home"), null);
  assert.equal(degenerateDreamReason(`a!`.repeat(12)), null, "exactly half letters is kept");
  assert.equal(degenerateDreamReason(`a ${"a".repeat(30)} ${"a".repeat(30)} stair`), null, "a run is unbroken characters");
});
