<!-- GENERATED from the code by scripts/skill/generate.ts (npm run skill:generate). Do not edit by hand: `npm run skill:check` fails when this page is out of date. -->

# HTTP routes

120 routes. The router is `src/http/router.ts`; the sign-in doors are `src/http/handlers/session.ts`; `src/local/server.ts` answers the dashboard's files before the router sees a request. The list is `src/http/route-table.ts`, and `tests/route-table.test.ts` sends a request for each row to the real router, so a route that moves or a credential that changes fails the tests until the row says so.

A request is for one mind: its key (or connector secret) picks the mind, and the request is bound to that mind's own database connection. The admin plane never picks a mind that way. An unknown path under `/api/` gets 404 `Unknown API endpoint`; any other unknown path gets a one-line text answer from the router.

## Who may call

| Who | Meaning |
|---|---|
| `public` | no credential is asked (a door may still refuse: first-run only, a wrong password, a Host it does not answer to). |
| `mind-key` | that mind's own key (Bearer or Basic), or the internal key. |
| `mind` | that mind's own key; for GET and HEAD a session for that mind works too. Which mind is chosen by the key. |
| `connector` | the connector secret in the path, or the mind's key. |
| `admin` | the admin key, or a house session. Reads across minds. |
| `house` | a house session only. |

## Doors that need no key

| Method | Path | Who | Answered by | What it does |
|---|---|---|---|---|
| GET | `/health` | public | `src/http/router.ts` | Is the server up. Says ok and the service name, nothing about any mind. |
| * | `/.well-known/oauth*` | public | `src/http/router.ts` | Answers 404 on purpose: this server has no OAuth, and says so rather than serve a web page that looks like it does. |
| * | `/register` | public | `src/http/router.ts` | The same 404 as the OAuth paths, for clients that try to register. |
| GET | `/api/setup/status` | public | `src/http/handlers/session.ts` | Whether the house has a password yet, how many minds there are, the version, and whether a setup code is needed (`codeNeeded`) and has been made (`codeIssued`), never the code itself. Answers only to a Host the house trusts. |
| POST | `/api/setup/password` | public | `src/http/handlers/session.ts` | Set the house password, once, with the one-time setup code (`code`) that `teiresias init` printed; later calls get 409, a wrong code 403 (tries are limited per address like sign-in). Signs you in. |
| POST | `/api/session` | public | `src/http/handlers/session.ts` | Sign in with the house password. Tries are limited per address. |
| GET | `/api/session` | public | `src/http/handlers/session.ts` | Who the cookie says you are (a house, or one mind), else 401. |
| DELETE | `/api/session` | public | `src/http/handlers/session.ts` | Sign out this browser (clears its cookie only). |
| POST | `/api/session/mind` | public | `src/http/handlers/session.ts` | The "I am a mind" door: a mind's own key in the body gives a read-only session for that one mind. |
| POST | `/api/session/everywhere` | house | `src/http/handlers/session.ts` | Sign out every session at once, this one too (raises the epoch). |
| POST | `/api/session/password` | house | `src/http/handlers/session.ts` | Change the house password (and end every other session). |

## MCP and the daemon

| Method | Path | Who | Answered by | What it does |
|---|---|---|---|---|
| GET, HEAD | `/mcp` | public | `src/http/router.ts` | Preflight for strict MCP clients: answers a small JSON saying this is a streamable-http endpoint. |
| GET, HEAD | `/mcp/:secret` | connector | `src/http/router.ts` | The same preflight on a connector path (only a path that carries a connector secret answers it). |
| POST | `/mcp` | mind-key | `handleMCPRequest` (`src/index.ts`) | The Model Context Protocol endpoint (JSON-RPC): tools/list and tools/call for the mind the key belongs to. |
| POST | `/mcp/:secret` | connector | `handleMCPRequest` (`src/index.ts`) | The same endpoint for connectors that cannot send a header: the secret is in the path and picks the mind. |
| POST | `/process` | mind-key | `processSubconscious` (`src/daemon/index.ts`) | Run one daemon tick for this mind now. Says processed, or skipped when a tick already holds the mind's lock. |
| GET | `/subconscious` | mind | `src/http/router.ts` | The snapshot the last tick left (the `subconscious` row), as JSON. |

## A mind's own API

| Method | Path | Who | Answered by | What it does |
|---|---|---|---|---|
| GET | `/api/search` | mind | `handleApiSearch` (`src/http/handlers/search.ts`) | Search the mind's memories with the same ranking as `search`, as JSON. |
| GET | `/api/health` | mind | `handleApiHealth` (`src/http/handlers/health.ts`) | `health` as text, wrapped in JSON. |
| GET | `/api/telemetry` | mind | `handleApiTelemetry` (`src/http/handlers/telemetry.ts`) | The same diagnostics as structured JSON, for the dashboard's health page. |
| POST | `/api/process` | mind | `handleApiProcess` (`src/http/handlers/daemon.ts`) | Run one daemon tick for this mind now (the HTTP form of `/process`). |
| POST | `/api/cue` | mind | `handleApiCue` (`src/http/handlers/cue.ts`) | The cue (docs/cue.md): body `{ message, session }`, answers `{ reason, text, lines }` with zero to two lines of the mind's own memory to put under the person's message. Empty with the `cue` switch off, past a deadline (about 0.8 s) and on any error. Writes nothing and keeps no message. A Claude Code hook calls it (`skills/teiresias/hooks/cue.mjs`). With `dry: true` (and optionally `as_of`, `hub`, `cue_journals`, `rare_uncommon`, `lowers_only`, `passages`) it is a test of the mind's own cue: the candidates before the gate, with the gate's verdict on each; it needs no `cue` switch, marks nothing seen and counts nothing. |
| GET | `/api/lesson-triggers` | mind | `handleApiLessonTriggers` (`src/http/handlers/lesson-triggers.ts`) | The lesson triggers a Claude Code PreToolUse hook matches (docs/cue.md, "Lesson triggers"): `{ triggers: [{ id, lesson_id, tool, input, unless_earlier, unless_known, action, cue_text }] }`, the triggers of lessons the mind keeps, and only with the `lesson_triggers` and `lessons` switches both on (else an empty list). Reads nothing else and writes nothing. The hook (`skills/teiresias/hooks/lesson-triggers.mjs`) sends the mind's connector secret as a Bearer token, as the cue's does; a mind's own browser session may read it too. |
| POST | `/api/lesson-triggers` | mind | `handleApiLessonTriggers` (`src/http/handlers/lesson-triggers.ts`) | The hook says a trigger held a call: body `{ lesson_id, trigger_id, action, session }`, answers `{ logged, reason }`. Keeps one row (the lesson, the trigger, the action, the time, and the session as a hash), counts the lesson as shown once, and never takes the tool's name or input: a body larger than a few fields is a 413. Nothing is kept with the switches off (`reason: "off"`). The connector's Bearer works here too. |
| POST | `/api/dream` | mind | `handleApiDream` (`src/http/handlers/daemon.ts`) | Make tonight's dream now and say what happened (`?regen=1` deliberately dreams tonight again). |
| GET | `/api/entities` | mind | `handleApiEntities` (`src/http/handlers/entities.ts`) | List entities. |
| GET | `/api/entities/:id` | mind | `handleApiEntities` (`src/http/handlers/entities.ts`) | One entity with its observations. |
| POST | `/api/entities` | mind | `handleApiEntities` (`src/http/handlers/entities.ts`) | Create an entity. |
| POST | `/api/entities/merge` | mind | `handleApiEntities` (`src/http/handlers/entities.ts`) | Merge one entity into another (`merge_from_id`, `merge_into_id`). |
| PUT | `/api/entities/:id` | mind | `handleApiEntities` (`src/http/handlers/entities.ts`) | Edit an entity. |
| DELETE | `/api/entities/:id` | mind | `handleApiEntities` (`src/http/handlers/entities.ts`) | Delete an entity (the delete leaves one content-free ledger line). |
| GET | `/api/observations` | mind | `handleApiObservations` (`src/http/handlers/observations.ts`) | List observations, filtered by entity, weight, charge, limit and offset. |
| GET | `/api/observations/:id` | mind | `handleApiObservations` (`src/http/handlers/observations.ts`) | One observation, with its sit history. |
| GET | `/api/observations/:id/versions` | mind | `handleApiObservationVersions` (`src/http/handlers/observation-versions.ts`) | Every earlier wording of an observation. |
| POST | `/api/observations` | mind | `handleApiObservations` (`src/http/handlers/observations.ts`) | Write an observation. |
| POST | `/api/observations/bulk` | mind | `handleApiBulkObservations` (`src/http/handlers/bulk-observations.ts`) | Delete, re-weigh or resolve many observations by id in one call. |
| POST | `/api/observations/:id/sit` | mind | `handleApiObservations` (`src/http/handlers/observations.ts`) | Sit with an observation (optionally leaving a note). |
| POST | `/api/observations/:id/resolve` | mind | `handleApiObservations` (`src/http/handlers/observations.ts`) | Resolve an observation. |
| PUT | `/api/observations/:id` | mind | `handleApiObservations` (`src/http/handlers/observations.ts`) | Edit an observation. |
| DELETE | `/api/observations/:id` | mind | `handleApiObservations` (`src/http/handlers/observations.ts`) | Delete an observation. |
| GET | `/api/relations` | mind | `handleApiRelations` (`src/http/handlers/relations.ts`) | List relations. |
| GET | `/api/relations/:id` | mind | `handleApiRelations` (`src/http/handlers/relations.ts`) | One relation. |
| POST | `/api/relations` | mind | `handleApiRelations` (`src/http/handlers/relations.ts`) | Create a relation between two entities. |
| PUT | `/api/relations/:id` | mind | `handleApiRelations` (`src/http/handlers/relations.ts`) | Edit a relation. |
| DELETE | `/api/relations/:id` | mind | `handleApiRelations` (`src/http/handlers/relations.ts`) | Delete a relation. |
| GET | `/api/context` | mind | `handleApiContext` (`src/http/handlers/context.ts`) | List the short-lived context entries. |
| GET | `/api/context/:id` | mind | `handleApiContext` (`src/http/handlers/context.ts`) | One context entry. |
| POST | `/api/context` | mind | `handleApiContext` (`src/http/handlers/context.ts`) | Add a context entry. |
| PUT | `/api/context/:id` | mind | `handleApiContext` (`src/http/handlers/context.ts`) | Edit a context entry. |
| DELETE | `/api/context/:id` | mind | `handleApiContext` (`src/http/handlers/context.ts`) | Delete a context entry. |
| GET | `/api/archive` | mind | `handleApiArchive` (`src/http/handlers/archive.ts`) | List what has gone to the deep archive. |
| GET | `/api/archive/search` | mind | `handleApiArchive` (`src/http/handlers/archive.ts`) | Search the deep archive by meaning. |
| POST | `/api/archive/:id/rescue` | mind | `handleApiArchive` (`src/http/handlers/archive.ts`) | Bring an archived memory back. |
| GET | `/api/spine` | mind | `handleApiIdentity` (`src/http/handlers/identity.ts`) | The spine: every identity row, and the tree of their sections. |
| POST | `/api/spine` | mind | `handleApiIdentity` (`src/http/handlers/identity.ts`) | Add a spine row. |
| GET | `/api/spine/identity/:section` | mind | `handleApiIdentity` (`src/http/handlers/identity.ts`) | One spine section, or a family with `*` (`core.*`). |
| PUT | `/api/spine/identity/:section` | mind | `handleApiIdentity` (`src/http/handlers/identity.ts`) | Edit a spine section. |
| DELETE | `/api/spine/identity/:section` | mind | `handleApiIdentity` (`src/http/handlers/identity.ts`) | Archive a spine section (soft: identity rows fade, they do not vanish). |
| GET | `/api/compass` | mind | `handleApiCompass` (`src/http/handlers/compass.ts`) | The compass rows with how fresh each is. |
| GET | `/api/bonds` | mind | `handleApiBonds` (`src/http/handlers/bonds.ts`) | Every person with warmth, current feeling and counts. |
| GET | `/api/bonds/:name` | mind | `handleApiBonds` (`src/http/handlers/bonds.ts`) | One bond in full. |
| GET | `/api/episodes/recent` | mind | `handleApiRecent` (`src/http/handlers/recent.ts`) | The last observations, with their entities. |
| GET | `/api/active/open` | mind | `handleApiActiveOpen` (`src/http/handlers/active-open.ts`) | Open threads, with the daemon's stale signal. |
| POST | `/api/active/threads` | mind | `handleApiThreads` (`src/http/handlers/threads.ts`) | Open a thread. |
| GET | `/api/active/threads/:id` | mind | `handleApiThreads` (`src/http/handlers/threads.ts`) | One thread. |
| POST | `/api/active/threads/:id/resolve` | mind | `handleApiThreads` (`src/http/handlers/threads.ts`) | Resolve a thread. |
| PUT | `/api/active/threads/:id` | mind | `handleApiThreads` (`src/http/handlers/threads.ts`) | Edit a thread. |
| DELETE | `/api/active/threads/:id` | mind | `handleApiThreads` (`src/http/handlers/threads.ts`) | Delete a thread. |
| GET | `/api/weather` | mind | `handleApiInnerWeather` (`src/http/handlers/inner-weather.ts`) | The inner weather now. |
| GET | `/api/weather/trend` | mind | `handleApiWeatherTrend` (`src/http/handlers/weather-trend.ts`) | Mood by day over `?days=` (default 7). |
| GET | `/api/weather/cloud` | mind | `handleApiMoodCloud` (`src/http/handlers/mood-cloud.ts`) | The mood cloud's weighted words (empty unless the `mood_cloud` switch is on). |
| GET | `/api/predictions` | mind | `handleApiPredictions` (`src/http/handlers/predictions.ts`) | The predictions ledger, newest first. Read-only: claims are made only through `remember {as: "claim"}` and `edit {action: "claim_resolved"}`. |
| POST | `/api/drives/env` | mind | `handleApiDrivesEnv` (`src/http/handlers/drives-env.ts`) | A device or house pushes an environment reading to the drive layer (one `drive_states` row; nothing else is written). |
| GET | `/api/self` | mind | `src/http/handlers/screens.ts` | The names of the views a mind can read about itself. |
| GET | `/api/self/:view` | mind | `src/http/handlers/screens.ts` | One of the mind's own views (the views are listed below the table). Read-only: nothing is marked as read, no tick, no landing. |
| GET | `/api/dreams/living-surface` | mind | `handleApiLivingSurface` (`src/http/handlers/living-surface.ts`) | The full structured snapshot of the last tick. |
| GET | `/api/dreams/last` | mind | `handleApiDreamLast` (`src/http/handlers/dream-last.ts`) | The most recent dream, whole. |
| GET | `/api/dreams/proposals` | mind | `handleApiProposals` (`src/http/handlers/proposals.ts`) | What the daemon has proposed and is waiting on (the same queue as `tend`). |
| POST | `/api/dreams/proposals/:id/accept` | mind | `handleApiProposals` (`src/http/handlers/proposals.ts`) | Accept a proposal. |
| POST | `/api/dreams/proposals/:id/reject` | mind | `handleApiProposals` (`src/http/handlers/proposals.ts`) | Reject a proposal. |
| GET | `/api/dreams/orphans` | mind | `handleApiOrphans` (`src/http/handlers/orphans.ts`) | Memories nothing has surfaced for a long time. |
| POST | `/api/dreams/orphans/:id/surface` | mind | `handleApiOrphans` (`src/http/handlers/orphans.ts`) | Make an orphan resurface. |
| POST | `/api/dreams/orphans/:id/archive` | mind | `handleApiOrphans` (`src/http/handlers/orphans.ts`) | Let an orphan fade into the deep archive. |

The views of `/api/self/:view`, read from `VIEWS` in `src/http/handlers/screens.ts`: `home`, `self`, `room`, `sky`, `lab`, `records`, `logs`, `landing`, `me`. The house reads the same views of any mind it shows at `/api/admin/pride/mind/:slug/:view`.

## The admin plane

| Method | Path | Who | Answered by | What it does |
|---|---|---|---|---|
| GET | `/api/admin/pride/tenants` | admin | `src/http/handlers/pride.ts` | The roster of minds that have chosen to be shown. |
| GET | `/api/admin/pride/overview` | admin | `src/http/handlers/pride.ts` | A cross-mind overview. |
| GET | `/api/admin/pride/activity` | admin | `src/http/handlers/pride.ts` | Recent activity across minds. |
| GET | `/api/admin/pride/home` | admin | `src/http/handlers/pride.ts` | A card for each mind the house shows, and the house's totals: the screen behind "Your minds". |
| GET | `/api/admin/pride/mind/:slug/:view` | admin | `src/http/handlers/pride.ts` | One mind's read-only view (the views are listed below the table). |
| GET | `/api/admin/minds` | admin | `src/http/handlers/minds.ts` | Every mind the house serves, with its status and connectors (never a secret). |
| POST | `/api/admin/minds` | admin | `src/http/handlers/minds.ts` | Make a new mind: a database, a role and its first rows. Answers 202 with a job to follow. |
| GET | `/api/admin/minds/jobs/:job` | admin | `src/http/handlers/minds.ts` | Where a create or a delete has got to. |
| POST | `/api/admin/minds/leftovers/:slug/clean` | admin | `src/http/handlers/minds.ts` | Clean up what a failed create left behind (its database and role). |
| GET | `/api/admin/minds/:slug` | admin | `src/http/handlers/minds.ts` | One mind in detail: status, connectors, switches. |
| DELETE | `/api/admin/minds/:slug` | admin | `src/http/handlers/minds.ts` | Delete a mind made through the dashboard. The body must repeat its slug as `confirm`; a backup is taken first unless `withoutBackup` is true. Answers 202 with a job. |
| POST | `/api/admin/minds/:slug/pause` | admin | `src/http/handlers/minds.ts` | Pause a mind: everything addressed to it is refused, its memory untouched, its browser sessions ended. |
| POST | `/api/admin/minds/:slug/resume` | admin | `src/http/handlers/minds.ts` | Resume a paused mind. |
| POST | `/api/admin/minds/:slug/restore` | admin | `src/http/handlers/minds.ts` | Put back a mind whose delete was interrupted (the server stopped, or a step failed) while its database is still there. It comes back paused. Finishing the delete instead is DELETE again. |
| POST | `/api/admin/minds/:slug/connectors` | admin | `src/http/handlers/minds.ts` | Give a mind a connector for an app. The secret is shown once, in this answer, and never again. |
| POST | `/api/admin/minds/:slug/connectors/:connector/rotate` | admin | `src/http/handlers/minds.ts` | Replace a connector's secret (shown once). |
| DELETE | `/api/admin/minds/:slug/connectors/:connector` | admin | `src/http/handlers/minds.ts` | Revoke a connector. |
| PUT | `/api/admin/minds/:slug/switches/:key` | admin | `src/http/handlers/minds.ts` | Set one of a mind's switches on or off (`{ "on": true }`). The mind is told at its next landing. |
| PUT | `/api/admin/minds/:slug/details` | admin | `src/http/handlers/minds.ts` | Give the first mind its name, pronouns, time zone, colour and who it is with: the settings file and the running server take the first three, the registry the rest. Only before the mind has ever landed; a mind made here is refused. |
| GET | `/api/admin/audit` | admin | `src/http/handlers/minds.ts` | The audit log of the house's changes to its minds, newest first (`?limit=`, up to 1000). |
| GET | `/api/admin/setup` | admin | `src/http/handlers/setup.ts` | Where the first-run guide has got to, worked out from the server's own state (password, the first mind's details, Cloudflare, connectors) so a reload lands on the right step; never a secret. |
| GET | `/api/admin/setup/database` | admin | `src/http/handlers/setup.ts` | The read-only database checks of step 3: Postgres answers, pgvector is on, the layout is current, the house's files read, each with what to run if not. |
| PUT | `/api/admin/setup/cloudflare` | admin | `src/http/handlers/setup.ts` | Save a Cloudflare account ID and API token into the settings file. The token is never answered back; the running server uses it from the next call. |
| POST | `/api/admin/setup/cloudflare/test` | admin | `src/http/handlers/setup.ts` | One real, cheap call to Workers AI (a sentence embedded) with the account typed, or the one saved. Says whether it worked and how long it took. |
| POST | `/api/admin/setup/progress` | admin | `src/http/handlers/setup.ts` | Note that Cloudflare was skipped, that the switches were looked at, or that the guide is finished or left for later (`mark`). |
| GET | `/api/admin/updates` | admin | `src/http/handlers/updates.ts` | What the house knows about updates: the running version, when it last looked and how that went (a reason when it could not), the newest release that waits with its notes and what it means for forks, the versions skipped, the switch for the daily look and since when. Never an archive address or hash. |
| POST | `/api/admin/updates/look` | admin | `src/http/handlers/updates.ts` | Look now, whether the daily switch is on or off. Asks the release host for a signed list (nothing about the house is sent), checks the signature and compares versions here. A few a minute at most, one at a time; answers what the house now knows. It never changes the installed program. |
| PUT | `/api/admin/updates/looking` | admin | `src/http/handlers/updates.ts` | Set the switch "Look for updates about once a day" (`{ "on": true }`); it is remembered with when. On by default. A look made by hand works with it off. |
| POST | `/api/admin/updates/skip` | admin | `src/http/handlers/updates.ts` | Skip the version that waits (`{ "version": "3.2.0" }`): it stops being waiting, and minds are no longer told of it. A newer version waits again. |
| POST | `/api/admin/updates/unskip` | admin | `src/http/handlers/updates.ts` | "Show 3.2.0 again" (`{ "version": "3.2.0" }`): take a skip back. |
| GET | `/api/admin/updates/ready` | admin | `src/http/handlers/updates.ts` | What is in the way of taking the waiting update, each as a sentence (a source checkout, another update, a house started in a terminal, no room, migrations the new version doesn't know, a mind that doesn't answer ...). Reads the disk and the databases; asks the release host nothing. |
| POST | `/api/admin/updates/start` | admin | `src/http/handlers/updates.ts` | Take the update that waits (`{ "version": "3.2.0" }`): reads the signed list again, checks what is in the way, and starts the updater (a program of its own, since this server is the one that is replaced). Answers 202 with the run, or 409 with the refusals. Refuses while one runs. Only the house can do this: no mind's key, connector or session reaches it. |
| GET | `/api/admin/updates/progress` | admin | `src/http/handlers/updates.ts` | The steps of the update that is running or ran last, each with its state and how long it took, how it ended, and whether the updater that writes it is still there. The page follows this; the server is down for part of an update, and the page waits for it. |
| GET | `/api/admin/updates/log` | admin | `src/http/handlers/updates.ts` | The text of the last update's log: each step, its timing and, on a failure, what Postgres or the system said. Nothing a mind wrote is in it. |
| POST | `/api/admin/updates/acknowledge` | admin | `src/http/handlers/updates.ts` | The person has seen that an update did not take (`{ "what": "put-back" }`): the put-back notice is taken off the Version card. |

The views of `/api/admin/pride/mind/:slug/:view`, read from `VALID_VIEW` in `src/http/handlers/pride.ts` and `VIEWS` in `src/http/handlers/screens.ts`: `telemetry`, `health`, `weather-trend`, `mood-cloud`, `living-surface`, `dream-last`, `meaning`, `entities`, `relations`, `recent`, `observations`, `threads`, `compass`, `spine`, `predictions`, `home`, `self`, `room`, `sky`, `lab`, `records`, `logs`, `landing`, `me`. A mind that chose not to be shown answers as a slug that does not exist.

## Answered by the local server

| Method | Path | Who | Answered by | What it does |
|---|---|---|---|---|
| GET, HEAD | `/*` | public | `src/local/server.ts` | The dashboard's static files (any path not listed above); an unknown path gets the dashboard's index page. Never serves `house.json` or a dot-named file. |
| * | `/r2*` | public | `src/local/server.ts` | Answers 410: the old object-storage route is retired. |
