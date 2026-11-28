// What each system is told when Teiresias is set to start on its own: the content of the unit, the agent and the task,
// and the commands. All of it is data (src/service/plan.ts); nothing here touches the computer.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

import { LAUNCHD_LABEL, buildPlan, launchdPlist, systemdUnit, systemdWord, taskXml, windowsWord, xmlEscape, type PlanInputs } from "../src/service/plan";

const base: PlanInputs = {
  platform: "linux",
  nodePath: "/home/ada/.local/share/teiresias/app/runtime/node",
  cliPath: "/home/ada/.local/share/teiresias/app/dist/cli.mjs",
  mode: "user",
  userHome: "/home/ada",
};

test("systemd: a user unit runs the bundled node on the program, restarts on failure only, and wants default.target", () => {
  const unit = systemdUnit(base);
  assert.match(unit, /^ExecStart=\/home\/ada\/\.local\/share\/teiresias\/app\/runtime\/node \/home\/ada\/\.local\/share\/teiresias\/app\/dist\/cli\.mjs start$/m);
  assert.match(unit, /^Restart=on-failure$/m);
  assert.match(unit, /^RestartSec=10$/m);
  assert.match(unit, /^WantedBy=default\.target$/m);
  assert.doesNotMatch(unit, /^User=/m);
  const plan = buildPlan(base);
  assert.equal(plan.files[0].path, "/home/ada/.config/systemd/user/teiresias.service");
  assert.equal(plan.needsRoot, false);
  assert.deepEqual(plan.install.map((s) => [s.command, ...s.args].join(" ")), ["systemctl --user daemon-reload", "systemctl --user enable teiresias.service"]);
  assert.deepEqual(plan.start.map((s) => s.args), [["--user", "start", "teiresias.service"]]);
  assert.match(plan.notes.join("\n"), /loginctl enable-linger/);
});

test("systemd: a system unit runs as the named user, is wanted by multi-user.target and is written to /etc", () => {
  const plan = buildPlan({ ...base, mode: "system", runAs: "ada" });
  assert.equal(plan.files[0].path, "/etc/systemd/system/teiresias.service");
  assert.equal(plan.files[0].root, true);
  assert.equal(plan.needsRoot, true);
  assert.match(plan.files[0].content, /^User=ada$/m);
  assert.match(plan.files[0].content, /^WantedBy=multi-user\.target$/m);
  assert.deepEqual(plan.install[1].args, ["enable", "teiresias.service"]);
});

test("systemd: a home that was named is passed on; a path with a space, a percent or a dollar is quoted so systemd reads it as one word", () => {
  const unit = systemdUnit({ ...base, nodePath: "/opt/my apps/node", home: "/srv/100%/$data" });
  assert.match(unit, /^ExecStart="\/opt\/my apps\/node" \/home\/ada\/\.local\/share\/teiresias\/app\/dist\/cli\.mjs start --home "\/srv\/100%%\/\$\$data"$/m);
  assert.equal(systemdWord("plain/path-1.mjs"), "plain/path-1.mjs");
  assert.equal(systemdWord('a"b'), '"a\\"b"');
});

test("launchd: the agent runs at load, restarts only after an error, and logs under ~/Library/Logs", () => {
  const plan = buildPlan({ ...base, platform: "darwin", nodePath: "/Users/ada/.local/share/teiresias/app/runtime/node", cliPath: "/Users/ada/.local/share/teiresias/app/dist/cli.mjs", userHome: "/Users/ada", uid: 501 });
  const plist = plan.files[0].content;
  assert.equal(plan.files[0].path, `/Users/ada/Library/LaunchAgents/${LAUNCHD_LABEL}.plist`);
  assert.match(plist, /<key>RunAtLoad<\/key>\s*<true\/>/);
  assert.match(plist, /<key>KeepAlive<\/key>\s*<dict>\s*<key>SuccessfulExit<\/key>\s*<false\/>/);
  assert.match(plist, /<string>\/Users\/ada\/\.local\/share\/teiresias\/app\/runtime\/node<\/string>\s*<string>\/Users\/ada\/\.local\/share\/teiresias\/app\/dist\/cli\.mjs<\/string>\s*<string>start<\/string>/);
  assert.match(plist, /<string>\/Users\/ada\/Library\/Logs\/Teiresias\/teiresias\.log<\/string>/);
  assert.deepEqual(plan.install.map((s) => [s.command, ...s.args].join(" ")), [
    `launchctl bootout gui/501/${LAUNCHD_LABEL}`,
    `launchctl bootstrap gui/501 /Users/ada/Library/LaunchAgents/${LAUNCHD_LABEL}.plist`,
  ]);
  assert.equal(plan.install[0].optional, true);
  assert.deepEqual(plan.restart[0].args, ["kickstart", "-k", `gui/501/${LAUNCHD_LABEL}`]);
  assert.match(launchdPlist(base, "/tmp/a&b.log"), /a&amp;b\.log/);
});

const windows: PlanInputs = {
  ...base,
  platform: "win32",
  nodePath: "C:\\Users\\Ada Lovelace\\AppData\\Local\\Programs\\Teiresias\\runtime\\node.exe",
  cliPath: "C:\\Users\\Ada Lovelace\\AppData\\Local\\Programs\\Teiresias\\dist\\cli.mjs",
  userHome: "C:\\Users\\Ada Lovelace",
  windowsUser: "PC\\Ada",
  windowsDir: "C:\\Windows",
};

test("task scheduler: a logon task for this user, run through conhost --headless so no window opens, restarting when it fails", () => {
  const xml = taskXml(windows);
  assert.match(xml, /<LogonTrigger>[\s\S]*<UserId>PC\\Ada<\/UserId>[\s\S]*<\/LogonTrigger>/);
  assert.match(xml, /<LogonType>InteractiveToken<\/LogonType>/);
  assert.match(xml, /<RunLevel>LeastPrivilege<\/RunLevel>/);
  assert.match(xml, /<Command>C:\\Windows\\System32\\conhost\.exe<\/Command>/);
  assert.match(xml, /<Arguments>--headless &quot;C:\\Users\\Ada Lovelace\\AppData\\Local\\Programs\\Teiresias\\runtime\\node\.exe&quot; &quot;C:\\Users\\Ada Lovelace\\AppData\\Local\\Programs\\Teiresias\\dist\\cli\.mjs&quot; service run<\/Arguments>/);
  assert.match(xml, /<RestartOnFailure>\s*<Interval>PT1M<\/Interval>\s*<Count>999<\/Count>/);
  assert.match(xml, /<ExecutionTimeLimit>PT0S<\/ExecutionTimeLimit>/);
  assert.match(xml, /<DisallowStartIfOnBatteries>false<\/DisallowStartIfOnBatteries>/);
  assert.match(xml, /<MultipleInstancesPolicy>IgnoreNew<\/MultipleInstancesPolicy>/);
  assert.ok(!/\r?\n\s*\r?\n/.test(xml), "no blank lines");
  const plan = buildPlan(windows, "C:\\Temp\\task.xml");
  assert.equal(plan.files[0].encoding, "utf16le");
  assert.deepEqual(plan.install[0].args, ["/Create", "/TN", "Teiresias", "/XML", "C:\\Temp\\task.xml", "/F"]);
  assert.deepEqual(plan.uninstall[0].args, ["/Delete", "/TN", "Teiresias", "/F"]);
  assert.deepEqual(plan.start[0].args, ["/Run", "/TN", "Teiresias"]);
  assert.match(plan.commandLine, /^conhost\.exe --headless "C:\\Users\\Ada Lovelace/);
});

test("task scheduler: a named home is passed on with --home", () => {
  assert.match(taskXml({ ...windows, home: "D:\\Mind Data" }), /service run --home &quot;D:\\Mind Data&quot;<\/Arguments>/);
});

test("task scheduler: Windows itself accepts the definition (checked without registering anything)", { skip: process.platform !== "win32" && "Windows only" }, () => {
  // The Task Scheduler COM object parses and validates a definition on an unregistered task; nothing is added to the computer.
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$svc = New-Object -ComObject Schedule.Service; $svc.Connect()",
    "$def = $svc.NewTask(0)",
    "$def.XmlText = [Console]::In.ReadToEnd()",
    "'accepted ' + $def.Actions.Count + ' action, ' + $def.Triggers.Count + ' trigger, restart count ' + $def.Settings.RestartCount",
  ].join("; ");
  const out = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { input: taskXml(windows), encoding: "utf8", windowsHide: true });
  assert.match(out, /accepted 1 action, 1 trigger, restart count 999/);
});

test("quoting helpers", () => {
  assert.equal(xmlEscape(`a&b<c>"d"'e'`), "a&amp;b&lt;c&gt;&quot;d&quot;&apos;e&apos;");
  assert.equal(windowsWord("C:\\a b\\c"), '"C:\\a b\\c"');
  assert.equal(windowsWord("C:\\ab"), "C:\\ab");
});
