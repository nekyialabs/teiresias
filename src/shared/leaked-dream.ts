/**
 * What a leaked dream looks like, in one place for the JS check
 * (daemon/dream-compose.ts) and the SQL one (shared/unembedded-lexical.ts), so
 * a row the JS check flags is never shown raw by a projection.
 */

// The harmony analysis channel as it arrives flattened: the lowercase
// channel name, then a line break, a <|message|> token, or the reasoning
// run straight on ("analysisWe need..."). "Analysis of the tide..." is a
// dream that happens to start with the word.
export const ANALYSIS_CHANNEL_OPENING = /^\s*(<\|start\|>\s*)?(assistant\s*)?(<\|channel\|>\s*)?analysis(\s*\n|\s*<\|message\|>|[A-Z])/;

/**
 * The same test as a Postgres condition on a content column. The JS source is
 * valid Postgres ARE as written (\s, \n, \| and a case-sensitive [A-Z]);
 * standard_conforming_strings keeps its backslashes literal, and a quote is
 * doubled so a future edit cannot break out of the literal.
 */
export function leakedDreamSql(column: string): string {
  return `${column} ~ '${ANALYSIS_CHANNEL_OPENING.source.replace(/'/g, "''")}'`;
}
