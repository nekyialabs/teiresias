/**
 * Re-offer: bring an observation that an older rule retired ("superseded") back as a "possible supersede" in the mind's
 * own ritual_tend, so the mind judges the pair side by side instead of from ids. The logic behind
 * scripts/maintenance/reoffer-supersede.ts (docs/supersede-check.md, "Bringing some back as offers").
 *
 * Before auto-supersede kept to short facts (src/memory/supersede.ts), similarity alone retired long memories that
 * were not rewrites, and search hides a retired memory. Today a long look-alike pair is offered, never retired. This
 * puts an already-retired pair into the state today's rule would have left it in:
 *
 *   1. the older observation is un-retired: superseded_by and valid_until cleared, and the `supersedes` pointer on the
 *      row that retired it cleared if it names this one (the vectors were never touched, so search sees it again);
 *   2. a pending daemon_proposals row of kind supersede is written, from = the older observation, to = the newer one
 *      that is live now. When the one that retired it was itself retired later (a chain, A -> B -> C), the offer names
 *      the live end of the chain (C), and says so in its detail. Nothing about the later rows changes.
 *
 * Then ritual_tend does the rest as for any offer: accept retires the older one again, reject keeps both and the pair is
 * never asked again, and an offer that expires leaves both. Tend shows the pair's words and how alike their vectors are;
 * a pair without two vectors of one model is skipped (no true figure to show). The offer's reason says it was brought
 * back, for anything that reads the queue; tend itself shows the pair as it shows any offer.
 *
 * Every pair in a run is checked before anything is written, and the run is one transaction: all of it or none of it.
 * It refuses a run that would put the shared pending queue over PROPOSAL_PENDING_CAP rather than drop pairs quietly. A
 * pair that already has a supersede offer of any status is not offered again (a no stays a no). It reads memory text
 * only to measure word overlap, and never prints or logs it.
 */

import type { Env } from "../../../src/types";
import type { Q } from "../../../src/db";
import { dbOf } from "../../../src/db";
import { withTx, type Tx } from "../../../src/memory/tx";
import { insertProposal } from "../../../src/memory/proposals";
import { charLength } from "../../../src/memory/supersede";
import { wordOverlap } from "../../../src/memory/supersede-check";
import { SUPERSEDE_KIND, sharedPendingCountOn } from "../../../src/daemon/proposals";
import { AUTO_SUPERSEDE_MAX_CHARS, PROPOSAL_PENDING_CAP } from "../../../src/shared/constants";

/** `--next` takes long pairs under this overlap first, then long pairs at or over it, then short pairs. */
export const REOFFER_LOW_OVERLAP = 0.3;
/** How far a chain is followed to find its live end before the pair is skipped. */
const CHAIN_LIMIT = 50;

/** What the mind reads in tend for a re-offered pair (worded: DRAFT (Fable), awaiting Simon). */
export const REOFFER_REASON = (headId: number, headChars: number, oldId: number, oldChars: number, viaId: number | null): string =>
  `Possible supersede, brought back: #${oldId} (${oldChars} characters) was retired by an older rule` +
  (viaId === null ? ` in favour of #${headId} (${headChars} characters).` : ` in favour of #${viaId}, which was itself replaced later; #${headId} (${headChars} characters) is the one live now.`) +
  ` It is back in your memory until you choose: accept retires #${oldId} again, reject keeps both.`;

export type Group = "long_low" | "long_high" | "short";

export interface PlannedPair {
  old_id: number;
  /** The row that retired it (old.superseded_by). */
  retired_by: number;
  /** The live end of the chain the offer will name (equal to retired_by unless that was retired too). */
  offer_to: number;
  chain: number[];
  old_entity_id: number | null;
  to_entity_id: number | null;
  old_length: number;
  to_length: number;
  retired_at: string | null;
  overlap: number;
  group: Group;
  similarity: number;
}

export interface SkippedPair {
  old_id: number;
  why: string;
}

export interface ReofferPlan {
  pairs: PlannedPair[];
  /** Ids named on the command line that were skipped, with why. */
  skipped: SkippedPair[];
  /** How many `--next` asked for (0 when it was not used). */
  next: number;
  /**
   * Candidates `--next` looked at and could not offer, with why. Kept apart from `skipped` and from `pairs`, so
   * `--expect` still matches on the pairs that will actually be offered.
   */
  left_out: SkippedPair[];
  pending_before: number;
  cap: number;
  /** Null when the run fits under the cap; otherwise the sentence that refuses it. */
  refused: string | null;
}

export interface ReofferWrite {
  at: string;
  mind: string;
  old_id: number;
  offer_to: number;
  write: "unretire" | "clear_supersedes" | "offer";
  row: number;
  detail?: Record<string, unknown>;
}

interface Row {
  id: number;
  entity_id: number | null;
  content: string;
  superseded_by: number | null;
  valid_until: unknown;
  archived_at: unknown;
}

async function rowOf(q: Q, id: number): Promise<Row | null> {
  const r = await q.one(
    `SELECT id, entity_id, content, superseded_by, valid_until, archived_at FROM observations WHERE id = $1`,
    [id],
  );
  if (!r) return null;
  return {
    id: Number(r.id),
    entity_id: r.entity_id == null ? null : Number(r.entity_id),
    content: String(r.content ?? ""),
    superseded_by: r.superseded_by == null ? null : Number(r.superseded_by),
    valid_until: r.valid_until,
    archived_at: r.archived_at,
  };
}

const live = (r: Row): boolean => r.superseded_by === null && r.archived_at == null && (r.valid_until == null || new Date(r.valid_until as string).getTime() > Date.now());

function groupOf(oldLen: number, toLen: number, overlap: number): Group {
  if (oldLen <= AUTO_SUPERSEDE_MAX_CHARS && toLen <= AUTO_SUPERSEDE_MAX_CHARS) return "short";
  return overlap < REOFFER_LOW_OVERLAP ? "long_low" : "long_high";
}

/** Cosine similarity of the two rows' vectors when both have one from the same model; null otherwise. */
async function similarityOf(q: Q, a: number, b: number): Promise<number | null> {
  const r = await q.one(
    `SELECT 1 - (x.embedding <=> y.embedding) AS sim
       FROM embeddings x JOIN embeddings y ON y.embedding_model = x.embedding_model
      WHERE x.source_type = 'observation' AND x.source_id = $1
        AND y.source_type = 'observation' AND y.source_id = $2
      LIMIT 1`,
    [a, b],
  );
  return r?.sim == null ? null : Math.round(Number(r.sim) * 1000) / 1000;
}

/** Plan one pair, or say why it is skipped. Reads only. */
async function planOne(q: Q, oldId: number): Promise<PlannedPair | SkippedPair> {
  const old = await rowOf(q, oldId);
  if (!old) return { old_id: oldId, why: "no such observation" };
  if (old.superseded_by === null) return { old_id: oldId, why: "not superseded (nothing to bring back)" };
  if (old.archived_at != null) return { old_id: oldId, why: "archived as well as superseded: rescue it from the archive first" };
  const offered = await q.one(
    `SELECT id, status FROM daemon_proposals WHERE proposal_type = $1 AND from_obs_id = $2 ORDER BY id DESC LIMIT 1`,
    [SUPERSEDE_KIND, oldId],
  );
  if (offered) return { old_id: oldId, why: `already offered (#${offered.id}, ${offered.status})` };

  const chain: number[] = [old.superseded_by];
  let head = await rowOf(q, old.superseded_by);
  while (head && !live(head) && head.superseded_by !== null && chain.length < CHAIN_LIMIT) {
    if (chain.includes(head.superseded_by) || head.superseded_by === oldId) return { old_id: oldId, why: "its chain loops" };
    chain.push(head.superseded_by);
    head = await rowOf(q, head.superseded_by);
  }
  if (!head || !live(head)) return { old_id: oldId, why: "no live newer observation at the end of its chain" };

  const oldLen = charLength(old.content);
  const toLen = charLength(head.content);
  const overlap = Math.round(wordOverlap(old.content, head.content) * 100) / 100;
  // ritual_tend shows an offer as "N% alike" from its confidence: without two vectors of one model there is no true
  // figure to show, and a default would be a made-up one.
  const similarity = await similarityOf(q, oldId, head.id);
  if (similarity === null) return { old_id: oldId, why: `no vectors of one model for both #${oldId} and #${head.id}, so tend could not say how alike they are` };
  return {
    old_id: oldId,
    retired_by: old.superseded_by,
    offer_to: head.id,
    chain,
    old_entity_id: old.entity_id,
    to_entity_id: head.entity_id,
    old_length: oldLen,
    to_length: toLen,
    retired_at: old.valid_until == null ? null : new Date(old.valid_until as string).toISOString(),
    overlap,
    group: groupOf(oldLen, toLen, overlap),
    similarity,
  };
}

const ORDER: Record<Group, number> = { long_low: 0, long_high: 1, short: 2 };

/**
 * The next `n` retired observations not yet offered: long pairs under the overlap bar first, oldest retired first.
 * Also the candidates it could not plan, each with why, so a run says what it stepped over.
 */
async function nextIds(q: Q, n: number, exclude: Set<number>): Promise<{ ids: number[]; leftOut: SkippedPair[] }> {
  if (n <= 0) return { ids: [], leftOut: [] };
  const rows = await q.many(
    `SELECT o.id FROM observations o
      WHERE o.superseded_by IS NOT NULL AND o.archived_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM daemon_proposals p WHERE p.proposal_type = $1 AND p.from_obs_id = o.id)
      ORDER BY o.valid_until NULLS LAST, o.id`,
    [SUPERSEDE_KIND],
  );
  const planned: PlannedPair[] = [];
  const leftOut: SkippedPair[] = [];
  for (const r of rows) {
    const id = Number(r.id);
    if (exclude.has(id)) continue;
    const p = await planOne(q, id);
    if ("retired_by" in p) planned.push(p); else leftOut.push(p);
  }
  // Stable within a group: the query's order (oldest retired first) is kept.
  planned.sort((a, b) => ORDER[a.group] - ORDER[b.group]);
  return { ids: planned.slice(0, n).map((p) => p.old_id), leftOut };
}

/** Plan a run: the explicit ids in the order given, then `next` more. Reads only; changes nothing. */
export async function planReoffer(q: Q, ids: number[], next: number): Promise<ReofferPlan> {
  const pairs: PlannedPair[] = [];
  const skipped: SkippedPair[] = [];
  const seen = new Set<number>();
  for (const id of ids) {
    if (seen.has(id)) { skipped.push({ old_id: id, why: "named twice" }); continue; }
    seen.add(id);
    const p = await planOne(q, id);
    if ("retired_by" in p) pairs.push(p); else skipped.push(p);
  }
  const more = await nextIds(q, next, seen);
  for (const id of more.ids) {
    const p = await planOne(q, id);
    if ("retired_by" in p) pairs.push(p);
  }
  const pendingBefore = await sharedPendingCountOn(q);
  const refused = pendingBefore + pairs.length > PROPOSAL_PENDING_CAP
    ? `refused: ${pendingBefore} offers are pending and the cap is ${PROPOSAL_PENDING_CAP}, so ${pairs.length} more would go over. Nothing was changed. Choose fewer, or wait until the mind has tended some.`
    : null;
  return { pairs, skipped, next: Math.max(0, next), left_out: more.leftOut, pending_before: pendingBefore, cap: PROPOSAL_PENDING_CAP, refused };
}

/** Plan inside a READ ONLY transaction that is always rolled back. */
export async function planReofferReadOnly(env: Env, ids: number[], next: number): Promise<ReofferPlan> {
  return dbOf(env).connection(async (conn) => {
    await conn.exec("BEGIN TRANSACTION READ ONLY");
    try {
      return await planReoffer({ one: conn.one, many: conn.many, exec: conn.exec }, ids, next);
    } finally {
      await conn.exec("ROLLBACK");
    }
  });
}

/**
 * Apply a run in one transaction. The plan is made again inside it, so what is written is what was checked at that
 * moment; if that plan is refused or differs from `expected` (the old ids the dry run showed), nothing is written.
 * `log` gets one entry per write, in order, after the transaction commits.
 */
export async function applyReoffer(
  env: Env,
  mind: string,
  ids: number[],
  next: number,
  expected: number[] | null,
  log: (w: ReofferWrite) => void,
): Promise<ReofferPlan> {
  const writes: ReofferWrite[] = [];
  const plan = await withTx(env, async (tx: Tx) => {
    const p = await planReoffer(tx, ids, next);
    if (p.refused) return p;
    const got = p.pairs.map((x) => x.old_id);
    if (expected && (got.length !== expected.length || got.some((id, i) => id !== expected[i]))) {
      return { ...p, refused: `refused: the pairs are not the ones expected (${expected.join(",")}); now ${got.join(",") || "none"}. Nothing was changed. Run the dry run again.` };
    }
    const at = new Date().toISOString();
    for (const pair of p.pairs) {
      const un = await tx.exec(
        `UPDATE observations SET superseded_by = NULL, valid_until = NULL WHERE id = $1 AND superseded_by = $2`,
        [pair.old_id, pair.retired_by],
      );
      if (un !== 1) throw new Error(`observation ${pair.old_id} changed while this ran; nothing was changed`);
      writes.push({ at, mind, old_id: pair.old_id, offer_to: pair.offer_to, write: "unretire", row: pair.old_id, detail: { was_superseded_by: pair.retired_by, was_retired_at: pair.retired_at } });
      const cleared = await tx.exec(`UPDATE observations SET supersedes = NULL WHERE id = $1 AND supersedes = $2`, [pair.retired_by, pair.old_id]);
      if (cleared > 0) writes.push({ at, mind, old_id: pair.old_id, offer_to: pair.offer_to, write: "clear_supersedes", row: pair.retired_by });
      const detail = {
        similarity: pair.similarity,
        old_length: pair.old_length,
        new_length: pair.to_length,
        reoffered: true,
        retired_by: pair.retired_by,
        retired_at: pair.retired_at,
        via_chain: pair.chain.length > 1 ? pair.chain : undefined,
      };
      const id = await insertProposal(tx, {
        type: SUPERSEDE_KIND,
        reason: REOFFER_REASON(pair.offer_to, pair.to_length, pair.old_id, pair.old_length, pair.chain.length > 1 ? pair.retired_by : null),
        fromObsId: pair.old_id,
        toObsId: pair.offer_to,
        fromEntityId: pair.old_entity_id,
        toEntityId: pair.to_entity_id,
        confidence: pair.similarity,
        detail,
      });
      writes.push({ at, mind, old_id: pair.old_id, offer_to: pair.offer_to, write: "offer", row: id, detail: { group: pair.group, overlap: pair.overlap } });
    }
    return p;
  });
  if (!plan.refused) for (const w of writes) log(w);
  return plan;
}

const GROUP_WORDS: Record<Group, string> = { long_low: "long, low overlap", long_high: "long, overlap >= 0.3", short: "short" };

/** The order `--next` takes, said in the printout whenever it was used. */
export const NEXT_ORDER_LINE = "--next order: long pairs with low overlap first, then long with overlap >= 0.3, then short; oldest retired first within each.";

/** A reason without the ids in it, so that candidates left out for the same reason are counted together. */
function reasonOf(why: string): string {
  if (/^no vectors of one model/.test(why)) return "no vectors of one model for both observations, so tend could not say how alike they are";
  if (/^already offered/.test(why)) return "already offered";
  return why;
}

/** The plain report: ids, lengths, dates, overlap, never a memory's words. */
export function renderReofferPlan(mind: string, plan: ReofferPlan, applied: boolean): string {
  const lines: string[] = [];
  lines.push(`== ${mind} == ${applied ? "applied" : "dry run: nothing was changed"}`);
  lines.push(`pending offers before: ${plan.pending_before} of a cap of ${plan.cap}; this run: ${plan.pairs.length}`);
  if (plan.refused) lines.push(plan.refused);
  if (plan.next > 0) lines.push(NEXT_ORDER_LINE);
  // Three spaces between columns, as in the rows; the header words are padded to the width of what sits under them.
  lines.push(`old -> offer to   old/new chars   ${"retired".padEnd(10)}   ${"overlap".padEnd(7)}   ${"similarity".padEnd(10)}   group   (chain)`);
  for (const p of plan.pairs) {
    const chain = p.chain.length > 1 ? `   via ${p.chain.slice(0, -1).join(" -> ")}` : "";
    lines.push(`${p.old_id} -> ${p.offer_to}   ${p.old_length}/${p.to_length}   ${(p.retired_at?.slice(0, 10) ?? "?").padEnd(10)}   ${p.overlap.toFixed(2).padEnd(7)}   ${p.similarity.toFixed(3).padEnd(10)}   ${GROUP_WORDS[p.group]}${chain}`);
  }
  for (const s of plan.skipped) lines.push(`skipped ${s.old_id}: ${s.why}`);
  // What --next stepped over, one line per reason, so a run with many does not print hundreds of lines.
  const byReason = new Map<string, number[]>();
  for (const s of plan.left_out) {
    const reason = reasonOf(s.why);
    byReason.set(reason, [...(byReason.get(reason) ?? []), s.old_id]);
  }
  for (const [reason, ids] of byReason) lines.push(`left out by --next (${ids.length}): ${reason}: ${ids.join(", ")}`);
  return lines.join("\n");
}
