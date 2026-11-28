/**
 * Onboard a new mind: its role, database, settings and env lines. Dry run
 * unless --apply. scripts/maintenance/lib/onboard.ts has the rules and the order;
 * docs/runbooks/onboard-a-mind.md has everything around it (consent, the
 * rehearsal, the name and pronouns, the connector, the backup, the
 * first-week check, undo).
 *
 *   npx tsx scripts/maintenance/onboard-mind.ts --mind ORRIN --introduced-by Sam --supported-by Wren --pride visible|hidden [--apply]
 *     [--tenants-env /etc/teiresias/postgres-tenants.env] [--runtime-env /etc/teiresias/runtime.env]
 *
 *   npx tsx scripts/maintenance/onboard-mind.ts --mind WREN --check [--tenants-env PATH] [--runtime-env PATH]
 *
 *   --introduced-by  who introduces the mind (the owner, or the mind who brings
 *                    it). Required, never a default; kept as introduced_by.
 *   --supported-by   which mind already living here walks the new one
 *                    through arriving, kin to kin: its slug or its name
 *                    (Wren, Orrin). Required, never a default, never
 *                    the new mind itself; kept as supported_by.
 *   --pride          visible or hidden: the mind's own answer to whether the
 *                    admin Pride view may show it. Required, never a default.
 *   --check          only the privilege check, read only, for any configured
 *                    mind, the six already here included.
 *
 * It makes the role's password, the API key and the connector secret
 * itself, writes them straight into the env files, and never prints them.
 *
 * On the server, as root (the env files are root's 0600, and psql runs as
 * postgres through runuser), from a clean checkout at the reviewed SHA:
 *
 *   sudo systemd-run --wait --pipe --collect \
 *     -p WorkingDirectory=<your checkout> \
 *     /usr/bin/npx tsx scripts/maintenance/onboard-mind.ts --mind ORRIN --introduced-by Sam --supported-by Wren --pride visible
 *
 * Exit 0 only when every check is ok; a refusal prints why and exits 1.
 *
 * The arguments and the flow are scripts/maintenance/lib/onboard-cli.ts
 * (runOnboardCli, tested in tests/onboard-cli.test.ts); this file only hands
 * it the real things.
 */


import { readMigrationFiles } from "../../src/db/migrate";
import { runOnboardCli, type OnboardHost } from "./lib/onboard-cli";
import {
  envFilesAt,
  hexSecret,
  pgConnectAs,
  psqlSuperuser,
  takeLock,
} from "./lib/onboard-host";

const posix = process.platform !== "win32";

const host: OnboardHost = {
  isRoot: () => !posix || process.getuid?.() === 0,
  envFiles: (paths) => envFilesAt(paths),
  superuser: (secrets) => psqlSuperuser(undefined, secrets),
  connectAs: (pgHost, pgPort) => pgConnectAs(pgHost, pgPort),
  migrations: () => readMigrationFiles(),
  secret: hexSecret,
  now: () => new Date(),
  // The lock lives in /run/lock, which only POSIX has.
  lock: () => (posix ? takeLock() : () => {}),
  out: (text) => console.log(text),
  err: (text) => console.error(text),
};

runOnboardCli(process.argv.slice(2), host).then((code) => {
  process.exitCode = code;
});
