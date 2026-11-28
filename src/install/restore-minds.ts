/**
 * Put some or all of the minds' databases back from a backup, into the cluster that is running: what an update does when it did
 * not take. (`teiresias restore` is the other thing: it makes a whole home, with a new cluster, out of a backup. An update's
 * put-back keeps the home, its cluster, its logins and its files exactly as they are and replaces only the databases.)
 *
 * The backup is read back and every file's hash checked first, so a backup that has gone bad stops the put-back before it has
 * touched a database. Then, for each mind, the live database is not dropped before the backup is known to restore: the dump is restored
 * into a new database beside it (`<name>_restoring`, as the superuser in one transaction that stops at the first error, as `restore`
 * does), the door is closed to other logins, and the new one is asked with the mind's own login. Only then do the names change places:
 * the live database is renamed `<name>_replaced` and the new one takes its name. The old copy is kept until the caller has seen the old
 * version answer, and dropped by `dropReplaced`. A dump that fails to restore leaves the live database exactly as it was. A `_replaced` copy
 * that is already there (an earlier try's) is never dropped to make room: it may be the only copy of what a failed run wrote, so it is
 * renamed with the time and kept, and the caller is told its name.
 */
import path from "node:path";

import { appliedVersions } from "./doctor";
import { verifyBackup } from "./backup";
import { loginFor, restoreDump } from "./restore";
import { makeMindDatabase, provisionerFor } from "./setup";
import type { InstallContext, PgTarget } from "./target";

export interface RestoredMind {
  slug: string;
  label: string;
  /** The database that was replaced and kept (drop it with `dropReplaced` once the old version has answered). */
  replaced: string;
}

/** What the caller is told as the databases change places, so that it can write each step down as it happens. */
export interface RestoreEvents {
  /** About to move this mind's live database aside and put the restored one in its place (told before the first rename). */
  swapping?(slug: string): void;
  /** A `_replaced` copy from an earlier try was found and kept under this name (it is not dropped). */
  kept?(slug: string, name: string): void;
}

const stampOf = (now: Date): string => now.toISOString().replace(/\D/g, "").slice(0, 14);

const within = (name: string, suffix: string): string => `${name.slice(0, 62 - suffix.length)}${suffix}`;
/** The name the restored copy has while it is made and checked. */
export const restoringName = (database: string): string => within(database, "_restoring");
/** The name the database that was replaced is kept under. */
export const replacedName = (database: string): string => within(database, "_replaced");

/** `slugs` names the minds to restore, or "all" for every mind in the backup. A slug the backup does not hold is an error. */
export async function restoreMindDatabases(
  ctx: InstallContext,
  target: PgTarget,
  backupDir: string,
  slugs: string[] | "all",
  onMind: (label: string) => void = () => undefined,
  events: RestoreEvents = {},
  now: () => Date = () => new Date(),
): Promise<RestoredMind[]> {
  const dir = path.resolve(backupDir);
  const manifest = await verifyBackup(dir);
  const wanted = slugs === "all" ? manifest.minds : manifest.minds.filter((m) => slugs.includes(m.slug));
  if (slugs !== "all") {
    const missing = slugs.filter((slug) => !manifest.minds.some((m) => m.slug === slug));
    if (missing.length > 0) throw new Error(`The backup does not hold ${missing.join(", ")}.`);
  }
  const p = provisionerFor(target);
  const done: RestoredMind[] = [];
  for (const entry of wanted) {
    const login = await loginFor(entry, ctx, target);
    onMind(entry.label);
    const side = { ...login, database: restoringName(login.database) };
    const kept = replacedName(login.database);
    // A leftover of an earlier try goes first; the live database is not touched until the copy beside it is whole.
    await p.dropDatabase(side.database);
    await makeMindDatabase(p, side);
    await restoreDump(target, side, entry, path.join(dir, ...entry.path.split("/")));
    await p.closeDoor(side.database);
    const asked = await appliedVersions(side);
    if (asked === "no-login" || asked === "no-table") {
      await p.dropDatabase(side.database).catch(() => undefined);
      throw new Error(`${entry.label}'s database, restored from the backup, did not answer as it should (${asked === "no-login" ? "it cannot be logged in to" : "it has no record of its changes"}), so the live database was left as it is.`);
    }
    // The swap: the live database aside (any session left in it ended), the restored one in its place. A copy an earlier try left is not in the way:
    // it is kept under another name, and said.
    if (await p.databaseExists(kept)) {
      const keptAs = within(login.database, `_replaced_${stampOf(now())}`);
      await p.terminateSessions(kept);
      await p.renameDatabase(kept, keptAs);
      events.kept?.(entry.slug, keptAs);
    }
    events.swapping?.(entry.slug);
    if (await p.databaseExists(login.database)) {
      await p.terminateSessions(login.database);
      await p.renameDatabase(login.database, kept);
    }
    await p.renameDatabase(side.database, login.database);
    done.push({ slug: entry.slug, label: entry.label, replaced: kept });
  }
  return done;
}

/** Drop the copies a put-back kept of the databases it replaced; `liveDatabases` are the names the minds' databases have now (nothing for a copy that is not there). */
export async function dropReplaced(target: PgTarget, liveDatabases: readonly string[]): Promise<void> {
  const p = provisionerFor(target);
  for (const database of liveDatabases) await p.dropDatabase(replacedName(database));
}
