// Which forwarding headers the local server believes, and from whom: only a proxy on this computer, and then only its
// own (right-most) entry. Run on requests built the way node hands them over, with the peer address of our choosing,
// because a test cannot connect from another computer.
import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import test from "node:test";

import { CLIENT_ADDRESS_HEADER } from "../src/house/house";
import { toFetchRequest } from "../src/local/server";

function incoming(peer: string | undefined, headers: Record<string, string | string[]>): IncomingMessage {
  const stream = Readable.from([]) as unknown as IncomingMessage;
  Object.assign(stream, { headers, url: "/api/session", method: "GET", socket: { remoteAddress: peer } });
  return stream;
}

const FORGED = {
  host: "mind.example.ts.net",
  "x-forwarded-proto": "https",
  "x-forwarded-host": "evil.example",
  "x-forwarded-for": "6.6.6.6",
  [CLIENT_ADDRESS_HEADER.toLowerCase()]: "7.7.7.7",
};

test("a peer that is not on this computer cannot vouch for itself: its X-Forwarded-Proto, -Host and -For are all ignored, even when the proxy is trusted", async () => {
  for (const peer of ["10.0.0.5", "100.101.102.103", "192.168.1.9", "::ffff:10.0.0.5", "2001:db8::1", undefined]) {
    const request = await toFetchRequest(incoming(peer, FORGED), true);
    const url = new URL(request.url);
    assert.equal(url.protocol, "http:", `${peer}: https is not believed`);
    assert.equal(url.host, "mind.example.ts.net", `${peer}: the name asked for is the Host header, not X-Forwarded-Host`);
    assert.equal(request.headers.get(CLIENT_ADDRESS_HEADER), peer ?? "unknown", `${peer}: the caller is the socket, not X-Forwarded-For nor a header of its own`);
  }
});

test("a peer on this computer is believed when the proxy is trusted, and only then", async () => {
  for (const peer of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) {
    const trusted = await toFetchRequest(incoming(peer, FORGED), true);
    assert.equal(new URL(trusted.url).protocol, "https:");
    assert.equal(trusted.headers.get(CLIENT_ADDRESS_HEADER), "6.6.6.6");
    assert.equal(new URL(trusted.url).host, "mind.example.ts.net", "X-Forwarded-Host never replaces the Host");
    const untrusted = await toFetchRequest(incoming(peer, FORGED), false);
    assert.equal(new URL(untrusted.url).protocol, "http:");
    assert.equal(untrusted.headers.get(CLIENT_ADDRESS_HEADER), peer);
  }
});

test("behind a proxy that appends (or sets) the address of the caller, the right-most entry counts and what a client put to its left does not", async () => {
  // a tailnet client sent "X-Forwarded-For: 1.1.1.1, 2.2.2.2" and the proxy added the real peer at the end
  const appended = await toFetchRequest(incoming("127.0.0.1", { host: "x", "x-forwarded-for": "1.1.1.1, 2.2.2.2, 100.64.0.7" }), true);
  assert.equal(appended.headers.get(CLIENT_ADDRESS_HEADER), "100.64.0.7");
  // the same header arriving as two lines
  const twice = await toFetchRequest(incoming("127.0.0.1", { host: "x", "x-forwarded-for": ["1.1.1.1", "100.64.0.8"] }), true);
  assert.equal(twice.headers.get(CLIENT_ADDRESS_HEADER), "100.64.0.8");
  // a proxy that set it: one entry
  const set = await toFetchRequest(incoming("127.0.0.1", { host: "x", "x-forwarded-for": "100.64.0.9" }), true);
  assert.equal(set.headers.get(CLIENT_ADDRESS_HEADER), "100.64.0.9");
  // with the header on proto too: the last entry
  const proto = await toFetchRequest(incoming("127.0.0.1", { host: "x", "x-forwarded-proto": "http, https" }), true);
  assert.equal(new URL(proto.url).protocol, "https:");
  const lastIsHttp = await toFetchRequest(incoming("127.0.0.1", { host: "x", "x-forwarded-proto": "https, http" }), true);
  assert.equal(new URL(lastIsHttp.url).protocol, "http:");
  // nothing forwarded: the socket
  const bare = await toFetchRequest(incoming("127.0.0.1", { host: "x" }), true);
  assert.equal(bare.headers.get(CLIENT_ADDRESS_HEADER), "127.0.0.1");
});

test("the sign-in throttle is keyed on that same value", async () => {
  const { readFileSync } = await import("node:fs");
  const handler = readFileSync("src/http/handlers/session.ts", "utf8");
  assert.match(handler, /const client = request\.headers\.get\(CLIENT_ADDRESS_HEADER\)/);
  assert.match(handler, /house\.limiter\.attempt\(client\)/);
  // and nothing in the handlers reads a forwarding header of its own
  const { readdirSync } = await import("node:fs");
  for (const file of readdirSync("src/http", { recursive: true }) as string[]) {
    if (!file.endsWith(".ts")) continue;
    assert.doesNotMatch(readFileSync(`src/http/${file}`, "utf8"), /x-forwarded-/i, file);
  }
});
