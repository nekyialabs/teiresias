/**
 * Voice: the first-run guide. What the dashboard's setup pages say when the server has something to tell them: what
 * each check found and what to run if it found a problem, and how Cloudflare answered.
 *
 * None of them holds a secret, a token or a path the person did not already know. A failure says what to run.
 */

// ─── The database checks (step 3) ───────────────────────────────────────────

export const CHECK_LABELS = {
  postgres: "Is the database answering?",
  pgvector: "Can it search by meaning (pgvector)?",
  migrations: "Is the memory laid out the way this version expects?",
  records: "Can the house's own records be read?",
} as const;

// worded: DRAFT, awaiting the house
export const POSTGRES_OK = (version: string): string => `Postgres ${version} answered.`;
// worded: DRAFT, awaiting the house
export const POSTGRES_FAILED =
  "The database did not answer. In a terminal on this computer run `teiresias doctor`, then stop and start Teiresias again (`teiresias stop`, `teiresias start`).";

// worded: DRAFT, awaiting the house
export const PGVECTOR_OK = (version: string): string => `pgvector ${version} is on.`;
// worded: DRAFT, awaiting the house
export const PGVECTOR_MISSING =
  "pgvector is not turned on in the first mind's database, so it cannot search by meaning. Run `teiresias doctor`; if it says the Postgres folder is wrong, reinstall Teiresias.";

// worded: DRAFT, awaiting the house
export const MIGRATIONS_OK = (count: number): string => `All ${count} steps of the layout are in place.`;
// worded: DRAFT, awaiting the house
export const MIGRATIONS_WAITING = (waiting: number): string =>
  `${waiting} step${waiting === 1 ? "" : "s"} of the layout ${waiting === 1 ? "is" : "are"} still to come. They are applied when Teiresias starts: stop it and run \`teiresias start\` again.`;
// worded: DRAFT, awaiting the house
export const MIGRATIONS_AHEAD =
  "The database is newer than this version of Teiresias. Install the newer Teiresias; do not carry on with this one.";
// worded: DRAFT, awaiting the house
export const MIGRATIONS_UNREADABLE = "The layout of the database could not be read. Run `teiresias doctor` in a terminal on this computer.";

// worded: DRAFT, awaiting the house
export const RECORDS_OK = "The files that hold the password and the minds are readable.";
// worded: DRAFT, awaiting the house
export const RECORDS_FAILED =
  "The house's own files (house.json, minds.json) could not be read. Run `teiresias doctor`; a damaged file is restored from a backup, not repaired here.";

// ─── Cloudflare (step 4) ────────────────────────────────────────────────────

// worded: DRAFT, awaiting the house
export const CF_NOT_KEPT_HERE =
  "This server's settings are not kept by Teiresias itself (it was not started from `teiresias start`), so a Cloudflare account is added to its settings file, not here.";
// worded: DRAFT, awaiting the house
export const CF_BAD_ACCOUNT = "A Cloudflare account ID is 32 letters and digits (a to f and 0 to 9). Copy it from the Cloudflare dashboard.";
// worded: DRAFT, awaiting the house
export const CF_BAD_TOKEN = "The API token looks wrong: it should be one run of letters, digits, dashes and underscores, with no spaces.";
// worded: DRAFT, awaiting the house
export const CF_NOTHING_TO_TEST = "Give the account ID and the token to test, or save them first.";
// worded: DRAFT, awaiting the house
export const CF_SAVED = "Saved. Nothing is sent to Cloudflare until a mind's switch for it is on.";
// worded: DRAFT, awaiting the house
export const CF_NOT_SAVED = "The settings file could not be written, so nothing was saved. The cause is in the server log.";

// worded: DRAFT, awaiting the house
export const CF_RESULTS = {
  ok: (ms: number): string => `It works. Cloudflare turned a test sentence into numbers in ${ms} ms.`,
  token: "Cloudflare did not accept that token. Check that it was copied whole, and that it has the Workers AI permission.",
  account: "Cloudflare does not know that account ID, or the token is not for it. Check both against the Cloudflare dashboard.",
  unreachable: "Teiresias could not reach Cloudflare from this computer. Check the internet connection and try again.",
  other: "Cloudflare answered, but not with what was expected. Try again in a minute; if it keeps happening, check the token's permissions.",
} as const;

// ─── The guide itself ───────────────────────────────────────────────────────

// worded: DRAFT, awaiting the house
export const NO_GUIDE = "There is no first-run guide to mark: this house was set up another way.";
// worded: DRAFT, awaiting the house
export const BAD_MARK = "That is not something the guide can note.";
// worded: DRAFT, awaiting the house
export const SETUP_BAD_REQUEST = "That request was not in the shape the guide expects.";
// worded: DRAFT, awaiting the house
export const SETUP_NOT_ON_THIS_SERVER = "The first-run guide is not set up on this server.";
// worded: DRAFT, awaiting the house
export const SETUP_UNKNOWN_ROUTE = "There is no such page of the guide.";
// worded: DRAFT, awaiting the house
export const SETUP_METHOD_NOT_ALLOWED = "The guide's page does not take that kind of request.";
// worded: DRAFT, awaiting the house
export const SETUP_FAILED = "That did not work, and nothing more can be said from here; the cause is in the server log.";
