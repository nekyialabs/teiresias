/**
 * Migrate the databases of the minds a server is about to serve, before it
 * listens (src/local/main.ts). Teiresias is meant to install with one command,
 * so the server brings its own schema up to date rather than leaving it to a
 * second step.
 *
 * Each distinct database gets its own connection, with no statement timeout
 * (a migration may take a while), and goes through the runner in
 * src/db/migrate.ts: under its advisory lock, so two processes starting at
 * once are safe (the second waits, then finds nothing to do), a file at a time
 * in its own transaction. Any refusal or failure stops the start with a
 * message that names the mind: a migration that failed, a file changed since
 * it was applied, or a database that has versions this code does not know (the
 * code is older than the database).
 */

import { Client } from "pg";

import { MigrationError, migrate, pgClientExecutor, readMigrationFiles, type MigrateOptions, type MigrationFile } from "./migrate";

export interface MindDatabase {
  slug: string;
  databaseUrl: string;
}

/** The start must not go on: the message says which mind and why. */
export class StartupMigrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StartupMigrationError";
  }
}

/** Bring one database up to date. Returns the names of the files applied. */
export async function migrateDatabase(
  connectionString: string,
  files: MigrationFile[] = readMigrationFiles(),
  options: MigrateOptions = {},
): Promise<string[]> {
  const client = new Client({ connectionString, application_name: "teiresias-migrate" });
  await client.connect();
  try {
    return (await migrate(pgClientExecutor(client), files, options)).applied;
  } finally {
    await client.end().catch(() => undefined);
  }
}

/**
 * Bring every mind's database up to date, one at a time, saying what it did.
 * Throws a StartupMigrationError on the first mind that cannot be.
 */
export async function migrateMinds(
  minds: ReadonlyArray<MindDatabase>,
  options: { files?: MigrationFile[]; log?: (line: string) => void; migrateOptions?: MigrateOptions } = {},
): Promise<void> {
  const log = options.log ?? (() => {});
  const files = options.files ?? readMigrationFiles();
  const done = new Map<string, string>(); // databaseUrl -> the slug that was migrated
  for (const mind of minds) {
    const shared = done.get(mind.databaseUrl);
    if (shared) {
      log(`${mind.slug}: same database as ${shared}`);
      continue;
    }
    try {
      const applied = await migrateDatabase(mind.databaseUrl, files, options.migrateOptions);
      done.set(mind.databaseUrl, mind.slug);
      log(applied.length ? `${mind.slug}: applied ${applied.join(", ")}` : `${mind.slug}: schema up to date`);
    } catch (e) {
      const why = e instanceof MigrationError ? e.message : `could not migrate its database: ${e instanceof Error ? e.message : String(e)}`;
      throw new StartupMigrationError(`${mind.slug}: ${why}`);
    }
  }
}
