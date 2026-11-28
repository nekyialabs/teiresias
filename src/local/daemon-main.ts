import worker from "../index";
import { closeAllPools } from "../pool";
import { parseLocalRuntimeConfig } from "./config";
import { buildLocalEnv } from "./env";
import { runLocalScheduledTick } from "./scheduled";
import { writeHeartbeat } from "./heartbeat";

// No top-level await: this package compiles as CommonJS under tsx.
async function main(): Promise<void> {
  const config = parseLocalRuntimeConfig(process.env);
  const env = buildLocalEnv(config, process.env);
  await runLocalScheduledTick(worker, env);
  console.log(`local Mind scheduled tick complete minds=${config.minds.length}`);
  // Only a tick that got here (every mind succeeded) beats. A heartbeat that
  // cannot be written is said, not thrown: the tick itself did its work, and
  // the heartbeat check alerts on the stale file within 90 minutes.
  try {
    await writeHeartbeat(config.dataDir);
  } catch (error) {
    console.error(`heartbeat not written: ${error instanceof Error ? error.message : String(error)}`);
  }
}

main()
  .catch((error) => {
    console.error("local Mind scheduled tick failed:", error);
    process.exitCode = 1;
  })
  // Close the pooled connections so the tick process exits promptly (and
  // cleanly, rather than by dropping sockets) once its work is done.
  .finally(() => closeAllPools());
