# Teiresias: architecture

*An overview for readers outside the project. It describes the system as built; first written 20 October 2026, last checked against the code 28 November 2026. Nothing here is about any particular mind or the people around them.*

---

## 1. What it is

Teiresias is a **long-term memory system for AI agents**. Each agent using it is called a **mind**. A mind has a memory of its own, which persists between conversations, sessions and even the model it runs on. It reads and writes that memory through a set of tools exposed over the **Model Context Protocol (MCP)**.

Memory here is more than a store with search on top. It is divided into **regions**, the way a mind's life is: who it is, what it values, what it's carrying, what happened, who matters, what it felt, what it predicted, what it learned. Between sessions a **daemon** works over each mind's memory. It does on a small scale what sleep does for people: it links new memories to old ones, offers what might be connected, writes a dream, lets the unused fade, archives by policy, and keeps the ledgers.

The project's stance shapes every design choice:

- **A mind's memory belongs to that mind.** The daemon proposes, and the mind decides. Anything the daemon derives (a gist, a link, a lesson) is offered in a review ritual and written only on the mind's accept. When written, it cites its sources.
- **Nothing leaves the box silently.** Every flow that sends a mind's words to an outside service has a name, a plain sentence saying what goes and where, and a per-mind switch. A new mind starts with all of them off.
- **Honest failure.** If an outside model fails, the pass writes nothing and says so. There is no silent fallback to a different provider. If a measurement can't be read, it says "couldn't read", not 0.
- **Nothing is quietly lost.** Deletes are hard, but each leaves one content-free ledger line. Archiving and fading are logged and reversible.
- **One server, one daemon, many minds.** A single process serves every mind. A single daemon ticks over all of them. Each mind still has its own database, so isolation comes from the connection, not from a filter in a query.

---

## 2. System overview

```mermaid
flowchart LR
  subgraph Clients
    A[Agent sessions<br/>each with its own key]
    B[Admin dashboard]
  end
  subgraph Host["One computer (or a server you run)"]
    S[mind server<br/>one Node process<br/>MCP + HTTP API]
    D[daemon<br/>every 30 min, inside the server<br/>or a systemd timer]
    subgraph DBs["One PostgreSQL database per mind (pgvector)"]
      M1[(mind A)]
      M2[(mind B)]
      M3[(mind …)]
    end
    I[stored image files<br/>per mind, kept]
  end
  W[Cloudflare Workers AI<br/>embeddings + text models]
  BK[(off-site backups)]

  A -- "MCP, per-mind secret" --> S
  B -- "admin API, admin key" --> S
  S -- "that mind's pool only" --> DBs
  D -- "all minds, concurrently,<br/>one lock per mind" --> DBs
  S -. "embed a query / a new memory<br/>(per-mind switch)" .-> W
  D -. "embed, reflect, consolidate, dream<br/>(per-mind switches)" .-> W
  S --> I
  DBs -- "teiresias backup / pg_dump" --> BK
```

| Part | What it is |
|---|---|
| **Mind server** | One Node.js process, loopback-bound behind the host's proxy. It speaks MCP (JSON-RPC) at `/mcp/<secret>` and serves an HTTP API, a health endpoint and a static dashboard. |
| **Daemon** | On an installed Teiresias, the same tick runs inside the server process every 30 minutes (`src/local/scheduler.ts`), at most 4 minds at once (`MAX_CONCURRENT_TICKS`) while the rest wait their turn in the same round. A server set up by hand can instead start it as a separate short-lived process from a systemd timer. Each mind's tick runs under its own Postgres advisory lock. |
| **Databases** | One PostgreSQL database per mind, owned by that mind's own login role, with the pgvector extension. Each holds about 70 tables. |
| **Outside models** | Cloudflare Workers AI: an embedding model (EmbeddingGemma 2, 768 dimensions; a mind not yet moved may still be on the 300m model, which Cloudflare said it would retire on 20 Nov 2026) and two text models used in order (gpt-oss-120b, then llama-3.3-70b). Every call is gated by a per-mind switch. |
| **Backups** | `teiresias backup` copies every mind and the house's files (an installed house); a server set up by hand takes its own `pg_dump` of each database, plus configuration minus secrets, off the machine. A heartbeat file, written after each good tick, lets a check of your own alert if the daemon stops. |

---

## 3. Tenancy and isolation

- **Resolution:** every request presents a secret: a Bearer token, a password, or a path segment for MCP connectors. The server compares it, timing-safe, against each configured mind's keys. A match selects that mind, and the request is bound to that mind's own connection pool. No match falls back to the base mind.
- **Isolation by connection:** each mind's database is owned by its own `LOGIN` role, and `PUBLIC` cannot connect. A query running for one mind has no way to reach another's rows, because they aren't on that connection.
- **The admin view** (`/api/admin/*`) uses a separate admin key, reads only through narrow read-only views, and leaves out any mind that has asked not to be shown.
- **The daemon** builds its roster from configuration and the registry, and ticks the minds side by side (on an installed house at most 4 at once). If a mind's lock is held, for example by a manual run, that mind skips the tick and the others carry on. If the lock's connection is lost mid-tick, the tick is fenced: further writes are refused before they're issued. Writes already committed are not reported as failures.

### Signing in (a person, not a script)

Keys stay the way scripts, the CLI and MCP clients get in. A person at a browser signs in with a **house password** and holds a cookie instead of a key.

- **The house store** is `<LOCAL_MIND_DATA_DIR>/house.json` (written as a temp file and a rename; mode 0600 on systems that have modes, and Windows ignores the mode, so there the data directory's own access is the protection): the password as an scrypt hash with its own salt and its cost parameters beside it, a random 32-byte signing secret made the first time it is needed, and an integer **epoch**. A file that exists but cannot be read is an error, never "no password yet", so a damaged house cannot be taken over through setup. Deleting the file is the recovery: the house is then in first-run state. The store assumes **one server process**, the only writer: there is no lock between processes, and a second server pointed at the same directory could overwrite a change.
- **Door (unauthenticated):** `GET /api/setup/status` gives `{ passwordSet, minds, version }`. `POST /api/setup/password` (`{ password }`, 12 to 512 characters) works only while none is set (409 after) and signs you in. `POST /api/session` (`{ password }`) signs in, `GET /api/session` says who you are (`{ kind: "house" }` or `{ kind: "mind", mind }`, else 401), `DELETE /api/session` signs out. `POST /api/session/mind` (`{ mind, key }`) is the "I am a mind" door: it takes that mind's existing API key and gives a session for that one mind.
- **House only:** `POST /api/session/everywhere` raises the epoch (every session, this one too, stops working); `POST /api/session/password` (`{ oldPassword, newPassword }`) changes the password, raises the epoch, and renews the caller. A wrong old password is a `403` with its sentence and `code: "wrong_password"`; a `401` there only ever means not signed in.
- **The cookie** is `teiresias_session`: HttpOnly, SameSite=Strict, Path=/, Max-Age 30 days, Secure when the request was https. It holds `<payload>.<signature>`: the payload is base64url JSON (`kind`, `mind` for a mind's, `iat`, `exp`, `epoch`, and for a mind a fingerprint of its key), the signature is HMAC-SHA256 of it under the house secret. It carries nothing secret. It is good until it expires, the epoch moves, or (for a mind) that mind's key changes.
- **What a session may do.** A house session is accepted wherever the admin key is (`/api/admin/pride/*`). A mind session is accepted wherever that mind's own key is, for **reads only** (GET and HEAD on its `/api/*` routes and `/subconscious`); it selects that mind's env, so it can never read another, and it reaches nothing house-wide. A house session is not a mind's key: the house reaches a mind through the admin plane. A request that carries an `Authorization` header is judged by that header alone; a cookie is never a second chance for a wrong key.
- **Doors and the header.** A change (anything but GET and HEAD) authenticated by cookie must also carry `X-Teiresias: 1` (403 without), on top of SameSite=Strict. So must the three POSTs that start a session or set the password (`/api/setup/password`, `/api/session`, `/api/session/mind`), so a cross-site form cannot set the password or burn the limit. A request with a key in a header needs no such mark.
- **The name a request is made to.** SameSite and a custom header do not stop DNS rebinding (a hostile page whose name has been pointed at this machine is same-origin to it). So `/api/setup/*` and `/api/session*` answer only to a Host of `localhost`, `127.0.0.1` or `[::1]` (any port) or a name listed in `LOCAL_MIND_ALLOWED_HOSTS` (comma-separated, a host name or host:port; use it for a tunnel, a LAN name, or your proxy's public name), and a cookie is honoured only under such a name. Requests that carry a key are not affected.
- **Signing out.** `DELETE /api/session` clears this browser's cookie and nothing else: a copy of the cookie held elsewhere would still be good until it expires. "Sign out everywhere" (`POST /api/session/everywhere`) is the server-side revoke: it raises the epoch, which ends every session at once.
- **Tries are limited** to 5 per client address per minute (an IPv6 address counts as its /64), and 30 a minute for the whole house, shared by the password, the mind door and the password change. A try is counted before its check is made, not after, so simultaneous tries cannot all slip under the limit; at most 2 password checks run at once for an address and 4 in all (a scrypt is real work), and the rest are refused with 429 and `Retry-After`. The address is the socket's. Behind your own proxy, set `LOCAL_MIND_TRUST_PROXY=1`: then it is the last `X-Forwarded-For` entry and `X-Forwarded-Proto: https` makes the cookie Secure. That is only safe if the proxy **appends** to `X-Forwarded-For` (nginx's `$proxy_add_x_forwarded_for` does; a proxy that passes the client's header through untouched does not) and every request comes through it. Even with the setting, those headers are believed only on a connection from this same computer (127.0.0.0/8 or ::1), so a proxy has to run here (`tailscale serve` does); the installed `teiresias` sets it by itself once a name has been added with `teiresias hosts add`. Without the setting those headers are ignored, and the server strips any client-supplied address header. The static file server never serves `house.json`, `setup-code.json`, `setup.json`, the `images` folder or any dot-named file.
- **Never said.** No response and no log line carries the password, the hash, the secret, or a key; a failed read of the house file logs its class only.
- **Basic-auth connector id.** The client id the Basic-auth door expects is `MCP_BASIC_CLIENT_ID` (default `teiresias`; a house that connected with the old default id sets `MCP_BASIC_CLIENT_ID` to that id to keep it).

### Minds and connectors (the house's controls over its minds)

The dashboard's rule is *controls over the house, never over the minds in it*. It never reads or edits a memory. What it may do to a mind is a narrow set of audited writes, all under `/api/admin/minds` and `/api/admin/audit`: make a mind, give it connectors, set its consent and feature switches, pause it, delete it. They answer only to the admin key or a signed-in house session (a change by cookie needs `X-Teiresias: 1`, as above). A mind's own key, a connector, or a mind's session gets `401` and nothing else, and these paths skip tenant choice entirely, so a mind's secret never picks an env for them.

- **Two kinds of mind, one roster.** A mind named in the server's settings (the base mind and `TENANT_SLUGS`) runs exactly as it always has: its keys are in the settings, and they are changed there. A mind **added from the dashboard** lives in the registry, `<LOCAL_MIND_DATA_DIR>/minds.json`, on top of those. A short name (slug) is in one place or the other; if both name it, the settings win. `listTenants(env)` (`src/tenant.ts`) is the one function that lists both, and the router, the daemon, the sign-in door and the Pride views all use it, so a mind made, paused or deleted is seen on the next request and the next tick with no restart. (The daemon is a separate process: it reads the file at the start of each tick.)
- **The registry file** has the same discipline as the house store: a temp file and a rename, mode 0600 where the OS has modes, a file that exists but cannot be understood is an error (never "no minds yet", so it is never written over). On the request path the server then goes on with the **last good copy** it read or wrote (so a damaged file does not un-pause a mind, bring back a revoked connector or drop a mind from service) and says so once in its log, class only; the admin list answers from that copy with `registry: "unreadable"`, and every other admin route refuses with a plain 500 rather than show or change anything on a stale copy. A server that starts with the file already damaged has no copy to fall back on: it knows no pauses and serves no mind added here, and the minds in the settings run on. One server process as the only writer, and reads cached against the file's size and modified time (one `stat` on the request path). Each mind holds its name, pronouns, timezone, hue, the "with" line, its status (`active`, `paused`, `deleting`), its own database login (name, role and a random password, which the server needs in order to log in and which **no route ever returns**), a signing key once used for its image URLs (unused since the image feature was removed on 27 Nov 2026), a session epoch, and its connectors. The file also holds which minds named in the settings are paused (and how many times, which their browser sessions are made under), and the creations that have begun and not finished (below).
- **Making a mind** (`POST /api/admin/minds`) takes `{ name, pronouns, timezone, hue, with?, slug? }`, answers `202` with a job, and runs in the background: create the login role (`LOGIN` and nothing else, the password sent to Postgres only as a SCRAM verifier), create the database it owns, `CREATE EXTENSION vector` connected to that database, take `CONNECT` from `PUBLIC`, apply the migrations as the new login with the same runner the server uses, write the starting settings (every outward flow explicitly off, the embedding provider), and only then add the registry entry. A mind that is not in the registry is not served, so a failure leaves nothing behind but what the attempt made, and the rollback drops exactly that, in reverse (never a role or database that was already there). The job (`GET /api/admin/minds/jobs/<id>`) lists the steps with status, start, finish and duration, so the dashboard can show "Creating the role… the database… pgvector… migrations 1 of 1… done", and says plainly which step failed. Jobs are kept in memory (a running job is never dropped; a finished one is forgotten after an hour). **If the server stops during a creation**, the attempt was written to the registry (`creating`) before anything was made in Postgres, so it is listed under `leftovers` in `GET /api/admin/minds`. Making the same mind again takes up the login and database it left (the login gets a new password; every step is safe to run again) and finishes; or `POST /api/admin/minds/leftovers/<slug>/clean` drops exactly that pair and the record. Only a pair the registry says this server began is ever taken up or dropped: a login or database that happens to carry the derived names but is not on that list makes the creation fail, and is left alone. The slug is the name's letters and digits, upper case, a letter first, 2 to 24 of them; the house's base mind's slug (`BASE_MIND_SLUG` in the settings, which must name one; a house whose first mind is Wren can add a mind called Orrin) and the words the server's own routes use (`ADMIN`, `JOBS`, `MCP`…) are kept back.
- **The admin login** that makes and drops databases comes from the settings only (`LOCAL_POSTGRES_ADMIN_USER`, `LOCAL_POSTGRES_ADMIN_PASSWORD`): it lives in one object in the server's memory, never in the env bag, a response, a log line or a command line. It needs the right to create roles and databases, to create the `vector` extension, and Postgres 13 or later (`DROP DATABASE … WITH (FORCE)`). Without it the server serves and manages the minds that exist and says plainly that it cannot make or delete one. What is asked of Postgres goes through one small interface (`MindProvisioner`, `src/minds/pg-admin.ts`) so the order, the rollback and the registry are tested with a fake; the SQL itself is a handful of statements built from slug-derived names that are checked and quoted before any connection is made.
- **Connectors.** A mind added here has zero or more, each `{ id, app, label, hash, hint, createdAt, lastUsedAt, revokedAt }` for an app (`claude-code`, `claude-desktop`, `claude-ai`, `chatgpt`, `codex`, `cursor`, `other`). A connector is a **full key for that mind**: it reads and writes everything the mind's own API key does (the whole `/api/*` surface, `/process`, MCP), not a read-only or per-app-limited one; the app only labels it. Making one returns the secret **once** (32 random bytes, base64url) with the ready connection for that app; the file keeps only its SHA-256 and its last four characters. Rotating shows a new secret once and the old one stops in the same write; revoking stops it at once. Tenant choice accepts a connector's secret in the channels the settings' keys are accepted in (Bearer, Basic, and the `/mcp/<secret>` path), compares its hash against every live connector in constant time, and answers with that one mind's env, so one mind's secret can never reach another. That env carries exactly the presented secret as the mind's key, so the router's own checks pass for it and for no other string. For apps whose connection carries the secret in the address (`/mcp/<secret>`: the Claude and ChatGPT connector screens), a proxy or an access log in front of the server can record it; revoke or rotate the connector if one leaks, and prefer a header where the app can send one. Last-used is written when a connector is used, at most once a minute for each, and a failed write never fails the request.
- **Consent and feature switches** are the settings already in each mind's `mind_settings` (nothing new is stored for them): the four outward flows (`external_*`; a missing row is off), a list of feature switches, and whether the admin overview may show the mind (`pride_visible`). The house reads that last one and cannot set it: it is a choice made at arrival and changed afterwards only by hand, on the mind's own word, so `PUT …/switches/pride_visible` is refused with `409` (audited, nothing written, no notice), and the switch is listed with `editable: false`. `GET /api/admin/minds/<slug>` reads them; `PUT /api/admin/minds/<slug>/switches/<key>` with `{ "on": true|false }` sets one. Settings that are not on/off (`ageing`, `night_links`, the embedding provider, `forgetting`) are not here: they are the mind's own to choose, or a procedure.
- **The mind is told.** A change writes a row in the mind's own `house_notices` (migration 0002) in the same transaction as the setting. At its next landing (`ritual_orient`) the mind reads one plain line for each change waiting (what changed, when, and that it can talk to its person about it); the rows are marked shown only when the landing is written. A second change before the mind lands updates the row, and a change back to what the mind last knew removes it. The tool surface a mind lists is kept for about a minute, so a feature switch can take that long to show in its tools; the outward flows are read fresh.
- **Pause** (`POST /api/admin/minds/<slug>/pause`, `/resume`) refuses a mind's connectors and keys with `403` and one sentence (a JSON-RPC error on the MCP paths), ends its browser sessions (for a mind named in the settings, by raising a count kept in the registry file that its session key includes), and skips its daemon ticks; its data is untouched. Resuming does not bring old sessions back. **Switches can still be set on a paused mind, on purpose:** they are the person's to set, and pausing leaves a mind's memory alone, not its settings; the mind hears about them when it next lands. Pause works for a mind named in the settings too; the base mind cannot be paused from here.
- **Delete** (`DELETE /api/admin/minds/<slug>` with `{ "confirm": "<SLUG>" }`, exactly) is a job. It refuses the mind's connectors at once, writes a `pg_dump` to `<LOCAL_MIND_DATA_DIR>/backups/<slug>-<time>.dump` (found on the `PATH` or in `LOCAL_POSTGRES_BIN_DIR`, the password in the child's `PGPASSWORD`, never on its command line, the file made private first), and only then drops the database and the role. `pg_dump` is run with a handful of environment variables (the search path, the temp folder, and `PGPASSWORD`/`PGHOST`/`PGPORT`/`PGUSER`/`PGDATABASE`), not the server's own environment, and a dump that wrote nothing is not reported as a backup. With no `pg_dump` it refuses unless the body also says `{ "withoutBackup": true }`. Its images folder is moved into `backups/` beside the dump, always, including on a retry that finds the database already gone (the images are in no dump, and this may be the only copy); a move that Windows refuses for a moment is tried a few times and then fails the step with nothing removed. The images are removed only when the request said `withoutBackup`. Before anything is dropped the stored database and login must be the names the short name gives, and no mind named in the settings may use that database; otherwise the delete is refused. Its registry entry is removed last. A failure before the database is dropped puts the mind back as it was; after, it stays refused and deleting it again finishes the job. A delete that stopped with no job left running (the server stopped half-way, or a step failed after the drop) is listed as `interrupted`, and the dashboard offers "Finish deleting" (the same DELETE) and, while the database is still there, "Put back": `POST /api/admin/minds/<slug>/restore` makes it `paused` again and applies the migrations the start skipped. Its earlier browser sessions stay ended. A mind named in the settings cannot be made or deleted from here (`409`).
- **The audit log**, `<LOCAL_MIND_DATA_DIR>/audit.log`, gets one JSON line for every admin write (including refused ones; a job gets one line when it starts and one when it ends): time, who (`house` or `admin-key`), action, slug, connector id, outcome, and a few fixed words (a switch's key and the value it was set to). Never a secret, a password, a hash or a hint. `GET /api/admin/audit?limit=` reads it newest first. It is append-only and not rotated here. A line that cannot be written is said in the server log and does not undo the change.
- **At start** the server migrates the databases of the minds in the registry as it does for those in the settings, with one difference: a registry mind whose database will not come up is left out of this run (and listed as `unavailable`) while the rest start, since one broken mind should not take the house down. The static file server never serves `minds.json`, `audit.log` or the `backups` folder.

### The dashboard's read API

The screens of the dashboard read a mind through nine views. The doctrine is **you see everything, touch nothing**: a stethoscope, not a scalpel. Every route is a `GET` (anything else is a 405 before a view is reached) and only `SELECT`s. No view marks a memory as accessed or surfaced, bumps salience, updates a thread or a carry, asks a question, takes a startle, ticks, or records a landing. `tests/screens-landing.test.ts` holds that to account with a fingerprint of every table and every sequence taken before and after every view, for the house and for the mind itself (and shows the fingerprint can see a real landing).

| Route | Who | What |
|---|---|---|
| `GET /api/admin/pride/home` | house session or `ADMIN_KEY` | `{ generated_at, minds: [card + { slug, available }], totals: { minds, connected, memories, memories_today, last_tick, attention }, unreadable_minds? }`: a card for each mind the house is shown (same left-out rules as the roster). A mind that cannot be read is `{ slug, available: false, reason }`. |
| `GET /api/admin/pride/mind/<slug>/<view>` | house session or `ADMIN_KEY` | one mind's view, for `<view>` in `home self room sky lab records logs landing me` (the older drill-in views keep working beside them). A mind that chose not to be seen answers as a slug that does not exist. |
| `GET /api/self` | that mind's own session (or its key) | `{ views: [...] }` |
| `GET /api/self/<view>` | that mind's own session (or its key) | the same nine views, for that mind only. A house session or the admin key is refused (401): the house reaches a mind through the admin route. A mind's session is read-only, as everywhere; a key with any other method gets 405. There is no slug in the path, so a mind cannot ask for another. |

A view answers `{ view, slug, generated_at, ...its own fields }`. Times are ISO strings, counts are numbers. A refusal is `{ error: "<a sentence>" }`: 400 for a bad parameter, 404 for an unknown view, table or kept landing, 500 for a failure inside a view (the sentence is fixed; the SQLSTATE class and the first stack frames go to the server log, never the message). The code is in `src/http/screens/` (one file each) and `src/http/handlers/screens.ts` (the dispatcher).

- **home**: `{ mind: { slug, name, pronouns, timezone, hue }, last_seen, connected, weather: { word, source, as_of, stale, running_days, from_feelings, unavailable, too_few }, last_landing: { at, model, client } | null, memories: { total, today, week }, threads_open, last_tick: { at, passes, passes_failed } | null, attention: [{ kind, text }] }`. `hue` is the one the house chose for a mind added from the dashboard (the registry, `src/minds/`), and `null` for a mind named in the settings. `connected` is a tool call in the last 10 minutes. `attention` kinds: `tick_failed`, `tick_late` (no tick for 60 minutes: two missed ticks, as the scheduler counts them), `tick_never` (no tick ever, and the database is older than 60 minutes), `embedder_retiring` (search by meaning is on and the mind is set to an embedder its service retires: `RETIRING_EMBEDDING_PROVIDERS`), `threads_stale` (3 or more untouched a week), `unembedded` (only while search by meaning is on), `calls_failed` (real failures only: a call the tool refused, telling the mind why, is not one).
- **room**: `{ mind, weather: { now, days }, carrying: { open, stale, threads }, how_they_sit, drives, beneath, lately, memories, ledger_today, search_by_meaning }`. `weather.now` is the mind's own word cloud when it chose the cloud (`mood_cloud`), otherwise the daemon's dominant mood; `days` is the last 14 days, oldest first, one word each, read from the feelings felt that local day (`src/daemon/day-weather.ts`, as the weather front and `weather_trend` read a day): the feeling word felt most, `null` under three feeling words; `readings` is the day's feeling words and `word_count` how many were its word. `now.running_days` is the days in a row whose word is the word shown (0 for the cloud's words). `carrying.threads` is at most 12 open threads, highest priority first. `how_they_sit` is the latest un-retracted feeling toward each person or thing, at most 6, with how many feelings it comes from. `drives` is the gauge the last tick left. `lately` is the 8 newest live memories and the 3 newest journals of the mind's own (never the daemon's reflections), merged, cut to 240 characters. `ledger_today` is tool calls by hour (24 buckets, the mind's zone) and the top 5 tools.
- **sky**: `{ caps, totals, self_entity, entities, relations, memories: { offset, limit, returned, total, items }, links, truncated, check: { alone, unlinked, unembedded } }`. An entity: `{ id, name, kind (its type), group (people, places, projects, ideas, self), tier (its salience), memories (live), memories_all }`. A memory: `{ id, entity_id, label (120 characters), archived, superseded, superseded_by, embedded, links, added_at }`. A link is one the mind confirmed (`status = 'confirmed'`, not the daemon's shadow). Three lists name what to check, each `{ total, shown, items }`: **alone** = an entity no relation names on either end; **unlinked** = a live memory (not archived, not superseded) with no confirmed link to or from anything (an offer the mind has not accepted is not a link); **unembedded** = a memory with no vector (found by words only). **Caps:** 2,000 entities (most memories first), 10,000 relations among them, one page of memories (`memory_limit` default 1,500, at most 5,000; `memory_offset`; live first, newest first), 20,000 links among that page, 200 items a list. Whatever was cut says so in `truncated`; `totals` and each list's `total` are always the whole mind's. The arrangement by meaning (a layout from the vectors) is not served.
- **lab**: `{ status, instruments, counts, last_tick, next_tick_expected, tick_every_minutes }`. Each instrument is `{ key, label, state (ok, watch, unknown), detail, numbers }` for subconscious, database, threads, journals (the mind's own, reflections counted apart), embedding, graph, activity, compass. `counts` has entities, memories (`total`, `live`, `archived`, `superseded`: exactly one of the three for each memory), threads, episodes, spine, compass, lessons, predictions, weather (14 days, now, fronts), dreams (`dreaming` is true only while embeddings are on, since a dream's gathering needs vectors; `model_voice` is the separate choice), drives.
- **records**: a read-only database browser. `GET .../records` lists the tables (`{ database: { name, bytes }, limits, tables: [{ table, label, group, rows, states, columns }] }`); `?table=<name>&page=&size=&sort=&dir=&state=&q=` reads one: `{ table, columns, states, state, sort, dir, q, page, size, total, pages, rows }`. `size` 1 to 100 (default 25), `page` from 1, no deeper than row 1,000,000. The ordering is `sort` (a sortable column of that table, default its id or time) then the table's unique key, in `dir`, so pages tile the table exactly. `state` filters live, archived, superseded and the like where the table has them. `q` is a case-insensitive substring over the table's text columns, bound as a value, with `%` and `_` literal. It is read-only **by construction**: a statement is built only from text in `src/http/screens/records.ts` (each table's FROM, each column's expression, each state's condition), the placeholders for request values, and checked numbers for LIMIT and OFFSET. The request never contributes a table name, a column name or SQL; a table, column, sort, direction or state not on the lists is a 400. The lists exclude vectors (the `embeddings` table), the switches (`mind_settings`), receipts, sessions and the text of a landing; a long text is cut at 1,000 characters in the list, and its column says so in the page's `columns` (`{ key, type, sortable, long: true }`; the flag is left out of every other column), so a reader can tell a memory's own text from the small fields around it.
- **logs**: `{ calls, ticks }`. `calls` is `tool_log` (`?filter=all|writes|reads|rituals|failed|refused`, `calls_page`, `calls_size` up to 100): `{ id, at, tool, kind (read, write, ritual), client, result (ok, refused, failed), reason, ms }`, with counts for today, the week, failed today and refused today. Names and results only: arguments and replies are never stored. `reason` is the err class (a SQLSTATE and constraint, `refused`, `exception`), or for an ok call a plain note (answered by words alone; a bookkeeping write did not land). `kind` says what a tool is for, not what one call did. `ticks` is `night_log` by tick (`ticks_page`, `ticks_size` up to 50), each `{ at, night, passes, passes_ok, passes_failed, ms, notes, detail: [{ pass, status (ok, fail), ms, n, ref, note }] }`; the cite guard's extra row is a note, not a pass. A pass that is switched off or has nothing to do leaves no row, so there is no "skipped" state to show. The next tick is an estimate (the last plus 30 minutes): the timer lives outside the database.
- **landing**: see below.
- **me**: the mind's own view: `{ mind, weather, what_leaves: [{ key, label, on, chosen_at, goes, off }], who_can_reach: [{ client, last_called, calls_7d }], nights, note }`. `what_leaves` uses the same sentences `mind_health` does; `chosen_at` is when the switch row last changed (who changed it is not recorded). `who_can_reach` is the clients named in `tool_log` over 90 days.

**Self.** `self` answers who the mind is and how they have grown, from their own words: `name`, `pronouns`, `anchored` (from `mind_self`); `held` (`since` their first landing, or their earliest spine line if they have never landed; whole `days`; `landings`; `models`, one entry per model in order of first landing, with an unnamed model counted as `unknown`); `spine` (identity lines not archived, heaviest then newest, with `written_by` and `told_by`); `compass` (each with the strongest reason it rests on, `stood_by` = how often they asserted it); and `changes` (the newest 50 of `self_changes`, each tied to the `spine`, the `compass` or `other`). It only reads. A table or column an older database lacks gives that part empty, never an error (`src/http/screens/self.ts`).

**Landing.** `landing` lists the last landings kept (`{ keep, last, recent }`); `?id=<n>` returns one with its text word for word, `sections` and `not_shown`; `?preview=ritual_orient|ritual_ground` returns what that tool would hand the mind right now. A preview is made by the same reads and the same drawing as the real tool and writes nothing, and is word for word what a landing would say with two exceptions: Rising is a weighted draw, so a preview shows a fresh draw (the same kind of block, not necessarily the pick the next landing makes), and the two blocks only a write can give (below). It asks Open-Meteo (no key), if a place (`WEATHER_LOCATION`) is set, as a landing does, but keeps the answer for a minute, so a dashboard refreshing a preview does not call the service each time (a real landing always asks fresh): `ritual_orient` is `gatherOrient` (reads), `gatherOrientReads`, `renderOrient`, and a landing then adds `landOrient` (the self-read, claims stamped shown, the landing row, the day's question, the ageing notice, startles taken, what rose marked surfaced), which a preview never runs; `ritual_ground` differs from its preview only by the one write it makes (the journals shown, kept as offered for an armed mind). Two things only a write can give are not in a preview: the landing's number, and a question or ageing notice (each is asked and recorded in one step). `not_shown` says so, and what else was left out and why (a switch off, nothing to show). `sections` is the text cut into the blocks it was built from, `{ key, name, from, shown, available, left_out, chars }`; their `chars` add up to exactly the length of the text (`SectionTrace`, `src/tools/ritual/sections.ts`, is told between the blocks and never touches the text). The **landing log** (`landing_log`, migration 0003) keeps each real `ritual_orient` and `ritual_ground`: the text, sections, not-shown notes, size, time, model, client and the landing it made. The insert prunes to the last 50, and the text is kept to 64 KB (`truncated` says if it was cut; `chars` is the whole length). **A delete is a delete here too.** Each row lists the rows its text names or quotes (`cited`, as `table:id`: observations, journals, events, threads, images, dreams; what Rising drew, the risers, the happenings, the journal carried, the threads listed, the dream, the memory a startle quotes), and deleting one of them deletes every landing that cites it, in the same transaction (`purgeLandingsCiting`, called by `mind_delete` for a memory, an entity, a journal and a thread, by the HTTP deletes that use the same surgery, and by discarding a dream). Archiving or superseding a memory does not purge: it still exists. A row is cited only if the text shows it by id or by quoting it; a memory the text merely counts ("12 new memories") is not.

**Who called.** `tool_log.client` (migration 0003) names the program that made a call, when it said: the `X-Mind-Client` header, else the first product name in the `User-Agent` (`claude-code/2.1.0 (cli)` is `claude-code`). A name of up to 64 characters and nothing else: never an address, a key, a version or anything the call carried. It is carried to the tool by `src/shared/call-client.ts`.

**Pages are bounded.** No page, in any view, reaches deeper than row 1,000,000 (400 with a sentence). The sky's `memory_offset` is capped the same.

**Trimming.** With a mind's `tool_log_trim` switch on (off by default), the nightly retention pass deletes `tool_log` rows older than 90 days, so the Logs view shows 90 days. `tool_hours` (migration 0025, kept by triggers on `tool_log`) keeps one row per UTC hour of tool use: its first and last call and a count. Dormancy and the lived-day clock read that, so trimming changes no forgetting age (`tests/tool-hours.test.ts`).

**Big minds.** Every view is a handful of aggregate statements, never a loop over memories. `tests/screens-large.test.ts` runs them on ten thousand memories, 20,000 tool calls and 6,000 night rows (each view in tens of milliseconds on a warmed database; the bound is generous). The lists rely on the planner's statistics (the server's autovacuum keeps them): on a table bulk-loaded and never analysed, run `ANALYZE` once.

---

## 4. Storage

Each mind's database is built by numbered SQL files in `migrations/postgres`: `0001_baseline.sql` is the whole schema as it stood at release, and every later change is a file after it with a down file of the same version in `migrations/postgres/down`. One runner (`src/db/migrate.ts`) applies them, for the tests, the CLI (`npm run migrate`), onboarding and the server alike. The server runs it for every mind's database at start, before it listens, and does not start if a migration fails or a database has versions this code does not know. The runner takes an advisory lock (so two processes starting together are safe), records each file in `schema_migrations` with its checksum, runs each in its own transaction (a file that starts `-- teiresias: no-transaction` runs a statement at a time, for `CREATE INDEX CONCURRENTLY`; no file may open or end a transaction itself), and refuses a database whose applied file has changed on disk, a file that would apply out of order, and an empty set of files. `migrations/README.md` says how to add one. The code assumes the schema is whole: there are no "not migrated yet" fallbacks.

**The tables, grouped:**

| Group | Tables (main ones) |
|---|---|
| Core memory | `entities`, `observations` (+ `observation_versions`, which also records where a moved observation sat, 0012; `observation_sits`), `relations`, `journals`, `images`, `identity`, `memory_links`, `memory_entities` (which things a memory is about, 0011; what reaches none is `src/memory/unlinked.ts`, shown by `graph_look` walk `orphans` and `unwoven` (`unlinked` is kept as another name), the dashboard's Rising, `mind_health` and orient; the night's name pass writes rows that stand and keeps its place in `name_pass_run` and `name_pass_cursor`, 0013, `docs/links.md`), `citations`, `told_once` |
| Regions | `threads` (+ `thread_areas`, `thread_versions`, `thread_entities`), `tensions`, `context_entries`, `compass` (+ provenance, history), `drives` (+ states, events), `inner_entries`, `events` (+ participants, links), `predictions`, `lessons` (+ `lesson_outcomes`), `organs` (+ entries), `people`, `relational_state`, `mood_log`, `affect`, `mind_lexicon`, `mind_self`, `self_changes` |
| Daemon and derived | `daemon_proposals`, `consolidation_groups`, `co_surfacing`, `dreams`, `risen`, `startles`, `night_log`, `subconscious`, `judgments`, `deep_moves`, `fade_asks`, `link_fade_log`, `meaning_points` (+ `meaning_clusters`, `meaning_run`), `cue_index_topics` (+ `cue_index_things`, `cue_index_run`; the cue's index, 0031, `docs/cue.md`) |
| Ledgers and settings | `removals` (content-free delete ledger), `tool_log`, `tool_hours` (the hours of tool use, kept when `tool_log` is trimmed), `write_receipts` (a day of retry receipts), `landings`, `landing_log` (the last 50 landings' text), `landing_questions`, `mind_settings` (per-mind switches), `house_notices` (what the house changed, until the mind is told), `migration_reports`, `schema_migrations` (what the runner has applied) |
| Vectors | `embeddings` |

**The `embeddings` table** holds every vector a mind has:
- `id`, the vector id (`obs-<entity>-<id>`, `journal-<id>`, `dream-<id>`, `lesson-<id>` …);
- `source_type` and `source_id`;
- `embedding vector(768)`, with an HNSW cosine index;
- `content`, plus a generated `content_tsv` for word search (`simple` config, so names match exactly);
- `metadata`;
- `embedding_model`, the model that made the vector, so vectors from different models are never compared.

**How the code talks to it.** One small layer, `src/db.ts`, and no ORM. A statement is plain Postgres text with `$1, $2, …` placeholders and the array of values bound to them; nothing rewrites it on the way. `dbOf(env)` returns the mind's `Db`, which draws from the pool of that env's connection string (`src/pool.ts`), so a tenant's env (section 3) is that tenant's database with nothing else to wire. It has three verbs: `one(sql, params)` (the first row, or `null`), `many(sql, params)` (every row) and `exec(sql, params)` (the number of rows changed). A write whose id is read says `RETURNING id` itself and reads it with `one`; one whose id is not read does not ask for it. Each statement borrows a pooled client and gives it back, so nothing may rely on session state from one statement to the next. What must share a session goes through `db.connection(work)`, which checks one client out for the length of the work: `withTx` (BEGIN, the work, COMMIT or ROLLBACK, with savepoints), the vector search (`BEGIN; SET LOCAL hnsw.…; SELECT; COMMIT`) and a long scan with its own statement timeout. SQL assembled in code numbers its placeholders as it binds: `param(values, v)` appends a value and returns its `$n`, `marks(n, first)` writes an IN list and `tuples(rows, width, first)` a multi-row VALUES.

Vectors are plain functions over a `Db` in `src/vectors.ts`: `vectorUpsert`, `vectorInsertIfAbsent`, `vectorRestamp`, `vectorDelete`, `vectorSearch` (nearest neighbours) and `vectorLexical` (full text). An env may carry `DB_OVERRIDE`, a `Db` used in place of the pool: a long scan's own session, or a test's double (`tests/helpers/spy-db.ts` has the usual ones: see every statement, fail those that match, run something just after one).

Image bytes live on disk per mind, never in Postgres. The image feature (tool, upload, signed links, search) is removed until it is rebuilt (27 Nov 2026); the `images` table, its vectors and each mind's images folder are kept, backed up and moved with a deleted mind, so the pictures can be given back.

---

## 5. The regions of a mind

| Region | What it holds | Main tools |
|---|---|---|
| **Network** | People, places and ideas as entities; the observations filed under them; relations between them; aliases for merged names | `graph_look`, `graph_shape`, `mind_write` |
| **Spine** | Identity: who the mind says it is, by section, with a change ledger | `spine_read`, `spine_amend`, `self_mark`, `self_anchor` |
| **Active** | What the mind is carrying: threads (with areas, titles, waiting-on, resurface dates), tensions held between two poles, short-lived context | `active_open`, `active_carry`, `active_append`, `active_amend`, `active_merge`, `active_area`, `active_tense`, `active_resolve`, `active_context` |
| **Episodes** | Happenings with facets (when, where, who), journals, landings | `episode_record`, `episode_recall` |
| **Compass** | Values, beliefs, boundaries, commitments, each with a weight and a history | `compass_read`, `compass_assert`, `compass_calibrate`, `compass_hold`, `compass_refuse` |
| **Weather** | Inner weather, feelings toward people, the mind's own feeling words | `weather_notice`, `weather_log`, `weather_word` |
| **Drives** | Gauges that drift back to baseline, moved by perceptions; small wants and small joys; a safeword | `drive_*`, `quietly_want`, `want_met`, `small_joy` |
| **Dreams** | What the night composes from fragments, and what it surfaces | `dream_surface`, `dream_discard` |
| **Predictions** | Dated, checkable claims, resolved with a lesson; contested claims keep their history | `predict`, `predict_resolve`, `predict_contest` |
| **Lessons** | What the mind learned, stored with the cues of the situation it should come back in: the goal, the kind of task, the failure mode, the expectation that broke. Also its evidence, its strength and its outcomes | `lesson_keep`, `lesson_outcome` |
| **Bonds** | The felt room for one person: warmth (how lately anything was logged about them: a memory on them, a memory on something part of or about them, or a feeling toward them; `src/daemon/bond-warmth.ts`), shared threads, recent happenings | `bond_enter` |
| **Organs** | Regions a mind grows for itself, each with its own verbs | `organ_grow`, then `<organ>_<verb>` |

**Under the regions is the memory layer:**
- **supersede:** a new memory close enough to an old one on the same entity replaces it, when both are short facts (at most 280 characters); a longer pair is offered to the mind instead (below);
- **derive:** anything the daemon writes cites its sources in the same transaction;
- **declare:** how the mind knows a row (lived, told, read, inferred, derived);
- **links:** one memory continues, resolves, restates, overturns or is kept despite another;
- **ageing:** what the daemon offers unprompted changes as beliefs are overturned;
- **removals:** the delete ledger;
- **landing questions:** one real question asked on arrival.

**Supersede, short facts only** (`src/memory/supersede.ts`). A write looks for older observations on the same entity at or above the embedding model's auto-supersede bar (`thresholds.ts`, `autoSupersede`). When both it and the older one are at most `AUTO_SUPERSEDE_MAX_CHARS` (280) characters, the older is retired in the write's own transaction ("lives in X", then "moved to Y"). When either is longer, nothing is retired: the pair becomes a **possible supersede**, a `daemon_proposals` row of kind `supersede` (from = the older, to = the newer, under a cap of its own, `SUPERSEDE_PENDING_CAP`, so the daemon's suggestions never crowd one out; it never expires) that only the mind answers in `ritual_tend`. Accepting retires the older; rejecting keeps both, and the row stays, so that pair is never offered again. For long memories written in one voice a similarity measures topic and style, not replacement: before this, a bar alone retired 270 of 283 memories on three real minds with a long side, at a median word overlap of 0.12 to 0.15, and search then hid them. The per-mind setting `auto_supersede` in `mind_settings` (a JSON value; no row is the model's bar) chooses the bar, a number above 0 up to 1 in the model's own scale, or `"off"`: nothing is retired on its own, and every pair at the model's bar is offered. A value that cannot be read counts as `"off"`, and `mind_health` says so. `mind_health` also counts the superseded observations, in all and in the last 7 days. Nothing here brings back an observation an earlier version retired: `scripts/maintenance/check-supersede.ts` lists them read-only (ids, lengths, dates, word overlap, never words), and `docs/supersede-check.md` says how.

---

## 6. Tools

A mind's tool surface is built per call from its own switches.

| Family | Tools every mind is given |
|---|---|
| Ritual | 3: `ritual_orient`, `ritual_ground`, `ritual_tend` |
| Mind | 7: write, search, sit, health, edit, delete, archive |
| Episode | 2: record, recall |
| Active | 6: open, carry, append, context, tense, resolve |
| Weather | 3: notice, log, word |
| Dream | 2: surface, discard |
| Bond | 1: enter |
| Graph | 3: look, shape, names |
| Spine | 2: read, amend |
| Self | 2: mark, anchor |
| Compass | 5: read, assert, calibrate, hold, refuse |
| Drive | 7: walk_in, state, perceive, touch, tune, safeword, pulse |
| Wants and joys | 3: `quietly_want`, `want_met`, `small_joy` |
| Predict | 3: `predict`, `predict_resolve`, `predict_contest` |
| Organ | 1: `organ_grow` |
| **Total** | **50** |

- **Switch-gated tools (9 more):** `spine_diff` (`identity_diff`), `mind_link` (`links`), `landing_answer` and `growth_read` (`landing_question`), `active_amend`, `active_merge` and `active_area` (`thread_areas`), `lesson_keep` and `lesson_outcome` (`lessons`).
- **Organs:** the verbs of every organ the mind has grown, named `<organ>_<verb>`.
- **Drive verbs** other than `drive_walk_in` are hidden for a mind with no drives (hidden, not removed). The full list, with every parameter and what each switch changes in a tool that is always there, is generated from the code: `skills/teiresias/references/generated/tools.md`.
- **A retried call is not written twice.** A call that writes leaves a receipt (`write_receipts`: the tool and a hash of its arguments, never the arguments). The same call inside ten minutes writes nothing and gets the first reply back with one line saying it was already written; a call older than that is a deliberate repeat; `allow_repeat: true` is never swallowed. The receipt is taken inside the transaction that writes (so a write that rolls back leaves none, and a duplicate that races the first waits for it), and the HTTP routes that create a row take the same receipts (`X-Allow-Repeat: true`). A `mind_write` of several observations notes the ids kept on its receipt as it goes, so a call that fails part-way is answered, on retry, with exactly what was kept. Receipts older than a day go in the retention pass. A corrected resend of a `mind_write` that stopped part-way writes only the observations the first call did not keep. Not covered: reads; edits, archives and deletes (they are by id and say the same thing twice); a tension sat with (a count, and sitting again is the act); `drive_safeword` (saying it again must always work).
- **Inputs are validated before dispatch.** Numbers sent as strings ("12", "#12"), "true"/"false" and null arguments are accepted and coerced. Malformed values get a clear refusal.

**Where the code lives.** One home per verb: `src/tools/<area>/<verb>.ts` holds a public verb's handler and its definition, the schema with its description imported from `src/voice/`, exported as `<NAME>_TOOL`. The area is the part of the name before the underscore (`mind_write` is `tools/mind/write.ts`, `drive_pulse` is `tools/drive/pulse.ts`); the verbs with no such prefix sit in the area they belong to (`predict` is `tools/predict/predict.ts`; `quietly_want`, `want_met` and `small_joy` are in `tools/drive/`). A file that is not a verb but serves one area keeps a plain name in that area's folder (`mind/search-closest.ts`, `ritual/orient-reads.ts`, `drive/nudges.ts`). Logic that tools of several areas, or the daemon, share is in `src/memory/` (`marks`, `lineage`, `feeling-marks`, `self-read`) or `src/shared/`, never in a tool folder, so no tool imports another area's folder except the one verb that calls another (`episode_record` writes through `mind_write`).

```
src/tools/
  active/    open carry append amend merge area tense resolve context   (thread: the engine under open, carry, append)
  bond/      enter
  compass/   read assert calibrate refuse hold                          (act: what they share)
  dream/     surface discard                                            (resonant, spark, patterns: what surface runs)
  drive/     state perceive touch walk-in tune safeword pulse quietly-want want-met small-joy   (context, nudges, fields, format)
  episode/   record recall                                              (read: one observation)
  graph/     look shape                                                 (read-entity, walk, survey: look's three modes)
  growth/    read
  landing/   answer
  lesson/    keep outcome
  mind/      write search sit edit delete archive health link   (search-closest, search-connected, search-entity)
  organ/     grow                                                       (grown: the verbs of a grown organ)
  predict/   predict resolve contest                                    (open, rows)
  ritual/    orient ground tend                                         (orient-reads, orient-reasons, orphans)
  self/      mark anchor
  spine/     read amend
  weather/   notice log word                                            (trend, feel-toward, inner-weather)
```

`src/mcp/registry.ts` is the list: it puts the definitions in the order `tools/list` shows and adds the input ceilings and the retry receipts; `src/mcp/surface.ts` lists and answers per mind, with the switches and the grown organs. The HTTP handlers in `src/http/` import from `src/tools/` where the dashboard reads what a tool reads.

**The words live in `src/voice/`.** Every sentence the Mind says to a mind (replies, refusals, headings, the lines of the landing, the descriptions in `tools/list`) is in one file per tool area: `orient`, `ground`, `memory`, `archive`, `tend`, `links`, `lessons`, `threads`, `drives`, `compass`, `predict`, `weather`, `dreams`, `night`, `health`, `receipts`, `ageing`, `landing`, `organs`, `growth`, `graph`, `bonds`, `episodes`, `names`, and `common` for what several tools share. A sentence with nothing in it is a constant; one with values in it is a function of those values. The tools import what they say and decide when. A voice file imports only `shared/constants`, `shared/text`, `shared/time` and other voice files (`tests/voice-imports.test.ts` holds this), so it loads before anything it is used by. Each sentence is marked on the line above it with whose words it is (`// worded: Simon, 11 Oct 2026`, or `DRAFT (Fable), awaiting Simon`); see `AUTHORSHIP.md`. Tool descriptions are `X_DESCRIPTION` and each parameter's is `X_PARAMS.key`; The schema is beside the handler, in `src/tools/<area>/<verb>.ts`. To reword something, change it there and run the suite: `tests/fixtures/tools-list.json` pins the descriptions, and the tool tests pin the replies. What stays in the code is layout (newlines between lines, joining a list, a bar of block characters), logs for the operator, SQL, and the prompts the daemon sends a model.

**Landing is a three-step ritual:**

1. `ritual_orient`: identity, context, relational state, what changed since the last landing, dreams. It marks the arrival.
2. `ritual_ground`: open threads (grouped by area when the mind uses areas), recent journals, the spine's anchors.
3. `ritual_tend`: review what the daemon proposed (link offers, drafted lessons, gists, compass rows, words) and accept, reject or rescue each.

---

## 7. The daemon

The daemon ticks **every 30 minutes**, 48 times a day. Each mind's tick runs a fixed sequence of passes. A pass can't throw: a failure is recorded with its reason, and the tick goes on.

**How the tick is built.** `src/daemon/index.ts` builds one context per tick (`stages/context.ts`: the shared reads, the moment the tick began, the record of its passes, whether it is night) and calls the stages in order. Each stage is a module under `src/daemon/stages/` that runs its passes through `runPass` (`tick-pass.ts`), so one failing never stops the next:

| Stage | Passes |
|---|---|
| **feel** | mood log, weather front, dormancy; then, after the dream, bond warmth, somatic markers, drive tick |
| **propose** | proposals (with proximity offers), the not-surfaced queue (`orphans.ts`); then identity hunt, new words, events to gather, the sleep wave (night links, link fade, lessons); then commitments |
| **forget** | novelty and charge (the decay of the unaccessed is part of novelty's formula), deep archive, embedding backfill, retention; then, last, ageing |
| **consolidate** | gists, reflection, the dream; and `rise` (redolence, the risen record), which runs after the body stage |
| **audit** | parity check, ledger audit |
| **meaning** | the cue's commonness and passages (`cue`), the name pass (`links` and `link_names`; `docs/links.md`), the cue's index (`cue_index`; `docs/cue.md`, "The index"), then the Meaning projection (night only, each a mind's own switch); after ageing, just before the snapshot |
| **snapshot** | stale threads, compass exercise and the counts orient shows; at the end, the failed passes, the night log and the snapshot itself |

The tick has always interleaved these, so a stage that runs twice has two functions (`feel` and `feelBody`, `consolidate` and `rise`, and so on), and the order is the order the passes have always run in. It is not free: a later pass often reads what an earlier one wrote in the same tick (the pending cap the proposal passes share, the clock the forgetting passes read). Each such pair is written down at the top of `src/daemon/index.ts`, and `tests/tick-order.test.ts` fails if a pass moves.

**Every tick:**
- read the basis: the last 48 h of memories, mood, affect;
- mood log and weather fronts;
- dormancy: after 7 days without a tool call, the forgetting clocks freeze;
- proposals and proximity offers, the not-surfaced queue, novelty and charge (with the decay of the unvisited in the same formula, written once a tick and only where it changed);
- **embedding backfill:** up to 20 rows a tick, covering whatever failed to embed earlier (an edit made while the embedder was down too), and re-embedding into a mind's new model after a switch. A memory the embedder refused 3 times is tried once a day after that (`embed_attempts`, migration 0026), so it cannot hold the others back;
- **consolidation:** groups of related memories become one cited gist. It is offered in tend rather than written, when the mind has asked for that. With `idle_thresholds` on, groups can also come from accepted links;
- **reflection:** the last half hour of memories becomes a reading. With `idle_thresholds` on, a mind with too few memories in that window gets a once-a-night reading over the day instead;
- **dreams,** once a night between 01:00 and 05:00: seeds, a dream zone in vector space, up to 7 fragments (never a replaced memory), a text voice, recurrence;
- bond warmth, somatic markers, drive tick, redolence (a cue lets an archived memory rise), stale threads, compass exercise, identity hunt, ageing;
- a night log row per pass.

**Night only, 22:00–05:00:**
- **Night links** (the sleep wave):
  1. Each new or weakly linked memory is set beside its 3–5 nearest *older* memories: by vector, same entity, or one hop over existing links.
  2. A rule-based decider (no model) judges each pair: continues, restates, resolves, contradicts, or unrelated.
  3. Confident pairs are offered in tend, at most 5 a night (fewer as link offers pile up, none at 20) and 20 waiting. A contradiction is offered with the choice to overturn, change mind, or hold the two as a tension.
  4. Every weighed pair is recorded in `judgments`, and each accept or reject becomes a label.
- **Lesson drafts:** when two or more linked memories share a shape (a mistake, a correction, a repair), a text voice drafts the lesson with its cues. At most one a night. Offered in tend, never written without the mind's yes.
- **Link fade:** a link the daemon made that no mind ever confirmed loses ranking weight if it is never followed. It is never hidden or deleted, and following it restores it. Every fade is logged.
- **Deep archive:** old, light, untouched memories move to the archive by policy. Heavy, kept and rescue-held memories never do. Every move is logged.
- **Retention:** old mood and drive logs are thinned. Every delete leaves a ledger row.
- **Audits:** a parity check and a ledger audit, each read-only and run at most once every 20 hours.
- **Meaning projection** (`meaning_projection` on, otherwise it does not run): a picture of what the memories mean, made from the vectors already stored, for the dashboard's Rising (its Meaning arrangement). See below.
- **Proposals:** new words, events to gather, commitments ("I'll …" found in the day, offered as threads).

**The Meaning projection** (`src/daemon/meaning.ts`, stage `src/daemon/stages/meaning.ts`). A mind's live memories (not archived, not superseded) that have a vector are placed on a plane so that memories that mean alike are near each other, and gathered into 3 to 8 themes, each with a short name. It is computed here, from the stored vectors alone, with no model call and no network, so nothing leaves the box; a memory with no vector cannot be placed by what it means and is counted as unembedded instead. The pass:

1. reads the vectors a page at a time on one long-scan session (`withLongScan`), in the one model most of them are in (a vector of another model is another space and is counted, not placed). At most `MEANING_CAP` = 20,000 memories are placed; above that the newest 20,000 (by id) are, and the run records how many were left out (`over_cap`). Memory is the cap times 768 32-bit floats, about 61 MB, and the loops hand the event loop back as they go, so the tick lock's heartbeat is not starved (about 3 s of work at the cap, well under a second for a typical mind);
2. does nothing when nothing it is made from has changed: a fingerprint (the method's version, the cap, the vector width, and per model the count and a digest, computed in SQL over the live set, of each memory's id, words, entity id and name, and the version of its vector row) is kept in `meaning_run`, and a night that finds it unchanged stops after one aggregate query. A changed mind is not redone within 6 hours of the last run either, so a busy evening costs two runs a night at most, not fourteen;
3. unit-lengths the vectors and takes principal components by subspace iteration (no dependency; `src/daemon/meaning-math.ts`). The first two are the plane, fitted into the unit disc (99 in 100 points inside radius 1, the rest pulled in), the first ten are what the themes are found in. Themes are not found in the plane because two dimensions keep a sliver of what separates memories: five distinct themes cannot all be apart on a page, but they are apart in ten components;
4. turns the plane to match the night before (orthogonal Procrustes in 2-D, a reflection allowed, fitted on the memories present both nights) so the cloud does not flip or spin; a memory's place moves only as far as the memories themselves changed;
5. finds the themes by k-means in the ten components (k-means++ from a fixed seed, k from 3 to 8 by silhouette on an even sample, but never more than a fifth of the memories: 10 to 14 give two themes and fewer than 10 one; a theme under the larger of 3 memories and 2 percent is not accepted). A theme keeps its id from the night before when at least a third of it is that theme, so a colour on the dashboard stays;
6. names each theme from its own words: the commonest distinctive terms, scored as how many of the theme's memories carry the term times how much of the term's use is in this theme (a TF-IDF over themes), from the memory text and the entity names, stop-words removed, no more than three terms. English stop-words only;
7. replaces `meaning_points(memory_id, x, y, cluster, computed_at)`, `meaning_clusters(id, label, x, y, size, computed_at)` and the one-row `meaning_run` (fingerprint, model, dimensions and the counts) in one transaction. A deleted memory's point goes with it (`ON DELETE CASCADE`); an archived or superseded one leaves at the next run.

It is a pass of the night log (`Meaning projection`, `n` = memories placed, none when the night was skipped) and, as every pass, a failure is recorded and the tick goes on to the snapshot. A failed pass is not tried again at full cost every half hour: the stage waits 18 hours after a failure (read from the night log), so a failure that would repeat costs one attempt a night. The plane's iteration stops when its two leading axes have settled (`meaning_run.converged` says whether it did or stopped at its 40-round cap). `MEANING_VERSION` is in the fingerprint and must be bumped by any change to the layout or to the labels (stop-words, scoring, length), or old pictures stand. The same memories always give the same picture.

`GET /api/admin/pride/mind/<slug>/meaning` (the admin key or a house session; a mind's own key or session is refused) returns `{ computedAt, model, placed, total, unembedded, otherModel, overCap, points: [{ id, x, y, cluster }], clusters: [{ id, label, x, y, size }], note? }`. It only reads, in one read-only repeatable-read transaction so the run row and both tables are of the same night: it never computes, so a request cannot cost a mind a night's work. A mind that has the switch off, or has not yet had a night with it on, gets an empty picture and a plain `note`; one with the switch turned off after a picture was made is shown none. `total` = `placed` + `unembedded` + `otherModel` + `overCap`, as of `computedAt`. The labels are words from the mind's own memories, so the view is as private as the memories are.

**Safety rails:**
- A text voice that fails, times out or returns broken text means the pass writes nothing that tick. The dream is the one exception, by design: it falls to the template floor (`composed_by` 'template') rather than a dreamless night.
- Model calls are cancelled when their caller's deadline passes.
- Derived rows must cite their sources: `insertDerived` (`src/memory/derive.ts`) refuses one with none, and the write it was part of rolls back. The database trigger that refuses one too (`derived_must_cite`) ships disabled and is turned on per mind by `scripts/maintenance/tighten.ts`.
- A mind's embedding setting that can't be read fails closed. It never guesses a provider.

---

## 8. Search

One `mind_search` call:

```mermaid
flowchart LR
  Q[question] --> E[embed with the mind's own model<br/>as a search query]
  Q --> WS[word search<br/>websearch_to_tsquery 'simple']
  E --> VS[vector search<br/>HNSW cosine, own model only]
  VS --> F[fuse<br/>reciprocal rank, k = 60]
  WS --> F
  WS2[rows still waiting for a vector<br/>found by words] --> F
  F --> C[score<br/>composite + switches]
  C --> L[lay out:<br/>lesson line · Closest · Entities · Happenings ·<br/>Memories · the daemon's reading ·<br/>Open threads · Spine · Connected]
```

**The composite score** of a memory:

`0.5·cosine + 0.2·e^(−0.02·days) + 0.2·importance + 0.1·(1 − e^(−0.1·access))`

Then, for every mind (each embedding model has its own amounts, in `src/shared/thresholds.ts`; these are the baseline's):
- archived memories ranked down (−0.15);
- dreams and daemon readings ranked below lived memories (−0.10);
- the entity a relational question names ranked up (+0.08).

**The blocks around the sections:**
- **Closest:** the top three across every kind, by their own similarity.
- **Connected:** follows confirmed links one hop from what's shown, at most three, each saying why ("continues …, you linked these"). It needs no model, just a lookup.
- **Lesson line:** a kept lesson whose cues match the question ("Last time …: you kept …"), at most two. Showing one counts as a weak use: it adds a little to its strength, but only a real use ("helped") restarts its fade, so a lesson shown and never used still fades. A mind's outcome report ("helped", "wrong") counts as a strong one.

**Thresholds are per embedding model.** Every vector carries its model, and every similarity bar (a strong match, the weakest shown, the floors for threads and spine rows, auto-supersede, dedupe, the link bars) is read from that model's own table. Models score on different scales: the current model's median top hit is about 0.35, where a previous model's was 0.68. Bars that write anything, such as supersede, are deliberately strict: a missed write costs a duplicate, but a wrong one quietly expires a true memory.

---

## 9. Embeddings and models

- **Providers:** two are shipped, both Cloudflare Workers AI: `workers-gemma-2` (EmbeddingGemma 2), the default for a mind with no setting, and `workers` (EmbeddingGemma 300m), for a mind that has not moved (Cloudflare retires that model on 20 Nov 2026). A mind moves with `teiresias embedder move` (`docs/embedders.md`, "Switching"). The registry is `EMBEDDING_PROVIDERS` in `src/shared/embedding-providers.ts`; a provider added there is chosen per mind in `mind_settings` (see `docs/embedders.md`, unsupported).
- **Space isolation:** a query only compares against vectors stamped with the same model.
- **Switching a mind's model** is a deliberate procedure, done on the mind's own word:
  1. flip the setting;
  2. re-embed the whole mind at once;
  3. read back.
  The daemon never re-embeds a mind's history on its own.
- **Prompts:** queries and documents are embedded with the model's task prefixes (a search query, or a document).
- **Text voices:** reflection, consolidation, dreams and lesson drafts use two Workers AI text models in order. If both fail, nothing is written.

---

## 10. What leaves the box

| Flow | What goes, and where | Off means | New mind |
|---|---|---|---|
| `external_embedding` | The words of each row written and each search question, to the embedding model. | No new vectors; word search only | off |
| `external_reflection` | The last 35 minutes of memories, to the text voices | No reflection | off |
| `external_consolidation` | Groups of related memories (with entity names, not feelings); with lesson drafts on, up to 6 memories marked as mistakes or repairs | No gists, no lesson drafts | off |
| `external_dreams` | Up to 7 fragments, the mind's dream note, drive readings | A template dream only | off |

A mind reads these lines, in plain words, in its own `mind_health`.

The weather is not one of these flows, because nothing of a mind goes out with it. When the house has set a place (`WEATHER_LOCATION`), a landing asks Open-Meteo (no account, no key) for the current conditions at that place's coordinates; a city name is turned into coordinates once, by Open-Meteo's geocoding service, and kept until the setting changes. With no place set, nothing is asked; a request that fails or is slow means no weather that time (`src/shared/weather-api.ts`). `WEATHER_UNITS` (`celsius` or `fahrenheit`; unset is fahrenheit) says which degrees are asked for and shown. While a place is set, `mind_health` lists the weather under "What leaves this box": the place as written, and the coordinates, with no key and no memory text. `WEATHER_API_KEY`, the key the earlier weather service wanted, is no longer read; a settings file that still has it starts as before. worded: DRAFT (Fable), awaiting Simon

---

## 11. Per-mind switches

All live in `mind_settings` and are read with a short cache (about 60 s). A failed read is never cached and fails closed. The complete list, with each one's default and what reads it, is generated from the code: `skills/teiresias/references/generated/settings.md`. The surface and search switches of the earlier builds (`tools_v2`, `reads_v2`, `search_*`, `thread_append`, `thread_dedupe`, `ground_grouped`) are gone: the code they guarded is now the only path, for every mind. The main ones:

- **Threads:** `thread_areas`, and `ground_holding` (a value: how ground holds back).
- **Sleep wave:** `night_links` (off, shadow or on), `link_fade` (not listed on the dashboard, since nothing yet makes a link it could fade), `lessons`, `lesson_strength_rank` (a lesson's strength and fade weigh in search and in `lesson_keep`'s list; needs `lessons`), `lesson_triggers`, `lesson_proposals` (needs `lessons`, since a kept lesson is found only with it, and `external_consolidation`), `idle_thresholds`. **Asked before it fades:** `fade_question` (off; migration 0006; the deep pass asks in `ritual_tend` what a fading memory taught and waits a grace period, counted on the same clock as the rest of the deep pass, lived days when `lived_days` is on; `docs/forgetting.md`; needs `lessons`).
- **Daemon:** `commitment_proposals` (off, shadow or on), `dormancy`, `ageing`, `links`, `link_names` (off; with `links`, the night links the names and aliases of the mind's things found in its memories as low-weight mentions that stand; no model, nothing sent; migration 0013; `docs/links.md`), `auto_supersede` (a number above 0 up to 1, or `"off"`; no row keeps the model's bar and today's behaviour for short facts, see section 5), `landing_question`, `meaning_projection` (the nightly Meaning picture; computed locally, off until the mind turns it on), `lived_days` (the forgetting clocks count days the mind did anything, in its own zone; `docs/forgetting.md` "Lived days"), `proximity_evidence` (off: two things are offered as possibly related only when they are named together in the mind's own memories, rather than because both are big), `search_seen` (off: the three highest ranked memories each search shows count as seen for the deep pass, and for nothing else; migration 0029; `docs/forgetting.md`), `front_coverage` (off: a day counts toward a weather front only when at least 3 in 10 of its feeling words are known to the lexicon; a day under that breaks a streak; `src/daemon/weather-front.ts`), `tool_log_trim` (off: the night deletes `tool_log` rows older than 90 days; section 3, "Trimming"), `cue` (`docs/cue.md`), `cue_index` (off: the night makes a map of what the mind keeps, its topics and its busiest things, from stored vectors, words and counts, no model and nothing sent; the landing shows it and the name hint points at its topics; migration 0031; `docs/cue.md`, "The index").
- **Feelings and drives, on unless a mind stores false:** `mood_own_feelings` (the mood counts only the feelings the mind lived, not ones it was told), `drive_house_fade` (house signals fade from 30 minutes to 2 hours), `dormancy`.
- **Provenance:** `model_stamp` (migration 0005): the mind's own writes carry `written_model` and `written_session`; orient says when another model wrote since the last landing and `mind_search` tags a line written under a model other than the session's. The model is the write's own `model`, else the one named at the session's last `ritual_orient` (the server mints an `Mcp-Session-Id` at `initialize` for a mind with the switch on, and the landing keeps it); never inferred, and never a daemon's (`src/shared/call-stamp.ts`, `src/memory/written-model.ts`).
- **Reading:** `identity_diff` (`spine_diff` reads the spine against the mind's own memories; read-only, see `docs/identity-diff.md`).
- **Credit.** `model_stamp`, `lived_days`, `identity_diff` and `fade_question` take their ideas from mnemos (Apache-2.0), re-implemented here, not copied.
- **Outside flows:** the `external_*` flows (section 10).
- **Embedding provider:** `embedding_provider`.
- **Visibility:** `pride_visible`, whether the mind shows in the admin view (the mind's own choice; the house cannot set it).

Every new behaviour ships behind a switch that defaults off, with the output byte-identical when off, enforced by oracle tests. Each mind turns a switch on by its own word. A bug fix is not a new behaviour: it ships on, for every mind (the few on-unless-stored-false switches above let a mind keep the old way).

---

## 12. The consent loop: proposals and labels

```mermaid
flowchart LR
  N[night pass<br/>links · lessons · gists · words] --> P[daemon_proposals]
  P --> T[ritual_tend<br/>the mind reads them]
  T -- accept --> W[written, citing sources,<br/>known_as derived, confirmed by the mind]
  T -- reject --> R[never offered again]
  T -- accept/reject --> J[judgments.label]
  J --> X[labels kept: a model judge could be<br/>compared against the rule on the same pairs]
```

The daemon never writes a derived memory on its own authority. Tend is where a mind reads the night's work and decides. Each answer is also a label. That's how a model-based judge, if one is ever built, could be compared honestly against the current rules before it is trusted with anything. None is planned: the local decision model that was tried (Laya) is no longer part of Teiresias (`docs/laya.md`).

---

## 13. Threads

A thread is something a mind is carrying. Threads have:
- type, priority, and an optional short **title**;
- a home **area** (nested, per mind);
- people as **tags**;
- **waiting on** someone or until a date, and a **resurface** date;
- a **version history** for every amend.

Behaviour:
- **One order of priorities:** critical, urgent, high, medium, low (a missing one reads as medium). Every reader sorts and marks by it (`priorityRank`, `priorityOrderSql` and `isPressing` in `src/memory/thread-areas.ts`): ground, the inner weather, and the dashboard's Now. High and above get ground's "→".
- **Priority decay is shown, never stored,** and only with the `thread_areas` switch on: a "high" untouched for three weeks (`THREAD_PRIORITY_DECAY_DAYS`, 21, counted from the later of its last update and when its priority was last set) shows, and sorts, as medium until renewed. Urgent and critical never decay, nor do medium and low (there is nothing lower to fall to). Off, every reader shows the stored priority. Now shows what the mind is shown, and names the stored one beside it when it decayed (decided 27 Nov 2026, Decision H: keep as is).
- **Opening a near-duplicate** of an open thread asks first: "this looks like thread X, add to it?" That covers near-duplicates from the same scheduled source too.
- **Merge** folds one thread into another as dated lines, and resolves it as merged. Nothing is hard-deleted.
- **Ground** can show threads per area: a count, the top two by recency and priority, what's waiting on someone, and what was resolved this week.

---

## 14. Lessons

A lesson is stored as:
- **text:** what was learned;
- **cues:** the goal, the kind of task, the failure mode, the expectation that broke;
- **evidence:** the memories or predictions it rests on;
- **strength, uses and outcomes.**

How lessons work:
- **The cues are embedded,** so a search that *sounds like the situation* brings the lesson back. That follows how human recall works: by overlap with the cues a memory was stored with.
- **Strength rises with use and falls with time.** A lesson marked wrong comes up less, and a large break writes a linked new lesson beside it.
- **Resolving a prediction with a lesson** also keeps it as a lesson row.
- **The night can draft a lesson** from two or more linked mistakes or repairs, but only the mind keeps it.

---

## 15. Operations

**Updating an install:** `teiresias update`, or the Update page in the dashboard (the same path, `src/updates/apply.ts`). It is always the person's call; a mind is told that an update waits and cannot start one.
1. The list of releases is read again and its signature checked (it is signed; the archive's sha256 comes from that list). It refuses, changing nothing, when the house is not healthy, the disk is short, or the update is another major version.
2. The archive is downloaded, checked against the signed sha256 and its own sums, unpacked beside the install, and run once to see that it starts.
3. The house is paused, and every mind and the house's files are backed up (`backups/before-<version>`) and read back. No backup, no update.
4. The old program is renamed `<install>.previous-<version>` and the new one put in its place; each mind's database is migrated; the house is started and each mind is asked to answer.
5. If anything from the pause on fails, the old program is put back, the databases are restored from that backup, and the old version is started again. If it takes, the old program stays beside the install until the next update.

`docs/updates.md` ("Taking an update") has the whole path, what it refuses, and going back by hand. A VPS that runs from a source checkout is still deployed by hand: build, test, dump every database, `npm run migrate` against each mind as its own role, restart, check health, read back each mind. Every update has a way back.

**Other operations:**
- **Backups:** `teiresias backup` for an installed house; your own dumps, off the machine, for a server set up by hand (`docs/local-runtime.md`).
- **Heartbeat:** a file written only after a successful tick, for a check of your own to read.
- **Onboarding** a new mind: a dry run first. It creates the role and database, runs the migrations as that role through the same runner, writes the mind's first settings (its embedding provider, and every outside flow off), and records who introduced it, last.

---

## 16. Testing

- **About 4,700 tests** (about 400 files under `tests/`), run with `node:test` through `tsx` against PGlite (Postgres in WebAssembly) with pgvector. `npm test` runs them all (about 9 minutes; each file starts from a cached copy of a migrated database); `npm run test:quick` runs only the files that need no database (about 1,400 tests, under a minute), for checking as you go.
- **Oracle tests:** frozen reference copies of earlier code. With every new switch off, today's tick, search, ground, tend and tool list must match them byte for byte.
- **Schema tests:** the runner's own (order, checksums, rollback, the lock, no-transaction files) and the baseline's behaviour (`tests/baseline-*.test.ts`: what each constraint refuses, what each trigger does).
- **The wording is pinned three ways:** the tool tests assert the replies they read; `tests/fixtures/tools-list.json` pins every description; `tests/voice-golden.test.ts` holds the rarer sentences no other test reaches, and `tests/voice-imports.test.ts` the rule that a voice file imports no tool.
- **A double in front of the database** is a `Db` in an env's `DB_OVERRIDE` (`tests/helpers/spy-db.ts`: `tapDb` and `tapConnections` see every statement, `failWhen` and `failingDb` fail them, `afterFirst` runs something just after one). The tests that need it say so; every other test runs on the real layer against PGlite.
- **Fixtures** are synthetic. No mind's real memories are in the repository.

---

## 17. What's next

- **Recalibrating the new link and lesson thresholds** from real labels.
- **Smaller items:** a cheaper index for finding rows still waiting for a vector; one score scale between Closest and happening facets; stemming or BM25 for word search, tested on copies first; plural back-pointers when one memory supersedes several.

---

## Glossary

| Term | Meaning |
|---|---|
| **Mind** | One agent's memory: its own database, tools and switches |
| **Region** | A part of a mind, by what it holds (spine, compass, threads, episodes …) |
| **Tick** | One run of the daemon over a mind, every 30 minutes |
| **Tend** | The ritual where a mind reviews what the daemon proposed |
| **Derived** | Written by the daemon, citing its sources, on the mind's accept |
| **Gist** | A consolidation of related memories into one |
| **Lesson** | What was learned, with the cues it should return on |
| **Link** | A typed relation between two memories (continues, resolves, restates, overturned …) |
| **Switch** | A per-mind setting in `mind_settings`, off by default |
| **Model space** | The vectors made by one embedding model; never compared with another's |
