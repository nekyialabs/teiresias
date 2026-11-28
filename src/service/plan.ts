/**
 * What it takes to run Teiresias at login or at boot, per OS, worked out as plain data: the files to write and the
 * commands to run. Nothing here touches the computer, so the same plan is printed by --dry-run, checked by tests and
 * carried out by run.ts.
 *
 *   Linux    a systemd unit: per user (~/.config/systemd/user) or for the whole computer (/etc/systemd/system)
 *   macOS    a launchd LaunchAgent in ~/Library/LaunchAgents
 *   Windows  a Task Scheduler task at logon for this user, started through `conhost.exe --headless` so that no
 *            console window opens, and running `teiresias service run`, a small supervisor that starts Teiresias
 *            again if it stops with an error (conhost does not pass its program's exit code on, so Task Scheduler
 *            could not tell a crash from a clean stop)
 *
 * Every program it names is the node that came with the install and the dist/cli.mjs beside it, by absolute path.
 */
import path from "node:path";

import * as say from "../voice/cli";

/** The names the service is known by. */
export const UNIT_NAME = "teiresias.service";
export const LAUNCHD_LABEL = "org.teiresias.server";
export const TASK_NAME = "Teiresias";

export type ServiceMode = "user" | "system";

export interface PlanInputs {
  platform: NodeJS.Platform;
  /** The node that runs the program, and the program (dist/cli.mjs), by absolute path. */
  nodePath: string;
  cliPath: string;
  /** Passed on as --home when the person named a home; otherwise the program works it out as usual. */
  home?: string;
  /** Linux: settings the unit sets for the program (the XDG folders the home was found by, when the shell set them). */
  environment?: Array<[string, string]>;
  mode: ServiceMode;
  /** Linux system service: the person it runs as. */
  runAs?: string;
  /** The person's home folder (the macOS agent and the Linux user unit are filed under it). */
  userHome: string;
  /** macOS: the person's numeric id, for launchctl's gui/<uid> domain. */
  uid?: number;
  /** Windows: DOMAIN\name of the person the task belongs to, and the Windows folder. */
  windowsUser?: string;
  windowsDir?: string;
}

export interface PlannedFile {
  path: string;
  content: string;
  /** Needs the administrator (root). */
  root?: boolean;
  /** How the file is written to disk (the Windows task file is UTF-16). */
  encoding?: "utf8" | "utf16le";
}

export interface PlannedStep {
  /** What the step is for, in a few words. */
  label: string;
  command: string;
  args: string[];
  /** A failure is not a problem (the thing was not there to remove). */
  optional?: boolean;
  root?: boolean;
}

export interface ServicePlan {
  platform: NodeJS.Platform;
  mode: ServiceMode;
  /** What the service is called on this system. */
  name: string;
  /** The files install writes (and uninstall takes away). */
  files: PlannedFile[];
  /** Folders install makes first. */
  folders: string[];
  /** Install: run these after the files are written. */
  install: PlannedStep[];
  /** Start now (install is refused while Teiresias is already running, so this never starts a second copy). */
  start: PlannedStep[];
  /** Uninstall: run these, then take the files away. */
  uninstall: PlannedStep[];
  restart: PlannedStep[];
  /** One command that says whether the service is registered and what state it is in. */
  status: PlannedStep;
  /** The command line the service runs, for display. */
  commandLine: string;
  /** Said after install: things the person should know. */
  notes: string[];
  needsRoot: boolean;
}

// ─── Quoting ─────────────────────────────────────────────────────────────────

/** One word of a systemd ExecStart line: plain, or in double quotes with the characters systemd reads escaped. */
export function systemdWord(word: string): string {
  if (/^[A-Za-z0-9_\-.\/:=@+]+$/.test(word)) return word;
  return `"${word.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%").replace(/\$/g, "$$$$")}"`;
}

export const xmlEscape = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

/** One word of a Windows command line, quoted when it has a space or a quote. */
export function windowsWord(word: string): string {
  return /[\s"]/.test(word) || word === "" ? `"${word.replace(/"/g, '\\"')}"` : word;
}

// ─── The command each system runs ────────────────────────────────────────────

function programWords(input: PlanInputs, subcommand: string[]): string[] {
  return [input.nodePath, input.cliPath, ...subcommand, ...(input.home ? ["--home", input.home] : [])];
}

// ─── Linux ───────────────────────────────────────────────────────────────────

export function systemdUnit(input: PlanInputs): string {
  const exec = programWords(input, ["start"]).map(systemdWord).join(" ");
  const system = input.mode === "system";
  return [
    "[Unit]",
    "Description=Teiresias, a mind's memory",
    "Documentation=https://github.com/nekyialabs/teiresias",
    "After=network.target",
    "",
    "[Service]",
    "Type=simple",
    ...(system && input.runAs ? [`User=${input.runAs}`] : []),
    ...(input.environment ?? []).map(([key, value]) => `Environment=${systemdWord(`${key}=${value}`)}`),
    `ExecStart=${exec}`,
    "# Starts again if it stops with an error; a stop on purpose (teiresias stop, systemctl stop) stays stopped.",
    "Restart=on-failure",
    "RestartSec=10",
    "# A stop waits for the tick in flight and for Postgres to shut down.",
    "TimeoutStopSec=120",
    "NoNewPrivileges=true",
    "",
    "[Install]",
    `WantedBy=${system ? "multi-user.target" : "default.target"}`,
    "",
  ].join("\n");
}

function linuxPlan(input: PlanInputs): ServicePlan {
  const system = input.mode === "system";
  const file = system ? `/etc/systemd/system/${UNIT_NAME}` : path.posix.join(input.userHome, ".config", "systemd", "user", UNIT_NAME);
  const ctl = (...args: string[]): string[] => (system ? args : ["--user", ...args]);
  const step = (label: string, args: string[], extra: Partial<PlannedStep> = {}): PlannedStep => ({
    label, command: "systemctl", args: ctl(...args), root: system, ...extra,
  });
  return {
    platform: "linux",
    mode: input.mode,
    name: UNIT_NAME,
    files: [{ path: file, content: systemdUnit(input), root: system }],
    folders: system ? [] : [path.posix.dirname(file)],
    install: [step("reload systemd", ["daemon-reload"]), step("start at login/boot", ["enable", UNIT_NAME])],
    start: [step("start it now", ["start", UNIT_NAME])],
    uninstall: [step("stop it and stop it starting at login/boot", ["disable", "--now", UNIT_NAME], { optional: true })],
    restart: [step("restart it", ["restart", UNIT_NAME])],
    status: step("ask systemd", ["show", UNIT_NAME, "--property=LoadState,UnitFileState,ActiveState,SubState,ExecMainPID"], { optional: true }),
    commandLine: programWords(input, ["start"]).map(systemdWord).join(" "),
    notes: system
      ? [`The service runs as ${input.runAs ?? "you"}, and starts when the computer boots.`]
      : [
          "It starts when you log in, and stops when you log out.",
          "On a server nobody logs in to, make it start at boot and keep running after you log out: sudo loginctl enable-linger $USER",
        ],
    needsRoot: system,
  };
}

// ─── macOS ───────────────────────────────────────────────────────────────────

export function launchdPlist(input: PlanInputs, logFile: string): string {
  const arg = (text: string): string => `    <string>${xmlEscape(text)}</string>`;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key>",
    `  <string>${LAUNCHD_LABEL}</string>`,
    "  <key>ProgramArguments</key>",
    "  <array>",
    ...programWords(input, ["start"]).map(arg),
    "  </array>",
    "  <key>RunAtLoad</key>",
    "  <true/>",
    "  <!-- Starts again if it stops with an error; a stop on purpose (teiresias stop) stays stopped. -->",
    "  <key>KeepAlive</key>",
    "  <dict>",
    "    <key>SuccessfulExit</key>",
    "    <false/>",
    "  </dict>",
    "  <key>ThrottleInterval</key>",
    "  <integer>10</integer>",
    "  <key>ExitTimeOut</key>",
    "  <integer>120</integer>",
    "  <key>ProcessType</key>",
    "  <string>Background</string>",
    "  <key>StandardOutPath</key>",
    `  <string>${xmlEscape(logFile)}</string>`,
    "  <key>StandardErrorPath</key>",
    `  <string>${xmlEscape(logFile)}</string>`,
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

function darwinPlan(input: PlanInputs): ServicePlan {
  const agents = path.posix.join(input.userHome, "Library", "LaunchAgents");
  const plist = path.posix.join(agents, `${LAUNCHD_LABEL}.plist`);
  const logs = path.posix.join(input.userHome, "Library", "Logs", "Teiresias");
  const domain = `gui/${input.uid ?? 501}`;
  const target = `${domain}/${LAUNCHD_LABEL}`;
  const launchctl = (label: string, args: string[], optional = false): PlannedStep => ({ label, command: "launchctl", args, optional });
  return {
    platform: "darwin",
    mode: "user",
    name: LAUNCHD_LABEL,
    files: [{ path: plist, content: launchdPlist(input, path.posix.join(logs, "teiresias.log")) }],
    folders: [agents, logs],
    // bootstrap loads the agent and RunAtLoad starts it; a copy loaded earlier is taken out first so a changed file is read again.
    install: [launchctl("take out an earlier copy", ["bootout", target], true), launchctl("load it, which starts it", ["bootstrap", domain, plist])],
    start: [],
    uninstall: [launchctl("stop it and take it out of launchd", ["bootout", target], true)],
    restart: [launchctl("restart it", ["kickstart", "-k", target])],
    status: launchctl("ask launchd", ["print", target], true),
    commandLine: programWords(input, ["start"]).join(" "),
    notes: [`It starts when you log in. Its output goes to ${path.posix.join(logs, "teiresias.log")}.`],
    needsRoot: false,
  };
}

// ─── Windows ─────────────────────────────────────────────────────────────────

/** The Task Scheduler definition. conhost.exe --headless gives the program no console window. */
export function taskXml(input: PlanInputs): string {
  const windir = input.windowsDir ?? "C:\\Windows";
  const conhost = `${windir}\\System32\\conhost.exe`;
  const args = ["--headless", ...programWords(input, ["service", "run"])].map(windowsWord).join(" ");
  const user = xmlEscape(input.windowsUser ?? "");
  return [
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    "  <RegistrationInfo>",
    "    <Description>Teiresias keeps a mind's memory on this computer. It starts when you sign in and has no window. Remove it with: teiresias service uninstall</Description>",
    "  </RegistrationInfo>",
    "  <Triggers>",
    "    <LogonTrigger>",
    "      <Enabled>true</Enabled>",
    `      <UserId>${user}</UserId>`,
    "      <Delay>PT15S</Delay>",
    "    </LogonTrigger>",
    "  </Triggers>",
    "  <Principals>",
    '    <Principal id="Author">',
    `      <UserId>${user}</UserId>`,
    "      <LogonType>InteractiveToken</LogonType>",
    "      <RunLevel>LeastPrivilege</RunLevel>",
    "    </Principal>",
    "  </Principals>",
    "  <Settings>",
    "    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>",
    "    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>",
    "    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>",
    "    <AllowHardTerminate>true</AllowHardTerminate>",
    "    <StartWhenAvailable>true</StartWhenAvailable>",
    "    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>",
    "    <IdleSettings>",
    "      <StopOnIdleEnd>false</StopOnIdleEnd>",
    "      <RestartOnIdle>false</RestartOnIdle>",
    "    </IdleSettings>",
    "    <AllowStartOnDemand>true</AllowStartOnDemand>",
    "    <Enabled>true</Enabled>",
    "    <Hidden>false</Hidden>",
    "    <RunOnlyIfIdle>false</RunOnlyIfIdle>",
    "    <WakeToRun>false</WakeToRun>",
    "    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>",
    "    <Priority>7</Priority>",
    "    <RestartOnFailure>",
    "      <Interval>PT1M</Interval>",
    "      <Count>999</Count>",
    "    </RestartOnFailure>",
    "  </Settings>",
    '  <Actions Context="Author">',
    "    <Exec>",
    `      <Command>${xmlEscape(conhost)}</Command>`,
    `      <Arguments>${xmlEscape(args)}</Arguments>`,
    "    </Exec>",
    "  </Actions>",
    "</Task>",
    "",
  ].join("\r\n");
}

function win32Plan(input: PlanInputs, taskFile: string): ServicePlan {
  const schtasks = (label: string, args: string[], optional = false): PlannedStep => ({ label, command: "schtasks.exe", args, optional });
  return {
    platform: "win32",
    mode: "user",
    name: TASK_NAME,
    files: [{ path: taskFile, content: taskXml(input), encoding: "utf16le" }],
    folders: [],
    install: [schtasks("register the task", ["/Create", "/TN", TASK_NAME, "/XML", taskFile, "/F"])],
    start: [schtasks("start it now", ["/Run", "/TN", TASK_NAME])],
    uninstall: [schtasks("remove the task", ["/Delete", "/TN", TASK_NAME, "/F"], true)],
    restart: [schtasks("start it", ["/Run", "/TN", TASK_NAME])],
    status: schtasks("ask Task Scheduler", ["/Query", "/TN", TASK_NAME, "/FO", "CSV", "/V", "/NH"], true),
    commandLine: `conhost.exe ${["--headless", ...programWords(input, ["service", "run"])].map(windowsWord).join(" ")}`,
    notes: [
      "It starts about fifteen seconds after you sign in, with no window, and starts again a minute after it stops with an error.",
      "Its output goes to service.log in the Teiresias data folder.",
    ],
    needsRoot: false,
  };
}

export class PlanError extends Error {}

/** A line break, a tab or any other control character in a value would end a line of the unit or the task, or break the XML, and start another. */
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/** A user name as Linux has them (what `useradd` accepts, without the odd ones). */
const USER_NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,31}$/;

/** Everything that is about to be written into a file the system will read as instructions is checked first. */
export function assertSafeInputs(input: PlanInputs, taskFile = ""): void {
  const values: Array<[string, string | undefined]> = [
    ["the Node program", input.nodePath],
    ["the Teiresias program", input.cliPath],
    ["the home folder given with --home", input.home],
    ["your home folder", input.userHome],
    ["the user name", input.runAs],
    ["the Windows user name", input.windowsUser],
    ["the Windows folder", input.windowsDir],
    ["the task file", taskFile],
    ...(input.environment ?? []).map(([key, value]): [string, string] => [key, value]),
  ];
  for (const [what, value] of values) {
    if (value !== undefined && CONTROL.test(value)) throw new PlanError(say.SERVICE_BAD_VALUE(what));
  }
  if (input.runAs !== undefined && !USER_NAME.test(input.runAs)) throw new PlanError(say.SERVICE_BAD_USER(input.runAs.replace(CONTROL, "?").slice(0, 40)));
}

/** `taskFile` is where the Windows task definition is written for schtasks to read (a temporary file, taken away after). */
export function buildPlan(input: PlanInputs, taskFile = ""): ServicePlan {
  assertSafeInputs(input, taskFile);
  if (input.platform === "win32") return win32Plan(input, taskFile);
  if (input.platform === "darwin") return darwinPlan(input);
  return linuxPlan(input);
}
