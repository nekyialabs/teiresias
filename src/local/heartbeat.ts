import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** The file a heartbeat check (a timer of your own, on a server set up by hand) reads. */
const HEARTBEAT_FILE = "heartbeat";

/**
 * After a tick in which every mind succeeded, say so on disk. A check
 * can alert when this file is older than 90 minutes, which covers the
 * timer stopped, the tick failing, Postgres down and the server off.
 * Written beside the data (LOCAL_MIND_DATA_DIR, default
 * /var/lib/teiresias) through a temporary file, so the check never reads
 * half a line. The check uses the file's mtime; the time inside is for
 * people.
 */
export async function writeHeartbeat(dataDir: string, now: Date = new Date()): Promise<string> {
  const path = join(dataDir, HEARTBEAT_FILE);
  await mkdir(dataDir, { recursive: true });
  const tmp = `${path}.tmp`;
  await writeFile(tmp, `${now.toISOString()}\n`);
  await rename(tmp, path);
  return path;
}
