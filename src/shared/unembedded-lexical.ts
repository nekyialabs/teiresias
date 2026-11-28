/**
 * Read-only lexical projections for records whose best-effort embedding has
 * not landed. No zero vector is stored or compared: these carry words only.
 * Indexed rows keep their existing content/metadata and their GIN path
 * untouched; the projection is a second branch unioned in beside them, and
 * anti-joins prevent a second copy once backfill succeeds (including
 * observations moved by merge).
 *
 * Which rows are projected is each writer's own rule, read from the same
 * fragments the writers use (shared/unembedded.ts, shared/leaked-dream.ts):
 * a row that is not waiting for a vector there is not shown by words here.
 * One deliberate widening: archived observations (see the observation source).
 */
import type { LexicalQueryOptions } from '../vectors';
import { leakedDreamSql } from './leaked-dream';
import { DREAM_UNVECTORIZED, LIVE_EVENT, LIVE_IDENTITY, LIVE_THREAD, listedAmong, waitingFromFor } from './unembedded';

interface Source {
  kind: string;
  id: string;
  sourceId: string;
  /** The words indexed, as the embedded row's embeddings.content would hold them. */
  content: string;
  metadata: string;
  /**
   * FROM ... WHERE ... with the writer's eligibility and the anti-join to embeddings (no words, no JSON).
   * It starts from the rows embedding_waiting lists (0059) instead of every
   * row of the table; the anti-join stays (bugs.md 18).
   */
  from: string;
  /** The row key (its primary key, native type so the re-read uses the index), to read it again for its metadata once it has matched. */
  pk: string;
  /** The tables metadata reads, as in `from` but with no condition. */
  rel: string;
}

const eventContent = `ev.title || CASE WHEN COALESCE(ev.gist,'')='' THEN '' ELSE chr(10) || ev.gist END`;

// Entity vectors carry no indexed content; entity names keep their existing
// relational lookup path rather than taking a word-only candidate slot.
const sources: Source[] = [
  // Archived observations stay in, unlike the backfill (which never embeds
  // them): an archived observation that DOES have a vector already surfaces
  // in word search (demoted by the archived demotion, or alone via
  // archivedObservationsOnly), so one that lost its embed race must not
  // vanish the moment it is archived. Superseded and expired ones are not
  // filtered here either: mind_search drops them after the search, for
  // embedded and projected rows alike.
  { kind: 'observation', pk: `o.id`, rel: `observations o JOIN entities en ON en.id=o.entity_id`, id: `'obs-' || o.entity_id || '-' || o.id`, sourceId: 'o.id', content: 'o.content',
    metadata: `jsonb_build_object('source','observation','entity',en.name,'content',o.content,
        'context',o.context,'weight',o.weight,'certainty',o.certainty,
        'observation_source',o.source,'added_at',o.added_at)`,
    from: `FROM observations o JOIN entities en ON en.id=o.entity_id
      WHERE ${listedAmong('observation', 'o.id')} AND NOT EXISTS (SELECT 1 FROM embeddings em WHERE em.source_type='observation' AND em.source_id=o.id)` },
  { kind: 'journal', pk: `j.id`, rel: `journals j`, id: `'journal-' || j.id`, sourceId: 'j.id', content: 'j.content',
    metadata: `CASE WHEN j.journal_type='reflection'
        THEN jsonb_build_object('source','journal','title',j.entry_date,'content',j.content,'journal_type','reflection')
        ELSE jsonb_strip_nulls(jsonb_build_object('source','journal','title',j.entry_date,'content',j.content,'added_at',j.created_at,'emotion',NULLIF(j.emotion,''))) END`,
    from: waitingFromFor('journals', true) },
  { kind: 'thread', pk: `t.id`, rel: `threads t`, id: `'thread-' || t.id`, sourceId: '0', content: 't.content',
    metadata: `jsonb_build_object('source','thread','thread_id',t.id,'content',t.content,'context',t.context,
        'thread_type',COALESCE(t.thread_type,'intention'),'priority',COALESCE(t.priority,'medium'))`,
    from: `FROM threads t WHERE ${LIVE_THREAD} AND ${listedAmong('thread', 't.id')} AND NOT EXISTS (SELECT 1 FROM embeddings em WHERE em.id='thread-' || t.id)` },
  { kind: 'identity', pk: `i.id`, rel: `identity i`, id: `'identity-' || i.id`, sourceId: 'i.id', content: 'i.content',
    metadata: `jsonb_build_object('source','identity','identity_id',i.id,'section',i.section,'content',i.content,'weight',i.weight)`,
    from: `FROM identity i WHERE ${LIVE_IDENTITY} AND ${listedAmong('identity', 'i.id')} AND NOT EXISTS (SELECT 1 FROM embeddings em WHERE em.id='identity-' || i.id)` },
  { kind: 'event', pk: `ev.id`, rel: `events ev`, id: `'event-' || ev.id`, sourceId: 'ev.id', content: eventContent,
    metadata: `jsonb_build_object('source','event','event_id',ev.id,'title',ev.title,'content',${eventContent},
        'kind',COALESCE(ev.kind,'happening'),'known_as',ev.known_as,'happened_at',ev.happened_at)`,
    from: `FROM events ev WHERE ${LIVE_EVENT} AND ${listedAmong('event', 'ev.id')} AND NOT EXISTS (SELECT 1 FROM embeddings em WHERE em.id='event-' || ev.id)` },
  // The sweep's rule (the flag is the retry mark), and never a dream the
  // leaked-dream repair would flag: that content is a reasoning transcript.
  { kind: 'dream', pk: `d.id`, rel: `dreams d`, id: `'dream-' || d.id`, sourceId: 'd.id', content: 'left(d.content,500)',
    metadata: `jsonb_build_object('source','dream','content',left(d.content,500),'dream_date',d.dream_date,
        'emotional_seed',d.emotional_seed,'recurring',CASE WHEN d.recurring_dream_id IS NULL THEN 'no' ELSE 'yes' END)`,
    from: `FROM dreams d WHERE ${DREAM_UNVECTORIZED} AND NOT (${leakedDreamSql('d.content')})
      AND ${listedAmong('dream', 'd.id')}
      AND NOT EXISTS (SELECT 1 FROM embeddings em WHERE em.id='dream-' || d.id)` },
];

const UNEMBEDDED_KINDS: readonly string[] = sources.map((s) => s.kind);

/**
 * What the unembedded branch needs from the query the indexed branch runs, so
 * the same words, filters and ordering apply to both. Written against alias e.
 */
export interface LexicalShape {
  /** The tsquery expression bound to q. */
  query: string;
  /** The indexed branch selects a similarity column (NULL here: no vector). */
  similarity: boolean;
  join: string;
  where: string[];
  /** The rank, written against e.content_tsv and q (and whatever `extra` brings in). */
  score: string;
  /** Joins placed after `CROSS JOIN query q`, or empty. */
  extra: string;
}

/** The kinds a filter lets through. */
export function selectKinds(options: LexicalQueryOptions): string[] {
  const filter = options.filter;
  return UNEMBEDDED_KINDS.filter((kind) =>
    (!filter?.sourceTypes || filter.sourceTypes.includes(kind)) &&
    !filter?.excludeSourceTypes?.includes(kind) &&
    (!filter?.archivedObservationsOnly || kind === 'observation'));
}

/**
 * The branch over rows with no embeddings row, capped at $2 (the final LIMIT
 * can keep no more than that from it). Existing embeddings and their GIN
 * index are not touched here at all. Each kind starts from embedding_waiting,
 * the rows the triggers of 0059 say have no vector, so a search reads those
 * few rows and not every observation and journal (bugs.md 18). Per kind, in order:
 *   1. the writer's eligibility and the anti-join to embeddings pick the
 *      waiting rows, with their words as a tsvector; OFFSET 0 keeps the
 *      planner from pushing the word test onto the raw table, which would
 *      tsvector every source row instead of just the waiting ones;
 *   2. the word test, the filters and the rank, cut to $2 best;
 *   3. only those rows are read again for their metadata JSON.
 */
export function missingBranch(shape: LexicalShape, kinds: string[]): string {
  const members = sources.filter((s) => kinds.includes(s.kind)).map((s) => `
    SELECT e.id, md.metadata, e.tie, e.score${shape.similarity ? ', NULL::float8 AS similarity' : ''}
    FROM (
      SELECT e.id, e.pk, e.source_id AS tie, ${shape.score} AS score
      FROM (SELECT ${s.id} AS id, '${s.kind}'::text AS source_type, ${s.sourceId} AS source_id, ${s.pk} AS pk,
                   to_tsvector('simple', COALESCE(${s.content},'')) AS content_tsv
            ${s.from}
            OFFSET 0) e
      ${shape.join}
      CROSS JOIN ${shape.query} q
      ${shape.extra}
      WHERE e.content_tsv @@ q
      ${shape.where.length ? `AND ${shape.where.join(' AND ')}` : ''}
      ORDER BY score DESC, e.source_id DESC, e.id
      LIMIT $2
    ) e
    CROSS JOIN LATERAL (SELECT ${s.metadata} AS metadata FROM ${s.rel} WHERE ${s.pk} = e.pk) md`);
  if (!members.length) return '';
  return `SELECT id, metadata, tie, score${shape.similarity ? ', similarity' : ''} FROM (${members.join(' UNION ALL ')}) x
    ORDER BY score DESC, tie DESC, id LIMIT $2`;
}
