/**
 * What making and deleting a mind asks of Postgres, behind one small interface so the orchestration (provision.ts)
 * can be tested without a server (PGlite cannot create databases).
 *
 * The real one logs in as the admin login named in the server's settings (LOCAL_POSTGRES_ADMIN_USER and
 * LOCAL_POSTGRES_ADMIN_PASSWORD; never on a command line, never logged, never in a response). Every name that goes
 * into SQL is made from a slug by databaseNamesFor and quoted as an identifier; the one value that goes in as a
 * literal is a SCRAM verifier of the new login's password, so the password itself never appears in a statement (a
 * server log of DDL would keep it).
 */
import { spawn } from "node:child_process";
import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { chmodSync, closeSync, openSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "pg";

import { migrateDatabase } from "../db/migrate-database";
import { readMigrationFiles, type MigrationFile } from "../db/migrate";
import { EXTERNAL_FLOWS } from "../voice/common";
import { EMBEDDING_PROVIDER_KEY } from "../shared/embedding-models";
import { DEFAULT_EMBEDDING_PROVIDER } from "../shared/embedding-providers";
import { NEW_MIND_FORGETTING } from "../shared/mind-settings";

export interface MindConnection {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
}

export function connectionUrl(c: MindConnection): string {
  const url = new URL(`postgresql://${c.host}:${c.port}`);
  url.username = c.user;
  url.password = c.password;
  url.pathname = `/${c.database}`;
  return url.toString();
}

/** Everything the house asks of Postgres to make a mind, look after its backup, and take it away. */
export interface MindProvisioner {
  createRole(role: string, password: string): Promise<void>;
  createDatabase(database: string, owner: string): Promise<void>;
  roleExists(role: string): Promise<boolean>;
  /** Give an existing login a new password (resuming an interrupted creation, whose password was lost with the process). */
  setRolePassword(role: string, password: string): Promise<void>;
  addVector(database: string): Promise<void>;
  /** Take CONNECT from PUBLIC on the database, so only its owner (and superusers) can log in to it. */
  closeDoor(database: string): Promise<void>;
  /** Apply every migration as the mind's own login; `onApplied` hears each file as it goes in. Resolves to how many files were applied. */
  migrate(connection: MindConnection, onApplied: (file: string) => void): Promise<{ total: number; applied: number }>;
  /** The starting rows: every outward flow explicitly off, and the embedding provider. */
  seedSettings(connection: MindConnection): Promise<void>;
  databaseExists(database: string): Promise<boolean>;
  /** Drop it, and any session still in it (WITH FORCE). Nothing if it is not there. */
  dropDatabase(database: string): Promise<void>;
  /** Drop it. Nothing if it is not there. */
  dropRole(role: string): Promise<void>;
  /** Whether pg_dump can be run. */
  backupAvailable(): Promise<boolean>;
  /** Write a custom-format dump of the database to `file` (made 0600 first). The password travels in PGPASSWORD of the child, never on its command line. */
  backup(connection: MindConnection, file: string): Promise<void>;
}

/** A name as an SQL identifier: in double quotes, a quote inside doubled. */
export const ident = (name: string): string => `"${name.replace(/"/g, '""')}"`;
/** A value as an SQL string literal: in single quotes, a quote inside doubled. */
export const literal = (value: string): string => `'${value.replace(/'/g, "''")}'`;

/** A name that databaseNamesFor could have made: lower case letters, digits and underscores, a letter first. */
export function safeName(name: string): string {
  if (!/^[a-z][a-z0-9_]{1,62}$/.test(name)) throw new Error("not a name this server makes");
  return name;
}

// SCRAM-SHA-256 (RFC 5802, RFC 7677): the password reaches Postgres only as this verifier.
const hmac = (key: Buffer, data: string | Buffer) => createHmac("sha256", key).update(data).digest();

/** The verifier Postgres stores for a password: SCRAM-SHA-256$<i>:<salt>$<StoredKey>:<ServerKey>. Printable ASCII passwords only. */
export function scramVerifier(password: string, salt: Buffer = randomBytes(16), iterations = 4096): string {
  if (!/^[\x20-\x7e]+$/.test(password)) throw new Error("a SCRAM verifier is made here only for a printable ASCII password");
  const salted = pbkdf2Sync(password, salt, iterations, 32, "sha256");
  const storedKey = createHash("sha256").update(hmac(salted, "Client Key")).digest();
  const serverKey = hmac(salted, "Server Key");
  return `SCRAM-SHA-256$${iterations}:${salt.toString("base64")}$${storedKey.toString("base64")}:${serverKey.toString("base64")}`;
}

export interface PgAdminOptions {
  host: string;
  port: number;
  user: string;
  password: string;
  /** The folder that holds pg_dump (LOCAL_POSTGRES_BIN_DIR); the PATH when unset. */
  binDir?: string;
  /**
   * Give pg_dump the password in a temporary PGPASSFILE rather than in its environment. A function says how the
   * file's path is to be written for the program (on Windows, a name it can read: install/winpath.ts).
   */
  passfile?: boolean | ((file: string) => Promise<string>);
  /** A program to run in place of pg_dump (tests): the command, and the arguments that come before pg_dump's own. */
  dump?: { command: string; leadingArgs?: string[] };
  migrationFiles?: () => MigrationFile[];
}

const DUMP_TIMEOUT_MS = 30 * 60_000;

/**
 * What pg_dump is given to run in: the few things a program needs to start, and the connection by environment.
 * Not the server's own environment, which carries the admin password and every other secret in the settings.
 */
export function dumpEnvironment(connection: MindConnection, passfile?: string): Record<string, string> {
  const out: Record<string, string> = {};
  // By name, whatever the case (Windows spells PATH "Path"), and each once.
  const allowed = new Set(["path", "systemroot", "temp", "tmp", "tmpdir", "lang", "lc_all", "tz"]);
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && allowed.has(name.toLowerCase())) out[name] = value;
  }
  // With a password file the password is in that file only (0600, removed after), not in the child's environment.
  if (passfile) out.PGPASSFILE = passfile;
  else out.PGPASSWORD = connection.password;
  Object.assign(out, {
    PGHOST: connection.host,
    PGPORT: String(connection.port),
    PGUSER: connection.user,
    PGDATABASE: connection.database,
  });
  return out;
}

/** A line of a password file: host:port:database:user:password, with a backslash or colon inside a field escaped. */
export function passfileLine(c: MindConnection): string {
  const field = (value: string | number) => String(value).replace(/\\/g, "\\\\").replace(/:/g, "\\:");
  return `${field(c.host)}:${field(c.port)}:${field(c.database)}:${field(c.user)}:${field(c.password)}\n`;
}

/** A private temporary password file for a child program (PGPASSFILE); `remove` deletes it. */
export function makePassfile(c: MindConnection): { file: string; remove(): void } {
  const file = path.join(tmpdir(), `teiresias-pass-${randomBytes(8).toString("hex")}`);
  writeFileSync(file, passfileLine(c), { mode: 0o600, flag: "wx" });
  try {
    chmodSync(file, 0o600);
  } catch {
    /* the OS has no modes (Windows): the temp folder is the user's own */
  }
  return { file, remove: () => rmSync(file, { force: true }) };
}

export class PostgresProvisioner implements MindProvisioner {
  constructor(private readonly options: PgAdminOptions) {}

  private async as<T>(database: string, work: (client: Client) => Promise<T>): Promise<T> {
    const client = new Client({
      host: this.options.host,
      port: this.options.port,
      user: this.options.user,
      password: this.options.password,
      database,
      connectionTimeoutMillis: 10_000,
      application_name: "teiresias-admin",
    });
    client.on("error", () => undefined);
    await client.connect();
    try {
      return await work(client);
    } finally {
      await client.end().catch(() => undefined);
    }
  }

  // The statements are built, and their names checked, before anything connects: a name that is not one this
  // server makes never reaches Postgres.

  async createRole(role: string, password: string): Promise<void> {
    const sql = `CREATE ROLE ${ident(safeName(role))} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD ${literal(scramVerifier(password))}`;
    await this.as("postgres", (c) => c.query(sql));
  }

  async roleExists(role: string): Promise<boolean> {
    const name = safeName(role);
    return this.as("postgres", async (c) => (await c.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [name])).rowCount === 1);
  }

  async setRolePassword(role: string, password: string): Promise<void> {
    const sql = `ALTER ROLE ${ident(safeName(role))} PASSWORD ${literal(scramVerifier(password))}`;
    await this.as("postgres", (c) => c.query(sql));
  }

  async createDatabase(database: string, owner: string): Promise<void> {
    const sql = `CREATE DATABASE ${ident(safeName(database))} OWNER ${ident(safeName(owner))}`;
    await this.as("postgres", (c) => c.query(sql));
  }

  async addVector(database: string): Promise<void> {
    const name = safeName(database);
    await this.as(name, (c) => c.query("CREATE EXTENSION IF NOT EXISTS vector"));
  }

  async closeDoor(database: string): Promise<void> {
    const sql = `REVOKE CONNECT ON DATABASE ${ident(safeName(database))} FROM PUBLIC`;
    await this.as("postgres", (c) => c.query(sql));
  }

  async migrate(connection: MindConnection, onApplied: (file: string) => void) {
    const files = (this.options.migrationFiles ?? readMigrationFiles)();
    const applied = await migrateDatabase(connectionUrl(connection), files, { log: (line) => onApplied(line.replace(/^applied /, "")) });
    return { total: files.length, applied: applied.length };
  }

  async seedSettings(connection: MindConnection): Promise<void> {
    const client = new Client({ connectionString: connectionUrl(connection), connectionTimeoutMillis: 10_000, application_name: "teiresias-admin" });
    client.on("error", () => undefined);
    await client.connect();
    try {
      for (const flow of EXTERNAL_FLOWS) {
        await client.query(
          `INSERT INTO mind_settings (key, value) VALUES ($1, 'false'::jsonb) ON CONFLICT (key) DO NOTHING`,
          [flow.key],
        );
      }
      await client.query(
        `INSERT INTO mind_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO NOTHING`,
        [EMBEDDING_PROVIDER_KEY, JSON.stringify(DEFAULT_EMBEDDING_PROVIDER)],
      );
      // A new mind is asked before a gist is made (audit 5, finding 1; Decision A, 27 Nov 2026): consolidation offers
      // gists in ritual_tend and archives nothing. The rest of the row is the house's numbers, as with no row.
      await client.query(
        `INSERT INTO mind_settings (key, value) VALUES ('forgetting', $1::jsonb) ON CONFLICT (key) DO NOTHING`,
        [JSON.stringify(NEW_MIND_FORGETTING)],
      );
    } finally {
      await client.end().catch(() => undefined);
    }
  }

  async databaseExists(database: string): Promise<boolean> {
    return this.as("postgres", async (c) => (await c.query("SELECT 1 FROM pg_database WHERE datname = $1", [database])).rowCount === 1);
  }

  async dropDatabase(database: string): Promise<void> {
    const sql = `DROP DATABASE IF EXISTS ${ident(safeName(database))} WITH (FORCE)`;
    await this.as("postgres", (c) => c.query(sql));
  }

  /** End every session in a database (but this one), so it can be renamed. Nothing if it is not there. */
  async terminateSessions(database: string): Promise<void> {
    const name = safeName(database);
    await this.as("postgres", (c) => c.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()", [name]));
  }

  /** Rename a database (it must have no session in it). Its owner, its contents and who may connect go with it. */
  async renameDatabase(from: string, to: string): Promise<void> {
    const sql = `ALTER DATABASE ${ident(safeName(from))} RENAME TO ${ident(safeName(to))}`;
    await this.as("postgres", (c) => c.query(sql));
  }

  async dropRole(role: string): Promise<void> {
    const sql = `DROP ROLE IF EXISTS ${ident(safeName(role))}`;
    await this.as("postgres", (c) => c.query(sql));
  }

  private dumpCommand(): string {
    if (this.options.dump) return this.options.dump.command;
    return this.options.binDir ? path.join(this.options.binDir, process.platform === "win32" ? "pg_dump.exe" : "pg_dump") : "pg_dump";
  }

  private dumpArgs(args: string[]): string[] {
    return [...(this.options.dump?.leadingArgs ?? []), ...args];
  }

  async backupAvailable(): Promise<boolean> {
    return new Promise((resolve) => {
      try {
        const child = spawn(this.dumpCommand(), this.dumpArgs(["--version"]), { stdio: "ignore", windowsHide: true });
        child.once("error", () => resolve(false));
        child.once("exit", (code) => resolve(code === 0));
      } catch {
        resolve(false);
      }
    });
  }

  async backup(connection: MindConnection, file: string): Promise<void> {
    // The dump holds the mind's memory: the file exists, empty and private, before anything is written to it.
    closeSync(openSync(file, "w", 0o600));
    try {
      chmodSync(file, 0o600);
    } catch {
      /* the OS has no modes (Windows) */
    }
    const args = [
      "--format=custom", "--no-password", `--file=${file}`,
      `--host=${connection.host}`, `--port=${connection.port}`, `--username=${connection.user}`, `--dbname=${connection.database}`,
    ];
    const passfile = this.options.passfile ? makePassfile(connection) : null;
    try {
      const passfilePath = passfile
        ? (typeof this.options.passfile === "function" ? await this.options.passfile(passfile.file) : passfile.file)
        : undefined;
      await new Promise<void>((resolve, reject) => {
        // The password is in the child's environment only, or in a private file that is gone when it is done.
        const child = spawn(this.dumpCommand(), this.dumpArgs(args), {
          env: dumpEnvironment(connection, passfilePath),
          stdio: ["ignore", "ignore", "pipe"],
          windowsHide: true,
        });
        let errors = "";
        child.stderr.on("data", (chunk: Buffer) => {
          if (errors.length < 2000) errors += chunk.toString("utf8");
        });
        const timer = setTimeout(() => {
          child.kill();
          reject(new Error("pg_dump took too long and was stopped"));
        }, DUMP_TIMEOUT_MS);
        child.once("error", (error) => {
          clearTimeout(timer);
          reject(new Error(`pg_dump could not be run (${(error as NodeJS.ErrnoException).code ?? "error"})`));
        });
        child.once("exit", (code) => {
          clearTimeout(timer);
          if (code === 0) {
            // A dump that exited well but wrote nothing is not a backup.
            let size = 0;
            try {
              size = statSync(file).size;
            } catch {
              /* missing: size stays 0 */
            }
            if (size > 0) resolve();
            else reject(new Error("pg_dump finished but wrote nothing"));
          }
          else reject(new Error(`pg_dump stopped with exit code ${code}: ${errors.trim().split("\n")[0] ?? ""}`.trim()));
        });
      });
    } catch (error) {
      rmSync(file, { force: true });
      throw error;
    } finally {
      passfile?.remove();
    }
  }
}
