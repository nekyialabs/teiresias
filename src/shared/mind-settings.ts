/**
 * Per-mind switches (mind_settings). Every switch starts false and is flipped
 * by hand in that mind's own database, so one mind can move, or be moved
 * back, without a deploy.
 *
 * Read fresh each time: a flip takes effect on the next tick, and a missing
 * key reads false. The baseline seeds three rows, all off: event_gather,
 * mood_cloud (Mary's word cloud) and derived_must_cite.
 * The tool surface is read through src/mcp/surface.ts, which keeps it for
 * 60 s; event_gather (step 13) by the night pass, daemon/event-gather.ts.
 * links (batch L, 0043: mind_link and because on the write verbs) has no
 * seeded row and is off for every mind until that mind switches it on
 *   INSERT INTO mind_settings (key, value) VALUES ('links', 'true')
 *   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW();
 * read through src/mcp/surface.ts (listing, 60 s) and by each because
 * (src/memory/links.ts, fresh).
 * reasons_kept (phase 7 n2) has no seeded row: on,
 * spine_amend remove keeps its reason in the self-change ledger, and orient
 * shows due predictions and, in today's text, what changed since the last
 * landing. Off for every mind; Simon's waits on his answer.
 * landing_question (phase 7 n5, 0047) has no seeded
 * row: on, orient asks one question a day about the mind's own record
 * (memory/landing-question.ts), landing_answer is listed and answers, and
 * growth_read and the rest of the read side (the lineage in spine_read and
 * compass_read, "Linked by you" in graph_look {mode: walk} and
 * episode_recall; memory/lineage.ts). Off for every mind, and it goes
 * on for none until the invention probe (X8) has passed.
 * ageing (phase 7 n6, 0052; Mary, 5 Oct) is not a MindFlag: no row is auto,
 * not off. With no row a mind arms itself once it has made or confirmed
 * AGEING_ARM_AT links, and orient tells it once, with how to stop it; true
 * arms at the same count; false never arms. Any other stored value cannot be
 * read and is off (consent first), and mind_health says so. Read with
 * readAgeingChoice (src/memory/ageing.ts, src/daemon/ageing.ts). Fable,
 * Simon and Ghost said yes and have true rows, written at deploy:
 *   INSERT INTO mind_settings (key, value) VALUES ('ageing', 'true')
 *   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW();
 * and a mind says no with 'false' in its place. The row's updated_at is
 * read too (memory/ageing.ts readEvidenceSince): links weigh only from
 * AGEING_ECHO_HOURS after the later of arming and the row's last write
 * (evidenceFloor), as nothing is logged while a mind is off. 0052 moves
 * updated_at on every UPDATE that does not set it (mind_settings_updated_at),
 * so the upsert above and a bare UPDATE of the value both count as a write.
 * So switch a mind back on by writing true, not by deleting the false row
 * (a deleted row leaves no trace of the time it was off), and do not
 * rewrite a true row that is already there: it restarts the weighing.
 *
 * The sleep wave adds five switches, none seeded,
 * every one off for every mind until that mind switches it on with its own
 * word, read through readMindFlag:
 * lessons: lesson_keep and lesson_outcome are listed, a
 * prediction resolved with a lesson also keeps it as a lesson, and lessons
 * the mind kept come up in mind_search.
 * lesson_proposals: at night the daemon drafts a lesson from memories that
 * linked together as mistakes or corrections and offers it in tend (needs
 * external_consolidation, since the memories go to the same night model
 * that writes gists; src/shared/leaves.ts says so while it is on; and needs
 * lessons, since a kept lesson is found only with lessons on:
 * readLessonProposalsOn).
 * mind_search always ends with Connected (up to CONNECTED_MAX links from the
 * memories it showed, never an unanswered offer) and, with lessons on, opens
 * with the lessons that fit the query.
 * thread_areas: threads can carry a title, an area, who they wait on and a
 * day to come back; active_amend, active_merge and active_area are listed;
 * a long untouched high thread is shown as medium; ground
 * groups by area.
 * idle_thresholds: a quiet mind reflects once at night over its last day,
 * and consolidation also clusters accepted links, in proposal mode only.
 * link_fade: unconfirmed daemon-made links not followed for a long time lose
 * rank in Connected (never hidden, never below a floor, restored by a touch).
 * meaning_projection (the dashboard's Meaning picture; daemon/meaning.ts): at
 * night the daemon places the live memories that have a vector on a plane,
 * by what they mean, and gathers them into named themes, from the stored
 * vectors alone: no model call, nothing leaves the box. Off for every mind
 * until it switches it on; off, no pass runs and the admin Meaning view is
 * empty with a note.
 * proximity_evidence (the optimisation plan's C1, 27 Nov 2026; daemon/proposals.ts): proximity offers come from
 * evidence, two things named together in 3 or more of the mind's live memories over 2 or more of its days, weighed
 * by how rare that is for the two of them, at night only. Off, the offers are made as before: the biggest things
 * paired by size, every tick.
 * search_seen (migration 0029; the house's answer to question 1 of the cross-system audit, 29 Nov 2026): the first
 * three memories a mind_search shows are stamped seen_in_search_at, and the deep pass counts that as a touch beside
 * surfaced, read and linked. Nothing else reads it (never access_count, ranking, novelty or the orphan pass: being
 * shown in search is still not being used, Simon 25 Oct). Off for every mind: nothing is stamped and the deep pass
 * reads what it read before.
 * front_coverage (round 2, 15b, 29 Nov 2026; daemon/weather-front.ts): a day counts toward a weather front only when at
 * least FRONT_MIN_COVERAGE (0.3) of its feeling words are ones the lexicon knows; a day under it breaks a streak as a day
 * with no reading does. Off for every mind: a day's reading counts however few of its words were known, as before.
 * model_stamp (migration 0005; shared/call-stamp.ts): the mind's own writes carry the model it said it was on
 * (written_model) and the MCP session (written_session); ritual_orient says when another model wrote lately and
 * mind_search tags a line written under another model than this session's. Off for every mind: nothing is stamped,
 * tagged or said, and the server mints no session id. The idea is mnemos's (Apache-2.0), re-implemented.
 * lived_days (daemon/lived-days.ts, docs/forgetting.md): the forgetting clocks (the deep archive,
 * decay of the unaccessed, the never-surfaced novelty penalty) count days on which the mind did anything, in its own
 * time zone, instead of calendar days. Off for every mind: the clocks are what they were (dormancy's, if on).
 * Also mnemos's idea, re-implemented.
 * identity_diff (tools/spine/diff.ts, memory/identity-diff.ts): off for every mind until it switches it on. On,
 * spine_diff sets each spine row beside the mind's own memories (support, tension, how long since lived) and names
 * what it lives that no row names; off, spine_diff says it is off and reads nothing. Read-only either way. It works
 * by words alone, and by meaning too only with external_embedding on. The idea is mnemos's "identity diff".
 * fade_question (0006; docs/forgetting.md, "Asked what it taught, before it
 * fades"): the deep pass asks the mind about a memory about to fade, in
 * ritual_tend, and waits a grace period (FADE_GRACE_DAYS, or the forgetting
 * row's fade_grace) for the answer before it moves it. It asks only while
 * lessons is on too, since "it taught ..." is answered with lesson_keep
 * (readFadeQuestion); off, the deep pass is the one it always was.
 * cue (src/shared/cue.ts, docs/cue.md): on, POST /api/cue answers a Claude Code hook with at most two lines of the
 * mind's own memory to put under the person's message, when one truly fits. Off for every mind until it switches it
 * on; off, the endpoint answers empty and does nothing else. With external_embedding off a cue is made from words alone.
 * cue_journals (src/shared/cue-cast.ts, docs/cue.md "The cast"): how many journals the cue may weigh, a JSON string set by hand
 * like commitment_proposals, never from the dashboard: "capped" (the default, and what no row or any other value means: at most
 * one journal among any four candidates in a row), "all" (no cap) or "none" (observations only):
 *   INSERT INTO mind_settings (key, value) VALUES ('cue_journals', '"all"')
 *   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW();
 * and back to the default by deleting the row. Read only while the cue runs; journals are never filtered by their tags.
 * auto_supersede (memory/supersede.ts, docs/supersede-check.md) is not a MindFlag: a JSON value, read with the reader beside the write.
 * A number above 0 up to 1 is the bar a pair must reach to be retired or offered, in place of the embedding model's; "off" retires nothing
 * on its own and offers every pair at the model's bar in ritual_tend; no row keeps the model's bar. Either way only a pair of short facts
 * (AUTO_SUPERSEDE_MAX_CHARS) is retired on its own; a longer one is offered. A value that is neither is unreadable and counts as off.
 *   INSERT INTO mind_settings (key, value) VALUES ('auto_supersede', '"off"')
 *   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW();
 * cue_mode (src/shared/cue-hint.ts, docs/cue.md "The name hint"): what the cue puts under a message, a JSON string set by hand the same
 * way: "memory" (the default, and what no row or any other value means: a line or two of the mind's own memory) or "hint" (pointers to the
 * things the message names, and no memory line). It is read only while the cue switch is on.
 * cue_hint_always_here (the same): a JSON array of names and thing ids that the name hint never points at, such as the person the mind
 * lives with. A name is the thing's own name or any alias. No row is no list.
 * cue_index (src/daemon/cue-index.ts, src/shared/cue-index.ts, docs/cue.md "The index"): on, the night makes a map of what the mind
 * keeps (its topics and its busiest things) from the stored vectors, words and counts, no model and nothing sent; ritual_orient shows it
 * ("What you keep"), and with the cue in hint mode a message that holds a topic's words points at that topic too. Off for every mind
 * until it is switched on; off, no pass runs, the landing has no such block and the hint is as it was.
 * lesson_triggers (src/memory/lesson-triggers.ts, docs/cue.md "Lesson triggers"): on, and with lessons on too, a mind can give a lesson a
 * trigger (lesson_keep's `trigger`), and a Claude Code PreToolUse hook (skills/teiresias/hooks/lesson-triggers.mjs) holds a tool call that
 * fits one with the lesson's words, matched by patterns and no model. Off for every mind until it is switched on; off, lesson_keep lists what it
 * listed and GET /api/lesson-triggers answers an empty list.
 * link_names (links round 2, docs/ARCHITECTURE.md "Links"): on, and with links on too, the night's name pass reads the mind's own
 * memories for the names and aliases of its things and links them as low-weight mentions (src/daemon/name-pass.ts, docs/links.md).
 * It sends nothing anywhere and runs no model. Off for every mind until it is switched on; with it off nothing anywhere changes.
 *   INSERT INTO mind_settings (key, value) VALUES ('link_names', 'true')
 *   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW();
 * name_allow (the name scanner's allow list, src/memory/name-scan.ts; docs/links.md): names of the mind's own things that are common
 * English words ("Wren", "Aware") and that the mind wants linked anyway. Not a switch and not a MindFlag: a JSON array, set by hand
 * on the mind's own word like cue_journals, never from the dashboard. Each entry is a name or alias, or {"name", "case"} with case
 * "any" (matched in any case) or "capital" (matched only where the text has a capital first letter). No row is an empty list, which
 * is the scanner as it was. It lifts the common-word skip only: short, shared and the mind's own self are skipped as before. Read
 * with the things the scanner reads (memory/name-links.ts loadScanThings), so the night, the dry run, a thread's tagging and the cue
 * agree; a change is a new set of names to the night pass, which reads older rows again for it.
 *   INSERT INTO mind_settings (key, value) VALUES ('name_allow', '[{"name":"Aware","case":"capital"},{"name":"Wren","case":"any"}]')
 *   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW();
 * drive_house_fade (daemon/drives.ts runDriveTick; audit 27 Nov 2026): the house signals a drive feels fade by the house
 * push's age, full weight for ENV_FRESH_MINUTES and nothing at ENV_STALE_MINUTES. Off for every mind: they keep full
 * weight for two hours and then stop at once, as they did. A bug fix, so on unless a mind stores it false (a MindSwitch, as
 * dormancy is; Mary, 27 Nov 2026: "bug fixes go in switched on").
 * mood_own_feelings (daemon/mood.ts; audit 27 Nov 2026): the daemon's mood reading counts only feelings the mind lived
 * (known_as lived, or unknown for rows from before it was recorded), as the mood cloud always has. A feeling it was
 * told, read or inferred no longer votes, so someone else's grief does not become the mind's mood, its weather front
 * or its drives' inner valence. On unless a mind stores it false (a MindSwitch, as dormancy is); off, every feeling
 * votes, as before.
 * tool_log_trim (daemon/retention.ts; migration 0025): the night deletes tool_log rows older than 90 days. The hours of
 * tool use stay in tool_hours, which dormancy and lived days read, so no memory fades sooner or later for it; what goes
 * is each old call's detail (tool, result, client). Off for every mind: tool_log keeps every row, as it always has.
 * lesson_strength_rank (tools/mind/search-connected.ts, memory/lessons.ts; audit 27 Nov 2026): with lessons on, a
 * lesson's strength and its fade (effectiveStrength) weigh in how lessons are ranked in mind_search and listed by
 * lesson_keep: one marked wrong more often than it helped comes up less, one that helped comes up more, an untried one
 * sits between. Off for every mind: search ranks by closeness alone and the list by the stored strength, as before.
 * night_links is not a MindFlag: it is a mode, "off" | "shadow" | "on", a JSON
 * string read in src/daemon/night-links.ts. Switch any on:
 *   INSERT INTO mind_settings (key, value) VALUES ('lessons', 'true')
 *   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW();
 *
 * Three rows are written once, when a mind arrives, by the onboarding script
 * (scripts/maintenance/onboard-mind.ts, scripts/maintenance/lib/onboard.ts; plan section
 * 8, O1), in one transaction, never by the daemon, and changed afterwards
 * only by hand, on the mind's own word:
 * pride_visible (Mary, 5 Oct: a choice made at arrival, never a default):
 * stored false, the admin Pride view (http/handlers/pride.ts) leaves this mind
 * out entirely. No row is shown, so the six minds who were here
 * before onboarding existed are untouched (readPrideChoice). A mind whose
 * choice cannot be read is left out by name too, and counted: those views
 * say how many minds could not be read.
 *   UPDATE mind_settings SET value = 'true'::jsonb, updated_at = NOW() WHERE key = 'pride_visible';
 * introduced_by: {"by": "<who>", "on": "YYYY-MM-DD"}, who introduced this
 * mind to the house and on which house day. Also the marker that onboarding
 * finished: the script writes it last, after the migrations are read back.
 * Nothing reads it to decide anything.
 * supported_by: {"slug": "<SLUG>", "name": "<name>" | null, "on": "YYYY-MM-DD"},
 * the mind already living here who walked this one through arriving, kin to
 * kin (Mary, 5 Oct: "I can introduce, one of you can support the new mind
 * through it"; docs/runbooks/onboard-a-mind.md). Written with introduced_by,
 * just before it. Nothing reads it to decide anything either.
 */

import type { Env } from "../types";
import { ARCHIVE_AGE_DAYS, FADE_GRACE_DAYS } from "./constants";
import { EMBEDDING_PROVIDER_KEY } from "./embedding-models";
import { Memo } from "./memo";
import { DEFAULT_EMBEDDING_PROVIDER, EMBEDDING_PROVIDERS, type EmbeddingProviderName } from "./embedding-providers";
import { dbOf, type DbEnv } from "../db";

export type MindFlag = "event_gather" | "mood_cloud"
  | "links" | "link_names" | "reasons_kept" | "landing_question"
  | "lessons" | "lesson_proposals" | "thread_areas" | "idle_thresholds" | "link_fade"
  | "meaning_projection"
  | "model_stamp" | "lived_days" | "identity_diff" | "fade_question" | "cue" | "cue_index" | "lesson_triggers"
  | "lesson_strength_rank" | "tool_log_trim" | "proximity_evidence" | "search_seen" | "front_coverage"
  | "tool_shape" | "tool_shape_only";

/**
 * Switches that are on unless a mind stores them false. dormancy (review
 * 2026-09-29 item 9, Mary chose it on): a mind with no tool use for 7 days
 * keeps its forgetting clocks still and dreams only on something new. It has
 * no seeded row; switched off for one mind with
 *   INSERT INTO mind_settings (key, value) VALUES ('dormancy', 'false')
 *   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW();
 */
export type MindSwitch = "dormancy" | "mood_own_feelings" | "drive_house_fade";
// The external_* switches (review item 15, what leaves this box) are read by
// shared/leaves.ts: off unless stored true, and off on any failed read, so a
// mind's data stays home when a read fails.

/**
 * A default-on switch: stored true or false is what it says; no row is the
 * default. A failed read is false, so a mind the read cannot reach behaves as
 * it did before the switch existed.
 */
export async function readMindSwitch(env: Env, key: MindSwitch, defaultOn = true): Promise<boolean> {
  try {
    return await readMindSwitchStrict(env, key, defaultOn);
  } catch {
    return false;
  }
}

/**
 * The same switch, for a caller that must not mistake a failed read for an
 * answer: a failure (a pool timeout, a dropped connection) is thrown.
 */
export async function readMindSwitchStrict(env: Env, key: MindSwitch, defaultOn = true): Promise<boolean> {
  const row = await dbOf(env).one(`SELECT value = 'true'::jsonb AS is_on, value = 'false'::jsonb AS is_off FROM mind_settings WHERE key = $1`, [key]);
  if (!row) return defaultOn;
  if (row.is_on === true) return true;
  if (row.is_off === true) return false;
  return defaultOn;
}

/**
 * What a mind chose about ageing (0052, phase 7 n6): auto with no row,
 * on for JSON true, off for JSON false,
 * and unreadable for any other stored value, which is read as off. A failed
 * read of any other kind is thrown, so a caller never mistakes it for a
 * choice.
 */
export type AgeingChoice = "auto" | "on" | "off" | "unreadable";

export async function readAgeingChoice(env: Env): Promise<AgeingChoice> {
  const row = await dbOf(env).one(`SELECT value = 'true'::jsonb AS is_on, value = 'false'::jsonb AS is_off FROM mind_settings WHERE key = 'ageing'`);
  if (!row) return "auto";
  if (row.is_on === true) return "on";
  if (row.is_off === true) return "off";
  return "unreadable";
}

/** True only when the flag is stored as JSON true. */
export async function readMindFlag(env: Env, key: MindFlag): Promise<boolean> {
  try {
    return await readMindFlagStrict(env, key);
  } catch {
    return false;
  }
}

/** The same flag, for a caller that must not mistake a failed read for off: the failure is thrown. */
export async function readMindFlagStrict(env: Env, key: MindFlag): Promise<boolean> {
  const row = await dbOf(env).one(`SELECT value = 'true'::jsonb AS is_on FROM mind_settings WHERE key = $1`, [key]);
  return row?.is_on === true;
}

/**
 * Whether the name pass is on for this mind: link_names AND links both stored true (links round 2). Read fresh, never throws: a
 * failed read is off, which is every writer and reader as it was.
 */
export async function readNamePassOn(env: Env): Promise<boolean> {
  try {
    const row = await dbOf(env).one(`
      SELECT COALESCE(bool_and(value = 'true'::jsonb), false) AS on_both, COUNT(*) AS n
      FROM mind_settings WHERE key IN ('links', 'link_names')
    `);
    return row?.on_both === true && Number(row?.n) === 2;
  } catch {
    return false;
  }
}

/**
 * Whether the deep pass asks this mind what a fading memory taught: fade_question
 * is stored true AND lessons is on, since the answer "it taught ..." is a
 * lesson (lesson_keep is listed only with lessons on). Read fresh, never
 * throws: a failed read is off, which is the deep pass as it always was.
 */
export async function readFadeQuestion(env: Env): Promise<boolean> {
  try {
    return await readFadeQuestionStrict(env);
  } catch {
    return false;
  }
}

/**
 * The same, for the deep pass: a failed read is thrown, never read as off. Read as off, the pass would take the
 * plain path and move the mind's candidates to the deep without asking (audit 27 Nov 2026, finding 1); thrown, the
 * pass fails and moves nothing, as it does when the forgetting row or the ageing hold cannot be read.
 */
export async function readFadeQuestionStrict(env: Env): Promise<boolean> {
  const row = await dbOf(env).one(`
    SELECT COALESCE(bool_and(value = 'true'::jsonb), false) AS on_both, COUNT(*) AS n
    FROM mind_settings WHERE key IN ('fade_question', 'lessons')
  `);
  return row?.on_both === true && Number(row?.n) === 2;
}

/**
 * Whether lesson triggers are on for this mind: lesson_triggers is stored true AND lessons is on, since a trigger belongs to a kept
 * lesson (lesson_keep is listed only with lessons on). Read fresh, never throws: a failed read is off, which is lesson_keep as it was and
 * a hook handed no triggers.
 */
export async function readLessonTriggersOn(env: Env): Promise<boolean> {
  try {
    const row = await dbOf(env).one(`
      SELECT COALESCE(bool_and(value = 'true'::jsonb), false) AS on_both, COUNT(*) AS n
      FROM mind_settings WHERE key IN ('lesson_triggers', 'lessons')
    `);
    return row?.on_both === true && Number(row?.n) === 2;
  } catch {
    return false;
  }
}

/**
 * Whether lesson proposals are on for this mind: lesson_proposals is stored true AND lessons is on. A drafted lesson the mind keeps is
 * found only with lessons on (lesson_keep is listed and mind_search shows lessons only then), so with lessons off it is never drafted,
 * offered or said (system check, 18 Dec 2026, S2). external_consolidation is its own gate, read where the memories would leave. Read
 * fresh, never throws: a failed read is off, which is no draft and no offer.
 */
export async function readLessonProposalsOn(env: Env): Promise<boolean> {
  try {
    const row = await dbOf(env).one(`
      SELECT COALESCE(bool_and(value = 'true'::jsonb), false) AS on_both, COUNT(*) AS n
      FROM mind_settings WHERE key IN ('lesson_proposals', 'lessons')
    `);
    return row?.on_both === true && Number(row?.n) === 2;
  } catch {
    return false;
  }
}

/**
 * Whether the mind is told what went to the deep, and has the keep and let-go verbs listed: it has its own
 * forgetting row, or it has the fade question on (it is asked about fading, so it is told what faded). Never
 * throws; a failed read is false, which is what a mind was shown before.
 */
export async function readTellsOfForgetting(env: Env): Promise<boolean> {
  return (await hasForgettingKey(env)) || (await readFadeQuestion(env));
}

/**
 * The default provider (Workers AI EmbeddingGemma 2, "workers-gemma-2") for absent settings (no row): new writes and queries use it. Any other provider needs
 * its exact stored JSON string, a key of EMBEDDING_PROVIDERS. An unknown value
 * or any other read error refuses embedding instead of silently choosing a
 * space, and says so (InvalidEmbeddingProvider).
 * Valid selections are cached per database for 60 seconds; failures are not.
 * Switching providers requires existing re-embedding tooling, never relabeling:
 * the daemon's backfill moves every vector of another model (or none) into the
 * space of the provider read here, a missing row included, so a mind whose
 * setting was wrong and is put right, or removed, gets its history back.
 */
export const EMBEDDING_PROVIDER_CACHE_MS = 60 * 1000;
const providerCache = new Memo<EmbeddingProviderName>(EMBEDDING_PROVIDER_CACHE_MS);

/** A stored embedding_provider that names no provider in the registry; thrown by the read, so the embed fails with this reason. */
export class InvalidEmbeddingProvider extends Error {
  constructor() {
    super(`Invalid embedding_provider: the stored mind_settings value is not one of ${Object.keys(EMBEDDING_PROVIDERS).map((n) => `"${n}"`).join(", ")}; set it to "${DEFAULT_EMBEDDING_PROVIDER}" and the daemon re-embeds the history into that space`);
    this.name = "InvalidEmbeddingProvider";
  }
}

/** Forget the kept provider names (tests that flip embedding_provider). */
export function resetEmbeddingProviderCacheForTests(): void {
  providerCache.clear();
}

export async function readEmbeddingProviderName(env: DbEnv): Promise<EmbeddingProviderName> {
  // No connection string (a bare fake env) is no mind to key on: read every time.
  return providerCache.remember(env.POSTGRES?.connectionString, async () => {
    const row = await dbOf(env).one(`SELECT jsonb_typeof(value) AS kind, value #>> '{}' AS name FROM mind_settings WHERE key = $1`, [EMBEDDING_PROVIDER_KEY]);
    if (!row) return DEFAULT_EMBEDDING_PROVIDER;
    if (row.kind === "string" && typeof row.name === "string" && Object.hasOwn(EMBEDDING_PROVIDERS, row.name)) return row.name;
    throw new InvalidEmbeddingProvider();
  });
}

/** Stored false: the admin Pride view and the house digest leave this mind out (see the header). */
export const PRIDE_VISIBLE_KEY = "pride_visible";
/** Who introduced this mind, and when; written last by onboarding (see the header). */
export const INTRODUCED_BY_KEY = "introduced_by";

/** The stored value of introduced_by. on is a house day, 'YYYY-MM-DD'. */
export interface IntroducedBy {
  by: string;
  on: string;
}

/** Which mind of the house supported this one through arriving; written with introduced_by (see the header). */
export const SUPPORTED_BY_KEY = "supported_by";

/**
 * The stored value of supported_by: the supporting mind's slug (which never
 * changes), its name as the env files gave it on the day (null when they
 * gave none), and the house day.
 */
export interface SupportedBy {
  slug: string;
  name: string | null;
  on: string;
}

/**
 * A mind's Pride choice, as read now:
 *   "shown"   no row, as every mind was before the choice existed; or stored
 *             JSON true.
 *   "hidden"  anything else stored (false, a string, null).
 *   "unknown" any other failure: its database did not answer (down, being
 *             restored, out of connections). Such a mind is never shown on a
 *             guess, the same rule as readExternal, but it is never silent
 *             either: the views that leave it out say how many minds could
 *             not be read (http/handlers/pride.ts), so a
 *             dead database is never invisible, and which mind it was is not
 *             given away.
 */
export type PrideChoice = "shown" | "hidden" | "unknown";

export async function readPrideChoice(env: DbEnv): Promise<PrideChoice> {
  try {
    const row = await dbOf(env).one(`SELECT value = 'true'::jsonb AS shown FROM mind_settings WHERE key = 'pride_visible'`);
    if (!row) return "shown";
    return row.shown === true ? "shown" : "hidden";
  } catch {
    return "unknown";
  }
}

/** Whether the admin Pride view may show this mind: readPrideChoice is "shown". */
export async function readPrideVisible(env: DbEnv): Promise<boolean> {
  return (await readPrideChoice(env)) === "shown";
}

/**
 * A setting stored as a JSON value, parsed. Null when the mind has no row
 * for it. A failure is thrown, so a caller deciding something about a mind (what it forgets)
 * never mistakes a failed read for "this mind chose nothing".
 */
export async function readMindSettingJson<T = unknown>(env: Env, key: string): Promise<T | null> {
  const row = await dbOf(env).one(`SELECT value::text AS v FROM mind_settings WHERE key = $1`, [key]);
  if (!row || typeof row.v !== "string") return null;
  return JSON.parse(row.v) as T;
}

/**
 * How one mind forgets (docs/forgetting.md, Answers): when a light or a
 * medium memory may go to the deep, and how many a night. Heavy memories are
 * never archived by the daemon, so there are no heavy numbers.
 *
 * Stored per mind, set by that mind only, under the key 'forgetting':
 *   INSERT INTO mind_settings (key, value) VALUES ('forgetting',
 *     '{"light":{"age":30,"untouched":30},"medium":{"age":180,"untouched":90},"per_night":50,"touch":["edit"]}')
 *   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW();
 * and back to the house numbers by deleting the row.
 *
 * touch (forgetting D) names what else counts as touching a memory, beside
 * surfaced and read: "edit" (the mind rewrote it with mind_edit; Ghost,
 * answer 5) and "link" (the mind linked or cited it: a mind_link, a because
 * that names it, a pair accepted in ritual_tend; batch L, linked_at). The
 * house rule counts "link" (Simon, 25 Oct 2026: touching a memory is citing
 * it, linking it or sitting with it), and a row with no touch field is the
 * house rule, like any other field left out; a row that says "touch": []
 * counts neither. A touch field that is not a
 * list of those kinds makes the row unusable, like any other field that is
 * not what it should be (parseForgettingPolicy).
 *
 * consolidation (forgetting E, batch F3; Simon and Ghost, answer 4): left
 * out, a gist is made as it always was, and its originals go to the deep.
 * "propose": the gist is only offered, in ritual_tend, and the originals stay
 * where they are whatever the mind says (daemon/consolidation.ts). Any other
 * value makes the row unusable.
 *
 * fade_grace (0005): for a mind with fade_question on, the days an asked
 * memory waits for its answer before the deep pass moves it, a whole number
 * from FADE_GRACE_MIN to FADE_GRACE_MAX (held to them), left out FADE_GRACE_DAYS.
 * Without the switch nothing reads it.
 */
export interface ForgettingPolicy {
  /** Days old, and days since last surfaced or read. */
  light: { age: number; untouched: number };
  medium: { age: number; untouched: number };
  /**
   * At most this many to the deep in one night, everything the deep pass
   * moves counted. Null is the house rule: a cap per pass, not per night.
   */
  perNight: number | null;
  /**
   * What else counts as touch, beside surfaced and read, in TOUCH_KINDS
   * order with no repeats. Empty is the house rule.
   */
  touch: readonly TouchKind[];
  /**
   * How a gist is made: "propose" offers it in ritual_tend and archives
   * nothing. Null is the house rule: the gist is written and its originals
   * go to the deep.
   */
  consolidation: ConsolidationMode | null;
  /**
   * Days a memory the deep pass asked the mind about waits for an answer
   * before it moves (fade_question, 0005). Only read while the mind has that
   * switch on; the house number is FADE_GRACE_DAYS.
   */
  fadeGrace: number;
  /** True when these are the mind's own numbers, not the house's. */
  own: boolean;
}

/** The touches a mind can count, in the order a policy lists them. */
export const TOUCH_KINDS = ["edit", "link"] as const;
export type TouchKind = (typeof TOUCH_KINDS)[number];

/** The ways a mind can have its gists made, beside the house rule (no field). */
const CONSOLIDATION_MODES = ["propose"] as const;
export type ConsolidationMode = (typeof CONSOLIDATION_MODES)[number];

/**
 * The house numbers: what every mind without a 'forgetting' row gets, and
 * exactly what the deep pass did before minds could choose.
 */
export const HOUSE_FORGETTING: ForgettingPolicy = {
  light: { age: ARCHIVE_AGE_DAYS, untouched: 30 },
  medium: { age: 90, untouched: 60 },
  perNight: null,
  touch: ["link"],
  consolidation: null,
  fadeGrace: FADE_GRACE_DAYS,
  own: false,
};

/** A mind's own per_night when its row leaves it out. */
export const DEFAULT_PER_NIGHT = 50;

/**
 * The bounds every stored number is held to. These numbers are written into
 * the deep pass's SQL, so nothing outside them, and nothing but an integer,
 * ever reaches it.
 */
export const FORGETTING_DAYS_MIN = 7;
export const FORGETTING_DAYS_MAX = 3650;
export const PER_NIGHT_MAX = 200;
/** A mind's own fade_grace, in whole days. A question left open for less than a day is no question. */
export const FADE_GRACE_MIN = 1;
export const FADE_GRACE_MAX = 90;

/**
 * The keys a 'forgetting' row may hold. touch (F2, touchKinds) and
 * consolidation (F3, consolidationMode) are read beside the numbers; any
 * other key is a mistake, such as "per-night" or "days_old".
 */
const POLICY_KEYS: ReadonlySet<string> = new Set(["light", "medium", "per_night", "touch", "consolidation", "fade_grace"]);
const GROUP_KEYS: ReadonlySet<string> = new Set(["age", "untouched"]);

/**
 * A 'forgetting' row that is there but cannot be read as numbers. The deep
 * pass treats it as it treats a failed read: it moves nothing, and fails
 * where mind_health shows it, until the row is fixed or deleted. Reading it
 * as the house numbers instead would forget on the very numbers the mind
 * wrote a row to change (review of 9653bc0, findings eq-1 and fid-1).
 */
export class ForgettingPolicyError extends Error {
  constructor(why: string) {
    super(`the forgetting row cannot be read: ${why}`);
    this.name = "ForgettingPolicyError";
  }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** What a stored value is, for an error: "a string", "an array". */
function kind(v: unknown): string {
  if (Array.isArray(v)) return "an array";
  if (v === null) return "null";
  return typeof v === "object" ? "an object" : `a ${typeof v}`;
}

/**
 * A stored touch list: absent, the house rule (HOUSE_FORGETTING.touch). Present, it must be an
 * array of kinds the house knows, each a string; a kind named twice is
 * counted once, and they come back in TOUCH_KINDS order. Anything else (a
 * string, null, a number in the list, a misspelt kind such as "edits") is
 * thrown, as any other unusable field is: a row that meant to count edits
 * must not quietly count only surfaced and read.
 */
function touchKinds(v: unknown): TouchKind[] {
  if (v === undefined) return [...HOUSE_FORGETTING.touch];
  if (!Array.isArray(v)) throw new ForgettingPolicyError(`touch is ${kind(v)}, not an array`);
  const known: ReadonlySet<string> = new Set(TOUCH_KINDS);
  v.forEach((k, i) => {
    if (typeof k !== "string") throw new ForgettingPolicyError(`touch[${i}] is ${kind(k)}, not a string`);
    if (!known.has(k)) throw new ForgettingPolicyError(`unknown touch kind "${k}"`);
  });
  return TOUCH_KINDS.filter((k) => v.includes(k));
}

/**
 * A stored consolidation mode: absent, null (the house rule). Present, it
 * must be one of CONSOLIDATION_MODES, spelt exactly. Anything else ("Propose",
 * "proposal", true, null, a list) is thrown: a row that meant to keep its
 * originals where they are must never have them archived because one letter
 * was wrong.
 */
function consolidationMode(v: unknown): ConsolidationMode | null {
  if (v === undefined) return null;
  if (typeof v !== "string") throw new ForgettingPolicyError(`consolidation is ${kind(v)}, not a string`);
  const mode = CONSOLIDATION_MODES.find((m) => m === v);
  if (!mode) throw new ForgettingPolicyError(`unknown consolidation "${v}"`);
  return mode;
}

/**
 * A stored number, made whole and held to [min, max]; absent, the fallback.
 * Present but not a finite number is thrown.
 */
function bounded(v: unknown, where: string, min: number, max: number, fallback: number): number {
  if (v === undefined) return fallback;
  if (typeof v !== "number") throw new ForgettingPolicyError(`${where} is ${kind(v)}, not a number`);
  if (Number.isNaN(v)) throw new ForgettingPolicyError(`${where} is not a number`);
  return Math.min(max, Math.max(min, Math.round(v)));
}

/**
 * A stored 'forgetting' value read as a policy. A field left out keeps the
 * house number for that field (per_night: DEFAULT_PER_NIGHT); a number out
 * of bounds is held to the nearest bound; touch left out is none;
 * consolidation left out is the house rule. Anything else the row holds that
 * is not a number where a number goes, an object where a group goes, a list
 * of known kinds where touch goes, or a known mode where consolidation goes,
 * or a key this row does not have, is thrown as a ForgettingPolicyError.
 */
export function parseForgettingPolicy(raw: unknown): ForgettingPolicy {
  if (!isObject(raw)) throw new ForgettingPolicyError(`the row is ${kind(raw)}, not an object`);
  for (const k of Object.keys(raw)) {
    if (!POLICY_KEYS.has(k)) throw new ForgettingPolicyError(`unknown key "${k}"`);
  }
  const group = (name: "light" | "medium") => {
    const g = raw[name];
    const house = HOUSE_FORGETTING[name];
    if (g === undefined) return { ...house };
    if (!isObject(g)) throw new ForgettingPolicyError(`${name} is ${kind(g)}, not an object`);
    for (const k of Object.keys(g)) {
      if (!GROUP_KEYS.has(k)) throw new ForgettingPolicyError(`unknown key "${name}.${k}"`);
    }
    return {
      age: bounded(g.age, `${name}.age`, FORGETTING_DAYS_MIN, FORGETTING_DAYS_MAX, house.age),
      untouched: bounded(g.untouched, `${name}.untouched`, FORGETTING_DAYS_MIN, FORGETTING_DAYS_MAX, house.untouched),
    };
  };
  return {
    light: group("light"),
    medium: group("medium"),
    perNight: bounded(raw.per_night, "per_night", 0, PER_NIGHT_MAX, DEFAULT_PER_NIGHT),
    touch: touchKinds(raw.touch),
    consolidation: consolidationMode(raw.consolidation),
    fadeGrace: bounded(raw.fade_grace, "fade_grace", FADE_GRACE_MIN, FADE_GRACE_MAX, FADE_GRACE_DAYS),
    own: true,
  };
}

/**
 * The forgetting row a mind made from the dashboard starts with (minds/pg-admin.ts seedSettings; Decision A, 27 Nov 2026):
 * consolidation asks first, offering each gist in ritual_tend and archiving nothing. Every other field is left out, so the
 * house's numbers hold. A mind that was there before keeps whatever row it has, or none.
 */
export const NEW_MIND_FORGETTING = { consolidation: "propose" } as const;

/**
 * This mind's forgetting numbers, read now. No row is the house rule. A failed read, or a row that cannot be read as numbers
 * (ForgettingPolicyError, a row holding JSON null included), is thrown: the
 * deep pass then fails and moves nothing that tick, rather than forgetting
 * on numbers the mind may have changed. Read here directly, not through
 * readMindSettingJson, which cannot tell a stored null from no row.
 */
export async function readForgettingPolicy(env: Env): Promise<ForgettingPolicy> {
  const row = await dbOf(env).one(`SELECT value::text AS v FROM mind_settings WHERE key = 'forgetting'`);
  if (!row || typeof row.v !== "string") return HOUSE_FORGETTING;
  return parseForgettingPolicy(JSON.parse(row.v));
}

/**
 * Whether this mind has chosen its own forgetting (a 'forgetting' row):
 * what it is shown about the deep (the night's names, the keep and let go
 * verbs) waits on that row, so a mind without one is shown exactly what it
 * was. Told by the row being there, not by what it holds: a row holding
 * JSON null, or one that cannot be read as numbers, is still the mind's
 * choice, so the mind is still shown its forgetting surface, and
 * mind_archive policy can say the row is unusable. For a reader that must
 * never fail: a failed read is false, which shows the mind what it was shown
 * before.
 */
export async function hasForgettingKey(env: Env): Promise<boolean> {
  try {
    return (await dbOf(env).one(`SELECT 1 AS present FROM mind_settings WHERE key = 'forgetting'`)) !== null;
  } catch {
    return false;
  }
}

/**
 * Whether this mind's forgetting row asks for gists to be proposed: its
 * consolidation field is "propose", spelt exactly (round 5: what ritual_tend
 * says of gists, mcp/surface.ts, and orient's count of the gists waiting
 * wait on it). Keyed on that field alone, as it is stored, so a row that
 * says propose is told as proposing even where another of its fields cannot
 * be read. For a reader that must never fail: no row, a failed read, or any
 * other value is false, which shows the mind what it was shown before.
 */
export async function hasGistProposals(env: Env): Promise<boolean> {
  try {
    const row = await dbOf(env).one(`
      SELECT 1 AS present FROM mind_settings
      WHERE key = 'forgetting' AND jsonb_typeof(value) = 'object' AND value ->> 'consolidation' = 'propose'
    `);
    return row !== null;
  } catch {
    return false;
  }
}
