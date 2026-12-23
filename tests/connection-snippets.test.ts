// The ready-made connection for each app (src/minds/connectors.ts `connectionFor`): the address it uses is the house's
// own, whatever name the request came to, and the secret travels the way that app takes it: in a header, or in the path.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";

import { CHATGPT_GUIDE_URL } from "../dashboard/src/lib/setup/connect";
import { connectionFor, hashSecret, matchOwnSecret, newConnectorId, newSecret } from "../src/minds/connectors";
import { CONNECTOR_APPS, type ConnectorApp } from "../src/minds/names";
import type { StoredConnector } from "../src/minds/registry";

const ORIGINS = ["http://localhost:8797", "http://127.0.0.1:8797", "https://mind.example.ts.net", "http://192.168.1.20:9000"];
const SECRET = "s3cret-for-the-snippet-tests-0123456789abcdef";

const HEADER_APPS: ConnectorApp[] = ["claude-code", "codex", "cursor", "other"];
const ADDRESS_APPS: ConnectorApp[] = ["claude-desktop", "claude-ai"];

test("every app the guide offers has a connection (and so does every other app a connector can be for)", () => {
  assert.deepEqual([...HEADER_APPS, ...ADDRESS_APPS, "chatgpt"].sort(), [...CONNECTOR_APPS].sort(), "ChatGPT has its own test: its tunnel sends the header");
  for (const app of CONNECTOR_APPS) {
    const c = connectionFor(app, ORIGINS[0], "CORIN", SECRET);
    assert.ok(c.snippet.length > 20 && c.where.length > 10, app);
  }
});

test("an app that takes the secret in a header gets the plain /mcp address, and the secret only in an Authorization: Bearer header", () => {
  for (const origin of ORIGINS) {
    for (const app of HEADER_APPS) {
      const c = connectionFor(app, origin, "CORIN", SECRET);
      assert.equal(c.carries, "header", app);
      assert.equal(c.url, `${origin}/mcp`, `${app} at ${origin}`);
      assert.equal(c.url.includes(SECRET), false, "the secret is not in the address it is told to call");
      assert.ok(c.snippet.includes(`${origin}/mcp`), `${app} names the address`);
      assert.ok(c.snippet.includes(`Bearer ${SECRET}`), `${app} sends it as a bearer`);
    }
  }
});

test("an app that takes the address alone gets the secret in the path, and no header to set", () => {
  for (const origin of ORIGINS) {
    for (const app of ADDRESS_APPS) {
      const c = connectionFor(app, origin, "CORIN", SECRET);
      assert.equal(c.carries, "address", app);
      assert.equal(c.url, `${origin}/mcp/${SECRET}`, `${app} at ${origin}`);
      assert.ok(c.snippet.includes(c.url), `${app}'s steps give the whole address`);
      assert.equal(/Authorization|Bearer/.test(c.snippet), false, `${app} has no header to set`);
    }
  }
});

test("Claude Code: one command to paste, the server named for the mind, over HTTP", () => {
  const c = connectionFor("claude-code", "https://mind.example.ts.net", "WREN", SECRET);
  assert.equal(c.snippetKind, "command");
  assert.equal(c.snippet, `claude mcp add --transport http mind-wren https://mind.example.ts.net/mcp --header "Authorization: Bearer ${SECRET}"`);
});

test("Claude Desktop and claude.ai: where in the app to go, and that they cannot reach an address that is only on this computer", () => {
  const desktop = connectionFor("claude-desktop", "https://mind.example.ts.net", "WREN", SECRET);
  const web = connectionFor("claude-ai", "https://mind.example.ts.net", "WREN", SECRET);
  for (const c of [desktop, web]) {
    assert.equal(c.snippetKind, "steps");
    assert.match(c.snippet, /^Settings > Connectors > Add custom connector/);
    assert.ok(c.snippet.includes("mind-wren"));
    assert.match(c.where, /cannot reach 127\.0\.0\.1 or a Tailscale name/);
  }
});

test("ChatGPT: the guide to OpenAI's tunnel, which is in the repository, and the secret and address it asks for", () => {
  const c = connectionFor("chatgpt", "http://127.0.0.1:8797", "WREN", SECRET);
  assert.equal(c.snippetKind, "steps");
  assert.ok(c.snippet.includes(CHATGPT_GUIDE_URL), "the server and the dashboard name the same guide");
  assert.ok(existsSync(CHATGPT_GUIDE_URL.split("/blob/main/")[1]));
  assert.ok(c.snippet.includes(SECRET));
  assert.equal(c.url, "http://127.0.0.1:8797/mcp", "the secret goes in a header, not in the address");
});

test("the generic block is JSON any HTTP MCP client takes, with the address-only form below it for one that cannot send a header", () => {
  const origin = "https://mind.example.ts.net";
  const c = connectionFor("other", origin, "WREN", SECRET);
  assert.equal(c.snippetKind, "json");
  const [block, tail] = c.snippet.split("\n\n");
  const parsed = JSON.parse(block);
  assert.deepEqual(parsed, { mcpServers: { "mind-wren": { type: "http", url: `${origin}/mcp`, headers: { Authorization: `Bearer ${SECRET}` } } } });
  assert.ok(tail.includes(`${origin}/mcp/${SECRET}`));
});

test("Cursor's block is JSON a file can hold, and Codex's is TOML with the same address and header", () => {
  const cursor = connectionFor("cursor", "https://m.example", "WREN", SECRET);
  assert.deepEqual(JSON.parse(cursor.snippet), { mcpServers: { "mind-wren": { url: "https://m.example/mcp", headers: { Authorization: `Bearer ${SECRET}` } } } });
  const codex = connectionFor("codex", "https://m.example", "WREN", SECRET);
  assert.equal(codex.snippetKind, "toml");
  assert.match(codex.snippet, /^\[mcp_servers\.mind-wren\]\nurl = "https:\/\/m\.example\/mcp"\nhttp_headers = \{ Authorization = "Bearer /);
});

test("a connector's secret is found by its hash only: the one held, no other string, nothing once it is revoked", () => {
  const secret = newSecret();
  const live: StoredConnector = { id: newConnectorId(), app: "claude-code", label: "Claude Code", hash: hashSecret(secret), hint: secret.slice(-4), createdAt: "2026-11-01T00:00:00.000Z", lastUsedAt: null, revokedAt: null };
  const other: StoredConnector = { ...live, id: newConnectorId(), hash: hashSecret(newSecret()) };
  assert.equal(matchOwnSecret([other, live], secret)?.id, live.id);
  assert.equal(matchOwnSecret([other, live], `${secret}x`), null);
  assert.equal(matchOwnSecret([other, live], ""), null);
  assert.equal(matchOwnSecret([other, live], "x".repeat(600)), null);
  assert.equal(matchOwnSecret([{ ...live, revokedAt: "2026-11-01T01:00:00.000Z", hash: "" }], secret), null);
  assert.equal(JSON.stringify(live).includes(secret), false, "the record holds a hash, not the secret");
});
