/**
 * Landing: exactly what the arrival tools hand a mind, and what each part was made from.
 *
 *   landing                       the last landings kept (the landing log), newest first
 *   landing?id=<n>                one kept landing: the text it handed over, word for word, with
 *                                 how each section was built
 *   landing?preview=ritual_orient (or ritual_ground)
 *                                 what that tool would hand the mind right now. It is made by the
 *                                 same reads and the same drawing as the real tool and written
 *                                 nowhere: no landing is recorded, no startle is taken, no claim is
 *                                 stamped shown, nothing is marked as surfaced, offered or asked.
 *                                 tests/screens-landing.test.ts holds that to account by comparing
 *                                 every table before and after.
 *
 * "How it was built" is a note for each section of the text (where it came from, how many of what
 * there was were shown, what was left out and why, how long it is), and "not shown" is the list of
 * things that were not in the text and why. They are about the text, and carry none of it.
 */

import { dbOf } from "../../db";
import { LANDING_LOG_KEEP } from "../../memory/landing-log";
import { previewGround } from "../../tools/ritual/ground";
import { previewOrient } from "../../tools/ritual/orient";
import { sizeOf, type LandingSection, type NotShown } from "../../tools/ritual/sections";
import { ScreenError, choiceParam, iso, num, type ScreenCtx } from "./common";

const TOOLS = ["ritual_orient", "ritual_ground"] as const;

function longest(sections: LandingSection[]): string | null {
  if (!sections.length) return null;
  return sections.reduce((a, b) => (b.chars > a.chars ? b : a)).name;
}

function asList<T>(v: unknown): T[] {
  if (Array.isArray(v)) return v as T[];
  if (typeof v === "string") {
    try {
      const parsed = JSON.parse(v);
      return Array.isArray(parsed) ? (parsed as T[]) : [];
    } catch {
      return [];
    }
  }
  return [];
}

export async function landingView(ctx: ScreenCtx): Promise<Record<string, unknown>> {
  const db = dbOf(ctx.env);
  const idRaw = ctx.url.searchParams.get("id");
  const previewRaw = ctx.url.searchParams.get("preview");
  if (idRaw !== null && previewRaw !== null) throw new ScreenError(400, "Ask for one kept landing (id) or a preview, not both.");

  if (idRaw !== null) {
    if (!/^\d{1,15}$/.test(idRaw)) throw new ScreenError(400, "id must be a whole number.");
    const row = await db.one(
      `SELECT id, at, tool, client, landing_id, model, text, chars, truncated, sections, not_shown FROM landing_log WHERE id = $1`,
      [idRaw],
    );
    if (!row) throw new ScreenError(404, "No kept landing has that id (only the last " + LANDING_LOG_KEEP + " are kept).");
    return {
      entry: {
        id: num(row.id), at: iso(row.at), tool: row.tool, client: row.client ?? null, landing_id: row.landing_id == null ? null : num(row.landing_id),
        model: row.model ?? null, text: row.text, chars: num(row.chars), approx_tokens: Math.round(num(row.chars) / 4), truncated: row.truncated === true,
        sections: asList<LandingSection>(row.sections), not_shown: asList<NotShown>(row.not_shown),
      },
    };
  }

  if (previewRaw !== null) {
    const tool = choiceParam(ctx.url, "preview", TOOLS, "ritual_orient");
    const composed = tool === "ritual_orient" ? await previewOrient(ctx.env) : await previewGround(ctx.env);
    return {
      preview: {
        tool, generated_at: iso(ctx.now), text: composed.text, ...sizeOf(composed.text),
        sections: composed.sections, not_shown: composed.notShown,
        counted_as_a_landing: false,
        note: "A preview is not a landing. It is drawn the way a real one is and written nowhere: no landing number is given, no question is asked, no notice is told, and it is not kept.",
      },
    };
  }

  const rows = await db.many(
    `SELECT id, at, tool, client, landing_id, model, chars, sections FROM landing_log ORDER BY at DESC, id DESC LIMIT $1`,
    [LANDING_LOG_KEEP],
  );
  const recent = rows.map((r) => {
    const sections = asList<LandingSection>(r.sections);
    return {
      id: num(r.id), at: iso(r.at), tool: r.tool, client: r.client ?? null, landing_id: r.landing_id == null ? null : num(r.landing_id),
      model: r.model ?? null, chars: num(r.chars), approx_tokens: Math.round(num(r.chars) / 4),
      sections: sections.length, longest_section: longest(sections),
    };
  });
  const last = Object.fromEntries(TOOLS.map((tool) => {
    const found = recent.find((r) => r.tool === tool);
    return [tool, found ? { id: found.id, at: found.at, client: found.client, chars: found.chars } : null];
  }));
  return { keep: LANDING_LOG_KEEP, last, recent };
}
