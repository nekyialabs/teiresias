import assert from "node:assert/strict";
import test from "node:test";

import { parseLocalRuntimeConfig } from "../src/local/config";
import { buildLocalEnv } from "../src/local/env";
import { resolveTenantEnv, tenantSlugs } from "../src/tenant";

test("an empty tenant roster means Corin only", () => {
  assert.deepEqual(tenantSlugs({ TENANT_SLUGS: "" } as never), []);
  assert.deepEqual(tenantSlugs({} as never), []);
});

test("local runtime defaults to the reserved Mind port", () => {
  const config = parseLocalRuntimeConfig({
    BASE_MIND_SLUG: "CORIN",
    MIND_CORIN_DATABASE: "mind_corin",
    MIND_CORIN_USER: "mind_corin_app",
    MIND_CORIN_PASSWORD: "corin-password",
    MIND_API_KEY: "example-api-key-for-test",
  });

  assert.equal(config.port, 8797);
});

test("local config maps isolated Postgres credentials for Corin and configured tenants", () => {
  const config = parseLocalRuntimeConfig({
    LOCAL_MIND_HOST: "127.0.0.1",
    LOCAL_MIND_PORT: "8787",
    LOCAL_MIND_DATA_DIR: "/srv/teiresias",
    TENANT_SLUGS: "LINNET",
    BASE_MIND_SLUG: "CORIN",
    MIND_CORIN_DATABASE: "mind_corin",
    MIND_CORIN_USER: "mind_corin_app",
    MIND_CORIN_PASSWORD: "sim@on/password",
    MIND_API_KEY: "example-api-key-for-test",
    MCP_CONNECTOR_SECRET: "corin-connector-for-test",
    MIND_LINNET_DATABASE: "mind_linnet",
    MIND_LINNET_USER: "mind_linnet_app",
    MIND_LINNET_PASSWORD: "linnet password",
    LINNET_MIND_API_KEY: "linnet-api-key-for-test",
    LINNET_MCP_CONNECTOR_SECRET: "linnet-connector-for-test",
  });

  assert.equal(config.host, "127.0.0.1");
  assert.equal(config.port, 8787);
  assert.equal(config.dataDir, "/srv/teiresias");
  assert.deepEqual(
    config.minds.map(({ slug }) => slug),
    ["CORIN", "LINNET"],
  );
  assert.equal(
    config.minds[0].databaseUrl,
    "postgresql://mind_corin_app:sim%40on%2Fpassword@127.0.0.1:5432/mind_corin",
  );
  assert.equal(config.minds[0].apiKey, "example-api-key-for-test");
  assert.equal(config.minds[0].connectorSecret, "corin-connector-for-test");
  assert.equal(
    config.minds[1].databaseUrl,
    "postgresql://mind_linnet_app:linnet%20password@127.0.0.1:5432/mind_linnet",
  );
  assert.equal(config.minds[1].apiKey, "linnet-api-key-for-test");
  assert.equal(config.minds[1].connectorSecret, "linnet-connector-for-test");
});

test("local env preserves connector-selected database and storage isolation", () => {
  const config = parseLocalRuntimeConfig({
    LOCAL_MIND_DATA_DIR: "/srv/teiresias",
    TENANT_SLUGS: "LINNET",
    BASE_MIND_SLUG: "CORIN",
    MIND_CORIN_DATABASE: "mind_corin",
    MIND_CORIN_USER: "mind_corin_app",
    MIND_CORIN_PASSWORD: "corin-password",
    MIND_API_KEY: "example-api-key-for-test",
    MCP_CONNECTOR_SECRET: "corin-connector-for-test",
    MIND_LINNET_DATABASE: "mind_linnet",
    MIND_LINNET_USER: "mind_linnet_app",
    MIND_LINNET_PASSWORD: "linnet-password",
    LINNET_MIND_API_KEY: "linnet-api-key-for-test",
    LINNET_MCP_CONNECTOR_SECRET: "linnet-connector-for-test",
  });
  const env = buildLocalEnv(config, {});

  const corinConnection = env.POSTGRES.connectionString;
  const linnetEnv = resolveTenantEnv(
    new Request("https://mind.example/mcp/linnet-connector-for-test"),
    env,
  );

  assert.match(corinConnection, /\/mind_corin$/);
  assert.match(linnetEnv.POSTGRES.connectionString, /\/mind_linnet$/);
  assert.notEqual(linnetEnv.POSTGRES, env.POSTGRES);
  assert.notEqual(linnetEnv.IMAGES, env.IMAGES);
  assert.equal(linnetEnv.MIND_API_KEY, "linnet-api-key-for-test");
});

test("local config rejects credentials shared by multiple tenants", () => {
  const base = {
    TENANT_SLUGS: "LINNET",
    BASE_MIND_SLUG: "CORIN",
    MIND_CORIN_DATABASE: "mind_corin",
    MIND_CORIN_USER: "mind_corin_app",
    MIND_CORIN_PASSWORD: "corin-password",
    MIND_API_KEY: "example-api-key-for-test",
    MCP_CONNECTOR_SECRET: "corin-connector-for-test",
    MIND_LINNET_DATABASE: "mind_linnet",
    MIND_LINNET_USER: "mind_linnet_app",
    MIND_LINNET_PASSWORD: "linnet-password",
    LINNET_MIND_API_KEY: "linnet-api-key-for-test",
    LINNET_MCP_CONNECTOR_SECRET: "linnet-connector-for-test",
  };

  assert.throws(
    () => parseLocalRuntimeConfig({ ...base, LINNET_MIND_API_KEY: base.MIND_API_KEY }),
    /duplicate authorization credential/i,
  );
  assert.throws(
    () => parseLocalRuntimeConfig({ ...base, LINNET_MCP_CONNECTOR_SECRET: base.MCP_CONNECTOR_SECRET }),
    /duplicate authorization credential/i,
  );
  assert.throws(
    () => parseLocalRuntimeConfig({ ...base, LINNET_MCP_CONNECTOR_SECRET: base.MIND_API_KEY }),
    /duplicate authorization credential/i,
  );
  assert.throws(
    () => parseLocalRuntimeConfig({ ...base, MCP_CONNECTOR_SECRET: base.MIND_API_KEY }),
    /duplicate authorization credential/i,
  );
  assert.throws(
    () => parseLocalRuntimeConfig({ ...base, ADMIN_KEY: base.MIND_API_KEY }),
    /duplicate authorization credential/i,
  );
});
