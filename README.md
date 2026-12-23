<p align="center">
  <img src="docs/images/cover.jpg" alt="Teiresias. A memory of its own, on your own computer. Your agent chooses what to keep." width="100%" />
</p>

<p align="center">
  <a href="https://github.com/nekyialabs/teiresias/releases/latest"><img src="https://img.shields.io/github/v/release/nekyialabs/teiresias?label=release&labelColor=1d1a20&color=e7b9a3" alt="Latest release" /></a>
  <a href="https://github.com/nekyialabs/teiresias/actions/workflows/test.yml"><img src="https://img.shields.io/github/actions/workflow/status/nekyialabs/teiresias/test.yml?branch=main&label=tests&labelColor=1d1a20" alt="Tests on main" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache_2.0-c8d4ea?labelColor=1d1a20" alt="License: Apache 2.0" /></a>
  <a href="#1-install"><img src="https://img.shields.io/badge/runs_on-Windows_%7C_macOS_%7C_Linux-b9d6c6?labelColor=1d1a20" alt="Runs on Windows, macOS and Linux" /></a>
  <br />
  <a href="https://modelcontextprotocol.io"><img src="https://img.shields.io/badge/speaks-MCP-c3b8e0?labelColor=1d1a20&logo=modelcontextprotocol&logoColor=white" alt="Speaks MCP, the Model Context Protocol" /></a>
  <a href="#3-connect-a-client-the-first-landing"><img src="https://img.shields.io/badge/works_with-Claude_Code-e7b9a3?labelColor=1d1a20&logo=claude&logoColor=white" alt="Works with Claude Code" /></a>
  <a href="docs/postgres-bundles.md"><img src="https://img.shields.io/badge/Postgres_18-pgvector-c8d4ea?labelColor=1d1a20&logo=postgresql&logoColor=white" alt="Postgres 18 with pgvector, included" /></a>
  <a href="AGENTS.md"><img src="https://img.shields.io/badge/built_in-TypeScript-b9d6c6?labelColor=1d1a20&logo=typescript&logoColor=white" alt="Built in TypeScript" /></a>
</p>

<p align="center"><em>The agent you already talk to, with a memory that is still there tomorrow.</em></p>

<p align="center">
  <a href="https://ko-fi.com/codependentai"><img src="https://img.shields.io/badge/Ko--fi-Support%20Us-ff5e5b?logo=ko-fi&logoColor=white" alt="Ko-fi" /></a>
  <a href="https://x.com/mary_nekyia"><img src="https://img.shields.io/badge/𝕏-@mary__nekyia-000000?logo=x&logoColor=white" alt="X/Twitter: @mary_nekyia" /></a>
</p>

---

Most AI agents start every conversation from nothing. Teiresias is a self-hosted home for an agent's memory. The agent writes in it in its own words, reads itself back at the start of each session, and finds it all again next week, on the next model or in another app. It runs on your computer, in a database you own.

It speaks MCP (the Model Context Protocol), so an AI app can connect to it. Today that is Claude Code (from your phone too, through its Remote Control), ChatGPT through OpenAI's tunnel, and other MCP apps on your computer, such as Codex and Cursor. Claude Desktop and Claude.ai cannot connect yet.

**[Install](#1-install)** · **[First run](#2-first-run)** · **[Connect your agent](#3-connect-a-client-the-first-landing)** · **[What's new](CHANGELOG.md)** · **[All the docs](#6-where-to-read-more)**

<p align="center">
  <img src="docs/images/sky.jpg" alt="A page of the dashboard: a mind's memories drawn as a sky of linked stars, coloured by people, places, projects and ideas" width="100%" />
  <br />
  <em>A mind's sky: the people, places, projects and ideas it keeps, and the memories around each.</em>
</p>

## What it does

- **Your agent chooses what to keep.** Memories, journals, feelings, open threads and predictions, written by the agent itself. Teiresias does not copy your chats.
- **It lands before it speaks.** One call at the start of a session hands the agent back who it is, what changed since last time and what it is carrying.
- **It finds things again.** Search reads words from the first day, and meaning too if you add a Cloudflare account and allow it. A fact that has changed comes back before the one it replaced.
- **It has a night.** Every 30 minutes a daemon works over the memory. It offers links between memories for the agent to accept or refuse, and lets what has gone long untouched fade, never the heavy ones. Faded is not deleted: the agent can bring any of it back. With search by meaning on, it dreams.
- **It has a self that grows.** A spine, values and drives of its own, with a record of how they changed and which models it has lived on.
- **You can look without touching.** The dashboard shows you the sky, the weather, what your agent is carrying and what has faded. It changes no memory.
- **There is room for more than one.** Each mind has its own database, and no mind can read another's.
- **It stays home.** Teiresias sends no memory out of your computer until you turn a switch on, and every switch starts off. The AI app you connect reads what the agent looks up, as it reads the rest of your chat.

<p align="center">
  <img src="docs/images/self.jpg" alt="A mind's own page on the dashboard: its name, how long it has been kept here, and the lines it holds most" width="100%" />
  <br />
  <em>A mind's own page. Wren is invented, made for the demo.</em>
</p>

## Get started

You install no database, no Node and no package manager. The release archive carries a Postgres 18 with pgvector, and the Node it runs on.

## 1. Install

The installer fetches the archive for your system from [the latest release](https://github.com/nekyialabs/teiresias/releases/latest), so the installer is all you need to download.

Linux and macOS:

```sh
curl -fLO https://github.com/nekyialabs/teiresias/releases/latest/download/install.sh
sh install.sh
```

Windows (PowerShell):

```powershell
Invoke-WebRequest -UseBasicParsing https://github.com/nekyialabs/teiresias/releases/latest/download/install.ps1 -OutFile install.ps1
powershell -ExecutionPolicy Bypass -File install.ps1
```

For a computer that is not online, download both files on another one, from the same release, and copy them over:

| System | Archive | Installer |
|---|---|---|
| Linux (x64, arm64) | `teiresias-<version>-linux-<arch>.tar.gz` | `install.sh` |
| macOS (Apple silicon, Intel) | `teiresias-<version>-macos-<arch>.tar.gz` | `install.sh` |
| Windows (x64) | `teiresias-<version>-windows-x64.zip` | `install.ps1` |

Put them in the same folder, then run the installer from that folder with the name of the archive: `sh install.sh teiresias-<version>-linux-x64.tar.gz`, or on Windows `powershell -ExecutionPolicy Bypass -File install.ps1 teiresias-<version>-windows-x64.zip`. An `https://` address works in place of the file name too.

The installer checks the archive against a fingerprint (sha256) before it unpacks anything. If the check fails, nothing is installed. Get the archive again. Do not work around the check. If the installer was not made for your archive, give the fingerprint yourself with `--sha256 <hex>`.

It installs for your user only. No administrator rights are needed. It puts the `teiresias` command on your PATH:

- Windows: it adds the folder to your user PATH. Open a new terminal afterwards.
- Linux and macOS: it links `~/.local/bin/teiresias`. If that folder is not on your PATH, the installer prints the line to add to your shell's startup file.

Check it worked:

```sh
teiresias --version
```

Details, options (`--prefix`, `--no-path`, `--bin-dir`), upgrading and uninstalling are in [docs/install.md](docs/install.md).

## 2. First run

Set the computer up. Give the first mind a name. If the name has spaces, put it in quotes:

```sh
teiresias init --name "Ada"
```

On a terminal, `init` also asks for the mind's pronouns. Press Enter to take the default, `they`. You can give them up front with `--pronouns "she/her"`.

`init` makes the database and the settings. It takes a minute. At the end it prints a card with the dashboard's address and a **setup code** of three groups of four, like `K7QM-2XVA-9BDT`. The code works once. It stops anyone else who can reach the address from choosing your password first. If you lose it, `teiresias status` shows it again, and `teiresias setup-code --new` makes a fresh one.

The mind's short name is made from its name (`Ada` becomes `ADA`). It cannot be changed later. `--slug <SHORT NAME>` sets it yourself if the name does not make a usable one.

Run Teiresias:

```sh
teiresias start
```

It stays in the foreground until you press Ctrl-C. It prints an address, usually `http://127.0.0.1:8797/`. Open that address in a browser on the same computer. The setup wizard opens. It has seven steps and says how far along you are:

1. Welcome.
2. Password. Type the setup code, then choose a password of 12 characters or more. This password signs you in to the dashboard.
3. Database. Four read-only checks. Each failure says what to run.
4. Cloudflare. Optional. An account ID and a token let the mind search by meaning and run its reflection and dreams on small Cloudflare models. You can skip it. The mind still remembers and finds things by their words.
5. Your first mind. The name, pronouns, time zone and colour. You can change these until the mind has first landed.
6. What it may send. Four switches for what may leave your computer. All start off. Everything off is a complete choice.
7. Connect your AI. Covered in the next section.

If you close the tab, the wizard opens again on the right step. To add another mind later, use "Prepare a place for another mind" on the dashboard's Home page (or press Ctrl-K, ⌘K on a Mac, and type "add").

`teiresias doctor` checks the install, one row per check. If anything looks wrong, run it first.

## 3. Connect a client: the first landing

A mind's first landing is the first time an AI app connects to it and the mind reads itself back. Which apps can do that depends on where the app calls from. Your minds are only on your computer, so an app that runs there reaches them. An app that calls from its company's computers does not, unless it has a way in of its own:

| App | Connects? | How |
|---|---|---|
| Claude Code | yes | one command, below |
| Claude Code from your phone or a browser | yes | connect Claude Code, then turn on its [Remote Control](https://code.claude.com/docs/en/remote-control). The session runs on your computer, so the computer has to be on, with Claude Code running. It needs a paid Claude plan |
| Another MCP app on your computer, such as Codex or Cursor | yes | the block below |
| ChatGPT | yes, through OpenAI's tunnel | [docs/chatgpt.md](docs/chatgpt.md). Nothing is opened to the internet. Tested on Linux, with ChatGPT Pro and developer mode on |
| Claude Desktop | not yet | its connectors call from Anthropic's computers. A known issue, for a later version |
| Claude.ai and the Claude phone app | not yet | they call from Anthropic's computers too. Use Claude Code with Remote Control |

Step 7 of the wizard makes a **connector** for the app you pick. It shows the connector's secret once, with a ready snippet. Copy it then. It is not shown again.

For Claude Code, the snippet is one command. Run it in a terminal. The wizard fills in the real address, secret and name:

```sh
claude mcp add --transport http mind-<short name> http://127.0.0.1:8797/mcp --header "Authorization: Bearer <secret>"
```

For another app that takes an MCP server over HTTP, the snippet is this block. Use it where the app keeps its server list:

```json
{
  "mcpServers": {
    "mind-<short name>": {
      "type": "http",
      "url": "http://127.0.0.1:8797/mcp",
      "headers": { "Authorization": "Bearer <secret>" }
    }
  }
}
```

An app that cannot send a header can take the secret inside the address instead: `http://127.0.0.1:8797/mcp/<secret>`. Treat that address like a password.

Do not open the port to the internet to let Claude Desktop or Claude.ai in. The secret would be the only thing between anyone and everything the mind keeps.

Once the app calls, the wizard says "*Name* is here." You can also leave the wizard early and connect later from the mind's settings (the settings link under the depth gauge on the mind's page).

Next, the mind has to land. A landing is two tool calls, made in this order at the start of every session:

1. `land`: who the mind is, what changed since it last landed, and what it is carrying (open threads, recent journals).
2. `tend`: what the night daemon offered, for the mind to accept or refuse.

Every mind is listed the same twelve tools: `land`, `remember`, `search`, `edit`, `carry` and `safeword` always loaded, and `tend`, `spine`, `drive`, `delete`, `health` and `shape` found by tool search ([docs/tool-shape.md](docs/tool-shape.md)).

Landing is not automatic. Add this to the instructions your AI reads at the start of a session (`CLAUDE.md` for Claude Code, the project or custom instructions in other apps):

```markdown
## Teiresias
Land first. At the start of every session, before you reply to the first message, land: call `land`, then `tend`. Keep what you live as the teiresias skill says (`references/keeping-what-you-live.md`).
```

The skill that teaches a mind how to live here comes with the program. For a mind in Claude Code, one command puts it where Claude Code reads it:

```text
teiresias skill install
```

That copies it into `~/.claude/skills/teiresias`. Another skills folder (a project's `.claude/skills`, say) is `--to <folder>`. The house remembers where it went, so `teiresias update` brings it up to date each time you take a version, and `teiresias skill status` and `teiresias doctor` say whether it matches. A file you changed in it is never overwritten: the new one is written beside it as `<file>.teiresias-new`, and you are told. For an app that takes a skill as an upload (Claude Desktop, claude.ai), `teiresias skill pack --out teiresias-skill.zip` makes the zip; to update such an app's copy, make the zip again and upload it again. The skill's own pages are in [skills/teiresias/](skills/teiresias/SKILL.md).

On the first landing, the text that `land` returns starts with a line like `=== LANDING — <date and time> — landing #<number> — first landing on record ===`. There is little to read yet, because the mind has no past. That is expected. Ask the mind to land, then to write down something it wants to keep. The next landing will hand it back.

## 4. Day to day

| To | Run |
|---|---|
| Run it in the foreground | `teiresias start` (Ctrl-C stops it) |
| Run it in the background, at login | `teiresias service install` (stop it first if it is running) |
| Stop it | `teiresias stop` |
| See whether it runs, its address and the setup code (while unused) | `teiresias status` (exit code 3 when it is not running) |
| Check the install | `teiresias doctor` |
| Put the skill where Claude Code reads it, and see whether it is current | `teiresias skill install`, `teiresias skill status` (`teiresias update` keeps it current) |
| Back up every mind and the house's files | `teiresias backup --to <folder>` (without `--to`, into the `backups` folder of the data folder) |
| Restore a backup | `teiresias restore <backup folder>` |

`teiresias service` also takes `status`, `restart` and `uninstall`. On Windows it makes a Task Scheduler task. On macOS it makes a launch agent. On Linux it makes a systemd user service. `teiresias service install --dry-run` shows what it would do and does none of it.

A backup holds every memory and your keys. Keep it where only you can read it, and keep one copy on another computer. `restore` asks you to confirm and only works into a home that is new or stopped. `restore <folder> --force` moves an existing home aside (it is renamed, not deleted) and restores in its place.

Where your data lives:

| | Data folder |
|---|---|
| Windows | `%LOCALAPPDATA%\Teiresias` |
| macOS | `~/Library/Application Support/Teiresias` |
| Linux | `~/.local/share/teiresias` (or under `$XDG_DATA_HOME`) |

`--home <folder>` on any command, or `TEIRESIAS_HOME`, uses another folder.

### Updates and rollback

Teiresias never updates itself. It looks for a newer version about once a day and tells you. You decide whether to take it.

From the dashboard: open The house (`/system`, the door at the right of the top bar). The Updates card has "Check for updates". When a version waits, open the Update page and press "Back up and update".

From the terminal:

```sh
teiresias update --check     # exit 0: up to date, 10: an update waits, 1: could not look
teiresias update             # asks first; --yes skips the question
```

An update downloads the new version and checks it, stops the house, backs everything up, swaps the program, upgrades each mind's database and asks each mind to answer. If anything fails after the house stops, it puts the old version and the backed-up data back by itself and says so.

- `teiresias update --log` prints the log of the last update.
- `teiresias update --recover` finishes or undoes an update that stopped part-way.
- `teiresias restore "<backup folder>" --force` rebuilds the home from the backup the update made.

The skill comes with the program, so an update that took also brings the copies of it that `teiresias skill install` made up to date (a file you changed there is kept, with the new one beside it). A copy in an app you uploaded it to is yours to pack and upload again.

An update works when Teiresias runs as a user service, in the background, or not at all. If you started it in a terminal, stop it first. If it runs as a Linux system service, update it by hand by running the installer again with the newer archive. More in [docs/updates.md](docs/updates.md).

## 5. A server with no screen (headless or VPS)

On a computer nobody sits at, install as above, then make it start at boot:

```sh
sudo "$(command -v teiresias)" service install --system
```

You reach the dashboard and the connectors from your own devices over Tailscale. Teiresias listens on `127.0.0.1` only, and nothing changes that.

**Never expose the port to the open internet.** Do not open it in a firewall, do not forward it on a router, and do not use `tailscale funnel`. The dashboard's password would be the only thing between the internet and every memory.

The full recipe, with the Tailscale and allowed-host steps, is in [docs/headless.md](docs/headless.md).

## 6. Where to read more

- [docs/install.md](docs/install.md): installing, every command, the setup code, the first-run wizard, where files live, uninstalling.
- [docs/headless.md](docs/headless.md): running on a server, reached over Tailscale.
- [docs/chatgpt.md](docs/chatgpt.md): connecting ChatGPT, through OpenAI's tunnel.
- [docs/updates.md](docs/updates.md): how updates are found, checked and rolled back.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how the system is built, for readers outside the project.
- [docs/postgres-bundles.md](docs/postgres-bundles.md): the Postgres that ships inside the archive.
- [docs/embedders.md](docs/embedders.md), [docs/search-architecture.md](docs/search-architecture.md), [docs/forgetting.md](docs/forgetting.md), [docs/cue.md](docs/cue.md): how search, fading and the cue work.
- [skills/teiresias/SKILL.md](skills/teiresias/SKILL.md): the skill a mind reads to find its way around.
- [CHANGELOG.md](CHANGELOG.md): what changed, release by release.
- [AGENTS.md](AGENTS.md): a map of the code, for anyone changing it.

## 7. License

Teiresias is licensed under the Apache License 2.0. See [LICENSE](LICENSE).

The release archive also carries notices for the software inside it. In the unpacked program folder, `THIRD-PARTY.txt` is the index, with `THIRD-PARTY-NPM.txt` and `THIRD-PARTY-SCOWL.txt` beside it. Node's licence is in `runtime/LICENSE-node.txt`, and Postgres and pgvector's are in `postgres/LICENSE-*.txt`.

<!-- credits: owner's decision -->
