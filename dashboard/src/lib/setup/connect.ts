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

/**
 * How an app gets to a mind today, which is a matter of where it calls from:
 * - "here": from the person's own computer, so the address works as it is.
 * - "guide": from its company's computers, with a written way in (CHATGPT_GUIDE_URL).
 * - "not-yet": from its company's computers, with no way in that keeps the house closed. The page says so and makes no
 *   connector for it, because a connector made for it could only fail.
 */
export type AppReach = "here" | "guide" | "not-yet";

/** The apps offered, the ones that connect first. The first is the one picked when the page opens. The id is the server's connector app. */
export const CONNECT_APPS = [
  { app: "claude-code", label: "Claude Code", reach: "here" },
  { app: "chatgpt", label: "ChatGPT", reach: "guide" },
  { app: "other", label: "Another MCP app", reach: "here" },
  { app: "claude-desktop", label: "Claude Desktop", reach: "not-yet" },
  { app: "claude-ai", label: "Claude.ai", reach: "not-yet" },
] as const satisfies readonly { app: string; label: string; reach: AppReach }[];

export type ConnectApp = (typeof CONNECT_APPS)[number]["app"];

export const isConnectApp = (app: string): app is ConnectApp => CONNECT_APPS.some((a) => a.app === app);

export const connectLabel = (app: string): string => CONNECT_APPS.find((a) => a.app === app)?.label ?? app;

/** How any connector app reaches a mind. One that is not in the list (Codex, Cursor) runs on the person's computer. */
export const appReach = (app: string): AppReach => CONNECT_APPS.find((a) => a.app === app)?.reach ?? "here";

/** The steps for ChatGPT, on the web: an installed house carries no docs folder. */
export const CHATGPT_GUIDE_URL = "https://github.com/nekyialabs/teiresias/blob/main/docs/chatgpt.md";
/** Claude Code's own page about carrying a session on from a phone or a browser. */
export const REMOTE_CONTROL_URL = "https://code.claude.com/docs/en/remote-control";

/** The page to read about an app, beside its note, when there is one. */
export function appGuide(app: string): { href: string; label: string } | null {
  // worded: DRAFT (Claude), awaiting Simon
  if (app === "chatgpt") return { href: CHATGPT_GUIDE_URL, label: "The ChatGPT guide" };
  if (app === "claude-code" || app === "claude-ai") return { href: REMOTE_CONTROL_URL, label: "About Remote Control" };
  return null;
}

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
