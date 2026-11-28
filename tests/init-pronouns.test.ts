// `teiresias init` and the first mind's pronouns. They used to default to "they" without a word (Grain is he/him, and
// nobody saw it until the owner did). Now: --pronouns is used and not asked; on a terminal they are asked, with the
// default shown; with no one to ask, the default is kept and said on lines of its own, with how to change it.
//
// The last test runs the real command against a real Postgres and needs TEIRESIAS_PG_BIN (else it is skipped).
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

import { InputClosed, parseArgs } from "../src/cli/args";
import { main } from "../src/cli/index";
import { resolvePronouns } from "../src/cli/pronouns";
import { generateHouseConfig, renderHouseConfig } from "../src/install/house-config";
import * as say from "../src/voice/cli";
import { PG_BIN, pgSkip, takePortLock } from "./helpers/real-pg";

const nobody = () => { throw new Error("asked, and it should not have been"); };

test("--pronouns is read by the command line", () => {
  assert.equal(parseArgs(["init", "--name", "Grain", "--pronouns", "he/him"]).flags.pronouns, "he/him");
  assert.equal(parseArgs(["init", "--pronouns=she/her"]).flags.pronouns, "she/her");
  assert.throws(() => parseArgs(["init", "--pronouns"]), /needs a value/);
  assert.match(say.USAGE, /--pronouns <words>/);
});

test("--pronouns given is used, and not asked, terminal or not", async () => {
  const out: string[] = [];
  const answer = await resolvePronouns({ flag: " he/him ", writesSettings: true, ask: nobody, out: (l) => out.push(l), name: "Grain" });
  assert.deepEqual(answer, { value: "he/him", defaulted: false });
  assert.deepEqual(out, []);
});

test("on a terminal, with no --pronouns, they are asked, with the default shown, and the answer is used", async () => {
  const asked: string[] = [];
  const answer = await resolvePronouns({
    writesSettings: true, name: "Grain", out: () => undefined,
    ask: async (q) => { asked.push(q); return "  he/him \n"; },
  });
  assert.deepEqual(answer, { value: "he/him", defaulted: false });
  assert.equal(asked.length, 1);
  assert.match(asked[0], /^What pronouns does Grain use\?/);
  assert.match(asked[0], /\[they\]/, "the default is shown");
});

test("on a terminal, an empty answer takes the default, and that is a choice: nothing is said about it afterwards", async () => {
  const answer = await resolvePronouns({ writesSettings: true, name: "Grain", out: () => undefined, ask: async () => "" });
  assert.deepEqual(answer, { value: "they", defaulted: false });
});

test("on a terminal, an answer that is not one line is asked again; three bad answers leave the default, said", async () => {
  const out: string[] = [];
  let n = 0;
  const answer = await resolvePronouns({ writesSettings: true, name: "Grain", out: (l) => out.push(l), ask: async () => (++n === 1 ? "x".repeat(41) : "a\u0007b") });
  assert.deepEqual(answer, { value: undefined, defaulted: true });
  assert.equal(n, 3);
  assert.deepEqual(out, [say.BAD_PRONOUNS(40), say.BAD_PRONOUNS(40), say.BAD_PRONOUNS(40)]);
  let second = 0;
  const recovered = await resolvePronouns({ writesSettings: true, name: "Grain", out: () => undefined, ask: async () => (++second === 1 ? "x".repeat(41) : "she/her") });
  assert.deepEqual(recovered, { value: "she/her", defaulted: false });
});

test("on a terminal whose input closes (Ctrl-D) the default is taken, and it is said twice over: the close, and the unchosen default", async () => {
  const out: string[] = [];
  const answer = await resolvePronouns({ writesSettings: true, name: "Grain", out: (l) => out.push(l), ask: async () => { throw new InputClosed(); } });
  assert.deepEqual(answer, { value: undefined, defaulted: true });
  assert.deepEqual(out, [say.PRONOUNS_INPUT_CLOSED("Grain")]);
  assert.match(say.PRONOUNS_INPUT_CLOSED("Grain"), /input closed before Grain's pronouns were answered, so the default \("they"\) is used/);
  // Anything else that goes wrong asking is not swallowed.
  await assert.rejects(resolvePronouns({ writesSettings: true, name: "Grain", out: () => undefined, ask: async () => { throw new Error("boom"); } }), /boom/);
});

test("--pronouns on a home that is set up already says it only applies to a new home, and how to change them", () => {
  const line = say.PRONOUNS_FLAG_NOT_APPLIED("Grain");
  assert.match(line, /^--pronouns only applies to a new home, and this one is already set up, so it changed nothing\./);
  assert.match(line, /Grain's pronouns: the dashboard's setup guide asks until the mind has first landed; after that, change MIND_PRONOUNS in teiresias\.env and restart/);
});

test("with no one to ask and no --pronouns, the default is kept and it is marked as not chosen", async () => {
  const answer = await resolvePronouns({ writesSettings: true, name: "Grain", out: () => undefined });
  assert.deepEqual(answer, { value: undefined, defaulted: true });
});

test("a home whose settings this run does not write asks nothing and says nothing", async () => {
  assert.deepEqual(await resolvePronouns({ writesSettings: false, name: "Grain", out: () => undefined, ask: nobody }), { value: undefined, defaulted: false });
});

test("what is said when nobody chose: the default on a line of its own, the flag, and where to change it later", () => {
  const lines = say.PRONOUNS_DEFAULTED("Grain");
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^Pronouns: Grain has "they" because none were given\. A new home takes --pronouns/);
  assert.match(lines[1], /the dashboard's setup guide asks/);
  assert.match(lines[1], /MIND_PRONOUNS in teiresias\.env and restart/);
});

test("the settings file carries the pronouns it was given, and 'they' only when it was given none", () => {
  const settings = (pronouns: string) => renderHouseConfig(generateHouseConfig({ mindName: "Grain", pronouns, timezone: "Europe/London", baseSlug: "GRAIN" }));
  assert.match(settings("he/him"), /^MIND_PRONOUNS=he\/him$/m);
  assert.match(settings(say.DEFAULT_PRONOUNS), /^MIND_PRONOUNS=they$/m);
});

// ---------------------------------------------------------------------------
// The real command, against a real Postgres, in temp homes.
// ---------------------------------------------------------------------------

const skip = pgSkip();

// The real init chooses its Postgres port as a real install does; one such file at a time (tests/helpers/real-pg.ts).
let releasePortLock: (() => void) | undefined;
before(async () => { if (!skip) releasePortLock = await takePortLock(); });
after(() => releasePortLock?.());

async function runInit(home: string, args: string[], answers?: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const asked: string[] = [];
  const code = await main(["init", ...args], {
    env: { ...process.env, TEIRESIAS_HOME: home, TEIRESIAS_PG_BIN: PG_BIN },
    scriptPath: path.resolve("src", "cli", "bin.ts"),
    io: {
      out: (l) => out.push(l), err: (l) => err.push(l),
      ...(answers ? { ask: async (q: string) => { asked.push(q); return answers.shift() ?? ""; } } : {}),
    },
  });
  return { code, out: out.join("\n"), err: err.join("\n"), asked };
}

const pronounsIn = (home: string): string => /^MIND_PRONOUNS=(.*)$/m.exec(readFileSync(path.join(home, "config", "teiresias.env"), "utf8"))?.[1] ?? "";

test("init for real: asked on a terminal, defaulted and said when no one can be asked, --pronouns used without a question", { skip, timeout: 600_000 }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), "teiresias-pronouns-"));
  try {
    const asked = await runInit(path.join(root, "asked"), ["--name", "Grain", "--slug", "GRAINA"], ["he/him"]);
    assert.equal(asked.code, 0, asked.err);
    assert.equal(asked.asked.length, 1, "one question");
    assert.equal(pronounsIn(path.join(root, "asked")), "he/him");
    assert.doesNotMatch(asked.out, /Pronouns: Grain has/, "chosen, so nothing is said about a default");

    const quiet = await runInit(path.join(root, "quiet"), ["--name", "Grain", "--slug", "GRAINB"]);
    assert.equal(quiet.code, 0, quiet.err);
    assert.equal(pronounsIn(path.join(root, "quiet")), "they");
    assert.match(quiet.out, /^ {2}Pronouns: Grain has "they" because none were given\./m);
    assert.match(quiet.out, /MIND_PRONOUNS in teiresias\.env and restart/);

    const flagged = await runInit(path.join(root, "flagged"), ["--name", "Grain", "--slug", "GRAINC", "--pronouns", "she/her"], ["never used"]);
    assert.equal(flagged.code, 0, flagged.err);
    assert.deepEqual(flagged.asked, [], "--pronouns given: not asked");
    assert.equal(pronounsIn(path.join(root, "flagged")), "she/her");
    assert.doesNotMatch(flagged.out, /Pronouns: Grain has/);
    assert.doesNotMatch(flagged.out, /only applies to a new home/, "a new home: the flag applied");

    // The same flag on a home that is set up: nothing changes, and it is said.
    const again = await runInit(path.join(root, "flagged"), ["--name", "Grain", "--slug", "GRAINC", "--pronouns", "he/him"]);
    assert.equal(again.code, 0, again.err);
    assert.match(again.out, /--pronouns only applies to a new home, and this one is already set up, so it changed nothing\./);
    assert.equal(pronounsIn(path.join(root, "flagged")), "she/her", "unchanged");

    // A bad flag is refused before the question, so an answer is not asked for only to be thrown away.
    const bad = await runInit(path.join(root, "bad"), ["--name", "Grain", "--slug", "GRAIND", "--timezone", "Not/AZone"], ["he/him"]);
    assert.equal(bad.code, 1);
    assert.deepEqual(bad.asked, [], "not asked");
    assert.match(bad.err, /not a time zone name/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
