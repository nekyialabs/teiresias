/**
 * `teiresias doctor`: look at the install and say, one line a check, what is right and what to do about what is not.
 * Each check is a small function from facts to a line (so it can be tested without a machine); runDoctor gathers the
 * facts. A fail is something that stops Teiresias from working or from keeping its promises; a warn is something to
 * know about. Doctor does not repair anything and reads no secret out: the lines name files and versions only. To
 * look at each mind's schema it needs a database, so when nothing is running it starts the home's Postgres for the
 * length of the check (under the home's lock) and stops it again; if the port it last used has been taken it records
 * the new one in install.json, which is the only thing it can write.
 */
import { existsSync, statfsSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "pg";

import { readMigrationFiles, type MigrationFile } from "../db/migrate";
import { retirementDay, retirementOf } from "../shared/embedding-providers";
import { MindRegistry } from "../minds/registry";
import { dashboardDirOf } from "../cli/app-root";
import { mindLabels, registryNames } from "./labels";
import { isExternal, isTimezone, loadHouseConfig, loginsOf, runtimeConfig, runtimeSettings, systemTimezone } from "./house-config";
import { liveHolder } from "./instance";
import { loopbackPortIsFree } from "./ports";
import { inspectHome } from "./setup";
import { lookAtInstall, programVersion, readInstalls, skillSourceOf, type InstallStatus } from "./skill";
import { readState } from "./state";
import { withPostgres, type InstallContext } from "./target";
import * as say from "../voice/cli";

export type CheckStatus = "ok" | "warn" | "fail";

export interface Check {
  id: string;
  status: CheckStatus;
  /** One line: what was found and, for a warn or a fail, what to do. */
  line: string;
}

const ok = (id: string, line: string): Check => ({ id, status: "ok", line });
const warn = (id: string, line: string, fix: string): Check => ({ id, status: "warn", line: `${line} ${fix}` });
const fail = (id: string, line: string, fix: string): Check => ({ id, status: "fail", line: `${line} ${fix}` });

// ─── The checks, as functions of facts ──────────────────────────────────────

export function checkHome(status: ReturnType<typeof inspectHome>, dataDir: string): Check {
  if (status === "initialized") return ok("home", say.DOCTOR_HOME_OK(dataDir));
  if (status === "partial") return fail("home", say.DOCTOR_HOME_PARTIAL, say.FIX_RUN_INIT);
  if (status === "empty") return fail("home", say.DOCTOR_HOME_EMPTY, say.FIX_RUN_INIT);
  return fail("home", say.DOCTOR_HOME_FOREIGN(dataDir), say.FIX_HOME_FOREIGN);
}

export function checkBundle(found: { version: string; where: string } | null, problem: string | null): Check {
  if (found) return ok("postgres", say.DOCTOR_POSTGRES_OK(found.version, found.where));
  return fail("postgres", problem ?? say.DOCTOR_POSTGRES_MISSING, say.FIX_BUNDLE);
}

export function checkPgvector(version: string | null, bundlePresent: boolean): Check | null {
  if (!bundlePresent) return null;
  if (version) return ok("pgvector", say.DOCTOR_PGVECTOR_OK(version));
  return fail("pgvector", say.DOCTOR_PGVECTOR_MISSING, say.FIX_BUNDLE);
}

/** `modes` are the file modes found, by the name a person knows the file by. */
export function checkPermissions(modes: Array<{ label: string; mode: number }>, platform: NodeJS.Platform, underProfile = true): Check {
  // Windows has no file modes to read; what protects a folder there is that it sits in the user's own profile.
  if (platform === "win32") {
    return underProfile ? ok("permissions", say.DOCTOR_PERMISSIONS_WINDOWS) : warn("permissions", say.DOCTOR_PERMISSIONS_WINDOWS_ELSEWHERE, say.FIX_PERMISSIONS_WINDOWS);
  }
  const open = modes.filter((m) => (m.mode & 0o077) !== 0);
  if (open.length === 0) return ok("permissions", say.DOCTOR_PERMISSIONS_OK);
  return fail("permissions", say.DOCTOR_PERMISSIONS_OPEN(open.map((m) => m.label)), say.FIX_PERMISSIONS);
}

export function checkPort(id: string, what: string, port: number, free: boolean, heldByUs: boolean): Check {
  if (free) return ok(id, say.DOCTOR_PORT_FREE(what, port));
  if (heldByUs) return ok(id, say.DOCTOR_PORT_OURS(what, port));
  return warn(id, say.DOCTOR_PORT_TAKEN(what, port), say.FIX_PORT);
}

const MB = 1024 * 1024;
export function checkDisk(freeBytes: number | null): Check {
  if (freeBytes === null) return warn("disk", say.DOCTOR_DISK_UNKNOWN, say.FIX_DISK);
  const free = say.sizeWords(freeBytes);
  if (freeBytes < 500 * MB) return fail("disk", say.DOCTOR_DISK_LOW(free), say.FIX_DISK);
  if (freeBytes < 2048 * MB) return warn("disk", say.DOCTOR_DISK_LOW(free), say.FIX_DISK);
  return ok("disk", say.DOCTOR_DISK_OK(free));
}

export function checkTimezone(system: string, configured: string | undefined): Check {
  if (configured && !isTimezone(configured)) return fail("timezone", say.DOCTOR_TIMEZONE_BAD(configured), say.FIX_TIMEZONE);
  if (configured && configured !== system) return warn("timezone", say.DOCTOR_TIMEZONE_DIFFERS(configured, system), say.FIX_TIMEZONE_DIFFERS);
  return ok("timezone", say.DOCTOR_TIMEZONE_OK(configured ?? system));
}

export function checkDashboard(dir: string | null, present: boolean): Check {
  if (dir && present) return ok("dashboard", say.DOCTOR_DASHBOARD_OK);
  return warn("dashboard", say.DOCTOR_DASHBOARD_MISSING, say.FIX_DASHBOARD);
}

/**
 * The skill: where this house put it (src/install/skill.ts), and whether each folder holds the program's own copy. No install is fine (the skill is
 * for a mind that uses Claude Code), said once with how to make one; a folder that is behind, gone or no longer marked is a warn with what to run.
 * Files changed by hand are the person's and are only named.
 */
export function checkSkill(program: string, installs: readonly InstallStatus[]): Check[] {
  if (installs.length === 0) return [ok("skill", say.DOCTOR_SKILL_NONE)];
  return installs.map((s): Check => {
    const id = `skill:${s.path}`;
    switch (s.state) {
      case "current":
        return ok(id, say.DOCTOR_SKILL_CURRENT(s.path, s.version ?? program));
      case "edited":
        return ok(id, say.DOCTOR_SKILL_EDITED(s.path, s.version ?? program, s.edited));
      case "behind":
        return warn(id, say.DOCTOR_SKILL_BEHIND(s.path, s.version, program), say.FIX_SKILL_UPDATE);
      case "missing":
        return warn(id, say.DOCTOR_SKILL_MISSING(s.path), say.FIX_SKILL_INSTALL);
      case "unmarked":
        return warn(id, say.DOCTOR_SKILL_UNMARKED(s.path), say.FIX_SKILL_UNMARKED);
    }
  });
}

/** `applied` are the versions recorded in the mind's schema_migrations. */
export function checkMigrations(label: string, applied: string[], files: ReadonlyArray<Pick<MigrationFile, "version">>): Check {
  const known = new Set(files.map((f) => f.version));
  const unknown = applied.filter((v) => !known.has(v));
  if (unknown.length) return fail(`migrations:${label}`, say.DOCTOR_MIGRATIONS_AHEAD(label, unknown), say.FIX_MIGRATIONS_AHEAD);
  const waiting = files.filter((f) => !applied.includes(f.version));
  if (waiting.length) return warn(`migrations:${label}`, say.DOCTOR_MIGRATIONS_WAITING(label, waiting.length), say.FIX_MIGRATIONS_WAITING);
  return ok(`migrations:${label}`, say.DOCTOR_MIGRATIONS_OK(label, files.length));
}

/**
 * A mind set to an embedder its service retires (RETIRING_EMBEDDING_PROVIDERS) while it sends its words out: a warn, with the move.
 * Anything else (another embedder, embedding kept at home, a setting that could not be read) is no line at all.
 */
export function checkEmbedder(label: string, slug: string, provider: string | null, embeddingOn: boolean, now: Date = new Date()): Check | null {
  const r = embeddingOn ? retirementOf(provider, now) : null;
  if (!r) return null;
  return warn(`embedder:${label}`, say.DOCTOR_EMBEDDER_RETIRING(label, r.model, retirementDay(r.retiresOn), r.retired), say.FIX_EMBEDDER_RETIRING(slug, r.moveTo));
}

// ─── Gathering the facts ────────────────────────────────────────────────────

function modeOf(file: string): number | null {
  try {
    return statSync(file).mode & 0o777;
  } catch {
    return null;
  }
}

function freeBytesAt(dir: string): number | null {
  let probe = dir;
  while (!existsSync(probe)) {
    const up = path.dirname(probe);
    if (up === probe) return null;
    probe = up;
  }
  try {
    const stats = statfsSync(probe);
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return null;
  }
}

export async function appliedVersions(login: { host: string; port: number; database: string; user: string; password: string }): Promise<string[] | "no-login" | "no-table"> {
  const client = new Client({ ...login, connectionTimeoutMillis: 5000, application_name: "teiresias-doctor" });
  client.on("error", () => undefined);
  try {
    await client.connect();
  } catch {
    return "no-login";
  }
  try {
    const exists = await client.query("SELECT to_regclass('public.schema_migrations') AS t");
    if (!exists.rows[0]?.t) return "no-table";
    return (await client.query<{ version: string }>("SELECT version FROM schema_migrations")).rows.map((r) => r.version);
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** The mind's embedding_provider (null when unset or not a string) and whether external_embedding is on; null when it cannot be read. */
export async function embedderFacts(login: { host: string; port: number; database: string; user: string; password: string }): Promise<{ provider: string | null; embeddingOn: boolean } | null> {
  const client = new Client({ ...login, connectionTimeoutMillis: 5000, application_name: "teiresias-doctor" });
  client.on("error", () => undefined);
  try {
    await client.connect();
    const row = (await client.query<{ provider: string | null; on: boolean | null }>(
      `SELECT (SELECT CASE WHEN jsonb_typeof(value) = 'string' THEN value #>> '{}' END FROM mind_settings WHERE key = 'embedding_provider') AS provider,
              (SELECT value = 'true'::jsonb FROM mind_settings WHERE key = 'external_embedding') AS on`,
    )).rows[0];
    return { provider: row?.provider ?? null, embeddingOn: row?.on === true };
  } catch {
    return null;
  } finally {
    await client.end().catch(() => undefined);
  }
}

export async function runDoctor(ctx: InstallContext, platform: NodeJS.Platform = process.platform): Promise<Check[]> {
  const { layout, bundle, appRoot } = ctx;
  const checks: Check[] = [];

  const status = inspectHome(layout);
  checks.push(checkHome(status, layout.dataDir));
  checks.push(
    bundle
      ? checkBundle({ version: bundle.version, where: bundle.binDir }, null)
      : checkBundle(null, null),
  );
  const vector = checkPgvector(bundle?.pgvector ?? null, bundle !== null);
  if (vector) checks.push(vector);
  if (status !== "initialized") {
    checks.push(checkDisk(freeBytesAt(layout.dataDir)));
    checks.push(checkTimezone(systemTimezone(), undefined));
    return checks;
  }

  const state = readState(layout.stateFile)!;
  const entries = loadHouseConfig(layout);
  const running = liveHolder(layout.lockFile);

  const modes = [
    { label: layout.configFile, mode: modeOf(layout.configFile) },
    { label: layout.pgPasswordFile, mode: modeOf(layout.pgPasswordFile) },
    // Present only until the house password is set (a used code leaves nothing secret, but the file stays private).
    { label: path.join(layout.dataDir, "setup-code.json"), mode: modeOf(path.join(layout.dataDir, "setup-code.json")) },
    { label: layout.dataDir, mode: modeOf(layout.dataDir) },
  ].filter((m): m is { label: string; mode: number } => m.mode !== null);
  const inside = (dir: string, parent: string): boolean => {
    const rel = path.relative(parent.toLowerCase(), dir.toLowerCase());
    return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
  };
  checks.push(checkPermissions(modes, platform, inside(layout.dataDir, os.homedir())));

  if (!isExternal(entries)) {
    checks.push(checkPort("port:postgres", "Postgres", state.pgPort, await loopbackPortIsFree(state.pgPort), running !== null));
  }
  checks.push(checkPort("port:server", "the Mind", state.serverPort, await loopbackPortIsFree(state.serverPort), running !== null));

  const assets = entries.LOCAL_MIND_ASSETS_DIR || (appRoot ? dashboardDirOf(appRoot) : null);
  checks.push(checkDashboard(assets, assets !== null && existsSync(path.join(assets, "index.html"))));
  const skillSource = skillSourceOf(appRoot);
  if (skillSource) checks.push(...checkSkill(programVersion(appRoot), readInstalls(layout.dataDir).map((dest) => lookAtInstall(dest, skillSource))));
  checks.push(checkDisk(freeBytesAt(layout.dataDir)));
  checks.push(checkTimezone(systemTimezone(), entries.MIND_TIMEZONE));

  try {
    const files = readMigrationFiles();
    await withPostgres(ctx, "doctor", async (target) => {
      const settings = runtimeSettings({ layout, state: { ...state, pgPort: target.port }, entries, adminPassword: null, pgBinDir: null, assetsDir: null });
      const logins = loginsOf(runtimeConfig(settings)).map((l) => ({ ...l, host: target.host, port: target.port }));
      for (const mind of new MindRegistry(layout.dataDir).load().minds) {
        if (mind.status === "deleting") continue;
        logins.push({
          slug: mind.slug, host: target.host, port: target.port, database: mind.database.name, user: mind.database.role, password: mind.database.password,
        });
      }
      const labels = mindLabels(entries, registryNames(layout.dataDir));
      for (const login of logins) {
        const label = labels.of(login.slug);
        const applied = await appliedVersions(login);
        if (applied === "no-login") checks.push(fail(`migrations:${label}`, say.DOCTOR_MIND_NO_LOGIN(label), say.FIX_MIND_NO_LOGIN));
        else if (applied === "no-table") checks.push(warn(`migrations:${label}`, say.DOCTOR_MIGRATIONS_NONE(label), say.FIX_MIGRATIONS_WAITING));
        else {
          checks.push(checkMigrations(label, applied, files));
          const facts = await embedderFacts(login);
          const embedder = facts && checkEmbedder(label, login.slug, facts.provider, facts.embeddingOn);
          if (embedder) checks.push(embedder);
        }
      }
    }, { entries });
  } catch (error) {
    checks.push(fail("migrations", say.DOCTOR_MIGRATIONS_UNCHECKED(error instanceof Error ? error.message.split("\n")[0] : "error"), say.FIX_MIGRATIONS_UNCHECKED));
  }
  return checks;
}

export const worst = (checks: Check[]): CheckStatus => (checks.some((c) => c.status === "fail") ? "fail" : checks.some((c) => c.status === "warn") ? "warn" : "ok");
