/**
 * At start, bring the databases of the minds added from the dashboard up to date, as the server does for the
 * minds its settings name (db/migrate-database.ts). The difference is what a failure means: a mind named in the
 * settings stops the start, because the operator wrote it down and meant it. A mind added here whose database
 * will not come up, or has versions this code does not know, is not served this run (and says why in the log and
 * in the admin view) while the rest of the house starts: one broken mind must not take the others down.
 */
import { migrateMinds } from "../db/migrate-database";
import { errClass } from "../shared/err-class";
import type { MigrationFile } from "../db/migrate";
import type { Minds } from "./minds";

export async function migrateRegistryMinds(
  minds: Minds,
  options: { log?: (line: string) => void; warn?: (line: string) => void; files?: MigrationFile[] } = {},
): Promise<void> {
  const log = options.log ?? (() => {});
  const warn = options.warn ?? (() => {});
  for (const mind of minds.list()) {
    // A mind half-way through being deleted is left as it is; deleting it again finishes the job.
    if (mind.status === "deleting") continue;
    try {
      await migrateMinds([{ slug: mind.slug, databaseUrl: minds.connectionUrlOf(mind) }], { files: options.files, log });
    } catch (error) {
      minds.markUnavailable(mind.slug, "migrations");
      // The class only: a database error's message can carry more than a log should keep.
      warn(`${mind.slug} is not being served: its database could not be brought up to date (${errClass(error)})`);
    }
  }
}
