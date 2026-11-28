/**
 * spine_diff: the spine set beside what the mind has lived. Read-only.
 *
 * Idea: mnemos's "identity diff" (Apache-2.0); see memory/identity-diff.ts for how it is read and what counts.
 *
 * Listed for every mind, answered for every mind, but it does something only for a mind with identity_diff on
 * (mind_settings, off unless stored true). Off, it says so, says the mind can turn it on, and reads nothing.
 * On, it writes nothing either: no identity row, no self change, no proposal, no score. The daemon's readings,
 * dreams and consolidations are left out of every judgement and only counted (the daemon proposes, the mind
 * decides: a reading of the daemon's cannot vouch for what the mind has lived).
 */

import type { MCPToolDefinition, Env } from "../../types";
import { readMindFlag } from "../../shared/mind-settings";
import { oneLine } from "../../shared/text";
import {
  DEFAULT_QUIET_DAYS, MAX_QUIET_DAYS, MAX_ROWS, MIN_QUIET_DAYS, readIdentityDiff, type Bearing, type IdentityDiff, type RowReading,
} from "../../memory/identity-diff";
import {
  SPINE_DIFF_CAPPED, SPINE_DIFF_DESCRIPTION, SPINE_DIFF_EMPTY, SPINE_DIFF_HEADING, SPINE_DIFF_HOW, SPINE_DIFF_MEMORY,
  SPINE_DIFF_NONE_STALE, SPINE_DIFF_NO_SUPPORT, SPINE_DIFF_NOT_LATELY, SPINE_DIFF_UNREAD, SPINE_DIFF_NO_WORDS, SPINE_DIFF_OFF, SPINE_DIFF_PARAMS,
  SPINE_DIFF_QUIET_MIND, SPINE_DIFF_ROW, SPINE_DIFF_SCOPE, SPINE_DIFF_SET_ASIDE, SPINE_DIFF_STALE_HEADING, SPINE_DIFF_STALE_ROW,
  SPINE_DIFF_STOPPED, SPINE_DIFF_SUPPORT, SPINE_DIFF_TENSION, SPINE_DIFF_THEME_ROW, SPINE_DIFF_THEMES_HEADING,
  SPINE_DIFF_THEMES_NONE, SPINE_DIFF_TOO_NEW, SPINE_DIFF_WORDS_AND_MEANING, SPINE_DIFF_WORDS_DOWN, SPINE_DIFF_WORDS_ONLY,
} from "../../voice/identity-diff";

export const SPINE_DIFF_TOOL: MCPToolDefinition = {
  name: "spine_diff",
  description: SPINE_DIFF_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      section: { type: "string", description: SPINE_DIFF_PARAMS.section },
      quiet_days: { type: "number", description: SPINE_DIFF_PARAMS.quiet_days, minimum: MIN_QUIET_DAYS, maximum: MAX_QUIET_DAYS },
    },
    required: [],
  },
};

/** The switch that turns it on, in mind_settings and in the house's list of switches. */
export const IDENTITY_DIFF_SWITCH = "identity_diff";

export async function handleSpineDiff(env: Env, params: Record<string, unknown>): Promise<string> {
  if (!(await readMindFlag(env, IDENTITY_DIFF_SWITCH))) return SPINE_DIFF_OFF;
  const section = typeof params.section === "string" && params.section.trim() ? params.section.trim() : undefined;
  const quietDays = typeof params.quiet_days === "number" && Number.isFinite(params.quiet_days) ? params.quiet_days : DEFAULT_QUIET_DAYS;
  return renderDiff(await readIdentityDiff(env, { section, quietDays }), section);
}

function whenText(days: number): string {
  return days === 0 ? "today" : days === 1 ? "1 day ago" : `${days} days ago`;
}

function memoryText(b: Bearing, now: number): string {
  return SPINE_DIFF_MEMORY(b.kind, b.id, oneLine(b.text, 140), whenText(Math.max(0, Math.floor((now - b.at.getTime()) / 86_400_000))));
}

function rowText(r: RowReading, d: IdentityDiff, now: number): string {
  let out = SPINE_DIFF_ROW(r.section, oneLine(r.content, 160), `written ${whenText(r.ageDays)}`);
  if (r.noWords) return out + SPINE_DIFF_NO_WORDS;
  if (r.unread) return out + SPINE_DIFF_UNREAD;
  if (r.support) out += SPINE_DIFF_SUPPORT(memoryText(r.support, now), r.supportCount - 1);
  else out += SPINE_DIFF_NO_SUPPORT(r.searchFull);
  if (r.tension) out += SPINE_DIFF_TENSION(memoryText(r.tension, now), r.tensionCount - 1);
  if (r.stale) out += SPINE_DIFF_NOT_LATELY(r.lastBearingDays, d.quietDays, r.searchFull);
  else if (r.tooNew && !r.support) out += SPINE_DIFF_TOO_NEW(d.quietDays);
  return out;
}

function renderDiff(d: IdentityDiff, section: string | undefined): string {
  if (!d.totalRows) return SPINE_DIFF_EMPTY(section);
  const now = Date.now();
  let out = SPINE_DIFF_HEADING;
  out += `${d.mode === "words" ? SPINE_DIFF_WORDS_ONLY : d.mode === "words+meaning" ? SPINE_DIFF_WORDS_AND_MEANING : SPINE_DIFF_WORDS_DOWN}\n`;
  out += `${SPINE_DIFF_SCOPE(d.rows.length, d.totalRows, d.quietDays)}\n`;
  if (d.setAside) out += `${SPINE_DIFF_SET_ASIDE(d.setAside)}\n`;
  if (d.quietMind) out += `${SPINE_DIFF_QUIET_MIND(d.quietDays)}\n`;
  if (d.capped) out += `${SPINE_DIFF_CAPPED(MAX_ROWS, d.totalRows)}\n`;
  if (d.stoppedAfter !== null) out += `${SPINE_DIFF_STOPPED(d.stoppedAfter, d.totalRows)}\n`;
  out += "\n";
  for (const r of d.rows) out += rowText(r, d, now);

  const stale = d.rows.filter((r) => r.stale);
  if (stale.length) {
    out += SPINE_DIFF_STALE_HEADING(stale.length);
    for (const r of stale) out += SPINE_DIFF_STALE_ROW(r.section, r.lastBearingDays, r.searchFull);
  } else if (!d.quietMind && d.rows.length) {
    out += SPINE_DIFF_NONE_STALE;
  }

  if (d.themes.length) {
    out += SPINE_DIFF_THEMES_HEADING(d.themes.length);
    for (const t of d.themes) out += SPINE_DIFF_THEME_ROW(t.word, t.with, t.memories, t.days, t.lastDays, t.example);
  } else {
    out += SPINE_DIFF_THEMES_NONE;
  }
  return out + SPINE_DIFF_HOW;
}
