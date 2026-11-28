/**
 * Seed one mind with the placeholder world (scripts/demo/world.ts): Wren or
 * Orrin, invented people, so that a dashboard, a walk through a fresh install
 * and a screenshot never need a real mind.
 *
 *   npx tsx scripts/demo/seed.ts --mind WREN --world wren [--ticks 3] [--with-flows] [--real-embedder]
 *   npx tsx scripts/demo/seed.ts --mind WREN --remove [--force]
 *
 * Everything is written through the tool handlers the mind itself would call,
 * so validation, write receipts, supersede, versions, links and the deep ledger
 * all happen as they do in life: mind_write (entities, memories, relations,
 * journals), self_anchor, episode_record, mind_link, mind_edit, mind_archive
 * (let_go), active_carry and active_resolve. Then a few daemon ticks run
 * (processSubconscious), so the daemon's own readings exist: the mood, the
 * weather front, the snapshot, its proposals (and, if a tick falls at night,
 * a template dream).
 *
 * THE GUARD (scripts/demo/guard.ts). The target database must be empty, or
 * already marked demo. "Empty" means no rows in any table and no settings row
 * of the mind's own: a freshly onboarded mind with only its settings is a real
 * mind, and is refused. The check, the mark and a second look are one
 * transaction under an advisory lock. A mind that holds anything else is
 * refused, and nothing is written. At the end of a seed the seeder stores a
 * fingerprint of what it wrote beside the mark; a demo mind that has been
 * used since (a write of its own) no longer matches it, and neither reseeding
 * nor --remove will clear it without --force. --remove deletes exactly the
 * settings keys the seeder recorded writing. Neither ever prints a URL, a key
 * or a secret.
 *
 * CONSENT. The seeder never switches an outward flow on by default: the five
 * external_* switches are written false. --with-flows applies the flows the
 * world declares (Wren: external_embedding on), which means that on a real
 * provider her invented memories would be sent out to be embedded. The
 * embedder is the deterministic theme embedder (scripts/demo/embedder.ts)
 * unless --real-embedder asks for the mind's own provider, which still answers
 * only if the flow is on. `links` is a feature switch, not an outward flow; it
 * is set on a demo mind and recorded with the other keys.
 *
 * WHAT DOES NOT GO THROUGH A HANDLER, and why:
 *   - The settings (the flows, links, the demo marks) are plain SQL into
 *     mind_settings: no tool flips a switch; a mind's switches are set by hand
 *     in its own database (src/shared/mind-settings.ts).
 *   - BACKDATING. The write path stamps now, and no handler takes a time for
 *     a memory, a link, a thread or a journal. So the world is written in the
 *     order of its time, and afterwards the seeder sets the time columns, of
 *     the rows it wrote and only those, with UPDATEs: observations (added_at,
 *     valid_from, valid_until of a superseded one, archived_at, the deep
 *     ledger's at, linked_at and touched_at), the version rows, the affect
 *     projection and the vectors' created_at and added_at, entities, relations,
 *     links, threads, journals, events, the self change, the anchor's time and
 *     the startles. (An event's own time already comes from its `when`; its
 *     recorded_at and its facets do not.) Ledger rows that expire in a day
 *     (write receipts) and the rows the ticks write keep their real times. The
 *     links are written after the first backdating, because a link must point
 *     from the later memory to the earlier by the times the rows hold.
 *   - --remove truncates the demo mind's tables (one TRUNCATE ... RESTART
 *     IDENTITY CASCADE, in one transaction), not mind_delete row by row: a demo
 *     teardown should not leave a content-free ledger line for each of 200
 *     rows. It keeps the schema, the built-in organs (set aside and put back:
 *     the cascade reaches them), the migration record, and every settings row
 *     the seeder did not write.
 *
 * A mind on a real install: with --real-embedder and --with-flows the
 * configured provider embeds, and the three memories that are meant to be
 * unembedded are refused by a wrapper around it, for this process only; the
 * next live daemon tick's backfill will embed them, as it should.
 */

import { dbOf, type Q } from "../../src/db";
import { processSubconscious } from "../../src/daemon/index";
import { addDays, localDay } from "../../src/shared/time";
import { handleActiveCarry } from "../../src/tools/active/carry";
import { handleActiveResolve } from "../../src/tools/active/resolve";
import { handleEpisodeRecord } from "../../src/tools/episode/record";
import { handleMindArchive } from "../../src/tools/mind/archive";
import { handleMindEdit } from "../../src/tools/mind/edit";
import { handleMindLink } from "../../src/tools/mind/link";
import { handleMindWrite } from "../../src/tools/mind/write";
import { handleSelfAnchor } from "../../src/tools/self/anchor";
import type { Env } from "../../src/types";
import { installFixtureEmbedder } from "./embedder";
import {
  assertUnchanged, checkTarget, claimMind, FLOW_KEYS, isMarked, removeWorld, sealMind, SEEDER_KEYS, SeedRefused, wipe,
} from "./guard";
import { WORLDS, type At, type LinkKind, type World, type WorldMemory } from "./world";

export { checkTarget, removeWorld, SeedRefused } from "./guard";

/** The seed's version, kept beside the demo mark. Bump it when the world's shape changes. */
export const SEED_VERSION = 1;

// ---------------------------------------------------------------------------
// Time
// ---------------------------------------------------------------------------

/** The offset of a zone from UTC at an instant, in ms. */
function zoneOffsetMs(timeZone: string, at: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
  }).formatToParts(at);
  const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second")) - Math.floor(at.getTime() / 1000) * 1000;
}

/** The instant a local day and clock time ("YYYY-MM-DD", "HH:MM") name in a zone. */
export function zonedInstant(timeZone: string, day: string, clock: string): Date {
  const [y, mo, da] = day.split("-").map(Number);
  const [hh, mm] = clock.split(":").map(Number);
  const wall = Date.UTC(y, mo - 1, da, hh, mm);
  let guess = wall - zoneOffsetMs(timeZone, new Date(wall));
  guess = wall - zoneOffsetMs(timeZone, new Date(guess));
  return new Date(guess);
}

/** A moment of the world as an instant, given now. Never later than a couple of minutes before now. */
export function resolveAt(at: At, now: Date, timeZone: string): Date {
  const cap = now.getTime() - 2 * 60_000;
  if ("hours" in at) return new Date(Math.min(cap, now.getTime() - at.hours * 3_600_000));
  return new Date(Math.min(cap, zonedInstant(timeZone, addDays(localDay(now, timeZone), -at.days), at.clock).getTime()));
}

// ---------------------------------------------------------------------------
// The world, checked
// ---------------------------------------------------------------------------

/** What is wrong with a world as data (empty when nothing is). */
export function worldProblems(world: World, now: Date = new Date()): string[] {
  const problems: string[] = [];
  const tz = world.timezone;
  const entities = new Set(world.entities.map((e) => e.name));
  const keys = new Map<string, WorldMemory>();
  const at = (x: WorldMemory): number => resolveAt(x.when, now, tz).getTime();

  if (entities.size !== world.entities.length) problems.push("an entity name is used twice");
  const texts = new Set<string>();
  for (const x of world.memories) {
    if (!entities.has(x.entity)) problems.push(`memory for an unknown entity: ${x.entity}`);
    if (texts.has(`${x.entity}\u0000${x.text}`)) problems.push(`two memories say the same: ${x.text.slice(0, 40)}`);
    texts.add(`${x.entity}\u0000${x.text}`);
    if (x.key) {
      if (keys.has(x.key)) problems.push(`key used twice: ${x.key}`);
      keys.set(x.key, x);
    }
    // The deep archive takes light memories after 30 days: one that stays must be young.
    const ageDays = (now.getTime() - at(x)) / 86_400_000;
    if (x.weight === "light" && ageDays > 28 && !x.letGo) problems.push(`a light memory older than 28 days is not let go (the daemon would archive it): ${x.text.slice(0, 40)}`);
    if (x.letGo && x.unembedded) problems.push(`an archived memory cannot be the unembedded one: ${x.text.slice(0, 40)}`);
    if (x.howKnown === "told" && !x.toldBy) problems.push(`told without a teller: ${x.text.slice(0, 40)}`);
    if (x.edit && resolveAt(x.edit.when, now, tz).getTime() <= at(x)) problems.push(`edited before it was written: ${x.text.slice(0, 40)}`);
    if (x.letGo && x.letGo.length > 200) problems.push(`let-go reason too long: ${x.text.slice(0, 40)}`);
  }
  for (const x of world.memories) {
    if (x.echoes) {
      const earlier = keys.get(x.echoes);
      if (!earlier) problems.push(`echoes a key that is not there: ${x.echoes}`);
      else if (earlier.entity !== x.entity) problems.push(`an echo must be of the same entity: ${x.echoes}`);
      else if (at(earlier) >= at(x)) problems.push(`an echo must come after what it restates: ${x.echoes}`);
    }
  }
  for (const l of world.crossLinks) {
    const from = keys.get(l.from);
    const to = keys.get(l.to);
    if (!from || !to) problems.push(`cross link to a key that is not there: ${l.from} -> ${l.to}`);
    else if (at(from) <= at(to)) problems.push(`a link points from the later memory to the earlier: ${l.from} -> ${l.to}`);
  }
  const related = new Set<string>();
  for (const r of world.relations) {
    for (const end of [r.from, r.to]) {
      if (!entities.has(end)) problems.push(`relation to an unknown entity: ${end}`);
      related.add(end);
    }
  }
  const standing = world.entities.map((e) => e.name).filter((n) => !related.has(n)).sort();
  if (JSON.stringify(standing) !== JSON.stringify([...world.alone].sort())) {
    problems.push(`entities with no relation are [${standing.join(", ")}], the world says [${world.alone.join(", ")}]`);
  }
  for (const e of world.entities) {
    if (!world.memories.some((x) => x.entity === e.name)) problems.push(`entity with no memory: ${e.name}`);
  }
  if (!entities.has(world.selfEntity)) problems.push("the self entity is not an entity");
  for (const t of world.threads) {
    if (t.resolved && resolveAt(t.resolved.when, now, tz) <= resolveAt(t.opened, now, tz)) problems.push(`thread resolved before it opened: ${t.text.slice(0, 40)}`);
  }
  for (const e of world.episodes) {
    for (const who of [...e.who, ...(e.where ? [e.where] : []), ...(e.facets ?? []).map((f) => f.about)]) {
      if (!entities.has(who)) problems.push(`episode names an unknown entity: ${who}`);
    }
    for (const f of e.facets ?? []) if (f.linkTo && !keys.has(f.linkTo)) problems.push(`an episode facet links to a key that is not there: ${f.linkTo}`);
  }
  return problems;
}

// ---------------------------------------------------------------------------
// The shape of a mind, read back
// ---------------------------------------------------------------------------

export interface Shape {
  demo: boolean;
  entities: number;
  memories: number;
  aloneEntities: string[];
  relations: number;
  links: number;
  unlinked: number;
  unembedded: number;
  superseded: number;
  withVersions: number;
  archived: number;
  openThreads: number;
  resolvedThreads: number;
  journals: number;
  events: number;
  moodReadings: number;
  snapshots: number;
}

const count = async (env: Env, sql: string, params: unknown[] = []): Promise<number> => Number((await dbOf(env).one(sql, params))?.n ?? 0);

/** Read the numbers a dashboard would show, and a test holds. */
export async function readShape(env: Env): Promise<Shape> {
  const db = dbOf(env);
  const alone = await db.many(`SELECT e.name FROM entities e
    WHERE NOT EXISTS (SELECT 1 FROM relations r WHERE r.from_entity_id = e.id OR r.to_entity_id = e.id) ORDER BY e.name`);
  const mark = await db.one(`SELECT value FROM mind_settings WHERE key = 'demo_world'`);
  return {
    demo: isMarked(mark?.value),
    entities: await count(env, `SELECT COUNT(*) AS n FROM entities`),
    memories: await count(env, `SELECT COUNT(*) AS n FROM observations`),
    aloneEntities: (alone as Array<{ name: string }>).map((r) => r.name),
    relations: await count(env, `SELECT COUNT(*) AS n FROM relations`),
    links: await count(env, `SELECT COUNT(*) AS n FROM memory_links WHERE status = 'confirmed'`),
    unlinked: await count(env, `SELECT COUNT(*) AS n FROM observations o WHERE NOT EXISTS (
      SELECT 1 FROM memory_links l WHERE l.status IN ('confirmed', 'proposed') AND NOT l.shadow AND (
        (l.from_table = 'observations' AND l.from_id = o.id::text) OR (l.to_table = 'observations' AND l.to_id = o.id::text)))`),
    unembedded: await count(env, `SELECT COUNT(*) AS n FROM observations o WHERE o.archived_at IS NULL AND NOT EXISTS (
      SELECT 1 FROM embeddings em WHERE em.source_type = 'observation' AND em.source_id = o.id)`),
    superseded: await count(env, `SELECT COUNT(*) AS n FROM observations WHERE superseded_by IS NOT NULL`),
    withVersions: await count(env, `SELECT COUNT(DISTINCT observation_id) AS n FROM observation_versions`),
    archived: await count(env, `SELECT COUNT(*) AS n FROM observations WHERE archived_at IS NOT NULL`),
    openThreads: await count(env, `SELECT COUNT(*) AS n FROM threads WHERE status = 'active'`),
    resolvedThreads: await count(env, `SELECT COUNT(*) AS n FROM threads WHERE status = 'resolved'`),
    journals: await count(env, `SELECT COUNT(*) AS n FROM journals`),
    events: await count(env, `SELECT COUNT(*) AS n FROM events`),
    moodReadings: await count(env, `SELECT COUNT(*) AS n FROM mood_log`),
    snapshots: await count(env, `SELECT COUNT(*) AS n FROM subconscious`),
  };
}

// ---------------------------------------------------------------------------
// Seeding
// ---------------------------------------------------------------------------

export interface SeedOptions {
  /** The moment the world's days are counted back from. Default: now. */
  now?: Date;
  /** Daemon ticks to run at the end. Default 3. */
  ticks?: number;
  /** "fake": the deterministic theme embedder (the default). "configured": the mind's own provider, if its consent allows. */
  embedder?: "fake" | "configured";
  /**
   * Apply the outward flows the world declares (Wren: external_embedding on). Off by default: every external_* switch
   * is then written false. On a real provider, switching a flow on means the memories would be sent out.
   */
  withFlows?: boolean;
  /** Clear a demo mind that no longer matches what was seeded (it has been used), or whose seed may still be running. */
  force?: boolean;
  /** Run one tick under a clock of the caller's (a test pins the hour of the day). */
  withClock?: <T>(tick: number, run: () => Promise<T>) => Promise<T>;
  /** Progress lines (no secrets, no URLs). */
  log?: (line: string) => void;
}

export interface SeedReport {
  world: string;
  ticks: number;
  ticksRan: number;
  flows: "world" | "off";
  shape: Shape;
}

/** A write the handler answered, but did not make: say so. */
function refused(what: string, reply: string): SeedRefused {
  return new SeedRefused(`${what} was not written: ${reply.replace(/\s+/g, " ").slice(0, 200)}`);
}

interface Row { id: number; at: Date; memory: WorldMemory }

/** The ids of everything the seeder wrote, so that the backdating touches those rows and no others. */
interface Made {
  observations: number[];
  relations: number[];
  links: string[];
  events: number[];
  facets: number[];
  edited: Array<{ id: number; when: Date }>;
  letGo: Row[];
  threads: Array<{ id: string; opened: Date; resolved?: Date }>;
  journals: Array<{ id: number; when: Date }>;
  selfChange: number | null;
}

export async function seedWorld(env: Env, world: World, opts: SeedOptions = {}): Promise<SeedReport> {
  const log = opts.log ?? (() => {});
  const now = opts.now ?? new Date();
  const withFlows = opts.withFlows === true;

  const problems = worldProblems(world, now);
  if (problems.length) throw new SeedRefused(`the world is not sound, so nothing was written: ${problems.join("; ")}`);

  const target = await checkTarget(env);
  if (target.kind === "refused") throw new SeedRefused(target.reason);
  if (target.kind === "demo") {
    await assertUnchanged(env, "cleared and seeded again", opts.force === true);
    log("This mind is a marked demo: clearing it first.");
    await wipe(env);
  }

  // Claim the mind: check, mark and look again, in one transaction. The mark goes before any content, so a seed that
  // stops part-way leaves a demo mind that can be cleared, not a half-filled one that cannot. The flows are written
  // false unless the caller asked for the world's own.
  const flows = Object.fromEntries(FLOW_KEYS.map((flow) => [flow, withFlows ? world.flows[flow] : false]));
  await claimMind(env, [
    ["demo_world", true],
    ["demo_world_version", SEED_VERSION],
    ["demo_world_profile", { world: world.id, name: world.name, pronouns: world.pronouns, timezone: world.timezone, flows: withFlows ? "world" : "off" }],
    ["demo_world_keys", SEEDER_KEYS],
    ["demo_world_seeding", new Date().toISOString()],
    ...Object.entries(flows),
    ["links", true],
  ]);

  const restoreEmbedder = installFixtureEmbedder(world, opts.embedder ?? "fake");
  try {
    const shape = await seedInside(env, world, opts, now, log);
    await sealMind(env);
    return { ...shape, flows: withFlows ? "world" : "off" };
  } catch (e) {
    log("The seed stopped part-way. The mind is marked as a demo; clear it with --remove --force.");
    throw e;
  } finally {
    restoreEmbedder();
  }
}

async function seedInside(env: Env, world: World, opts: SeedOptions, now: Date, log: (line: string) => void): Promise<Omit<SeedReport, "flows">> {
  const tz = world.timezone;
  const db = dbOf(env);
  const kinds = new Map(world.entities.map((e) => [e.name, e]));
  const at = (when: At): Date => resolveAt(when, now, tz);
  const made: Made = { observations: [], relations: [], links: [], events: [], facets: [], edited: [], letGo: [], threads: [], journals: [], selfChange: null };

  // The self: a mind anchors itself to a name before it writes anything about itself.
  const anchored = await handleSelfAnchor(env, {
    name: world.selfEntity, pronouns: world.pronouns,
    reason: `The self of ${world.name}, an invented mind made for demonstrations.`,
  });
  if (!anchored.startsWith("Anchored")) throw refused("the self anchor", anchored);
  made.selfChange = Number((await db.one(`SELECT MAX(id) AS id FROM self_changes`))?.id ?? 0) || null;

  // --- the memories, in the order of their time ------------------------------
  const ordered = world.memories
    .map((memory, index) => ({ memory, index, when: at(memory.when) }))
    .sort((a, b) => a.when.getTime() - b.when.getTime() || a.index - b.index);
  const rows = new Map<number, Row>();
  const byKey = new Map<string, Row>();
  for (const { memory, index, when } of ordered) {
    const entity = kinds.get(memory.entity)!;
    const known = await db.one(`SELECT 1 AS found FROM entities WHERE name = $1`, [memory.entity]);
    const howKnown = memory.howKnown ?? "lived";
    const source = howKnown === "read" ? "external" : entity.theme === "self" ? "realization" : undefined;
    const fields = {
      observations: [memory.text], context: memory.context ?? "default", salience: memory.salience ?? "active",
      emotion: memory.emotion, weight: memory.weight, certainty: memory.certainty ?? "believed",
      how_known: howKnown, ...(memory.toldBy ? { told_by: memory.toldBy } : {}), ...(source ? { source } : {}),
    };
    const reply = await handleMindWrite(env, known
      ? { type: "observation", entity_name: memory.entity, ...fields }
      : { type: "entity", name: memory.entity, entity_type: entity.kind, ...fields });
    const found = await db.one(
      `SELECT o.id FROM observations o JOIN entities e ON e.id = o.entity_id WHERE e.name = $1 AND o.content = $2 ORDER BY o.id DESC LIMIT 1`,
      [memory.entity, memory.text],
    );
    if (!found) throw refused(`a memory of ${memory.entity}`, reply);
    const row: Row = { id: Number(found.id), at: when, memory };
    rows.set(index, row);
    made.observations.push(row.id);
    if (memory.key) byKey.set(memory.key, row);
  }
  log(`Wrote ${rows.size} memories.`);

  // --- episodes -----------------------------------------------------------------
  interface EpisodeRow { eventId: number; start: Date; facetIds: number[] }
  const episodes: EpisodeRow[] = [];
  for (const episode of world.episodes) {
    const day = addDays(localDay(now, tz), -episode.when.days);
    const reply = await handleEpisodeRecord(env, {
      title: episode.title, kind: episode.kind, tz,
      when: `${day}T${episode.when.from}${episode.when.until ? `/${episode.when.until}` : ""}`,
      where: episode.where, who: episode.who, gist: episode.gist, weight: episode.weight,
      felt: episode.felt, facets: episode.facets?.map((f) => ({ about: f.about, note: f.note, emotion: f.emotion, weight: f.weight ?? "medium" })),
    });
    const event = await db.one(`SELECT id FROM events WHERE title = $1 ORDER BY id DESC LIMIT 1`, [episode.title]);
    if (!event) throw refused(`the episode "${episode.title}"`, reply);
    const facets = await db.many(`SELECT id FROM observations WHERE event_id = $1 ORDER BY id`, [event.id]);
    const facetIds = (facets as Array<{ id: number }>).map((f) => Number(f.id));
    episodes.push({ eventId: Number(event.id), start: zonedInstant(tz, day, episode.when.from), facetIds });
    made.events.push(Number(event.id));
    made.facets.push(...facetIds);
    made.observations.push(...facetIds);
  }
  log(`Recorded ${episodes.length} episodes.`);

  // --- relations ----------------------------------------------------------------
  for (const r of world.relations) {
    const reply = await handleMindWrite(env, { type: "relation", from_entity: r.from, to_entity: r.to, relation_type: r.type });
    const there = await db.one(`SELECT id FROM relations WHERE from_entity = $1 AND to_entity = $2 AND relation_type = $3`, [r.from, r.to, r.type]);
    if (!there) throw refused(`the relation ${r.from} -> ${r.to}`, reply);
    made.relations.push(Number(there.id));
  }
  log(`Wrote ${world.relations.length} relations.`);

  // --- backdating, first part: the memories' own times (links need them) ------------
  await backdateMemories(db, made, [...rows.values()]);

  // --- links ------------------------------------------------------------------------
  const arcs = new Map<string, Row[]>();
  for (const row of [...rows.values()].sort((a, b) => a.at.getTime() - b.at.getTime() || a.id - b.id)) {
    if (!row.memory.arc) continue;
    (arcs.get(row.memory.arc) ?? arcs.set(row.memory.arc, []).get(row.memory.arc)!).push(row);
  }
  const pairs: Array<{ from: number; to: number; kind: LinkKind; reason?: string }> = [];
  for (const members of arcs.values()) {
    for (let i = 1; i < members.length; i++) pairs.push({ from: members[i].id, to: members[i - 1].id, kind: members[i].memory.link ?? "continues" });
  }
  for (const l of world.crossLinks) pairs.push({ from: byKey.get(l.from)!.id, to: byKey.get(l.to)!.id, kind: l.kind, reason: l.reason });
  // A facet of an episode rests on the memory the world names (the later one is the from end).
  episodes.forEach((ep, i) => {
    (world.episodes[i].facets ?? []).forEach((facet, j) => {
      if (!facet.linkTo || !ep.facetIds[j]) return;
      const other = byKey.get(facet.linkTo)!;
      const facetAt = ep.start.getTime() + 10 * 60_000;
      pairs.push(other.at.getTime() > facetAt
        ? { from: other.id, to: ep.facetIds[j], kind: "continues" }
        : { from: ep.facetIds[j], to: other.id, kind: "continues" });
    });
  });
  for (const p of pairs) {
    const reply = await handleMindLink(env, {
      action: "link", from: { t: "observations", id: p.from }, to: { t: "observations", id: p.to }, kind: p.kind, ...(p.reason ? { reason: p.reason } : {}),
    });
    const there = await db.one(
      `SELECT id::text AS id FROM memory_links WHERE from_table = 'observations' AND from_id = $1 AND to_table = 'observations' AND to_id = $2 AND status = 'confirmed'`,
      [String(p.from), String(p.to)],
    );
    if (!there) throw refused(`the link ${p.from} -> ${p.to}`, reply);
    made.links.push(String(there.id));
  }
  log(`Wrote ${pairs.length} links.`);

  // --- edits: the old wording stays as a version -------------------------------------
  for (const row of rows.values()) {
    if (!row.memory.edit) continue;
    const reply = await handleMindEdit(env, { observation_id: row.id, new_content: row.memory.edit.text });
    const now2 = await db.one(`SELECT content FROM observations WHERE id = $1`, [row.id]);
    if (now2?.content !== row.memory.edit.text) throw refused(`the edit of memory ${row.id}`, reply);
    made.edited.push({ id: row.id, when: at(row.memory.edit.when) });
  }

  // --- let go: the mind's own act, with its reason ------------------------------------
  for (const row of rows.values()) {
    if (!row.memory.letGo) continue;
    const reply = await handleMindArchive(env, { action: "let_go", observation_id: row.id, reason: row.memory.letGo });
    const gone = await db.one(`SELECT archived_at FROM observations WHERE id = $1`, [row.id]);
    if (!gone?.archived_at) throw refused(`letting go of memory ${row.id}`, reply);
    made.letGo.push(row);
  }

  // --- threads ----------------------------------------------------------------------
  for (const t of [...world.threads].sort((a, b) => at(a.opened).getTime() - at(b.opened).getTime())) {
    const reply = await handleActiveCarry(env, { content: t.text, thread_type: t.type, priority: t.priority });
    const id = /^Thread created: (\S+)/.exec(reply)?.[1];
    if (!id) throw refused(`the thread "${t.text.slice(0, 40)}"`, reply);
    if (t.resolved) {
      const done = await handleActiveResolve(env, { thread_id: id, resolution_note: t.resolved.note });
      if (!done.startsWith("Thread resolved")) throw refused(`the resolution of "${t.text.slice(0, 40)}"`, done);
    }
    made.threads.push({ id, opened: at(t.opened), resolved: t.resolved ? at(t.resolved.when) : undefined });
  }
  log(`Opened ${made.threads.length} threads.`);

  // --- journals -----------------------------------------------------------------------
  for (const j of world.journals) {
    const reply = await handleMindWrite(env, { type: "journal", entry: j.text, emotion: j.emotion, tags: j.tags, how_known: "lived" });
    const found = await db.one(`SELECT id FROM journals WHERE content = $1 ORDER BY id DESC LIMIT 1`, [j.text]);
    if (!found) throw refused("a journal entry", reply);
    made.journals.push({ id: Number(found.id), when: at(j.when) });
  }
  log(`Wrote ${made.journals.length} journal entries.`);

  // --- backdating, second part: everything else ---------------------------------------
  await backdateRest(db, world, now, made);

  // --- the daemon, a few ticks ----------------------------------------------------------
  const wanted = opts.ticks ?? 3;
  let ran = 0;
  for (let i = 0; i < wanted; i++) {
    const result = await (opts.withClock ? opts.withClock(i, () => processSubconscious(env)) : processSubconscious(env));
    if (result.ran) ran++;
  }
  log(`Ran ${ran} of ${wanted} daemon ticks.`);

  return { world: world.id, ticks: wanted, ticksRan: ran, shape: await readShape(env) };
}

// ---------------------------------------------------------------------------
// Backdating (see the header: the write path stamps now). Every statement is
// scoped to the ids the seeder wrote.
// ---------------------------------------------------------------------------

const iso = (d: Date): string => d.toISOString();

async function backdateMemories(db: Q, made: Made, rows: Row[]): Promise<void> {
  const obs = made.observations;
  await db.exec(
    `UPDATE observations o SET added_at = v.at, valid_from = CASE WHEN o.valid_from IS NOT NULL THEN v.at END
     FROM unnest($1::int[], $2::timestamptz[]) AS v(id, at) WHERE o.id = v.id`,
    [rows.map((r) => r.id), rows.map((r) => iso(r.at))],
  );
  // An episode's facets are the happening's: a few minutes after it began.
  await db.exec(
    `UPDATE observations o SET added_at = e.happened_at + interval '10 minutes',
            valid_from = CASE WHEN o.valid_from IS NOT NULL THEN e.happened_at + interval '10 minutes' END
     FROM events e WHERE o.event_id = e.id AND e.happened_at IS NOT NULL AND o.id = ANY($1::int[])`,
    [made.facets],
  );
  // A superseded memory stopped being true when its replacement was written.
  await db.exec(`UPDATE observations o SET valid_until = n.added_at FROM observations n
     WHERE o.superseded_by = n.id AND o.valid_until IS NOT NULL AND o.id = ANY($1::int[])`, [obs]);
  await db.exec(`UPDATE embeddings em SET created_at = o.added_at,
       metadata = CASE WHEN em.metadata ? 'added_at'
         THEN jsonb_set(em.metadata, '{added_at}', to_jsonb(to_char(o.added_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))) ELSE em.metadata END
     FROM observations o WHERE em.source_type = 'observation' AND em.source_id = o.id AND o.id = ANY($1::int[])`, [obs]);
  await db.exec(`UPDATE affect a SET felt_at = o.added_at, recorded_at = o.added_at FROM observations o
     WHERE a.legacy_table = 'observations' AND a.legacy_id = o.id AND o.id = ANY($1::int[])`, [obs]);
  await db.exec(`UPDATE startles s SET created_at = o.added_at FROM observations o WHERE s.observation_id = o.id AND o.id = ANY($1::int[])`, [obs]);
}

async function backdateRest(db: Q, world: World, now: Date, made: Made): Promise<void> {
  const cap = iso(new Date(now.getTime() - 5 * 60_000));
  const obs = made.observations;

  // The entities, from their memories; the relations a little after both ends exist.
  await db.exec(`UPDATE entities e SET created_at = s.first, updated_at = s.last
     FROM (SELECT entity_id, MIN(added_at) AS first, MAX(added_at) AS last FROM observations WHERE id = ANY($1::int[]) GROUP BY entity_id) s
     WHERE s.entity_id = e.id`, [obs]);
  await db.exec(`UPDATE relations r SET created_at = LEAST(GREATEST(a.created_at, b.created_at) + interval '2 hours', $2::timestamptz)
     FROM entities a, entities b WHERE a.id = r.from_entity_id AND b.id = r.to_entity_id AND r.id = ANY($1::int[])`, [made.relations, cap]);

  // A link is made a little after the later memory it points from; linking touched that memory.
  await db.exec(`UPDATE memory_links l SET created_at = LEAST(o.added_at + interval '20 minutes', $2::timestamptz)
     FROM observations o WHERE l.from_table = 'observations' AND l.from_id = o.id::text AND l.id = ANY($1::bigint[])`, [made.links, cap]);
  await db.exec(`UPDATE observations SET linked_at = LEAST(added_at + interval '20 minutes', $2::timestamptz)
     WHERE linked_at IS NOT NULL AND id = ANY($1::int[])`, [obs, cap]);

  // Edits: the version row is the old wording, stamped when the edit was made.
  if (made.edited.length) {
    const ids = made.edited.map((e) => e.id);
    const whens = made.edited.map((e) => iso(e.when));
    await db.exec(`UPDATE observation_versions v SET edited_at = t.at FROM unnest($1::int[], $2::timestamptz[]) AS t(id, at) WHERE v.observation_id = t.id`, [ids, whens]);
    await db.exec(`UPDATE observations o SET updated_at = t.at, touched_at = t.at FROM unnest($1::int[], $2::timestamptz[]) AS t(id, at) WHERE o.id = t.id`, [ids, whens]);
  }

  // Let go: some days after the memory was written, and in the deep ledger at the same time.
  for (const row of made.letGo) {
    const when = new Date(Math.min(row.at.getTime() + 9 * 86_400_000, now.getTime() - 36 * 3_600_000));
    await db.exec(`UPDATE observations SET archived_at = $2 WHERE id = $1`, [row.id, iso(when)]);
    await db.exec(`UPDATE deep_moves SET at = $2 WHERE observation_id = $1`, [row.id, iso(when)]);
  }

  // Threads.
  for (const t of made.threads) {
    await db.exec(`UPDATE threads SET created_at = $2, updated_at = $3, resolved_at = $4 WHERE id = $1`,
      [t.id, iso(t.opened), iso(t.resolved ?? t.opened), t.resolved ? iso(t.resolved) : null]);
  }
  const threadIds = made.threads.map((t) => t.id);
  await db.exec(`UPDATE thread_entities te SET created_at = t.created_at FROM threads t WHERE te.thread_id = t.id AND t.id = ANY($1::text[])`, [threadIds]);

  // Journals.
  const tz = world.timezone;
  for (const j of made.journals) {
    await db.exec(`UPDATE journals SET created_at = $2, entry_date = $3 WHERE id = $1`, [j.id, iso(j.when), localDay(j.when, tz)]);
  }
  const journalIds = made.journals.map((j) => j.id);
  await db.exec(`UPDATE affect a SET felt_at = j.created_at, recorded_at = j.created_at FROM journals j
     WHERE a.legacy_table = 'journals' AND a.legacy_id = j.id AND j.id = ANY($1::int[])`, [journalIds]);

  // Events: recorded a few hours after they happened; the feelings they carried the same.
  await db.exec(`UPDATE events SET recorded_at = LEAST(happened_at + interval '3 hours', $2::timestamptz) WHERE happened_at IS NOT NULL AND id = ANY($1::bigint[])`, [made.events, cap]);
  await db.exec(`UPDATE affect a SET recorded_at = LEAST(COALESCE(a.felt_at, e.happened_at) + interval '30 minutes', $2::timestamptz),
          felt_at = COALESCE(a.felt_at, e.happened_at)
     FROM events e WHERE a.event_id = e.id AND a.legacy_table IS DISTINCT FROM 'observations' AND e.id = ANY($1::bigint[])`, [made.events, cap]);
  await db.exec(`UPDATE relational_state r SET "timestamp" = a.felt_at FROM affect a
     WHERE a.legacy_table = 'relational_state' AND a.legacy_id = r.id AND a.felt_at IS NOT NULL AND a.event_id = ANY($1::bigint[])`, [made.events]);

  // The vectors of the rest take their rows' times.
  await db.exec(`UPDATE embeddings em SET created_at = j.created_at FROM journals j WHERE em.source_type = 'journal' AND em.source_id = j.id AND j.id = ANY($1::int[])`, [journalIds]);
  await db.exec(`UPDATE embeddings em SET created_at = t.created_at FROM threads t WHERE em.id = 'thread-' || t.id AND t.id = ANY($1::text[])`, [threadIds]);
  await db.exec(`UPDATE embeddings em SET created_at = e.recorded_at FROM events e WHERE em.id = 'event-' || e.id::text AND e.id = ANY($1::bigint[])`, [made.events]);
  await db.exec(`UPDATE embeddings em SET created_at = e.created_at FROM entities e
     WHERE em.id = 'entity-' || e.id::text AND e.id IN (SELECT entity_id FROM observations WHERE id = ANY($1::int[]))`, [obs]);

  // The anchor of the self was the first thing that happened.
  const first = await db.one(`SELECT MIN(added_at) AS at FROM observations WHERE id = ANY($1::int[])`, [obs]);
  if (first?.at) {
    const when = iso(new Date(new Date(String(first.at)).getTime() - 3_600_000));
    if (made.selfChange) await db.exec(`UPDATE self_changes SET changed_at = $2, recorded_at = $2 WHERE id = $1`, [made.selfChange, when]);
    await db.exec(`UPDATE mind_self SET anchored_at = $1`, [when]);
  }
}

// ---------------------------------------------------------------------------
// The command line
// ---------------------------------------------------------------------------

interface Args {
  mind: string;
  world?: World["id"];
  remove: boolean;
  ticks: number;
  real: boolean;
  withFlows: boolean;
  force: boolean;
  verbose: boolean;
}

const USAGE = "usage: seed --mind <SLUG> --world <wren|orrin> [--ticks N] [--with-flows] [--real-embedder] [--force] [--verbose]   |   seed --mind <SLUG> --remove [--force] [--verbose]";

export function parseArgs(argv: string[]): Args {
  const out: Args = { mind: "", remove: false, ticks: 3, real: false, withFlows: false, force: false, verbose: false };
  const refuse = (what: string): never => { throw new SeedRefused(`${what}. ${USAGE}. Nothing was written.`); };
  const seen = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = (): string => argv[++i] ?? refuse(`${a} needs a value`);
    seen.add(a);
    if (a === "--mind") out.mind = value().toUpperCase();
    else if (a === "--world") {
      const w = value();
      if (w !== "wren" && w !== "orrin") refuse(`unknown world ${JSON.stringify(w)}`);
      out.world = w as World["id"];
    } else if (a === "--remove") out.remove = true;
    else if (a === "--fake-embedder") out.real = false;
    else if (a === "--real-embedder") out.real = true;
    else if (a === "--with-flows") out.withFlows = true;
    else if (a === "--force") out.force = true;
    else if (a === "--verbose") out.verbose = true;
    else if (a === "--ticks") {
      const n = Number(value());
      if (!Number.isInteger(n) || n < 0 || n > 20) refuse("--ticks is a whole number from 0 to 20");
      out.ticks = n;
    } else refuse(`unknown argument ${JSON.stringify(a)}`);
  }
  if (!out.mind) refuse("--mind is required");
  if (seen.has("--fake-embedder") && seen.has("--real-embedder")) refuse("--fake-embedder and --real-embedder cannot be given together");
  if (out.remove) {
    const stray = ["--world", "--ticks", "--with-flows", "--fake-embedder", "--real-embedder"].filter((a) => seen.has(a));
    if (stray.length) refuse(`--remove goes alone: ${stray.join(", ")} would be ignored, and removing is not a thing to guess at`);
  } else if (!out.world) refuse("--world is required (or --remove)");
  return out;
}

/** An error message with anything that could be a URL or a configured secret taken out. */
export function scrub(message: string, environment: Record<string, string | undefined> = process.env): string {
  let out = message.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "[address]");
  for (const [key, value] of Object.entries(environment)) {
    if (value && value.length >= 6 && /(KEY|SECRET|PASSWORD|TOKEN|URL|DATABASE|USER)/i.test(key)) out = out.split(value).join("[hidden]");
  }
  return out;
}

/** What `quietly` kept back: the lines, and how many of them speak of a failure. */
export interface Hidden { lines: number; failures: number }

/**
 * Run `run` with the console silenced: the handlers log a line for every vector
 * that could not be made and every startle, which for a hundred memories is
 * noise. What they print is handed to `forward` (scrubbed) when one is given,
 * and counted in `hidden`, so that a failure is never wholly out of sight.
 */
export async function quietly<T>(run: () => Promise<T>, forward?: (line: string) => void, hidden?: Hidden): Promise<T> {
  const saved = { log: console.log, info: console.info, warn: console.warn, error: console.error };
  const sink = (...args: unknown[]): void => {
    const line = scrub(args.map(String).join(" "));
    if (hidden) {
      hidden.lines++;
      if (/fail|error|refus|could not|not made/i.test(line)) hidden.failures++;
    }
    forward?.(line);
  };
  console.log = console.info = console.warn = console.error = sink;
  try {
    return await run();
  } finally {
    Object.assign(console, saved);
  }
}

async function main(): Promise<void> {
  const [{ parseLocalRuntimeConfig }, { buildLocalEnv }, { listTenants }, { closeAllPools }] = await Promise.all([
    import("../../src/local/config"), import("../../src/local/env"), import("../../src/tenant"), import("../../src/pool"),
  ]);
  const say = (line: string): void => { process.stdout.write(`${line}\n`); };
  const complain = (line: string): void => { process.stderr.write(`${line}\n`); };
  const hidden: Hidden = { lines: 0, failures: 0 };
  const reportHidden = (verbose: boolean): void => {
    if (!verbose && hidden.lines) {
      say(`${hidden.lines} lines of handler log were hidden, ${hidden.failures} of them about something that failed (a vector not made, a retry); --verbose shows them.`);
    }
  };
  let verbose = false;
  try {
    const args = parseArgs(process.argv.slice(2));
    verbose = args.verbose;
    const base = buildLocalEnv(parseLocalRuntimeConfig(process.env), process.env);
    const minds = [{ slug: String(base.MIND_TENANT_SLUG ?? "BASE").toUpperCase(), env: base }, ...listTenants(base).map((t) => ({ slug: t.slug.toUpperCase(), env: t.env }))];
    const mind = minds.find((m) => m.slug === args.mind);
    if (!mind) throw new SeedRefused(`no mind ${args.mind} on this runtime (configured: ${minds.map((m) => m.slug).join(", ")}). Nothing was written.`);
    const forward = args.verbose ? say : undefined;
    if (args.remove) {
      await quietly(() => removeWorld(mind.env, { force: args.force }), forward, hidden);
      say(`Removed the demo world from ${args.mind}. The mind is empty again.`);
      reportHidden(args.verbose);
      return;
    }
    const world = WORLDS[args.world!];
    const profile = `${world.name} (${world.pronouns}, ${world.timezone})`;
    const zone = mind.env.MIND_TIMEZONE?.trim();
    if (zone !== world.timezone) say(`Note: ${args.mind}'s time zone is ${zone || "the default"}, the world is ${world.timezone}. Set ${args.mind}_MIND_TIMEZONE=${world.timezone} for the days to read right.`);
    const report = await quietly(
      () => seedWorld(mind.env, world, { ticks: args.ticks, embedder: args.real ? "configured" : "fake", withFlows: args.withFlows, force: args.force, log: say }),
      forward, hidden,
    );
    const s = report.shape;
    say(`Seeded ${profile} into ${args.mind}: ${s.entities} entities, ${s.memories} memories, ${s.relations} relations, ${s.links} links, ` +
      `${s.openThreads} open and ${s.resolvedThreads} resolved threads, ${s.journals} journal entries, ${s.events} episodes. ` +
      `${s.unembedded} memories are not embedded, ${s.archived} archived, ${s.superseded} superseded, ${s.withVersions} edited.`);
    say(report.flows === "world"
      ? `Outward flows set as the world declares (--with-flows): ${FLOW_KEYS.filter((f) => world.flows[f]).join(", ") || "none on"}. With a real provider behind the mind, its invented memories would be sent out.`
      : "Outward flows left off (every external_* switch is false), so nothing is embedded; --with-flows applies the world's own.");
    say(`Marked as a demo world (version ${SEED_VERSION}). Clear it with: seed --mind ${args.mind} --remove`);
    reportHidden(args.verbose);
  } catch (error) {
    complain(error instanceof SeedRefused ? `seed: ${scrub(error.message)}` : `seed failed: ${scrub(error instanceof Error ? error.message : String(error))}`);
    reportHidden(verbose);
    process.exitCode = 1;
  } finally {
    await closeAllPools();
  }
}

if (require.main === module) void main();
