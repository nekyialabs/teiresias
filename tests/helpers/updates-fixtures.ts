// Throwaway keys and lists of releases for the update tests. Every key here is made in the test that uses it and is
// never written anywhere; no list is fetched from a real host.
import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import path from "node:path";

import type { Feed, FeedRelease } from "../../src/updates/feed";
import type { FetchIo } from "../../src/updates/fetch";
import type { TrustedKey } from "../../src/updates/keys";

export interface TestKey {
  id: string;
  privateKey: KeyObject;
  trusted: TrustedKey;
}

/** A new Ed25519 key pair; `trusted` is how a running version would carry its public half. */
export function makeKey(id = "test"): TestKey {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  return { id, privateKey, trusted: { id, publicKey: Buffer.from(raw).toString("base64") } };
}

export const signBytes = (bytes: Uint8Array, key: TestKey): string => `${sign(null, bytes, key.privateKey).toString("base64")}\n`;

export const sha256Of = (bytes: Uint8Array | string): string => createHash("sha256").update(bytes).digest("hex");

export const PLATFORMS = ["linux-x64", "linux-arm64", "macos-arm64", "macos-x64", "windows-x64"] as const;

/** A release entry as the list carries it; anything can be overridden. */
export function makeRelease(version: string, over: Partial<FeedRelease> = {}, surfaceText = `{"surface":"${version}"}`): FeedRelease {
  const archives: FeedRelease["archives"] = {};
  for (const p of PLATFORMS) {
    const ext = p.startsWith("windows") ? "zip" : "tar.gz";
    archives[p] = { name: `teiresias-${version}-${p}.${ext}`, url: `teiresias-${version}-${p}.${ext}`, sha256: sha256Of(`${version}-${p}`), bytes: 41_000_000 };
  }
  return {
    version,
    date: "2026-11-01",
    kind: "minor",
    notes: ["Search answers faster on minds with many memories", "Fix: a thread resolved twice keeps its first resolution"],
    notesUrl: `notes/${version}.html`,
    forForks: { summary: "Nothing a house layer relies on has changed.", items: [] },
    migrations: { count: 1, summary: "a new index for search" },
    surface: { url: `surface-${version}.json`, sha256: sha256Of(surfaceText), bytes: Buffer.byteLength(surfaceText) },
    archives,
    ...over,
  };
}

/** When the lists of these tests were made: before every clock they run on. */
export const ISSUED = "2026-11-01T00:00:00.000Z";

export const makeFeed = (...versions: Array<string | FeedRelease>): Feed => ({
  format: 1,
  issued: ISSUED,
  releases: versions.map((v) => (typeof v === "string" ? makeRelease(v) : v)),
});

/** The same, made at another time. */
export const makeFeedIssued = (issued: string, ...versions: Array<string | FeedRelease>): Feed => ({ ...makeFeed(...versions), issued });

export const feedBytes = (feed: unknown): Buffer => Buffer.from(`${JSON.stringify(feed, null, 2)}\n`);

/** Write releases.json and its signature into `dir`; returns the bytes. A `null` key writes no signature. */
export function writeFeedFolder(dir: string, feed: unknown, key: TestKey | null, bytes: Buffer = feedBytes(feed)): Buffer {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "releases.json"), bytes);
  if (key) writeFileSync(path.join(dir, "releases.json.sig"), signBytes(bytes, key));
  return bytes;
}

export type Seen = { method?: string; protocol?: string; hostname?: string; path?: string; headers?: Record<string, string> };
export type Answer = { status: number; headers?: Record<string, string>; body?: string } | "hang" | { error: string };

/** A stand-in for https.request: records what was asked and answers from `answer`. */
export function fakeRequest(answer: (seen: Seen) => Answer, log: Seen[] = [], gate?: Promise<void>): NonNullable<FetchIo["request"]> {
  return ((options: Seen, callback: (r: IncomingMessage) => void) => {
    const req = new EventEmitter() as EventEmitter & { end(): void; destroy(): void };
    req.destroy = () => undefined;
    req.end = () => {
      log.push(options);
      const a = answer(options);
      if (a === "hang") return;
      void Promise.resolve(gate).then(() => setImmediate(() => {
        if ("error" in a) {
          req.emit("error", Object.assign(new Error(a.error), { code: a.error }));
          return;
        }
        const response = new EventEmitter() as EventEmitter & { statusCode: number; headers: Record<string, string>; resume(): void };
        response.statusCode = a.status;
        response.headers = a.headers ?? {};
        response.resume = () => undefined;
        callback(response as unknown as IncomingMessage);
        setImmediate(() => {
          if (a.body) response.emit("data", Buffer.from(a.body));
          response.emit("end");
        });
      }));
    };
    return req;
  }) as unknown as NonNullable<FetchIo["request"]>;
}

