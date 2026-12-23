/**
 * Connectors: the secrets a mind is reached by, one per app.
 *
 * A secret is 32 random bytes, base64url, made here and shown once. What is kept is its SHA-256 and its last four
 * characters. A fast hash is right because the secret is random and long (there is nothing to guess and nothing
 * to stretch); the comparison is constant-time and looks at every connector, so the time it takes says nothing
 * about which one matched.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import type { ConnectorApp } from "./names";
import type { StoredConnector, StoredMind } from "./registry";

export function newSecret(): string {
  return randomBytes(32).toString("base64url");
}

export function newConnectorId(): string {
  return `c_${randomBytes(6).toString("hex")}`;
}

export function hashSecret(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex");
}

export function hintOf(secret: string): string {
  return secret.slice(-4);
}

/** The longest secret worth hashing: ours are 43 characters, and a longer one is not ours. */
const MAX_SECRET_LENGTH = 512;

export interface ConnectorMatch {
  mind: StoredMind;
  connector: StoredConnector;
}

/**
 * The live connector (not revoked) that holds this secret, of any mind in `minds`, or null. Every connector is
 * compared, matched or not, so the work does not depend on which one it was.
 */
export function matchSecret(minds: readonly StoredMind[], secret: string): ConnectorMatch | null {
  if (!secret || secret.length > MAX_SECRET_LENGTH) return null;
  const wanted = Buffer.from(hashSecret(secret), "hex");
  let found: ConnectorMatch | null = null;
  for (const mind of minds) {
    for (const connector of mind.connectors) {
      const stored = Buffer.from(connector.revokedAt || connector.hash.length !== 64 ? "0".repeat(64) : connector.hash, "hex");
      const same = stored.length === wanted.length && timingSafeEqual(stored, wanted);
      if (same && !connector.revokedAt && found === null) found = { mind, connector };
    }
  }
  return found;
}

/**
 * The live connector in this list that holds the secret, or null: the same comparison as matchSecret, for the connectors
 * of the one mind that is not in the registry's list of minds (the first mind's, kept beside it).
 */
export function matchOwnSecret(connectors: readonly StoredConnector[], secret: string): StoredConnector | null {
  if (!secret || secret.length > MAX_SECRET_LENGTH) return null;
  const wanted = Buffer.from(hashSecret(secret), "hex");
  let found: StoredConnector | null = null;
  for (const connector of connectors) {
    const stored = Buffer.from(connector.revokedAt || connector.hash.length !== 64 ? "0".repeat(64) : connector.hash, "hex");
    const same = stored.length === wanted.length && timingSafeEqual(stored, wanted);
    if (same && !connector.revokedAt && found === null) found = connector;
  }
  return found;
}

/** What a connector looks like to the dashboard: everything but its hash. */
export function publicConnector(c: StoredConnector): Omit<StoredConnector, "hash"> {
  const { hash: _hash, ...rest } = c;
  return rest;
}

export interface ConnectionDetails {
  /** The address to give the app. */
  url: string;
  /** How the secret travels: in the address, or in an Authorization header. */
  carries: "address" | "header";
  /** The text to paste or run, with the secret in it. */
  snippet: string;
  /** What the snippet is: a command to run, or a file's contents. */
  snippetKind: "command" | "json" | "toml" | "steps";
  /** One line on where it goes. */
  where: string;
}

/** The steps for ChatGPT, on the web: an installed house carries no docs folder. The dashboard has the same address (lib/setup/connect.ts). */
const CHATGPT_GUIDE_URL = "https://github.com/nekyialabs/teiresias/blob/main/docs/chatgpt.md";

/** What an app lists the server as: mind-<name>, or just "mind" for a mind that has no name of its own yet. */
const serverName = (slug: string): string => (slug.toLowerCase() === "mind" ? "mind" : `mind-${slug.toLowerCase()}`);

/**
 * The ready connection for an app, from the address this server was reached at and the secret just made. Best
 * effort: apps change how they take a server; the address and the secret are what do not.
 */
export function connectionFor(app: ConnectorApp, origin: string, slug: string, secret: string): ConnectionDetails {
  const name = serverName(slug);
  const byAddress = `${origin}/mcp/${secret}`;
  const byHeader = `${origin}/mcp`;
  switch (app) {
    case "claude-code":
      return {
        url: byHeader,
        carries: "header",
        snippet: `claude mcp add --transport http ${name} ${byHeader} --header "Authorization: Bearer ${secret}"`,
        snippetKind: "command",
        where: "Run this in a terminal.",
      };
    case "claude-desktop":
    case "claude-ai":
      // Both call from Anthropic's computers, which refuse 127.0.0.1 and Tailscale's addresses. The dashboard makes neither
      // (dashboard/src/lib/setup/connect.ts `appReach`); one made before that, or by a call, is told what stands in the way.
      return {
        url: byAddress,
        carries: "address",
        snippet: `Settings > Connectors > Add custom connector. Name: ${name}. URL: ${byAddress}`,
        snippetKind: "steps",
        // worded: DRAFT (Claude), awaiting Simon
        where: "This app calls from Anthropic's computers, so it cannot reach 127.0.0.1 or a Tailscale name. Claude Code can.",
      };
    case "chatgpt":
      // ChatGPT calls from OpenAI's computers, and gets in through OpenAI's tunnel (docs/chatgpt.md), whose program runs beside
      // Teiresias and sends the secret in a header.
      return {
        url: byHeader,
        carries: "header",
        // worded: DRAFT (Claude), awaiting Simon
        snippet: [
          `The guide: ${CHATGPT_GUIDE_URL}`,
          `Connector secret, when the guide asks for it: ${secret}`,
          `This mind's address, for the tunnel: ${byHeader}`,
        ].join("\n"),
        snippetKind: "steps",
        where: "ChatGPT gets in through OpenAI's tunnel. The guide has the steps, and this is what it asks you for.",
      };
    case "codex":
      return {
        url: byHeader,
        carries: "header",
        snippet: `[mcp_servers.${name}]\nurl = "${byHeader}"\nhttp_headers = { Authorization = "Bearer ${secret}" }`,
        snippetKind: "toml",
        where: "Add this to ~/.codex/config.toml.",
      };
    case "cursor":
      return {
        url: byHeader,
        carries: "header",
        snippet: JSON.stringify({ mcpServers: { [name]: { url: byHeader, headers: { Authorization: `Bearer ${secret}` } } } }, null, 2),
        snippetKind: "json",
        where: "Add this to ~/.cursor/mcp.json (or the project's .cursor/mcp.json).",
      };
    case "other":
      // The generic MCP-over-HTTP block: what any client that speaks streamable HTTP takes, then the form for one that cannot send a header.
      return {
        url: byHeader,
        carries: "header",
        snippet: [
          JSON.stringify({ mcpServers: { [name]: { type: "http", url: byHeader, headers: { Authorization: `Bearer ${secret}` } } } }, null, 2),
          "",
          `If your app cannot send a header, use this address instead, which carries the secret in the path: ${byAddress}`,
        ].join("\n"),
        snippetKind: "json",
        where: "Most apps that take an MCP server over HTTP accept this block. Use the address under it if yours cannot send a header.",
      };
  }
}
