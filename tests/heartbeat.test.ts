// Review 2026-09-29 item 2: the heartbeat the check timer reads.
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { writeHeartbeat } from "../src/local/heartbeat";

test("heartbeat: the time of the tick, in LOCAL_MIND_DATA_DIR, replaced in place, no temp file left", async () => {
  const dir = await mkdtemp(join(tmpdir(), "teiresias-heartbeat-"));
  try {
    const path = await writeHeartbeat(dir, new Date("2026-10-02T10:00:00Z"));
    assert.equal(path, join(dir, "heartbeat"));
    await writeHeartbeat(dir, new Date("2026-10-02T10:30:00Z"));
    assert.equal(await readFile(path, "utf8"), "2026-10-02T10:30:00.000Z\n");
    assert.deepEqual(await readdir(dir), ["heartbeat"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("heartbeat: a missing data directory is made", async () => {
  const dir = await mkdtemp(join(tmpdir(), "teiresias-heartbeat-"));
  try {
    const path = await writeHeartbeat(join(dir, "nested"), new Date("2026-10-02T10:00:00Z"));
    assert.equal(await readFile(path, "utf8"), "2026-10-02T10:00:00.000Z\n");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
