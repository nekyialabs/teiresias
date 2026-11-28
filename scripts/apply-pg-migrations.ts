/**
 * Apply the migrations in migrations/postgres to the database at PG_URL:
 *
 *   PG_URL=postgres://... npm run migrate
 *
 * A thin wrapper: src/db/migrate.ts does the work (advisory lock,
 * schema_migrations, a transaction per file, checksums). Safe to run on every
 * deploy; with nothing new it applies nothing.
 */

import { Client } from "pg";

import { MigrationError, migrate, pgClientExecutor, readMigrationFiles } from "../src/db/migrate";

async function main(): Promise<number> {
  const connectionString = process.env.PG_URL;
  if (!connectionString) {
    console.error("PG_URL required");
    return 1;
  }
  const client = new Client({ connectionString });
  await client.connect();
  try {
    const result = await migrate(pgClientExecutor(client), readMigrationFiles(), { log: (line) => console.log(`  ${line}`) });
    console.log(result.applied.length ? `${result.applied.length} applied, ${result.alreadyApplied.length} already there` : "up to date");
    return 0;
  } catch (e) {
    console.error(e instanceof MigrationError ? `STOPPED: ${e.message}` : e);
    return 1;
  } finally {
    await client.end();
  }
}

main().then((code) => {
  process.exitCode = code;
});
