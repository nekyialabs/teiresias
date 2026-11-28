// HTTP handler for /api/lesson-triggers: what the lesson triggers' hook reads and reports (docs/cue.md, "Lesson triggers").
// The caller is judged before it gets here, as the cue's is: the mind's key or a connector's secret as a Bearer token picks the mind and
// passes (http/router.ts); a mind's own browser session may read (GET) and never write.
//
//   GET   the mind's active triggers: those of lessons it keeps, and only while lessons and lesson_triggers are both on (else an empty list).
//   POST  the hook says a trigger held a call: { lesson_id, trigger_id, action, session? }. Nothing of the call is in it, and a body that
//         is larger than a few fields is refused, so a tool's input cannot be sent here by mistake and stored.
import { jsonResponse } from "../response";
import { readCapped } from "../read-capped";
import { errClass } from "../../shared/err-class";
import { LESSON_TRIGGER_BODY_MAX } from "../../shared/lesson-trigger-limits";
import { logTriggerFired, readActiveTriggers } from "../../memory/lesson-triggers";
import { LESSON_TRIGGERS_FIRED_BAD } from "../../voice/lesson-triggers";
import type { Env } from "../../types";

export async function handleApiLessonTriggers(request: Request, env: Env): Promise<Response> {
  if (request.method === "GET") return listTriggers(env);
  if (request.method === "POST") return reportFired(request, env);
  return jsonResponse({ error: "GET lists the triggers; POST says one held a call." }, 405);
}

async function listTriggers(env: Env): Promise<Response> {
  try {
    const triggers = await readActiveTriggers(env);
    return jsonResponse({
      triggers: triggers.map((t) => ({
        id: t.id, lesson_id: t.lessonId, tool: t.tool, input: t.input,
        unless_earlier: t.unlessEarlier, unless_known: t.unlessKnown, action: t.action, cue_text: t.cueText,
      })),
    });
  } catch (e) {
    // The class only: a database message can carry row values. The hook lets every call through on any answer but a good one.
    console.error(`[lesson-triggers] triggers not read (${errClass(e)})`);
    return jsonResponse({ error: "The triggers could not be read just now." }, 500);
  }
}

async function reportFired(request: Request, env: Env): Promise<Response> {
  const declared = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(declared) && declared > LESSON_TRIGGER_BODY_MAX) return jsonResponse({ error: LESSON_TRIGGERS_FIRED_BAD }, 413);
  let body: unknown = null;
  try {
    const text = await readCapped(request, LESSON_TRIGGER_BODY_MAX);
    if (text === null) return jsonResponse({ error: LESSON_TRIGGERS_FIRED_BAD }, 413);
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  const given = body !== null && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  const whole = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null);
  const lessonId = given ? whole(given.lesson_id) : null;
  const triggerId = given ? whole(given.trigger_id) : null;
  const action = given?.action;
  if (!given || lessonId === null || triggerId === null || (action !== "remind" && action !== "stop")
      || (given.session !== undefined && typeof given.session !== "string")) {
    return jsonResponse({ error: LESSON_TRIGGERS_FIRED_BAD }, 400);
  }
  try {
    const result = await logTriggerFired(env, { lessonId, triggerId, action, session: typeof given.session === "string" ? given.session.slice(0, 200) : "" });
    return jsonResponse({ logged: result === "logged", reason: result }, result === "unknown" ? 404 : 200);
  } catch (e) {
    console.error(`[lesson-triggers] firing not logged (${errClass(e)})`);
    return jsonResponse({ error: "That could not be logged just now." }, 500);
  }
}
