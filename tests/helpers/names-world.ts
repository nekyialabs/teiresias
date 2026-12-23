/**
 * A small invented mind for the name pass's tests (links round 2): things with aliases (one shared name, one common-word name, one
 * short name, the anchored self), and rows of every kind the pass reads, live and not. Shared by the pass and the dry run's tests.
 */

import type { PGlite } from "@electric-sql/pglite";

export interface NamesWorld { tova: number; sorrel: number; orchard: number; hope: number; al: number; odessa: number; pimA: number; pimB: number }

/**
 * Things: Tova, Sorrel (alias Rilla), Orchard, Hope (a common word), Al (short), Odessa (the anchored self), Pim Lusk (alias Pim) and Pim
 * Rook (alias pim: the two aliases are one name for two things). Rows of every kind, live and not.
 */
export async function seedNamesWorld(db: PGlite): Promise<NamesWorld> {
  const q = async (sql: string, params: unknown[] = []) => (await db.query<{ id: number | string }>(sql, params)).rows;
  const e = async (name: string, type = "person"): Promise<number> => Number((await q(`INSERT INTO entities (name, entity_type) VALUES ($1, $2) RETURNING id`, [name, type]))[0].id);
  const tova = await e("Tova");
  const sorrel = await e("Sorrel");
  const orchard = await e("Orchard", "place");
  const hope = await e("Hope", "concept");
  const al = await e("Al");
  const odessa = await e("Odessa", "self");
  const pimA = await e("Pim Lusk");
  const pimB = await e("Pim Rook");
  await q(`INSERT INTO entity_aliases (name, entity_id, made_by) VALUES ('Rilla', $1, 'self:alias'), ('Pim', $2, 'self:alias'), ('pim', $3, 'self:alias')`, [sorrel, pimA, pimB]);
  await q(`INSERT INTO mind_self (entity_id, anchored_by) VALUES ($1, 'test')`, [odessa]);

  const journals = [
    "Tova and Rilla walked to the Orchard. Hope was there; Al too.",
    "Pim said Odessa should rest.",
    "Tovaland is not Tova.",
    "Nothing here.",
    "Pim Lusk came by.",
  ];
  for (const [i, text] of journals.entries()) await q(`INSERT INTO journals (entry_date, content) VALUES ($1, $2)`, [`2026-11-0${i + 1}`, text]);

  await q(`INSERT INTO observations (entity_id, content) VALUES ($1, 'Sorrel told Tova about the Orchard.')`, [sorrel]);
  await q(`INSERT INTO observations (entity_id, content, archived_at) VALUES ($1, 'Tova, in the deep.', NOW())`, [sorrel]);
  await q(`INSERT INTO observations (entity_id, content, superseded_by, valid_until) VALUES ($1, 'Tova, said better since.', 1, NOW())`, [sorrel]);

  await q(`INSERT INTO events (title, known_as, written_by) VALUES ('Dinner with Sorrel', 'lived', 'self')`);
  await q(`INSERT INTO events (title, known_as, written_by, archived_at) VALUES ('Tova left', 'lived', 'self', NOW())`);

  await q(`INSERT INTO lessons (text, cue_text, evidence, source, known_as, written_by) VALUES ('Ask Tova first.', 'x', '[]', 'self', 'inferred', 'self')`);
  await q(`INSERT INTO lessons (text, cue_text, evidence, source, known_as, written_by, status) VALUES ('Tova again.', 'x', '[]', 'self', 'inferred', 'self', 'retired')`);

  await q(`INSERT INTO predictions (claim) VALUES ('Sorrel will visit the Orchard')`);
  await q(`INSERT INTO predictions (claim, status) VALUES ('Tova will come', 'withdrawn')`);

  await q(`INSERT INTO inner_entries (kind, body) VALUES ('quiet_want', 'I want to see the Orchard in spring')`);
  await q(`INSERT INTO inner_entries (kind, body, archived_at) VALUES ('quiet_want', 'Tova, once', NOW())`);

  await q(`INSERT INTO threads (id, thread_type, content, context) VALUES ('t1', 'intention', 'Write to Tova', 'about the Orchard')`);
  await q(`INSERT INTO tensions (id, pole_a, pole_b) VALUES ('x1', 'Tova', 'Sorrel')`);
  return { tova, sorrel, orchard, hope, al, odessa, pimA, pimB };
}

/** What the pass links in that world, as "table#id:Thing", in the order of `ORDER BY mem_table, mem_id, name`. */
export const NAMES_WORLD_LINKS = [
  "events#1:Sorrel",
  "inner_entries#1:Orchard",
  "journals#1:Orchard", "journals#1:Sorrel", "journals#1:Tova",
  "journals#3:Tova",
  "journals#5:Pim Lusk",
  "lessons#1:Tova",
  "observations#1:Orchard", "observations#1:Tova",
  "predictions#1:Orchard", "predictions#1:Sorrel",
  "tensions#x1:Sorrel", "tensions#x1:Tova",
  "threads#t1:Orchard", "threads#t1:Tova",
];
