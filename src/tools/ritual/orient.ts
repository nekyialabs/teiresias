/**
 * handleMindOrient — the first wake call.
 * Returns time, weather, identity, recent journal, relational state, subconscious state,
 * dreams, and surfaced orphans. Includes pickOrphansForOrient (orient-private helper).
 *
 * Every read and every side effect of a landing (the self-read, the landing
 * row, startles marked seen, surfacing) happens once, in gatherOrient;
 * gatherOrientReads adds what the text is drawn from (orient-reads.ts), and
 * renderOrient draws it.
 *
 * Mood as a word cloud (daemon/mood-cloud.ts) behind mind_settings.mood_cloud,
 * default false: on, the mood line is the cloud of the mind's own feeling
 * words, read at landing; off, the daemon's reading.
 *
 * Grown organs (phase 3 step 11, 0034): every organ the mind has grown is
 * shown, "Grew: <organ> (<date>)", for as long as it lives and for 30 days
 * after it is retired. Simon: "no person-approval gate, but Mary sees every
 * growth in orient". A mind that has grown nothing sees no line.
 *
 * Dormancy (review 2026-09-29 item 9, mind_settings.dormancy, on): the first
 * landing after 7+ days without tool use says so in one line
 * (daemon/dormancy.ts readAwayLine; wording Simon's, accepted 11 Oct 2026). Every other
 * landing, and every mind with the switch off, sees no line.
 *
 * Review item 13 and p4-nightlog (0037): "Since you last landed" adds the
 * mind's own writes no group shows (counts), the risers no landing has shown
 * yet (shown once; shown is when they count as surfaced, so the tick's
 * snapshot block is left out), and what the night did.
 *
 * Phase 3 close-out: "How you're feeling" has one line per entity
 * (orient-reads.ts readBonds), and Rising is a weighted draw of at most one
 * memory per entity (readRisingCandidates).
 *
 * Being told (forgetting C, 0040): for a mind with its own forgetting row,
 * "Since you last landed" has one line naming what went to the deep (since
 * then), and a second line for what consolidation sent there by day, never
 * told as last night (night-log.ts, deepLine). Round 5: a move to the deep
 * by hand since the last landing (the HTTP door or a host script, rule
 * by_hand) is told on a line of its own after them, by actor kind, "moved
 * by hand (http): N" (night-log.ts, readByHandMoves). A mind without the
 * row sees none of it. And for a mind whose row has gists proposed, orient
 * says after them how many gists wait in ritual_tend, when any do
 * (memory/consolidations.ts GISTS_WAITING).
 *
 * Dream recurrence (forgetting H, 0044): the recurrence line after last
 * night's dream says how many nights back the dream it returned to was
 * (Simon, 5 Oct: "returns to a dream from N nights ago", no overlap maths;
 * memory/dreams.ts recurrenceCountedBy, daemon/dream-processing.ts
 * readReturnedTo).
 *
 * Reasons never lost (phase 7 n2, mind_settings.reasons_kept, off): after
 * Conditions, orient names the predictions now due, each once
 * (orient-reasons.ts). Without the flag nothing is read or stamped.
 *
 * The landing question (phase 7 n5, mind_settings.landing_question, off):
 * after N2's blocks, at most one question a day about the mind's own record,
 * asked at the first landing of its day (memory/landing-question.ts).
 * Without the flag nothing past the flag is read and nothing is written.
 *
 * Ageing (phase 7 n6, memory/ageing.ts), for an armed mind only: Rising
 * puts a belief the mind overturned behind the rest (Rising has two places,
 * so no lesson takes one by weight), and what rose is kept as offered
 * unprompted; a riser from the deep it overturned is shown after the
 * others, and the risers shown are kept as offered too; after the landing
 * question, the first landing after the mind armed says so once, with how
 * to stop it, and the first landing after the daemon counted a week says
 * where it stands (what that line names is kept as offered). Whatever else
 * the text shown names by id of a memory ageing can weigh (the journal
 * carried, the reflection line, the patterns under What's moving beneath,
 * last night's dream, the rows Since you last landed lists) is kept as
 * offered too, pool shown, for the echo rule alone (shownAtLanding). A mind
 * not armed reads its choice (and the armed row) and nothing more.
 */

import type { Env, MCPToolDefinition } from "../../types";
import { getCurrentWeather, tempSuffix, weatherUnits } from "../../shared/weather-api";
import { formatDay, getTimeOfDayContext, getRelativeTime, lastNightFloor, mindTimeZone, type TimeContext } from "../../shared/time";
import { getSubconsciousState, updateSurfaceTracking } from "../../daemon/state";
import type { DrivesGauge } from "../../daemon/drives";
import { ENV_STALE_MINUTES, MOOD_STALE_HOURS, RISING_CANDIDATES } from "../../shared/constants";
import { compareSelfRead, recordSelfRead, SELF_READ_MAX } from "../../memory/self-read";
import { loadMindLexicon, type Lexicon } from "../../daemon/affect";
import { landingModel, recordLanding } from "../../memory/landings";
import { readMindFlag } from "../../shared/mind-settings";
import { linkCounts, ORPHAN_KINDS, UNWOVEN_KINDS, type LinkCount } from "../../memory/unlinked";
import { otherModelsSince, type OtherModels } from "../../memory/written-model";
import { callStamp } from "../../shared/call-stamp";
import { readExternal } from "../../shared/leaves";
import { countWaitingMemories } from "../../shared/unembedded";
import { readMoodCloud, renderMoodCloud, type MoodCloud } from "../../daemon/mood-cloud";
import { moodWord } from "../../daemon/mood";
import { readGrowths, type Growth } from "../../memory/organs";
import { readAwayLine } from "../../daemon/dormancy";
import { markRisenShown, type UnshownRiser } from "../../daemon/risen";
import { recurrenceCountedBy } from "../../memory/dreams";
import { readGistsWaiting } from "../../memory/consolidations";
import { markNoticesShown, readPendingNotices, renderHouseNotices, type HouseNotice } from "../../memory/house-notices";
import { fragmentKey, readReturnedTo, type ReturnedTo } from "../../daemon/dream-processing";
import { readOrientReasons, renderOrientReasons, type OrientReasons } from "./orient-reasons";
import { askLandingQuestion, renderLandingQuestion, type LandingQuestion } from "../../memory/landing-question";
import {
  ageingAtLanding, ageingKey, logOffers, quietLast, readAgeingLens, renderAgeing,
  type AgeingAtLanding, type AgeingLens,
} from "../../memory/ageing";
import {
  carryEpisodeLine, carryText, landingHeader, olderBondsLine, previousLanding, readBonds, readDreamProvenance,
  readFeelingMarks, readLandingIndex, readLastEpisode, readRisingCandidates, CarriedEpisode, readRisingMarks, readSinceLanding,
  renderSinceLanding, risingSourcesFor, risingWhen, splitBonds, Bond, PreviousLanding, RisingItem, RisingMark,
  SinceLanding, ThisLanding,
} from "./orient-reads";
import { feelingOwnership, FeelingMark } from "../../memory/feeling-marks";
import {
  ORIENT_NOT_DRAWN, ORIENT_GROWTH_ENTRIES, ORIENT_GROWTH_RETIRED, ORIENT_GROWTH_LINE, ORIENT_SELF_READ,
  ORIENT_CONDITIONS, ORIENT_NOTES_HEADING, ORIENT_NOTE, ORIENT_CARRYING_HEADING, ORIENT_REFLECTION_LINE,
  ORIENT_FEELING_HEADING, ORIENT_TOWARD_OWNED, ORIENT_LOGGED, ORIENT_TOWARD_LOGGED, ORIENT_NO_RELATIONAL,
  ORIENT_MOOD_AS_OF, ORIENT_MOOD_LABEL, ORIENT_MOOD_LINE, ORIENT_MOOD_LINE_BARE, ORIENT_MOOD_TOO_FEW, ORIENT_MOOD_STALE,
  ORIENT_FRONT_HEAVY, ORIENT_FRONT_BRIGHT, ORIENT_FRONT_LEFT_OUT, ORIENT_MOOD_UNAVAILABLE_LINE, ORIENT_DRIVES_NOTE, ORIENT_DRIVES_HEADING,
  ORIENT_WANT_NEWEST, ORIENT_OPEN_WANTS, ORIENT_HOUSE_DARK_PULSE, ORIENT_HOUSE_DARK_BASELINE, ORIENT_HOUSE_FADING,
  ORIENT_SAFEWORD_HEAD, ORIENT_SAFEWORD_ROW, ORIENT_SAFEWORD_TAIL, ORIENT_STARTLE_HEADING, ORIENT_STARTLE_ROW,
  ORIENT_STARTLE_TAIL, ORIENT_BENEATH_HEADING, ORIENT_PATTERNS, ORIENT_PATTERN_ROW, ORIENT_PENDING, ORIENT_ORPHANS,
  ORIENT_RISEN_BENEATH_HEADING, ORIENT_RISEN_BENEATH_TAIL, ORIENT_RISEN_ROW, ORIENT_DEEP_COUNT, ORIENT_DREAM_HEADING, ORIENT_DREAM_RECURS,
  ORIENT_EMBEDDING_OFF_WAITING, ORIENT_OTHER_MODEL, ORIENT_RISING_HEADING, ORIENT_TOLD_BY, ORIENT_TOLD, ORIENT_RISING_TAG, ORIENT_RISING_ROW, ORIENT_LAND_HERE,
  RITUAL_ORIENT_DESCRIPTION, RITUAL_ORIENT_PARAMS, ORIENT_BENEATH_FROM, ORIENT_BENEATH_FROM_LINKS, ORIENT_ON_NO_THING, ORIENT_UNWOVEN,
} from "../../voice/orient";
import { GISTS_WAITING } from "../../voice/tend";
import type { IndexShown } from "../../shared/cue-index";
import { readLabel } from "../../voice/common";
import { updateLandingBlock, updatedLandingBlock } from "../../voice/updates";
import { envMindSlug } from "../../house/house";
import { dbOf } from "../../db";
import { SectionTrace, type LandingSection, type NotShown } from "./sections";
import { recordLandingLog } from "../../memory/landing-log";
import { callClient } from "../../shared/call-client";
import { errClass } from "../../shared/err-class";
import { SINCE_CAP } from "./orient-reads";

function asDate(ts: unknown): Date | null {
  if (ts === null || ts === undefined || ts === "") return null;
  const d = ts instanceof Date ? ts : new Date(String(ts));
  return Number.isFinite(d.getTime()) ? d : null;
}

// Pick 1-2 orphan observations for orient to surface — keeps the surfacing loop alive.
// Without this, mind_surface is the only entry point and nothing autonomously calls it,
// so surface_count freezes and the daemon's novelty recalc never has anything to decay.
// The caller marks what it shows as surfaced (updateSurfaceTracking).
// The draw is weighted, at most one memory per entity, and more than it
// shows: a painful memory is passed over (risingSourcesFor), and the next in
// the draw rises in its place.
// Ageing (n6): with a lens (an armed mind), a belief the mind overturned is
// drawn behind the rest, and rises only when nothing else fills the place.
async function pickOrphansForOrient(
  env: Env,
  count: number = 2,
  lens: AgeingLens | null = null,
): Promise<RisingItem[]> {
  const risingKey = (r: { id: number }) => ageingKey("observations", r.id);
  try {
    const candidates = await readRisingCandidates(env, Math.max(count, RISING_CANDIDATES));
    if (!lens) return await risingSourcesFor(env, candidates, count);
    return await risingSourcesFor(env, quietLast(candidates, risingKey, lens), count,
      (id) => lens.quiet.has(ageingKey("observations", id)));
  } catch {
    return [];
  }
}

type Rows = Array<Record<string, unknown>>;
type Row = Record<string, unknown> | null;

/** Everything one landing reads, and what its side effects returned. */
interface OrientData {
  selfRead: string | null;
  timeCtx: TimeContext;
  /** The mind's zone: the days "yesterday" and "3 days ago" count in. */
  tz: string;
  identity: Rows;
  context: Rows;
  recentJournal: Row;
  lastReflection: Row;
  weather: Awaited<ReturnType<typeof getCurrentWeather>>;
  notesFromMary: Rows;
  subconscious: any;
  archiveCount: Row;
  lastDream: Row;
  rising: RisingItem[];
  selfReadLexicon: Lexicon | undefined;
  /** The newest open quiet want, when the gauge says one is open. */
  newestWant: Row;
  /** Safeword damps in the last 24h, when a gauge without a note is shown. */
  damps: Rows | null;
  /** Unacknowledged startles, now marked seen. */
  startles: Rows | null;
  landing: ThisLanding;
  /** The mood cloud read at this landing; null without the affect stream. */
  cloud: MoodCloud | null;
  /** mind_settings.mood_cloud: the mind is shown the cloud. */
  cloudOn: boolean;
  /** Grown organs, live or retired in the last 30 days (0034); none without it. */
  growths: Growth[];
  /** The first landing after a dormant spell: one line saying so (daemon/dormancy.ts); else null. */
  away: string | null;
  /** Gists waiting in ritual_tend, for a mind with gists proposed; else 0 (round 5). */
  gistsWaiting: number;
  /** The dream last night's recurrence returned to, found again; null when not found or not asked. */
  returnsTo: ReturnedTo | null;
  /** n2: due claims (stamped shown) and the ledger since the last landing; null without reasons_kept. */
  reasons: OrientReasons | null;
  /** n5: today's question, asked at this landing; null without landing_question, or once one was asked today. */
  question: LandingQuestion | null;
  /** n6: what ageing does for this mind, read once at this landing; null when it is not armed. */
  lens: AgeingLens | null;
  /** n6: told once when armed, and the week counted; null with nothing to say. */
  ageing: AgeingAtLanding | null;
  /** What the house changed in this mind's settings since it last landed (0002); marked shown when the landing is. */
  notices: HouseNotice[];
  /** How many memories wait for a vector while external_embedding is off; 0 when it is on, or nothing waits (a mind that chose off already knows). */
  embeddingOffWaiting: number;
  /** Links round 1: how many live rows of each kind are on no thing, and woven to no other memory (memory/unlinked.ts); null without the links switch, or when they could not be read. */
  unlinked: LinkCount[] | null;
  /** model_stamp: lines written since the last landing under a model other than the one this orient names; null when none, when the switch is off, or when this orient names no model. */
  otherModel: OtherModels | null;
  /** An update the house knows is waiting and the person has not skipped: told at every landing until it is taken or skipped. Null when none (src/updates/). */
  update: { version: string; from: string; kind: string; notes: string[] } | null;
  /** The house was updated since this mind last landed: told once (src/updates/). Null when not, or when told already. */
  updated: { version: string; from: string; notes: string[] } | null;
}

/** The reads the text is drawn from, beyond OrientData. */
interface OrientReads {
  since: SinceLanding;
  /** The latest feeling toward each person, one per entity (readBonds), in place of relationalStates. */
  bonds: Array<Record<string, unknown>>;
  /** How each of those bonds is known. */
  feelingMarks: Map<number, FeelingMark>;
  risingMarks: Map<number, RisingMark>;
  dreamProvenance: string;
  /** The mind's newest own episode, for "What you're carrying" when newer than its last journal. */
  lastEpisode: CarriedEpisode | null;
  /** What rises: the landing's own pick (a gist's sources rising in its place). */
  rising: RisingItem[];
  /** The cue's index, "What you keep" (cue_index on, and made at least one night); null otherwise. */
  index: IndexShown | null;
}

async function gatherOrient(env: Env, params: Record<string, unknown>, weatherOf: (env: Env) => ReturnType<typeof getCurrentWeather> = getCurrentWeather): Promise<OrientData> {
  const selfRead =
    typeof params.self_read === "string" && params.self_read.trim()
      ? params.self_read.trim().slice(0, SELF_READ_MAX)
      : null;
  const tz = mindTimeZone(env);
  const timeCtx = getTimeOfDayContext(tz);
  // Ageing (n6): read once, before Rising is drawn; null for a mind not
  // armed, which then draws as it always did. Never costs the landing.
  const lens = await readAgeingLens(env);
  const cloudOnAtLanding = readMindFlag(env, "mood_cloud");

  // Run all independent fetches in parallel — orient was sequential and brittle
  const [
    identity,
    context,
    recentJournal,
    lastReflection,
    weather,
    notesFromMary,
    subconscious,
    archiveCount,
    [lastDream, returnsTo],
    rising,
    previous,
    cloud,
    cloudOn,
    growths,
    gistsWaiting,
  ] = await Promise.all([
    dbOf(env).many(`SELECT section, content FROM identity
       WHERE (section LIKE 'core.%' OR section LIKE 'relationships.%')
         AND archived_at IS NULL
       ORDER BY weight DESC LIMIT 5`),
    dbOf(env).many(`SELECT scope, content FROM context_entries
       WHERE scope LIKE 'state_%' OR scope = 'coming_up'
       ORDER BY updated_at DESC LIMIT 5`),
    // The mind's own last journal. Daemon reflections are excluded: they are a
    // reading written about the mind, and were shown here as if it wrote them.
    dbOf(env).one(`SELECT id, entry_date, content, created_at FROM journals
       WHERE journal_type IS DISTINCT FROM 'reflection'
       ORDER BY created_at DESC LIMIT 1`),
    dbOf(env).one(`SELECT id, content, created_at FROM journals
       WHERE journal_type = 'reflection' AND created_at > NOW() - INTERVAL '48 hours'
       ORDER BY created_at DESC LIMIT 1`),
    weatherOf(env),
    dbOf(env).many(`SELECT content, updated_at FROM context_entries
       WHERE scope IN ('for_simon', 'for_you')
       ORDER BY updated_at DESC LIMIT 5`),
    getSubconsciousState(env),
    dbOf(env).one(`SELECT COUNT(*) as count FROM observations WHERE archived_at IS NOT NULL`),
    readLastDream(env, tz),
    pickOrphansForOrient(env, 2, lens),
    // Read before this landing is recorded: "since you last landed".
    previousLanding(env),
    // The cloud is read only for a mind that has it on.
    cloudOnAtLanding.then((on) => on ? readMoodCloud(env).catch((e) => {
      console.error(`orient mood cloud not read: ${e instanceof Error ? e.message : e}`);
      return null;
    }) : null),
    cloudOnAtLanding,
    readGrowths(env).catch((e) => {
      console.error(`orient growths not read: ${e instanceof Error ? e.message : e}`);
      return [] as Growth[];
    }),
    // Round 5: only a mind with gists proposed reads anything more here.
    readGistsWaiting(env),
  ]);

  // The mind's own read is scored with the mind's own words too (read once,
  // used for store + compare). It is stored when the landing is (landOrient).
  const selfReadLexicon: Lexicon | undefined = selfRead ? await loadMindLexicon(env) : undefined;

  // The first landing after a dormant spell says so (review item 9). Read
  // before this landing is recorded; never costs the landing.
  const away = await readAwayLine(env, previous?.landedAt ?? null).catch((e) => {
    console.error(`orient away line not read: ${e instanceof Error ? e.message : e}`);
    return null;
  });

  // n2 (reasons_kept, off): the claims now due, read here and stamped shown
  // when the landing is (landOrient). Never costs the landing.
  const reasons = await readOrientReasons(env, { peek: true }).catch((e) => {
    console.error(`orient reasons not read: ${e instanceof Error ? e.message : e}`);
    return null;
  });

  // Every orient is a landing, with the model the mind names if it names one.
  const model = landingModel(params.model);

  const gauge = (subconscious as any)?.living_surface?.drives as DrivesGauge | undefined;

  // Open quiet wants — appetite stays visible until it's met. Count comes
  // from the gauge (tick-time truth); newest body is a direct read since
  // the blob doesn't carry text.
  let newestWant: Row = null;
  try {
    if (!gauge?.note && gauge && Array.isArray(gauge.drives) && gauge.drives.length > 0
        && typeof gauge.open_wants === "number" && gauge.open_wants > 0) {
      newestWant = await dbOf(env).one(`
        SELECT body FROM inner_entries
        WHERE kind = 'quiet_want' AND satisfied_at IS NULL
        ORDER BY created_at DESC, id DESC
        LIMIT 1
      `);
    }
  } catch (e) {
    console.error(`orient drives: newest quiet-want read failed: ${e instanceof Error ? e.message : e}`);
  }

  // Safeword damps are startle-class: waking up with a floored drive and
  // no explanation is exactly the dishonesty the layer was built against.
  // Loud for 24h (safewords are rare; a repeat mention across a day's
  // wakes errs on the honest side). No ack column — deliberately simple.
  let damps: Rows | null = null;
  if (gauge && !gauge.note) {
    try {
      damps = await dbOf(env).many(`
        SELECT perception, drive_deltas, created_at
        FROM drive_events
        WHERE perception LIKE 'safeword:%'
          AND created_at > NOW() - INTERVAL '24 hours'
        ORDER BY created_at DESC
        LIMIT 3
      `);
    } catch (e) {
      console.error(`orient safeword check failed: ${e instanceof Error ? e.message : e}`);
    }
  }

  // Startles — the fast-path amygdala (2026-07-02). Heavy-negative
  // observations that landed since the last wake, surfaced once, loudly,
  // then marked seen (when the landing is). The slow daemon can be 30
  // minutes behind; this can't.
  let startles: Rows | null = null;
  try {
    startles = await dbOf(env).many(`
      SELECT id, content, valence, arousal
      FROM startles
      WHERE acknowledged_at IS NULL
        AND created_at > NOW() - INTERVAL '48 hours'
      ORDER BY created_at DESC
      LIMIT 3
    `);
  } catch {
    /* a failed read is no startles; the landing goes on */
  }

  return {
    selfRead, timeCtx, tz, identity, context, recentJournal, lastReflection, weather,
    notesFromMary, subconscious, archiveCount, lastDream, rising, selfReadLexicon,
    newestWant, damps, startles,
    landing: { id: null, at: new Date(), model, previous },
    cloud,
    cloudOn,
    growths,
    away,
    gistsWaiting,
    returnsTo,
    reasons,
    question: null,
    lens,
    ageing: null,
    notices: await readPendingNotices(env),
    embeddingOffWaiting: await embeddingOffWaiting(env),
    unlinked: await unlinkedAtLanding(env),
    otherModel: await otherModelWrote(env, model, previous?.landedAt ?? null),
    update: waitingUpdate(env),
    updated: updatedNews(env),
  };
}

/**
 * Links round 1: how many live rows of each kind are on no thing, and how many are woven to no other memory, for a mind with the links
 * switch (null without it, and null when they cannot be read: a guess would not help, and the landing goes on). The same counts
 * graph_look walk (orphans, unwoven) and mind_health give (memory/unlinked.ts).
 */
async function unlinkedAtLanding(env: Env): Promise<LinkCount[] | null> {
  try {
    if (!(await readMindFlag(env, "links"))) return null;
    return await linkCounts(dbOf(env));
  } catch (e) {
    console.error(`orient unlinked line not read: ${e instanceof Error ? e.message : e}`);
    return null;
  }
}

/**
 * With external_embedding off, how many memories have no vector (0 when it is on, or when nothing is waiting).
 * The older server read a missing row as ON and Teiresias reads it as OFF, so a mind moved across with no row
 * stops embedding without a sound; this is what lets it hear of that. Never costs the landing.
 */
async function embeddingOffWaiting(env: Env): Promise<number> {
  try {
    if (await readExternal(env, "external_embedding")) return 0;
    // Memories: what the mind wrote and would search for (an entity's own vector is not one; health counts it apart).
    return await countWaitingMemories(env);
  } catch (e) {
    console.error(`orient embedding line not read: ${e instanceof Error ? e.message : e}`);
    return 0;
  }
}

/**
 * model_stamp: the lines written since the last landing under a model other than the one this orient names. Null
 * (and no read of the tables) without the switch, without a first landing to count from, and when this orient names
 * no model: with none named there is nothing for the others to differ from, and the model is never guessed.
 * Never costs the landing.
 */
async function otherModelWrote(env: Env, current: string | null, since: Date | null): Promise<OtherModels | null> {
  if (!current || !since) return null;
  try {
    if (!(await readMindFlag(env, "model_stamp"))) return null;
    return await otherModelsSince(env, since, current);
  } catch (e) {
    console.error(`orient other-model line not read: ${e instanceof Error ? e.message : e}`);
    return null;
  }
}

/** The update the house took lately, if this mind has not been told of it. Never costs the landing. */
function updatedNews(env: Env): OrientData["updated"] {
  try {
    return env.UPDATE_NOTICE?.updatedForLanding(envMindSlug(env)) ?? null;
  } catch (e) {
    console.error(`[updates] not read for the landing (${e instanceof Error ? e.name : "error"})`);
    return null;
  }
}

/** What the house has to say about a waiting update, or null. Reads the house's own small file; never costs the landing. */
function waitingUpdate(env: Env): OrientData["update"] {
  try {
    const waiting = env.UPDATE_NOTICE?.waitingForLanding();
    return waiting ? { version: waiting.version, from: waiting.from, kind: waiting.kind, notes: waiting.notes } : null;
  } catch (e) {
    console.error(`[updates] not read for the landing (${e instanceof Error ? e.name : "error"})`);
    return null;
  }
}

/**
 * Everything a landing writes, once the text has been drawn without error:
 * the self-read, the claims stamped shown, the landing row, today's question,
 * the ageing lines, the told-once claim, the startles seen, what rose marked
 * surfaced. gatherOrient only reads, so a landing whose text cannot be drawn
 * writes none of it and the next landing finds the state as it was. Each
 * write is best effort and never stops the landing. Returns `d` with the
 * landing's own parts filled in.
 */
async function landOrient(env: Env, d: OrientData): Promise<OrientData> {
  // The mind's own read, stored before anything is shown to it.
  let selfReadId: number | null = null;
  if (d.selfRead) {
    const m = d.subconscious?.mood as any;
    selfReadId = await recordSelfRead(env, d.selfRead, m ? { ...m, as_of: d.subconscious?.as_of ?? null } : null, d.selfReadLexicon);
  }

  // n2 (reasons_kept, off): the claims now due, stamped shown here, once.
  const reasons = d.reasons ? await readOrientReasons(env).catch((e) => {
    console.error(`orient reasons not stamped: ${e instanceof Error ? e.message : e}`);
    return d.reasons;
  }) : null;

  // With model_stamp on, the landing keeps the MCP session (shared/call-stamp.ts); without, no stamp and no session.
  const landingId = await recordLanding(env, { model: d.landing.model, surface: "mcp", selfReadId, session: callStamp()?.session ?? null });

  // n5 (landing_question, off): today's one question, asked at this landing
  // when none was asked today yet. Never costs the landing.
  const question = await askLandingQuestion(env, { landingId });

  // Ageing (n6): told once when armed, and the week the daemon counted, for
  // an armed mind only. Never costs the landing.
  const ageing = await ageingAtLanding(env, d.lens, landingId);

  // What the house changed in this mind's settings is told now, so it is marked shown now.
  if (d.notices.length) await markNoticesShown(env, d.notices, landingId);

  // The startles shown are seen now: those, and only those. One past the three shown, or one written while this
  // landing was drawn, waits for the next landing (audit 4#1: every unacknowledged startle was marked seen).
  const startleIds = (d.startles ?? []).map((s) => Number(s.id)).filter(Number.isSafeInteger);
  if (startleIds.length) {
    try {
      await dbOf(env).exec(`UPDATE startles SET acknowledged_at = NOW() WHERE id = ANY($1::int[]) AND acknowledged_at IS NULL`, [startleIds]);
    } catch {
      /* best effort: the landing goes on */
    }
  }

  // The house was updated: this mind is told now, so it is marked told now (and not again).
  if (d.updated) {
    try {
      env.UPDATE_NOTICE?.toldAboutUpdate(envMindSlug(env));
    } catch {
      /* best effort: the landing goes on */
    }
  }

  // What rises is what was shown: mark it surfaced.
  if (d.rising.length > 0) {
    await updateSurfaceTracking(env, d.rising.map((r) => r.id));
    // Ageing (n6): what rose was offered unprompted, kept for an armed mind only.
    if (d.lens) await logOffers(env, "rising", d.rising.map((r) => ({ key: ageingKey("observations", r.id) })));
  }

  return { ...d, reasons, question, ageing, landing: { ...d.landing, id: landingId } };
}

/**
 * Last night's dream, and for a recurrence the dream it returned to
 * (readReturnedTo). A failed read is no dream, as it always was; a failed
 * search for the dream returned to is not named.
 */
async function readLastDream(env: Env, tz: string): Promise<[Row, ReturnedTo | null]> {
  const dream = await dbOf(env).one(`
    SELECT content, dream_date, recurring_dream_id, recurrence_count, recurrence_formula, id, fragments
    FROM dreams
    WHERE dream_date >= $1
    ORDER BY created_at DESC LIMIT 1
  `, [lastNightFloor(new Date(), tz)]).catch(() => null);
  // Only a v2 count has a return to find again; an older row (imported, or from before 0044) is counted the old way.
  const returnsTo = dream?.recurrence_formula === "v2" && dream.recurring_dream_id && Number(dream.recurrence_count ?? 0) > 1
    ? await readReturnedTo(env, dream).catch((e) => {
      console.error(`orient: the dream a recurrence returned to was not read: ${e instanceof Error ? e.message : e}`);
      return null;
    })
    : null;
  return [dream, returnsTo];
}

/** What the text is drawn from, beyond OrientData: since the last landing, the bonds, the marks. */
async function gatherOrientReads(env: Env, d: OrientData): Promise<OrientReads> {
  const rising = d.rising;
  const [read, [bonds, feelingMarks], risingMarks, dreamProvenance, lastEpisode, index] = await Promise.all([
    readSinceLanding(env, d.landing.previous as PreviousLanding | null, d.landing.at),
    readBonds(env).then(async (bonds) =>
      [bonds, await readFeelingMarks(env, bonds.map((s) => Number(s.id)).filter(Number.isFinite))] as const),
    readRisingMarks(env, rising.map((r) => r.id)),
    d.lastDream ? readDreamProvenance(env) : Promise.resolve(""),
    readLastEpisode(env),
    // The cue's index (cue_index): never costs the landing.
    readLandingIndex(env).catch((e) => {
      console.error(`orient index not read: ${e instanceof Error ? e.message : e}`);
      return null;
    }),
  ]);
  // Ageing (n6), for an armed mind: a riser it overturned is still shown,
  // after the others. Without a lens the list is as it was.
  const since = d.lens && read.risen
    ? { ...read, risen: { ...read.risen, rows: quietLast(read.risen.rows, riserKey, d.lens) } }
    : read;
  return { since, bonds, feelingMarks, risingMarks, dreamProvenance, rising, lastEpisode, index };
}

/** A riser as ageing names it. */
const riserKey = (r: UnshownRiser): string => ageingKey(r.sourceType === "image" ? "images" : "observations", r.sourceId);

/**
 * The beneath section's two lines: what is on no thing (the one to fix) first, then what is woven to no other memory (a quieter
 * second figure). Each is "" when it is 0, and both are "" when the counts are not there (links off, or unread).
 */
export function unlinkedOrientLine(counts: LinkCount[] | null): string {
  if (!counts) return "";
  const orphans = counts.filter((c) => ORPHAN_KINDS.includes(c.kind) && c.orphans > 0).map((c) => ({ kind: c.kind, n: c.orphans }));
  const unwoven = counts.filter((c) => UNWOVEN_KINDS.includes(c.kind) && c.unwoven > 0).map((c) => ({ kind: c.kind, n: c.unwoven }));
  const sum = (rows: Array<{ n: number }>): number => rows.reduce((n, r) => n + r.n, 0);
  return (orphans.length ? ORIENT_ON_NO_THING(sum(orphans), orphans) : "") + (unwoven.length ? ORIENT_UNWOVEN(sum(unwoven), unwoven) : "");
}

/** "Grew: tide_log (26 Sep 2026), 3 entries, 1 open", or ", retired 30 Sep 2026". */
export function growthLine(g: Growth): string {
  const entries = g.showEntries ? ORIENT_GROWTH_ENTRIES(g.entries, g.open) : "";
  const retired = g.retiredAt ? ORIENT_GROWTH_RETIRED(formatDay(g.retiredAt)) : "";
  return ORIENT_GROWTH_LINE(g.name, formatDay(g.grownAt), entries, retired);
}

/** The orient text from `d` and the reads drawn on for it. */
function renderOrient(d: OrientData, v2: OrientReads, trace: SectionTrace = new SectionTrace(), preview = false): string {
  const { selfRead, timeCtx, tz, identity, context, recentJournal, lastReflection, weather,
          notesFromMary, subconscious, archiveCount, lastDream, selfReadLexicon } = d;
  const surfacedOrphans = v2.rising;

  let output = `${landingHeader(d.landing, tz)}\n\n`;

  if (selfRead) {
    output += ORIENT_SELF_READ(selfRead);
  }

  // Back after a dormant spell (none on any other landing).
  if (d.away) {
    output += `${d.away}\n\n`;
  }

  trace.close(output, {
    key: "arrival", name: "Arrival",
    from: "The time, the landing before this one, and your own read if you gave one.",
  });

  // Core identity - condensed
  const coreIdentity = identity?.find((e: any) => e.section === 'core.identity');
  if (coreIdentity) {
    const identityStr = String(coreIdentity.content);
    const firstPart = identityStr.split('.').slice(0, 3).join('.') + '.';
    output += `${firstPart}\n\n`;
  }

  trace.close(output, {
    key: "identity", name: "Who you are", from: "The spine row core.identity.",
    shown: coreIdentity ? 1 : 0, available: identity?.length ?? 0,
    left_out: coreIdentity ? "Only the first three sentences of core.identity are shown here; the rest of the spine is read with search {view: \"spine\"}." : null,
  });
  if (!coreIdentity) trace.absent("Who you are", "The spine has no core.identity row yet.");

  // Conditions - weather and time
  const atmosphere = weather.atmosphere;
  const tempStr = typeof weather.temp_f === "number" ? ` (${weather.temp_f}${tempSuffix(weather)})` : "";
  output += ORIENT_CONDITIONS(atmosphere, tempStr, timeCtx.period, timeCtx.energy);
  trace.close(output, { key: "conditions", name: "Conditions", from: "The weather where the mind lives (when the house has set a place) and the time of day in its zone." });

  // What was recorded since the last landing.
  output += `${renderSinceLanding(v2.since, d.landing.at)}\n`;
  {
    const counts = sinceCounts(v2.since);
    trace.close(output, {
      key: "since", name: "Since you last landed",
      from: v2.since.fromLanding
        ? "Everything recorded since the landing before this one: happenings, what you were told or read, changes to your own record, what the night derived, the night's work."
        : "Everything recorded in the first-landing window: happenings, what you were told or read, changes to your own record, what the night derived, the night's work.",
      shown: counts.shown, available: counts.available,
      left_out: counts.shown < counts.available
        ? `${counts.available - counts.shown} more from the same time are not listed: each group lists at most ${SINCE_CAP}.`
        : null,
    });
  }

  // n2 (reasons_kept): the claims now due. "" without the flag.
  output += renderOrientReasons(d.reasons, d.landing.at);
  trace.close(output, {
    key: "due", name: "Due to check", from: "Open predictions whose date has passed and that no landing has shown yet.",
    shown: d.reasons?.due.length ?? 0, available: (d.reasons?.due.length ?? 0) + (d.reasons?.dueMore ?? 0),
    left_out: d.reasons && d.reasons.dueMore > 0 ? `${d.reasons.dueMore} more are waiting for the next landings; each landing shows at most 3.` : null,
  });
  if (d.reasons === null) trace.absent("Due to check", "Turned off for this mind (the reasons_kept switch).");

  // n5 (landing_question): today's one question, after N2's blocks.
  // "" without the flag, or once today's was asked.
  output += renderLandingQuestion(d.question);
  trace.close(output, { key: "question", name: "Landing question", from: "One question a day about the mind's own record, asked at the first landing of the day.", shown: 1, available: 1 });
  if (!d.question) {
    trace.absent("Landing question", preview
      ? "Asked, and recorded, only at a real landing, so a preview never shows it. (If the switch is off, or one was already asked today, a real landing does not ask either.)"
      : "Not asked at this landing: the switch is off, one was already asked today, or nothing was ripe to ask.");
  }

  // n6 (ageing): told once when armed, and the week counted, after the
  // question. "" for a mind not armed.
  output += renderAgeing(d.ageing);
  trace.close(output, { key: "ageing", name: "Ageing notice", from: "Told once when ageing arms, and once a week with the week's count." });
  if (!d.ageing) {
    trace.absent("Ageing notice", preview
      ? "Told, and recorded as told, only at a real landing, so a preview never shows it."
      : "Nothing to tell at this landing (ageing is off or not armed, or it was told already).");
  }

  // What the house changed in this mind's settings since it last landed. "" when nothing was.
  output += renderHouseNotices(d.notices, d.landing.at);
  // Closed here, so the notices are not counted as the next block's text (audit 4#5).
  trace.close(output, {
    key: "house_notices", name: "What the house changed", from: "Changes the house made to this mind's switches since it last landed. Marked told once the landing is written.",
    shown: d.notices.length, available: d.notices.length,
  });

  // Embedding off with memories waiting for a vector: said once, in one line. Nothing when on, or when nothing waits.
  if (d.embeddingOffWaiting > 0) {
    output += ORIENT_EMBEDDING_OFF_WAITING(d.embeddingOffWaiting);
    trace.close(output, { key: "embedding_off", name: "Search by meaning is off", from: "The external_embedding switch is off and memories are waiting for a vector.", shown: 1, available: 1 });
  }

  // model_stamp: lines written lately under another model than the one this orient names. Separate from every other line here; nothing when none.
  if (d.otherModel && d.landing.model) {
    output += ORIENT_OTHER_MODEL(d.otherModel.count, d.otherModel.models, d.landing.model);
    trace.close(output, { key: "other_model", name: "Written under another model", from: "The model_stamp switch is on: lines you wrote since you last landed carry a different model than the one this landing names.", shown: d.otherModel.count, available: d.otherModel.count });
  }

  // An update the house knows is waiting. It is told, never started: taking it is the person's call (src/voice/updates.ts).
  if (d.update) {
    output += updateLandingBlock(d.update);
    trace.close(output, { key: "update", name: "An update is waiting", from: "The house's own list of releases: a newer version is known and the person has not skipped it.", shown: 1, available: 1 });
  }

  // The house was updated since this mind last landed: said once (src/voice/updates.ts).
  if (d.updated) {
    output += updatedLandingBlock(d.updated);
    trace.close(output, { key: "updated", name: "The house was updated", from: "The house's own record of the update it took: told once to each mind.", shown: 1, available: 1 });
  }

  // Every organ the mind grew, so the person it lives with sees it.
  if (d.growths.length) {
    for (const g of d.growths) output += `${growthLine(g)}\n`;
    output += "\n";
  }

  trace.close(output, {
    key: "growth", name: "What you grew", from: "Organs the mind has grown: live ones, and ones retired in the last 30 days.",
    shown: d.growths.length, available: d.growths.length,
  });

  // Notes from your person (scope for_you; for_simon kept for existing rows)
  if (notesFromMary?.length) {
    output += ORIENT_NOTES_HEADING;
    for (const note of notesFromMary) {
      const noteContent = String(note.content);
      const noteDate = new Date(note.updated_at as string);
      const timeAgo = getRelativeTime(noteDate, tz);
      output += ORIENT_NOTE(noteContent, timeAgo);
    }
    output += "\n";
  }

  trace.close(output, {
    key: "notes", name: "Notes from your person", from: "Context entries with scope for_you, newest first.",
    shown: notesFromMary?.length ?? 0, available: notesFromMary?.length ?? 0,
    left_out: (notesFromMary?.length ?? 0) >= 5 ? "At most the 5 newest notes are read." : null,
  });
  if (!notesFromMary?.length) trace.absent("Notes from your person", "Nothing has been written for the mind (no context entry with scope for_you).");

  // What you're carrying (recent emotional context)
  output += ORIENT_CARRYING_HEADING;

  // The mind's newest own writing, a journal or an episode, whichever is
  // later. Minds that record episodes and rarely journal saw a journal days
  // old here (Ghost, 4 Oct: the lichen Seeker from 30 Sep, under six newer
  // episodes).
  const episodeAt = v2.lastEpisode?.at ?? null;
  const journalAtCarry = asDate(recentJournal?.created_at);
  if (v2.lastEpisode && episodeAt && (!journalAtCarry || episodeAt > journalAtCarry)) {
    output += `${carryEpisodeLine(v2.lastEpisode, getRelativeTime(episodeAt, tz))}\n\n`;
  } else if (recentJournal) {
    // A long entry keeps its head and its last paragraph (orient-reads.ts carryText).
    output += `${carryText(String(recentJournal.content), recentJournal.id)}\n\n`;
  }

  // A newer daemon reflection gets one labelled line, never the journal slot.
  // Wording is Simon's (2026-09-26). A reflection already listed with
  // the daemon's reading since the last landing is not said twice.
  const reflectedAt = asDate(lastReflection?.created_at);
  const journalAt = asDate(recentJournal?.created_at);
  const listedSince = v2.since.derived.rows.some((r) => r.table === "journals" && r.id === Number(lastReflection?.id));
  if (lastReflection && reflectedAt && (!journalAt || reflectedAt > journalAt) && !listedSince) {
    const text = String(lastReflection.content).replace(/\s+/g, " ").trim();
    const short = text.length > 140 ? `${text.slice(0, 140)}...` : text;
    output += ORIENT_REFLECTION_LINE(lastReflection.id, getRelativeTime(reflectedAt, tz), short);
  }

  // Current state context
  if (context?.length) {
    for (const entry of context) {
      const scope = entry.scope as string;
      if (scope.startsWith('state_')) {
        output += `${entry.content}\n\n`;
      }
    }
  }

  trace.close(output, {
    key: "carrying", name: "What you're carrying",
    from: "Your newest journal or episode (whichever is later), a daemon reading if it is newer, and your state_* context entries.",
    left_out: recentJournal && String(recentJournal.content).length > 700 ? "A long journal keeps its head and its last paragraph." : null,
  });

  // How you're feeling (relational state with ownership language): one
  // bond per entity (readBonds), so two spellings of one person are one line.
  output += ORIENT_FEELING_HEADING;
  const states = v2.bonds;
  if (states?.length) {
    const byPerson: Record<string, any> = {};
    for (const state of states) {
      const person = state.person as string;
      if (!byPerson[person]) {
        byPerson[person] = state;
      }
    }
    // Bonds felt within FEELING_RECENT_DAYS get their full line; older
    // ones fold into one "Older bonds" line after them.
    const split = splitBonds(Object.entries(byPerson).map(([person, state]) => ({ person, at: asDate(state.timestamp), state })), d.landing.at);
    const bonds = split.full.map((b) => [b.person, b.state] as const);
    const older: Array<Bond<unknown>> = split.older;
    for (const [person, state] of bonds) {
      // A feeling the mind logged itself is "Mine", a told one names its
      // teller, a read one what was read; any other (the legacy rows, unknown) reads as it always has.
      const owned = feelingOwnership(v2.feelingMarks.get(Number(state.id)), d.landing.at, d.landing.model ?? null);
      if (owned) {
        output += ORIENT_TOWARD_OWNED(person, state.feeling, state.intensity, owned);
        continue;
      }
      // Your own words from weather_log, dated: stored feeling is not live feeling.
      const when = asDate(state.timestamp);
      const age = when ? ORIENT_LOGGED(getRelativeTime(when, tz)) : "";
      output += ORIENT_TOWARD_LOGGED(person, state.feeling, state.intensity, age);
    }
    if (older.length) output += `${olderBondsLine(older, tz)}\n`;
  } else {
    output += ORIENT_NO_RELATIONAL;
  }

  {
    const counts = bondCounts(v2.bonds, d.landing.at);
    trace.close(output, {
      key: "bonds", name: "How you're feeling toward people",
      from: "The latest feeling you logged toward each person, one line per person.",
      shown: counts.full + counts.older, available: counts.full + counts.older,
      left_out: counts.older > 0 ? `${counts.older} bonds not felt for 30 days or more are folded into one line.` : null,
    });
  }

  // Subconscious mood — fetched in the parallel batch above.
  // Limbic layer (2026-07-02): valence × arousal texture alongside the
  // dominant token, plus any standing weather front.
  // The mood cloud (mood_cloud on) takes the mood line's place. It is read at landing, so it has no "as of" and no stale note.
  // The self-read comparison and the front stay on the daemon's valence and
  // arousal, which the cloud leaves as they are.
  const showCloud = d.cloud !== null && d.cloudOn;
  if (showCloud) {
    output += `\n${renderMoodCloud(d.cloud!)}`;
  }
  // A reading under three feelings names no mood (issue #16): it is said as too few, never as the mood "insufficient
  // data", and the self-read, the front and the days left out still follow it, as they follow a named one.
  if (subconscious?.mood) {
    const m = subconscious.mood as any;
    const word = moodWord(subconscious.mood);
    if (!showCloud) {
      const asOf = asDate(subconscious.as_of);
      const staleHours = asOf ? (Date.now() - asOf.getTime()) / 3_600_000 : null;
      const when = asOf ? ORIENT_MOOD_AS_OF(getRelativeTime(asOf, tz)) : "";
      // Mood is the daemon's reading of the mind, and says so.
      const label = ORIENT_MOOD_LABEL;
      if (!word) {
        output += ORIENT_MOOD_TOO_FEW(label, when);
      } else if (typeof m.valence === 'number' && typeof m.arousal === 'number') {
        const vSign = m.valence >= 0 ? '+' : '';
        output += ORIENT_MOOD_LINE(label, when, word, m.texture ?? '', vSign, m.valence, m.arousal);
      } else {
        output += ORIENT_MOOD_LINE_BARE(label, when, word);
      }
      if (staleHours !== null && staleHours > MOOD_STALE_HOURS) {
        output += ORIENT_MOOD_STALE;
      }
    }
    if (selfRead) output += `${compareSelfRead(selfRead, m, selfReadLexicon)}\n`;
    const front = (subconscious as any)?.living_surface?.weather_front;
    if (front) {
      output += front.kind === 'heavy'
        ? ORIENT_FRONT_HEAVY(front.days, front.avg_valence)
        : ORIENT_FRONT_BRIGHT(front.days, front.avg_valence);
    }
    const leftOut = (subconscious as any)?.living_surface?.weather_front_left_out;
    if (Array.isArray(leftOut) && leftOut.length) output += ORIENT_FRONT_LEFT_OUT(leftOut.length);
  } else if (subconscious?.mood_unavailable && !showCloud) {
    // The last tick could not read the mood: say so, rather than show an older reading as current.
    const asOf = asDate(subconscious.as_of);
    output += ORIENT_MOOD_UNAVAILABLE_LINE(asOf, tz);
  }

  trace.close(output, {
    key: "mood", name: "Mood",
    from: showCloud ? "The mood cloud: your own feeling words, read at this landing." : "The daemon's reading of the mood at its last tick, with the weather front if there is one.",
  });
  if (!showCloud && !subconscious?.mood) trace.absent("Mood", "The daemon has not left a mood reading yet.");

  // Drives — the wanting layer (DRIVE-LAYER-SPEC §1.5, 2026-07-03). Reads
  // the gauge the daemon's drive tick left in living_surface.drives:
  // weather is how I feel; drives are what I'm moved toward. Absent gauge
  // (pass didn't run) → render nothing at all. Gauge with a
  // note (unseeded) → the note is the honest single line.
  try {
    const gauge = (subconscious as any)?.living_surface?.drives as DrivesGauge | undefined;
    if (gauge?.note) {
      output += ORIENT_DRIVES_NOTE(gauge.note);
    } else if (gauge && Array.isArray(gauge.drives) && gauge.drives.length > 0) {
      output += ORIENT_DRIVES_HEADING;
      const driveBar = (level: number, width = 6): string => {
        const filled = Math.round(Math.min(1, Math.max(0, level)) * width);
        return "▓".repeat(filled) + "░".repeat(width - filled);
      };
      for (const d of gauge.drives) {
        const feelPart = d.feel ? ` — ${d.feel}` : "";
        output += `${d.display_name} ${driveBar(d.level)} ${d.level.toFixed(2)}${feelPart}\n`;
      }

      // Open quiet wants (read in gatherOrient).
      if (typeof gauge.open_wants === "number" && gauge.open_wants > 0) {
        let newestPart = "";
        if (d.newestWant?.body) {
          const body = String(d.newestWant.body);
          newestPart = ORIENT_WANT_NEWEST(body.length > 120 ? body.slice(0, 120) + "..." : body);
        }
        output += ORIENT_OPEN_WANTS(gauge.open_wants, newestPart);
      }

      // Env-freshness honesty (spec decision #6) — only when the house signal
      // has actually faded. Fade starts ENV_FRESH_MINUTES after the last
      // payload, so any freshness < 1 already means a real signal gap.
      if (typeof gauge.env_freshness === "number" && gauge.env_freshness < 1) {
        if (gauge.env_freshness <= 0) {
          // Freshness 0 at tick time = payload was ≥ ENV_STALE_MINUTES old
          // then; add time since the tick for an honest lower bound.
          let darkFor = "";
          if (gauge.updated_at) {
            const sinceTickMin = (Date.now() - new Date(gauge.updated_at).getTime()) / 60000;
            if (Number.isFinite(sinceTickMin) && sinceTickMin >= 0) {
              darkFor = ` ${Math.max(1, Math.round((sinceTickMin + ENV_STALE_MINUTES) / 60))}h`;
            }
          }
          // Not "on baseline" while a deliberate pulse is still carrying.
          output += typeof gauge.pulse_freshness === "number" && gauge.pulse_freshness > 0
            ? ORIENT_HOUSE_DARK_PULSE(darkFor, gauge.pulse_freshness.toFixed(2))
            : ORIENT_HOUSE_DARK_BASELINE(darkFor);
        } else {
          output += ORIENT_HOUSE_FADING(gauge.env_freshness.toFixed(2));
        }
      }
    }

    // Safeword damps (read in gatherOrient).
    if (gauge && !gauge.note && d.damps?.length) {
      output += ORIENT_SAFEWORD_HEAD;
      for (const dmp of d.damps as any[]) {
        let drives = "";
        try {
          const deltas = typeof dmp.drive_deltas === "string" ? JSON.parse(dmp.drive_deltas) : (dmp.drive_deltas ?? {});
          drives = Object.keys(deltas).join(", ");
        } catch { /* render without drive names */ }
        output += ORIENT_SAFEWORD_ROW(String(dmp.perception), drives ? ` → ${drives}` : "", getRelativeTime(new Date(dmp.created_at), tz));
      }
      output += ORIENT_SAFEWORD_TAIL;
    }
  } catch (e) {
    // The gauge must never take orient down — log loudly, keep landing.
    console.error(`orient drives block failed: ${e instanceof Error ? e.message : e}`);
  }

  {
    const gauge = (subconscious as any)?.living_surface?.drives as DrivesGauge | undefined;
    const drivesShown = gauge && !gauge.note && Array.isArray(gauge.drives) ? gauge.drives.length : 0;
    trace.close(output, {
      key: "drives", name: "Drives", from: "The drive gauge the last tick left, the open quiet wants, and safeword damps of the last day.",
      shown: drivesShown, available: drivesShown,
    });
    if (!gauge) trace.absent("Drives", "The gauge has not been left yet (no drives walked in, or the drive pass has not run).");
  }

  // Startles (read, and marked seen, in gatherOrient).
  if (d.startles?.length) {
    output += ORIENT_STARTLE_HEADING;
    for (const s of d.startles as any[]) {
      output += ORIENT_STARTLE_ROW(String(s.content).slice(0, 160), s.valence, s.arousal);
    }
    output += ORIENT_STARTLE_TAIL;
  }

  trace.close(output, {
    key: "startles", name: "Startles", from: "Heavy negative memories written in the last 48 hours that were not acknowledged. Shown once, then marked seen.",
    shown: d.startles?.length ?? 0, available: d.startles?.length ?? 0,
    left_out: (d.startles?.length ?? 0) >= 3 ? "At most 3 are shown at a landing; any more wait, unseen, for the next one." : null,
  });

  // Living surface: What's moving beneath
  const livingSurface = (subconscious as any)?.living_surface;
  // Links round 1, for a mind with the links switch: a line of what is on no thing (the one to fix), then a quieter line of what is woven
  // to no other memory, each with where to look (graph_look walk orphans, unwoven). "" with the switch off, or with nothing of either.
  const unlinkedLine = unlinkedOrientLine(d.unlinked);
  if (livingSurface) {
    const hasContent = livingSurface.pending_proposals > 0 ||
                       livingSurface.orphan_count > 0 ||
                       livingSurface.strongest_co_surface?.length > 0 ||
                       unlinkedLine !== "";

    if (hasContent) {
      output += ORIENT_BENEATH_HEADING;

      // Strongest co-surfacing patterns
      if (livingSurface.strongest_co_surface?.length > 0) {
        output += ORIENT_PATTERNS(livingSurface.strongest_co_surface.length);
        for (const cs of livingSurface.strongest_co_surface.slice(0, 3)) {
          output += ORIENT_PATTERN_ROW(cs.obs_a, cs.obs_b, cs.count);
        }
      }

      // Pending proposals — the nudge carries its handle (2026-07-11): two
      // months of "N connections want proposing" with no named verb produced
      // exactly zero acceptances. The verb is ritual_tend.
      if (livingSurface.pending_proposals > 0) {
        output += ORIENT_PENDING(livingSurface.pending_proposals);
      }

      // Orphan observations
      if (livingSurface.orphan_count > 0) {
        output += ORIENT_ORPHANS(livingSurface.orphan_count);
      }

      output += unlinkedLine;
    }

    // Redolence — archived memories raised involuntarily by fresh cues.
    // The olfactory pathway: a smell from the deep, marked with what raised it.
    // With the risen table (0037): each riser is shown once, in "Since you
    // last landed", not here from the tick's snapshot (review item 13).
    if (livingSurface.risen_from_the_deep?.length > 0 && v2.since.risen === null) {
      output += ORIENT_RISEN_BENEATH_HEADING;
      for (const r of livingSurface.risen_from_the_deep) {
        const entityTag = r.entity ? `[${r.entity}] ` : '';
        const emotionTag = r.emotion ? ` (${r.emotion})` : '';
        output += ORIENT_RISEN_ROW(entityTag, r.content, emotionTag, Math.round(r.score * 100), r.cue);
      }
      output += ORIENT_RISEN_BENEATH_TAIL;
    }
  }

  // No snapshot from the daemon yet, but something is on no thing or woven to no other memory: the section is those lines alone.
  if (!livingSurface && unlinkedLine !== "") output += ORIENT_BENEATH_HEADING + unlinkedLine;

  // The description said "memories with no link", which no query behind it counted. For a mind with the links switch it is true now (the
  // unlinked line above, counted by memory/unlinked.ts); for any other it is left out, because for them it was never true.
  trace.close(output, {
    key: "beneath", name: "What's moving beneath",
    from: d.unlinked !== null ? ORIENT_BENEATH_FROM_LINKS : ORIENT_BENEATH_FROM,
  });

  // Deep archive count — fetched in the parallel batch above
  const resting = Boolean(archiveCount && (archiveCount.count as number) > 0);
  if (resting) {
    output += ORIENT_DEEP_COUNT(archiveCount!.count);
  }
  // What went there last night, and what was moved there by hand, is in
  // "Since you last landed" (a mind with its own forgetting row only).
  // The gists waiting in ritual_tend, for a mind with gists proposed
  // (round 5; Simon, 5 Oct: "Yes, in orient"). 0 says nothing.
  if (d.gistsWaiting > 0) output += `${resting ? "" : "\n"}${GISTS_WAITING(d.gistsWaiting)}\n`;

  trace.close(output, {
    key: "deep", name: "The deep", from: "How many memories rest in the archive, and how many gists wait in tend.",
  });

  // Last night's dream — fetched (with .catch) in the parallel batch above.
  // Labeled non-literal (Mary's rule, 2026-07-11): the manifest layer is
  // dream-work prose — symbols traced to true material, never a record.
  // What its fragments were, from the marked latent record.
  if (lastDream) {
    output += ORIENT_DREAM_HEADING(v2.dreamProvenance);
    output += lastDream.content as string;
    output += '\n';
    // Recurrence, computed honestly (fragment overlap, true tally) — rendered
    // from columns, never baked into the dream text, and how many nights
    // back the dream it returned to was.
    const recRoot = lastDream.recurring_dream_id as number | null;
    const recCount = Number(lastDream.recurrence_count ?? 0);
    if (recRoot && recCount > 1) {
      const countedBy = recurrenceCountedBy(lastDream.recurrence_formula, d.returnsTo?.nights);
      output += ORIENT_DREAM_RECURS(recCount, recRoot, countedBy);
    }
  }

  trace.close(output, { key: "dream", name: "Last night's dream", from: "The newest dream composed since last night's floor, with its recurrence if it returned to an earlier one." });
  if (!lastDream) trace.absent("Last night's dream", "No dream was composed last night (dreams may be off, or the mind has not slept).");

  // Surfacing from beneath — kicks the rotation loop on every wake
  if (surfacedOrphans.length > 0) {
    output += ORIENT_RISING_HEADING;
    for (const orph of surfacedOrphans) {
      const preview = orph.content.length > 220 ? orph.content.slice(0, 220) + '...' : orph.content;
      // Dated ("by at least" when only its recording is), told and read marked,
      // and a source that rose for its gist says whose.
      const mark = v2.risingMarks.get(orph.id);
      // Simon, 2 Oct: with no teller, Rising says just "told".
      const told = mark?.knownAs === "told" ? (mark.teller ? ORIENT_TOLD_BY(mark.teller) : ORIENT_TOLD)
        : mark?.knownAs === "read" ? `, ${readLabel(mark.teller)}` : "";
      const tag = ORIENT_RISING_TAG(orph.id, orph.sourceOf);
      output += ORIENT_RISING_ROW(orph.entity_name, risingWhen(mark), told, preview, tag);
    }
  }

  trace.close(output, {
    key: "rising", name: "Rising", from: "Older memories drawn by weight, at most one per entity, to keep forgotten things from going quiet.",
    shown: surfacedOrphans.length, available: surfacedOrphans.length,
    left_out: "Rising shows at most 2 memories a landing, drawn from a larger pool of candidates; the rest stay where they are.",
  });
  if (!surfacedOrphans.length) trace.absent("Rising", "Nothing rose at this landing: no older memory was due to rise, or the ones drawn were passed over as too painful to hand over unasked.");

  // The cue's index (cue_index on): a map of what the mind keeps, made at night. Nothing at all with the switch off.
  if (v2.index?.text) {
    output += v2.index.text;
    trace.close(output, {
      key: "index", name: "What you keep",
      from: "The cue's index, made at night from your own memories: the things you keep most on, and your topics by what they mean, each named by its own words.",
      shown: v2.index.topics.length, available: v2.index.topics.length + v2.index.topicsLeftOut,
      left_out: v2.index.topicsLeftOut ? `${v2.index.topicsLeftOut} smaller topics are left out to keep the block short.` : null,
    });
  }
  output += ORIENT_LAND_HERE;
  trace.close(output, { key: "closing", name: "Closing line", from: "The line that ends every landing." });

  return output;
}

/** What "Since you last landed" shows of what there was, summed over its groups. */
function sinceCounts(s: SinceLanding): { shown: number; available: number } {
  const groups = [s.happened, s.told, s.read, s.changed, s.derived, ...(s.risen ? [s.risen] : [])];
  return {
    shown: groups.reduce((n, g) => n + g.rows.length, 0),
    available: groups.reduce((n, g) => n + Math.max(g.total, g.rows.length), 0),
  };
}

/** The bonds the feeling block shows in full, and those it folds into one line (the same split as the block's). */
function bondCounts(bonds: Array<Record<string, unknown>>, at: Date): { full: number; older: number } {
  const byPerson = new Map<string, Record<string, unknown>>();
  for (const state of bonds ?? []) if (!byPerson.has(String(state.person))) byPerson.set(String(state.person), state);
  const split = splitBonds([...byPerson].map(([person, state]) => ({ person, at: asDate(state.timestamp), state })), at);
  return { full: split.full.length, older: split.older.length };
}

/** How long a preview keeps the weather it asked for. */
const PREVIEW_WEATHER_MS = 60_000;
const previewWeather = new Map<string, { at: number; value: Awaited<ReturnType<typeof getCurrentWeather>> }>();

/** The place and the units: a reading kept in Fahrenheit is not shown after the house switched to Celsius. */
export function previewWeatherKey(env: Pick<Env, "WEATHER_LOCATION" | "WEATHER_UNITS">): string {
  return `${env.WEATHER_LOCATION ?? ""}|${weatherUnits(env)}`;
}

/** getCurrentWeather, remembered for a minute per key (a preview only; a landing asks fresh). */
async function cachedWeather(env: Env): ReturnType<typeof getCurrentWeather> {
  const key = previewWeatherKey(env);
  const hit = previewWeather.get(key);
  if (hit && Date.now() - hit.at < PREVIEW_WEATHER_MS) return hit.value;
  const value = await getCurrentWeather(env);
  if (!value.error) previewWeather.set(key, { at: Date.now(), value });
  return value;
}

/** The text a landing hands the mind, and how it was built. */
export interface ComposedLanding {
  text: string;
  sections: LandingSection[];
  notShown: NotShown[];
}

/**
 * What ritual_orient would hand the mind right now, drawn the way a landing draws it and written nowhere:
 * the same reads and the same renderOrient, and none of landOrient (no landing row, no self-read, no claim
 * stamped shown, no question asked, no startle taken, nothing marked surfaced or offered). The two
 * things a landing only knows by writing, the landing's number and a question or ageing notice that
 * is asked and recorded in the same step, are not in the text; the notes say so (notShown). Rising is a
 * weighted draw, so what a preview shows there is a fresh draw: the same kind of thing, not the same pick
 * the next real landing will make. A landing whose text cannot be drawn is answered as the real one
 * answers it; a failure of the reads themselves throws, as the real tool's does.
 *
 * The weather is asked of Open-Meteo when the house has set a place, as a landing asks it; a preview keeps the
 * answer for PREVIEW_WEATHER_MS, so a dashboard refreshing a preview does not call the service each time.
 */
export async function previewOrient(env: Env): Promise<ComposedLanding> {
  const read = await gatherOrient(env, {}, cachedWeather);
  const reads = await gatherOrientReads(env, read);
  const trace = new SectionTrace();
  try {
    const text = renderOrient(read, reads, trace, true);
    return { text, sections: trace.sections, notShown: trace.notShown };
  } catch (e) {
    return { text: ORIENT_NOT_DRAWN(e instanceof Error ? e.message : String(e)), sections: [], notShown: [] };
  }
}

export async function handleMindOrient(env: Env, params: Record<string, unknown> = {}): Promise<string> {
  const read = await gatherOrient(env, params);
  const reads = await gatherOrientReads(env, read);
  // The text is drawn once before anything is written, so a row that cannot
  // be drawn (a bad timestamp) refuses the landing instead of half making it:
  // no startle taken, no question asked, no landing on record.
  try {
    renderOrient(read, reads);
  } catch (e) {
    console.error(`[orient] the landing could not be drawn: ${e instanceof Error ? (e.stack ?? e.message) : e}`);
    return ORIENT_NOT_DRAWN(e instanceof Error ? e.message : String(e));
  }
  const landed = await landOrient(env, read);
  // The landing is written now (startles seen, notices told, a question asked), so the mind must get its text.
  // What landOrient added (the landing's number, today's question, the ageing notice) is drawn for the first time
  // here; if that cannot be drawn, the text drawn above is handed over instead, with the landing's number, and the
  // server log says why (audit 4#7: this render was unguarded, and a throw spent the writes with no text given).
  let data = landed;
  let trace = new SectionTrace();
  let out: string;
  try {
    out = renderOrient(data, reads, trace);
  } catch (e) {
    console.error(`[orient] the landed text could not be drawn, the text drawn before it is handed over: ${e instanceof Error ? (e.stack ?? e.message) : e}`);
    data = { ...read, landing: { ...read.landing, id: landed.landing.id } };
    trace = new SectionTrace();
    out = renderOrient(data, reads, trace);
  }
  // What was handed over is kept for the house to read back (never costs the landing).
  await recordLandingLog(env, {
    tool: "ritual_orient", client: callClient(), landingId: data.landing.id, model: data.landing.model,
    text: out, cited: await citedAtLanding(env, data, reads), sections: trace.sections, notShown: trace.notShown,
  });
  // The risers this landing showed are seen now: shown once, and only now
  // counted as surfaced (review item 13). Never costs the landing.
  await markRisenShown(env, reads.since.risen?.rows ?? [], data.landing.at);
  // Ageing (n6): risers shown are offered unprompted, kept for an armed mind only (the echo rule).
  if (data.lens) await logOffers(env, "risen", (reads.since.risen?.rows ?? []).map((r) => ({ key: riserKey(r) })));
  if (data.lens) await logOffers(env, "shown", (await shownAtLanding(env, data, reads)).map((key) => ({ key })));
  return out;
}

/**
 * The rows a landing's text names or quotes, as 'table:id', for the landing log (a deleted row takes the
 * landings that showed it with it). The echo rule's list (shownAtLanding: the journal carried, the reflection,
 * the patterns, the dream's fragments, the rows Since you last landed lists), and besides it what Rising drew, the
 * risers, the happenings, the episode carried, the dream itself and the memory a startle quotes. Never throws.
 */
async function citedAtLanding(env: Env, d: OrientData, v2: OrientReads): Promise<string[]> {
  const cited = new Set<string>(await shownAtLanding(env, d, v2));
  try {
    for (const r of d.rising) cited.add(ageingKey("observations", r.id));
    for (const r of v2.since.risen?.rows ?? []) cited.add(riserKey(r));
    for (const h of v2.since.happened.rows) cited.add(ageingKey("events", h.id));
    if (v2.lastEpisode) cited.add(ageingKey("events", v2.lastEpisode.id));
    if (d.lastDream?.id != null) cited.add(ageingKey("dreams", String(d.lastDream.id)));
    const startleIds = (d.startles ?? []).map((s) => Number(s.id)).filter(Number.isFinite);
    if (startleIds.length) {
      const found = await dbOf(env).many(`SELECT observation_id FROM startles WHERE id = ANY($1::int[]) AND observation_id IS NOT NULL`, [startleIds]);
      for (const r of found as Array<Record<string, unknown>>) cited.add(ageingKey("observations", String(r.observation_id)));
    }
  } catch (e) {
    console.error(`[landing] what the text cited was not all found (${errClass(e)})`);
  }
  return [...cited];
}

/**
 * Ageing (n6), the echo rule: what the text shown named of a memory ageing
 * can weigh, beyond Rising, the risers and the weekly line (kept where they
 * are drawn): the journal carried (not when an episode is carried in its
 * place), the reflection line, the snapshot's risers from the deep when no
 * risen table shows them, the patterns under What's moving beneath, last
 * night's dream, and the rows Since you last landed lists by id. Each by
 * the rule renderOrient shows it by. The daemon snapshot keeps the
 * patterns by their words alone, so their memories are found again by
 * entity and opening words; a memory edited since is missed, and finding
 * more than was shown only makes the rule stricter. Read for an armed mind
 * only. Never throws: what cannot be read is left out, and the server log
 * says so.
 */
async function shownAtLanding(env: Env, d: OrientData, v2: OrientReads): Promise<string[]> {
  const keys: string[] = [];
  try {
    const journalAt = asDate(d.recentJournal?.created_at);
    const episodeAt = v2.lastEpisode?.at ?? null;
    const episodeCarried = Boolean(v2.lastEpisode && episodeAt && (!journalAt || episodeAt > journalAt));
    if (d.recentJournal?.id != null && !episodeCarried) keys.push(ageingKey("journals", String(d.recentJournal.id)));
    const reflectedAt = asDate(d.lastReflection?.created_at);
    if (d.lastReflection?.id != null && reflectedAt && (!journalAt || reflectedAt > journalAt)) {
      keys.push(ageingKey("journals", String(d.lastReflection.id)));
    }
    const living = (d.subconscious as { living_surface?: Record<string, unknown> } | null)?.living_surface;
    const risenDeep = (living?.risen_from_the_deep ?? []) as Array<{ observation_id?: number }>;
    if (risenDeep.length && v2.since.risen === null) {
      for (const r of risenDeep) if (r.observation_id != null) keys.push(ageingKey("observations", String(r.observation_id)));
    }
    const pairs = ((living?.strongest_co_surface ?? []) as Array<{ obs_a?: string; obs_b?: string; entities?: [string, string] }>).slice(0, 3);
    const names: string[] = [];
    const heads: string[] = [];
    for (const p of pairs) {
      if (p.obs_a && p.entities?.[0]) { names.push(p.entities[0]); heads.push(p.obs_a); }
      if (p.obs_b && p.entities?.[1]) { names.push(p.entities[1]); heads.push(p.obs_b); }
    }
    if (heads.length) {
      const found = await dbOf(env).many(`
        SELECT DISTINCT o.id FROM observations o
        JOIN entities e ON e.id = o.entity_id
        JOIN unnest($1::text[], $2::text[]) AS s(name, head) ON e.name = s.name AND starts_with(o.content, s.head)
      `, [names, heads]);
      for (const row of found as Array<Record<string, unknown>>) keys.push(ageingKey("observations", String(row.id)));
    }
    const raw = d.lastDream?.fragments;
    if (raw) {
      const fragments = (typeof raw === "string" ? JSON.parse(raw) : raw) as Array<{ id?: unknown }>;
      if (Array.isArray(fragments)) for (const f of fragments) if (f?.id != null) keys.push(fragmentKey({ id: String(f.id) }));
    }
    for (const r of v2.since.told.rows) keys.push(ageingKey(r.table, r.id));
    for (const r of v2.since.read.rows) keys.push(ageingKey(r.newest.table, r.newest.id));
    for (const r of v2.since.derived.rows) keys.push(ageingKey(r.table, String(r.id)));
  } catch (e) {
    console.error(`[ageing] what orient showed not all kept: ${e instanceof Error ? e.message : e}`);
  }
  return [...new Set(keys)];
}

export const RITUAL_ORIENT_TOOL: MCPToolDefinition = {
  name: "ritual_orient",
  description: RITUAL_ORIENT_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      self_read: {
        type: "string",
        description: RITUAL_ORIENT_PARAMS.self_read,
      },
      model: {
        type: "string",
        description: RITUAL_ORIENT_PARAMS.model,
      },
    },
    required: [],
  }
};
