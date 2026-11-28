/**
 * The house door's working parts, bundled: the store on disk, the signing of sessions, the limit on tries.
 * The server builds one (local/env.ts) and puts it on the env as `HOUSE`; the router and the session routes
 * read it from there. An env without one has no sign-in at all, and every path that would use it says no.
 */
import { timingSafeEqual as nodeTimingSafeEqual } from "node:crypto";
import type { Env } from "../types";
import { baseSlugOf, mindSlugOf } from "../minds/names";
import { DEFAULT_SCRYPT, HouseStore, HouseStoreError, type ScryptParams } from "./store";
import { SetupCodeStore } from "./setup-code";
import { SetupProgressStore } from "./setup-progress";
import {
  AttemptLimiter,
  ConcurrencyGate,
  SESSION_COOKIE,
  SESSION_MAX_AGE_SECONDS,
  cookieValue,
  keyFingerprint,
  readSessionToken,
  signSession,
} from "./session";

export interface HouseOptions {
  dir: string;
  scrypt?: ScryptParams;
  /** Milliseconds since 1970; a test's clock. */
  now?: () => number;
  /** Failed tries allowed per address in the window (default 5 in a minute). */
  maxTries?: number;
  windowMs?: number;
}

/** Who a valid session says you are. `mind` is the upper-case slug. */
export type SessionIdentity = { kind: "house" } | { kind: "mind"; mind: string };

export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 512;
/** The header that marks a request as coming from the dashboard's own script, not from another site's form. */
export const CSRF_HEADER = "X-Teiresias";
/** Set by the local server from the socket (and, behind a trusted proxy, the forwarding header); never taken from a client. */
export const CLIENT_ADDRESS_HEADER = "X-Teiresias-Client-Address";

export class House {
  readonly store: HouseStore;
  /** The one-time code that must come with the first password (setup-code.ts). */
  readonly setupCode: SetupCodeStore;
  /** Where the first-run guide has got to (setup-progress.ts). */
  readonly progress: SetupProgressStore;
  readonly limiter: AttemptLimiter;
  readonly gate = new ConcurrencyGate();
  readonly now: () => number;
  private warnedDamaged = false;

  constructor(options: HouseOptions) {
    this.store = new HouseStore(options.dir, options.scrypt ?? DEFAULT_SCRYPT);
    this.setupCode = new SetupCodeStore(options.dir);
    // A write that died may have left a temp file with a code in it: it goes when the house starts.
    try {
      this.setupCode.sweepTemps();
    } catch {
      /* never a reason not to start */
    }
    this.progress = new SetupProgressStore(options.dir);
    this.now = options.now ?? Date.now;
    this.limiter = new AttemptLimiter(this.now, options.maxTries, options.windowMs);
  }

  private seconds(): number {
    return Math.floor(this.now() / 1000);
  }

  issueHouse(): string {
    const iat = this.seconds();
    return signSession(this.store.secret(), {
      v: 1,
      kind: "house",
      iat,
      exp: iat + SESSION_MAX_AGE_SECONDS,
      epoch: this.store.epoch(),
    });
  }

  issueMind(slug: string, key: string): string {
    const secret = this.store.secret();
    const iat = this.seconds();
    return signSession(secret, {
      v: 1,
      kind: "mind",
      mind: slug.toUpperCase(),
      iat,
      exp: iat + SESSION_MAX_AGE_SECONDS,
      epoch: this.store.epoch(),
      kf: keyFingerprint(secret, key),
    });
  }

  /**
   * Who the request's cookie says you are, or null. `keyOf` gives the current key of a mind by slug (undefined
   * if there is no such mind here); a mind's session is good only while its key is the one it was made under.
   * A house file that cannot be read means no session is good.
   */
  identify(request: Request, keyOf: (slug: string) => string | undefined): SessionIdentity | null {
    const token = cookieValue(request.headers.get("Cookie"), SESSION_COOKIE);
    if (!token) return null;
    try {
      const secret = this.store.secretIfAny();
      this.warnedDamaged = false;
      if (!secret) return null;
      const claims = readSessionToken(secret, token);
      if (!claims) return null;
      if (claims.exp <= this.seconds() || claims.iat > this.seconds() + 60) return null;
      if (claims.epoch !== this.store.epoch()) return null;
      if (claims.kind === "house") return { kind: "house" };
      const key = keyOf(claims.mind as string);
      if (key === undefined || key === "") return null;
      const given = Buffer.from(claims.kf as string);
      const wanted = Buffer.from(keyFingerprint(secret, key));
      if (given.length !== wanted.length || !nodeTimingSafeEqual(given, wanted)) return null;
      return { kind: "mind", mind: (claims.mind as string).toUpperCase() };
    } catch (error) {
      // A damaged house file fails closed. Say so once (the class only: no path, no content), not on every request.
      if (error instanceof HouseStoreError && !this.warnedDamaged) {
        this.warnedDamaged = true;
        console.error("[house] the sign-in file is damaged, so no session is accepted until it is fixed (HouseStoreError)");
      }
      return null;
    }
  }
}

/**
 * The API key of one mind named in the server's settings, from the base env (paused or not). The house's base slug
 * (BASE_MIND_SLUG) is the base mind; others are tenants, fully configured or not at all. A mind added from the dashboard has connectors
 * instead of one key, and is not here: see mindSessionKey and Minds.matchConnector.
 */
export function baseMindKey(env: Env, slug: string): string | undefined {
  const upper = slug.toUpperCase();
  const bag = env as unknown as Record<string, unknown>;
  if (upper === baseSlugOf(env)) return env.MIND_API_KEY || undefined;
  const listed = (env.TENANT_SLUGS ?? "").split(",").map((s) => s.trim().toUpperCase());
  if (!listed.includes(upper)) return undefined;
  if (!bag[`POSTGRES_${upper}`] || !bag[`IMAGES_${upper}`]) return undefined;
  const key = bag[`${upper}_MIND_API_KEY`];
  return typeof key === "string" && key ? key : undefined;
}

/**
 * Whether the name this request was made to is one this server answers to for sign-in: loopback (localhost,
 * 127.0.0.1, [::1], any port) or a name listed in LOCAL_MIND_ALLOWED_HOSTS (a host name, or host:port). A page
 * on another site that has made its own name point at this machine (DNS rebinding) arrives under that name,
 * and so is refused, however same-origin it looks to the browser.
 */
export function hostAllowed(request: Request, env: Env): boolean {
  const url = new URL(request.url);
  const hostname = url.hostname.toLowerCase();
  if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]") return true;
  const host = url.host.toLowerCase();
  return (env.LOCAL_MIND_ALLOWED_HOSTS ?? "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .some((entry) => entry !== "" && (entry === hostname || entry === host));
}

/** Whether the house has paused this mind (or it is being deleted). */
export function isMindPaused(env: Env, slug: string): boolean {
  const upper = slug.toUpperCase();
  if (env.MINDS?.isEnvPaused(upper)) return true;
  const added = env.MINDS?.find(upper);
  return added !== undefined && added.status !== "active";
}

/**
 * The key a mind's browser sessions are checked against, by slug: undefined when there is no such mind here, or
 * it is paused or not served (so its sessions stop working at once). For a mind added from the dashboard it is
 * a key the server derives, which moves when a connector is revoked or rotated or the mind is paused.
 */
export function mindSessionKey(env: Env, slug: string): string | undefined {
  const upper = slug.toUpperCase();
  const key = baseMindKey(env, upper);
  if (key !== undefined) return isMindPaused(env, upper) ? undefined : envSessionKey(key, env.MINDS?.envEpoch(upper) ?? 0);
  return env.MINDS?.sessionKeyFor(upper);
}

/** The key a mind's browser session is made under: its own session key when it has one (a mind added from the dashboard), else its API key. */
export function sessionKeyOf(env: Env): string | undefined {
  // Set (even to "") means the mind has its own session key or none: never the API key it was reached with.
  if (env.MIND_SESSION_KEY !== undefined) return env.MIND_SESSION_KEY || undefined;
  return env.MIND_API_KEY || undefined;
}

/** The key a mind named in the settings is signed in under: its API key, and once the house has paused it, the number of pauses too, so a pause ends its sessions. */
export function envSessionKey(apiKey: string, epoch: number): string {
  return epoch > 0 ? `${apiKey}#${epoch}` : apiKey;
}

/** The slug of the mind an env is for. */
export function envMindSlug(env: Env): string {
  return mindSlugOf(env);
}
