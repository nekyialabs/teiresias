/**
 * The house's minds, as the server holds them: the registry of minds added from the dashboard, the audit log,
 * the jobs that make and delete minds, and the Postgres operations behind them. The server builds one
 * (local/env.ts) and puts it on the env as `MINDS`; tenant resolution, the daemon's roster, the sign-in door and
 * the admin routes read it from there. An env without one has only the minds its settings name.
 *
 * Everything the request path needs is synchronous and costs one stat of minds.json (registry.ts).
 */
import { createHmac, randomBytes } from "node:crypto";
import { rename as fsRename } from "node:fs/promises";
import path from "node:path";

import { createFileStore } from "../local/file-store";
import { readMigrationFiles } from "../db/migrate";
import { closePool } from "../pool";
import type { Env } from "../types";
import { sessionKeyOf } from "../house/house";
import { AuditLog } from "./audit";
import { matchOwnSecret, matchSecret, type ConnectorMatch } from "./connectors";
import { JobStore } from "./jobs";
import { connectionUrl, type MindConnection, type MindProvisioner } from "./pg-admin";
import { EMPTY_BASE, MindRegistry, RegistryError, type BaseMindRecord, type RegistryFile, type StoredConnector, type StoredMind } from "./registry";

export interface MindsOptions {
  /** The data directory: minds.json, audit.log, backups/ and images/ live in it. */
  dir: string;
  /** Where the minds' databases are. */
  host: string;
  port: number;
  /** What makes and drops databases. Null: this server cannot make or delete a minds (it can still serve and manage the ones that exist). */
  provisioner?: MindProvisioner | null;
  /** The house's base mind (BASE_MIND_SLUG, from the settings: `LocalRuntimeConfig.baseSlug`). Required, so a caller cannot forget it. */
  baseSlug: string;
  now?: () => number;
  /** Close pooled connections to a database before it is dropped. */
  release?: (connectionUrl: string) => Promise<void>;
  /** How many migration files a new mind's database will be given (shown as "1 of N"). */
  migrationTotal?: () => number;
  bucket?: (directory: string) => R2Bucket;
  /** How a folder is moved (default fs rename); tests make it fail. */
  rename?: (from: string, to: string) => Promise<void>;
  /** The wait between tries of a move that fails (a folder held open on Windows), in milliseconds. */
  renameWaitMs?: number;
}

/** One mind the daemon, the router and the sign-in door can see: configured in the settings, or added here. */
export interface TenantEntry {
  slug: string;
  env: Env;
  /** Paused (or being deleted): its keys are refused and the daemon skips it. */
  paused: boolean;
  source: "env" | "registry";
}

export class Minds {
  readonly registry: MindRegistry;
  readonly audit: AuditLog;
  readonly jobs: JobStore;
  readonly provisioner: MindProvisioner | null;
  readonly now: () => number;
  readonly dir: string;
  /** The base mind's slug: the first mind, whose connectors are kept in the registry's `base` record. */
  readonly baseSlug: string;
  readonly host: string;
  readonly port: number;
  private readonly unavailable = new Map<string, string>();
  private readonly buckets = new Map<string, R2Bucket>();
  private readonly lastTouched = new Map<string, number>();
  private warnedDamaged = false;

  constructor(private readonly options: MindsOptions) {
    this.dir = options.dir;
    this.baseSlug = options.baseSlug;
    this.host = options.host;
    this.port = options.port;
    this.now = options.now ?? Date.now;
    this.registry = new MindRegistry(options.dir);
    this.audit = new AuditLog(options.dir, this.now);
    this.jobs = new JobStore(this.now);
    this.provisioner = options.provisioner ?? null;
  }

  get imagesRoot(): string {
    return path.join(this.dir, "images");
  }

  get backupsDir(): string {
    return path.join(this.dir, "backups");
  }

  migrationTotal(): number {
    return (this.options.migrationTotal ?? (() => readMigrationFiles().length))();
  }

  async rename(from: string, to: string): Promise<void> {
    await (this.options.rename ?? fsRename)(from, to);
  }

  get renameWaitMs(): number {
    return this.options.renameWaitMs ?? 300;
  }

  async release(url: string): Promise<void> {
    await (this.options.release ?? closePool)(url);
  }

  /**
   * The registry as the request path sees it. A file that cannot be read is said once (its class only) and the
   * last registry this process read or wrote goes on being used, so a damaged file does not un-pause a mind, bring
   * back a revoked connector or drop a mind from service. A process that never read the file well (it was damaged
   * when the server started) has nothing to fall back on: it knows no pauses and serves no mind added here, and
   * the house, which runs on its settings, goes on.
   */
  private state(): RegistryFile {
    try {
      const state = this.registry.load();
      this.warnedDamaged = false;
      return state;
    } catch (error) {
      if (error instanceof RegistryError && !this.warnedDamaged) {
        this.warnedDamaged = true;
        console.error("[minds] the file listing this house's own minds cannot be read, so the last good copy is used until it is fixed (RegistryError)");
      }
      return this.registry.lastGood ?? { version: 1, minds: [], base: EMPTY_BASE, pausedEnv: {}, envEpochs: {}, creating: {} };
    }
  }

  /** Whether minds.json cannot be read right now (the dashboard says so). */
  unreadable(): boolean {
    try {
      this.registry.load();
      return false;
    } catch {
      return true;
    }
  }

  /** The registry's minds (see state()). */
  list(): StoredMind[] {
    return this.state().minds;
  }

  find(slug: string): StoredMind | undefined {
    return this.list().find((m) => m.slug === slug.toUpperCase());
  }

  /** Throws RegistryError when minds.json is damaged: for the admin routes, which must say so rather than act on a guess. */
  strictList(): StoredMind[] {
    return this.registry.load().minds;
  }

  /** What the house keeps for the first mind: its colour, who it is with, when it was given its details, and its connectors. */
  base(): BaseMindRecord {
    return this.state().base;
  }

  /** The live connector of the first mind that holds this secret, or null. */
  matchBaseConnector(secret: string): StoredConnector | null {
    return matchOwnSecret(this.base().connectors, secret);
  }

  /** The env-configured minds paused from here, by slug. */
  pausedEnvSlugs(): Record<string, string> {
    return this.state().pausedEnv;
  }

  /** How many times a mind named in the settings has been paused: its browser sessions are made under it. */
  envEpoch(slug: string): number {
    return this.state().envEpochs[slug.toUpperCase()] ?? 0;
  }

  /** Minds whose creation was begun and never finished, with no job running for them: what an interrupted creation left in Postgres. */
  leftovers(): Array<{ slug: string; startedAt: string }> {
    return Object.entries(this.state().creating)
      .filter(([slug]) => !this.jobs.busy(slug))
      .map(([slug, c]) => ({ slug, startedAt: c.startedAt }));
  }

  isEnvPaused(slug: string): boolean {
    return Object.hasOwn(this.pausedEnvSlugs(), slug.toUpperCase());
  }

  connectionOf(mind: StoredMind): MindConnection {
    return { host: this.host, port: this.port, database: mind.database.name, user: mind.database.role, password: mind.database.password };
  }

  connectionUrlOf(mind: StoredMind): string {
    return connectionUrl(this.connectionOf(mind));
  }

  bucketFor(slug: string): R2Bucket {
    const key = slug.toUpperCase();
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = (this.options.bucket ?? createFileStore)(this.imagesDirFor(key));
      this.buckets.set(key, bucket);
    }
    return bucket;
  }

  imagesDirFor(slug: string): string {
    return path.join(this.imagesRoot, slug.toLowerCase());
  }

  forgetBucket(slug: string): void {
    this.buckets.delete(slug.toUpperCase());
  }

  /** Mark a mind as not served this run (its database did not come up, or its schema is not one this code knows). */
  markUnavailable(slug: string, reason: string): void {
    this.unavailable.set(slug.toUpperCase(), reason);
  }

  unavailableReason(slug: string): string | undefined {
    return this.unavailable.get(slug.toUpperCase());
  }

  /** The key a mind's browser sessions are made under; it moves whenever those sessions must end. Undefined for a mind that is not active. */
  sessionKeyFor(slug: string): string | undefined {
    const mind = this.find(slug);
    if (!mind || mind.status !== "active" || this.unavailable.has(mind.slug)) return undefined;
    return createHmac("sha256", mind.signingKey).update(`session:${mind.sessionEpoch}`).digest("base64url");
  }

  /** The live connector that holds this secret, of any mind added here (paused ones included, so the refusal can say so). */
  matchConnector(secret: string): ConnectorMatch | null {
    return matchSecret(this.list(), secret);
  }

  /**
   * The first mind's env for a request that presented one of its connectors: the base env, with that secret as the key
   * and the connector path the router's own checks compare, so they pass for exactly that secret and for no other string.
   * What the first mind signs in under stays what it was (its browser sessions).
   */
  envForBase(base: Env, presented: string): Env {
    return {
      ...base,
      MIND_API_KEY: presented,
      MCP_CONNECTOR_SECRET: presented,
      MIND_SESSION_KEY: sessionKeyOf(base) ?? "",
    };
  }

  /** The env one registry mind is served as. `presented` is the connector secret a request carried, so the router's own key checks pass for exactly that secret. */
  envFor(mind: StoredMind, base: Env, presented?: string): Env {
    const paused = mind.status !== "active" || this.unavailable.has(mind.slug);
    return {
      ...base,
      POSTGRES: { connectionString: this.connectionUrlOf(mind) },
      IMAGES: this.bucketFor(mind.slug),
      MIND_API_KEY: presented ?? "",
      MCP_CONNECTOR_SECRET: presented,
      // Set always (empty means none): a mind with connectors never falls back to the connector it was reached with.
      MIND_SESSION_KEY: this.sessionKeyFor(mind.slug) ?? "",
      MIND_TENANT_SLUG: mind.slug,
      DB_OVERRIDE: undefined,
      MIND_NAME: mind.name,
      MIND_PRONOUNS: mind.pronouns,
      MIND_TIMEZONE: mind.timezone,
      DREAM_PROVENANCE_NOTE: undefined,
      MIND_PAUSED: paused ? true : undefined,
    };
  }

  /** The minds added here that are served this run, each with its env. */
  tenants(base: Env): TenantEntry[] {
    return this.list()
      .filter((mind) => !this.unavailable.has(mind.slug))
      .map((mind) => ({ slug: mind.slug, env: this.envFor(mind, base), paused: mind.status !== "active", source: "registry" as const }));
  }

  /**
   * Note that a connector was used. At most once a minute for each connector, and never a reason to fail the
   * request it came with.
   */
  touchConnector(slug: string, id: string): void {
    try {
      const key = `${slug}:${id}`;
      const at = this.now();
      const last = this.lastTouched.get(key);
      if (last !== undefined && at - last < 60_000) return;
      const mind = slug === this.baseSlug ? undefined : this.find(slug);
      const stored = (slug === this.baseSlug ? this.base().connectors : mind?.connectors)?.find((c) => c.id === id)?.lastUsedAt;
      if (stored && at - Date.parse(stored) < 60_000) {
        this.lastTouched.set(key, at);
        return;
      }
      this.lastTouched.set(key, at);
      this.registry.mutate((state) => {
        const list = slug === this.baseSlug ? state.base.connectors : state.minds.find((m) => m.slug === slug)?.connectors;
        const connector = list?.find((c) => c.id === id);
        if (connector && !connector.revokedAt) connector.lastUsedAt = new Date(at).toISOString();
      });
    } catch {
      /* a last-used time is never worth a failed request */
    }
  }

  newSigningKey(): string {
    return randomBytes(32).toString("base64url");
  }

  newDatabasePassword(): string {
    return randomBytes(24).toString("hex");
  }
}
