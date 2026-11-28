/**
 * mind_search through the REAL handler, on a COPY of a mind's database, so two
 * copies (say, one before a change to search and one after) can be asked
 * the same questions and their answers read side by side. A raw-vector
 * comparison skips what live search does: the composite re-rank, the
 * filters, the per-kind floors. This does not skip them.
 *
 * Reads only, by two things that each hold alone:
 *   - the guard (searchCompareRefusal): the mind's configured database name
 *     must end in _b1stage, and is not a live one;
 *   - the connection is a read-only session (readOnlyUrl:
 *     default_transaction_read_only = on), checked before the first query.
 * mind_search itself writes access tracking (access_count, last_accessed_at)
 * for what it shows. That is a fire-and-forget write whose failure the house
 * pattern catches and logs (daemon/state.ts recordAccessTracking), so under the read-only session the search still works
 * and the write is refused by Postgres. This module counts those refusals
 * (countRefusedWrites) rather than printing them, and compares a few
 * counters before and after (writeCounters) so a write that got through is
 * reported, not assumed away.
 *
 * mind_search's text carries no vector id for most lines, so each result is
 * resolved to the id of the vector it was rendered from by matching the first
 * line of the content it printed against embeddings.metadata.content
 * (resolveRefs). Several matches are listed, joined by "|".
 */

import type { Env } from "../../../src/types";
import { handleMindSearch } from "../../../src/tools/mind/search";
import { CONNECTED_HEADING, SEARCH_CLOSEST_HEADER } from "../../../src/voice/memory";
import { WORDS } from "../../../src/voice/orient";
import { effectiveTarget, refuseLive } from "./invention-probe";
import { dbOf } from "../../../src/db";

/** A database whose name ends in this is a staging copy. */
export const COPY_SUFFIX = "_b1stage";

export const SEARCH_COMPARE_TOP = 10;

// --- the guard ---

/**
 * Why `url` must not be touched, or null. Three things must all hold, and
 * nothing lifts any of them:
 *   - it is no live database: not named as a live mind is (mind_<slug>), not
 *     the one a runtime in `environ` is configured with (invention-probe
 *     refuseLive, which compares host, port and name), and its NAME is not that
 *     of any configured MIND_<slug>_DATABASE, whatever host the URL spells;
 *   - the name ends in _b1stage, always;
 *   - the caller has said so as well (--i-know-this-is-a-copy): an extra
 *     confirmation, never a way round the name.
 */
export function copyRefusal(url: string, confirmed: boolean, environ: Record<string, string | undefined> = {}): string | null {
  const live = refuseLive(url, environ);
  if (live) return live.replace(/^--copy /, "the database URL ");
  const db = decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
  for (const [key, value] of Object.entries(environ)) {
    if (/^MIND_[A-Z0-9_]+_DATABASE$/.test(key) && value?.trim() === db) {
      return `${db} is the name of a configured mind database (${key}), on whatever host; restore the copy under another name`;
    }
  }
  if (!db.endsWith(COPY_SUFFIX)) return `${db} does not end in ${COPY_SUFFIX}; restore the copy under such a name`;
  if (!confirmed) return `${db} looks like a copy, but --i-know-this-is-a-copy was not passed`;
  return null;
}

/**
 * Why this mind's database must not be searched here, or null. `url` is the
 * connection string the service environment gives the mind (its
 * MIND_<SLUG>_DATABASE, overridden to a copy), `environ` the environment. All
 * must hold: the database name ends in _b1stage; it is not named as a live
 * mind is (mind_<slug>); it is not the name of any OTHER configured
 * MIND_<slug>_DATABASE, nor a database any other URL in the environment
 * points at. The name is the confirmation: there is no flag round it.
 */
export function searchCompareRefusal(slug: string, url: string, environ: Record<string, string | undefined>): string | null {
  let db: string;
  try {
    db = effectiveTarget(url).database;
  } catch {
    return "the mind's database URL cannot be read";
  }
  if (!db.endsWith(COPY_SUFFIX)) return `${db || "(no database)"} does not end in ${COPY_SUFFIX}; only a copy is searched here`;
  // The mind's own variable is the one being pointed at the copy: leave it out of the comparison, keep every other.
  const own = `MIND_${slug.toUpperCase()}_DATABASE`;
  const others = Object.fromEntries(Object.entries(environ).filter(([k]) => k !== own));
  return copyRefusal(url, true, others);
}

// --- the query set ---

export interface SearchQuery {
  query: string;
  /** Extra mind_search parameters (n_results, type, entity, ...), passed as given. */
  params: Record<string, unknown>;
}

/** A JSON array of query strings, or of {query, ...mind_search params} objects. */
export function parseSearchQueries(json: unknown): SearchQuery[] {
  if (!Array.isArray(json) || json.length === 0) throw new Error("the query set must be a non-empty JSON array of strings (or {query, ...} objects)");
  return json.map((q, i) => {
    if (typeof q === "string" && q.trim()) return { query: q, params: {} };
    if (q && typeof q === "object" && typeof (q as { query?: unknown }).query === "string" && (q as { query: string }).query.trim()) {
      const { query, ...params } = q as { query: string } & Record<string, unknown>;
      return { query, params };
    }
    throw new Error(`query ${i} has no query text`);
  });
}

// --- reading the rendered text ---

export interface ResultLine {
  /** The section the line sits in: "Closest", "Entities", "Memories", "Happenings", "Images", ... */
  section: string;
  /** The vector id (obs-1-2, journal-5, dream-3, thread-x, img-4, event-7) or a readable ref; "a|b" when the text matched several rows. */
  ref: string;
  /** "72.3%", or "word match"; "" when the line shows none. */
  score: string;
  /** The line as printed, trimmed. */
  text: string;
  /** The first line of the content printed under it (memories), used to resolve the ref. Not shown. */
  content?: string;
}

export interface ParsedSearch {
  /** "results" when the text has the results title (Search Results for "..."), "other" for no results and the like. */
  text: "results" | "other";
  lines: ResultLine[];
}

const SCORE = /\((\d+(?:\.\d+)?%|word match)\)/g;
const HEADER = /^\*\*([^*]+):\*\*\s*$/;
/**
 * The headings mind_search prints. A bold "Name:" line inside a memory's own text (a journal's
 * heading) looks the same: it is not a section, and its words are never kept.
 */
export const SEARCH_SECTIONS: ReadonlySet<string> = new Set([
  "Entities", "Happenings", "Memories", "Images", "Open threads", "Spine", WORDS.derivedGroup, SEARCH_CLOSEST_HEADER, CONNECTED_HEADING,
]);

function lastScore(line: string): string {
  let last = "";
  for (const m of line.matchAll(SCORE)) last = m[1];
  return last;
}

const clip = (s: string, n = 110) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * The result lines of a mind_search text, in the order printed, each with the
 * section it is under. A "result line" is a heading that carries a score: a
 * Closest line, an entity, a happening and its nested memories, a memory,
 * an image, a thread, a spine row, or one of the daemon's readings. Pure.
 */
export function parseSearchText(text: string): ParsedSearch {
  const rows = text.split("\n");
  const kind: ParsedSearch["text"] = /^## Search Results for "/.test(text) ? "results" : "other";
  const lines: ResultLine[] = [];
  let section = "";
  /** The first line of what a memory prints under its heading, or "". */
  const contentAfter = (i: number): string => {
    const first = rows[i + 1] ?? "";
    if (first === "" || first.startsWith("**") || first.startsWith("- ") || first.startsWith("   - ")) return "";
    // A one-line content is printed with "..." after its first 300 characters.
    const oneLine = (rows[i + 2] ?? "") === "" || rows[i + 2].startsWith("**") || rows[i + 2].startsWith("View:");
    return oneLine ? first.replace(/\.\.\.$/, "") : first;
  };

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const header = HEADER.exec(row);
    if (header) {
      if (SEARCH_SECTIONS.has(header[1])) section = header[1].replace(/ \(across every kind\)$/, "");
      continue;
    }
    if (section === "Closest") {
      // - [memory] obs #12 (100.0%) [archived]: preview
      const m = /^- \[([^\]]+)\] (.+?) \((\d+(?:\.\d+)?%)\)/.exec(row);
      if (m) lines.push({ section, ref: m[2], score: m[3], text: clip(row) });
      continue;
    }
    if (section === "Entities") {
      const m = /^- \*\*(.+?)\*\* \((.*?)\) \[(\d+%)\]/.exec(row);
      if (m) lines.push({ section, ref: `entity ${m[1]}`, score: m[3], text: clip(row) });
      continue;
    }
    if (section === "Happenings") {
      const h = /^- .*\[#(\d+)(?: · [^\]]*)? · (\d+%|word match)\]$/.exec(row) ?? /^- .*\[#(\d+)\]$/.exec(row);
      if (h && row.startsWith("- ")) {
        lines.push({ section, ref: `event-${h[1]}`, score: h[2] ?? "", text: clip(row) });
        continue;
      }
      const n = /^ {3}- \(.*\) .* \[#(\d+) · (\d+(?:\.\d+)?%|word match)\]$/.exec(row);
      if (n) lines.push({ section, ref: `obs #${n[1]}`, score: n[2], text: clip(row.trim()) });
      else if (/^ {3}- \[journal\] /.test(row)) lines.push({ section, ref: `journal ${/^ {3}- \[journal\] (.*?) ·|^ {3}- \[journal\] (.*?) \(/.exec(row)?.slice(1).find(Boolean) ?? "?"}`, score: lastScore(row), text: clip(row.trim()) });
      continue;
    }
    if (!row.startsWith("**")) continue;
    const score = lastScore(row);
    if (!score) continue;
    const img = /^\*\*(img-\d+)\*\*/.exec(row);
    if (img) {
      lines.push({ section, ref: img[1], score, text: clip(row) });
      continue;
    }
    const thread = /^\*\*\[thread\] (.+?)\*\*/.exec(row);
    if (thread) {
      lines.push({ section, ref: `thread-${thread[1]}`, score, text: clip(row) });
      continue;
    }
    const identity = /^\*\*\[identity\] (.+?)\*\*/.exec(row);
    if (identity) {
      lines.push({ section, ref: `spine ${identity[1]}`, score, text: clip(row) });
      continue;
    }
    // v2: **[reflection] journal #5** (..): cites ...
    const reflection = /^\*\*\[[a-z]+\] journal #(\d+)\*\*/.exec(row);
    if (reflection) {
      lines.push({ section, ref: `journal-${reflection[1]}`, score, text: clip(row) });
      continue;
    }
    // A memory: its vector id is found from the content printed under it.
    const content = contentAfter(i);
    const label = /^\*\*\[([^\]]+)\] (.*?)\*\*/.exec(row);
    lines.push({ section, ref: label ? `${label[1]} ${label[2]}` : row, score, text: clip(row), ...(content ? { content } : {}) });
  }
  return { text: kind, lines };
}

/** The id prefix a memory heading's kind implies, so a journal is not matched to an observation with the same words. */
function idPrefixOf(text: string): string {
  const kind = /^\*\*\[([^\]]+)\]/.exec(text)?.[1] ?? "";
  if (kind === "journal") return "journal-";
  if (kind === "dream") return "dream-";
  // v2's daemon group labels a consolidation by its pass; everything else is an observation.
  return "obs-";
}

/**
 * Fill in the vector id of each memory line from the content printed under it:
 * the embeddings row whose metadata.content begins with that first line (one
 * kind's id prefix only). A line that matches nothing keeps its label.
 */
export async function resolveRefs(env: Env, parsed: ParsedSearch): Promise<ResultLine[]> {
  const out: ResultLine[] = [];
  for (const line of parsed.lines) {
    if (!line.content) {
      out.push(line);
      continue;
    }
    let ids: string[] = [];
    try {
      const rows = await dbOf(env).many(`SELECT id FROM embeddings WHERE id LIKE $1 AND starts_with(COALESCE(metadata->>'content', ''), $2) ORDER BY id LIMIT 4`, [`${idPrefixOf(line.text)}%`, line.content]);
      ids = rows.map((r) => String((r as { id: unknown }).id));
    } catch {
      ids = [];
    }
    const { content: _c, ...rest } = line;
    out.push(ids.length ? { ...rest, ref: ids.join("|") } : rest);
  }
  return out;
}

/** The first SEARCH_COMPARE_TOP distinct refs of the sections (not Closest, which repeats them), in the order printed. */
export function topRefs(lines: ResultLine[], n = SEARCH_COMPARE_TOP): string[] {
  const seen = new Set<string>();
  for (const l of lines) {
    if (l.section === "Closest") continue;
    seen.add(l.ref);
    if (seen.size >= n) break;
  }
  return [...seen];
}

// --- running ---

export interface QueryReport {
  query: string;
  params: Record<string, unknown>;
  text: ParsedSearch["text"];
  lines: ResultLine[];
  top: string[];
  /** The text as mind_search returned it, when it had no result lines to show ("No results found.", a words-only note). */
  raw?: string;
}

/**
 * Every query through the real mind_search, in order, one at a time. `env` must already be a read-only connection to a copy.
 */
export async function runSearches(env: Env, queries: SearchQuery[]): Promise<QueryReport[]> {
  const reports: QueryReport[] = [];
  for (const q of queries) {
    const text = await handleMindSearch(env, { ...q.params, query: q.query });
    const parsed = parseSearchText(text);
    const lines = await resolveRefs(env, parsed);
    reports.push({
      query: q.query, params: q.params, text: parsed.text, lines, top: topRefs(lines),
      ...(lines.length ? {} : { raw: text.trim().slice(0, 300) }),
    });
  }
  return reports;
}

/** The report as text: per query the Closest block if any, the result lines by section, and the top refs. */
export function formatSearchReports(reports: QueryReport[]): string {
  const out: string[] = [];
  reports.forEach((r, i) => {
    const params = Object.keys(r.params).length ? ` ${JSON.stringify(r.params)}` : "";
    out.push(`### ${i + 1}/${reports.length}  ${r.query}${params}  (${r.text} text)`);
    if (!r.lines.length) out.push(`  ${r.raw ?? "(nothing)"}`);
    let section: string | undefined;
    let n = 0;
    for (const l of r.lines) {
      if (l.section !== section) {
        section = l.section;
        n = 0;
        out.push(`${section}:`);
      }
      n++;
      out.push(`  ${String(n).padStart(2)}. ${l.ref.padEnd(18)} ${l.score.padStart(9)}  ${l.text}`);
    }
    out.push(`top ${r.top.length}: ${r.top.join("  ")}`, "");
  });
  return out.join("\n");
}

// --- proving nothing was written ---

/** Counters that a mind_search write would move; read before and after. */
export async function writeCounters(env: Env): Promise<Record<string, number | null>> {
  const count = async (name: string, sql: string): Promise<[string, number | null]> => {
    const row = await dbOf(env).one<Record<string, unknown>>(sql);
    return [name, row ? Number(Object.values(row)[0]) : null];
  };
  return Object.fromEntries(await Promise.all([
    count("observations.access_count", `SELECT COALESCE(SUM(access_count), 0)::bigint AS n FROM observations`),
    count("observations.last_accessed_at", `SELECT COUNT(last_accessed_at)::bigint AS n FROM observations`),
    count("images.access_count", `SELECT COALESCE(SUM(access_count), 0)::bigint AS n FROM images`),
  ]));
}

/** What changed between two writeCounters, one line each; empty when nothing did. */
export function counterChanges(before: Record<string, number | null>, after: Record<string, number | null>): string[] {
  return Object.keys(before).filter((k) => before[k] !== after[k]).map((k) => `${k}: ${before[k]} -> ${after[k]}`);
}

/**
 * Run `fn` while counting the console.error lines that are the house pattern
 * catching a refused access write (recordAccessTracking).
 * They are swallowed and counted; any other error goes through untouched.
 */
export async function countRefusedWrites<T>(fn: () => Promise<T>): Promise<{ value: T; refused: number }> {
  const original = console.error;
  let refused = 0;
  console.error = (...args: unknown[]) => {
    const first = typeof args[0] === "string" ? args[0] : "";
    if (/^recordAccessTracking: /.test(first) && /read-only/i.test(first)) refused++;
    else original(...args);
  };
  try {
    const value = await fn();
    // The writes are fire-and-forget: let the ones in flight fail before counting.
    await new Promise((r) => setTimeout(r, 300));
    return { value, refused };
  } finally {
    console.error = original;
  }
}
