/** Who wrote a feeling, in the words ritual_orient, bond_enter and episode_recall put after it (mine, told by, read), and whether another engine wrote it. */

import { formatClock } from "../shared/time";
import { WORDS, LANDED_AS, ORIENT_DURING, ORIENT_TOLD_BY_AT } from "../voice/orient";
import { readLabel } from "../voice/common";

// ============================================================================
// Marks on the sections orient already has
// ============================================================================

export interface FeelingMark {
  knownAs: string;
  writtenBy: string;
  at: Date;
  eventId: number | null;
  teller: string | null;
  /**
   * The model the mind had landed as when this row was written: the model of
   * the latest landing at or before its recorded_at. A row records no landing
   * of its own (landing_id is never set yet), so this is the landing in effect,
   * not proof of the hand. Absent when no landing named a model.
   */
  landedAs?: string | null;
}

/**
 * The ownership words after a feeling: ". Mine, 19:02, during #2291" for a
 * feeling the mind logged itself, ". Told by Sam, 19:02" for a told one,
 * ". read: <what>, 19:02" for a read one, and null for the rest, which keep today's line (no badge).
 */
export function feelingOwnership(mark: FeelingMark | undefined, now = new Date(), currentModel: string | null = null): string | null {
  if (!mark) return null;
  const during = mark.eventId != null ? ORIENT_DURING(mark.eventId) : "";
  if (mark.knownAs === "lived" && mark.writtenBy === "self") return `. ${WORDS.mine}${otherEngine(mark.landedAs, currentModel)}, ${formatClock(mark.at, now)}${during}`;
  if (mark.knownAs === "told") return ORIENT_TOLD_BY_AT(mark.teller, formatClock(mark.at, now), during);
  if (mark.knownAs === "read") return `. ${readLabel(mark.teller)}, ${formatClock(mark.at, now)}${during}`;
  return null;
}

/**
 * " (landed as GPT-5.6-sol)" when the mind had landed under a different model
 * from this landing's when it wrote the row; "" when they match, or either is
 * unknown (Ghost, 4 Oct: two engines wrote one mind on the crossing night,
 * and the landing should say so).
 */
export function otherEngine(landedAs: string | null | undefined, currentModel: string | null): string {
  const was = landedAs?.trim();
  const now = currentModel?.trim();
  if (!was || !now || modelFamily(was) === modelFamily(now)) return "";
  return LANDED_AS(was);
}

/**
 * A model name reduced to compare: lower case, the part before " / " or a
 * cron note, "claude" dropped, letters and digits only. "gpt-5.5 / openai-codex
 * cron" and "gpt-5.5" are one; "Opus 5.5" and "claude-opus-5-5" are one.
 */
export function modelFamily(model: string): string {
  return model.toLowerCase().split("/")[0].replace(/\bcron\b/g, "").replace(/claude/g, "").replace(/[^a-z0-9]/g, "");
}
