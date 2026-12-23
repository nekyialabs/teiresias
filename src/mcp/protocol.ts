import type {
  Env,
  MCPRequest,
  MCPResponse,
  MCPToolDefinition,
  MCPToolHandler,
  MCPToolHandlerMap
} from "../types";
import { errClass, stackFrames } from "../shared/err-class";
import { withCallTrace, type Unkept } from "../shared/call-trace";
import { clientFromRequest, withCallClient } from "../shared/call-client";
import { mintSessionId, modelStampOn, resolveCallStamp, SESSION_HEADER, withCallStamp } from "../shared/call-stamp";
import { EmbedBudgetExhausted, TOOL_EMBED_BUDGET_MS, withEmbedBudget } from "../shared/embed-budget";
import { coerceToolParameters, isObject, ParameterError, toolParameterProblem } from "../shared/parameters";
import { receiptedToolCall } from "../memory/receipts";
import { isKeptHome } from "../shared/leaves";
import { MEANING_SEARCH_DOWN, MCP_FAILED_CLASS } from "../voice/common";
import { dbOf } from "../db";
import type { Routed } from "../tools/shape/kit";

/** What the protocol asks of the tool shape (mcp/surface.ts, docs/tool-shape.md). */
export interface ShapeSeam {
  /** Whether `name` is a tool of the shape for this mind. */
  shaped(env: Env, name: string): Promise<boolean>;
  /** The old verbs a call of it is, or a refusal; its arguments have passed the shape's own check. */
  route(env: Env, name: string, args: Record<string, unknown>): Promise<Routed | null>;
  /** An old verb's definition, for its own parameter check, when the mind is not listed it. */
  definition(env: Env, name: string): Promise<MCPToolDefinition | undefined>;
  /** The server's instructions at initialize, or null. */
  instructions(env: Env): Promise<string | null>;
  /** A call by a name the mind is not listed that a verb answers to: the refusal that names its new call, or null. */
  retired(env: Env, name: string): Promise<string | null>;
}

interface MCPProtocolOptions {
  serverName: string;
  serverVersion: string;
  tools: MCPToolDefinition[];
  toolHandlers: MCPToolHandlerMap;
  /**
   * The surface per tenant (src/mcp/surface.ts). When given, tools/list and
   * tools/call ask it instead of the static lists above.
   */
  surface?: {
    list(env: Env): Promise<MCPToolDefinition[]>;
    resolve(env: Env, name: string): Promise<MCPToolHandler | undefined>;
    /** The tool shape (mcp/shape.ts, docs/tool-shape.md); left out, every call is by its own name (tests that call verbs). */
    shape?: ShapeSeam;
  };
}

// Activity log — usage of the house, never content. Fires on every tool
// dispatch (this is the single MCP choke point — the tools/call branch
// below), writes into whichever tenant's DB `env` already resolved to
// (resolveTenantEnv already ran upstream in index.ts before this handler
// is ever reached). No ctx/waitUntil is reachable this deep — index.ts's
// fetch() doesn't thread one through — so this is awaited-but-caught, not
// fire-and-forget. MUST be non-fatal: any write failure is swallowed after
// one warn per isolate, and never turns a real tool call into a failure.
//
// client (0003) is the name of the program that called, when it said (shared/call-client.ts):
// a name only, never an address, a key or what the call carried.
//
// err (0036) is a class, never content: a SQLSTATE and constraint name,
// 'refused', 'not_kept' (a write that did not land; shared/call-trace.ts),
// 'embed_unavailable' or 'exception' (see errClass), or on an
// answered call a write behind it that did not land, such as
// 'co_surfacing:42702' (shared/call-trace.ts).
let toolLogWarned = false;

async function logToolCall(
  env: Env,
  tool: string,
  ok: boolean,
  durationMs: number,
  err: string | null = null,
  client: string | null = null
): Promise<void> {
  try {
    await dbOf(env).exec(`INSERT INTO tool_log (tool, ok, duration_ms, err, client) VALUES ($1, $2, $3, $4, $5)`, [tool, ok, durationMs, err, client]);
  } catch (e) {
    if (!toolLogWarned) {
      toolLogWarned = true;
      console.warn(
        "tool_log write skipped:",
        String(e).slice(0, 200)
      );
    }
  }
}

/** Tests only: let the next failed tool_log write warn again. */
export function resetToolLogForTests(): void {
  toolLogWarned = false;
}

/**
 * A handler's text that refuses, known by its words. It is how a refusal nobody marked is still told from an answer;
 * a verb that marks its own (shared/call-trace.ts refused) is not read here, and may say it in any words.
 *
 * The words: the old "Error: ..." form, or the house
 * voice "<tool>: <what was wrong, what to do>. Nothing was written." (or,
 * from the backstop after a partial write, "... nothing after it/them was
 * written."). The phrase has to end the text: a reading that quotes it
 * somewhere is an answer, not a refusal.
 * Such a call is logged ok=false with err 'refused'; the mind still gets the
 * text as an ordinary result (a refusal is an answer, not a failure of the
 * server). A parameter check that fails before dispatch answers the same way
 * (house-voice text, ordinary result, logged 'refused'); isError is for a
 * handler that threw.
 */
export function isRefusal(text: string): boolean {
  if (text.startsWith("Error: ")) return true;
  return /^[a-z][a-z0-9_.]*: /.test(text) && /((Nothing|nothing after (it|them)) was written|Nothing was cleared)\.$/.test(text.trimEnd());
}

/** The class of a thrown error (shared/err-class.ts): never its message. */
export { errClass };

/** One verb's answer: its words, whether it failed, and whether it kept nothing (shared/call-trace.ts). */
interface VerbAnswer { text: string; isError?: true; unkept?: Unkept | null }

/** A refusal of the protocol itself (an unknown tool or method): its words are ours, so they are said as they are. */
class ProtocolRefusal extends Error {}

/**
 * The words of a thrown error that may reach the client: a ParameterError's, a ProtocolRefusal's and the kept-home notice's, which
 * are all ours. Any other error's message can carry SQL, a connection string or what the mind wrote, so it is never sent:
 * null, and the caller says the class.
 */
function sayable(error: unknown): string | null {
  if (error instanceof ParameterError || error instanceof ProtocolRefusal || error instanceof EmbedBudgetExhausted || isKeptHome(error)) return (error as Error).message;
  // A write that stopped partway has had its message replaced with the sentence saying which were kept (memory/vocabulary.ts sayWhatWasKept).
  if (error instanceof Error && (error as { keptSaid?: unknown }).keptSaid === true) return error.message;
  return null;
}

export async function handleMcpProtocolRequest(
  request: Request,
  env: Env,
  options: MCPProtocolOptions
): Promise<Response> {
  const rpcError = (code: number, message: string, id: string | number | null = null) => new Response(
    JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }), { headers: { "Content-Type": "application/json" } });
  let decoded: unknown;
  try { decoded = await request.json(); } catch { return rpcError(-32700, "Invalid JSON"); }
  if (!isObject(decoded) || decoded.jsonrpc !== "2.0" || typeof decoded.method !== "string" ||
      (decoded.id !== undefined && decoded.id !== null && typeof decoded.id !== "string" && !(typeof decoded.id === "number" && Number.isFinite(decoded.id)))) {
    return rpcError(-32600, "Invalid JSON-RPC request");
  }
  const body = decoded as unknown as MCPRequest;
  const { method, id = null } = body;

  if (method?.startsWith("notifications/") || body.id === undefined) {
    return new Response(null, { status: 202 });
  }
  const params = body.params === undefined ? {} : body.params;
  if (!isObject(params)) return rpcError(-32602, "params must be an object", id);

  let result: unknown;
  // A session id minted at initialize, for a mind with model_stamp on only (shared/call-stamp.ts): sent back as
  // Mcp-Session-Id so the client returns it on every later request. Everyone else gets today's response.
  let mintedSession: string | null = null;

  try {
    switch (method) {
      case "initialize":
        if (await modelStampOn(env)) mintedSession = mintSessionId();
        {
          // The map of the tools (mcp/shape.ts), loaded by Claude Code even when tools are behind its tool search.
          const instructions = options.surface?.shape ? await options.surface.shape.instructions(env) : null;
          result = {
            protocolVersion: "2024-11-05",
            capabilities: { tools: {} },
            serverInfo: {
              name: options.serverName,
              version: options.serverVersion
            },
            ...(instructions ? { instructions } : {})
          };
        }
        break;

      case "tools/list":
        result = { tools: options.surface ? await options.surface.list(env) : options.tools };
        break;

      case "tools/call": {
        const toolName = (params as { name?: string }).name;
        const client = clientFromRequest(request);
        if (typeof toolName !== "string" || !toolName.trim()) throw new ParameterError("Tool name must be a non-empty string");
        const shape = options.surface?.shape;

        /**
         * One verb's call, as it has always run: its parameter check against its definition, the model stamp, the
         * embed budget, its write receipt, and its tool_log row, all under the verb's own name. `shown` is the name
         * the mind called (a tool of the new shape, mcp/shape.ts): a refusal and a failure say it. `own` is a
         * handler the shape runs in place of the verb's (its parameters were checked against the shape's definition).
         */
        const runVerb = async (verb: string, rawParams: Record<string, unknown>, shown: string, own?: MCPToolHandler): Promise<VerbAnswer> => {
          const toolHandler = own ?? (options.surface
            ? await options.surface.resolve(env, verb)
            : Object.hasOwn(options.toolHandlers, verb) ? options.toolHandlers[verb] : undefined);
          if (!toolHandler) throw new ProtocolRefusal(`Unknown tool: ${verb}`);
          const visible = options.surface ? await options.surface.list(env) : options.tools;
          const definition = own ? undefined : visible.find(t => t.name === verb)
            ?? (shape ? await shape.definition(env, verb) : undefined)
            ?? options.tools.find(t => t.name === verb);
          // Numeric strings become numbers before the check, and the handler gets the coerced copy.
          const toolParams = (definition ? coerceToolParameters(definition.inputSchema, rawParams) : rawParams) as Record<string, unknown>;
          const problem = definition ? toolParameterProblem(definition.inputSchema, toolParams, "arguments", options.tools.some(t => t.name === verb)) : null;
          if (problem) {
            await logToolCall(env, verb, false, 0, "refused", client);
            return { text: `${shown}: ${problem}. Nothing was written.`, unkept: "refused" };
          }

          // Which model this call's writes are stamped with; null (nothing stamped) when the mind has the switch off.
          const stamp = await resolveCallStamp(env, request, verb, toolParams);
          const startedAt = Date.now();
          let toolText: string;
          // A write behind the answer that did not land (shared/call-trace.ts).
          let trace: string | null = null;
          // The answer is a sentence the handler marked: refused, or a write that did not land (the same file).
          let marked: Unkept | null = null;
          try {
            // The call has a budget for all its embedding work (shared/embed-budget.ts), and, if it is a
            // tool that writes, a receipt so that a retry is not written twice (memory/receipts.ts).
            ({ value: toolText, trace, unkept: marked } = await withEmbedBudget(TOOL_EMBED_BUDGET_MS, () => withCallTrace(() => withCallClient(client, () => withCallStamp(stamp, () => receiptedToolCall(env, verb, toolParams, toolHandler))))));
          } catch (toolError) {
            // A failed tool is a result the client can show (isError), not a
            // JSON-RPC error: the mind sees what failed. The server log and
            // tool_log get the class only: no arguments, no message.
            const cls = errClass(toolError);
            await logToolCall(env, verb, false, Date.now() - startedAt, cls, client);
            // Frames only (shared/err-class.ts stackFrames): a message can span lines (an API error carrying
            // its JSON body), and one of them can start with "at ".
            const frames = stackFrames(toolError);
            console.error(`[mcp] ${env.MIND_TENANT_SLUG ?? "?"} ${verb} threw (${cls})${frames ? ` at ${frames}` : ""}`);
            return { text: `${shown} failed: ${sayable(toolError) ?? MCP_FAILED_CLASS(cls)}`, isError: true };
          }
          const unkept: Unkept | null = marked ?? (isRefusal(toolText) ? "refused" : null);
          const degraded = !unkept && toolText.startsWith(MEANING_SEARCH_DOWN);
          await logToolCall(
            env,
            verb,
            !unkept,
            Date.now() - startedAt,
            unkept ?? trace ?? (degraded ? "embed_unavailable" : null),
            client
          );
          return { text: toolText, unkept };
        };

        const rawParams = params.arguments ?? {}; // null or absent: no arguments
        let answer: { text: string; isError?: true };
        let retired: string | null = null;
        if (shape && await shape.shaped(env, toolName)) {
          // A tool of the new shape: checked against its own definition, then called as the old verbs it is.
          if (!isObject(rawParams)) throw new ParameterError("arguments must be an object");
          const definition = (await options.surface!.list(env)).find(t => t.name === toolName);
          const shapeParams = (definition ? coerceToolParameters(definition.inputSchema, rawParams) : rawParams) as Record<string, unknown>;
          const problem = definition ? toolParameterProblem(definition.inputSchema, shapeParams, "arguments", false) : null;
          const routed = problem ? { refusal: `${toolName}: ${problem}. Nothing was written.` } : await shape.route(env, toolName, shapeParams);
          if (!routed || "refusal" in routed) {
            const text = routed?.refusal ?? `${toolName}: this tool is not one of yours. Nothing was written.`;
            await logToolCall(env, toolName, false, 0, "refused", client);
            answer = { text };
          } else {
            const replies: string[] = [];
            let failed: VerbAnswer | null = null;
            for (const call of routed.calls) {
              const one = await runVerb(call.verb, call.params, toolName, call.handler);
              // A failure, or a verb that kept nothing (land's orient refused on a field), ends the call there: its sentence is
              // the answer as it is, and `say` is only ever given what was done (remember never says "kept" over a refusal).
              if (one.isError || one.unkept) { failed = one; break; }
              replies.push(one.text);
            }
            answer = failed ?? { text: routed.say ? await routed.say(replies, env) : replies.join("\n\n") };
          }
        } else if (shape && (retired = await shape.retired(env, toolName)) !== null) {
          // A verb called by its own name, which is no longer listed: refused with the call that replaced it.
          await logToolCall(env, toolName, false, 0, "refused", client);
          answer = { text: retired };
        } else {
          // Resolved before the arguments are read, so an unknown tool is refused as one whatever it was sent.
          if (options.surface && !(await options.surface.resolve(env, toolName))) throw new ProtocolRefusal(`Unknown tool: ${toolName}`);
          if (!options.surface && !Object.hasOwn(options.toolHandlers, toolName)) throw new ProtocolRefusal(`Unknown tool: ${toolName}`);
          if (!isObject(rawParams)) throw new ParameterError("arguments must be an object");
          answer = await runVerb(toolName, rawParams, toolName);
        }
        // Sent as written: the house's sentences name the new calls, and a memory reads as the mind kept it.
        const text = answer.text;
        result = answer.isError ? { content: [{ type: "text", text }], isError: true } : { content: [{ type: "text", text }] };
        break;
      }
      default:
        throw new ProtocolRefusal(`Unknown method: ${method}`);
    }

    const response: MCPResponse = { jsonrpc: "2.0", id, result };
    return new Response(JSON.stringify(response), {
      headers: mintedSession ? { "Content-Type": "application/json", [SESSION_HEADER]: mintedSession } : { "Content-Type": "application/json" }
    });
  } catch (error) {
    const response: MCPResponse = {
      jsonrpc: "2.0",
      id,
      error: { code: error instanceof ParameterError ? -32602 : -32603, message: sayable(error) ?? MCP_FAILED_CLASS(errClass(error)) }
    };
    return new Response(JSON.stringify(response), {
      headers: { "Content-Type": "application/json" }
    });
  }
}
