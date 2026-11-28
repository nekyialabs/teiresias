/**
 * Measure one mind as it really is, read-only (the optimisation plan's Phase B, 27 Nov 2026). Everything runs inside one
 * READ ONLY transaction, so nothing can be written, and nothing leaves the machine: no embedder or model is called.
 *
 *   B1  the night: each pass's time over the last 7 days, and the two numbers that drive the proximity query (things with
 *       5+ live memories, proximity offers ever made), with the query itself timed; and how many pairs the evidence rule
 *       (proximity_evidence, C1) would offer tonight.
 *   B2  search accuracy on the mind's real vectors: for a sample of its own memories used as questions, the top 10 the
 *       vector index returns (as search asks it) against the exact top 10 (every vector compared).
 *   B3  which indexes on observations and embeddings Postgres has used since its statistics were last reset.
 *   +   the size of the mind, the Postgres settings that matter for it, and how much of it was read from memory.
 *
 * Words are never printed: ids and counts only, and the names of things only with `names`.
 */

import type { PoolClient } from "pg";
import { efSearchFor } from "../../../src/vectors";
import { proximityEvidenceSql, proximityPairsSql } from "../../../src/daemon/proposals";

export interface MeasureOptions {
  /** The mind's zone (its MIND_TIMEZONE), for the evidence rule's days. */
  timeZone: string;
  /** The embedding model whose vectors are the mind's own (what search compares against). */
  model: string;
  /** How many of its memories to use as questions for B2. */
  sample: number;
  /** Print the names of things in the proximity sections. */
  names: boolean;
}

type Row = Record<string, unknown>;

const n = (v: unknown): number => Number(v ?? 0);
const ms = (t0: number): number => Math.round(performance.now() - t0);

async function rows(c: PoolClient, sql: string, params: unknown[] = []): Promise<Row[]> {
  return (await c.query(sql, params)).rows as Row[];
}

async function timed<T>(work: () => Promise<T>): Promise<{ value: T; ms: number }> {
  const t0 = performance.now();
  const value = await work();
  return { value, ms: ms(t0) };
}

function table(head: string[], body: Array<Array<string | number>>): string {
  if (!body.length) return "_(none)_\n";
  return [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...body.map((r) => `| ${r.join(" | ")} |`)].join("\n") + "\n";
}

/** A sub-statement that may fail (an older schema, a missing extension) is said, never thrown: the rest of the report still comes. */
async function section(c: PoolClient, title: string, work: () => Promise<string>): Promise<string> {
  await c.query("SAVEPOINT measure_section");
  try {
    const body = await work();
    await c.query("RELEASE SAVEPOINT measure_section");
    return `## ${title}\n\n${body}\n`;
  } catch (e) {
    await c.query("ROLLBACK TO SAVEPOINT measure_section");
    return `## ${title}\n\n_Not measured: ${e instanceof Error ? e.message : String(e)}_\n\n`;
  }
}

export async function measureMind(c: PoolClient, slug: string, opts: MeasureOptions): Promise<string> {
  await c.query("BEGIN READ ONLY");
  try {
    const out: string[] = [`# ${slug}: measured ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC (read-only)\n`];

    out.push(await section(c, "Size and settings", async () => {
      const [s] = await rows(c, `
        SELECT (SELECT COUNT(*) FROM observations) AS observations,
               (SELECT COUNT(*) FROM observations WHERE archived_at IS NULL) AS live,
               (SELECT COUNT(*) FROM observations WHERE superseded_by IS NOT NULL OR (valid_until IS NOT NULL AND valid_until < NOW())) AS retired,
               (SELECT COUNT(*) FROM embeddings) AS vectors,
               (SELECT COUNT(*) FROM entities) AS things,
               (SELECT COUNT(*) FROM memory_links) AS links,
               pg_size_pretty(pg_database_size(current_database())) AS size,
               current_setting('shared_buffers') AS shared_buffers,
               current_setting('maintenance_work_mem') AS maintenance_work_mem,
               current_setting('server_version') AS pg,
               (SELECT extversion FROM pg_extension WHERE extname = 'vector') AS pgvector`);
      const [hit] = await rows(c, `
        SELECT COALESCE(SUM(heap_blks_hit), 0) AS hit, COALESCE(SUM(heap_blks_read), 0) AS read,
               COALESCE(SUM(idx_blks_hit), 0) AS ihit, COALESCE(SUM(idx_blks_read), 0) AS iread
        FROM pg_statio_user_tables WHERE relname IN ('observations', 'embeddings')`);
      const pct = (a: unknown, b: unknown) => (n(a) + n(b) ? `${((100 * n(a)) / (n(a) + n(b))).toFixed(1)}%` : "n/a");
      return table(["", ""], [
        ["Memories (observations)", `${n(s.observations)} (${n(s.live)} live, ${n(s.retired)} superseded or expired)`],
        ["Vectors", n(s.vectors)],
        ["Things", n(s.things)],
        ["Links", n(s.links)],
        ["Database size", String(s.size)],
        ["Postgres / pgvector", `${s.pg} / ${s.pgvector ?? "none"}`],
        ["shared_buffers (cache)", String(s.shared_buffers)],
        ["maintenance_work_mem (index builds)", String(s.maintenance_work_mem)],
        ["Read from memory, not disk (memories and vectors, rows / index)", `${pct(hit.hit, hit.read)} / ${pct(hit.ihit, hit.iread)}`],
      ]);
    }));

    out.push(await section(c, "B1. The night, last 7 days", async () => {
      const passes = await rows(c, `
        SELECT pass, COUNT(*) AS runs, ROUND(AVG(ms)) AS avg_ms, MAX(ms) AS max_ms, COUNT(*) FILTER (WHERE NOT ok) AS failed
        FROM night_log WHERE tick_at > NOW() - INTERVAL '7 days'
        GROUP BY pass ORDER BY AVG(ms) DESC NULLS LAST`);
      const [ticks] = await rows(c, `SELECT COUNT(DISTINCT tick_at) AS ticks FROM night_log WHERE tick_at > NOW() - INTERVAL '7 days'`);
      return `${n(ticks.ticks)} ticks.\n\n` + table(["Pass", "Runs", "Avg ms", "Max ms", "Failed"],
        passes.map((p) => [String(p.pass), n(p.runs), n(p.avg_ms), n(p.max_ms), n(p.failed)]));
    }));

    out.push(await section(c, "B1. Proximity offers", async () => {
      const [k] = await rows(c, `
        SELECT (SELECT COUNT(*) FROM (SELECT entity_id FROM observations WHERE archived_at IS NULL AND entity_id IS NOT NULL
                  GROUP BY entity_id HAVING COUNT(*) >= 5) e) AS big_things,
               (SELECT COUNT(*) FROM daemon_proposals WHERE proposal_type = 'proximity') AS offers_ever,
               (SELECT COUNT(*) FROM daemon_proposals WHERE proposal_type = 'proximity' AND status = 'pending') AS pending,
               (SELECT COUNT(*) FROM daemon_proposals WHERE proposal_type = 'proximity' AND status = 'accepted') AS accepted,
               (SELECT COUNT(*) FROM daemon_proposals WHERE proposal_type = 'proximity' AND status = 'rejected') AS rejected,
               (SELECT COUNT(*) FROM daemon_proposals WHERE proposal_type = 'proximity' AND detail->>'evidence' = 'named_together') AS from_evidence`);
      const bySize = await timed(() => rows(c, `${proximityPairsSql()} ORDER BY LEAST(count_a, count_b) DESC LIMIT 5`));
      const evidence = await timed(() => rows(c, `SELECT * FROM (${proximityEvidenceSql()}) ev ORDER BY score DESC, entity_a_id, entity_b_id`, [opts.timeZone]));
      const label = (r: Row, side: "a" | "b") => (opts.names ? String(r[`entity_${side}_name`]) : `#${r[`entity_${side}_id`]}`);
      let text = table(["", ""], [
        ["Things with 5+ live memories", n(k.big_things)],
        ["Proximity offers ever made", `${n(k.offers_ever)} (pending ${n(k.pending)}, accepted ${n(k.accepted)}, declined ${n(k.rejected)}; from evidence ${n(k.from_evidence)})`],
        ["The query by size (what runs today), 5 pairs", `${bySize.ms} ms`],
        ["The evidence rule (proximity_evidence), every pair it would consider", `${evidence.ms} ms, ${evidence.value.length} pairs`],
      ]);
      text += `\nThe next pairs by size (what is offered with the switch off):\n\n` + table(["Pair", "Live memories"],
        bySize.value.map((r) => [`${label(r, "a")} ↔ ${label(r, "b")}`, `${n(r.count_a)} and ${n(r.count_b)}`]));
      text += `\nThe first pairs by evidence (what would be offered with it on; 5 a night):\n\n` + table(["Pair", "Shared memories", "Days", "Score"],
        evidence.value.slice(0, 10).map((r) => [`${label(r, "a")} ↔ ${label(r, "b")}`, n(r.shared), n(r.days), n(r.score).toFixed(3)]));
      return text;
    }));

    out.push(await section(c, `B2. Search accuracy on the mind's own vectors (${opts.sample} questions)`, async () => {
      const [ext] = await rows(c, `SELECT extversion FROM pg_extension WHERE extname = 'vector'`);
      const [maj, min] = String(ext?.extversion ?? "0.0").split(".").map(Number);
      const iterative = maj > 0 || min >= 8;
      // The questions: a fixed spread of the mind's own memory vectors (every k-th by id), the same on every run.
      const [count] = await rows(c, `SELECT COUNT(*) AS c FROM embeddings WHERE embedding_model = $1`, [opts.model]);
      const total = n(count.c);
      if (total < 20) return `Only ${total} vectors of ${opts.model}: too few to measure.\n`;
      const step = Math.max(1, Math.floor(total / opts.sample));
      const questions = await rows(c, `
        SELECT id, embedding::text AS v FROM (SELECT id, embedding, ROW_NUMBER() OVER (ORDER BY id) AS r FROM embeddings WHERE embedding_model = $1) q
        WHERE (r - 1) % $2 = 0 LIMIT $3`, [opts.model, step, opts.sample]);
      // The question's vector is sent as a value, as search sends it: a vector read in the same statement would keep
      // Postgres from walking the index at all.
      const top = `SELECT e.id FROM embeddings e WHERE e.embedding_model = $2 ORDER BY e.embedding <=> $1::vector LIMIT 10`;
      let sum = 0, worst = 1, approxMs = 0, exactMs = 0;
      const misses: number[] = [];
      for (const q of questions) {
        await c.query("SAVEPOINT measure_q");
        await c.query(`SET LOCAL hnsw.ef_search = ${efSearchFor(10, false, iterative)}`);
        if (iterative) await c.query(`SET LOCAL hnsw.iterative_scan = strict_order`);
        const a = await timed(() => rows(c, top, [q.v, opts.model]));
        await c.query(`SET LOCAL enable_indexscan = off`);
        await c.query(`SET LOCAL enable_bitmapscan = off`);
        const x = await timed(() => rows(c, top, [q.v, opts.model]));
        await c.query("ROLLBACK TO SAVEPOINT measure_q");
        approxMs += a.ms; exactMs += x.ms;
        const exact = new Set(x.value.map((r) => String(r.id)));
        const hit = a.value.filter((r) => exact.has(String(r.id))).length / Math.max(1, exact.size);
        sum += hit; worst = Math.min(worst, hit);
        misses.push(Math.round((1 - hit) * 10));
      }
      const k = questions.length;
      return table(["", ""], [
        ["Vectors of the mind's model", `${total} (${opts.model})`],
        ["Questions", k],
        ["Average share of the exact top 10 that the index found", `${((100 * sum) / k).toFixed(1)}%`],
        ["Worst question", `${(100 * worst).toFixed(0)}%`],
        ["Questions missing 3 or more of 10", misses.filter((m) => m >= 3).length],
        ["Time: index / exact, per question", `${(approxMs / k).toFixed(1)} ms / ${(exactMs / k).toFixed(1)} ms`],
      ]) + "\nAt or above about 95% search loses next to nothing to the index. Well below it, a larger ef_search is worth a look (the plan's S4).\n";
    }));

    out.push(await section(c, "B3. Which indexes Postgres has used", async () => {
      const [reset] = await rows(c, `SELECT stats_reset FROM pg_stat_database WHERE datname = current_database()`);
      const idx = await rows(c, `
        SELECT s.relname AS tbl, s.indexrelname AS idx, s.idx_scan AS scans, pg_size_pretty(pg_relation_size(s.indexrelid)) AS size,
               pg_relation_size(s.indexrelid) AS bytes, i.indisunique OR i.indisprimary AS keeps_rule
        FROM pg_stat_user_indexes s JOIN pg_index i ON i.indexrelid = s.indexrelid
        WHERE s.relname IN ('observations', 'embeddings')
        ORDER BY s.relname, s.idx_scan, s.indexrelname`);
      const since = reset?.stats_reset ? `since ${new Date(String(reset.stats_reset)).toISOString().slice(0, 10)}` : "since this database's statistics began";
      const unused = idx.filter((r) => n(r.scans) === 0 && !r.keeps_rule);
      return `Counted ${since}. An index never used and not keeping a rule (unique, primary) only costs: every write to the table updates it. One measurement is not proof: a week or more of ordinary use is.\n\n` +
        table(["Table", "Index", "Times used", "Size", "Keeps a rule"],
          idx.map((r) => [String(r.tbl), String(r.idx), n(r.scans), String(r.size), r.keeps_rule ? "yes" : ""])) +
        `\nNever used: ${unused.length} (${unused.map((r) => r.idx).join(", ") || "none"}).\n`;
    }));

    out.push("B4 (whether weight and age outweigh meaning in search's ranking) needs real questions embedded, so it is not measured here.\n");
    return out.join("\n");
  } finally {
    await c.query("ROLLBACK");
  }
}
