/**
 * The text a stored vector was made from, rebuilt from its embeddings row (and
 * the images and dreams tables where the row alone no longer says it).
 * Shared by what re-embeds rows into another space: the daemon's backfill of
 * a mind that switched embedder (daemon/embedding-backfill.ts) and
 * scripts/maintenance/reembed-mind.ts.
 */

/** The slice of a pg Pool / PGlite this uses. */
export interface Db {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[] }>;
}

export interface ShadowRow {
  id: string;
  source_type: string;
  source_id: number;
  content: string | null;
  metadata: Record<string, unknown> | string | null;
}

/** What the images and dreams tables say about a row, which the embeddings row cannot (or no longer does). */
export interface RowExtras {
  image?: { entity: string | null; description: string | null; context: string | null; emotion: string | null };
  dream?: { emotional_seed: string | null; content: string | null };
}

const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));

/**
 * The text a row was embedded from, rebuilt the way each writer built it, so
 * both spaces are asked the same thing. Approximate where writers differ
 * between themselves (an entity's "Context:" or "Primary context:"); the
 * text is never stored. Empty means there is nothing to embed.
 */
export function rebuildText(row: ShadowRow, extras: RowExtras = {}): string {
  const meta: Record<string, unknown> = typeof row.metadata === "string" ? JSON.parse(row.metadata) : row.metadata ?? {};
  const content = str(row.content);
  switch (row.source_type) {
    case "observation":
      // observationVectorText: the entity name leads the content.
      return `${str(meta.entity) || str(meta.entity_name)}: ${content}`;
    case "entity":
      return `${str(meta.name)} is a ${str(meta.entity_type)}. Context: ${str(meta.context)}`;
    case "dream": {
      const d = extras.dream;
      return d ? `${str(d.emotional_seed)}\n${str(d.content)}` : `${str(meta.emotional_seed)}\n${content}`;
    }
    case "image": {
      // Image vectors written before the image feature was removed (27 Nov 2026): entity, description, (context), [emotion].
      // The images table is what the mind can edit, so it wins; the vector's own
      // metadata is the fallback (a row since deleted).
      const i = extras.image;
      const pick = (table: string | null | undefined, key: string) => (table != null && table !== "" ? table : str(meta[key]));
      const entity = pick(i?.entity, "entity");
      const description = pick(i?.description, "description");
      const context = pick(i?.context, "context");
      const emotion = pick(i?.emotion, "emotion");
      return [entity ? `${entity}:` : "", description, context ? `(${context})` : "", emotion ? `[${emotion}]` : ""].filter(Boolean).join(" ");
    }
    case "thread": {
      const context = str(meta.context);
      return context ? `${content}\n${context}` : content;
    }
    case "identity":
      return `${str(meta.section)}: ${content}`;
    default:
      // journal, event, and anything else: the content as embedded.
      return content;
  }
}


export async function loadExtras(db: Db, rows: ShadowRow[]): Promise<Map<string, RowExtras>> {
  const out = new Map<string, RowExtras>();
  const of = (type: string) => rows.filter((r) => r.source_type === type);
  const images = of("image");
  if (images.length) {
    const found = (await db.query(
      `SELECT i.id, en.name AS entity, i.description, i.context, i.emotion
       FROM images i LEFT JOIN entities en ON en.id = i.entity_id WHERE i.id = ANY($1::int[])`,
      [images.map((r) => r.source_id)])).rows;
    const byId = new Map(found.map((r) => [Number(r.id), r]));
    for (const r of images) {
      const f = byId.get(Number(r.source_id));
      if (f) out.set(r.id, { image: { entity: f.entity, description: f.description, context: f.context, emotion: f.emotion } });
    }
  }
  const dreams = of("dream");
  if (dreams.length) {
    const found = (await db.query(`SELECT id, emotional_seed, content FROM dreams WHERE id = ANY($1::int[])`, [dreams.map((r) => r.source_id)])).rows;
    const byId = new Map(found.map((r) => [Number(r.id), r]));
    for (const r of dreams) {
      const f = byId.get(Number(r.source_id));
      if (f) out.set(r.id, { dream: { emotional_seed: f.emotional_seed, content: f.content } });
    }
  }
  return out;
}
