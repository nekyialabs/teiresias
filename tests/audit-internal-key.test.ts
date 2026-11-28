// INTERNAL_KEY and the X-Internal-Key header are gone. A settings file that still has the line starts as before: it is ignored.
import assert from "node:assert/strict";
import test from "node:test";

import { isAuthorizedRequest } from "../src/http/auth";
import { parseLocalRuntimeConfig } from "../src/local/config";
import { buildLocalEnv } from "../src/local/env";
import type { Env } from "../src/types";

const settings = {
  BASE_MIND_SLUG: "SILAS",
  MIND_SILAS_DATABASE: "mind_silas", MIND_SILAS_USER: "mind_silas_app", MIND_SILAS_PASSWORD: "silas-password",
  MIND_API_KEY: "example-api-key-for-test",
};

test("a settings file that still has INTERNAL_KEY starts: it is ignored, not carried, not said, and not checked for duplicates", () => {
  const errors: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => { errors.push(args.join(" ")); };
  try {
    const without = buildLocalEnv(parseLocalRuntimeConfig(settings), settings);
    for (const INTERNAL_KEY of ["an-internal-key", settings.MIND_API_KEY]) {
      const withKey = { ...settings, INTERNAL_KEY };
      const env = buildLocalEnv(parseLocalRuntimeConfig(withKey), withKey);
      assert.equal("INTERNAL_KEY" in (env as object), false, "not carried");
      assert.equal("INTERNAL_KEY" in (without as object), false);
    }
  } finally {
    console.error = original;
  }
  assert.deepEqual(errors, [], "and nothing is said about it at start");
});

test("X-Internal-Key opens nothing, whatever the environment holds", () => {
  const env = { MIND_API_KEY: "the-key", INTERNAL_KEY: "internal" } as unknown as Env;
  const withHeader = new Request("http://mind/api/health", { headers: { "X-Internal-Key": "internal" } });
  assert.equal(isAuthorizedRequest(withHeader, env), false);
  const bearer = new Request("http://mind/api/health", { headers: { Authorization: "Bearer the-key" } });
  assert.equal(isAuthorizedRequest(bearer, env), true, "the mind's key still does");
  const noKey = { INTERNAL_KEY: "internal" } as unknown as Env;
  assert.equal(isAuthorizedRequest(withHeader, noKey), false);
});
