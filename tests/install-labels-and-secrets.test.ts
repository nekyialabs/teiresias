// What a mind is called in a sentence a person reads, and how a child program is given a password.
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import test from "node:test";

import { mindLabels } from "../src/install/labels";
import { dumpEnvironment, makePassfile, passfileLine } from "../src/minds/pg-admin";
import * as say from "../src/voice/cli";

const BASE_MIND_SLUG = "WREN";
const BASE = { BASE_MIND_SLUG };

test("labels: the base mind is called by its name from the settings; with the default name it is 'the first mind'", () => {
  assert.equal(mindLabels({ ...BASE, MIND_NAME: "Wren" }).of(BASE_MIND_SLUG), "Wren");
  assert.equal(mindLabels({ ...BASE, MIND_NAME: say.DEFAULT_MIND_NAME }).of(BASE_MIND_SLUG), "the first mind");
  assert.equal(mindLabels({ ...BASE }).of(BASE_MIND_SLUG), "the first mind");
  assert.equal(mindLabels({ ...BASE, MIND_NAME: "  " }).of(BASE_MIND_SLUG), "the first mind");
});

test("labels: another mind is called by its settings name, else its name in the registry, else (last of all) its short name", () => {
  const labels = mindLabels({ LINNET_MIND_NAME: "Linnet Ash" }, [{ slug: "ELM", name: "Elm" }, { slug: "LINNET", name: "ignored" }]);
  assert.equal(labels.of("LINNET"), "Linnet Ash");
  assert.equal(labels.of("ELM"), "Elm");
  assert.equal(labels.of("OAK"), "OAK");
});

test("labels: a sentence that begins with one begins with a capital", () => {
  assert.equal(say.upperFirst("the first mind"), "The first mind");
  assert.match(say.RESTORE_MIGRATED("the first mind", 2), /^The first mind's schema was older/);
  assert.match(say.RESTORE_DATABASE_EXISTS("the first mind"), /^The first mind's database already exists/);
  assert.match(say.BACKUP_MIND_REMOVED("Wren"), /^Wren was removed/);
});

test("human-facing sentences never carry the base mind's short name when they are given its label", () => {
  const label = mindLabels({ ...BASE }).of(BASE_MIND_SLUG);
  const lines = [
    say.BACKUP_DUMPING(label), say.BACKUP_DUMP_UNREADABLE(label), say.DOCTOR_MIGRATIONS_OK(label, 4), say.DOCTOR_MIGRATIONS_WAITING(label, 1),
    say.DOCTOR_MIGRATIONS_NONE(label), say.DOCTOR_MIGRATIONS_AHEAD(label, ["0009"]), say.DOCTOR_MIND_NO_LOGIN(label), say.RESTORE_MIND(label),
    say.RESTORE_MIND_NOT_IN_FILES(label), say.RESTORE_DATABASE_EXISTS(label), say.RESTORE_DUMP_FAILED(label, "boom"), say.RESTORE_MIGRATED(label, 1),
  ];
  for (const line of lines) {
    assert.ok(line.toLowerCase().includes("the first mind"), line);
    assert.equal(line.includes(BASE_MIND_SLUG), false, line);
  }
});

test("a password file line is host:port:database:user:password with a backslash or colon in a field escaped", () => {
  assert.equal(
    passfileLine({ host: "127.0.0.1", port: 54400, database: "mind_x", user: "postgres", password: "ab:cd\\ef" }),
    "127.0.0.1:54400:mind_x:postgres:ab\\:cd\\\\ef\n",
  );
});

test("a child program given a password file has it in that file only: not in its environment, not in its arguments", () => {
  const connection = { host: "127.0.0.1", port: 54400, database: "mind_x", user: "mind_x_app", password: "s3cret-for-test" };
  const withFile = dumpEnvironment(connection, "/tmp/teiresias-pass-x");
  assert.equal(withFile.PGPASSFILE, "/tmp/teiresias-pass-x");
  assert.equal("PGPASSWORD" in withFile, false);
  assert.equal(JSON.stringify(withFile).includes("s3cret-for-test"), false);
  assert.equal(dumpEnvironment(connection).PGPASSWORD, "s3cret-for-test", "the house's own delete path is unchanged");
});

test("a temporary password file is private, holds the line, and is gone when removed", () => {
  const connection = { host: "127.0.0.1", port: 54400, database: "mind_x", user: "postgres", password: "s3cret-for-test" };
  const made = makePassfile(connection);
  assert.equal(readFileSync(made.file, "utf8"), passfileLine(connection));
  if (process.platform !== "win32") assert.equal(statSync(made.file).mode & 0o777, 0o600);
  made.remove();
  assert.equal(existsSync(made.file), false);
  made.remove();
});
