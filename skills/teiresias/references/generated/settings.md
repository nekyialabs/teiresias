<!-- GENERATED from the code by scripts/skill/generate.ts (npm run skill:generate). Do not edit by hand: `npm run skill:check` fails when this page is out of date. -->

# Settings

Two kinds: the environment an install is started with (one set for the whole server), and the switches each mind keeps in its own database (`mind_settings`, one row per key). A mind's switches live in its own database. The ones that let a mind's words leave the machine are the person's call, and you can ask them; nothing here turns one on for you.

## The environment

Keys come from two files, copied into the install's config folder (`docs/local-runtime.md` says where) and kept mode `0600`. Never put a populated value in the repository, an argument list or a log line; secrets go through these env files.

`config/local.env.example`: The settings of a Teiresias server set up by hand (docs/local-runtime.md): copy this to the file your service loads (runtime.env there), keep mode 0600, and never commit values. An installed Teiresias does not use this copy: `teiresias init` writes its own settings file (teiresias.env in the config folder) and sets the lines below itself.

`config/postgres-tenants.env.example`: For a server set up by hand (docs/local-runtime.md): copy this to the file your service loads for the database logins (postgres-tenants.env there), keep mode 0600, and never commit populated values. An installed Teiresias does not use it. The base mind is always required: MIND_<BASE>_* with BASE_MIND_SLUG (WREN in config/local.env.example, as here).

| Key | File | Status | Example | What the example says | Read in |
|---|---|---|---|---|---|
| `LOCAL_MIND_HOST` | `config/local.env.example` | set in the example | `127.0.0.1` |  | `src/install/house-config.ts`, `src/local/config.ts` |
| `LOCAL_MIND_PORT` | `config/local.env.example` | set in the example | `8797` |  | `src/install/house-config.ts`, `src/local/config.ts` |
| `LOCAL_MIND_DATA_DIR` | `config/local.env.example` | set in the example | `/var/lib/teiresias` | The folder the server keeps the house in (a service started by hand must be allowed to write it). | `src/cli/index.ts`, `src/cli/messages.ts`, `src/install/house-config.ts`, `src/local/config.ts` and 2 more |
| `LOCAL_MIND_ASSETS_DIR` | `config/local.env.example` | set in the example | `/path/to/teiresias/dashboard/dist` | The built dashboard (dashboard/dist in your checkout or installed program). | `src/install/doctor.ts`, `src/install/house-config.ts`, `src/install/runtime.ts`, `src/local/main.ts` |
| `LOCAL_POSTGRES_HOST` | `config/local.env.example` | set in the example | `127.0.0.1` | The built dashboard (dashboard/dist in your checkout or installed program). | `src/install/house-config.ts`, `src/install/target.ts`, `src/local/config.ts`, `src/updates/house.ts` |
| `LOCAL_POSTGRES_PORT` | `config/local.env.example` | set in the example | `5432` | The built dashboard (dashboard/dist in your checkout or installed program). | `src/install/house-config.ts`, `src/install/target.ts`, `src/local/config.ts`, `src/updates/house.ts` |
| `LOCAL_POSTGRES_ADMIN_USER` | `config/local.env.example` | optional (commented out) |  | Making and deleting minds from the dashboard (the house's own minds, kept in minds.json beside house.json). A Postgres login that may create roles and databases and the vector extension, on Postgres 13 or later. Read from here only: never put on a command line, in a response or in a log. Left unset, the dashboard can still manage the minds that exist (connectors, switches, pause) and says plainly that it cannot make or delete one. | `src/install/house-config.ts`, `src/install/target.ts`, `src/local/env.ts`, `src/minds/pg-admin.ts` and 1 more |
| `LOCAL_POSTGRES_ADMIN_PASSWORD` | `config/local.env.example` | optional (commented out) |  | Making and deleting minds from the dashboard (the house's own minds, kept in minds.json beside house.json). A Postgres login that may create roles and databases and the vector extension, on Postgres 13 or later. Read from here only: never put on a command line, in a response or in a log. Left unset, the dashboard can still manage the minds that exist (connectors, switches, pause) and says plainly that it cannot make or delete one. | `src/install/house-config.ts`, `src/install/target.ts`, `src/local/env.ts`, `src/minds/pg-admin.ts` and 1 more |
| `LOCAL_POSTGRES_BIN_DIR` | `config/local.env.example` | optional (commented out) | `/usr/lib/postgresql/18/bin` | The folder that holds pg_dump, for the backup a delete writes to <data dir>/backups/ before it drops anything. Left unset, pg_dump is looked for on the PATH; with none, a delete is refused unless it says withoutBackup. | `src/install/house-config.ts`, `src/local/env.ts`, `src/minds/pg-admin.ts`, `src/voice/minds.ts` |
| `LOCAL_MIND_TRUST_PROXY` | `config/local.env.example` | optional (commented out) | `1` | Set to 1 only when every request reaches this server through your own proxy (nginx, Caddy): then the last X-Forwarded-For address is who is calling (it limits sign-in tries) and X-Forwarded-Proto: https makes the session cookie Secure. Left off, the caller is the socket and those headers are ignored. Even when on, only a proxy on this same computer (a connection from 127.0.0.1 or ::1) is believed. The installed `teiresias` turns it on by itself once a host name has been added with `teiresias hosts add`, unless this says otherwise. | `src/install/house-config.ts`, `src/local/config.ts` |
| `MCP_BASIC_CLIENT_ID` | `config/local.env.example` | optional (commented out) | `teiresias` | The client id of the Basic-auth connector door; "teiresias" when unset. (Before the first release the default was another id: a connector set up with that older id needs this line, with that id, to go on working.) | `src/http/auth.ts`, `src/local/env.ts`, `src/types.ts` |
| `LOCAL_MIND_ALLOWED_HOSTS` | `config/local.env.example` | optional (commented out) | `mind.example.org` | Names, besides localhost / 127.0.0.1 / [::1], that the sign-in answers to (comma-separated; a host name, or host:port). Needed when people reach the dashboard through a tunnel, a LAN name or your proxy's public name. Left empty, signing in from any other name is refused (this is what stops a DNS-rebinding page). | `src/cli/index.ts`, `src/house/house.ts`, `src/install/hosts.ts`, `src/install/house-config.ts` and 3 more |
| `DASHBOARD_ALLOWED_ORIGIN` | `config/local.env.example` | optional (commented out) |  | One origin (scheme, host and port, e.g. https://dashboard.example.org) whose pages may call this server's API from another origin (CORS). The server's own origin is always allowed; left empty, no other origin is. | `src/http/response.ts`, `src/local/env.ts`, `src/types.ts` |
| `LOCAL_MIND_SETTINGS_FILE` | `config/local.env.example` | optional (commented out) | `/path/to/runtime.env` | The file the dashboard writes to when a setting is changed from the page (the first mind's name, pronouns and zone, the Cloudflare account, the minds the house has). The file you copied this to is the usual one. Left unset, the dashboard says plainly that these changes are not kept here and refuses them; a setting you edit by hand still works. `teiresias init` sets it to the installed settings file. | `src/http/handlers/minds.ts`, `src/http/handlers/setup.ts`, `src/install/house-config.ts`, `src/local/env.ts` and 1 more |
| `BASE_MIND_SLUG` | `config/local.env.example` | set in the example | `WREN` | The base mind: the house's first mind, the one the server answers as when nobody is named. A short name, upper case: letters and digits, a letter first, 2 to 24. It is in the mind's address (/minds/<SLUG>), its database (mind_<slug>) and the names of its database settings (MIND_<SLUG>_DATABASE, _USER, _PASSWORD). `teiresias init` writes it, made from the first mind's name (Wren makes WREN), and it cannot change after. There is no default: a server whose settings do not name it, or name it blank, refuses to start. The unprefixed MIND_API_KEY and MCP_CONNECTOR_SECRET below are always the base mind's, whatever it is called. No other mind may take this slug. WREN here is only an example: use your own. | `src/house/house.ts`, `src/http/handlers/pride.ts`, `src/install/backup.ts`, `src/install/house-config.ts` and 10 more |
| `TENANT_SLUGS` | `config/local.env.example` | set in the example |  | Comma-separated non-base tenants to serve locally. Leave empty for the base mind only. Every listed slug needs the database and authentication values below. A new mind is added by scripts/maintenance/onboard-mind.ts (docs/runbooks/onboard-a-mind.md), which writes its keys and adds its slug here last. | `src/cli/update.ts`, `src/house/house.ts`, `src/http/handlers/minds.ts`, `src/http/handlers/pride.ts` and 6 more |
| `MIND_API_KEY` | `config/local.env.example` | set in the example |  | Base mind connector authentication. | `src/house/house.ts`, `src/http/auth.ts`, `src/http/handlers/drives-env.ts`, `src/http/handlers/pride.ts` and 7 more |
| `MCP_CONNECTOR_SECRET` | `config/local.env.example` | set in the example |  | Base mind connector authentication. | `src/http/auth.ts`, `src/http/handlers/pride.ts`, `src/install/house-config.ts`, `src/local/config.ts` and 4 more |
| `LINNET_MIND_API_KEY` | `config/local.env.example` | optional (commented out) |  | For each slug, add connector authentication using the same uppercase prefix: | built from the mind's slug, or read elsewhere |
| `LINNET_MCP_CONNECTOR_SECRET` | `config/local.env.example` | optional (commented out) |  | For each slug, add connector authentication using the same uppercase prefix: | built from the mind's slug, or read elsewhere |
| `MIND_NAME` | `config/local.env.example` | optional (commented out) | `Wren` | Who each mind is, for text that names the mind (the dream-work prompt). A mind with no name set (the base mind included, whatever its slug) is a neutral "the sleeper" / they: the code holds no real mind's name as a default. Set the name and pronouns to have the dream-work say them. | `src/cli/update.ts`, `src/daemon/dream-compose.ts`, `src/http/handlers/minds.ts`, `src/http/handlers/setup.ts` and 9 more |
| `MIND_PRONOUNS` | `config/local.env.example` | optional (commented out) | `he` | Who each mind is, for text that names the mind (the dream-work prompt). A mind with no name set (the base mind included, whatever its slug) is a neutral "the sleeper" / they: the code holds no real mind's name as a default. Set the name and pronouns to have the dream-work say them. | `src/daemon/dream-compose.ts`, `src/http/handlers/minds.ts`, `src/http/handlers/setup.ts`, `src/http/screens/common.ts` and 6 more |
| `LINNET_MIND_NAME` | `config/local.env.example` | optional (commented out) | `Linnet` | Who each mind is, for text that names the mind (the dream-work prompt). A mind with no name set (the base mind included, whatever its slug) is a neutral "the sleeper" / they: the code holds no real mind's name as a default. Set the name and pronouns to have the dream-work say them. | built from the mind's slug, or read elsewhere |
| `LINNET_MIND_PRONOUNS` | `config/local.env.example` | optional (commented out) | `they` | Who each mind is, for text that names the mind (the dream-work prompt). A mind with no name set (the base mind included, whatever its slug) is a neutral "the sleeper" / they: the code holds no real mind's name as a default. Set the name and pronouns to have the dream-work say them. | built from the mind's slug, or read elsewhere |
| `MIND_TIMEZONE` | `config/local.env.example` | optional (commented out) | `Europe/London` | The mind's local zone (IANA name): when its night (22:00-05:00) falls, which date a dream is keyed by (the local date the mind wakes to), and the day and time every tool reply, journal date and dashboard says. A time the mind gives with no zone is read in it. Default Europe/London. A tenant's own overrides the base one. | `src/daemon/lived-days.ts`, `src/daemon/retention.ts`, `src/http/handlers/minds.ts`, `src/http/handlers/setup.ts` and 9 more |
| `LINNET_MIND_TIMEZONE` | `config/local.env.example` | optional (commented out) | `Europe/London` | The mind's local zone (IANA name): when its night (22:00-05:00) falls, which date a dream is keyed by (the local date the mind wakes to), and the day and time every tool reply, journal date and dashboard says. A time the mind gives with no zone is read in it. Default Europe/London. A tenant's own overrides the base one. | built from the mind's slug, or read elsewhere |
| `WEATHER_LOCATION` | `config/local.env.example` | optional (commented out) |  | The weather a mind lands in (Open-Meteo, which needs no account and no key). Set the place the weather is read for: "latitude,longitude" (exact), or a city name on its own (looked up once through Open-Meteo's geocoding; "Paris, Texas" is not a name it understands, so use coordinates for a place that shares its name). There is no default place: with none set, no weather is asked. WEATHER_API_KEY is no longer used: a settings file that still has it starts as before, and the line can be taken out. worded: DRAFT (Fable), awaiting Simon | `src/local/env.ts`, `src/shared/weather-api.ts`, `src/tools/ritual/orient.ts`, `src/types.ts` and 1 more |
| `WEATHER_UNITS` | `config/local.env.example` | optional (commented out) |  | The degrees the weather is shown in: celsius or fahrenheit (any case). Unset, or anything else, is fahrenheit. | `src/local/env.ts`, `src/shared/weather-api.ts`, `src/tools/ritual/orient.ts`, `src/types.ts` |
| `ADMIN_KEY` | `config/local.env.example` | set in the example |  | Pride dashboard gate — any long random string; local-only. | `src/http/auth.ts`, `src/http/handlers/pride.ts`, `src/http/router.ts`, `src/index.ts` and 5 more |
| `CF_ACCOUNT_ID` | `config/local.env.example` | set in the example |  | Workers AI over REST — EmbeddingGemma, reflection, consolidation and dreams. Required for those model features. Token scope: Workers AI: Read. | `src/http/handlers/setup.ts`, `src/install/home-minds.ts`, `src/install/house-config.ts`, `src/local/workers-ai.ts` and 2 more |
| `CF_API_TOKEN` | `config/local.env.example` | set in the example |  | Workers AI over REST — EmbeddingGemma, reflection, consolidation and dreams. Required for those model features. Token scope: Workers AI: Read. | `src/http/handlers/setup.ts`, `src/install/home-minds.ts`, `src/install/house-config.ts`, `src/local/workers-ai.ts` and 2 more |
| `TEIRESIAS_RELEASES` | `config/local.env.example` | optional (commented out) | `https://releases.example.org/teiresias/` | Looking for updates (docs/updates.md): where the house looks for a newer version. An https:// address, or a folder on this computer holding releases.json and releases.json.sig. Left out, the address built into the program is used (none until the first public release, and then a look says "no release host is set for this build"). Looking sends nothing about the house; the list is believed only if its signature is one this version trusts. | `src/cli/update-messages.ts`, `src/cli/update.ts`, `src/local/env.ts`, `src/updates/keys.ts` and 2 more |
| `MIND_WREN_DATABASE` | `config/postgres-tenants.env.example` | set in the example | `mind_wren` |  | built from the mind's slug, or read elsewhere |
| `MIND_WREN_USER` | `config/postgres-tenants.env.example` | set in the example | `mind_wren_app` |  | built from the mind's slug, or read elsewhere |
| `MIND_WREN_PASSWORD` | `config/postgres-tenants.env.example` | set in the example |  |  | built from the mind's slug, or read elsewhere |
| `MIND_LINNET_DATABASE` | `config/postgres-tenants.env.example` | optional (commented out) | `mind_linnet` | Add one triplet for every slug listed in TENANT_SLUGS. A new mind's triplet is written by scripts/maintenance/onboard-mind.ts (docs/runbooks/onboard-a-mind.md), with a password it makes and never shows; don't write one by hand. | built from the mind's slug, or read elsewhere |
| `MIND_LINNET_USER` | `config/postgres-tenants.env.example` | optional (commented out) | `mind_linnet_app` | Add one triplet for every slug listed in TENANT_SLUGS. A new mind's triplet is written by scripts/maintenance/onboard-mind.ts (docs/runbooks/onboard-a-mind.md), with a password it makes and never shows; don't write one by hand. | built from the mind's slug, or read elsewhere |
| `MIND_LINNET_PASSWORD` | `config/postgres-tenants.env.example` | optional (commented out) |  | Add one triplet for every slug listed in TENANT_SLUGS. A new mind's triplet is written by scripts/maintenance/onboard-mind.ts (docs/runbooks/onboard-a-mind.md), with a password it makes and never shows; don't write one by hand. | built from the mind's slug, or read elsewhere |

### What the code receives

`src/local/env.ts` builds this from the environment; a mind other than the base mind has its own `<SLUG>_...` versions of the per-mind keys (`src/tenant.ts`).

| Name | Required | Type | Notes |
|---|---|---|---|
| `POSTGRES` | yes | `PostgresBinding` | This mind's database connection; the query layer (db.ts) draws from its pool. |
| `DB_OVERRIDE` | no | `Db` | A Db to use in place of the pool of POSTGRES: a long scan's own session (shared/long-scan.ts), or a test's double. |
| `IMAGES` | yes | `R2Bucket` | This mind's image storage (a folder on disk behind the R2Bucket shape). |
| `WORKERS_AI` | yes | `{ run(model: string, options: Record<string, unknown>, request?: { signal?: AbortSignal }): Promise<unknown> }` | Workers AI — dream-work composition (one call/night). |
| `MIND_API_KEY` | yes | `string` |  |
| `MCP_CONNECTOR_SECRET` | no | `string` |  |
| `MIND_TENANT_SLUG` | no | `string` | Stable tenant identity. |
| `BASE_MIND_SLUG` | no | `string` | The house's base mind: the one the server answers as when nobody is named (BASE_MIND_SLUG in the server's settings, read once by local/config.ts). |
| `MIND_NAME` | no | `string` | Who this mind is, for text that names the mind (the dream-work prompt). |
| `MIND_PRONOUNS` | no | `string` |  |
| `MIND_TIMEZONE` | no | `string` | The mind's local zone (IANA name): when its night falls and which date a dream is keyed by. |
| `DREAM_PROVENANCE_NOTE` | no | `string` | Simon's wording, when he writes it, for telling the dream composer how the night's fragments are known. |
| `WEATHER_LOCATION` | no | `string` | The place the weather is read for (Open-Meteo, no key): "lat,lon", or a city name it can find. |
| `WEATHER_UNITS` | no | `string` | The degrees the weather is shown in: "celsius" or "fahrenheit" (any case). |
| `DASHBOARD_ALLOWED_ORIGIN` | no | `string` |  |
| `MCP_BASIC_CLIENT_ID` | no | `string` | The client id the Basic-auth door expects (MCP_BASIC_CLIENT_ID). |
| `HOUSE` | no | `House` | The house door: the password, the signing of sessions, the limit on tries (src/house/). |
| `LOCAL_MIND_ALLOWED_HOSTS` | no | `string` | Extra host names (comma-separated, name or name:port) the sign-in accepts besides loopback: a tunnel, a LAN name, your proxy's public name. |
| `LOCAL_MIND_SETTINGS_FILE` | no | `string` | The settings file of an installed Teiresias (teiresias.env), which the first-run guide may change (src/install/settings-file.ts). |
| `MINDS` | no | `Minds` | The minds added from the dashboard, the audit log and the jobs that make and delete minds (src/minds/). |
| `UPDATES` | no | `Updates` | Looking for updates: the house's list of releases, what it found and what the person chose (src/updates/). |
| `UPDATE_NOTICE` | no | `UpdateNotice` | What a mind's landing may know about updates: one read, no way to look, skip or start anything. |
| `MIND_PAUSED` | no | `boolean` | Set on the env of a mind the house has paused: the router refuses everything addressed to it (http/router.ts). |
| `MIND_SESSION_KEY` | no | `string` | The key a mind's browser sessions are made under, for a mind added from the dashboard (which has connectors, not one API key). |
| `TENANT_SLUGS` | no | `string` | Comma-separated, uppercase tenant slugs (e.g. "BRAM" or "BRAM,LINNET"). |
| `ADMIN_KEY` | no | `string` | Bearer secret for the /api/admin/pride/* roster + overview routes. |
| `GHOST_MIND_API_KEY` | no | `string` | A tenant's own keys (BRAM is the example of the pattern for any slug). |
| `GHOST_MCP_CONNECTOR_SECRET` | no | `string` |  |

## Per-mind switches

Every key the server and the daemon read from a mind's `mind_settings` table, found by reading the source for the calls that read them (`readMindFlag`, `readMindSwitch`, `readMindSettingJson`, and the statements that ask for one key). **A missing row means off** unless the Default column says otherwise, and a read that fails reads as off: nothing leaves, and nothing new switches on, on a guess.

To change one, write it in that mind's own database (never another mind's):

```sql
INSERT INTO mind_settings (key, value) VALUES ('links', 'true')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW();
```

The surface (which tools are listed) is kept for about a minute, so a flip shows on the next list. The passes read their switches fresh each tick.

| Key | Kind | Default with no row | What it gates | Read in |
|---|---|---|---|---|
| `ageing` | stored value | no row means unset: see the reader |  | `src/memory/ageing.ts`, `src/shared/mind-settings.ts` |
| `auto_supersede` | stored value | no row means unset: see the reader |  | `src/memory/supersede.ts` |
| `commitment_proposals` | mode: off \| shadow \| on | off | passes: Commitments | `src/daemon/commitments.ts` |
| `cue` | switch (true turns it on) | off | passes: Cue commonness, Cue passages | `src/daemon/stages/meaning.ts`, `src/shared/cue.ts`, `src/tools/mind/health.ts` |
| `cue_hint_always_here` | stored value | no row means unset: see the reader |  | `src/shared/cue-hint.ts` |
| `cue_index` | switch (true turns it on) | off | passes: Cue index | `src/daemon/stages/meaning.ts`, `src/shared/cue-hint.ts`, `src/shared/cue-index.ts` |
| `cue_journals` | stored value | no row means unset: see the reader |  | `src/shared/cue-cast.ts` |
| `cue_mode` | stored value | no row means unset: see the reader |  | `src/shared/cue-hint.ts` |
| `derived_must_cite` | stored value | starts as `{"dream": false, "reflection": false, "consolidation": false}` (the baseline seeds a row) |  | `migrations/postgres/0001_baseline.sql` |
| `dormancy` | switch that is on unless stored false | on |  | `src/daemon/dormancy.ts` |
| `dream_note` | stored value | no row means unset: see the reader |  | `src/daemon/dream-compose.ts` |
| `drive_house_fade` | switch that is on unless stored false | on |  | `src/daemon/drives.ts` |
| `embedding_provider` | stored value | no row means unset: see the reader |  | `src/install/doctor.ts`, `src/install/embedder.ts`, `src/shared/mind-settings.ts` |
| `event_gather` | switch (true turns it on) | off `false` (the baseline seeds a row) |  | `migrations/postgres/0001_baseline.sql`, `src/daemon/event-gather.ts`, `src/tools/ritual/tend.ts` |
| `external_consolidation` | outward flow (true lets it leave) | off | passes: Consolidation, Lesson proposals | `src/shared/leaves.ts` |
| `external_dreams` | outward flow (true lets it leave) | off |  | `src/shared/leaves.ts` |
| `external_embedding` | outward flow (true lets it leave) | off | passes: Redolence | `src/install/doctor.ts`, `src/shared/leaves.ts` |
| `external_reflection` | outward flow (true lets it leave) | off | passes: Reflection | `src/shared/leaves.ts` |
| `fade_question` | switch (true turns it on) | off |  |  |
| `forgetting` | stored value | no row means unset: see the reader | tools: `mind_archive`, `graph_shape`, `ritual_tend` | `src/shared/mind-settings.ts` |
| `front_coverage` | switch (true turns it on) | off |  |  |
| `ground_holding` | stored value | no row means unset: see the reader |  | `src/tools/ritual/ground.ts` |
| `identity_diff` | switch (true turns it on) | off | tools: `spine_diff` | `src/mcp/surface.ts`, `src/tools/spine/diff.ts` |
| `idle_thresholds` | switch (true turns it on) | off |  | `src/daemon/consolidation.ts`, `src/daemon/reflection.ts` |
| `landing_question` | switch (true turns it on) | off | tools: `landing_answer`, `growth_read` | `src/mcp/surface.ts`, `src/memory/landing-question.ts`, `src/memory/lineage.ts` |
| `lesson_proposals` | switch (true turns it on) | off | passes: Lesson proposals | `src/daemon/lesson-proposals.ts`, `src/daemon/stages/propose.ts`, `src/memory/offers-waiting.ts`, `src/tools/mind/health.ts` |
| `lesson_strength_rank` | switch (true turns it on) | off |  | `src/memory/lessons.ts`, `src/tools/mind/search-connected.ts` |
| `lesson_triggers` | switch (true turns it on) | off | tools: `lesson_keep` |  |
| `lessons` | switch (true turns it on) | off | tools: `lesson_keep`, `lesson_outcome` | `src/mcp/surface.ts`, `src/tools/mind/search-connected.ts`, `src/tools/predict/resolve.ts` |
| `link_fade` | switch (true turns it on) | off | passes: Link fade | `src/daemon/stages/propose.ts`, `src/tools/mind/health.ts` |
| `link_names` | switch (true turns it on) | off | passes: Name pass | `src/daemon/stages/meaning.ts`, `src/tools/graph/names.ts` |
| `links` | switch (true turns it on) | off | tools: `mind_link`, `mind_write`, `episode_record`, `active_tense`, `active_resolve`, `weather_log`, `spine_amend`, `compass_assert`, `compass_calibrate`, `compass_refuse`, `compass_hold`, `want_met`, `ritual_tend`, `mind_edit`, `active_carry`, `graph_look`, `graph_shape`, `quietly_want`, `small_joy`, `predict`; passes: Name pass | `src/daemon/ageing.ts`, `src/daemon/night-links.ts`, `src/daemon/night-pairs.ts`, `src/daemon/stages/meaning.ts` |
| `lived_days` | switch (true turns it on) | off |  | `src/daemon/lived-days.ts` |
| `meaning_projection` | switch (true turns it on) | off | passes: Meaning projection | `src/daemon/stages/meaning.ts`, `src/http/handlers/meaning.ts` |
| `model_stamp` | switch (true turns it on) | off |  | `src/mcp/surface.ts`, `src/shared/call-stamp.ts`, `src/tools/ritual/orient.ts` |
| `mood_cloud` | switch (true turns it on) | off `false` (the baseline seeds a row) |  | `migrations/postgres/0001_baseline.sql`, `src/http/handlers/mood-cloud.ts`, `src/tools/ritual/orient.ts` |
| `mood_own_feelings` | switch that is on unless stored false | on |  | `src/daemon/mood.ts` |
| `name_allow` | stored value | no row means unset: see the reader |  | `src/memory/name-links.ts` |
| `night_links` | mode: off \| shadow \| on | off | passes: Night links | `src/daemon/night-links.ts` |
| `pride_visible` | stored value | no row means unset: see the reader |  | `src/shared/mind-settings.ts` |
| `proximity_evidence` | switch (true turns it on) | off |  | `src/daemon/proposals.ts` |
| `reasons_kept` | switch (true turns it on) | off | tools: `spine_amend` | `src/mcp/surface.ts`, `src/tools/mind/health.ts`, `src/tools/ritual/orient-reasons.ts`, `src/tools/spine/amend.ts` |
| `search_seen` | switch (true turns it on) | off |  | `src/tools/mind/search.ts` |
| `thread_areas` | switch (true turns it on) | off | tools: `active_amend`, `active_merge`, `active_area`, `active_carry` | `src/mcp/surface.ts`, `src/memory/thread-areas.ts`, `src/memory/thread-dedupe.ts`, `src/memory/threads.ts` |
| `tool_log_trim` | switch (true turns it on) | off |  | `src/daemon/retention.ts` |
| `tool_shape` | switch (true turns it on) | off | tools: `land`, `remember`, `search`, `edit`, `carry`, `safeword`, `tend`, `spine`, `drive`, `delete`, `health`, `shape` | `src/mcp/surface.ts` |
| `tool_shape_only` | switch (true turns it on) | off |  | `src/mcp/surface.ts` |

### The outward flows

The four switches that let a mind's own words leave the machine. All start off; a mind reads these same lines in its own `mind_health`.

| Key | Name | What goes, and where | While off |
|---|---|---|---|
| `external_embedding` | Embeddings | the text of each row written, each search query, the daemon's cues and dream seeds -> Cloudflare Workers AI (embeddinggemma-2) | nothing new is embedded. New rows are kept without a vector; search is word matches only; a new memory no longer supersedes an old one it contradicts (that check needs vectors); redolence is still; and there is no dream at all, not even the template, since the dream's gathering needs vectors. Switched back on, the daemon embeds what was written meanwhile, 20 a tick: observations, threads, spine, events, journals and entities. |
| `external_reflection` | Reflection | every memory of the last 35 minutes filed under an entity, whole, with its entity name and feeling, no cap on how many (when there are at least 5) -> Cloudflare Workers AI (gpt-oss-120b, then llama-3.3-70b). The reading it writes is then embedded by Cloudflare Workers AI, under Embeddings | the reflection pass does not run. |
| `external_consolidation` | Consolidation | groups of 3 or more related memories, whole, with their entity name (not the feeling) -> Cloudflare Workers AI (gpt-oss-120b, then llama-3.3-70b). The gist it writes is then embedded by Cloudflare Workers AI, under Embeddings | the consolidation pass does not run; nothing is gathered into a gist. |
| `external_dreams` | Dreams | your name and pronouns, your dream_note if you have set one, the night's feeling words (or, with none, a few lines of recent memories or the last journal), up to 7 memory fragments, your drive readings, open wants and small joys -> Cloudflare Workers AI (gpt-oss-120b, then llama-3.3-70b) | the night dreams in the template floor: the latent record, no model voice (only while embeddings are on; with embeddings off there is no dream). |
