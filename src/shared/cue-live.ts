/**
 * What makes an observation or a journal the mind's own live memory for the cue: one place, read by the cue's `liveRows` (cue.ts) and
 * by the structure lane (cue-structure.ts), so the two can never disagree about which rows a line may be made from. SQL fragments
 * over the table's own (unaliased) columns.
 */

/** Not superseded, archived or expired, and not the daemon's own (a consolidation, anything marked derived or written by a daemon pass). */
export const CUE_OBSERVATION_LIVE = `archived_at IS NULL AND superseded_by IS NULL
          AND (valid_until IS NULL OR valid_until > NOW())
          AND source IS DISTINCT FROM 'consolidated'
          AND known_as IS DISTINCT FROM 'derived'
          AND COALESCE(written_by, '') NOT LIKE 'daemon:%'`;

/** Not a reflection and not the daemon's own. */
export const CUE_JOURNAL_LIVE = `journal_type IS DISTINCT FROM 'reflection'
          AND known_as IS DISTINCT FROM 'derived'
          AND COALESCE(written_by, '') NOT LIKE 'daemon:%'`;
