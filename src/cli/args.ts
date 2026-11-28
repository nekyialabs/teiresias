/**
 * The command line, read: one command, its positional arguments and a handful of options, each as
 * `--name value` or `--name=value`. Nothing secret is ever an option; keys and passwords come from files and the
 * environment, never from the command line, where other users' tools can see them.
 */
import * as say from "../voice/cli";

export interface Flags {
  home?: string;
  to?: string;
  /** backup: keep this many of the backups `teiresias backup` made in that folder, the newest, and remove the older ones. */
  keep?: string;
  name?: string;
  /** init: the first mind's short name, when its name does not make one (--slug). */
  slug?: string;
  /** restore: the first mind's short name, for a backup whose settings name none (--base-slug). */
  baseSlug?: string;
  /** init: the first mind's pronouns (--pronouns), asked for on a terminal when not given. */
  pronouns?: string;
  timezone?: string;
  /** init: names the dashboard also answers to (repeatable). */
  allowedHost: string[];
  /** service install: run as this user (a system service needs one). */
  runAs?: string;
  force: boolean;
  /** setup-code: make a new code, in place of the old. */
  new: boolean;
  externalPostgres: boolean;
  /** service: say what would be done and do none of it. */
  dryRun: boolean;
  /** service install: a per-user service (the default on Linux). */
  user: boolean;
  /** service install: a service for the whole computer (Linux; needs sudo). */
  system: boolean;
  /** update: only look (it does not change anything), and say what was found. */
  check: boolean;
  /** update --check: print what was found as JSON, for a script. */
  json: boolean;
  /** update, restore: go ahead without asking. */
  yes: boolean;
  /** update: print the log of the last update. */
  log: boolean;
  /** update: finish putting things right after an update that stopped part-way. */
  recover: boolean;
  /** update: carry out this plan (the updater, started by the terminal or the page; not for a person to use). */
  run?: string;
  /** compat: the layer file to check (default: teiresias-layer.json in the home). */
  layer?: string;
  /** update --check, compat: look at this list of releases (an https:// address or a folder) instead of the usual one. */
  feed?: string;
  /** embedder move: which mind (its short name). */
  mind?: string;
  /** skill pack: the zip to write. */
  out?: string;
  /** embedder move: do it; without this it only counts what would move. */
  apply: boolean;
  help: boolean;
  version: boolean;
}

export interface ParsedArgs {
  command: string | null;
  positional: string[];
  flags: Flags;
}

/** A question was asked and the input closed (Ctrl-D, a pipe that ended) before it was answered. */
export class InputClosed extends Error {
  constructor() {
    super("the input was closed before the question was answered");
    this.name = "InputClosed";
  }
}

/** The command line was not understood; the message says how. */
export class UsageError extends Error {}

const WITH_VALUE = new Set(["home", "to", "name", "slug", "base-slug", "pronouns", "timezone", "allowed-host", "run-as", "layer", "feed", "run", "mind", "out", "keep"]);
const SWITCHES: Record<string, keyof Flags> = {
  force: "force",
  new: "new",
  "external-postgres": "externalPostgres",
  "dry-run": "dryRun",
  user: "user",
  system: "system",
  check: "check",
  json: "json",
  yes: "yes",
  log: "log",
  recover: "recover",
  apply: "apply",
  help: "help",
  version: "version",
};

export const COMMANDS = ["init", "start", "stop", "status", "doctor", "backup", "restore", "service", "hosts", "setup-code", "update", "compat", "embedder", "skill"] as const;

export function parseArgs(argv: readonly string[]): ParsedArgs {
  const flags: Flags = { allowedHost: [], force: false, new: false, externalPostgres: false, dryRun: false, user: false, system: false, check: false, json: false, yes: false, log: false, recover: false, apply: false, help: false, version: false };
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h") {
      flags.help = true;
      continue;
    }
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    const name = arg.slice(2, eq === -1 ? undefined : eq);
    if (WITH_VALUE.has(name)) {
      const value = eq === -1 ? argv[++i] : arg.slice(eq + 1);
      if (value === undefined || value === "" || (eq === -1 && value.startsWith("--"))) throw new UsageError(say.OPTION_NEEDS_VALUE(`--${name}`));
      if (name === "allowed-host") flags.allowedHost.push(value);
      else if (name === "run-as") flags.runAs = value;
      else if (name === "base-slug") flags.baseSlug = value;
      else (flags as unknown as Record<string, unknown>)[name] = value;
    } else if (name in SWITCHES) {
      if (eq !== -1) throw new UsageError(say.UNKNOWN_OPTION(arg));
      (flags as unknown as Record<string, unknown>)[SWITCHES[name]] = true;
    } else {
      throw new UsageError(say.UNKNOWN_OPTION(`--${name}`));
    }
  }
  const [command, ...rest] = positional;
  return { command: command ?? null, positional: rest, flags };
}
