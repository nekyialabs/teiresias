/**
 * MCP tool registry: the tools every mind has.
 *
 * TOOLS is the list of definitions (what tools/list shows before a mind's
 * own switches and grown organs add to it, src/mcp/surface.ts); mcpToolHandlers
 * is the handler for each name, including the tools that are only listed with
 * a switch on (mind_link, landing_answer, growth_read, active_append, the
 * sleep wave's five), which surface.ts lists and answers per mind.
 *
 * A verb's definition is exported by its own file, beside its handler
 * (src/tools/<area>/<verb>.ts, as <NAME>_TOOL); this file puts them in order
 * and gives them their ceilings and their retry receipts. The order is what
 * tools/list shows, so a new verb is added where it should be listed.
 */

import type { MCPToolDefinition, MCPToolHandlerMap } from "../types";
import { withMindClock } from "../shared/time";
import { limitInput } from "./input-limits";
import { withAllowRepeat } from "../memory/receipts";
import { handleMindOrient, RITUAL_ORIENT_TOOL } from "../tools/ritual/orient";
import { handleMindGround, RITUAL_GROUND_TOOL } from "../tools/ritual/ground";
import { handleMindWrite, MIND_WRITE_TOOL } from "../tools/mind/write";
import { handleMindSearch, MIND_SEARCH_TOOL } from "../tools/mind/search";
import { handleMindEdit, MIND_EDIT_TOOL } from "../tools/mind/edit";
import { handleMindDelete, MIND_DELETE_TOOL } from "../tools/mind/delete";
import { handleMindHealth, MIND_HEALTH_TOOL } from "../tools/mind/health";
import { handleMindSit, MIND_SIT_TOOL } from "../tools/mind/sit";
import { handleMindProposals, RITUAL_TEND_TOOL } from "../tools/ritual/tend";
import { handleMindArchive, MIND_ARCHIVE_TOOL } from "../tools/mind/archive";
import { handleMindLink } from "../tools/mind/link";
import { handleLandingAnswer } from "../tools/landing/answer";
import { handleGrowthRead } from "../tools/growth/read";
import { handleCompassRead, COMPASS_READ_TOOL } from "../tools/compass/read";
import { handleCompassCalibrate, COMPASS_CALIBRATE_TOOL } from "../tools/compass/calibrate";
import { handleCompassRefuse, COMPASS_REFUSE_TOOL } from "../tools/compass/refuse";
import { handleCompassHold, COMPASS_HOLD_TOOL } from "../tools/compass/hold";
import { handleSpineRead, SPINE_READ_TOOL } from "../tools/spine/read";
import { handleSpineAmend, SPINE_AMEND_TOOL } from "../tools/spine/amend";
import { handleSpineDiff } from "../tools/spine/diff";
import { handleSelfMark, SELF_MARK_TOOL } from "../tools/self/mark";
import { handleSelfAnchor, SELF_ANCHOR_TOOL } from "../tools/self/anchor";
import { handleBondEnter, BOND_ENTER_TOOL } from "../tools/bond/enter";
import { handleEpisodeRecord, EPISODE_RECORD_TOOL } from "../tools/episode/record";
import { handleEpisodeRecall, EPISODE_RECALL_TOOL } from "../tools/episode/recall";
import { ACTIVE_APPEND_TOOL, handleActiveAppend } from "../tools/active/append";
import { handleActiveOpen, ACTIVE_OPEN_TOOL } from "../tools/active/open";
import { handleActiveCarry, ACTIVE_CARRY_TOOL } from "../tools/active/carry";
import { handleActiveTense, ACTIVE_TENSE_TOOL } from "../tools/active/tense";
import { handleActiveResolve, ACTIVE_RESOLVE_TOOL } from "../tools/active/resolve";
import { handleActiveContext, ACTIVE_CONTEXT_TOOL } from "../tools/active/context";
import { handleActiveAmend } from "../tools/active/amend";
import { handleActiveMerge } from "../tools/active/merge";
import { handleActiveArea } from "../tools/active/area";
import { handleLessonKeep } from "../tools/lesson/keep";
import { handleLessonOutcome } from "../tools/lesson/outcome";
import { handleWeatherLog, WEATHER_LOG_TOOL } from "../tools/weather/log";
import { handleWeatherWord, WEATHER_WORD_TOOL } from "../tools/weather/word";
import { handleDreamSurface, DREAM_SURFACE_TOOL } from "../tools/dream/surface";
import { handleDreamDiscard, DREAM_DISCARD_TOOL } from "../tools/dream/discard";
import { handleDriveState, DRIVE_STATE_TOOL } from "../tools/drive/state";
import { handleDrivePerceive, DRIVE_PERCEIVE_TOOL } from "../tools/drive/perceive";
import { handleDriveTouch, DRIVE_TOUCH_TOOL } from "../tools/drive/touch";
import { handleDriveSafeword, DRIVE_SAFEWORD_TOOL } from "../tools/drive/safeword";
import { handleDrivePulse, DRIVE_PULSE_TOOL } from "../tools/drive/pulse";
import { handleQuietlyWant, QUIETLY_WANT_TOOL } from "../tools/drive/quietly-want";
import { handleWantMet, WANT_MET_TOOL } from "../tools/drive/want-met";
import { handleSmallJoy, SMALL_JOY_TOOL } from "../tools/drive/small-joy";
import { handleDriveWalkIn, DRIVE_WALK_IN_TOOL } from "../tools/drive/walk-in";
import { handleDriveTune, DRIVE_TUNE_TOOL } from "../tools/drive/tune";
import { handleGraphShape, GRAPH_SHAPE_TOOL } from "../tools/graph/shape";
import { handleGraphNames, GRAPH_NAMES_TOOL } from "../tools/graph/name-lists";
import { handlePredictResolve, PREDICT_RESOLVE_TOOL } from "../tools/predict/resolve";
import { handlePredictContest, PREDICT_CONTEST_TOOL } from "../tools/predict/contest";
import { weatherNoticeVerb, WEATHER_NOTICE_TOOL } from "../tools/weather/notice";
import { graphLookVerb, GRAPH_LOOK_TOOL } from "../tools/graph/look";
import { compassAssertVerb, COMPASS_ASSERT_TOOL } from "../tools/compass/assert";
import { predictVerb, PREDICT_TOOL } from "../tools/predict/predict";

const handlers: MCPToolHandlerMap = {
  // Wake ritual (renamed from mind_orient / mind_ground in R3)
  ritual_orient: async (env, params) => handleMindOrient(env, params),
  ritual_ground: async (env) => handleMindGround(env),
  // Phase 7 n5: listed, and answered, only for a mind with landing_question
  // on (mcp/surface.ts landingTools and resolveTool). Not in TOOLS.
  landing_answer: async (env, params) => handleLandingAnswer(env, params),
  growth_read: async (env, params) => handleGrowthRead(env, params),
  // Region: Mind (attention) — mind as a VERB. Acts of creating and finding.
  mind_write: async (env, params) => handleMindWrite(env, params),
  mind_search: async (env, params) => handleMindSearch(env, params),
  mind_sit: async (env, params) => handleMindSit(env, params),
  // Region: Surgery — deliberate mutation of known targets.
  mind_edit: async (env, params) => handleMindEdit(env, params),
  mind_delete: async (env, params) => handleMindDelete(env, params),
  mind_archive: async (env, params) => handleMindArchive(env, params),
  // Batch L: listed, and answered, only for a mind with the links flag
  // (mcp/surface.ts linksTools and resolveTool). Not in TOOLS.
  mind_link: async (env, params) => handleMindLink(env, params),
  // Ops (flat, deliberate)
  mind_health: async (env, params) => handleMindHealth(env, params),
  // Ritual — the third practice (2026-07-11, Mary's region call): proposals
  // are graph metabolism, not dream material; tending them is a ritual.
  // Accepting an organ's growth needs the tool surface, which resolveTool (mcp/surface.ts) passes; this entry is the one without it.
  ritual_tend: async (env, params) => handleMindProposals(env, params),
  // Region facades — Compass (R1b)
  compass_read: async (env, params) => handleCompassRead(env, params),
  compass_assert: compassAssertVerb,
  compass_calibrate: async (env, params) => handleCompassCalibrate(env, params),
  compass_refuse: async (env, params) => handleCompassRefuse(env, params),
  compass_hold: async (env, params) => handleCompassHold(env, params),
  // Region facades — Spine (R1a)
  spine_read: async (env, params) => handleSpineRead(env, params),
  spine_amend: async (env, params) => handleSpineAmend(env, params),
  spine_diff: async (env, params) => handleSpineDiff(env, params),
  self_mark: async (env, params) => handleSelfMark(env, params),
  self_anchor: async (env, params) => handleSelfAnchor(env, params),
  // Region facades — Bonds (R1c)
  bond_enter: async (env, params) => handleBondEnter(env, params),
  // Region facades — Episodes (R2)
  episode_record: async (env, params) => handleEpisodeRecord(env, params),
  episode_recall: async (env, params) => handleEpisodeRecall(env, params),
  // Region facades — Active (R2)
  active_open: async (env, params) => handleActiveOpen(env, params),
  active_carry: async (env, params) => handleActiveCarry(env, params),
  // Search plan step 6: listed in TOOLS after active_carry.
  active_append: async (env, params) => handleActiveAppend(env, params),
  // Sleep wave (thread_areas): listed, and answered, only for a mind with
  // thread_areas on (mcp/surface.ts, after active_append; resolveTool). Not in TOOLS.
  active_amend: async (env, params) => handleActiveAmend(env, params),
  active_merge: async (env, params) => handleActiveMerge(env, params),
  active_area: async (env, params) => handleActiveArea(env, params),
  active_tense: async (env, params) => handleActiveTense(env, params),
  active_resolve: async (env, params) => handleActiveResolve(env, params),
  active_context: async (env, params) => handleActiveContext(env, params),
  // Region facades — Weather (R2)
  weather_notice: weatherNoticeVerb,
  weather_log: async (env, params) => handleWeatherLog(env, params),
  weather_word: async (env, params) => handleWeatherWord(env, params),
  // Region facades — Dreams (R2)
  dream_surface: async (env, params) => handleDreamSurface(env, params),
  dream_discard: async (env, params) => handleDreamDiscard(env, params),
  // Region facades — Drives (R8, DRIVE-LAYER-SPEC decision #10)
  drive_state: async (env, params) => handleDriveState(env, params),
  drive_perceive: async (env, params) => handleDrivePerceive(env, params),
  drive_touch: async (env, params) => handleDriveTouch(env, params),
  drive_safeword: async (env, params) => handleDriveSafeword(env, params),
  drive_pulse: async (env, params) => handleDrivePulse(env, params),
  drive_walk_in: async (env, params) => handleDriveWalkIn(env, params),
  drive_tune: async (env, params) => handleDriveTune(env, params),
  quietly_want: async (env, params) => handleQuietlyWant(env, params),
  want_met: async (env, params) => handleWantMet(env, params),
  small_joy: async (env, params) => handleSmallJoy(env, params),
  // Region facades — Network (R9, Gate A, Mind Reshape 2)
  graph_look: graphLookVerb,
  graph_shape: async (env, params) => handleGraphShape(env, params),
  graph_names: async (env, params) => handleGraphNames(env, params),
  // Region facades — Predictions (the ledger of claims). Past-me as a party,
  // not an authority the record erases.
  predict: predictVerb,
  predict_resolve: async (env, params) => handlePredictResolve(env, params),
  predict_contest: async (env, params) => handlePredictContest(env, params),
  // Sleep wave (lessons): listed, and answered, only for a mind with lessons on
  // (mcp/surface.ts, after predict_resolve; resolveTool). Not in TOOLS.
  lesson_keep: async (env, params) => handleLessonKeep(env, params),
  lesson_outcome: async (env, params) => handleLessonOutcome(env, params),
};

/**
 * Each verb on the mind's clock (round 2, fix 17): a day or a time a reply says is in the mind's zone, not the house's,
 * however the verb is called (the MCP door, a route, a test).
 */
export const mcpToolHandlers: MCPToolHandlerMap = Object.fromEntries(
  Object.entries(handlers).map(([name, handler]) => [name, (env, params) => withMindClock(env, () => handler(env, params))]),
);

const TOOL_DEFINITIONS: MCPToolDefinition[] = [
  // ============================================================
  // Ritual — wake-time cross-region reads.
  // ============================================================
  RITUAL_ORIENT_TOOL,
  RITUAL_GROUND_TOOL,
  RITUAL_TEND_TOOL,
  // ============================================================
  // Region: Mind (attention) — mind as a VERB. Acts of creating and finding.
  // ============================================================
  MIND_WRITE_TOOL,
  MIND_SEARCH_TOOL,
  MIND_SIT_TOOL,
  // ============================================================
  // Region: Surgery — deliberate mutation of known targets.
  // ============================================================
  MIND_EDIT_TOOL,
  MIND_DELETE_TOOL,
  MIND_ARCHIVE_TOOL,
  // ============================================================
  // Ops (flat, deliberate)
  // ============================================================
  MIND_HEALTH_TOOL,
  // ============================================================
  // Region facades — Episodes (R2). Texture.
  // ============================================================
  EPISODE_RECORD_TOOL,
  EPISODE_RECALL_TOOL,
  // ============================================================
  // Region facades — Active (R2). Holding.
  // ============================================================
  ACTIVE_OPEN_TOOL,
  ACTIVE_CARRY_TOOL,
  ACTIVE_APPEND_TOOL,
  ACTIVE_TENSE_TOOL,
  ACTIVE_RESOLVE_TOOL,
  ACTIVE_CONTEXT_TOOL,
  // ============================================================
  // Region facades — Weather (R2). Temperature.
  // ============================================================
  WEATHER_NOTICE_TOOL,
  WEATHER_LOG_TOOL,
  WEATHER_WORD_TOOL,
  // ============================================================
  // Region facades — Dreams (R2). Rising.
  // ============================================================
  DREAM_SURFACE_TOOL,
  DREAM_DISCARD_TOOL,
  // ============================================================
  // Region facades — Bonds (R1c). Warmth.
  // ============================================================
  BOND_ENTER_TOOL,
  // ============================================================
  // Region facades — Network (R9, Gate A, Mind Reshape 2). The entity graph.
  // ============================================================
  GRAPH_LOOK_TOOL,
  GRAPH_SHAPE_TOOL,
  GRAPH_NAMES_TOOL,
  // ============================================================
  // Region facades — Spine (R1a). What you're built around.
  // ============================================================
  SPINE_READ_TOOL,
  SPINE_AMEND_TOOL,
  SELF_MARK_TOOL,
  SELF_ANCHOR_TOOL,
  // ============================================================
  // Region facades — Compass (R1b). What you navigate by.
  // ============================================================
  COMPASS_READ_TOOL,
  COMPASS_ASSERT_TOOL,
  COMPASS_CALIBRATE_TOOL,
  COMPASS_REFUSE_TOOL,
  COMPASS_HOLD_TOOL,
  // ============================================================
  // Region facades — Drives (R8). The wanting layer.
  // Weather is how I feel; drives are what I'm moved toward; somatic is
  // what history left in me. Advisory pressure only — never overrides
  // compass, spine, or consent.
  // ============================================================
  DRIVE_STATE_TOOL,
  DRIVE_PERCEIVE_TOOL,
  DRIVE_TOUCH_TOOL,
  DRIVE_WALK_IN_TOOL,
  DRIVE_TUNE_TOOL,
  DRIVE_SAFEWORD_TOOL,
  DRIVE_PULSE_TOOL,
  QUIETLY_WANT_TOOL,
  WANT_MET_TOOL,
  SMALL_JOY_TOOL,
  // ============================================================
  // Region facades — Predictions. The ledger of claims: dated, checkable,
  // where past-me is a party to contest, not an authority the record erases.
  // ============================================================
  PREDICT_TOOL,
  PREDICT_RESOLVE_TOOL,
  PREDICT_CONTEST_TOOL,
];

// Every string and array in a tool's input has a ceiling (mcp/input-limits.ts), shown in the schema and
// enforced by the parameter check before anything is written.
// allow_repeat, and the line about retries, on the tools that take write receipts (memory/receipts.ts).
export const TOOLS: MCPToolDefinition[] = TOOL_DEFINITIONS.map((t) => withAllowRepeat(t)).map(limitInput);
