/** weather_word: teach the affect layer a word of the mind's own, list its words, or remove one. */

import type { MCPToolDefinition, Env } from "../../types";
import {
  WEATHER_WORD_DESCRIPTION, WEATHER_WORD_PARAMS, WEATHER_WORD_NEEDS_TERM, WEATHER_TERM_TOO_LONG, WEATHER_TERM_COMMA,
  WEATHER_OVERRIDES_SHARED_ENTRY, WEATHER_WORDS_HEADING, WEATHER_WORDS_INTRO, WEATHER_FROM_TEND,
  WEATHER_OVERRIDES_SHARED, WEATHER_REMOVE_NEEDS_TERM, WEATHER_NOT_YOUR_WORD, WEATHER_SHARED_AGAIN,
  WEATHER_WORD_REMOVED, WEATHER_UNKNOWN_ACTION, WEATHER_WORD_ADDED, WEATHER_WORDS_NONE,
} from "../../voice/weather";
import { BASE_LEXICON_SIZE, isBaseWord, textureOf } from "../../daemon/affect";
import { lexiconKey } from "../../shared/text";
import { checkFeel } from "../../shared/check-feel";
import { dbOf } from "../../db";

export const WEATHER_WORD_TOOL: MCPToolDefinition = {
  name: "weather_word",
  description: WEATHER_WORD_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["add", "list", "remove"], description: WEATHER_WORD_PARAMS.action },
      term: { type: "string", description: WEATHER_WORD_PARAMS.term },
      valence: { type: "number", description: WEATHER_WORD_PARAMS.valence },
      arousal: { type: "number", description: WEATHER_WORD_PARAMS.arousal },
      note: { type: "string", description: WEATHER_WORD_PARAMS.note }
    },
    required: []
  }
};

/**
 * weather_word — teach the affect layer this mind's own words. A mind's word
 * overrides the shared lexicon for this mind only; nothing here touches the
 * other minds (each has its own database).
 */
export async function handleWeatherWord(env: Env, params: Record<string, unknown>): Promise<string> {
  const action = (params.action as string | undefined) || "list";

  switch (action) {
    case "add": {
      const term = lexiconKey(params.term);
      if (!term) return WEATHER_WORD_NEEDS_TERM;
      if (term.length > 60) return WEATHER_TERM_TOO_LONG;
      // Emotion fields are split on commas before lookup, so a term with a
      // comma could never match anything; say so rather than store it.
      if (term.includes(",")) return WEATHER_TERM_COMMA;
      const bad = checkFeel(params.valence, params.arousal);
      if (bad) return bad;
      const note = typeof params.note === "string" && params.note.trim() ? params.note.trim() : null;
      await dbOf(env).exec(`
        INSERT INTO mind_lexicon (term, valence, arousal, note, source)
        VALUES ($1, $2, $3, $4, 'self')
        ON CONFLICT (term) DO UPDATE
          SET valence = EXCLUDED.valence, arousal = EXCLUDED.arousal, note = EXCLUDED.note,
              source = 'self', updated_at = NOW()
        RETURNING term
      `, [term, params.valence, params.arousal, note]);
      const over = isBaseWord(term) ? WEATHER_OVERRIDES_SHARED_ENTRY : "";
      return WEATHER_WORD_ADDED(term, textureOf(params.valence as number, params.arousal as number), params.valence, params.arousal, over);
    }

    case "list": {
      const rows = await dbOf(env).many(`SELECT term, valence, arousal, note, source FROM mind_lexicon ORDER BY term`);
      const words = rows as Array<Record<string, unknown>>;
      let out = WEATHER_WORDS_HEADING(words.length);
      out += WEATHER_WORDS_INTRO(BASE_LEXICON_SIZE);
      if (!words.length) return WEATHER_WORDS_NONE(out);
      for (const w of words) {
        const v = Number(w.valence);
        const a = Number(w.arousal);
        const r = (x: number) => Math.round(x * 100) / 100;
        out += `${w.term}: ${textureOf(v, a)} (valence ${v >= 0 ? "+" : ""}${r(v)}, arousal ${r(a)})`;
        out += w.source === "tend" ? WEATHER_FROM_TEND : "";
        out += isBaseWord(String(w.term)) ? WEATHER_OVERRIDES_SHARED : "";
        out += w.note ? ` · ${w.note}` : "";
        out += "\n";
      }
      return out.trimEnd();
    }

    case "remove": {
      const term = lexiconKey(params.term);
      if (!term) return WEATHER_REMOVE_NEEDS_TERM;
      const res = await dbOf(env).exec(`DELETE FROM mind_lexicon WHERE term = $1`, [term]);
      if (!res) return WEATHER_NOT_YOUR_WORD(term);
      const back = isBaseWord(term) ? WEATHER_SHARED_AGAIN : "";
      return WEATHER_WORD_REMOVED(term, back);
    }

    default:
      return WEATHER_UNKNOWN_ACTION(action);
  }
}
