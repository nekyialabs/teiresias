/**
 * handleLandingAnswer: landing_answer (phase 7 n5, 0047; docs/phase7/plan.md
 * section 4 N5). The mind answers the one question orient asked it
 * (memory/landing-question.ts), by its id:
 *
 *   answered         with answer, in its words
 *   dont_know        final: never asked again
 *   nothing_changed  final: never asked again
 *   not_now          asked again another day, after every question not yet asked
 *
 * Any of them is a full answer. The answer is kept on the question's row,
 * written by the mind (self), marked retrospective, and changes nothing it
 * is about, but for answered on a link the daemon proposed, which confirms
 * the link as the mind. With only an id it shows the question again, as the
 * record reads now: a later landing, in a new context, may not have it.
 * Words with no choice are refused, kept nowhere, and the reply says so:
 * a choice is what makes them an answer (review N5-5).
 *
 * Listed and answered only for a mind with landing_question on
 * (mcp/surface.ts, landingTools); this module answers whoever calls it, so
 * the surface decides.
 */

import type { Env, MCPToolDefinition } from "../../types";
import { mcpContext } from "../../memory/context";
import {
  answerLandingQuestion, LandingRefused, readLandingQuestion, LandingAnswer, LandingChoice,
} from "../../memory/landing-question";
import { LANDING_CHOICES } from "../../shared/constants";
import { endpointName, kindSaid } from "../../voice/links";
import {
  LANDING_ANSWER_DESCRIPTION, LANDING_REFUSED, LANDING_NEEDS_ID, LANDING_BAD_CHOICE, LANDING_ANSWER_NOT_WORDS,
  LANDING_NEEDS_CHOICE, KEPT_ANSWERED, KEPT_LINK, KEPT_DONT_KNOW, KEPT_NOTHING_CHANGED, KEPT_NOT_NOW, KEPT_WORDS,
  QUESTION_ANSWERED, NO_SUCH_QUESTION, LANDING_ANSWER_PARAMS,
} from "../../voice/landing";

/** landing_answer's definition, listed only for a mind with landing_question on (mcp/surface.ts, landingTools). */
export const LANDING_ANSWER_TOOL: MCPToolDefinition = {
  name: "landing_answer",
  description: LANDING_ANSWER_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      id: { type: "number", description: LANDING_ANSWER_PARAMS.id },
      choice: {
        type: "string",
        enum: [...LANDING_CHOICES],
        description: LANDING_ANSWER_PARAMS.choice,
      },
      answer: {
        type: "string",
        description: LANDING_ANSWER_PARAMS.answer,
      },
    },
    required: ["id"],
  },
};

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** A question number: a whole number from 1, small enough to bind exactly (landing_questions.id is BIGSERIAL). */
function questionId(v: unknown): number | null {
  const n = typeof v === "string" ? Number(v.trim().replace(/^#/, "")) : v;
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** The reply to an answer kept. */
export function describeAnswer(a: LandingAnswer): string {
  switch (a.choice) {
    case "answered": {
      const link = a.link
        ? KEPT_LINK(a.link.id, endpointName(a.link.from), endpointName(a.link.to), a.link.kind ? kindSaid(a.link.kind) : null)
        : "";
      return `${KEPT_ANSWERED(a.id, a.answer ?? "")}${link}`;
    }
    case "dont_know":
      return `${KEPT_DONT_KNOW(a.id)}${a.answer ? KEPT_WORDS(a.answer) : ""}`;
    case "nothing_changed":
      return `${KEPT_NOTHING_CHANGED(a.id)}${a.answer ? KEPT_WORDS(a.answer) : ""}`;
    case "not_now":
      return `${KEPT_NOT_NOW(a.id)}${a.answer ? KEPT_WORDS(a.answer) : ""}`;
  }
}

export async function handleLandingAnswer(env: Env, params: Record<string, unknown>): Promise<string> {
  const id = questionId(params.id);
  if (!id) return LANDING_REFUSED(LANDING_NEEDS_ID);
  const noChoice = params.choice === undefined || params.choice === null || params.choice === "";
  // Words with no choice are no answer yet: refused, and none of them kept,
  // never read as asking for the question again.
  const words = params.answer !== undefined && params.answer !== null && !(typeof params.answer === "string" && !params.answer.trim());
  if (noChoice && words) return LANDING_REFUSED(LANDING_NEEDS_CHOICE);
  try {
    if (noChoice) {
      const q = await readLandingQuestion(env, id);
      if (!q) return LANDING_REFUSED(NO_SUCH_QUESTION(id));
      return q.choice ? `${q.text}\n${QUESTION_ANSWERED(q.choice)}` : q.text;
    }
    const choice = text(params.choice);
    if (!choice || !(LANDING_CHOICES as readonly string[]).includes(choice)) return LANDING_REFUSED(LANDING_BAD_CHOICE);
    if (params.answer !== undefined && params.answer !== null && typeof params.answer !== "string") {
      return LANDING_REFUSED(LANDING_ANSWER_NOT_WORDS);
    }
    // The mind's own act: the answer is written by self, never by the daemon.
    const ctx = mcpContext({ knownAs: "lived" });
    return describeAnswer(await answerLandingQuestion(env, ctx, { id, choice: choice as LandingChoice, answer: text(params.answer) }));
  } catch (e) {
    if (e instanceof LandingRefused) return LANDING_REFUSED(e.message);
    throw e;
  }
}
