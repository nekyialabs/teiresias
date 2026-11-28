/**
 * Step 7 (and the last step of Add a mind): letting an AI app in. The page makes a connector for the app the person
 * picks (POST /api/admin/minds/<slug>/connectors); the answer holds the secret once and the ready snippet for that
 * app (src/minds/connectors.ts `connectionFor`). The secret is held in lib/views/settings.ts `SecretState` between that
 * answer and the person saying they have it, and is gone after.
 *
 * Whether the app has called is read from the mind's connectors (a connector's `lastUsedAt` moves when the app calls),
 * so "waiting for the first call" turns to "connected" without anything in the browser remembering.
 *
 * Pure (tests/dashboard-setup.test.ts).
 */

import type { ConnectorRow } from "../views/settings";

/** The apps offered, in the order of the design's tabs. The id is the server's connector app. */
export const CONNECT_APPS = [
  { app: "claude-desktop", label: "Claude Desktop" },
  { app: "claude-code", label: "Claude Code" },
  { app: "claude-ai", label: "Claude.ai" },
  { app: "chatgpt", label: "ChatGPT" },
  { app: "other", label: "Another MCP app" },
] as const;

export type ConnectApp = (typeof CONNECT_APPS)[number]["app"];

export const isConnectApp = (app: string): app is ConnectApp => CONNECT_APPS.some((a) => a.app === app);

export const connectLabel = (app: string): string => CONNECT_APPS.find((a) => a.app === app)?.label ?? app;

/** The connectors that count: live ones. */
const live = (rows: readonly ConnectorRow[]): ConnectorRow[] => rows.filter((c) => !c.revokedAt);

export type ConnectWait = "none" | "waiting" | "connected";

/** No connector yet, a connector no app has called with, or a connector an app has called with. */
export function waitState(connectors: readonly ConnectorRow[]): ConnectWait {
  const rows = live(connectors);
  if (rows.length === 0) return "none";
  return rows.some((c) => c.lastUsedAt) ? "connected" : "waiting";
}

/**
 * "Name is here." replaces the connectors page when an app has called, with one condition: the secret is no longer on
 * the page. A secret is shown once; the page that shows it is never swapped for a celebration before the person says
 * they have it. `another`: the person asked to connect another app after the ending.
 */
export const showsEnding = (wait: ConnectWait, secretShowing: boolean, another: boolean): boolean => wait === "connected" && !secretShowing && !another;

export const waitingTitle = (who: string): string => `Waiting for ${who}'s first call…`;
export const waitingBody = "When your app connects, this turns green. You can also finish now and come back.";
export const connectedTitle = (who: string): string => `${who} is connected`;

/** The lede of the page. */
export const connectLede = (who: string): string =>
  `Add ${who} to the AI app you talk with. It connects with this address and secret, and from then on ${who} lands in your conversations with a memory.`;

/** How often the page asks whether the app has called, in milliseconds, and how long it goes on (then it stops, quietly). */
export const POLL_EVERY_MS = 4000;
export const POLL_FOR_MS = 10 * 60_000;

/** What the secret card says about the way this app takes the secret. */
export const addressNote = "This app takes the secret inside the address, so the address is as private as the secret. Do not paste it anywhere shared.";
export const headerNote = "This app sends the secret in a header, which keeps it out of addresses and logs.";
