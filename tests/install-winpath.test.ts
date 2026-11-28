// Postgres's programs read paths in the ANSI code page on Windows; Teiresias tells them a form they can read.
import assert from "node:assert/strict";
import test from "node:test";

import { PathNotPlainError, isPlainPath, postgresFile, postgresFolder } from "../src/install/winpath";

test("a plain path is the same in every code page; one with other letters is not", () => {
  assert.equal(isPlainPath("C:\\Users\\ada\\AppData\\Local\\Teiresias"), true);
  assert.equal(isPlainPath("C:\\Users\\Zo\u00eb\\Teiresias"), false);
  assert.equal(isPlainPath("C:\\Users\\\u65e5\u672c\\Teiresias"), false);
});

test("off Windows, and for a plain path, the path is used as it is and nothing is asked", async () => {
  const ask = async (): Promise<string | null> => {
    throw new Error("should not be asked");
  };
  assert.equal(await postgresFolder("/home/zo\u00eb/teiresias", "linux", ask), "/home/zo\u00eb/teiresias");
  assert.equal(await postgresFolder("C:\\plain\\path", "win32", ask), "C:\\plain\\path");
});

test("on Windows a path with other letters is given as its short form", async () => {
  assert.equal(await postgresFolder("C:\\Users\\Zo\u00eb\\Teiresias", "win32", async () => "C:\\Users\\ZOE~1\\TEIRES~1"), "C:\\Users\\ZOE~1\\TEIRES~1");
});

test("a short form that is itself not plain, or none at all, is refused in plain words", async () => {
  const folder = "C:\\Users\\\u65e5\u672c\\x";
  await assert.rejects(postgresFolder(folder, "win32", async () => null), (e: unknown) => e instanceof PathNotPlainError && /Choose a home with --home/.test(e.message));
  await assert.rejects(postgresFolder(folder, "win32", async () => folder), PathNotPlainError);
});

test("a file in a plain place is the file itself, on every OS", async () => {
  assert.equal(await postgresFile("/srv/t/pg/superuser.pw", "linux"), "/srv/t/pg/superuser.pw");
  assert.equal(await postgresFile("C:\\plain\\superuser.pw", "win32"), "C:\\plain\\superuser.pw");
});
