/**
 * Sessions: the signed token a browser holds in a cookie in place of a key.
 *
 * The token is `<payload>.<signature>`, both base64url. The payload is JSON:
 *
 *   { v: 1, kind: "house" | "mind", mind?: "<SLUG>", iat, exp, epoch, kf? }
 *
 * `iat` and `exp` are seconds since 1970. `epoch` is the house epoch the token was made under; raising the
 * epoch (sign out everywhere, a password change) ends every token made before. For a mind's session `mind`
 * is the one mind it is for and `kf` is a fingerprint of that mind's key (an HMAC of it, not the key), so
 * changing the mind's key ends its sessions too. The signature is HMAC-SHA256 of the payload text under the
 * house secret (store.ts). The token carries nothing secret: it says who, until when, under which epoch.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE = "teiresias_session";
export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

export interface SessionClaims {
  v: 1;
  kind: "house" | "mind";
  mind?: string;
  iat: number;
  exp: number;
  epoch: number;
  kf?: string;
}

const b64url = (buffer: Buffer): string => buffer.toString("base64url");

function sign(secret: Buffer, payload: string): Buffer {
  return createHmac("sha256", secret).update(payload).digest();
}

export function keyFingerprint(secret: Buffer, key: string): string {
  return b64url(createHmac("sha256", secret).update(`mind-key:${key}`).digest().subarray(0, 12));
}

export function signSession(secret: Buffer, claims: SessionClaims): string {
  const payload = b64url(Buffer.from(JSON.stringify(claims), "utf8"));
  return `${payload}.${b64url(sign(secret, payload))}`;
}

/** The claims of a token whose signature holds and whose shape is ours; nothing about expiry or epoch (the caller judges those). */
export function readSessionToken(secret: Buffer, token: string): SessionClaims | null {
  const dot = token.indexOf(".");
  if (dot < 1 || token.indexOf(".", dot + 1) !== -1) return null;
  const payload = token.slice(0, dot);
  const given = Buffer.from(token.slice(dot + 1), "base64url");
  const expected = sign(secret, payload);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Partial<SessionClaims>;
    if (
      claims.v !== 1 ||
      (claims.kind !== "house" && claims.kind !== "mind") ||
      !Number.isInteger(claims.iat) ||
      !Number.isInteger(claims.exp) ||
      !Number.isInteger(claims.epoch) ||
      (claims.kind === "mind" && (typeof claims.mind !== "string" || typeof claims.kf !== "string"))
    ) {
      return null;
    }
    return claims as SessionClaims;
  } catch {
    return null;
  }
}

/** The value of the named cookie in a Cookie header, or null. */
export function cookieValue(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

export function sessionCookie(token: string, secure: boolean): string {
  return (
    `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MAX_AGE_SECONDS}` +
    (secure ? "; Secure" : "")
  );
}

export function clearedSessionCookie(secure: boolean): string {
  return (
    `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT` +
    (secure ? "; Secure" : "")
  );
}

/**
 * The key a client's tries are counted under: its address, except that an IPv6 address counts as its /64. One
 * household or one host is usually given a whole /64, so a caller could otherwise step through its own addresses
 * and get five fresh tries from each. An IPv4 address (or one mapped into IPv6) is itself.
 */
export function addressKey(address: string): string {
  const text = address.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  if (!text.includes(":")) return text;
  const mapped = text.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mapped) return mapped[1];
  // Expand "::" to the missing groups, then keep the first four.
  const [head, tail] = text.includes("::") ? text.split("::", 2) : [text, null];
  const left = head ? head.split(":") : [];
  const right = tail === null ? [] : tail ? tail.split(":") : [];
  // An embedded IPv4 tail ("::1.2.3.4") counts as two groups.
  const groups = (list: string[]) => list.reduce((n, g) => n + (g.includes(".") ? 2 : 1), 0);
  const missing = tail === null ? 0 : Math.max(0, 8 - groups(left) - groups(right));
  const all = [...left, ...Array(missing).fill("0"), ...right];
  if (all.length < 4 || all.slice(0, 4).some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return text;
  return `${all.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/**
 * Failed tries, in memory: `max` failures per client (addressKey) in `windowMs`, and `houseMax` in all, and the
 * next try is refused until the oldest of them is a window old. The house-wide budget is what bounds a caller who
 * has many addresses; it refuses with a wait, never queues. A success clears that client's tries (from both counts).
 * Lost on restart, which is fine: it slows guessing, it is not a record.
 */
export class AttemptLimiter {
  private readonly failures = new Map<string, number[]>();
  /** Every counted try of the window, house-wide, with the client it came from. */
  private all: Array<{ at: number; key: string }> = [];

  constructor(
    private readonly now: () => number,
    private readonly max = 5,
    private readonly windowMs = 60_000,
    private readonly maxAddresses = 10_000,
    private readonly houseMax = 30,
  ) {}

  private recent(key: string): number[] {
    const cutoff = this.now() - this.windowMs;
    const list = (this.failures.get(key) ?? []).filter((at) => at > cutoff);
    if (list.length) this.failures.set(key, list);
    else this.failures.delete(key);
    return list;
  }

  /**
   * Reserves a try for this address, before anything slow is done with it: returns 0 and counts the try, or
   * the seconds to wait (and counts nothing) when the address has used its tries. A try that turns out right
   * is given back with clear(). Counting first, not after the check of the password, is what stops a burst of
   * simultaneous tries from all passing the limit before any of them has been counted.
   */
  attempt(address: string): number {
    const key = addressKey(address);
    const list = this.recent(key);
    if (list.length >= this.max) return Math.max(1, Math.ceil((list[0] + this.windowMs - this.now()) / 1000));
    const cutoff = this.now() - this.windowMs;
    this.all = this.all.filter((t) => t.at > cutoff);
    if (this.all.length >= this.houseMax) return Math.max(1, Math.ceil((this.all[0].at + this.windowMs - this.now()) / 1000));
    list.push(this.now());
    this.all.push({ at: this.now(), key });
    this.failures.set(key, list);
    if (this.failures.size > this.maxAddresses) {
      for (const address of [...this.failures.keys()]) this.recent(address);
      // Still too many live addresses: drop the oldest-inserted until it fits.
      for (const address of this.failures.keys()) {
        if (this.failures.size <= this.maxAddresses) break;
        this.failures.delete(address);
      }
    }
    return 0;
  }

  clear(address: string): void {
    const key = addressKey(address);
    this.failures.delete(key);
    this.all = this.all.filter((t) => t.key !== key);
  }
}

/**
 * How many password checks (each a scrypt, tens of milliseconds of a CPU and tens of megabytes) may run at
 * once: a few per address and a few in all, so a flood is refused at the door instead of queued behind the
 * thread pool that the rest of the server shares.
 */
export class ConcurrencyGate {
  private readonly perKey = new Map<string, number>();
  private total = 0;

  constructor(private readonly maxPerKey = 2, private readonly maxTotal = 4) {}

  /** A function to call when the check is done, or null if there are already too many running. */
  acquire(address: string): (() => void) | null {
    const key = addressKey(address);
    const mine = this.perKey.get(key) ?? 0;
    if (mine >= this.maxPerKey || this.total >= this.maxTotal) return null;
    this.perKey.set(key, mine + 1);
    this.total += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.total -= 1;
      const left = (this.perKey.get(key) ?? 1) - 1;
      if (left <= 0) this.perKey.delete(key);
      else this.perKey.set(key, left);
    };
  }
}
