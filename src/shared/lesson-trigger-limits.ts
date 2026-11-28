/**
 * The sizes lesson triggers are held to (docs/cue.md, "Lesson triggers"; migration 0020). They live in shared/constants.ts (a voice file may import only
 * the leaves, tests/voice-imports.test.ts); this file names them for the code that checks.
 */

export {
  LESSON_TRIGGER_PATTERN_MAX,
  LESSON_TRIGGER_KNOWN_MAX,
  LESSON_TRIGGER_KNOWN_VALUE_MAX,
  LESSON_TRIGGERS_MAX,
  LESSON_TRIGGER_REASON_MAX,
  LESSON_TRIGGER_FIRED_KEEP_DAYS,
  LESSON_TRIGGER_FIRED_CAP,
  LESSON_TRIGGER_BODY_MAX,
} from "./constants";
