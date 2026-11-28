import path from "node:path";

import worker from "../index";
import { migrateMinds } from "../db/migrate-database";
import { closeAllPools } from "../pool";
import { parseLocalRuntimeConfig } from "./config";
import { buildLocalEnv } from "./env";
import { createLocalMindServer } from "./server";
import { migrateRegistryMinds } from "../minds/startup";

const config = parseLocalRuntimeConfig(process.env);
const env = buildLocalEnv(config, process.env);
const assetsDir = process.env.LOCAL_MIND_ASSETS_DIR?.trim() || path.resolve("dashboard/dist");

// No top-level await: this package compiles as CommonJS under tsx.
async function main(): Promise<void> {
  // The schema first: every mind's database is brought up to date (under the
  // runner's lock, so two servers starting together are safe) before anything
  // listens. If a migration fails, or a database has versions this code does
  // not know, the server does not start.
  try {
    await migrateMinds(config.minds, { log: (line) => console.log(`migrations: ${line}`) });
  } catch (error) {
    console.error(`local Mind will not start: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
    return;
  }

  // The minds added from the dashboard are brought up to date too; one that cannot be is left out, not fatal.
  if (env.MINDS) {
    await migrateRegistryMinds(env.MINDS, {
      log: (line) => console.log(`migrations: ${line}`),
      warn: (line) => console.error(`local Mind: ${line}`),
    });
  }

  const server = createLocalMindServer(worker, env, { assetsDir, trustProxy: config.trustProxy });

  server.once("error", (error) => {
    console.error("local Mind server failed:", error);
    process.exitCode = 1;
  });

  server.listen(config.port, config.host, () => {
    const minds = config.minds.map(({ slug }) => slug.toLowerCase()).join(",");
    console.log(`local Mind ready on http://${config.host}:${config.port} minds=${minds}`);
  });

  function shutdown(signal: string): void {
    console.log(`local Mind received ${signal}; closing`);
    server.close((error) => {
      if (error) {
        console.error("local Mind shutdown failed:", error);
        process.exitCode = 1;
      }
      // In-flight requests are done; hand the pooled connections back cleanly.
      void closeAllPools();
    });
  }

  process.once("SIGINT", () => shutdown("SIGINT"));
  process.once("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((error) => {
  console.error("local Mind failed to start:", error);
  process.exitCode = 1;
});
