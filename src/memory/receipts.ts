/**
 * Write receipts (Phase 2, part C, item 20 of the scan).
 *
 * A client that times out sends the same call again, and until now every
 * write was written twice. A call that writes now leaves a receipt: a row
 * keyed by the tool and a hash of the call's canonical arguments. The same
 * call inside ten minutes finds the receipt, writes nothing, and gets the
 * first call's reply back with one line saying it was already done. A
 * matching receipt older than ten minutes is a deliberate repeat and is
 * written. A call with allow_repeat: true is never swallowed.
 *
 * The seam, in three parts:
 *
 *   withReceipt     the dispatcher (mcp/protocol.ts for a tool call,
 *                   http/router.ts for a write route). It reads the receipt
 *                   first, so a retry that comes after the first call has
 *                   finished costs one read and runs nothing; opens the
 *                   call's slot; runs the handler; and, when the call wrote,
 *                   stores its reply on the receipt.
 *   takeReceipt     called by the write itself, as the first statement of the
 *                   transaction that writes. INSERT ... ON CONFLICT DO UPDATE
 *                   ... WHERE ... RETURNING: it returns a row only when this
 *                   call took the receipt (none was there, or the one there
 *                   is older than the window, or it is this call's own). When
 *                   it returns nothing the call is a duplicate: ReceiptHit
 *                   is thrown, the transaction rolls back with nothing
 *                   written, and the dispatcher answers with the first
 *                   call's reply. Because the claim is inside the write's
 *                   own transaction, a write that rolls back takes its claim
 *                   with it (a failed call can be retried), a duplicate that
 *                   races the first waits on the unique key until the first
 *                   commits, and a process that dies leaves either both the
 *                   write and the claim or neither.
 *   receiptedWrite  the same for a write that was one autocommitted
 *                   statement: it runs it inside a transaction that takes
 *                   the receipt first. With no receipt in play (the daemon,
 *                   a test calling a handler directly, a tool not covered)
 *                   it is exactly `fn(dbOf(env))`, so nothing else changes.
 *
 * A tool that spans several transactions (mind_write with N observations,
 * each its own transaction so the next one's contradiction check sees the
 * last) takes the receipt in each of them (the claim is the same statement
 * and knows the receipt is its own by the call's token) and notes the ids
 * kept so far on it, in the same transaction as each row. So if the call
 * fails part-way, or the process dies, the receipt says exactly which were
 * kept: a retry gets that back, and does not add them again. It does not
 * write the rest: the reply says which were kept, and the rest are a new
 * call. (Resuming would guess that the retry meant the rest, after an
 * error nobody has read; the kept ids are the mind's to act on.)
 *
 * A write that turned out to be no write (a refusal after the claim, a
 * statement that changed nothing) calls releaseReceipt, so a corrected call
 * is not swallowed.
 *
 * A corrected resend of a call that stopped part-way is a new call with a new
 * key, and would write the observations the first call kept a second time.
 * keptByEarlierCall finds them (the failed receipts of the last day name the
 * ids kept, and the rows say what they were), and mind_write leaves them out
 * and says "already kept as id N".
 *
 * What a duplicate holds while it waits. One that arrives while the first
 * call's claim is still uncommitted blocks in its own claim statement on the
 * unique key: that holds one pooled connection, in a transaction, for as long
 * as the first transaction runs, which the statement timeout bounds (30 s).
 * One that arrives after the claim has committed holds no connection while it
 * waits: it looks at the receipt every 150 ms for up to 5 s (each look takes
 * a pooled connection and gives it back), then answers "still going".
 *
 * Time is the database's, never the process's.
 */

import { errClass } from "../shared/err-class";
import { AsyncLocalStorage } from "node:async_hooks";
import type { Env } from "../types";
import { mcpContext } from "./context";
import { withTx } from "./tx";
import {
  RECEIPT_SEEN, RECEIPT_RUNNING, RECEIPT_FAILED_KEPT, RECEIPT_FAILED_WRITTEN, ALLOW_REPEAT_DESCRIPTION,
} from "../voice/receipts";
import { dbOf, type Q } from "../db";

/** A matching receipt younger than this is a retry; older, a deliberate repeat. */
export const RECEIPT_WINDOW_SECONDS = 10 * 60;
/** A call that has not moved for this long is taken to have died. */
const RECEIPT_LEASE_SECONDS = 2 * 60;
/** How long a receipt is kept at all (the retention pass). */
export const RECEIPT_KEEP_HOURS = 24;

/** What a write runs on: dbOf(env), or a transaction. */
export type ReceiptDb = Q;

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

// ---------------------------------------------------------------------------
// The words are in src/voice/receipts.ts: one line, added to the reply of a call
// that was already written, in the house's plain voice.
// ---------------------------------------------------------------------------

/** How long ago, for the line below: "a moment ago" within two minutes, else whole minutes. */
export function receiptAgo(seconds: number): string {
  if (!(seconds >= 120)) return "a moment ago";
  return `${Math.round(seconds / 60)} minutes ago`;
}

// ---------------------------------------------------------------------------
// The key
// ---------------------------------------------------------------------------

/**
 * Fields that may differ between a call and its retry without changing what
 * it means. allow_repeat is the only one: it is the mind's say-so about the
 * check itself.
 */
const LEFT_OUT_OF_THE_KEY = new Set(["allow_repeat"]);

const isPlainObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * The value as it counts for the key: keys sorted, null and undefined fields left out, arrays in order. Strings are
 * kept exactly as sent: a client that retries resends the same bytes, so trimming could only merge two texts the mind
 * meant differently.
 */
function canonical(value: unknown): Json {
  if (typeof value === "string") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (typeof value === "boolean" || value === null) return value;
  if (Array.isArray(value)) return value.map((v) => (v === undefined ? null : canonical(v)));
  if (isPlainObject(value)) {
    const out: { [k: string]: Json } = {};
    for (const k of Object.keys(value).sort()) {
      const v = value[k];
      if (v === undefined || v === null) continue;
      out[k] = canonical(v);
    }
    return out;
  }
  return String(value);
}

/** The canonical JSON of a call's arguments (allow_repeat left out). */
export function canonicalArguments(params: Record<string, unknown>): string {
  const kept: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(params)) if (!LEFT_OUT_OF_THE_KEY.has(k)) kept[k] = v;
  return JSON.stringify(canonical(kept));
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The receipt's key: sha256 of the tool, who is calling and the canonical arguments. The actor is ctx.actor
 * ('self' for the mind's own tool call, 'http:<X-Mind-Actor>' for a route), so the same words from another
 * hand are never taken for a retry.
 */
export async function receiptKey(tool: string, params: Record<string, unknown>, actor = "self"): Promise<string> {
  return sha256Hex(`${tool}\n${actor}\n${canonicalArguments(params)}`);
}

// ---------------------------------------------------------------------------
// The call's slot
// ---------------------------------------------------------------------------

interface Slot {
  tool: string;
  keyHash: string;
  /** One for the call: its later transactions know the receipt is theirs by it. */
  token: string;
  repeat: boolean;
  /** A transaction of this call took the receipt (it may have rolled back since). */
  claimed: boolean;
  /** The receipt was found taken: this call is a duplicate. */
  hit: boolean;
}

const calls = new AsyncLocalStorage<Slot>();

/** Whether a call that takes receipts is running here. */
export function receiptActive(): boolean {
  return calls.getStore() !== undefined;
}

/** Thrown by takeReceipt when the call is a duplicate. The transaction it is thrown in rolls back. */
export class ReceiptHit extends Error {
  constructor() {
    super("write receipt: this call was already written");
    this.name = "ReceiptHit";
  }
}

const CLAIM = `
  INSERT INTO write_receipts (tool, key_hash, token, state)
  VALUES ($1, $2, $3, 'running')
  ON CONFLICT (tool, key_hash) DO UPDATE SET
    token = EXCLUDED.token,
    state = 'running',
    result = CASE WHEN write_receipts.token = EXCLUDED.token THEN write_receipts.result ELSE NULL END,
    created_at = CASE WHEN write_receipts.token = EXCLUDED.token THEN write_receipts.created_at ELSE NOW() END,
    updated_at = NOW()
  WHERE write_receipts.token = EXCLUDED.token
     OR (($4::boolean OR write_receipts.created_at < NOW() - make_interval(secs => $5))
         AND (write_receipts.state <> 'running' OR write_receipts.updated_at < NOW() - make_interval(secs => $6)))
  RETURNING id
`;

/**
 * Take this call's receipt, as the first statement of the transaction that
 * writes. Does nothing when no receipt is in play. Throws ReceiptHit when the
 * call is a duplicate of one already written inside the window (or one still
 * being written: a repeat said on purpose does not take over a call that is
 * running).
 */
export async function takeReceipt(db: ReceiptDb): Promise<void> {
  const slot = calls.getStore();
  if (!slot) return;
  const row = await db.one(CLAIM, [slot.tool, slot.keyHash, slot.token, slot.repeat, RECEIPT_WINDOW_SECONDS, RECEIPT_LEASE_SECONDS]);
  if (!row) {
    slot.hit = true;
    throw new ReceiptHit();
  }
  slot.claimed = true;
}

/**
 * Hand the receipt back: the write that took it turned out to write nothing
 * (a refusal after the claim, an UPDATE that changed no row), so a corrected
 * call must not be swallowed. Does nothing when no receipt is in play.
 */
export async function releaseReceipt(db: ReceiptDb): Promise<void> {
  const slot = calls.getStore();
  if (!slot) return;
  await db.exec(`DELETE FROM write_receipts WHERE tool = $1 AND key_hash = $2 AND token = $3`, [slot.tool, slot.keyHash, slot.token]);
}

/**
 * Note the observation ids this call has kept so far, in the same transaction
 * as the row that kept the last of them, so a call that fails or dies
 * part-way leaves a receipt that says exactly which were kept.
 */
export async function noteKeptObservations(db: ReceiptDb, ids: readonly number[]): Promise<void> {
  const slot = calls.getStore();
  if (!slot) return;
  await db.exec(`UPDATE write_receipts SET result = jsonb_build_object('kept_observations', $1::jsonb), updated_at = NOW()
     WHERE tool = $2 AND key_hash = $3 AND token = $4`, [JSON.stringify(ids), slot.tool, slot.keyHash, slot.token]);
}

/**
 * The observations an earlier call of this tool kept before it stopped part-way, among `texts`, for the entity
 * named: text -> the id it was kept under. A corrected resend of a call that failed at its third observation is a
 * new call with a new key, and would write the first two again; this is how it finds them. Looks at failed
 * receipts (and those of calls that died: running, but not moved for the lease) of the last day, and at the rows
 * still there. Empty when no receipt is in play, or for a repeat said on purpose.
 */
export async function keptByEarlierCall(env: Env, entityName: string, texts: readonly string[]): Promise<Map<string, number>> {
  const slot = calls.getStore();
  const kept = new Map<string, number>();
  if (!slot || slot.repeat || !texts.length) return kept;
  const rows = await dbOf(env).many(`
    SELECT DISTINCT ON (o.content) o.content, o.id
    FROM write_receipts r
    CROSS JOIN LATERAL jsonb_array_elements_text(COALESCE(r.result -> 'kept_observations', '[]'::jsonb)) AS k(id)
    JOIN observations o ON o.id = k.id::int
    JOIN entities e ON e.id = o.entity_id
    WHERE r.tool = $1
      AND r.created_at > NOW() - make_interval(hours => $2)
      AND (r.state = 'failed' OR (r.state = 'running' AND r.updated_at < NOW() - make_interval(secs => $3)))
      AND o.content = ANY($4::text[])
      AND lower(regexp_replace(e.name, '[[:space:]]+', '', 'g')) = lower(regexp_replace($5, '[[:space:]]+', '', 'g'))
    ORDER BY o.content, o.id
  `, [slot.tool, RECEIPT_KEEP_HOURS, RECEIPT_LEASE_SECONDS, [...texts], entityName]);
  for (const row of rows as Array<Record<string, unknown>>) kept.set(String(row.content), Number(row.id));
  return kept;
}

/**
 * Run a write that was one or a few autocommitted statements. With a receipt
 * in play it runs on a transaction that takes the receipt first; otherwise it
 * is `fn(dbOf(env))`, as it was.
 */
export async function receiptedWrite<T>(env: Env, fn: (db: ReceiptDb) => Promise<T>): Promise<T> {
  if (!receiptActive()) return fn(dbOf(env));
  return withTx(env, async (tx) => {
    await takeReceipt(tx);
    return fn(tx);
  });
}

// ---------------------------------------------------------------------------
// Reading and settling a receipt
// ---------------------------------------------------------------------------

interface ReceiptRow {
  state: "running" | "done" | "failed";
  result: Record<string, unknown> | null;
  /** Seconds since the first transaction of the call committed its claim, by the database's clock. */
  age: number;
  /** Seconds since the call last moved. */
  idle: number;
}

async function readReceipt(env: Env, tool: string, keyHash: string, withinWindow: boolean): Promise<ReceiptRow | null> {
  const row = await readReceiptRow(env, tool, keyHash, withinWindow);
  if (!row) return null;
  const result = row.result;
  return {
    state: row.state as ReceiptRow["state"],
    result: isPlainObject(result) ? result : typeof result === "string" ? safeObject(result) : null,
    age: Number(row.age),
    idle: Number(row.idle),
  };
}

function readReceiptRow(env: Env, tool: string, keyHash: string, withinWindow: boolean): Promise<Record<string, unknown> | null> {
  return dbOf(env).one(`SELECT state, result,
            EXTRACT(EPOCH FROM (NOW() - created_at))::float8 AS age,
            EXTRACT(EPOCH FROM (NOW() - updated_at))::float8 AS idle
     FROM write_receipts
     WHERE tool = $1 AND key_hash = $2 AND (NOT $3::boolean OR created_at > NOW() - make_interval(secs => $4))`, [tool, keyHash, withinWindow, RECEIPT_WINDOW_SECONDS]);
}

function safeObject(text: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(text);
    return isPlainObject(v) ? v : null;
  } catch {
    return null;
  }
}

async function settle(env: Env, slot: Slot, state: "done" | "failed", store?: () => Json | Promise<Json>): Promise<void> {
  try {
    if (state === "done") {
      // Storing the answer is inside the try: an answer that cannot be kept must not turn a write that is done into an error.
      const result = store ? await store() : null;
      await dbOf(env).exec(`UPDATE write_receipts SET state = 'done', result = $1::jsonb, updated_at = NOW()
         WHERE tool = $2 AND key_hash = $3 AND token = $4`, [JSON.stringify(result), slot.tool, slot.keyHash, slot.token]);
    } else {
      // result keeps what the call noted of what it kept.
      await dbOf(env).exec(`UPDATE write_receipts SET state = 'failed', updated_at = NOW()
         WHERE tool = $1 AND key_hash = $2 AND token = $3 AND state = 'running'`, [slot.tool, slot.keyHash, slot.token]);
    }
  } catch (e) {
    // The write is done and the mind is owed its reply: the receipt stays
    // 'running', and a retry reads it as a call that died after writing.
    // The class only (SQLSTATE and constraint for a database error): a message can carry row values.
    console.error(`[receipts] ${slot.tool}: receipt not settled (${errClass(e)})`);
  }
}

let waitMs = 5_000;
let pollMs = 150;
/** Tests: how long a duplicate waits for a call that is still writing, and how often it looks. Returns the way back. */
export function setReceiptWaitForTests(wait: number, poll = Math.min(25, wait)): () => void {
  const was = { wait: waitMs, poll: pollMs };
  waitMs = wait;
  pollMs = poll;
  return () => { waitMs = was.wait; pollMs = was.poll; };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// The dispatcher
// ---------------------------------------------------------------------------

/** How a call's answer is kept on the receipt and given back. */
export interface ReceiptCodec<T> {
  /** The answer, as JSON to keep. */
  store(value: T): Json | Promise<Json>;
  /** False for an answer that is not a success (an HTTP 500 after the write): the receipt then says the call failed after writing. Default true. */
  ok?(value: T): boolean;
  /** The kept answer given back, with the line saying it was already written. */
  replay(stored: Record<string, unknown> | null, note: string): T;
}

export interface ReceiptCall {
  tool: string;
  /** The call's arguments, allow_repeat included or not (it is left out of the key). */
  params: Record<string, unknown>;
  /** allow_repeat: write again even inside the window. */
  repeat: boolean;
  /** Who is calling (ctx.actor): 'self' for the mind's tool calls, 'http:<X-Mind-Actor>' for a route. Part of the key. */
  actor: string;
}

function keptOf(row: ReceiptRow): number[] {
  const kept = row.result?.kept_observations;
  return Array.isArray(kept) ? kept.filter((n): n is number => typeof n === "number") : [];
}

/**
 * The first call's answer for a duplicate, or null when the receipt the claim
 * ran into is gone by the time it is read (the caller then writes, rather
 * than say "already written" of something nobody wrote).
 */
async function replayOf<T>(env: Env, call: ReceiptCall, keyHash: string, first: ReceiptRow | null, codec: ReceiptCodec<T>): Promise<T | null> {
  let row = first ?? await readReceipt(env, call.tool, keyHash, false);
  // The first call may still be writing: a duplicate that raced it waits a
  // little for its reply, rather than answering "still going" for a call that
  // finishes a moment later.
  const until = Date.now() + waitMs;
  while (row && row.state === "running" && row.idle < RECEIPT_LEASE_SECONDS && Date.now() < until) {
    await sleep(pollMs);
    row = (await readReceipt(env, call.tool, keyHash, false)) ?? row;
  }
  if (!row) return null;
  if (row.state === "done") return codec.replay(row.result, RECEIPT_SEEN(receiptAgo(row.age)));
  if (row.state === "running" && row.idle < RECEIPT_LEASE_SECONDS) return codec.replay(null, RECEIPT_RUNNING);
  // failed, or running but not moved for the lease: the call died or failed after writing.
  const kept = keptOf(row);
  return codec.replay(null, kept.length ? RECEIPT_FAILED_KEPT(kept) : RECEIPT_FAILED_WRITTEN);
}

/**
 * Run a call that may write, with a receipt. `run` is the handler. See the
 * file header.
 */
export async function withReceipt<T>(env: Env, call: ReceiptCall, run: () => Promise<T>, codec: ReceiptCodec<T>): Promise<T> {
  const keyHash = await receiptKey(call.tool, call.params, call.actor);
  if (!call.repeat) {
    const seen = await readReceipt(env, call.tool, keyHash, true);
    if (seen) return (await replayOf(env, call, keyHash, seen, codec))!;
  }
  // Twice at most: a claim that ran into a receipt which is gone by the time it is read (pruned, or handed back)
  // was never really lost, and the call is made again.
  for (let attempt = 0; ; attempt++) {
    const slot: Slot = {
      tool: call.tool, keyHash, token: crypto.randomUUID(), repeat: call.repeat, claimed: false, hit: false,
    };
    let value: T;
    let thrown: unknown;
    try {
      value = await calls.run(slot, run);
    } catch (e) {
      if (!slot.hit) {
        // Wrote (its claim committed with a row) and then failed: say so to a retry.
        if (slot.claimed) await settle(env, slot, "failed");
        throw e;
      }
      thrown = e;
      value = undefined as T;
    }
    if (slot.hit) {
      // A duplicate that raced the first (the transaction rolled back with nothing written), or whose handler
      // swallowed the hit: the first call's answer, never this call's own.
      const answer = await replayOf(env, call, keyHash, null, codec);
      if (answer !== null) return answer;
      if (attempt === 0) continue;
      throw thrown ?? new Error("write receipt: this call was refused as a duplicate and the receipt it ran into is gone; nothing was written");
    }
    if (slot.claimed) {
      if (codec.ok?.(value) === false) await settle(env, slot, "failed");
      else await settle(env, slot, "done", () => codec.store(value));
    }
    return value;
  }
}

// ---------------------------------------------------------------------------
// MCP tool calls
// ---------------------------------------------------------------------------

/**
 * The tools whose calls take receipts: every tool that creates a row, or
 * moves a counter by being called again. `writes` says which calls of a tool
 * can write at all (a lesson_keep with no text is a list), so a read does not
 * look for a receipt. A tool is listed here and takes its claim where it
 * writes (takeReceipt, receiptedWrite); listing it without the claim written
 * is a tool that is told about allow_repeat and never swallowed.
 */
const given = (v: unknown): boolean => typeof v === "string" && v.trim() !== "";

export const RECEIPT_TOOLS: Readonly<Record<string, { writes?: (params: Record<string, unknown>) => boolean }>> = {
  // Memory.
  mind_write: {},
  episode_record: {},
  // Every sit writes its note (sit_note is required). The same note on the same memory is a retry; another note is another sit.
  mind_sit: { writes: (p) => given(p.sit_note) },
  // Holding.
  active_carry: {},
  active_append: {},
  active_tense: { writes: (p) => p.action === "add" },
  active_context: { writes: (p) => p.action === "set" },
  // Weather and the body.
  weather_log: { writes: (p) => given(p.feeling) && !p.clear && (p.clear_id === undefined || p.clear_id === null) },
  small_joy: {},
  quietly_want: {},
  drive_perceive: {},
  drive_touch: {},
  drive_pulse: {},
  // The ledger of claims, and what is learned from it.
  predict: { writes: (p) => given(p.claim) },
  predict_contest: {},
  lesson_keep: { writes: (p) => given(p.text) },
  lesson_outcome: {},
  // The self. A refusal carries its reason, a calibrate keeps the row as it stood in the history, a hold with a note keeps the note,
  // an assert moves a counter (and may keep a ledger row): the same call again is a retry. A deliberate repeat says allow_repeat.
  compass_assert: {},
  compass_refuse: {},
  compass_calibrate: {},
  compass_hold: { writes: (p) => given(p.note) },
  spine_amend: { writes: (p) => p.action === undefined || p.action === null || p.action === "add" },
  self_mark: {},
  organ_grow: { writes: (p) => !given(p.retire) },
  // Links the mind writes.
  mind_link: { writes: (p) => p.action === undefined || p.action === null || p.action === "link" },
};

/** Whether this call of this tool may write, and so takes a receipt. */
export function takesReceipt(tool: string, params: Record<string, unknown>): boolean {
  if (!Object.hasOwn(RECEIPT_TOOLS, tool)) return false;
  const spec = RECEIPT_TOOLS[tool];
  return spec.writes ? spec.writes(params) : true;
}

const objectOrNull = (s: string): Record<string, unknown> | null => safeObject(s.trim());

/**
 * The line added to a reply. JSON replies (a few tools answer in JSON) get it
 * as one more key, so they still parse; the rest, on a new line.
 */
export function withReceiptNote(reply: string, note: string, options: { json?: boolean; indent?: number } = {}): string {
  const text = reply.trim();
  if (text.startsWith("{") && text.endsWith("}")) {
    const parsed = objectOrNull(text);
    if (parsed) return JSON.stringify({ ...parsed, already_written: note }, null, options.indent ?? 2);
  }
  // A body that is JSON and not an object (an HTTP reply) is given back as it is.
  return options.json ? reply : `${reply.trimEnd()}\n${note}`;
}

const mcpCodec: ReceiptCodec<string> = {
  store: (reply) => ({ reply }),
  replay: (stored, note) => (typeof stored?.reply === "string" ? withReceiptNote(stored.reply, note) : note),
};

/**
 * One MCP tool call, with its receipt when it is a tool that takes them.
 * allow_repeat is the mind's say-so and never reaches the handler.
 */
export async function receiptedToolCall(
  env: Env,
  tool: string,
  params: Record<string, unknown>,
  handler: (env: Env, params: Record<string, unknown>) => Promise<string>,
  /** A verb the registry does not list (a grown organ's) that writes an entry: it takes receipts whatever its name. */
  options: { grown?: boolean } = {}
): Promise<string> {
  const takes = options.grown !== undefined ? options.grown : takesReceipt(tool, params);
  if (!takes) return handler(env, params);
  const { allow_repeat: allowRepeat, ...rest } = params;
  return withReceipt(env, { tool, params: rest, repeat: allowRepeat === true, actor: mcpContext().actor }, () => handler(env, rest), mcpCodec);
}

/** The allow_repeat property a tool that takes receipts lists. */
export const ALLOW_REPEAT_PROPERTY = { type: "boolean", description: ALLOW_REPEAT_DESCRIPTION } as const;

/** A tool definition that takes receipts, with allow_repeat listed; any other, as it was. */
export function withAllowRepeat<T extends { name: string; inputSchema: Record<string, unknown> }>(tool: T): T {
  if (!Object.hasOwn(RECEIPT_TOOLS, tool.name)) return tool;
  const properties = (tool.inputSchema.properties ?? {}) as Record<string, unknown>;
  if ("allow_repeat" in properties) return tool;
  return { ...tool, inputSchema: { ...tool.inputSchema, properties: { ...properties, allow_repeat: ALLOW_REPEAT_PROPERTY } } };
}
