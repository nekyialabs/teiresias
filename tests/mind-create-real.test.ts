// Making a mind through the admin route, on a real server. A temp home with its own Postgres cluster (TEIRESIAS_PG_BIN), the
// real `teiresias start` from this checkout, and POST /api/admin/minds followed by polling the job on one keep-alive connection,
// as the dashboard does. The server reads the migration files while it works; if that ever blocks its event loop for seconds
// (it once did: an exponential regular expression in src/db/migrate.ts), its idle connections are reset and the poll throws
// "fetch failed". Skipped without TEIRESIAS_PG_BIN. Everything lives in a temp folder and every program started is ended.
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

import { parseEnvText } from "../src/install/envfile";
import { choosePort } from "../src/install/ports";
import { resolveLayout } from "../src/install/paths";
import { readState } from "../src/install/state";
import { PG_BIN, pgSkip, takePortLock } from "./helpers/real-pg";

const skip = pgSkip();

// `teiresias init` here chooses its Postgres port as a real install does; one such file at a time (tests/helpers/real-pg.ts).
let releasePortLock: (() => void) | undefined;
before(async () => { if (!skip) releasePortLock = await takePortLock(); });
after(() => releasePortLock?.());
const ROOT = path.join(__dirname, "..");
const TSX = path.join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
const CLI = path.join(ROOT, "src", "cli", "bin.ts");

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

test("a mind made through the admin route on a real server: the job is followed to the end on one connection", { skip, timeout: 600_000 }, async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "mind-create-"));
  const env: NodeJS.ProcessEnv = { ...process.env, TEIRESIAS_HOME: home, TEIRESIAS_PG_BIN: PG_BIN, NO_COLOR: "1" };
  delete env.CI;
  const children: ChildProcess[] = [];
  const run = (args: string[]): Promise<{ code: number | null; out: string }> =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [TSX, CLI, ...args], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      children.push(child);
      let out = "";
      child.stdout!.on("data", (d) => (out += d));
      child.stderr!.on("data", (d) => (out += d));
      child.once("exit", (code) => resolve({ code, out }));
    });
  let house: ChildProcess | null = null;
  let houseOut = "";
  try {
    const init = await run(["init", "--name", "Probe", "--slug", "PROBE", "--pronouns", "they/them", "--timezone", "Europe/London"]);
    assert.equal(init.code, 0, init.out);
    const layout = resolveLayout({ TEIRESIAS_HOME: home });
    // A port well away from the ones a real house uses.
    const serverPort = await choosePort({ first: 45000, last: 45999 });
    writeFileSync(layout.stateFile, JSON.stringify({ ...readState(layout.stateFile)!, serverPort }, null, 2));
    const admin = parseEnvText(readFileSync(layout.configFile, "utf8")).ADMIN_KEY;

    house = spawn(process.execPath, [TSX, CLI, "start"], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    children.push(house);
    house.stdout!.on("data", (d) => (houseOut += d));
    house.stderr!.on("data", (d) => (houseOut += d));
    let url = "";
    for (let i = 0; i < 1800 && !url; i++) {
      await sleep(100);
      url = /Open (http:\/\/\S+)/.exec(houseOut)?.[1] ?? "";
    }
    assert.ok(url, `the house did not start: ${houseOut}`);

    const headers = { Authorization: `Bearer ${admin}`, "Content-Type": "application/json" };
    const made = await fetch(`${url}api/admin/minds`, { method: "POST", headers, body: JSON.stringify({ name: "Second", slug: "SECOND", pronouns: "they/them", timezone: "Europe/London", hue: "teal" }) });
    const madeBody = (await made.json()) as { job: { id: string } };
    assert.equal(made.status, 202, JSON.stringify(madeBody));
    const job = madeBody.job.id;
    let status = "running";
    const began = Date.now();
    while (status === "running" && Date.now() - began < 300_000) {
      const r = await fetch(`${url}api/admin/minds/jobs/${job}`, { headers }); // a throw here is the server dropping a connection while it was busy
      const body = (await r.json()) as { job: { status: string; error: string | null } };
      status = body.job.status;
      if (status === "failed") assert.fail(`making the mind failed: ${body.job.error}`);
      if (status === "running") await sleep(300);
    }
    assert.equal(status, "done", houseOut);
    const minds = (await (await fetch(`${url}api/admin/minds`, { headers })).json()) as { minds: Array<{ slug: string }> };
    assert.ok(minds.minds.some((m) => m.slug === "SECOND"), "and the mind is there");
  } finally {
    await run(["stop"]);
    await sleep(2_000);
    for (const c of children) {
      try {
        if (c.exitCode === null) c.kill();
      } catch {
        /* gone */
      }
    }
    await sleep(1_500);
    // Whatever still runs from under the temp home (its Postgres) is ended by path.
    if (process.platform === "win32") {
      spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like '${home.replace(/'/g, "''")}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`], { windowsHide: true, timeout: 60_000 });
    } else {
      spawnSync("pkill", ["-f", home], { windowsHide: true, timeout: 20_000 });
    }
    await sleep(1_500);
    for (let i = 0; i < 20; i++) {
      try {
        rmSync(home, { recursive: true, force: true });
        break;
      } catch {
        await sleep(500);
      }
    }
    assert.ok(!existsSync(home), "the temp home is removed");
  }
});
