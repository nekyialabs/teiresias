// What `teiresias restore` says and asks before it touches anything. The restore itself is stood in for, so none of
// this needs a database: only whether it is called, and what the person saw first.
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import { main, type CliIO } from "../src/cli";
import { InputClosed } from "../src/cli/args";
import type { runRestore } from "../src/install/restore";

async function run(argv: string[], ask?: (question: string) => Promise<string>) {
  const out: string[] = [];
  const err: string[] = [];
  const calls: Array<{ folder: string; force?: boolean }> = [];
  const restore: typeof runRestore = async (_ctx, folder, options) => {
    calls.push({ folder, force: options?.force });
    return { minds: [{}], movedTo: null } as unknown as Awaited<ReturnType<typeof runRestore>>;
  };
  const io: CliIO = { out: (line) => out.push(line), err: (line) => err.push(line), ...(ask ? { ask } : {}) };
  const code = await main(argv, { env: {}, scriptPath: path.resolve("src/cli/bin.ts"), io, restore });
  return { code, out: out.join("\n"), err: err.join("\n"), calls };
}

test("restore: the warning names the folder and says what is trusted, with --yes too", async () => {
  const r = await run(["restore", "some-backup", "--yes"]);
  assert.equal(r.code, 0);
  assert.match(r.out, /restore the backup in some-backup/);
  assert.match(r.out, /full rights over the database/);
  assert.match(r.out, /only catch damage/);
  assert.match(r.out, /you or this house made/);
});

test("restore: no terminal and no --yes refuses, says to pass --yes, and does not restore", async () => {
  const r = await run(["restore", "some-backup"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /full rights over the database/, "the warning is still printed");
  assert.match(r.err, /needs --yes/);
  assert.deepEqual(r.calls, []);
});

test("restore: --yes proceeds without asking", async () => {
  let asked = false;
  const r = await run(["restore", "some-backup", "--yes", "--force"], async () => {
    asked = true;
    return "no";
  });
  assert.equal(r.code, 0);
  assert.equal(asked, false);
  assert.deepEqual(r.calls, [{ folder: "some-backup", force: true }]);
  assert.match(r.out, /Restored 1 mind/);
});

test("restore: on a terminal, no, an empty answer, anything else, and a closed input all stop it", async () => {
  for (const answer of ["n", "no", "", "maybe", "yep"]) {
    const r = await run(["restore", "some-backup"], async () => answer);
    assert.equal(r.code, 1, `answer ${JSON.stringify(answer)}`);
    assert.match(r.out, /Nothing was changed/);
    assert.deepEqual(r.calls, []);
  }
  const closed = await run(["restore", "some-backup"], async () => {
    throw new InputClosed();
  });
  assert.equal(closed.code, 1);
  assert.deepEqual(closed.calls, []);
});

test("restore: on a terminal, yes proceeds, and the question comes after the warning", async () => {
  for (const answer of ["y", "Yes", " YES "]) {
    let seen = "";
    const r = await run(["restore", "some-backup"], async (question) => {
      seen = question;
      return answer;
    });
    assert.equal(r.code, 0, `answer ${JSON.stringify(answer)}`);
    assert.match(seen, /\[y\/N\]/);
    assert.deepEqual(r.calls, [{ folder: "some-backup", force: false }]);
    assert.match(r.out, /full rights over the database/);
  }
});
