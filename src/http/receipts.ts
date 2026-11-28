/**
 * Write receipts for the HTTP write routes (memory/receipts.ts; Phase 2, part C).
 *
 * The same receipts as a tool call, keyed by the route and the body: a client
 * that times out sends the same POST again, and the route that creates a row
 * would have created it twice. The route is the method and the path, ids and
 * all (POST /api/observations/12/sit is not POST /api/observations/13/sit); the
 * body is the canonical JSON of the request (sorted keys, trimmed strings), or,
 * for the image upload, its fields and the sha256 of the file.
 *
 * A request that repeats one written in the last ten minutes writes nothing and
 * is answered with the first answer (its status and body, so the id the client
 * wanted is there), the body gaining one key, already_written, and the response
 * the header X-Write-Receipt: already-written. `X-Allow-Repeat: true` (or
 * "allow_repeat": true in a JSON body) writes it again.
 *
 * Only the routes below take receipts: the ones that create a row. Updates,
 * deletes and resolves are by id and say the same thing twice; the proposals'
 * accept and reject are claimed already; /api/drives/env is a heartbeat that
 * carries its own time.
 */

import type { Env } from "../types";
import { httpContext } from "../memory/context";
import { withReceipt, withReceiptNote, ReceiptCodec } from "../memory/receipts";
import { RECEIPT_RUNNING } from "../voice/receipts";

/** The routes that create a row. `writes` says which requests to one of them can write (a sit with no note is a count). */
const ROUTES: Array<{ method: string; path: RegExp; writes?: (body: Record<string, unknown>) => boolean }> = [
  { method: "POST", path: /^\/api\/entities$/ },
  { method: "POST", path: /^\/api\/observations$/ },
  { method: "POST", path: /^\/api\/observations\/\d+\/sit$/, writes: (b) => typeof b.sit_note === "string" && b.sit_note.trim() !== "" },
  { method: "POST", path: /^\/api\/active\/threads$/ },
  { method: "POST", path: /^\/api\/spine(\/identity)?$/ },
  { method: "POST", path: /^\/api\/relations$/ },
  { method: "POST", path: /^\/api\/context$/ },
];

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/** The request's body as the object the key is made of, or null when it is not one (the handler then answers it as it always did). */
async function bodyOf(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = JSON.parse(await request.clone().text());
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

interface StoredResponse { status: number; content_type: string; body: string }

const codec: ReceiptCodec<Response> = {
  async store(res) {
    return { status: res.status, content_type: res.headers.get("Content-Type") ?? "application/json", body: await res.clone().text() };
  },
  ok: (res) => res.status < 300,
  replay(stored, note) {
    const s = stored as Partial<StoredResponse> | null;
    const headers = { "Content-Type": s?.content_type ?? "application/json", "X-Write-Receipt": "already-written" };
    if (typeof s?.body === "string" && typeof s.status === "number") {
      return new Response(withReceiptNote(s.body, note, { json: true, indent: 0 }), { status: s.status, headers });
    }
    // The first call is still going (409), or wrote and then stopped before it could answer (200): no body to give back.
    return new Response(JSON.stringify({ already_written: note }), { status: note === RECEIPT_RUNNING ? 409 : 200, headers });
  },
};

/**
 * `run` (the router's handling of the request), with a receipt when it is a
 * route that creates a row. The request is read from a clone; `run` reads the
 * original.
 */
export async function receiptedApiRequest(request: Request, env: Env, run: () => Promise<Response>): Promise<Response> {
  const path = new URL(request.url).pathname.replace(/\/+$/, "") || "/";
  const route = ROUTES.find((r) => r.method === request.method && r.path.test(path));
  if (!route) return run();
  const body = await bodyOf(request);
  if (!body || (route.writes && !route.writes(body))) return run();
  const repeat = request.headers.get("X-Allow-Repeat")?.toLowerCase() === "true" || body.allow_repeat === true;
  return withReceipt(env, { tool: `${request.method} ${path}`, params: body, repeat, actor: httpContext(request).actor }, run, codec);
}

