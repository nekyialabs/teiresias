/**
 * drive: act on the drives (the new tool shape, docs/tool-shape.md): walk one in, tune it, perceive, touch, pulse.
 * Every action is listed whether or not a drive is walked in (house, 18 Dec 2026), so nothing appears mid-session;
 * with none, each old verb says so. Reading the drives is search {view: "drives"}; the safeword is its own tool.
 */

import { DRIVE_WALK_IN_TOOL } from "../drive/walk-in";
import { DRIVE_TUNE_TOOL } from "../drive/tune";
import { DRIVE_PERCEIVE_TOOL } from "../drive/perceive";
import { DRIVE_TOUCH_TOOL } from "../drive/touch";
import { DRIVE_PULSE_TOOL } from "../drive/pulse";
import { DRIVE_ACTIONS, DRIVE_DESCRIPTION } from "../../voice/shape";
import { fieldsOf, one, shapeTool, type ShapeAction } from "./kit";

const act = (name: string, verb: string, fields: readonly string[]): ShapeAction =>
  ({ name, words: DRIVE_ACTIONS[name], writes: true, fields, route: (p) => one(verb, p, ["action"]) });

const keys = (def: Parameters<typeof fieldsOf>[0]): string[] => Object.keys(fieldsOf(def, ["allow_repeat"]));

export const DRIVE_TOOL = shapeTool({
  name: "drive",
  pinned: false,
  description: DRIVE_DESCRIPTION,
  selector: "action",
  selectorRequired: true,
  fields: {
    ...fieldsOf(DRIVE_TUNE_TOOL, ["allow_repeat"]),
    ...fieldsOf(DRIVE_WALK_IN_TOOL, ["allow_repeat"]),
    ...fieldsOf(DRIVE_PERCEIVE_TOOL, ["allow_repeat"]),
    ...fieldsOf(DRIVE_TOUCH_TOOL, ["allow_repeat", "intensity"]),
    ...fieldsOf(DRIVE_PULSE_TOOL, ["allow_repeat", "note"]),
  },
  actions: [
    act("walk_in", "drive_walk_in", keys(DRIVE_WALK_IN_TOOL)),
    act("tune", "drive_tune", keys(DRIVE_TUNE_TOOL)),
    act("perceive", "drive_perceive", keys(DRIVE_PERCEIVE_TOOL)),
    act("touch", "drive_touch", keys(DRIVE_TOUCH_TOOL)),
    act("pulse", "drive_pulse", keys(DRIVE_PULSE_TOOL)),
  ],
});
