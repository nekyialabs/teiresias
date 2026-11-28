// The Windows supervisor (`teiresias service run`), with pretend children whose behaviour the test decides, a clock it
// controls and a recorder for the waits it asks for. What is asserted is what happened (which waits, how many starts,
// what was written), not just that it finished.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test, { after } from "node:test";

import { clearStaleStopRequest, requestStop, stopRequested } from "../src/install/instance";
import { RotatingLog, supervise, type SuperviseOptions } from "../src/service/supervisor";
import { controlFileOf, decideInstall, decideRestart, decideUninstall, pidFileOf, supervisorAlive, takeControl, writeControl } from "../src/service/control";

const roots: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), "teiresias-sup-"));
  roots.push(dir);
  return dir;
};
after(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
async function until(condition: () => boolean, what: string, ms = 5000): Promise<void> {
  for (let waited = 0; waited < ms; waited += 5) {
    if (condition()) return;
    await sleep(5);
  }
  throw new Error(`timed out waiting for ${what}`);
}

class FakeChild extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  killed = false;
  exited = false;
  kill(): boolean {
    this.killed = true;
    this.finish(null);
    return true;
  }
  finish(code: number | null): void {
    if (this.exited) return;
    this.exited = true;
    this.emit("exit", code);
  }
}

interface Harness {
  dir: string;
  stopFile: string;
  children: FakeChild[];
  waits: number[];
  options: SuperviseOptions;
  /** the stop the test sends as if from the system */
  stop: () => void;
}

/** `behave(child, index)` decides what each pretend Teiresias does; the clock is the test's own. */
function harness(behave: (child: FakeChild, index: number, h: Harness) => void, extra: Partial<SuperviseOptions> = {}): Harness {
  const dir = scratch();
  let stopHandler: () => void = () => undefined;
  const clock = { now: 1_000_000 };
  const h: Harness = {
    dir,
    stopFile: path.join(dir, "stop.request"),
    children: [],
    waits: [],
    stop: () => stopHandler(),
    options: undefined as unknown as SuperviseOptions,
  };
  h.options = {
    command: "node",
    args: ["cli.mjs", "start"],
    logFile: path.join(dir, "service.log"),
    stopFile: h.stopFile,
    stopSignals: (handler) => {
      stopHandler = handler;
      return () => undefined;
    },
    now: () => clock.now,
    pause: async (ms) => {
      h.waits.push(ms);
    },
    start: () => {
      const child = new FakeChild();
      h.children.push(child);
      queueMicrotask(() => behave(child, h.children.length - 1, h));
      return child as unknown as ChildProcess;
    },
    stopRepeatMs: 10,
    controlPollMs: 10,
    ...extra,
  };
  (h as unknown as { clock: typeof clock }).clock = clock;
  return h;
}
const advance = (h: Harness, ms: number): void => {
  (h as unknown as { clock: { now: number } }).clock.now += ms;
};

test("supervisor: after each error the wait doubles from the first, up to the longest, and a clean stop ends it", async () => {
  const h = harness((child, index) => child.finish(index < 8 ? 1 : 0));
  assert.equal(await supervise(h.options), 0);
  assert.equal(h.children.length, 9);
  assert.deepEqual(h.waits, [10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000, 300_000]);
  const log = readFileSync(h.options.logFile, "utf8");
  assert.equal((log.match(/trying again in/g) ?? []).length, 8);
  assert.match(log, /trying again in 10 s/);
  assert.match(log, /trying again in 300 s/);
});

test("supervisor: a run that lasted ten minutes starts the waits over", async () => {
  const h = harness((child, index, hh) => {
    if (index === 2) advance(hh, 11 * 60_000); // the third one ran for eleven minutes before it failed
    child.finish(index < 5 ? 1 : 0);
  });
  assert.equal(await supervise(h.options), 0);
  // 1st fails at once: 10 s; 2nd: 20 s; 3rd ran long: back to 10 s; 4th: 20 s; 5th: 40 s
  assert.deepEqual(h.waits, [10_000, 20_000, 10_000, 20_000, 40_000]);
});

test("supervisor: told to stop, Teiresias is asked the way `teiresias stop` asks, no other is started, and it is ended by force only after the grace period", async () => {
  const h = harness(() => undefined /* ignores the request */, { stopGraceMs: 80 });
  const done = supervise(h.options);
  await until(() => h.children.length === 1, "the first start");
  h.stop();
  await until(() => stopRequested(h.stopFile), "the stop request");
  assert.equal(h.children[0].killed, false, "not killed at once");
  assert.equal(await done, 0);
  assert.equal(h.children[0].killed, true, "killed after the grace period");
  assert.equal(h.children.length, 1, "no new one after the stop");
  assert.match(readFileSync(h.options.logFile, "utf8"), /asked to stop/);
});

test("supervisor: a stop that arrives while Teiresias is starting is not lost: the request is written again, and no new Teiresias follows", async () => {
  // This one clears any stop request it finds in its first moments (as a starting Teiresias did), then watches for a new one.
  const h = harness((child, _index, hh) => {
    setTimeout(() => rmSync(hh.stopFile, { force: true }), 30);
    const watch = setInterval(() => {
      if (existsSync(hh.stopFile) && Date.now() - started > 60) {
        clearInterval(watch);
        child.finish(0);
      }
    }, 5);
    const started = Date.now();
  });
  const done = supervise(h.options);
  await until(() => h.children.length === 1, "the start");
  h.stop(); // immediately: before the child has begun to listen
  assert.equal(await done, 0);
  assert.equal(h.children.length, 1);
  assert.equal(h.children[0].killed, false, "it stopped by itself, so the request got through");
});

test("supervisor: a stop before any Teiresias exists starts none; a stop during the wait after an error starts none", async () => {
  const early = harness(() => undefined, { stopSignals: (handler) => (handler(), () => undefined) });
  assert.equal(await supervise(early.options), 0);
  assert.equal(early.children.length, 0);

  let release: () => void = () => undefined;
  const waiting = harness((child) => child.finish(1), {
    pause: () => new Promise<void>((resolve) => (release = resolve)),
  });
  const done = supervise(waiting.options);
  await until(() => waiting.children.length === 1, "the first start");
  await sleep(20);
  waiting.stop();
  assert.equal(await done, 0);
  assert.equal(waiting.children.length, 1, "none started after the stop");
  release();
});

test("supervisor: service.control 'restart' stops Teiresias and starts it at once; during a wait it cuts the wait short; 'exit' ends it", async () => {
  const dir = scratch();
  const control = controlFileOf(dir);
  const pid = pidFileOf(dir);
  let release: () => void = () => undefined;
  const h = harness(
    (child, index, hh) => {
      if (index === 0) {
        // runs until asked to stop, then stops cleanly
        const watch = setInterval(() => {
          if (existsSync(hh.stopFile)) (clearInterval(watch), rmSync(hh.stopFile, { force: true }), child.finish(0));
        }, 5);
      } else if (index === 1) child.finish(1); // fails, so the supervisor waits
      else {
        const watch = setInterval(() => {
          if (existsSync(hh.stopFile)) (clearInterval(watch), child.finish(0));
        }, 5);
      }
    },
    {
      controlFile: control,
      pidFile: pid,
      pause: () => new Promise<void>((resolve) => (release = resolve)),
    },
  );
  const done = supervise(h.options);
  await until(() => h.children.length === 1, "the first start");
  assert.equal(supervisorAlive(pid), true, "the record says a supervisor is alive");
  writeControl(control, "restart");
  await until(() => h.children.length === 2, "the restart");
  assert.equal(existsSync(control), false, "the word is taken away when heard");
  // the second fails and the supervisor waits (pause never ends by itself); a restart cuts the wait short
  await until(() => h.children.length === 2 && h.children[1].exited, "the second to fail");
  await sleep(30);
  writeControl(control, "restart");
  await until(() => h.children.length === 3, "the restart during the wait");
  writeControl(control, "exit");
  assert.equal(await done, 0);
  assert.equal(h.children.length, 3);
  assert.equal(existsSync(pid), false, "the record is removed when it ends");
  release();
  const log = readFileSync(h.options.logFile, "utf8");
  assert.match(log, /told to restart Teiresias by a command/);
  assert.match(log, /told to end by a command/);
});

test("the log is kept to its size during a run: it is set aside as service.log.1, one old file only, and nothing is lost between the two", async () => {
  const h = harness(
    (child) => {
      for (let i = 0; i < 200; i++) child.stdout.write(`line ${String(i).padStart(4, "0")} ${"x".repeat(40)}\n`);
      setTimeout(() => child.finish(0), 20);
    },
    { logLimitBytes: 2000 },
  );
  assert.equal(await supervise(h.options), 0);
  const dir = path.dirname(h.options.logFile);
  assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith("service.log")).sort(), ["service.log", "service.log.1"]);
  assert.ok(statSync(h.options.logFile).size <= 2000, `the live log is within the limit (${statSync(h.options.logFile).size})`);
  assert.ok(statSync(`${h.options.logFile}.1`).size <= 2000 + 100);
  const kept = readFileSync(`${h.options.logFile}.1`, "utf8") + readFileSync(h.options.logFile, "utf8");
  assert.match(kept, /line 0199/, "the newest line is there");
  assert.match(kept, /Teiresias stopped \(exit code 0\)/, "so is the supervisor's own last line");
});

test("RotatingLog: many small writes past the limit keep two files, none over the limit, in order", () => {
  const dir = scratch();
  const file = path.join(dir, "a.log");
  writeFileSync(file, "x".repeat(5000)); // already over the limit when it is opened
  const log = new RotatingLog(file, 1000);
  assert.ok(existsSync(`${file}.1`), "an over-large file is set aside at once");
  for (let i = 0; i < 500; i++) log.write(`entry ${i}\n`);
  log.close();
  assert.ok(statSync(file).size <= 1000);
  assert.ok(statSync(`${file}.1`).size <= 1000);
  const numbers = (readFileSync(`${file}.1`, "utf8") + readFileSync(file, "utf8")).split("\n").filter(Boolean).map((l) => Number(l.split(" ")[1]));
  assert.equal(numbers.at(-1), 499);
  for (let i = 1; i < numbers.length; i++) assert.equal(numbers[i], numbers[i - 1] + 1, "no entry lost or repeated between the two files");
});

test("a real child: the supervisor starts it hidden, writes what it says to the log, and starts it again after an error", async () => {
  const dir = scratch();
  const counter = path.join(dir, "count");
  const script = `const fs=require("fs");const f=${JSON.stringify(counter)};const n=(fs.existsSync(f)?Number(fs.readFileSync(f,"utf8")):0)+1;fs.writeFileSync(f,String(n));console.log("run "+n);console.error("err "+n);process.exit(n<3?1:0);`;
  const code = await supervise({
    command: process.execPath,
    args: ["-e", script],
    logFile: path.join(dir, "service.log"),
    stopFile: path.join(dir, "stop.request"),
    pause: async () => undefined,
    stopSignals: () => () => undefined,
  });
  assert.equal(code, 0);
  assert.equal(readFileSync(counter, "utf8"), "3");
  const log = readFileSync(path.join(dir, "service.log"), "utf8");
  assert.match(log, /run 1[\s\S]*run 2[\s\S]*run 3/);
  assert.match(log, /err 3/);
});

// ─── a stop that came before Teiresias began ─────────────────────────────────

test("a starting Teiresias clears a stop request left by an earlier run, and keeps one made since it began", () => {
  const dir = scratch();
  const file = path.join(dir, "stop.request");
  const startedAt = Date.now();
  // left by an earlier run: older than this process by a minute
  requestStop(file);
  const old = new Date(startedAt - 60_000);
  const { utimesSync } = require("node:fs") as typeof import("node:fs");
  utimesSync(file, old, old);
  clearStaleStopRequest(file, startedAt);
  assert.equal(existsSync(file), false, "the old request is taken away");
  // made after this process began (the supervisor was told to stop while it was starting)
  requestStop(file);
  clearStaleStopRequest(file, startedAt - 5000);
  assert.equal(existsSync(file), true, "the new request is kept for the poll to hear");
  clearStaleStopRequest(path.join(dir, "none"), startedAt); // no file: no error
});

// ─── the decisions, and talking to a live supervisor ─────────────────────────

test("what Windows restart, install and uninstall do, given what is there", () => {
  const none = { supervisor: false, running: false };
  const waiting = { supervisor: true, running: false }; // alive, between tries after an error
  const underIt = { supervisor: true, running: true }; // alive and running Teiresias
  const byHand = { supervisor: false, running: true }; // Teiresias started in a terminal
  assert.equal(decideRestart(none), "run the task");
  assert.equal(decideRestart(waiting), "ask the supervisor");
  assert.equal(decideRestart(underIt), "ask the supervisor");
  assert.equal(decideRestart(byHand), "refuse");
  assert.equal(decideInstall(none), "plain");
  assert.equal(decideInstall(waiting), "end the supervisor first");
  assert.equal(decideInstall(underIt), "refuse");
  assert.equal(decideInstall(byHand), "refuse");
  assert.equal(decideUninstall(none), "just remove");
  assert.equal(decideUninstall(waiting), "end the supervisor");
  assert.equal(decideUninstall(underIt), "end the supervisor");
});

test("control words and the supervisor's record", () => {
  const dir = scratch();
  const control = controlFileOf(dir);
  assert.equal(takeControl(control), null);
  writeControl(control, "restart");
  assert.equal(takeControl(control), "restart");
  assert.equal(existsSync(control), false);
  writeFileSync(control, "rm -rf /\n");
  assert.equal(takeControl(control), null, "an unknown word is dropped");
  assert.equal(existsSync(control), false);
  const record = pidFileOf(dir);
  assert.equal(supervisorAlive(record), false, "no record: none alive");
  writeFileSync(record, JSON.stringify({ pid: process.pid, image: "node.exe" }));
  assert.equal(supervisorAlive(record, { alive: () => true, image: () => "node.exe" }), true);
  assert.equal(supervisorAlive(record, { alive: () => true, image: () => "chrome.exe" }), false, "the number belongs to another program now");
  assert.equal(supervisorAlive(record, { alive: () => false, image: () => "node.exe" }), false);
  writeFileSync(record, "garbage");
  assert.equal(supervisorAlive(record), false);
  mkdirSync(path.join(dir, "d"));
});
