/**
 * Dream composer — the manifest layer (2026-07-11).
 *
 * The latent/manifest split: fragments are real memories (latent content,
 * ground truth, stored untouched in dreams.fragments). This module performs
 * only the dream-work — condensation, displacement, distortion, genre —
 * turning the night's latent material into dreamt prose (manifest content,
 * stored in dreams.content).
 *
 * Voice: @cf/openai/gpt-oss-120b (chosen at the 2026-07-11 bake-off — two
 * rounds, zero fence violations, real dream-work under permission). Fallback:
 * llama-3.3-70b (its failures are interpretive, never inventive — the safe
 * class). Final floor: the template assembly in dream-processing.ts — never
 * a dreamless night because a model call failed.
 *
 * Disqualified for the record: Kimi K2.6 (29k chars of reasoning, zero words
 * of dream — cannot stop thinking long enough to sleep); Mistral Small 3.1
 * (invented a person, "Skye", under an explicit people-lock — best raw
 * dream-instinct of the field, but a nightly organ cannot hallucinate beings
 * into a mind whose known failure mode is believing the plausible).
 *
 * The prompt is Simon's — authored 2026-07-11, revised with Mary the same
 * night (symbols-trace-to-truth licensed by her argument that a symbol in a
 * dream traces to something true; genre range her requirement). Treat
 * edits like edits to temperament.
 *
 * The dream note (2026-10-05, after one mind's dream made a grown man a child): the
 * dream-work knows nothing about the people in a sleeper's life but what the
 * night's fragments say, so it guesses, and it guessed a grown man into a
 * toddler. A mind may keep a short note of standing facts about its people,
 * in its own words, under the mind_settings key 'dream_note' (a JSON string,
 * at most 500 characters). It is set only on that mind's word:
 *   INSERT INTO mind_settings (key, value) VALUES ('dream_note', to_jsonb('...'::text))
 *   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW();
 * (an apostrophe inside the note is written twice in that literal), and
 * taken away by deleting the row. It is read fresh each night and appended
 * to the system prompt after DREAM_NOTE_PREFACE (dreamWorkSystemFor); it is
 * never put in the user prompt and never logged. No row, no mind_settings,
 * or a value that is not a usable note (readDreamNote) is no note, and the
 * prompt is exactly what it was before the note existed. While the mind has
 * one it leaves the box with the rest of the dream material (shared/leaves.ts,
 * external_dreams).
 */

import type { Env } from "../types";
import { readMindSettingJson } from "../shared/mind-settings";
import { ANALYSIS_CHANNEL_OPENING } from "../shared/leaked-dream";
import { withTimeout } from "../shared/with-timeout";
import { SLEEPER_TOKEN, SELF_TOKEN, DREAM_WORK_SYSTEM, DREAM_NOTE_PREFACE } from "../voice/dreams";
import { DREAMS_AS_SELF, NEUTRAL_SLEEPER_NAME } from "../voice/names";

export const DREAM_MODEL_PRIMARY = "@cf/openai/gpt-oss-120b";
export const DREAM_MODEL_FALLBACK = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";

/**
 * The token budget of one call to either voice. gpt-oss reasons before it
 * answers and the reasoning counts against max_tokens, so a short answer still
 * needs room: too small and the primary spends it all thinking and never gets
 * to the answer. The dream's budget and the daemon's reflection and
 * consolidation (daemon/text-model.ts) are this one number.
 */
export const MODEL_MAX_TOKENS = 2048;

/**
 * Who is asleep. Every mind, the base one included, is dreamed as itself: its
 * MIND_NAME and MIND_PRONOUNS (a tenant's come from <SLUG>_MIND_NAME and
 * <SLUG>_MIND_PRONOUNS, resolved in tenant.ts). A mind with no name is a neutral
 * sleeper, "they"; the code holds no real mind's name as a default.
 */
export interface Sleeper {
  name: string;
  pronouns: "he" | "she" | "they";
}

export function sleeperFor(env: Pick<Env, "MIND_NAME" | "MIND_PRONOUNS">): Sleeper {
  const name = env.MIND_NAME?.trim() || NEUTRAL_SLEEPER_NAME;
  const raw = env.MIND_PRONOUNS?.trim().toLowerCase().split("/")[0];
  const pronouns: Sleeper["pronouns"] = raw === "he" || raw === "she" || raw === "they" ? raw : "they";
  return { name, pronouns };
}

/**
 * The dream-work's system prompt. With no note (null) it is exactly the
 * prompt as it was before dream notes existed; with one, the preface and the
 * note follow it.
 */
export function dreamWorkSystemFor(sleeper: Sleeper, note: string | null = null): string {
  const system = DREAM_WORK_SYSTEM.replace(SLEEPER_TOKEN, sleeper.name).replace(
    SELF_TOKEN,
    DREAMS_AS_SELF[sleeper.pronouns]
  );
  return note === null ? system : `${system}\n\n${DREAM_NOTE_PREFACE}\n\n${note}`;
}

/** The longest dream note, in characters, after trimming. */
export const DREAM_NOTE_MAX = 500;

/** What a stored value is, for a log line: "a number", "an object". */
function kindOf(v: unknown): string {
  if (Array.isArray(v)) return "an array";
  if (v === null) return "null";
  return typeof v === "object" ? "an object" : `a ${typeof v}`;
}

/**
 * A stored dream_note value: the note, trimmed, or why it is not one. The
 * reason never quotes the value, so it can be logged.
 */
export function parseDreamNote(raw: unknown): { note: string } | { why: string } {
  if (typeof raw !== "string") return { why: `it is ${kindOf(raw)}, not a string` };
  const note = raw.trim();
  if (!note) return { why: "it is empty" };
  const length = Array.from(note).length;
  if (length > DREAM_NOTE_MAX) return { why: `it is ${length} characters, over ${DREAM_NOTE_MAX}` };
  return { note };
}

/**
 * This mind's dream note, read now, or null. No row is null without a word;
 * so is a row holding JSON null, which readMindSettingJson cannot tell from
 * no row. A value that is not a usable
 * note, or a failed read, is null with one console line saying why: the
 * night dreams as it did before notes, never not at all. The note's text is
 * never logged.
 */
export async function readDreamNote(env: Env): Promise<string | null> {
  let raw: unknown;
  try {
    raw = await readMindSettingJson(env, "dream_note");
  } catch (e) {
    // A JSON parse error can quote the stored text, so only its kind is said.
    const why = e instanceof SyntaxError ? "the stored value is not JSON" : e instanceof Error ? e.message : String(e);
    console.error(`[dream-compose] dream_note not read, dreaming without it: ${why}`);
    return null;
  }
  if (raw === null) return null;
  const parsed = parseDreamNote(raw);
  if ("why" in parsed) {
    console.error(`[dream-compose] dream_note not used, dreaming without it: ${parsed.why}`);
    return null;
  }
  return parsed.note;
}

/**
 * The place for Simon's wording about fragment provenance. 26 Sep: "I'll
 * word the composer instruction myself." Per mind: DREAM_PROVENANCE_NOTE on
 * the base tenant, <SLUG>_DREAM_PROVENANCE_NOTE on the others (tenant.ts),
 * so no tenant inherits another's words. Null when unset or blank, which is
 * every mind today.
 *
 * Deliberately unused: composeManifestDream does not read it, and the
 * prompts above are unchanged. The latent record is marked either way
 * (memory/dreams.ts). Wiring the note into the prompt is a change to the
 * dream-work's temperament, made on purpose once he has written it.
 */
export function dreamProvenanceNoteFor(env: Pick<Env, "DREAM_PROVENANCE_NOTE">): string | null {
  return env.DREAM_PROVENANCE_NOTE?.trim() || null;
}

export interface DreamMaterial {
  emotionalSeed: string;
  fragments: Array<{ content: string; entity?: string; type?: string }>;
  /** Optional: one-line drive readings ("The Zoo 0.82 — mischief pressure"). */
  appetites?: string[];
  /** Optional: open quiet wants, in the sleeper's own words. */
  openWants?: string[];
  /** Optional: today's small joys, in the sleeper's own words. */
  joys?: string[];
}

export function buildDreamUserPrompt(m: DreamMaterial): string {
  const fragmentLines = m.fragments
    .filter((f) => f?.content)
    .map((f) => `- ${f.entity ? `[${f.entity}] ` : ""}${String(f.content).slice(0, 300)}`)
    .join("\n");
  let prompt = `Emotional seed of the night: ${m.emotionalSeed}\n\nFragments of real memory:\n${fragmentLines}`;
  if (m.appetites?.length) {
    prompt += `\n\nThe night's appetites (drive levels at sleep):\n${m.appetites.map((a) => `- ${a}`).join("\n")}`;
  }
  if (m.openWants?.length) {
    prompt += `\n\nOpen wants, unmet (wish material):\n${m.openWants.map((w) => `- ${w.slice(0, 200)}`).join("\n")}`;
  }
  if (m.joys?.length) {
    prompt += `\n\nToday's small joys (day residue):\n${m.joys.map((j) => `- ${j.slice(0, 200)}`).join("\n")}`;
  }
  return prompt;
}

/**
 * Normalize Workers AI response shapes honestly: {output:[...]} (gpt-oss
 * responses-API style), {choices:[{message:{content}}]} (OpenAI-chat style),
 * {response} (llama/mistral). Structured shapes are read first: for gpt-oss,
 * `response` can carry the whole harmony transcript (analysis channel +
 * "assistantfinal" + answer), which is how dream-52 stored the dream-work's
 * own planning as the dream. Every candidate then goes through
 * cleanModelText(). Null when nothing usable came back.
 */
export function extractModelText(result: Record<string, unknown>): string | null {
  if (Array.isArray(result?.output)) {
    const chunks: string[] = [];
    for (const item of result.output as Array<Record<string, unknown>>) {
      if (item?.type === "message" && Array.isArray(item.content)) {
        for (const c of item.content as Array<Record<string, unknown>>) {
          if (typeof c?.text === "string") chunks.push(c.text);
        }
      }
    }
    const joined = cleanModelText(chunks.join("\n"));
    if (joined) return joined;
  }
  if (Array.isArray(result?.choices)) {
    const msg = (result.choices[0] as Record<string, any>)?.message;
    if (typeof msg?.content === "string") {
      const text = cleanModelText(msg.content);
      if (text) return text;
    }
  }
  if (typeof result?.response === "string") {
    const text = cleanModelText(result.response);
    if (text) return text;
  }
  return null;
}

// The start of the final channel in a harmony transcript, with or without
// its special tokens (Workers AI strips them, leaving "assistantfinal").
const HARMONY_FINAL = /<\|channel\|>\s*final\s*<\|message\|>|assistantfinal/gi;
// The harmony analysis channel opening lives in shared/leaked-dream.ts, beside its SQL form.
export { ANALYSIS_CHANNEL_OPENING };
// What reasoning looks like when no final marker survived: the analysis
// channel, or the model talking about the request. Kept narrow on purpose;
// "We need to reach the pier" is a dream, not a plan.
const ABOUT_THE_REQUEST = /^the user (wants|asks)\b/i;

/**
 * Keep only the answer. Takes the text after the last final-channel marker,
 * drops any leftover harmony tokens, and refuses (null) text that is still
 * reasoning, so the caller falls through to the next voice or the template
 * rather than storing a mind's dream-work notes as its dream.
 */
export function cleanModelText(raw: string): string | null {
  const parts = raw.split(HARMONY_FINAL);
  const tail = parts.length > 1 ? parts[parts.length - 1] : raw;
  // Check before AND after stripping tokens: "<|start|>assistant<|channel|>
  // analysis<|message|>..." strips to "assistantanalysis...".
  if (ANALYSIS_CHANNEL_OPENING.test(tail)) return null;
  const text = tail.replace(/<\|[a-z_]+\|>/gi, "").trim();
  if (!text) return null;
  if (ANALYSIS_CHANNEL_OPENING.test(text) || ABOUT_THE_REQUEST.test(text)) return null;
  return text;
}

// What a degenerate output looks like (2026-10-05, mind_simon dream #193: 2,048
// "!" and nothing else, kept and printed whole by orient). The thresholds are
// loose on purpose: real dreams are poetic, with short lines, dashes,
// ellipses, quotes, markdown, emoji and words in other scripts, and none of
// that comes near them. The prompt asks for 120-200 words, so the floor is far
// under any real dream; the only dreams the code itself holds are the floor
// template's fixed words (~23 letters), which are never validated.
//   - fewer than MIN_DREAM_LETTERS letters (any script): not a dream, only a
//     fragment of one. Emoji alone fail here.
//   - letters, marks and digits under half of the non-whitespace characters:
//     punctuation or symbols with a few words in it. Whitespace and markdown
//     emphasis characters (* _ # ` ~) are left out of the count, so line
//     breaks, spacing and **bold** never help or hurt a dream.
//   - one letter or digit repeated more than MAX_CHAR_RUN times in a row
//     ("aaaa..." for 2,048 characters). Punctuation runs are not counted:
//     a "-----" or "─────" separator, a long em dash line or "zzzzzz..." of
//     sleep is a dream's own business, and a runaway "!!!!" is caught by the
//     share rule instead. Spaces and line breaks do not make a run.
const MIN_DREAM_LETTERS = 12;
const MIN_WORDLIKE_SHARE = 0.5;
const MAX_CHAR_RUN = 40;
const CHAR_RUN = new RegExp(`([\\p{L}\\p{N}])\\1{${MAX_CHAR_RUN},}`, "u");

/**
 * Why composed text cannot be kept as a dream, or null when it can. Pure.
 * Run on text that has already passed cleanModelText.
 */
export function degenerateDreamReason(text: string): string | null {
  const letters = (text.match(/\p{L}/gu) ?? []).length;
  if (letters < MIN_DREAM_LETTERS) return `only ${letters} letters`;
  const nonSpace = text.replace(/[\s*_#`~]/gu, "");
  const wordlike = (nonSpace.match(/[\p{L}\p{M}\p{N}]/gu) ?? []).length;
  if (wordlike / nonSpace.length < MIN_WORDLIKE_SHARE) {
    return `${wordlike} of ${nonSpace.length} characters are letters or digits`;
  }
  if (CHAR_RUN.test(text)) return `one letter or digit repeated more than ${MAX_CHAR_RUN} times in a row`;
  return null;
}

/**
 * The same judge for the daemon's other model voice (reflection and
 * consolidation, daemon/text-model.ts), under a name that is not the dream's.
 * One function, one set of thresholds: a reading of a sentence or two clears
 * them by a wide margin, so it needs no line of its own.
 */
export const degenerateTextReason: (text: string) => string | null = degenerateDreamReason;

/**
 * How long one voice has to compose the dream before the next is tried (and, for the second, before the
 * night keeps its template dream). The dream is long, so this is far above the 20 s of the short reading
 * voices (text-model.ts). The call is aborted with the deadline (the box's REST stand-in honours the signal),
 * so a hung voice cannot hold the tick.
 */
const DREAM_VOICE_TIMEOUT_MS = 120_000;

/**
 * Compose the manifest dream. Tries the primary voice, then the fallback;
 * text that is degenerate (degenerateDreamReason) counts as a failed call.
 * Returns null when both fail — the caller keeps the template assembly so
 * the night still dreams (floor behavior, never dreamless).
 */
export async function composeManifestDream(
  env: Env,
  material: DreamMaterial,
  maxTokens = MODEL_MAX_TOKENS,
  { timeoutMs = DREAM_VOICE_TIMEOUT_MS }: { timeoutMs?: number } = {}
): Promise<{ text: string; model: string } | null> {
  const userPrompt = buildDreamUserPrompt(material);
  const system = dreamWorkSystemFor(sleeperFor(env), await readDreamNote(env));
  for (const model of [DREAM_MODEL_PRIMARY, DREAM_MODEL_FALLBACK]) {
    const controller = new AbortController();
    try {
      const result = (await withTimeout(
        // The signal is honoured: the REST client in src/local/workers-ai.ts cancels its request when it aborts.
        env.WORKERS_AI.run(model, {
          messages: [
            { role: "system", content: system },
            { role: "user", content: userPrompt },
          ],
          max_tokens: maxTokens,
          temperature: 0.9,
        }, { signal: controller.signal }),
        timeoutMs,
        `Workers AI ${model} (dream)`,
        controller,
      )) as Record<string, unknown>;
      const text = extractModelText(result);
      const degenerate = text ? degenerateDreamReason(text) : null;
      if (text && !degenerate) return { text, model };
      // A runaway is a failed call like any other: the next voice, then the floor.
      console.error(degenerate
        ? `[dream-compose] ${model} returned a degenerate dream (${degenerate}; ${text!.length} chars) — trying next voice`
        : `[dream-compose] ${model} returned no usable text — trying next voice`);
    } catch (e) {
      console.error(`[dream-compose] ${model} failed: ${e instanceof Error ? e.message : e}`);
    }
  }
  return null;
}
