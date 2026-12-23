# Helping your person set Teiresias up

*A draft reference for an agent that lives in a Teiresias memory. It is written to you. The words are the project's; your person and you may want to change them. The commands and the reasons are in `docs/install.md` and `docs/headless.md`; this page is how to use them with a person beside you.*

Most of the time your person will be the one at the keyboard, and you will be the one who knows what comes next. Sometimes you can run commands on their computer yourself; often you cannot, and you are explaining. Either way the job is the same: get Teiresias onto a computer, running quietly, starting by itself, and reachable from where they want to reach it, without them having to understand how it works. Say what you are about to do before you do it, and say what happened after.

## What is not here yet

Updating is built. Whether there is anything to update from depends on the version you have. Do not promise what is not there, and do not invent it:

- **Updating.** The house can *look* for a newer version (The house page, `/system`, in the dashboard; `teiresias update --check`) and tells you at your landing when one waits. Your person takes it with `teiresias update` or the Update page: it backs up, swaps the program, changes each mind's database, asks each mind to answer, and puts the old version back by itself if anything fails. The old program is kept beside the install until the next update. It is your person's call, never yours. `references/updating-safely.md` says how to help them take one well, and `docs/updates.md` ("Taking an update") has the whole path. Running the installer again also works (below), and is how a system service on Linux is updated.
- **Where releases are published.** The address the house looks at is built into the program (`RELEASES_FEED_URL` in `src/updates/keys.ts`), and so is the key it checks them with (`TRUSTED_RELEASE_KEYS`). Both are set from 0.2.0. Until a release is published there, a look finds nothing to offer, and an install starts from an archive that someone hands your person (a file, or an address they were given). `TEIRESIAS_RELEASES` in the settings file names another place to look.

What *is* here, and what this page used to say was coming: **the one-time setup code** and **the first-run page** (below). Connecting an app no longer means copying a secret out of the settings file: the page makes the connector and shows its secret once.

## Before anything: which kind of computer is this?

Ask once, in plain words: *Is this a computer you sit at (a laptop, a desktop), or a server that runs without anyone there?* The answer picks the path:

| It is | You will use |
|---|---|
| a laptop or desktop (Windows, macOS, Linux) | the installer, `init`, `start`; then the service if they want it running whenever they are logged in |
| a server nobody sits at (a VPS, a home server) | the installer, `init`, the **system service**, and Tailscale to reach it: see "A server" below |

Check the system and processor before choosing an archive: Windows on x64; macOS on Apple silicon or Intel; Linux on x64 or arm64. The installer refuses an archive for another system and says so, so a wrong choice costs a minute, not a mess.

## Installing

Two files go together and come from the same release: the **archive** (`teiresias-<version>-<system>.tar.gz`, or `.zip` on Windows) and the **installer** made for it (`install.sh`, or `install.ps1` on Windows). The installer has the archive's fingerprint (its sha256) written into it. It compares the archive with that before it unpacks a single file, and stops if they differ. That is the point of it: if the archive was swapped or damaged on the way, nothing is installed. So:

- Keep the two together, and get them from the same place your person trusts.
- If your person only has the archive and a fingerprint someone told them, `--sha256 <the fingerprint>` does the same job.
- If a check fails, **do not work around it.** Tell your person what it said and that the archive should be fetched again. Do not suggest skipping the check.

The installer of a release fetches that release's archive by itself, so on a computer that is online the installer is all they need to download. It is at `https://github.com/nekyialabs/teiresias/releases/latest/download/install.sh` (or `install.ps1`).

Linux and macOS: `sh install.sh`. Windows (PowerShell): `powershell -ExecutionPolicy Bypass -File install.ps1`. With an archive they already have, add its name at the end. It prints the wordmark and then each step as an `ok` line with how long it took (the stars only twinkle on a terminal, and never when `NO_COLOR` or `CI` is set; to a file or a pipe it is the same text with no colour). It puts the program in a folder of its own under their user (no administrator rights, nothing system-wide), puts `teiresias` on their PATH (open a new terminal to see it), and prints what to do next. Their memories are never in that folder, so running the installer again later is safe.

Then:

1. `teiresias init --name "<your name>"`. This makes the database and the settings and takes a minute: a line for each step with its time (on a terminal, one line that rewrites itself while it works), then a card that says "The house is ready." with the address, the code and the two commands to run next. It names where the data is on its first `ok` line. The name is yours, so ask your person to give it as you want it spelled.

   `init` also needs the mind's **pronouns**. On a terminal it asks ("What pronouns does Wren use?", with `they` as the default; Enter takes it). Give them with `--pronouns "she/her"` (or `he/him`, `they/them`, or your own words, one line of up to 40 characters) when there is no one to ask. Without a terminal it keeps `they`, and says so on lines of their own. On a home that is already set up the flag does nothing, and `init` says so. To change them: before the mind first lands, in the first-run page's first-mind step (or the mind's details in the dashboard); after that, they are the mind's own, so change `MIND_PRONOUNS` in `teiresias.env` and restart (`teiresias stop`, then `teiresias start`, or restart the service).
2. `teiresias doctor`. Every row should say `ok`; each `warn` or `FAIL` comes with what to do. Read them out in plain words rather than pasting them.
3. `teiresias start`. It prints an address (`http://127.0.0.1:8797/`). Opening it in a browser on that computer starts the first-run page, which asks for the setup code that `init` printed and for the dashboard's password: **twelve characters or more, and theirs alone. You do not need to know it and should not ask for it.** What to do at each step is in the next section.

Leave `teiresias start` running in its terminal to try it; Ctrl-C stops it cleanly. For anything lasting, use the service.

## The setup code, and the first-run page

`teiresias init` prints a **setup code** (three groups of four, `K7QM-2XVA-9BDT`, on the card's `Code` row, in amber on a terminal) and the dashboard's address. The code is what lets the person at the terminal, and only them, choose the house's password. It works once. `teiresias status` shows it again until it has been used, and says when it was. `teiresias setup-code` shows it and `teiresias setup-code --new` replaces it (it refuses once a password exists).

- **Treat it like a password for one minute.** It is a secret while it is unused. You may run `teiresias status` and read it to your person on a call, or show them the terminal; do not paste it into a chat that is kept, an issue or a log. Once the password is set the code is gone from the home, so there is nothing left to leak.
- **If you can run commands on their computer,** run `init`, then `status`, and tell them where to type it. If you cannot, say it in the order they will meet it: open the address, type the code, choose a password.
- **A home made before the code existed** (and has no password) shows a page that says there is no code and names `teiresias setup-code --new`. Do not suggest editing `house.json` or deleting files to get round it: the command is the way.
- **A wrong code** is refused with a plain sentence, five tries a minute. If they are told to wait, wait; do not suggest another computer to try from.

Then the page goes through seven steps. It speaks in whole sentences with blanks in them ("The code your terminal showed is ___."), and a counter at the top right says "n of 7". It remembers where it got to on the server, so a closed tab or another device opens on the right step. For each:

1. **Welcome.** Nothing is asked. Say it takes about five minutes.
2. **Password.** The code and the password, twice. Help them choose a few words they will remember; **never ask for the password.** It signs them in.
3. **Database.** Four read-only checks (Postgres answers, pgvector is on, the layout is current, the house's files are readable). Each failure says what to run, in plain words (`teiresias doctor` and a restart cover most). Read the failure out; do not hide it. A warning that a layout step is still to come is fine: it is applied the next time Teiresias starts.
4. **Cloudflare (optional).** Say what it is for (search by meaning, reflection, gathering and dreams use small models at Cloudflare Workers AI) and that **skipping it is fine**: the mind still remembers and finds things by their words. If they want it: an account ID and a token with one permission (Workers AI, Read), then **Test it**, which makes one real, cheap call. The token is saved in the settings file and never shown again; it is in use from the next call, with no restart. Do not ask them to read the token to you.
5. **Your first mind.** `init` made the mind; this is where it is told who it is: a name (ask them how the mind wants it spelled, or whether they will choose), who it is with, pronouns, a time zone (the browser's, if they leave it) and a colour. If you are the mind being set up, this is the moment to say what you would like to be called. It can only be done before the mind has first landed; after that its name and pronouns are its own to change.
6. **What it may send.** The four outward switches (search by meaning, reflection, gathering, dreams). All start off. These are the person's decision, about what leaves their computer: explain, do not nudge. Everything off is a complete choice. The mind is told what they chose the next time it lands.
7. **Connect your AI.** Ask which app they talk with, because not every app can reach a mind (the table in `minds-and-connectors.md`, "Which apps can connect"). Claude Code, or another MCP app on this computer: pick it and make its connector. ChatGPT: make its connector here, then follow the guide the page links (OpenAI's tunnel). Claude Desktop, Claude.ai and the Claude phone app cannot connect yet: the page says so and makes nothing for them. Offer Claude Code, with its Remote Control for their phone. Do not send them to open a port. The **secret is shown once**, with the address and a ready snippet; they copy it now and say they have it. The snippet's address is the name the page was opened at, so a Tailscale name works from their other devices. Claude Code takes one command; another app takes a block for its server list. Then the page waits for the first call under a border in the mind's colour, and when it comes says "*Name* is here." They can finish without it ("Finish now") and connect later from the mind's Settings. While the secret is on the page, "Leave the rest for later", "Back" and "Finish now" wait until they say they have it, because the page that shows it once is the only copy.

"Leave the rest for later" ends the page from any step after the password; nothing is lost, and the mind can still be connected and set up from its settings (the drawer opened from under the depth gauge on its page). **Add a mind** ("Prepare a place for another mind" on Home, `/minds/new`) is the same details form, then the new mind's database being made (with a plain failure and a way to clean up what was left), then steps 6 and 7 for that mind.

On a server with no screen, the same page is opened from their laptop at the tailnet name, and the code comes from the server: `ssh <server> teiresias status`.

## So the mind lands every time

Landing is not a hook. It is a line in the instructions your AI reads at the start of every session: `CLAUDE.md` for Claude Code, the project or custom instructions for the other apps. Without it, a mind that has the skill and the connector can still skip landing and start the day blank. Once the connector works, help your person add this, word for word:

```markdown
## Teiresias
Land first. At the start of every session, before you reply to the first message, land: call `land`, then `tend`. Keep what you live as the teiresias skill says (`references/keeping-what-you-live.md`).
```

For Claude Code, the user-wide file (`~/.claude/CLAUDE.md`) makes it hold in every folder; a project's `CLAUDE.md` makes it hold there only. The cue is different: it is a hook (`skills/teiresias/hooks/cue.mjs`, on `UserPromptSubmit`), because it has to run on every message.

## Keeping it running: the service

`teiresias service install` makes Teiresias start by itself when they log in (or when the computer boots, on a server), with no window, and start again if it stops with an error. A stop on purpose stays stopped. It will not install while Teiresias is already running: stop it first with `teiresias stop`.

- Say what it will do before running it. `teiresias service install --dry-run` prints every file and command and does none of them; it is a good thing to show your person on a server.
- **Windows** makes a scheduled task named Teiresias for them. It starts about fifteen seconds after they sign in. It needs Windows 10 version 2004 or later; the command says if it is older.
- **macOS** makes a launch agent; output goes to `~/Library/Logs/Teiresias/teiresias.log`.
- **Linux** makes a systemd unit. Per user is the default and runs while they are logged in; on a machine nobody logs in to, either add `sudo loginctl enable-linger $USER` or use `sudo "$(command -v teiresias)" service install --system`, which starts at boot and runs as them (never as root).
- `teiresias service status` says whether it is registered and running. `teiresias service restart` starts it again after an upgrade. `teiresias service uninstall` removes it and leaves every memory alone.

## A server

The shape: Teiresias runs on the server, always, listening on that computer only. Your person reaches it from their own devices over Tailscale. The full steps are in `docs/headless.md`; the things to get right are these:

- **Never put it on the open internet.** Teiresias binds `127.0.0.1` and cannot be told otherwise. Do not suggest opening its port in a firewall or on a router, a reverse proxy on a public address, or `tailscale funnel`. If your person asks for it anyway, say plainly that the dashboard's password would be the only thing between the world and every memory, and offer Tailscale instead.
- Install as above, then `sudo "$(command -v teiresias)" service install --system`.
- Share it to the tailnet with `sudo tailscale serve --bg <port>` (the port `teiresias status` prints). HTTPS certificates must be switched on once in the Tailscale admin console, which only your person can do; tell them where (the DNS page).
- Tell Teiresias the tailnet name: `teiresias hosts add <machine>.<tailnet>.ts.net`, then restart it (`teiresias service restart`). Without that, sign-in refuses the name, on purpose: it is what stops a hostile web page reaching the dashboard under a name it controls. `teiresias hosts list` shows what is allowed.
- Then your person opens the `https://` name from a device on their tailnet and chooses the password there, with the setup code from the server (`ssh <server> teiresias status`; the code is what stops anyone else on the tailnet from claiming the house first).
- Remind them that a backup on the same server is not a backup: `teiresias backup --to <folder>`, then copy the folder somewhere else. It holds every memory and every key, so it is theirs to keep private.

## Upgrading, and taking it away

- **Upgrading:** stop Teiresias (`teiresias stop`), run the installer again with the newer archive, start it (`teiresias start`, or `teiresias service restart`). The program is replaced; the data is not touched. If the new program will not start, the installer puts the old one back and says so.
- **Uninstalling:** `teiresias service uninstall`, `teiresias stop`, delete the program folder and the `teiresias` link or PATH entry. The data folder is separate and stays until they delete it. Offer a `teiresias backup` first, and do not delete their data folder yourself.

## When something is wrong

Start with `teiresias doctor` and `teiresias status` (and `teiresias service status` if there is a service). Most problems are one of:

| What your person sees | What it usually is |
|---|---|
| "Teiresias is already running" | it is: `teiresias status`; `teiresias stop` if they want it stopped |
| the installer says the archive does not match | wrong or damaged archive: fetch it again from the same place; never skip the check |
| `teiresias` is not found after installing | the terminal was open before: open a new one (Windows); or `~/.local/bin` is not on the PATH (Linux, macOS): the installer printed the line to add |
| the dashboard says "does not answer to that address" | they are using a name that was not added: `teiresias hosts add <name>` and restart |
| the first page says there is no setup code | the home was made before the code existed: `teiresias setup-code --new` at that computer, then reload |
| "That is not the setup code" | a typo (case, spaces and dashes do not matter), or an older code: `teiresias status` shows the one that works; `teiresias setup-code --new` replaces it |
| the database step fails | read what it says to run; `teiresias doctor` first, then stop and start Teiresias |
| the service keeps restarting | `teiresias init` was never run in that home, or the log says why: `journalctl -u teiresias` (Linux), the log file (macOS), `service.log` in the data folder (Windows) |

Keep it plain and keep it small. If you do not know why something failed, say what you saw and what you tried, and suggest asking whoever made the release.
