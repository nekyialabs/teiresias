import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { createFileStore } from "../src/local/file-store";

test("filesystem image bucket round-trips objects and metadata", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "mind-file-store-"));
  try {
    const bucket = createFileStore(root);
    await bucket.put("20260901/example.png", new Uint8Array([1, 2, 3, 4]), {
      httpMetadata: { contentType: "image/png" },
    });

    const object = await bucket.get("20260901/example.png");
    assert.ok(object);
    assert.deepEqual(Array.from(new Uint8Array(await object.arrayBuffer())), [1, 2, 3, 4]);
    assert.equal(object.httpMetadata?.contentType, "image/png");

    const listing = await bucket.list({ prefix: "20260901/" });
    assert.deepEqual(listing.objects.map(({ key }) => key), ["20260901/example.png"]);

    await bucket.delete("20260901/example.png");
    assert.equal(await bucket.get("20260901/example.png"), null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
