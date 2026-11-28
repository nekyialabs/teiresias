// HTTP handler for /api/threads — extracted from src/index.ts.
import { jsonResponse } from "../response";
import { objectBody } from "../../shared/parameters";
import type { Env } from "../../types";
import { httpContext } from "../../memory/context";
import { deleteThread, openThread, resolveThread, updateThread } from "../../memory/threads";
import { ThreadLooksLike } from "../../memory/thread-dedupe";
import { THREAD_FIRST_RESOLUTION_STANDS_NOTE, THREAD_HTTP_NOT_FOUND } from "../../voice/threads";
import { dbOf } from "../../db";

export async function handleApiThreads(request: Request, env: Env, pathParts: string[]): Promise<Response> {
  const method = request.method;
  // threads.id is TEXT ("thread-…" from generateId); parseInt turned every
  // real id into NaN, so the by-id routes never matched a row.
  let threadId: string | null = null;
  if (pathParts[2]) {
    try {
      threadId = decodeURIComponent(pathParts[2]);
    } catch {
      return jsonResponse({ error: "Malformed thread id" }, 400);
    }
  }
  const action = pathParts[3];

  // Bare GET (list) was removed at the Wave 4 Hale gate: the route was
  // pruned by Gate H (superseded by /api/active/open), and the dead branch
  // here interpolated the status query param straight into SQL — an
  // injection-shaped surface we don't leave lying around even unreachable.
  // GET-by-id, POST, resolve, PUT, DELETE below remain the live ops surface.

  if (method === "GET" && threadId) {
    const thread = await dbOf(env).one("SELECT * FROM threads WHERE id = $1", [threadId]);
    return thread ? jsonResponse(thread) : jsonResponse({ error: "Not found" }, 404);
  }

  if (method === "POST" && !threadId) {
    const body = await objectBody(request);
    if (typeof body.content !== "string" || !body.content.trim()) {
      return jsonResponse({ error: "content is required" }, 400);
    }
    // Through the write layer (provenance from X-Mind-Actor); the id is generated there.
    // A thread that reads like an open one is not opened unless force: true (409, naming it).
    let id: string;
    try {
      id = await openThread(env, httpContext(request), {
        content: body.content,
        threadType: body.thread_type,
        priority: body.priority,
        context: (body.context as string) || null,
        force: body.force === true,
      });
    } catch (e) {
      if (e instanceof ThreadLooksLike) return jsonResponse({ error: e.message, similar: e.like, hint: "send force: true to open it anyway" }, 409);
      throw e;
    }
    return jsonResponse({ ...body, id }, 201);
  }

  if (method === "POST" && threadId && action === "resolve") {
    const body = await objectBody(request);
    const outcome = await resolveThread(env, threadId, (body.resolution as string) || null, "http");
    if (outcome === "missing") return jsonResponse({ error: THREAD_HTTP_NOT_FOUND(threadId) }, 404);
    // Other words than the first resolution's: it stands, and the reply says these were not kept.
    return jsonResponse(outcome === "different"
      ? { id: threadId, status: "resolved", note: THREAD_FIRST_RESOLUTION_STANDS_NOTE }
      : { id: threadId, status: "resolved" });
  }

  if (method === "PUT" && threadId) {
    const body = await objectBody(request);
    // title, area_id, waiting_on, waiting_until and resurface_at are read only while thread_areas is on (memory/threads.ts); a priority then renews itself.
    await updateThread(env, threadId, {
      content: body.content, priority: body.priority, status: body.status, notes: body.notes,
      title: body.title, area_id: body.area_id, waiting_on: body.waiting_on, waiting_until: body.waiting_until, resurface_at: body.resurface_at,
      actor: httpContext(request).actor,
    });
    return jsonResponse({ id: threadId, ...body });
  }

  if (method === "DELETE" && threadId) {
    await deleteThread(env, threadId, httpContext(request).actor);
    return jsonResponse({ deleted: true });
  }

  return jsonResponse({ error: "Method not allowed" }, 405);
}
