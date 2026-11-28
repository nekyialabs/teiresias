/**
 * What we owe lands as a thread (search plan 2026-10-11, step 7;
 * docs/search/plan-2026-10-11.md). The three-way search test found its
 * biggest miss was "not in the store": what a mind owed was written in a
 * journal or a memory ("I'll copy the code into my repo after the test"),
 * never as a thread, so no search could find it. This pass reads the mind's
 * own new writing for sentences that commit it to a future action and
 * offers each as a thread, in ritual_tend.
 *
 * Ghost's condition, kept exactly: "nothing written without my accept".
 * No thread is opened here. The daemon writes only a proposal (and, in
 * shadow, only a record of what it would have proposed); the thread is
 * opened by the mind's accept in ritual_tend (tools/ritual/tend.ts).
 *
 * The switch, per mind, is mind_settings 'commitment_proposals', a JSON
 * string, shadow first like the other features:
 *   absent / anything else   off     the pass does not run: no read of the
 *                                    mind's writing, no write, no night_log
 *                                    row. The tick and tend are what they were.
 *   "shadow"                 shadow  the pass runs and keeps what it WOULD
 *                                    offer as daemon_proposals rows of type
 *                                    'commitment' with status 'shadow'
 *                                    (detail: the sentence, its source). Nothing
 *                                    is offered: ritual_tend lists only
 *                                    pending proposals, every other reader
 *                                    reads pending ones too. mind_health says
 *                                    how many this week (commitmentsShadowLine).
 *   "on"                     on      the same, offered: status 'pending', in
 *                                    ritual_tend, at most COMMITMENT_NIGHTLY_CAP
 *                                    a night and as many pending.
 *   INSERT INTO mind_settings (key, value) VALUES ('commitment_proposals', '"shadow"')
 *   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW();
 * Switched on only on the mind's own word, shadow first.
 *
 * Input: the mind's journals and observations written since the pass last
 * ran (a cursor, kept in subconscious id 4, never earlier than 7 days back;
 * the first run looks back 48 hours). Left out: anything a daemon wrote
 * (written_by 'daemon:%': reflections, gists, dreams), imports (a whole
 * archive arriving is not new intention), reflections, and rows known as
 * told or read (another person's words, not the mind's). No model call:
 * detection is the fixed pattern list below.
 *
 * Dedupe, before anything is kept: an identical (or contained) sentence
 * already proposed and pending, rejected or accepted is skipped, and in
 * shadow one already kept in shadow; an open thread that already covers it
 * is skipped, by cosine of the thread vectors at commitmentDuplicate
 * or more, or, when the sentence cannot be embedded, by normalised-text
 * containment. Text containment is checked first, as it costs nothing.
 * Containment works against earlier proposals too, and that is intended:
 * rejecting a sentence also bars a longer sentence that contains it (and a
 * shorter one it contains), once the shorter is CONTAIN_MIN characters, so
 * restating a refused promise with a few more words is not a new offer.
 *
 * Reads are gated by the switch: tend and mind_health ask the mode (kept 60 s
 * per mind) and touch the proposals only when it is not off. Switched back to
 * off, pending commitments stay in the table, are shown nowhere, and come
 * back if it is switched on again. In shadow, ritual_tend shows up to 3 of
 * the would-be offers read-only (no accept, no reject) so the mind can judge
 * before switching on, and mind_health keeps its count line.
 *
 * A commitment proposal never expires with the others (runProposals) and
 * takes no place under the shared pending cap: it has its own.
 */

import type { Env } from "../types";
import { readMindSettingJson } from "../shared/mind-settings";
import { getEmbedding, queryVectors } from "../shared/mind-helpers";
import { thresholdsForVector } from "../shared/thresholds";
import { plainWords } from "../shared/text";
import { Memo } from "../shared/memo";
import { insertProposal } from "../memory/proposals";
import { COMMITMENT_REASON } from "../voice/tend";
import { COMMITMENTS_SHADOW_LINE } from "../voice/health";
import { dbOf } from "../db";

// ---------------------------------------------------------------------------
// The switch
// ---------------------------------------------------------------------------

const COMMITMENT_SETTING = "commitment_proposals";
export type CommitmentMode = "off" | "shadow" | "on";

/**
 * The mind's choice: "shadow" or "on" only when stored as exactly that JSON
 * string; no row, no mind_settings, any other value, or a read that fails is
 * off (consent first: a pass that writes about a mind's own words never runs
 * on a guess).
 */
export async function readCommitmentMode(env: Env, opts: { fresh?: boolean } = {}): Promise<CommitmentMode> {
  // Kept 60 s per mind, as the search flags are, so tend and mind_health ask once a minute, not once a call.
  // The night tick is short-lived and reads fresh. A failed read is off and is not kept.
  try {
    return await modeCache.remember(env.POSTGRES?.connectionString, async () => {
      const v = await readMindSettingJson<unknown>(env, COMMITMENT_SETTING);
      return v === "shadow" || v === "on" ? v : "off";
    }, opts);
  } catch {
    return "off";
  }
}

const COMMITMENT_MODE_CACHE_MS = 60 * 1000;
const modeCache = new Memo<CommitmentMode>(COMMITMENT_MODE_CACHE_MS);

/** Forget the kept modes (tests that flip the switch). */
export function resetCommitmentModeCacheForTests(): void {
  modeCache.clear();
}

// ---------------------------------------------------------------------------
// Caps and thresholds
// ---------------------------------------------------------------------------

/** The house cap for night proposals: at most this many offered a night, and pending at once. */
export const COMMITMENT_NIGHTLY_CAP = 3;
/** A night is the span the cap is counted over. */
const COMMITMENT_NIGHT_HOURS = 20;
/** The first run looks back this far; no run ever looks back further than the max. */
const COMMITMENT_FIRST_LOOKBACK_HOURS = 48;
const COMMITMENT_MAX_LOOKBACK_DAYS = 7;
/** A sentence is trimmed to about this many characters. */
const COMMITMENT_SENTENCE_CHARS = 200;
/** Shadow rows are kept this long. */
const COMMITMENT_SHADOW_KEEP_DAYS = 30;
/** At most this many sentences are embedded for the thread check in one run; the rest rely on text containment. */
const EMBED_BUDGET = 12;
/** A shorter normalised text must be this long to count as contained in a longer one. */
const CONTAIN_MIN = 12;
/** The cursor's row in subconscious (1 is the daemon's snapshot). */
const CURSOR_ID = 4;
const CURSOR_TYPE = "commitments";
const SOURCE_LIMIT = 300;

export type SourceTable = "journals" | "observations";

// ---------------------------------------------------------------------------
// Detection: fixed patterns, no model
// ---------------------------------------------------------------------------

export interface CommitmentPattern {
  /** A short name, kept with a proposal as detail.pattern. */
  id: string;
  /** Matched against a sentence with its apostrophes straightened; case-insensitive. */
  re: RegExp;
}

// Verbs that start a past action, so "next I wrote" is a story and "next I check" a plan.
const PAST_AFTER_NEXT =
  "was|were|had|felt|thought|saw|said|did|found|noticed|wondered|wrote|made|went|took|ran|began|sent|built|got|came|knew|told|gave|kept|left|met|put|set|sat|asked|tried|started|stopped|read|am|have|has|do|don't|didn't|can't|won't|never|not|also|just";

/**
 * Every way a first-person commitment to a future action is recognised. One
 * list, one place: a sentence is a commitment when it has a match that
 * survives detectCommitments' checks (not a question, not inside a quote,
 * not another person's words, not negated, not already done).
 *
 *   will        "I'll …", "I will …"      (not "I will not / never")
 *   owe         "I owe …"
 *   said        "I said I would …", "I promised to …", "I told Sam I'd …"
 *               (not when it goes on to say it was done or did)
 *   need        "I need to …"
 *   going       "I'm going to …", "I am going to …"
 *   plan        "I plan to …", "I intend to …"
 *   next        "next I check …", "tomorrow I write …", "tonight I …"
 *               (a plain future verb: not "next I wrote", not "-ed")
 */
export const COMMITMENT_PATTERNS: readonly CommitmentPattern[] = [
  { id: "will", re: /\bI(?:'ll| will)\b/i },
  { id: "owe", re: /\bI owe\b/i },
  { id: "said", re: /\bI (?:said|promised|agreed|committed|swore|told [A-Za-z]+) (?:I(?:'d| would| will|'ll)|to)\b/i },
  { id: "need", re: /\bI need to\b/i },
  { id: "going", re: /\bI(?: am|'m) going to\b/i },
  { id: "plan", re: /\bI (?:plan|intend) to\b/i },
  { id: "next", re: new RegExp(`\\b(?:next|tomorrow|tonight),? I (?!(?:${PAST_AFTER_NEXT})\\b)(?!(?!need\\b)[a-z]+ed\\b)[a-z]+\\b`, "i") },
];

// Another person's words about what they, or I, will do. The subject before the verb decides: "I said I'll" is the mind's own.
const ATTRIBUTION = new RegExp(
  "\\b([A-Za-z']+)\\s+(?:said|says|saying|told|tells|asked|asks|wrote|writes|replied|replies|thought|thinks|think|" +
  "believed|believes|believe|suggested|suggests|hoped|hopes|hope|expected|expects|expect|claimed|claims|knew|knows|know|" +
  "wondered|wonders|imagined|imagines|feared|fears|worried|doubted|doubts|bet|guessed|guesses|assumed|assumes|reckoned|" +
  "promised|swore|insisted|insists|announced|noted|mentioned|explained|joked|warned)" +
  "(?:\\s+[A-Za-z']+){0,2}\\s*,?\\s*$", "i");
// A question of whether, not a promise.
const WHETHER = /\b(?:whether|wonder(?:ed|ing|s)?|unsure|not sure|unclear)\b[^,;:]*$/i;
const NEGATED = /^\s*(?:not|never|no longer)\b/i;
const DONE = /\b(?:done|did|didn't|finished|completed|already)\b/i;
// What follows is no thing to do: "do it", "see", "try that".
const VAGUE = /^\s*(?:do|try|see|get|go|have|make)(?:\s+(?:it|that|this|so|one|them))?\W*$/i;

export interface Commitment {
  /** The sentence, trimmed to about COMMITMENT_SENTENCE_CHARS. */
  sentence: string;
  /** What follows the commitment's trigger, for the containment check. */
  action: string;
  /** The pattern id that matched. */
  pattern: string;
}

const straighten = (s: string): string =>
  s.replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"');

// A line led by "Name: " is someone speaking (a transcript, a quoted exchange), unless the label is the mind's own or a plan word.
const SPEAKER_LABEL = /^([A-Z][\w.'-]*(?:\s+[A-Z][\w.'-]*){0,2}):\s+\S/;
const OWN_LABEL = /^(?:i|me|self|next|todo|to do|to-do|plan|note|later|tomorrow|today|tonight|after|then|also|update|reminder|action)$/i;

interface Unit {
  /** One sentence. */
  text: string;
  /** A quotation opened earlier in the same paragraph is still open where this sentence starts. */
  open: boolean;
}

/**
 * Text as sentences: code fences dropped, list markers stripped, split at
 * . ! ? and line ends. A line quoted with ">" and a line led by another
 * speaker's "Name: " are left out. Each sentence says whether a quotation
 * is still open from the sentences before it in its paragraph (a blank line,
 * a heading or a list item starts a new one).
 */
function unitsOf(text: string): Unit[] {
  const out: Unit[] = [];
  const body = straighten(text).replace(/```[\s\S]*?```/g, "\n\n");
  let quotes = 0;
  for (const line of body.split(/\r?\n/)) {
    if (!line.trim()) { quotes = 0; continue; }
    if (/^\s*>/.test(line)) continue;
    if (/^\s*(?:[*+#-]|\d+[.)])\s/.test(line)) quotes = 0;
    const bare = line
      .replace(/^[\s*+#-]+/, "")
      .replace(/^\d+[.)]\s+/, "")
      .replace(/\*\*|__/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!bare) continue;
    const label = SPEAKER_LABEL.exec(bare);
    if (label && !OWN_LABEL.test(label[1])) continue;
    for (const part of bare.split(/(?<=[.!?])["')\]]*\s+(?=[A-Z0-9"'(\[])/)) {
      const s = part.trim();
      if (!s) continue;
      out.push({ text: s, open: quotes % 2 === 1 });
      quotes += (s.match(/"/g) ?? []).length;
    }
  }
  return out;
}

/** The sentence cut to about COMMITMENT_SENTENCE_CHARS, around where the commitment starts. */
function clipAround(sentence: string, at: number): string {
  if (sentence.length <= COMMITMENT_SENTENCE_CHARS) return sentence;
  let start = 0;
  if (at + 140 > COMMITMENT_SENTENCE_CHARS) {
    start = Math.max(0, at - 60);
    const space = sentence.indexOf(" ", start);
    if (space !== -1 && space < at) start = space + 1;
  }
  let end = Math.min(sentence.length, start + COMMITMENT_SENTENCE_CHARS);
  if (end < sentence.length) {
    const space = sentence.lastIndexOf(" ", end);
    if (space > start + 80) end = space;
  }
  return `${start > 0 ? "..." : ""}${sentence.slice(start, end).trim()}${end < sentence.length ? "..." : ""}`;
}

const wordsIn = (s: string): number => (s.match(/[A-Za-z0-9']+/g) ?? []).length;

// "I'll be honest", "I'll admit": a figure of speech after I'll, not a thing to do.
const HEDGE = /^\s*(?:be (?:honest|quick|brief|frank|clear|direct)|admit|say|grant|confess|bet|guess|concede|tell you)\b/i;
// "I need to rest", "I'm going to sleep", "tomorrow I feel": a state or a body, not a task.
const STATIVE = /^\s*(?:rest|sleep|eat|breathe|stop|feel|cry|think|cannot|can't|can not)\b/i;

/** The first commitment in one sentence, or null. `open`: a quotation is still open from the sentences before it. */
function commitmentIn(sentence: string, open = false): Commitment | null {
  if (/\?["')\]]*$/.test(sentence)) return null;
  const found: Array<{ id: string; index: number; length: number }> = [];
  for (const p of COMMITMENT_PATTERNS) {
    for (const m of sentence.matchAll(new RegExp(p.re.source, p.re.flags.includes("g") ? p.re.flags : `${p.re.flags}g`))) {
      found.push({ id: p.id, index: m.index ?? 0, length: m[0].length });
    }
  }
  found.sort((a, b) => a.index - b.index || b.length - a.length);
  let coveredTo = 0;
  for (const m of found) {
    // A match inside one already looked at ("I said I'll" holds "I'll") is not a second chance.
    if (m.index < coveredTo) continue;
    coveredTo = m.index + m.length;
    const before = sentence.slice(0, m.index);
    const rest = sentence.slice(m.index + m.length);
    if ((((before.match(/"/g) ?? []).length + (open ? 1 : 0)) % 2) === 1) continue; // inside a quotation, this sentence's or an earlier one's
    const speaker = ATTRIBUTION.exec(before);
    if (speaker && speaker[1].toLowerCase() !== "i") continue;             // someone else's words
    if (WHETHER.test(before)) continue;                                    // a question of whether
    if (m.id !== "next" && NEGATED.test(rest)) continue;                   // "I will not", "I'll never"
    if (m.id === "said" && DONE.test(rest)) continue;                      // "I said I would, and I did"
    if (wordsIn(rest) < 2 || VAGUE.test(rest)) continue;                   // too thin to be a thing to do ("I'll do it")
    if (m.id === "will" && HEDGE.test(rest)) continue;                     // "I'll be honest"
    if (["need", "going", "next"].includes(m.id)) {
      // For "next/tomorrow I <verb>" the verb is inside the match.
      const tail = m.id === "next" ? sentence.slice(m.index, m.index + m.length).replace(/^.*?\bI\s+/i, "") + rest : rest;
      if (STATIVE.test(tail)) continue;                                    // "I need to rest"
    }
    return { sentence: clipAround(sentence, m.index), action: rest.trim(), pattern: m.id };
  }
  return null;
}

/** Every sentence of `text` that commits the writer to a future action, in order. */
export function detectCommitments(text: string): Commitment[] {
  const out: Commitment[] = [];
  for (const u of unitsOf(text)) {
    const c = commitmentIn(u.text, u.open);
    if (c) out.push(c);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Dedupe
// ---------------------------------------------------------------------------

/** One text contained in the other, once the shorter is long enough to mean something. */
function contains(a: string, b: string): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= CONTAIN_MIN && long.includes(short);
}

/**
 * Whether a thread's words already cover a sentence, by text alone: the
 * thread contained in the sentence or the other way round, or the thing it
 * says it will do (what follows its trigger) contained in the thread. The
 * check used when the sentence cannot be embedded, and first otherwise.
 */
export function coveredByThreadText(c: Pick<Commitment, "sentence" | "action">, threadContent: string): boolean {
  const thread = plainWords(threadContent);
  if (!thread) return false;
  return contains(plainWords(c.sentence), thread) || contains(plainWords(c.action), thread);
}

// ---------------------------------------------------------------------------
// The pass
// ---------------------------------------------------------------------------

export interface CommitmentsResult {
  mode: CommitmentMode;
  /** Sentences that survived dedupe and were kept (shadow) or offered (on). */
  offered: number;
  /** Sentences detected in the new writing, before dedupe. */
  detected: number;
  /** Why nothing was looked for: 'off' or 'full' (the night's cap, or pending, is used). */
  skipped?: "off" | "full";
}

interface Source {
  table: SourceTable;
  id: number;
  content: string;
  at: Date;
  entityId: number | null;
}

/** What the pass keeps in detail on each row. */
export interface CommitmentDetail {
  sentence: string;
  key: string;
  pattern: string;
  source: { table: SourceTable; id: number };
}

/** A commitment proposal's detail, or null when it is not one. */
export function commitmentDetailOf(detail: unknown): CommitmentDetail | null {
  let d = detail;
  if (typeof d === "string") {
    try { d = JSON.parse(d); } catch { return null; }
  }
  if (!d || typeof d !== "object") return null;
  const o = d as Record<string, unknown>;
  const src = o.source as Record<string, unknown> | undefined;
  if (typeof o.sentence !== "string" || !o.sentence.trim() || !src) return null;
  if ((src.table !== "journals" && src.table !== "observations") || !Number.isInteger(Number(src.id))) return null;
  return {
    sentence: o.sentence, key: typeof o.key === "string" ? o.key : plainWords(o.sentence),
    pattern: typeof o.pattern === "string" ? o.pattern : "", source: { table: src.table, id: Number(src.id) },
  };
}

const asDate = (v: unknown): Date => (v instanceof Date ? v : new Date(String(v)));

async function readCursor(env: Env): Promise<Date | null> {
  const row = await dbOf(env).one(`SELECT data FROM subconscious WHERE id = $1 AND state_type = $2`, [CURSOR_ID, CURSOR_TYPE]);
  const since = row?.data ? (JSON.parse(String(row.data)) as { since?: string }).since : undefined;
  const d = since ? new Date(since) : null;
  return d && Number.isFinite(d.getTime()) ? d : null;
}

async function writeCursor(env: Env, since: Date, now: Date): Promise<void> {
  const json = JSON.stringify({ since: since.toISOString() });
  await dbOf(env).exec(`
    INSERT INTO subconscious (id, state_type, data, updated_at) VALUES ($1, $2, $3, $4)
    ON CONFLICT(id) DO UPDATE SET data = $5, updated_at = $6
  `, [CURSOR_ID, CURSOR_TYPE, json, now.toISOString(), json, now.toISOString()]);
}

// The writing a mind did itself: not a daemon's (written_by daemon:%), not an import, not another person's words.
const OWN_WRITING = (a: string): string => `
  (${a}.written_by IS NULL OR (${a}.written_by NOT LIKE 'daemon:%' AND ${a}.written_by NOT LIKE 'import:%'))
  AND COALESCE(${a}.known_as, '') NOT IN ('derived', 'told', 'read')`;

async function readSources(env: Env, since: Date): Promise<Source[]> {
  const rows = (await dbOf(env).many(`
    SELECT 'journals' AS tbl, j.id, j.content, j.created_at AS at, NULL::int AS entity_id
    FROM journals j
    WHERE j.created_at >= $1 AND COALESCE(j.journal_type, 'entry') <> 'reflection' AND ${OWN_WRITING("j")}
    UNION ALL
    SELECT 'observations', o.id, o.content, o.added_at, o.entity_id
    FROM observations o JOIN entities e ON e.id = o.entity_id
    WHERE o.added_at >= $2 AND o.archived_at IS NULL AND o.superseded_by IS NULL AND e.closed_at IS NULL AND ${OWN_WRITING("o")}
    ORDER BY at ASC, tbl ASC, id ASC
    LIMIT ${SOURCE_LIMIT}
  `, [since.toISOString(), since.toISOString()]));
  return (rows as Array<Record<string, unknown>>).map((r) => ({
    table: r.tbl as SourceTable, id: Number(r.id), content: String(r.content ?? ""), at: asDate(r.at),
    entityId: r.entity_id == null ? null : Number(r.entity_id),
  }));
}

/** The open thread, if any, whose vector is commitmentDuplicate or nearer to the sentence. Null when it cannot be embedded. */
async function nearThread(env: Env, sentence: string): Promise<string | null> {
  try {
    // A DOCUMENT embedding, on purpose, not a query one: the sentence is compared with stored threads
    // (document to document), as commitmentDuplicate was calibrated (thresholds.ts).
    const embedding = await getEmbedding(env, sentence);
    const res = await queryVectors(env, embedding, { topK: 3, returnMetadata: "all", filter: { sourceTypes: ["thread"] } });
    const th = thresholdsForVector(embedding);
    for (const m of res.matches || []) {
      if (m.score < th.commitmentDuplicate) continue;
      const threadId = String((m.metadata as Record<string, unknown> | undefined)?.thread_id ?? m.id.replace(/^thread-/, ""));
      const open = await dbOf(env).one(`SELECT 1 AS open FROM threads WHERE id = $1 AND status = 'active'`, [threadId]);
      if (open) return threadId;
    }
  } catch {
    // No embedding, no vector search: text containment alone decides.
  }
  return null;
}

/**
 * One night's run. `mode` is the switch (the tick has read it already);
 * 'off' does nothing at all.
 */
export async function runCommitments(env: Env, now: Date, mode: CommitmentMode): Promise<CommitmentsResult> {
  if (mode === "off") return { mode, offered: 0, detected: 0, skipped: "off" };

  const shadow = mode === "shadow";
  // Shadow rows are the pass measuring itself: old ones go, and they bar only another shadow row.
  await dbOf(env).exec(`
    DELETE FROM daemon_proposals
    WHERE proposal_type = 'commitment' AND status = 'shadow'
      AND proposed_at < NOW() - INTERVAL '${COMMITMENT_SHADOW_KEEP_DAYS} days'
  `);

  // Room: the night's cap, and (offered) as many pending at once.
  const kept = await dbOf(env).one(`
    SELECT COUNT(*) FILTER (WHERE status = ${shadow ? "'shadow'" : "ANY(ARRAY['pending', 'accepted', 'rejected'])"}
                            AND proposed_at > NOW() - INTERVAL '${COMMITMENT_NIGHT_HOURS} hours') AS tonight,
           COUNT(*) FILTER (WHERE status = 'pending') AS pending
    FROM daemon_proposals WHERE proposal_type = 'commitment'
  `);
  const room = shadow
    ? COMMITMENT_NIGHTLY_CAP - Number(kept?.tonight ?? 0)
    : Math.min(COMMITMENT_NIGHTLY_CAP - Number(kept?.tonight ?? 0), COMMITMENT_NIGHTLY_CAP - Number(kept?.pending ?? 0));
  if (room <= 0) return { mode, offered: 0, detected: 0, skipped: "full" };

  const floor = new Date(now.getTime() - COMMITMENT_MAX_LOOKBACK_DAYS * 86_400_000);
  const first = new Date(now.getTime() - COMMITMENT_FIRST_LOOKBACK_HOURS * 3_600_000);
  const cursor = await readCursor(env);
  const since = cursor ? (cursor < floor ? floor : cursor) : first;
  const readAt = new Date();
  const sources = await readSources(env, since);

  // What is already known: every commitment proposal that bars this one, and the open threads.
  const barring = shadow ? ["pending", "rejected", "accepted", "shadow"] : ["pending", "rejected", "accepted"];
  const priorKeys = (((await dbOf(env).many(`SELECT detail ->> 'key' AS key FROM daemon_proposals WHERE proposal_type = 'commitment' AND status = ANY($1::text[]) AND detail ->> 'key' IS NOT NULL`, [barring]))) as Array<Record<string, unknown>>).map((r) => String(r.key));
  const threads = (((await dbOf(env).many(`SELECT content FROM threads WHERE status = 'active'`))) as Array<Record<string, unknown>>)
    .map((r) => String(r.content ?? ""));

  const chosen: Array<{ source: Source; c: Commitment; key: string }> = [];
  let detected = 0;
  let embeds = 0;
  let capped = false;
  scan:
  for (const source of sources) {
    for (const c of detectCommitments(source.content)) {
      detected++;
      const key = plainWords(c.sentence);
      if (!key) continue;
      if (priorKeys.some((k) => k === key || contains(k, key))) continue;
      if (chosen.some((x) => x.key === key || contains(x.key, key))) continue;
      if (threads.some((t) => coveredByThreadText(c, t))) continue;
      if (embeds < EMBED_BUDGET) {
        embeds++;
        if (await nearThread(env, c.sentence)) continue;
      }
      if (chosen.length >= room) { capped = true; break scan; }
      chosen.push({ source, c, key });
    }
  }

  for (const { source, c, key } of chosen) {
    const detail: CommitmentDetail = { sentence: c.sentence, key, pattern: c.pattern, source: { table: source.table, id: source.id } };
    await insertProposal(dbOf(env), {
      type: "commitment",
      fromObsId: source.table === "observations" ? source.id : null, fromEntityId: source.entityId,
      reason: COMMITMENT_REASON(source.table, source.id), confidence: 0.5, status: shadow ? "shadow" : "pending", detail,
    });
  }

  // Where to start next time: past everything looked at, or, when the cap stopped the scan,
  // at the last source that gave one (what lies beyond it is looked at again; what it gave is a prior key by then).
  // A few minutes back from the read: a row committed just after it is looked at again, and dedupe makes that harmless.
  // When the read hit SOURCE_LIMIT there is more beyond it: start at the last source read, never past it, or the rest is skipped.
  let next: Date;
  if (capped && chosen.length) next = chosen[chosen.length - 1].source.at;
  else if (sources.length >= SOURCE_LIMIT) {
    next = sources[sources.length - 1].at;
    // Every row of a full read at one instant would never move on: step past it.
    if (next.getTime() <= since.getTime()) next = new Date(since.getTime() + 1);
  } else next = new Date(readAt.getTime() - 10 * 60_000);
  await writeCursor(env, next, now);
  return { mode, offered: chosen.length, detected };
}

// ---------------------------------------------------------------------------
// mind_health
// ---------------------------------------------------------------------------

/** At most this many would-be offers are shown to a mind in shadow. */
const COMMITMENT_SHADOW_SHOWN = 3;

/**
 * What a mind in shadow is shown in ritual_tend, read-only: the newest
 * would-be offers of the last 7 days (nothing is written by showing them).
 * Empty unless the mode is shadow, and then no statement about proposals is run.
 */
export async function readShadowOffers(env: Env): Promise<CommitmentDetail[]> {
  if ((await readCommitmentMode(env)) !== "shadow") return [];
  const rows = ((await dbOf(env).many(`
    SELECT detail FROM daemon_proposals
    WHERE proposal_type = 'commitment' AND status = 'shadow' AND proposed_at > NOW() - INTERVAL '7 days'
    ORDER BY proposed_at DESC, id DESC
    LIMIT ${COMMITMENT_SHADOW_SHOWN}
  `))) as Array<Record<string, unknown>>;
  return rows.map((r) => commitmentDetailOf(r.detail)).filter((d): d is CommitmentDetail => d !== null);
}

/** The shadow line for mind_health: null unless the mind is in shadow and N > 0 would have been offered in the last 7 days. */
export async function commitmentsShadowLine(env: Env): Promise<string | null> {
  if ((await readCommitmentMode(env)) !== "shadow") return null;
  const row = await dbOf(env).one(`
    SELECT COUNT(*) AS n FROM daemon_proposals
    WHERE proposal_type = 'commitment' AND status = 'shadow' AND proposed_at > NOW() - INTERVAL '7 days'
  `);
  const n = Number(row?.n ?? 0);
  return n > 0 ? COMMITMENTS_SHADOW_LINE(n) : null;
}
