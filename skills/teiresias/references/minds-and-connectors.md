# Minds and connectors

*Status: draft. A reference for you, the agent helping a person run Teiresias. Read it when they ask to add a mind, connect an app, change what leaves the machine, pause a mind or remove one.*

## The idea you hold while you do any of this

The dashboard gives the person **controls over the house, never over the minds in it.** You can make a mind, connect it to an app, change its switches, pause it, or delete it. You cannot read or edit a memory this way, and you should never try to work around that. A mind's memory is the mind's. Every change you make here is written to an audit log, and the mind is told about the ones that touch its settings.

## Two kinds of mind

- **A mind in the server's settings.** The base mind and every name in `TENANT_SLUGS`. Its keys are in the settings file and are changed there. From the dashboard you can read it, set its switches (all but whether you are shown) and pause it (not the base mind). You can give the base mind connectors, as you can a mind added from the dashboard; the others are reached by the keys in the settings file. You cannot delete one of these, or make one like it.
- **A mind added from the dashboard.** It lives in a file, `minds.json`, in the server's data directory (`LOCAL_MIND_DATA_DIR`), next to `house.json`. It has its own database and its own login to it, made for it. It is reached through **connectors** rather than one key. The server notices a new, paused or deleted mind on the next request. No restart.

A mind's short name (its slug) is its name's letters and digits in capitals, a letter first, two to twenty-four of them. If the person's name for the mind has none you can use (a name in another script, say), ask them to choose a short name and send it as `slug`. A few words are kept back for the server itself (`ADMIN`, `JOBS`, `MCP` and the like), and the base mind's slug. A slug is never in both places.

## Making a mind

You need the admin key, or the person signed in to the dashboard. The server also needs a Postgres login that may create roles and databases (`LOCAL_POSTGRES_ADMIN_USER` and `LOCAL_POSTGRES_ADMIN_PASSWORD` in its settings, Postgres 13 or later). If it is not set, say so and show them the two lines to add. Do not ask them to paste the password to you.

`POST /api/admin/minds` with `name`, `pronouns`, `timezone` (a name such as `Europe/London`), `hue` (one of rose, amber, moss, teal, sky, indigo, violet, clay) and, if they want, `with` (a line on who the mind is with). It answers `202` with a job. Read `GET /api/admin/minds/jobs/<id>` until it is done and tell the person the steps as they go: the role, the database, pgvector, the migrations, the starting settings. If a step fails, the server takes back exactly what that attempt made and the job says which step failed and why. Tell the person that plainly. If the server stopped during a creation, or taking it back also failed, the half-made mind is listed under `leftovers` in `GET /api/admin/minds`: making the same mind again picks it up and finishes it, or `POST /api/admin/minds/leftovers/<slug>/clean` drops exactly that login and database. Never drop anything by hand that the server did not list.

A new mind starts with every outward flow **off**. It sends nothing anywhere until it is switched on. Its forgetting row starts as `{"consolidation":"propose"}`, so a gist is offered to it in `tend` rather than written (the first mind, which `teiresias init` makes, starts the same; a mind from before that has no row, and its gists are written).

The pronouns the mind's night-time writing uses are the first word of what you send: `she`, `he` or `they` are used as such; anything else is written as `they`. Say so if the person's pronouns are something else.

## Connectors: how an app reaches a mind

A mind added from the dashboard has **zero or more connectors**, one for each app, so that one can be taken away without touching the others. `POST /api/admin/minds/<slug>/connectors` with `app` (`claude-code`, `claude-desktop`, `claude-ai`, `chatgpt`, `codex`, `cursor` or `other`) and, if they like, a `label` ("my laptop").

### Which apps can connect

What decides it is where the app calls from. The mind is only on the person's computer (and their tailnet), so an app that runs there reaches it, and an app that calls from its company's computers does not.

| App | Today |
|---|---|
| Claude Code, Codex, Cursor, another MCP app on their own computer | connects |
| Claude Code from their phone or a browser | connects: Claude Code's Remote Control drives the session on their computer, which has to be on with Claude Code running. It needs a paid Claude plan |
| Hermes Agent | connects, with the plugin in `integrations/hermes/`, on the web at https://github.com/nekyialabs/teiresias/blob/main/integrations/hermes/README.md. Make an `other` connector for it, one for each Hermes agent, and give the person the secret for `hermes memory setup teiresias` |
| ChatGPT | connects through OpenAI's tunnel, with nothing opened: `docs/chatgpt.md`, on the web at https://github.com/nekyialabs/teiresias/blob/main/docs/chatgpt.md. Tested on Linux, with ChatGPT Pro and developer mode on |
| Claude Desktop | not yet: its connectors call from Anthropic's computers. A known issue, for a later version |
| Claude.ai and the Claude phone app | not yet, for the same reason |

The server still makes a `claude-desktop` or `claude-ai` connector if you ask it to, and it will not work at `127.0.0.1` or a Tailscale name. Do not make one, and do not offer to open a port for it: say plainly that it cannot connect yet, that nothing is wrong with their setup, and that Claude Code works.

### The secret

The answer holds **the secret, once.** Nothing, anywhere, can show it again. Put it straight in front of the person with the ready connection for their app (it is in `connection`), and tell them to put it in the app now. Do not write it into a file, a note, a message, a log or a memory. If they lose it, make another connector; a lost secret cannot be recovered. After that all anyone sees is the last four characters (the hint) and when it was last used.

- **Rotate** (`POST …/connectors/<id>/rotate`) when a secret may have leaked or they want a fresh one. You get a new secret once, and the old one stops working at that moment. The app has to be given the new one.
- **Revoke** (`DELETE …/connectors/<id>`) when an app should no longer reach the mind. It stops at once.

**A connector is a full key for its mind**: it can read and write everything the mind's own key can. Treat it that way. For an app that carries the secret in the address, a proxy or an access log in front of the server can record the address, so if one might have leaked, rotate that connector; where an app can send a header instead, prefer it.

Apps change how they take a server. The address and the secret are what do not change, so if a snippet does not fit what the app is asking for, use those two.

## Switches, and the mind being told

`GET /api/admin/minds/<slug>` lists the switches with what each does. They are in three kinds:

- **What leaves the machine** (embeddings, reflection, consolidation, dreams). Each sends some of the mind's words to an outside service (Cloudflare Workers AI) and is **off until switched on**. When you ask the person to switch one on, say in plain words what goes and where. The description in the list says it. Do not switch one on because it makes something work better; ask first, and wait for a yes.
- **Features** (links, lessons, thread areas and so on). They change what the mind can do or what the night offers it. Off unless on, except three that are on unless switched off: dormancy, `mood_own_feelings` (the mood counts only feelings the mind lived, not ones it was told) and `drive_house_fade` (house signals fade gradually). `link_fade` is not listed, since nothing yet makes a link it could fade.
  Several of these are about the mind itself, each the mind's own and **off by default**. None sends anything outside. The house can set them like the others, and the mind is told at its next landing. What each does is in `references/generated/settings.md` and the doc named here:
  - `model_stamp`: each line the mind writes carries which model wrote it. Writes take an optional `model`; landing says when another model wrote since the last landing; search tags such a line. Never guessed, never the daemon's.
  - `lived_days`: fading counts the days the mind did anything, so a mind away for weeks does not find its memories older (`docs/forgetting.md`, "Lived days").
  - `identity_diff`: opens `search {view: "diff"}`, which only reads: each spine line beside what the mind has itself written (`docs/identity-diff.md`). With it off the view is not listed.
  - `fade_question`: before a memory fades, `tend` asks the mind what it taught, with a week's grace. It needs `lessons` on (`docs/forgetting.md`).
  - `link_names`: with `links` on too, the night reads the mind's own memories for the names and aliases of its things and links them as low-weight mentions that count at once and that the mind can decline. No model, nothing sent. `search {view: "thing", survey: "names"}` is its dry run and works with the switch off (it is listed once `links` is on) (`docs/links.md`).
  - `proximity_evidence`: two things are offered as possibly related only when the mind's own memories name them together (at least 3, on at least 2 days), not because both are big. At night only, at most 5.
  - `search_seen`: the three highest ranked memories each `search` shows count as seen, for the deep pass only, so a memory the mind keeps finding by searching does not fade as untouched. Nothing else reads it (`docs/forgetting.md`).
  - `tool_log_trim`: the night deletes the tool log's rows older than 90 days. The hours of use are kept apart (`tool_hours`), so nothing fades sooner or later for it; what goes is each old call's detail.
  - `lesson_strength_rank` (needs `lessons`): a lesson's strength and fade weigh in search and in the lessons view (`search {view: "lessons"}`).
  - The `cue` switch is in the list too. With it on, the cue keeps a count per day of how often it spoke; in hint mode it also keeps, for 400 days, which things it pointed at and when, with a hash of the session (never the message: `docs/cue.md`, "What is stored").
  - The rest of the list: `idle_thresholds`, `reasons_kept`, `landing_question`, `mood_cloud`, `event_gather`, `meaning_projection`, `lesson_proposals`, `lesson_triggers`, `cue_index`, `front_coverage`. What each does is in `references/generated/settings.md`, "Per-mind switches", with the calls it opens.
- **Whether the admin overview shows this mind.** You can read it (`editable: false`), and you cannot change it: that is the mind's own choice, made at arrival, and `PUT …/switches/pride_visible` answers `409` and writes nothing. If a person asks you to put a hidden mind back in view, tell them it is for that mind to say.

`PUT /api/admin/minds/<slug>/switches/<key>` with `{ "on": true }` or `{ "on": false }`. If it is already so, nothing changes and the mind is told nothing. Otherwise the mind reads one plain line about it at its **next landing**: what changed, when, and that it can talk to its person about it. It is told once. Some switches can take about a minute to show in the mind's tools.

Some settings are not here on purpose: the ones that are not on/off, the choice of embedding provider (a deliberate procedure that re-makes every vector: `teiresias embedder move`, see `docs/embedders.md`), and the mind's own choices about forgetting and ageing. Those are the mind's.

## Pausing

`POST …/pause` and `POST …/resume`. A paused mind's connectors and keys get a `403` with a sentence saying it is paused; its browser sessions end; the night's work skips it. Its memory is untouched. Use it when the person wants a mind to rest, or while they sort something out. Nothing is lost by pausing. The switches can still be changed on a paused mind, on purpose: they are the person's to set, pausing leaves a mind's memory alone and not its settings, and the mind is told when it next lands. Resuming does not bring back the mind's old browser sessions; they sign in again. It can be done for a mind in the settings too, but not for the base mind, which is what the server answers as when nobody is named.

## Deleting

This is the one you must not do lightly. It cannot be taken back. Before you send anything:

1. Say what will happen: the mind's database and login are dropped and it is removed from the house.
2. Make sure the person has said, in their own words, that they want this mind deleted. A request to "tidy up" is not that.
3. `DELETE /api/admin/minds/<slug>` with `{ "confirm": "<SLUG>" }`, the short name exactly as written. The server writes a backup (`pg_dump`) first, to `backups/` in the data directory, and only then drops anything. Its images are moved into `backups/` beside the backup (they are not in the dump), and are removed only if the person chose to go without one. If `pg_dump` is not found, the server refuses. Do not add `{ "withoutBackup": true }` yourself. Tell the person, and let them decide, and tell them what going without means: no way back.
4. Read the job to the end. If it stopped after the database was dropped, the mind stays refused; deleting it again finishes the job. A delete that stopped with no job left running (the server stopped half-way) is listed as `interrupted`: the dashboard offers "Finish deleting" (the same `DELETE`) and, while the database is still there, "Put back" (`POST /api/admin/minds/<slug>/restore`, which makes the mind paused again and brings its database up to date). Putting back is the person's call too.

The backup stays where it is. Nothing deletes it for them. Tell them where it is and that it holds everything the mind remembered.

## The audit log

Every change you make here is one line in `audit.log` in the data directory, and `GET /api/admin/audit?limit=` reads it, newest first: when, who (the admin key or the house), what, which mind, which connector, how it went. It never holds a secret, a password, a hash or a hint. If the person asks "what did you change?", read it to them. That is what it is for.

## What never leaves the machine

- The **connector secrets**: shown once to the person, kept only as a hash. Not in any later answer, any log, the audit log, or `minds.json`.
- The **mind's database password**: in `minds.json` only, because the server must log in with it. Never in any answer or log. That file, `house.json`, `audit.log` and `backups/` are never served by the static file server. They are as private as the data directory is, so keep that directory to the account that runs the server.
- The **admin Postgres login**: in the server's settings only. Not in a response, a log, or a command line.
- The **memories**: none of this reads them.

If you ever find one of these in an answer, a log or a file where it should not be, tell the person at once, plainly, and say which one.
