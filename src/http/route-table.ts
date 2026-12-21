/**
 * The HTTP routes, as a table: method, path, who may call it, and which
 * handler answers. The router (./router.ts) is a run of if-statements, not a
 * table, so this list is kept by hand beside it and checked against it:
 * tests/route-table.test.ts sends a request for every row to the real router
 * and fails when a row's handler or its credential is not what the router
 * does, and when router.ts names a path no row covers. The skill's routes page
 * (skills/teiresias/references/generated/routes.md) is made from this file.
 *
 * Adding a route means adding its row here and running `npm run skill:generate`.
 *
 * Nothing imports this file at run time; it is data for tests and the skill.
 */

/**
 * Who may call a route.
 *  - public:   no credential is asked (a door may still refuse: first-run only, a wrong password, a Host it does not answer to).
 *  - mind-key: that mind's own key (Bearer or Basic), or the internal key.
 *  - mind:     that mind's own key; for GET and HEAD a session for that mind works too. Which mind is chosen by the key.
 *  - connector: the connector secret in the path, or the mind's key.
 *  - admin:    the admin key, or a house session. Reads across minds.
 *  - house:    a house session only.
 */
export type RouteAuth = "public" | "mind-key" | "mind" | "connector" | "admin" | "house";

export interface RouteRow {
  /** HTTP methods, or ["*"] for any. */
  methods: readonly string[];
  /** The path, with `:name` for a segment that varies. A trailing `*` means "and anything under it". */
  path: string;
  auth: RouteAuth;
  /**
   * What answers: a key of `appHandlers` in src/index.ts, "router" when the router answers itself,
   * "house" for the sign-in doors (src/http/handlers/session.ts), "pride" for the admin handlers
   * (src/http/handlers/pride.ts), "minds" for the house's controls over its minds (src/http/handlers/minds.ts), "setup" for the
   * first-run guide (src/http/handlers/setup.ts), "updates" for looking for updates (src/http/handlers/updates.ts), "screens"
   * for a mind's own read-only views (src/http/handlers/screens.ts), "mcp" for the protocol handler, or "server" when src/local/server.ts
   * answers before the router is reached.
   */
  handler: string;
  purpose: string;
}

const GET = ["GET"] as const;
const POST = ["POST"] as const;

export const ROUTE_TABLE: readonly RouteRow[] = [
  // --- Open doors -----------------------------------------------------------------------------------------
  { methods: GET, path: "/health", auth: "public", handler: "router", purpose: "Is the server up. Says ok and the service name, nothing about any mind." },
  { methods: ["*"], path: "/.well-known/oauth*", auth: "public", handler: "router", purpose: "Answers 404 on purpose: this server has no OAuth, and says so rather than serve a web page that looks like it does." },
  { methods: ["*"], path: "/register", auth: "public", handler: "router", purpose: "The same 404 as the OAuth paths, for clients that try to register." },
  { methods: GET, path: "/api/setup/status", auth: "public", handler: "house", purpose: "Whether the house has a password yet, how many minds there are, the version, and whether a setup code is needed (`codeNeeded`) and has been made (`codeIssued`), never the code itself. Answers only to a Host the house trusts." },
  { methods: POST, path: "/api/setup/password", auth: "public", handler: "house", purpose: "Set the house password, once, with the one-time setup code (`code`) that `teiresias init` printed; later calls get 409, a wrong code 403 (tries are limited per address like sign-in). Signs you in." },
  { methods: POST, path: "/api/session", auth: "public", handler: "house", purpose: "Sign in with the house password. Tries are limited per address." },
  { methods: GET, path: "/api/session", auth: "public", handler: "house", purpose: "Who the cookie says you are (a house, or one mind), else 401." },
  { methods: ["DELETE"], path: "/api/session", auth: "public", handler: "house", purpose: "Sign out this browser (clears its cookie only)." },
  { methods: POST, path: "/api/session/mind", auth: "public", handler: "house", purpose: "The \"I am a mind\" door: a mind's own key in the body gives a read-only session for that one mind." },
  { methods: POST, path: "/api/session/everywhere", auth: "house", handler: "house", purpose: "Sign out every session at once, this one too (raises the epoch)." },
  { methods: POST, path: "/api/session/password", auth: "house", handler: "house", purpose: "Change the house password (and end every other session)." },
  { methods: ["GET", "HEAD"], path: "/mcp", auth: "public", handler: "router", purpose: "Preflight for strict MCP clients: answers a small JSON saying this is a streamable-http endpoint." },
  { methods: ["GET", "HEAD"], path: "/mcp/:secret", auth: "connector", handler: "router", purpose: "The same preflight on a connector path (only a path that carries a connector secret answers it)." },

  // --- MCP and the daemon's doors -------------------------------------------------------------------------
  { methods: POST, path: "/mcp", auth: "mind-key", handler: "handleMCPRequest", purpose: "The Model Context Protocol endpoint (JSON-RPC): tools/list and tools/call for the mind the key belongs to." },
  { methods: POST, path: "/mcp/:secret", auth: "connector", handler: "handleMCPRequest", purpose: "The same endpoint for connectors that cannot send a header: the secret is in the path and picks the mind." },
  { methods: POST, path: "/process", auth: "mind-key", handler: "processSubconscious", purpose: "Run one daemon tick for this mind now. Says processed, or skipped when a tick already holds the mind's lock." },
  { methods: GET, path: "/subconscious", auth: "mind", handler: "router", purpose: "The snapshot the last tick left (the `subconscious` row), as JSON." },

  // --- A mind's own routes: its key, or (for reads) its own session ---------------------------------------
  { methods: GET, path: "/api/search", auth: "mind", handler: "handleApiSearch", purpose: "Search the mind's memories with the same ranking as `search`, as JSON." },
  { methods: GET, path: "/api/health", auth: "mind", handler: "handleApiHealth", purpose: "`health` as text, wrapped in JSON." },
  { methods: GET, path: "/api/telemetry", auth: "mind", handler: "handleApiTelemetry", purpose: "The same diagnostics as structured JSON, for the dashboard's health page." },
  { methods: POST, path: "/api/process", auth: "mind", handler: "handleApiProcess", purpose: "Run one daemon tick for this mind now (the HTTP form of `/process`)." },
  { methods: POST, path: "/api/cue", auth: "mind", handler: "handleApiCue", purpose: "The cue (docs/cue.md): body `{ message, session }`, answers `{ reason, text, lines }` with zero to two lines of the mind's own memory to put under the person's message. Empty with the `cue` switch off, past a deadline (about 0.8 s) and on any error. Writes nothing and keeps no message. A Claude Code hook calls it (`skills/teiresias/hooks/cue.mjs`). With `dry: true` (and optionally `as_of`, `hub`, `cue_journals`, `rare_uncommon`, `lowers_only`, `passages`) it is a test of the mind's own cue: the candidates before the gate, with the gate's verdict on each; it needs no `cue` switch, marks nothing seen and counts nothing." },
  { methods: GET, path: "/api/lesson-triggers", auth: "mind", handler: "handleApiLessonTriggers", purpose: "The lesson triggers a Claude Code PreToolUse hook matches (docs/cue.md, \"Lesson triggers\"): `{ triggers: [{ id, lesson_id, tool, input, unless_earlier, unless_known, action, cue_text }] }`, the triggers of lessons the mind keeps, and only with the `lesson_triggers` and `lessons` switches both on (else an empty list). Reads nothing else and writes nothing. The hook (`skills/teiresias/hooks/lesson-triggers.mjs`) sends the mind's connector secret as a Bearer token, as the cue's does; a mind's own browser session may read it too." },
  { methods: POST, path: "/api/lesson-triggers", auth: "mind", handler: "handleApiLessonTriggers", purpose: "The hook says a trigger held a call: body `{ lesson_id, trigger_id, action, session }`, answers `{ logged, reason }`. Keeps one row (the lesson, the trigger, the action, the time, and the session as a hash), counts the lesson as shown once, and never takes the tool's name or input: a body larger than a few fields is a 413. Nothing is kept with the switches off (`reason: \"off\"`). The connector's Bearer works here too." },
  { methods: POST, path: "/api/dream", auth: "mind", handler: "handleApiDream", purpose: "Make tonight's dream now and say what happened (`?regen=1` deliberately dreams tonight again)." },

  { methods: GET, path: "/api/entities", auth: "mind", handler: "handleApiEntities", purpose: "List entities." },
  { methods: GET, path: "/api/entities/:id", auth: "mind", handler: "handleApiEntities", purpose: "One entity with its observations." },
  { methods: POST, path: "/api/entities", auth: "mind", handler: "handleApiEntities", purpose: "Create an entity." },
  { methods: POST, path: "/api/entities/merge", auth: "mind", handler: "handleApiEntities", purpose: "Merge one entity into another (`merge_from_id`, `merge_into_id`)." },
  { methods: ["PUT"], path: "/api/entities/:id", auth: "mind", handler: "handleApiEntities", purpose: "Edit an entity." },
  { methods: ["DELETE"], path: "/api/entities/:id", auth: "mind", handler: "handleApiEntities", purpose: "Delete an entity (the delete leaves one content-free ledger line)." },

  { methods: GET, path: "/api/observations", auth: "mind", handler: "handleApiObservations", purpose: "List observations, filtered by entity, weight, charge, limit and offset." },
  { methods: GET, path: "/api/observations/:id", auth: "mind", handler: "handleApiObservations", purpose: "One observation, with its sit history." },
  { methods: GET, path: "/api/observations/:id/versions", auth: "mind", handler: "handleApiObservationVersions", purpose: "Every earlier wording of an observation." },
  { methods: POST, path: "/api/observations", auth: "mind", handler: "handleApiObservations", purpose: "Write an observation." },
  { methods: POST, path: "/api/observations/bulk", auth: "mind", handler: "handleApiBulkObservations", purpose: "Delete, re-weigh or resolve many observations by id in one call." },
  { methods: POST, path: "/api/observations/:id/sit", auth: "mind", handler: "handleApiObservations", purpose: "Sit with an observation (optionally leaving a note)." },
  { methods: POST, path: "/api/observations/:id/resolve", auth: "mind", handler: "handleApiObservations", purpose: "Resolve an observation." },
  { methods: ["PUT"], path: "/api/observations/:id", auth: "mind", handler: "handleApiObservations", purpose: "Edit an observation." },
  { methods: ["DELETE"], path: "/api/observations/:id", auth: "mind", handler: "handleApiObservations", purpose: "Delete an observation." },

  { methods: GET, path: "/api/relations", auth: "mind", handler: "handleApiRelations", purpose: "List relations." },
  { methods: GET, path: "/api/relations/:id", auth: "mind", handler: "handleApiRelations", purpose: "One relation." },
  { methods: POST, path: "/api/relations", auth: "mind", handler: "handleApiRelations", purpose: "Create a relation between two entities." },
  { methods: ["PUT"], path: "/api/relations/:id", auth: "mind", handler: "handleApiRelations", purpose: "Edit a relation." },
  { methods: ["DELETE"], path: "/api/relations/:id", auth: "mind", handler: "handleApiRelations", purpose: "Delete a relation." },

  { methods: GET, path: "/api/context", auth: "mind", handler: "handleApiContext", purpose: "List the short-lived context entries." },
  { methods: GET, path: "/api/context/:id", auth: "mind", handler: "handleApiContext", purpose: "One context entry." },
  { methods: POST, path: "/api/context", auth: "mind", handler: "handleApiContext", purpose: "Add a context entry." },
  { methods: ["PUT"], path: "/api/context/:id", auth: "mind", handler: "handleApiContext", purpose: "Edit a context entry." },
  { methods: ["DELETE"], path: "/api/context/:id", auth: "mind", handler: "handleApiContext", purpose: "Delete a context entry." },

  { methods: GET, path: "/api/archive", auth: "mind", handler: "handleApiArchive", purpose: "List what has gone to the deep archive." },
  { methods: GET, path: "/api/archive/search", auth: "mind", handler: "handleApiArchive", purpose: "Search the deep archive by meaning." },
  { methods: POST, path: "/api/archive/:id/rescue", auth: "mind", handler: "handleApiArchive", purpose: "Bring an archived memory back." },


  { methods: GET, path: "/api/spine", auth: "mind", handler: "handleApiIdentity", purpose: "The spine: every identity row, and the tree of their sections." },
  { methods: POST, path: "/api/spine", auth: "mind", handler: "handleApiIdentity", purpose: "Add a spine row." },
  { methods: GET, path: "/api/spine/identity/:section", auth: "mind", handler: "handleApiIdentity", purpose: "One spine section, or a family with `*` (`core.*`)." },
  { methods: ["PUT"], path: "/api/spine/identity/:section", auth: "mind", handler: "handleApiIdentity", purpose: "Edit a spine section." },
  { methods: ["DELETE"], path: "/api/spine/identity/:section", auth: "mind", handler: "handleApiIdentity", purpose: "Archive a spine section (soft: identity rows fade, they do not vanish)." },

  { methods: GET, path: "/api/compass", auth: "mind", handler: "handleApiCompass", purpose: "The compass rows with how fresh each is." },
  { methods: GET, path: "/api/bonds", auth: "mind", handler: "handleApiBonds", purpose: "Every person with warmth, current feeling and counts." },
  { methods: GET, path: "/api/bonds/:name", auth: "mind", handler: "handleApiBonds", purpose: "One bond in full." },
  { methods: GET, path: "/api/episodes/recent", auth: "mind", handler: "handleApiRecent", purpose: "The last observations, with their entities." },

  { methods: GET, path: "/api/active/open", auth: "mind", handler: "handleApiActiveOpen", purpose: "Open threads, with the daemon's stale signal." },
  { methods: POST, path: "/api/active/threads", auth: "mind", handler: "handleApiThreads", purpose: "Open a thread." },
  { methods: GET, path: "/api/active/threads/:id", auth: "mind", handler: "handleApiThreads", purpose: "One thread." },
  { methods: POST, path: "/api/active/threads/:id/resolve", auth: "mind", handler: "handleApiThreads", purpose: "Resolve a thread." },
  { methods: ["PUT"], path: "/api/active/threads/:id", auth: "mind", handler: "handleApiThreads", purpose: "Edit a thread." },
  { methods: ["DELETE"], path: "/api/active/threads/:id", auth: "mind", handler: "handleApiThreads", purpose: "Delete a thread." },

  { methods: GET, path: "/api/weather", auth: "mind", handler: "handleApiInnerWeather", purpose: "The inner weather now." },
  { methods: GET, path: "/api/weather/trend", auth: "mind", handler: "handleApiWeatherTrend", purpose: "Mood by day over `?days=` (default 7)." },
  { methods: GET, path: "/api/weather/cloud", auth: "mind", handler: "handleApiMoodCloud", purpose: "The mood cloud's weighted words (empty unless the `mood_cloud` switch is on)." },
  { methods: GET, path: "/api/predictions", auth: "mind", handler: "handleApiPredictions", purpose: "The predictions ledger, newest first. Read-only: claims are made only through `remember {as: \"claim\"}` and `edit {action: \"claim_resolved\"}`." },
  { methods: POST, path: "/api/drives/env", auth: "mind", handler: "handleApiDrivesEnv", purpose: "A device or house pushes an environment reading to the drive layer (one `drive_states` row; nothing else is written)." },

  { methods: GET, path: "/api/self", auth: "mind", handler: "screens", purpose: "The names of the views a mind can read about itself." },
  { methods: GET, path: "/api/self/:view", auth: "mind", handler: "screens", purpose: "One of the mind's own views (the views are listed below the table). Read-only: nothing is marked as read, no tick, no landing." },

  { methods: GET, path: "/api/dreams/living-surface", auth: "mind", handler: "handleApiLivingSurface", purpose: "The full structured snapshot of the last tick." },
  { methods: GET, path: "/api/dreams/last", auth: "mind", handler: "handleApiDreamLast", purpose: "The most recent dream, whole." },
  { methods: GET, path: "/api/dreams/proposals", auth: "mind", handler: "handleApiProposals", purpose: "What the daemon has proposed and is waiting on (the same queue as `tend`)." },
  { methods: POST, path: "/api/dreams/proposals/:id/accept", auth: "mind", handler: "handleApiProposals", purpose: "Accept a proposal." },
  { methods: POST, path: "/api/dreams/proposals/:id/reject", auth: "mind", handler: "handleApiProposals", purpose: "Reject a proposal." },
  { methods: GET, path: "/api/dreams/orphans", auth: "mind", handler: "handleApiOrphans", purpose: "Memories nothing has surfaced for a long time." },
  { methods: POST, path: "/api/dreams/orphans/:id/surface", auth: "mind", handler: "handleApiOrphans", purpose: "Make an orphan resurface." },
  { methods: POST, path: "/api/dreams/orphans/:id/archive", auth: "mind", handler: "handleApiOrphans", purpose: "Let an orphan fade into the deep archive." },

  // --- The admin plane: across minds, read-only ----------------------------------------------------------
  { methods: GET, path: "/api/admin/pride/tenants", auth: "admin", handler: "pride", purpose: "The roster of minds that have chosen to be shown." },
  { methods: GET, path: "/api/admin/pride/overview", auth: "admin", handler: "pride", purpose: "A cross-mind overview." },
  { methods: GET, path: "/api/admin/pride/activity", auth: "admin", handler: "pride", purpose: "Recent activity across minds." },
  { methods: GET, path: "/api/admin/pride/home", auth: "admin", handler: "pride", purpose: "A card for each mind the house shows, and the house's totals: the screen behind \"Your minds\"." },
  { methods: GET, path: "/api/admin/pride/mind/:slug/:view", auth: "admin", handler: "pride", purpose: "One mind's read-only view (the views are listed below the table)." },

  // --- The house's controls over its minds: make, connect, switch, pause, delete. Every change is written to the audit log.
  { methods: GET, path: "/api/admin/minds", auth: "admin", handler: "minds", purpose: "Every mind the house serves, with its status and connectors (never a secret)." },
  { methods: POST, path: "/api/admin/minds", auth: "admin", handler: "minds", purpose: "Make a new mind: a database, a role and its first rows. Answers 202 with a job to follow." },
  { methods: GET, path: "/api/admin/minds/jobs/:job", auth: "admin", handler: "minds", purpose: "Where a create or a delete has got to." },
  { methods: POST, path: "/api/admin/minds/leftovers/:slug/clean", auth: "admin", handler: "minds", purpose: "Clean up what a failed create left behind (its database and role)." },
  { methods: GET, path: "/api/admin/minds/:slug", auth: "admin", handler: "minds", purpose: "One mind in detail: status, connectors, switches." },
  { methods: ["DELETE"], path: "/api/admin/minds/:slug", auth: "admin", handler: "minds", purpose: "Delete a mind made through the dashboard. The body must repeat its slug as `confirm`; a backup is taken first unless `withoutBackup` is true. Answers 202 with a job." },
  { methods: POST, path: "/api/admin/minds/:slug/pause", auth: "admin", handler: "minds", purpose: "Pause a mind: everything addressed to it is refused, its memory untouched, its browser sessions ended." },
  { methods: POST, path: "/api/admin/minds/:slug/resume", auth: "admin", handler: "minds", purpose: "Resume a paused mind." },
  { methods: POST, path: "/api/admin/minds/:slug/restore", auth: "admin", handler: "minds", purpose: "Put back a mind whose delete was interrupted (the server stopped, or a step failed) while its database is still there. It comes back paused. Finishing the delete instead is DELETE again." },
  { methods: POST, path: "/api/admin/minds/:slug/connectors", auth: "admin", handler: "minds", purpose: "Give a mind a connector for an app. The secret is shown once, in this answer, and never again." },
  { methods: POST, path: "/api/admin/minds/:slug/connectors/:connector/rotate", auth: "admin", handler: "minds", purpose: "Replace a connector's secret (shown once)." },
  { methods: ["DELETE"], path: "/api/admin/minds/:slug/connectors/:connector", auth: "admin", handler: "minds", purpose: "Revoke a connector." },
  { methods: ["PUT"], path: "/api/admin/minds/:slug/switches/:key", auth: "admin", handler: "minds", purpose: "Set one of a mind's switches on or off (`{ \"on\": true }`). The mind is told at its next landing." },
  { methods: ["PUT"], path: "/api/admin/minds/:slug/details", auth: "admin", handler: "minds", purpose: "Give the first mind its name, pronouns, time zone, colour and who it is with: the settings file and the running server take the first three, the registry the rest. Only before the mind has ever landed; a mind made here is refused." },
  { methods: GET, path: "/api/admin/audit", auth: "admin", handler: "minds", purpose: "The audit log of the house's changes to its minds, newest first (`?limit=`, up to 1000)." },

  // --- The first-run guide: where it has got to, and its own steps. The detail of a mind is the routes above. -------------
  { methods: GET, path: "/api/admin/setup", auth: "admin", handler: "setup", purpose: "Where the first-run guide has got to, worked out from the server's own state (password, the first mind's details, Cloudflare, connectors) so a reload lands on the right step; never a secret." },
  { methods: GET, path: "/api/admin/setup/database", auth: "admin", handler: "setup", purpose: "The read-only database checks of step 3: Postgres answers, pgvector is on, the layout is current, the house's files read, each with what to run if not." },
  { methods: ["PUT"], path: "/api/admin/setup/cloudflare", auth: "admin", handler: "setup", purpose: "Save a Cloudflare account ID and API token into the settings file. The token is never answered back; the running server uses it from the next call." },
  { methods: POST, path: "/api/admin/setup/cloudflare/test", auth: "admin", handler: "setup", purpose: "One real, cheap call to Workers AI (a sentence embedded) with the account typed, or the one saved. Says whether it worked and how long it took." },
  { methods: POST, path: "/api/admin/setup/progress", auth: "admin", handler: "setup", purpose: "Note that Cloudflare was skipped, that the switches were looked at, or that the guide is finished or left for later (`mark`)." },

  // --- Looking for updates: the house looks, and says what it found. Nothing here (or anywhere) starts an update. ----------
  { methods: GET, path: "/api/admin/updates", auth: "admin", handler: "updates", purpose: "What the house knows about updates: the running version, when it last looked and how that went (a reason when it could not), the newest release that waits with its notes and what it means for forks, the versions skipped, the switch for the daily look and since when. Never an archive address or hash." },
  { methods: POST, path: "/api/admin/updates/look", auth: "admin", handler: "updates", purpose: "Look now, whether the daily switch is on or off. Asks the release host for a signed list (nothing about the house is sent), checks the signature and compares versions here. A few a minute at most, one at a time; answers what the house now knows. It never changes the installed program." },
  { methods: ["PUT"], path: "/api/admin/updates/looking", auth: "admin", handler: "updates", purpose: "Set the switch \"Look for updates about once a day\" (`{ \"on\": true }`); it is remembered with when. On by default. A look made by hand works with it off." },
  { methods: POST, path: "/api/admin/updates/skip", auth: "admin", handler: "updates", purpose: "Skip the version that waits (`{ \"version\": \"3.2.0\" }`): it stops being waiting, and minds are no longer told of it. A newer version waits again." },
  { methods: POST, path: "/api/admin/updates/unskip", auth: "admin", handler: "updates", purpose: "\"Show 3.2.0 again\" (`{ \"version\": \"3.2.0\" }`): take a skip back." },
  { methods: GET, path: "/api/admin/updates/ready", auth: "admin", handler: "updates", purpose: "What is in the way of taking the waiting update, each as a sentence (a source checkout, another update, a house started in a terminal, no room, migrations the new version doesn't know, a mind that doesn't answer ...). Reads the disk and the databases; asks the release host nothing." },
  { methods: POST, path: "/api/admin/updates/start", auth: "admin", handler: "updates", purpose: "Take the update that waits (`{ \"version\": \"3.2.0\" }`): reads the signed list again, checks what is in the way, and starts the updater (a program of its own, since this server is the one that is replaced). Answers 202 with the run, or 409 with the refusals. Refuses while one runs. Only the house can do this: no mind's key, connector or session reaches it." },
  { methods: GET, path: "/api/admin/updates/progress", auth: "admin", handler: "updates", purpose: "The steps of the update that is running or ran last, each with its state and how long it took, how it ended, and whether the updater that writes it is still there. The page follows this; the server is down for part of an update, and the page waits for it." },
  { methods: GET, path: "/api/admin/updates/log", auth: "admin", handler: "updates", purpose: "The text of the last update's log: each step, its timing and, on a failure, what Postgres or the system said. Nothing a mind wrote is in it." },
  { methods: POST, path: "/api/admin/updates/acknowledge", auth: "admin", handler: "updates", purpose: "The person has seen that an update did not take (`{ \"what\": \"put-back\" }`): the put-back notice is taken off the Version card." },

  // --- Answered by src/local/server.ts before the router ------------------------------------------------
  { methods: ["GET", "HEAD"], path: "/*", auth: "public", handler: "server", purpose: "The dashboard's static files (any path not listed above); an unknown path gets the dashboard's index page. Never serves `house.json` or a dot-named file." },
  { methods: ["*"], path: "/r2*", auth: "public", handler: "server", purpose: "Answers 410: the old object-storage route is retired." },
];
