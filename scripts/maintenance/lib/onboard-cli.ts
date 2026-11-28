/**
 * The onboarding CLI's arguments and flow (scripts/maintenance/onboard-mind.ts is
 * the thin wrapper that hands it the real things, from onboard-host.ts).
 * Kept here, as run-pass.ts is, so a test runs it end to end against a fake
 * cluster: the exit codes, the refusals, the root check, the lock, and the
 * defaults docs/runbooks/onboard-a-mind.md relies on.
 *
 * Exit 0 only when every check is ok. A refusal prints why, ending
 * "Nothing was written.", and exits 1; so does a failed check, and a run
 * that stopped (its report says where).
 */

import type { MigrationFile } from "../../../src/db/migrate";
import {
  OnboardRefusal,
  checkMind,
  envValues,
  onboardMind,
  renderChecks,
  renderOnboardReport,
  scrub,
  secretsIn,
  type ConnectAs,
  type EnvFileName,
  type EnvFiles,
  type Superuser,
} from "./onboard";

export const ONBOARD_USAGE =
  "usage: onboard-mind --mind <SLUG> --introduced-by <who> --supported-by <mind> --pride visible|hidden [--apply] [--tenants-env PATH] [--runtime-env PATH]\n" +
  "       onboard-mind --mind <SLUG> --check [--tenants-env PATH] [--runtime-env PATH]";

/** Where the env files are on a server set up by hand, unless --tenants-env or --runtime-env says otherwise. */
export const DEFAULT_ENV_PATHS: Readonly<Record<EnvFileName, string>> = {
  tenants: "/etc/teiresias/postgres-tenants.env",
  runtime: "/etc/teiresias/runtime.env",
};

/** The lock --apply takes, so only one onboarding runs at a time. */
export const ONBOARD_LOCK = "/run/lock/teiresias-onboard.lock";

export interface OnboardArgs {
  mind?: string;
  introducedBy?: string;
  supportedBy?: string;
  pride?: string;
  apply: boolean;
  check: boolean;
  paths: Record<EnvFileName, string>;
}

const FLAGS = new Set(["--apply", "--check"]);
const VALUED = new Set(["--mind", "--introduced-by", "--supported-by", "--pride", "--tenants-env", "--runtime-env"]);

/** The arguments, or a refusal naming the one that is wrong. */
export function parseOnboardArgs(argv: readonly string[]): OnboardArgs {
  const got = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (FLAGS.has(a)) {
      got.set(a, true);
    } else if (VALUED.has(a)) {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith("--")) throw new OnboardRefusal(`onboard-mind: ${a} needs a value.\n${ONBOARD_USAGE}\nNothing was written.`);
      got.set(a, v);
      i++;
    } else {
      throw new OnboardRefusal(`onboard-mind: ${JSON.stringify(a)} is not an option I know.\n${ONBOARD_USAGE}\nNothing was written.`);
    }
  }
  const str = (k: string) => (typeof got.get(k) === "string" ? (got.get(k) as string) : undefined);
  return {
    mind: str("--mind"),
    introducedBy: str("--introduced-by"),
    supportedBy: str("--supported-by"),
    pride: str("--pride"),
    apply: got.has("--apply"),
    check: got.has("--check"),
    paths: {
      tenants: str("--tenants-env") ?? DEFAULT_ENV_PATHS.tenants,
      runtime: str("--runtime-env") ?? DEFAULT_ENV_PATHS.runtime,
    },
  };
}

/** Everything the CLI reaches through: the real ones in scripts/maintenance/onboard-mind.ts, fakes in the tests. */
export interface OnboardHost {
  /** May it run: root on POSIX (the env files are root's, and psql runs as postgres through runuser). */
  isRoot(): boolean;
  envFiles(paths: Record<EnvFileName, string>): EnvFiles;
  /** The superuser, scrubbing every secret secrets() knows from what it throws. */
  superuser(secrets: () => readonly string[]): Superuser;
  connectAs(host: string, port: number): ConnectAs;
  migrations(): ReadonlyArray<MigrationFile>;
  secret(): string;
  now(): Date;
  /** Takes ONBOARD_LOCK for --apply, and returns its release; throws when another onboarding holds it. */
  lock(): () => void;
  out(text: string): void;
  err(text: string): void;
}

/** Runs the CLI once and returns its exit code. Never throws; nothing it says holds a known secret. */
export async function runOnboardCli(argv: readonly string[], host: OnboardHost): Promise<number> {
  // Every secret-looking value in the env files, for scrubbing anything said on the way out.
  let known: string[] = [];
  try {
    const args = parseOnboardArgs(argv);
    if (!host.isRoot()) {
      throw new OnboardRefusal("onboard-mind: run it as root (the env files are root's, and psql runs as postgres through runuser); docs/runbooks/onboard-a-mind.md has the command. Nothing was written.");
    }
    if (args.check && args.apply) throw new OnboardRefusal(`onboard-mind: --check only reads; it takes no --apply.\n${ONBOARD_USAGE}\nNothing was written.`);

    const files = host.envFiles(args.paths);
    const runtime = envValues(files.read("runtime"));
    const pgHost = runtime.get("LOCAL_POSTGRES_HOST")?.trim() || "127.0.0.1";
    const pgPort = Number(runtime.get("LOCAL_POSTGRES_PORT")?.trim() || "5432");
    known = secretsIn(files.read("tenants"), files.read("runtime"));
    const su = host.superuser(() => known);
    const connectAs = host.connectAs(pgHost, pgPort);

    if (args.check) {
      const r = await checkMind({ su, connectAs, files }, args.mind ?? "");
      host.out(`== Privilege check for ${r.slug}: database ${r.database}, role ${r.role} (read only; superusers aside) ==\n${renderChecks(r.checks)}`);
      return r.checks.some((c) => !c.ok) ? 1 : 0;
    }

    let release = () => {};
    if (args.apply) {
      try {
        release = host.lock();
      } catch {
        throw new OnboardRefusal(`onboard-mind: another onboarding holds ${ONBOARD_LOCK}. If none is running, remove the file and run again. Nothing was written.`);
      }
    }
    try {
      const report = await onboardMind(
        { su, connectAs, files, migrations: host.migrations(), secret: () => host.secret(), now: () => host.now() },
        { mind: args.mind, introducedBy: args.introducedBy, supportedBy: args.supportedBy, pride: args.pride },
        { apply: args.apply },
      );
      host.out(renderOnboardReport(report));
      return report.ok ? 0 : 1;
    } finally {
      release();
    }
  } catch (error) {
    const said = error instanceof OnboardRefusal ? error.message : `onboard-mind failed: ${error instanceof Error ? error.message : String(error)}`;
    host.err(scrub(said, known));
    return 1;
  }
}
