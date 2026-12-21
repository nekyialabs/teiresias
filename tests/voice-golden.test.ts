// The rarer sentences of src/voice, held to the bytes they had before the wording
// moved out of the tools. The common ones are pinned by the tool tests that read
// them; these are the paths no other test reaches (a refusal almost never made, a
// line a mind sees once in a long while). If one of these changes on purpose,
// change it here too, and say whose words the new ones are.
import test from "node:test";
import assert from "node:assert/strict";

import { AGEING_HEALTH_UNREAD } from "../src/voice/ageing";
import { ARCHIVE_REASON_PARAM } from "../src/voice/archive";
import { BOND_RELATED } from "../src/voice/bonds";
import { PARAM_REQUIRED } from "../src/voice/common";
import { SELF_ALREADY_HERE } from "../src/voice/compass";
import { DREAM_DISCARD_NEEDS } from "../src/voice/dreams";
import { DRIVES_NOTE_NL } from "../src/voice/drives";
import { RECALL_TELLER_UNKNOWN } from "../src/voice/episodes";
import { GRAPH_CLOSE_REASON_PARAM } from "../src/voice/graph";
import { GROUND_HERE } from "../src/voice/ground";
import { HEALTH_DORMANCY_NEVER } from "../src/voice/health";
import { LESSON_EVIDENCE_BAD_ID } from "../src/voice/lessons";
import { VOCAB_KEPT_ENDING, VOCAB_STOPPED_PARTWAY, WRITE_OBSERVATION_NOT_TEXT } from "../src/voice/memory";
import { BY_HAND_LINE } from "../src/voice/night";
import { ORGAN_LIST_TOOL_DESCRIPTION } from "../src/voice/organs";
import { PREDICT_OPEN_HEADING } from "../src/voice/predict";
import { ALLOW_REPEAT_DESCRIPTION, RECEIPT_FAILED_KEPT } from "../src/voice/receipts";
import { TEND_PROXIMITY_REASON } from "../src/voice/tend";
import { THREAD_DEDUPE_LIKE } from "../src/voice/threads";
import { WEATHER_WORDS_NONE } from "../src/voice/weather";

test("the rarer sentences of the voice are what they were", () => {
  assert.equal(AGEING_HEALTH_UNREAD, "Ageing:        not read just now");
  assert.equal(ARCHIVE_REASON_PARAM, "For keep (required) and let_go (optional): your reason, one line, at most 200 characters");
  assert.equal(GRAPH_CLOSE_REASON_PARAM, "For close (required): why it is closed, one line, at most 200 characters");
  assert.equal(BOND_RELATED("Tova, Ray"), "**Related to:** Tova, Ray");
  assert.equal(PARAM_REQUIRED("body", "name"), "body.name is required");
  assert.equal(SELF_ALREADY_HERE(", a person"), "already here, a person");
  assert.equal(
    DREAM_DISCARD_NEEDS,
    "tend {action: \"reject\"} needs `observation_id`. Orphan archive and proposal rejection both moved to tend.",
  );
  assert.equal(DRIVES_NOTE_NL("held for the night"), "\n  note: held for the night");
  assert.equal(RECALL_TELLER_UNKNOWN, "someone not recorded");
  assert.equal(GROUND_HERE, "\n**Ground here.**\n");
  assert.equal(HEALTH_DORMANCY_NEVER, "Dormancy:       no tool use on record, so never counted dormant");
  assert.equal(LESSON_EVIDENCE_BAD_ID, "id must be a row id");
  assert.equal(
    VOCAB_KEPT_ENDING("s", "3, 4", 2),
    "Observation ids 3, 4 were kept before it; nothing after them was written.",
  );
  assert.equal(
    VOCAB_KEPT_ENDING("", "3", 1),
    "Observation id 3 was kept before it; nothing after it was written.",
  );
  assert.equal(
    VOCAB_STOPPED_PARTWAY("s", "3, 4", 2),
    "it stopped partway. Observation ids 3, 4 were kept before it; nothing after them was written. Add the rest again.",
  );
  assert.equal(
    VOCAB_STOPPED_PARTWAY("", "3", 1),
    "it stopped partway. Observation id 3 was kept before it; nothing after it was written. Add the rest again.",
  );
  assert.equal(
    RECEIPT_FAILED_KEPT([41, 42]),
    "This exact call stopped partway before. Observation ids 41, 42 were kept and nothing after them was written; nothing new was added now. Send only what's left, as a new call.",
  );
  assert.equal(
    RECEIPT_FAILED_KEPT([41]),
    "This exact call stopped partway before. Observation id 41 was kept and nothing after it was written; nothing new was added now. Send only what's left, as a new call.",
  );
  assert.equal(
    WRITE_OBSERVATION_NOT_TEXT(2),
    "Error: observation 2 is empty or is not text. Each one needs words of its own. Nothing was written.",
  );
  assert.equal(BY_HAND_LINE("http", 4), "moved by hand (http): 4");
  assert.equal(
    ORGAN_LIST_TOOL_DESCRIPTION("garden", "ledger", "the beds", "Reads the newest entries."),
    "[Grown organ garden, ledger: the beds] Reads the newest entries.",
  );
  assert.equal(PREDICT_OPEN_HEADING(3, 0), "=== OPEN PREDICTIONS — oldest first (3) ===\n");
  assert.equal(PREDICT_OPEN_HEADING(3, 2), "=== OPEN PREDICTIONS — oldest first (3, 2 overdue) ===\n");
  assert.equal(
    ALLOW_REPEAT_DESCRIPTION,
    "Write this again on purpose. Without it, the same call repeated within 10 minutes is taken for a retry and not written twice.",
  );
  assert.equal(
    TEND_PROXIMITY_REASON("Tova", 5, "Ray", 7, 12),
    "Entity proximity: Tova (5 obs) and Ray (7 obs) — 12 combined observations, no existing relation",
  );
  assert.equal(THREAD_DEDUPE_LIKE("t-1"), "This looks like thread t-1");
  assert.equal(
    WEATHER_WORDS_NONE("=== YOUR WORDS (0) ===\n"),
    "=== YOUR WORDS (0) ===\nNone yet. shape {action: \"word_add\", term, valence, arousal} teaches one.",
  );
});
