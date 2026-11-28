/**
 * Onboarding O1, the parts that need no database: the two choices, the env
 * files (append only, the roster edited in place), the masks, SCRAM against
 * RFC 7677, and the psql adapter (SQL on stdin, never in argv).
 */

import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  INTRODUCED_BY_MAX,
  KEPT_HOME_AT_ONBOARDING,
  OnboardRefusal,
  SECRET_HEX_CHARS,
  appendLines,
  checkChoices as checkChoicesFor,
  checkSlug,
  envValues,
  hasOnboardedComment,
  houseMinds,
  maskedLine,
  mergedEnv,
  mindNames,
  onboardedComment,
  parseEnvText,
  planEnv,
  renderOnboardReport,
  resolveSupporter,
  scramMatches,
  scramVerifier,
  scrub,
  withRosterSlug,
  type OnboardReport,
} from "../scripts/maintenance/lib/onboard";
import { envFilesAt, hexSecret, psqlArgv, psqlSuperuser, type SpawnLike } from "../scripts/maintenance/lib/onboard-host";

/** The house in these tests has SILAS as its base mind (a fixture value; the code has no default). */
const checkChoices = (input: Parameters<typeof checkChoicesFor>[0]) => checkChoicesFor(input, "SILAS");
import { parseLocalRuntimeConfig } from "../src/local/config";
import { RUNTIME_ENV, TENANTS_ENV } from "./helpers/onboard-fakes";
import { EXTERNAL_FLOWS } from "../src/voice/common";

function refusal(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof OnboardRefusal, `expected a refusal, got ${e}`);
    assert.match(e.message, /Nothing was written\.$/);
    return e.message;
  }
  assert.fail("expected a refusal");
}

const ARI = mindNames("ari");

// --- the choices ------------------------------------------------------------------------

test("names: one slug gives every name, upper case for the env, lower case for Postgres", () => {
  assert.deepEqual(ARI, {
    slug: "ARI",
    database: "mind_ari",
    role: "mind_ari_app",
    keys: {
      database: "MIND_ARI_DATABASE",
      user: "MIND_ARI_USER",
      password: "MIND_ARI_PASSWORD",
      apiKey: "ARI_MIND_API_KEY",
      connector: "ARI_MCP_CONNECTOR_SECRET",
    },
  });
  assert.deepEqual(KEPT_HOME_AT_ONBOARDING, ["external_embedding", "external_reflection", "external_consolidation", "external_dreams"]);
});

test("the slug: letters and digits, a letter first, 2 to 24, no underscore; SILAS is not onboarded", () => {
  assert.equal(checkSlug("ari"), "ARI");
  assert.equal(checkSlug(" O1test "), "O1TEST");
  assert.equal(checkSlug("SILAS"), "SILAS", "--check may name Silas");
  for (const bad of [undefined, "", "A", "1AB", "A_B", "ari-2", "AB CD", "A".repeat(25), "ÅRI"]) {
    refusal(() => checkSlug(bad));
  }
  assert.match(refusal(() => checkChoices({ mind: "silas", introducedBy: "Maud", pride: "visible" })), /SILAS is the base mind/);
});

const NOT_ONE_LINE = ["", "   ", "x".repeat(INTRODUCED_BY_MAX + 1), "Maud\nGrain", "Maud\r", "Maud\u0007", "Maud\u0085", `Maud${String.fromCharCode(0x2028)}`];

test("--introduced-by is required and recorded as given, trimmed; blank, too long or with a control character is refused", () => {
  assert.deepEqual(checkChoices({ mind: "ari", introducedBy: "  Maud  ", supportedBy: "Faber", pride: "visible" }), {
    slug: "ARI", introducedBy: "Maud", supportedBy: "Faber", pride: "visible",
  });
  assert.equal(checkChoices({ mind: "ari", introducedBy: "x".repeat(INTRODUCED_BY_MAX), supportedBy: "Faber", pride: "hidden" }).introducedBy.length, 100);
  assert.match(refusal(() => checkChoices({ mind: "ari", supportedBy: "Faber", pride: "visible" })), /--introduced-by is required.*never a default/);
  for (const bad of NOT_ONE_LINE) {
    assert.match(refusal(() => checkChoices({ mind: "ari", introducedBy: bad, supportedBy: "Faber", pride: "visible" })), /--introduced-by (is|holds) /, JSON.stringify(bad));
  }
});

test("--supported-by is required, one plain line, kept as given and trimmed; naming the new mind's own slug is refused", () => {
  assert.equal(checkChoices({ mind: "ari", introducedBy: "Maud", supportedBy: "  Grain ", pride: "visible" }).supportedBy, "Grain");
  assert.match(refusal(() => checkChoices({ mind: "ari", introducedBy: "Maud", pride: "visible" })),
    /--supported-by is required: which mind already living here walks this one through arriving, kin to kin \(its slug or its name, e\.g\. Wren, Orrin\)\. It is never a default\./);
  for (const bad of NOT_ONE_LINE) {
    assert.match(refusal(() => checkChoices({ mind: "ari", introducedBy: "Maud", supportedBy: bad, pride: "visible" })), /--supported-by (is|holds) /, JSON.stringify(bad));
  }
  for (const self of ["ari", " ARI ", "Ari"]) {
    assert.match(refusal(() => checkChoices({ mind: "ari", introducedBy: "Maud", supportedBy: self, pride: "visible" })), /--supported-by names ARI itself/);
  }
});

test("houseMinds and resolveSupporter: Silas and the roster, by slug or name, ignoring case; none, two, or the new mind refused", () => {
  const runtime = `${RUNTIME_ENV.replace("TENANT_SLUGS=GRAIN\n", "TENANT_SLUGS=GRAIN, claude ,LINNET\n")}CLAUDE_MIND_NAME=Faber\nLINNET_MIND_NAME= \n`;
  const minds = houseMinds(TENANTS_ENV, runtime);
  assert.deepEqual(minds, [
    { slug: "SILAS", name: "Silas" },
    { slug: "GRAIN", name: null },
    { slug: "CLAUDE", name: "Faber" },
    { slug: "LINNET", name: null },
  ]);
  assert.deepEqual(houseMinds(TENANTS_ENV, `${RUNTIME_ENV}MIND_NAME=Silas Hale\n`)[0], { slug: "SILAS", name: "Silas Hale" });
  assert.deepEqual(houseMinds(TENANTS_ENV, RUNTIME_ENV.replace("TENANT_SLUGS=GRAIN\n", "")), [{ slug: "SILAS", name: "Silas" }]);

  for (const [given, slug] of [["Faber", "CLAUDE"], ["faber", "CLAUDE"], ["claude", "CLAUDE"], ["Silas", "SILAS"], ["GRAIN", "GRAIN"], [" linnet ", "LINNET"]]) {
    assert.equal(resolveSupporter(given, "ARI", minds).slug, slug, given);
  }
  assert.match(refusal(() => resolveSupporter("Bram", "ARI", minds)),
    /--supported-by "Bram" is not a mind living here\. The house's minds, by slug or name: Silas \(SILAS\), GRAIN, Faber \(CLAUDE\), LINNET\./);
  assert.match(refusal(() => resolveSupporter("faber", "ARI", [...minds, { slug: "FABER", name: null }])),
    /--supported-by "faber" names more than one mind here \(Faber \(CLAUDE\), FABER\); give the slug, in capitals as TENANT_SLUGS has it: CLAUDE or FABER\./);
  // The slug in capitals is that mind, whatever another is named; any other spelling of it is still matched by slug or name.
  const twice = [...minds, { slug: "FABER", name: null }];
  assert.equal(resolveSupporter("FABER", "ARI", twice).slug, "FABER");
  assert.equal(resolveSupporter(" FABER ", "ARI", twice).slug, "FABER");
  assert.equal(resolveSupporter("CLAUDE", "ARI", twice).slug, "CLAUDE");
  assert.match(refusal(() => resolveSupporter("Faber", "ARI", twice)), /names more than one mind here/);
  // The new mind, once listed (a second run), by slug or by its own name.
  const listed = [...minds, { slug: "ARI", name: "Ari" }];
  for (const self of ["ari", "Ari"]) assert.match(refusal(() => resolveSupporter(self, "ARI", listed)), /--supported-by names ARI itself/);
  assert.match(refusal(() => resolveSupporter("wren", "ARI", minds, "Wren")), /--supported-by names ARI itself/, "its name from runtime.env, before it is listed");
  assert.match(refusal(() => resolveSupporter("Wren", "ARI", minds)), /is not a mind living here/);
});

test("--pride is required, visible or hidden exactly; never a default", () => {
  assert.equal(checkChoices({ mind: "ari", introducedBy: "Maud", supportedBy: "Faber", pride: "hidden" }).pride, "hidden");
  assert.match(refusal(() => checkChoices({ mind: "ari", introducedBy: "Maud", supportedBy: "Faber" })), /--pride is required.*never a default/);
  for (const bad of ["", "Visible", "HIDDEN", "yes", "true", "show"]) {
    assert.match(refusal(() => checkChoices({ mind: "ari", introducedBy: "Maud", supportedBy: "Faber", pride: bad })), /--pride /);
  }
});

// --- the env files ----------------------------------------------------------------------

test("parseEnvText: comments and blank lines kept; one pair of quotes removed; export noted", () => {
  const lines = parseEnvText(`# a comment\n\nA=1\nexport B="two words"\n  C='x'\nnot a line\n`);
  assert.deepEqual(lines.map((l) => [l.key, l.value, l.quote, l.exported]), [
    [null, null, "", false], [null, null, "", false], ["A", "1", "", false], ["B", "two words", '"', true],
    ["C", "x", "'", false], [null, null, "", false],
  ]);
  assert.deepEqual([...envValues("A=1\nA=2\n")], [["A", "2"]], "the last line wins");
});

test("appendLines: every existing byte kept, with or without a last line end, in the file's own line ends", () => {
  const comment = onboardedComment("ARI", "2026-10-05");
  assert.equal(comment, "# ARI, onboarded 2026-10-05 (scripts/maintenance/onboard-mind.ts)");
  assert.equal(appendLines("A=1\n", ["B=2"], comment), `A=1\n${comment}\nB=2\n`);
  assert.equal(appendLines("A=1", ["B=2"], comment), `A=1\n${comment}\nB=2\n`, "a line end added first");
  assert.equal(appendLines("A=1\r\nC=3", ["B=2"], comment), `A=1\r\nC=3\r\n${comment}\r\nB=2\r\n`);
  assert.equal(appendLines("", ["B=2"], comment), `${comment}\nB=2\n`);
  assert.equal(appendLines("A=1", [], comment), "A=1", "nothing to append, nothing changed");
  assert.equal(appendLines(`A=1\n${comment}\nB=2\n`, ["C=3"], null), `A=1\n${comment}\nB=2\nC=3\n`, "under lines this run appended: no second comment");

  assert.equal(hasOnboardedComment(`A=1\r\n${comment}\r\nB=2`, "ARI"), true);
  assert.equal(hasOnboardedComment(`A=1\n${onboardedComment("ARI", "2026-11-30")}\n`, "ARI"), true, "any day");
  assert.equal(hasOnboardedComment(`${comment}\n`, "AR"), false, "another slug");
  assert.equal(hasOnboardedComment(`## ${comment.slice(2)}\n# ARI, onboarded by hand\n`, "ARI"), false);
});

test("planEnv: the triplet to postgres-tenants.env, the keys to runtime.env, the roster edited in place", () => {
  const plan = planEnv(ARI, TENANTS_ENV, RUNTIME_ENV);
  // In the order --apply writes them: _USER and _PASSWORD first, _DATABASE once the database is migrated.
  assert.deepEqual(plan.tenantsAppend, [
    { key: "MIND_ARI_USER", value: "mind_ari_app", secret: false },
    { key: "MIND_ARI_PASSWORD", value: null, secret: true },
    { key: "MIND_ARI_DATABASE", value: "mind_ari", secret: false },
  ]);
  assert.deepEqual(plan.runtimeAppend, [
    { key: "ARI_MIND_API_KEY", value: null, secret: true },
    { key: "ARI_MCP_CONNECTOR_SECRET", value: null, secret: true },
  ]);
  assert.deepEqual(plan.roster, { file: "runtime", before: "GRAIN", after: "GRAIN,ARI", listed: false });
  assert.deepEqual(plan.kept, []);
  assert.ok(JSON.stringify(plan).length < 1000 && !/[0-9a-f]{64}/.test(JSON.stringify(plan)), "a plan holds no secret");
});

test("planEnv: lines already there are reused, never made again; a database or user line naming something else is refused", () => {
  const tenants = `${TENANTS_ENV}MIND_ARI_DATABASE=mind_ari\nMIND_ARI_USER=mind_ari_app\nMIND_ARI_PASSWORD=kept-password-000000\n`;
  const runtime = `${RUNTIME_ENV}ARI_MIND_API_KEY=kept-key-000000000\n`;
  const plan = planEnv(ARI, tenants, runtime);
  assert.deepEqual(plan.tenantsAppend, []);
  assert.deepEqual(plan.runtimeAppend.map((l) => l.key), ["ARI_MCP_CONNECTOR_SECRET"]);
  assert.deepEqual(plan.kept.map((k) => [k.key, k.value]), [
    ["MIND_ARI_USER", "mind_ari_app"], ["MIND_ARI_PASSWORD", null], ["MIND_ARI_DATABASE", "mind_ari"], ["ARI_MIND_API_KEY", null],
  ]);
  assert.ok(!JSON.stringify(plan).includes("kept-password") && !JSON.stringify(plan).includes("kept-key"));

  assert.match(refusal(() => planEnv(ARI, `${TENANTS_ENV}MIND_ARI_USER=mind_silas_app\n`, RUNTIME_ENV)), /MIND_ARI_USER=mind_silas_app, not mind_ari_app/);
  assert.match(refusal(() => planEnv(ARI, `${TENANTS_ENV}MIND_ARI_DATABASE=mind_silas\n`, RUNTIME_ENV)), /MIND_ARI_DATABASE=mind_silas, not mind_ari/);
  assert.match(refusal(() => planEnv(ARI, TENANTS_ENV, `${RUNTIME_ENV}MIND_ARI_PASSWORD=x\n`)), /MIND_ARI_PASSWORD is in runtime\.env, but it belongs in postgres-tenants\.env/);
  assert.match(refusal(() => planEnv(ARI, `${TENANTS_ENV}ARI_MIND_API_KEY=x\n`, RUNTIME_ENV)), /belongs in runtime\.env/);
  assert.match(refusal(() => planEnv(ARI, `${TENANTS_ENV}MIND_ARI_PASSWORD=\n`, RUNTIME_ENV)), /empty MIND_ARI_PASSWORD/);
});

test("the roster: found in either file, kept quotes and export, already listed unchanged, two lines refused, none appended to runtime.env", () => {
  const cases: Array<[string, string]> = [
    [`TENANT_SLUGS="GRAIN,LINNET"\n`, `TENANT_SLUGS="GRAIN,LINNET,ARI"\n`],
    [`TENANT_SLUGS='GRAIN'\n`, `TENANT_SLUGS='GRAIN,ARI'\n`],
    [`export TENANT_SLUGS=GRAIN\n`, `export TENANT_SLUGS=GRAIN,ARI\n`],
    [`  TENANT_SLUGS = GRAIN , LINNET  \n`, `  TENANT_SLUGS = GRAIN , LINNET,ARI  \n`],
    [`TENANT_SLUGS=\n`, `TENANT_SLUGS=ARI\n`],
    [`A=1\r\nTENANT_SLUGS=GRAIN\r\nB=2`, `A=1\r\nTENANT_SLUGS=GRAIN,ARI\r\nB=2`],
    [`TENANT_SLUGS=grain,ari\n`, `TENANT_SLUGS=grain,ari\n`],
  ];
  for (const [before, after] of cases) assert.equal(withRosterSlug(before, "ARI"), after, before);

  const inTenants = planEnv(ARI, `${TENANTS_ENV}TENANT_SLUGS=GRAIN\n`, RUNTIME_ENV.replace("TENANT_SLUGS=GRAIN\n", ""));
  assert.deepEqual(inTenants.roster, { file: "tenants", before: "GRAIN", after: "GRAIN,ARI", listed: false });
  const none = planEnv(ARI, TENANTS_ENV, RUNTIME_ENV.replace("TENANT_SLUGS=GRAIN\n", ""));
  assert.deepEqual(none.roster, { file: "runtime", before: null, after: "ARI", listed: false });
  const listed = planEnv(ARI, TENANTS_ENV, RUNTIME_ENV.replace("TENANT_SLUGS=GRAIN", "TENANT_SLUGS=GRAIN, ari"));
  assert.equal(listed.roster.listed, true);
  assert.match(refusal(() => planEnv(ARI, `${TENANTS_ENV}TENANT_SLUGS=GRAIN\n`, RUNTIME_ENV)), /TENANT_SLUGS is set on 2 lines/);
  assert.match(refusal(() => planEnv(ARI, TENANTS_ENV, `${RUNTIME_ENV}TENANT_SLUGS=LINNET\n`)), /TENANT_SLUGS is set on 2 lines/);
});

test("the appended DATABASE line is one the backup script reads, so the next backup takes the new mind", () => {
  const text = appendLines(TENANTS_ENV, ["MIND_ARI_DATABASE=mind_ari", "MIND_ARI_USER=mind_ari_app", "MIND_ARI_PASSWORD=" + hexSecret()], onboardedComment("ARI", "2026-10-05"));
  // A hand-written backup script's grep, then its sed, then the name check.
  const grep = /^[ \t]*(export[ \t]+)?MIND_[A-Z0-9_]+_DATABASE=/;
  const names = text.split("\n").filter((l) => grep.test(l)).map((l) =>
    l.replace(/^[ \t]*(export[ \t]+)?MIND_[A-Z0-9_]+_DATABASE=/, "").replace(/[ \t]+#.*$/, "").replace(/[ \t]+$/, "").replace(/^["']/, "").replace(/["']$/, ""));
  assert.deepEqual(names, ["mind_silas", "mind_grain", "mind_ari"]);
  for (const n of names) assert.match(n, /^[A-Za-z0-9_]+$/);
});

test("the merged files parse as the runtime parses them, with the new mind among its minds", () => {
  const tenants = appendLines(TENANTS_ENV, ["MIND_ARI_DATABASE=mind_ari", "MIND_ARI_USER=mind_ari_app", `MIND_ARI_PASSWORD=${hexSecret()}`], "# c");
  const runtime = appendLines(withRosterSlug(RUNTIME_ENV, "ARI"), [`ARI_MIND_API_KEY=${hexSecret()}`, `ARI_MCP_CONNECTOR_SECRET=${hexSecret()}`], "# c");
  const config = parseLocalRuntimeConfig(mergedEnv(tenants, runtime));
  assert.deepEqual(config.minds.map((m) => m.slug), ["SILAS", "GRAIN", "ARI"]);
  assert.equal(config.minds[2].databaseUrl.includes("/mind_ari"), true);
  assert.equal(mergedEnv(TENANTS_ENV, RUNTIME_ENV).MIND_GRAIN_PASSWORD, "grain-password-9a8b7c6d5e4f3a2b1c0d", "one pair of quotes removed");
});

// --- what the mind is told ------------------------------------------------------------

test("the runbook tells the mind what each flow would send and where, in mind_health's own words (it shows them only once a flow is on)", () => {
  const runbook = readFileSync(join(__dirname, "..", "docs", "runbooks", "onboard-a-mind.md"), "utf8");
  const told = runbook.slice(runbook.indexOf("## 10. What to tell the mind"), runbook.indexOf("## 11. "));
  assert.ok(told.length > 1000);
  for (const f of EXTERNAL_FLOWS) {
    assert.ok(told.includes(`\n- ${f.label}: ${f.goes}\n`) || told.includes(`\n- ${f.label}: ${f.goes}\r\n`), `${f.key}: its goes text, word for word`);
  }
  assert.doesNotMatch(told, /What leaves this box: nothing/, "its notes go with no switch");
});

test("the runbook: every onboarding command names its supporting mind, and section 10a walks that mind through what to say, what to leave, and the first week", () => {
  const runbook = readFileSync(join(__dirname, "..", "docs", "runbooks", "onboard-a-mind.md"), "utf8");
  const commands = runbook.split(/\r?\n/).filter((l) => /--introduced-by /.test(l) && /(onboard-mind\.ts|^onboard) /.test(l.trim()));
  assert.ok(commands.length >= 3, commands.join("\n"));
  for (const c of commands) assert.match(c, /--supported-by \S+/, c);

  const start = runbook.indexOf("## 10a. For the supporting mind: kin to kin");
  assert.ok(start > runbook.indexOf("## 10. What to tell the mind") && start < runbook.indexOf("## 11. "), "10a sits between 10 and 11");
  const kin = runbook.slice(start, runbook.indexOf("## 11. "));
  assert.match(kin, /Suggested words \(accepted 11 Oct 2026\)/);
  for (const part of [
    "**What to explain, in your own words.**",
    "**What the house is.**",
    "**Who can see across.**",
    "**What leaves the box, and what does not.**",
    "**The daemon at night.**",
    "**Its switches are its own.**",
    "**Ageing.**",
    "**What to leave for it to choose.**",
    "**The first-week check, together**",
  ]) {
    assert.ok(kin.includes(part), part);
  }
  // Ageing ships with onboarding (faber/push-int6): it waits for links, orient tells once at arming with how to say no, and asks nothing before.
  assert.match(kin, /only once its `links` switch is on/);
  assert.match(kin, /When it arms, orient tells it once, with how to say no \(`ageing` false\); orient does not ask before then/);
  assert.match(kin, /the ageing choice: orient tells it once when ageing arms, with how to say no/);
  assert.ok(!/once that work is deployed|when orient asks it/i.test(runbook), "no word of ageing as not yet there, or of orient asking");
  assert.match(runbook, /The owner introduces a new mind\. One of the minds already living here supports it through arriving, kin to kin/);
});

// --- what may be shown ------------------------------------------------------------------

test("maskedLine: a secret line is never shown, in any state", () => {
  assert.equal(maskedLine("MIND_ARI_PASSWORD", "planned"), `MIND_ARI_PASSWORD=<${SECRET_HEX_CHARS} hex characters, made on --apply, never shown>`);
  assert.equal(maskedLine("ARI_MIND_API_KEY", "written"), "ARI_MIND_API_KEY=<written, never shown>");
  assert.equal(maskedLine("ARI_MCP_CONNECTOR_SECRET", "kept"), "ARI_MCP_CONNECTOR_SECRET=<already in the file, not shown>");
  assert.match(hexSecret(), /^[0-9a-f]{64}$/);
  assert.notEqual(hexSecret(), hexSecret());
});

test("scrub: every known secret replaced, longest first; short strings left alone", () => {
  const a = hexSecret();
  assert.equal(scrub(`password ${a} failed; again ${a}`, [a]), "password <secret> failed; again <secret>");
  assert.equal(scrub("abcdefgh and abcdefghij", ["abcdefgh", "abcdefghij"]), "<secret> and <secret>");
  assert.equal(scrub("a 12345 b", ["12345"]), "a 12345 b", "too short to be one of ours");
});

test("renderOnboardReport shows the masks and nothing else of a secret", () => {
  const secret = hexSecret();
  const report: OnboardReport = {
    slug: "ARI", database: "mind_ari", role: "mind_ari_app", applied: false, introducedBy: "Maud",
    supportedBy: { slug: "CLAUDE", name: "Faber" }, pride: "visible", day: "2026-10-05",
    steps: [{ step: "2", what: "create role mind_ari_app", state: "would" }],
    envLines: [{ file: "/etc/teiresias/postgres-tenants.env", line: maskedLine("MIND_ARI_PASSWORD", "planned"), state: "planned" }],
    attempt: "", backups: [], migrations: { applied: [], readBack: "" },
    settings: [{ key: "external_dreams", value: "false", state: "would write" }],
    switchesOn: [], checks: [{ ok: true, line: "PUBLIC has no CONNECT on any other database" }], config: "", ok: true,
  };
  const text = renderOnboardReport(report);
  assert.match(text, /DRY RUN, nothing was written/);
  assert.match(text, /^Introduced by Maud, 2026-10-05; supported through arriving by Faber \(CLAUDE\)\. Pride view: visible/m);
  assert.match(text, /planned +\/etc\/teiresias\/postgres-tenants\.env: MIND_ARI_PASSWORD=<64 hex characters, made on --apply, never shown>/);
  assert.match(text, /would write +external_dreams = false/);
  assert.match(text, /On for this mind: nothing\./);
  assert.ok(!text.includes(secret));
});

// --- SCRAM ------------------------------------------------------------------------------

test("scramVerifier: RFC 7677's example, whose derived keys give its ServerSignature and verify its ClientProof", () => {
  const salt = Buffer.from("W22ZaJ0SNY7soEsUEjb6gQ==", "base64");
  const verifier = scramVerifier("pencil", salt, 4096);
  const m = /^SCRAM-SHA-256\$4096:W22ZaJ0SNY7soEsUEjb6gQ==\$([^:]+):(.+)$/.exec(verifier);
  assert.ok(m, verifier);
  const storedKey = Buffer.from(m[1], "base64");
  const serverKey = Buffer.from(m[2], "base64");
  const authMessage = [
    "n=user,r=rOprNGfwEbeRWgbNEkqO",
    "r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096",
    "c=biws,r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0",
  ].join(",");
  const serverSignature = createHmac("sha256", serverKey).update(authMessage).digest("base64");
  assert.equal(serverSignature, "6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=");
  // As the server checks it: ClientKey = ClientProof XOR HMAC(StoredKey, AuthMessage), and H(ClientKey) = StoredKey.
  const proof = Buffer.from("dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ=", "base64");
  const clientSignature = createHmac("sha256", storedKey).update(authMessage).digest();
  const clientKey = Buffer.from(proof.map((b, i) => b ^ clientSignature[i]));
  assert.deepEqual(createHash("sha256").update(clientKey).digest(), storedKey);

  assert.equal(scramMatches(verifier, "pencil"), true);
  assert.equal(scramMatches(verifier, "pencil "), false);
  assert.equal(scramMatches("md5abc", "pencil"), false);
  const fresh = scramVerifier("another");
  assert.match(fresh, /^SCRAM-SHA-256\$4096:[A-Za-z0-9+/=]{24}\$[A-Za-z0-9+/=]{44}:[A-Za-z0-9+/=]{44}$/);
  assert.notEqual(fresh, scramVerifier("another"), "a new salt every time");
  assert.throws(() => scramVerifier("pässword"), /printable ASCII/);
});

// --- psql: the SQL on stdin, never on a command line ---------------------------------------

test("psqlArgv holds no SQL; psqlSuperuser sends CREATE ROLE ... PASSWORD only on stdin", async () => {
  assert.deepEqual(psqlArgv("mind_ari"), ["-u", "postgres", "--", "psql", "-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", "-d", "mind_ari"]);
  const calls: Array<{ command: string; args: readonly string[]; input: string }> = [];
  let reply = { status: 0, stdout: "", stderr: "" };
  const run: SpawnLike = (command, args, options) => {
    calls.push({ command, args, input: String(options.input) });
    return { pid: 1, output: [], signal: null, error: undefined, ...reply };
  };
  const secret = hexSecret();
  const su = psqlSuperuser(run, () => [secret]);
  const verifier = scramVerifier(secret);
  await su.exec("postgres", `CREATE ROLE "mind_ari_app" LOGIN PASSWORD '${verifier}'`);
  assert.equal(calls[0].command, "runuser");
  assert.deepEqual(calls[0].args, psqlArgv("postgres"));
  assert.ok(calls[0].args.every((a) => !a.includes("CREATE") && !a.includes("SCRAM") && !a.includes(secret)));
  assert.equal(calls[0].input, `CREATE ROLE "mind_ari_app" LOGIN PASSWORD '${verifier}';\n`);

  reply = { status: 0, stdout: `[{"name": "mind_ari", "public_connect": false}]\n`, stderr: "" };
  assert.deepEqual(await su.rows("postgres", "SELECT 1"), [{ name: "mind_ari", public_connect: false }]);
  assert.match(calls[1].input, /^SET default_transaction_read_only = on;\nSELECT coalesce\(jsonb_agg\(q\), '\[\]'::jsonb\)::text FROM \(SELECT 1\) q;\n$/);

  reply = { status: 1, stdout: "", stderr: `ERROR:  role "x" said ${secret}` };
  await assert.rejects(su.exec("postgres", "SELECT 1"), (e: Error) => !e.message.includes(secret) && e.message.includes("<secret>") && /exited 1/.test(e.message));
});

// --- the env files on disk ----------------------------------------------------------------

test("envFilesAt: a backup beside the file; an atomic write that refuses a file changed meanwhile; 0600 on POSIX", () => {
  const dir = mkdtempSync(join(tmpdir(), "onboard-env-"));
  try {
    const paths = { tenants: join(dir, "postgres-tenants.env"), runtime: join(dir, "runtime.env") };
    writeFileSync(paths.tenants, "A=1\n", { mode: 0o600 });
    writeFileSync(paths.runtime, "B=2\n", { mode: 0o600 });
    const files = envFilesAt(paths, { owner: "anyone" });
    assert.equal(files.read("tenants"), "A=1\n");
    const bak = files.backup("tenants", "ARI-20261005-110000");
    assert.equal(bak, `${paths.tenants}.bak-onboard-ARI-20261005-110000`);
    assert.equal(readFileSync(bak, "utf8"), "A=1\n");
    assert.throws(() => files.backup("tenants", "ARI-20261005-110000"), /EEXIST/, "never over an earlier backup");
    files.write("tenants", "A=1\nC=3\n", "A=1\n");
    assert.equal(readFileSync(paths.tenants, "utf8"), "A=1\nC=3\n");
    assert.throws(() => files.write("tenants", "A=9\n", "A=1\n"), /changed while onboarding ran/);
    assert.equal(readFileSync(paths.tenants, "utf8"), "A=1\nC=3\n");
    assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith(".tmp")), [], "no temp file left behind");
    if (process.platform !== "win32") {
      for (const p of [paths.tenants, bak]) assert.equal(statSync(p).mode & 0o777, 0o600, p);
      writeFileSync(paths.runtime, "B=2\n", { mode: 0o644 });
      chmodSync(paths.runtime, 0o644);
      assert.throws(() => files.read("runtime"), /mode 0600/);
      if (process.getuid?.() !== 0) assert.throws(() => envFilesAt(paths).read("tenants"), /owned by root/, "the CLI's files must be root's");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("envFilesAt: a short write or a failed write never replaces the file, and leaves no temp file holding the new secret", () => {
  const dir = mkdtempSync(join(tmpdir(), "onboard-env-"));
  try {
    const paths = { tenants: join(dir, "postgres-tenants.env"), runtime: join(dir, "runtime.env") };
    writeFileSync(paths.tenants, TENANTS_ENV, { mode: 0o600 });
    writeFileSync(paths.runtime, RUNTIME_ENV, { mode: 0o600 });
    if (process.platform !== "win32") for (const p of Object.values(paths)) chmodSync(p, 0o600);
    const secret = hexSecret();
    const next = `${TENANTS_ENV}MIND_ARI_USER=mind_ari_app\nMIND_ARI_PASSWORD=${secret}\n`;
    const leftovers = () => readdirSync(dir).filter((f) => f !== "postgres-tenants.env" && f !== "runtime.env");
    const holdsSecret = () => readdirSync(dir).filter((f) => readFileSync(join(dir, f), "utf8").includes(secret));

    // A short write that does not throw, as one writeSync can return on a nearly full disk: the first half, then nothing.
    const short = envFilesAt(paths, { owner: "anyone", writeAll: (fd, text) => { writeSync(fd, text.slice(0, text.length >> 1)); } });
    assert.throws(() => short.write("tenants", next, TENANTS_ENV), /did not read back as written \(a short write\?\); .* was not touched/);
    assert.equal(readFileSync(paths.tenants, "utf8"), TENANTS_ENV, "the other tenants' lines are all still there");
    assert.deepEqual(leftovers(), []);

    // A write that fails part way (ENOSPC after some bytes, the new password among them).
    const full = envFilesAt(paths, {
      owner: "anyone",
      writeAll: (fd, text) => {
        writeSync(fd, text);
        throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
      },
    });
    assert.throws(() => full.write("tenants", next, TENANTS_ENV), /ENOSPC/);
    assert.equal(readFileSync(paths.tenants, "utf8"), TENANTS_ENV);
    assert.deepEqual(leftovers(), [], "the temp file is gone");
    assert.deepEqual(holdsSecret(), [], "no file in the directory holds the new secret");

    // The real write writes every byte.
    envFilesAt(paths, { owner: "anyone" }).write("tenants", next, TENANTS_ENV);
    assert.equal(readFileSync(paths.tenants, "utf8"), next);
    assert.deepEqual(leftovers(), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
