# Running Teiresias on a server, reached over Tailscale

This is the recipe for a computer nobody sits at (a small VPS, a home server): Teiresias runs there all the time, and you reach its dashboard and connectors from your own devices through your tailnet. The rule it is built around:

> **The Mind listens on `127.0.0.1` and never on the open internet.** Only a proxy on the same machine (`tailscale serve`) takes your tailnet's traffic to it. Do not open its port in a firewall, do not forward it on a router, do not use `tailscale funnel`.

What you need: a Linux server (x64 or arm64) with [Tailscale](https://tailscale.com) installed and signed in. An ordinary account is enough; `sudo` is needed only for the service.

## 1. Install

On the server, as your own user:

```sh
curl -fLO https://github.com/nekyialabs/teiresias/releases/latest/download/install.sh
sh install.sh
teiresias init --name "<what the mind is called>"
```

`init` prints a **setup code** (three groups of four, like `K7QM-2XVA-9BDT`) with the dashboard's address. Keep that terminal, or come back to it: `teiresias status` shows the code again (on its `Code` row) until it has been used. It is what stops whoever reaches your tailnet name first from choosing the password: only the person at the server's terminal (or an SSH session into it) has the code.

`install.sh` fetches the archive for the server and checks it against the hash built into it before it unpacks anything. If the server cannot reach GitHub, copy the installer and its archive over (`scp`) and give the archive's name: `sh install.sh teiresias-<version>-linux-x64.tar.gz`. If the installer is not the one made for that archive, give the hash with `--sha256 <hex>`. If `teiresias` is not found afterwards, the installer printed the line to add `~/.local/bin` to your PATH.

## 2. Start it at boot

```sh
sudo "$(command -v teiresias)" service install --system
```

That writes `/etc/systemd/system/teiresias.service`, enables it and starts it, running as **you** (the user who ran `sudo`; never root). It starts at boot and starts again after an error; `teiresias stop` stays stopped. To see what it would write first: add `--dry-run`.

If you would rather not use `sudo`: `teiresias service install` makes a per-user service, and `sudo loginctl enable-linger $USER` lets it start at boot and keep running after you log out.

Check: `teiresias service status`, then `teiresias status`. The logs are in the journal: `journalctl -u teiresias` (`journalctl --user -u teiresias` for the per-user one).

## 3. Keep it on 127.0.0.1

Teiresias always binds `127.0.0.1` (its Postgres too); there is no setting that changes that. You can see it:

```sh
ss -ltn | grep -E ':(8797|54400)\b'      # both lines should say 127.0.0.1, not 0.0.0.0 or [::]
```

The dashboard's port is the one `teiresias status` prints (8797, or the next free one). If the server has a firewall, leave that port closed to everything; the proxy in the next step reaches it from inside.

## 4. Share it on your tailnet

```sh
sudo tailscale serve --bg 8797
tailscale serve status
```

(Use the port `teiresias status` printed. `--bg` keeps it running in the background and across restarts.) That serves `https://<machine>.<tailnet>.ts.net/` to the devices on your tailnet, with a certificate Tailscale provides. Two things must be on in the Tailscale admin console first: MagicDNS and **HTTPS certificates** (DNS page); `tailscale serve` prints a link to turn HTTPS on if it is not. The name is shown by `tailscale serve status` and `tailscale status`.

To stop sharing: `sudo tailscale serve reset`. `tailscale serve` is tailnet-only; **`tailscale funnel` puts it on the public internet and must not be used for Teiresias.** Tailscale's own access rules (ACLs) say which of your devices can reach the server at all; narrow them if the tailnet is shared with other people.

## 5. Tell Teiresias the name

By default the dashboard refuses to sign anyone in under a name other than `localhost` or `127.0.0.1` (that stops a hostile web page from reaching it through a name it controls). Add the tailnet name:

```sh
teiresias hosts add <machine>.<tailnet>.ts.net
sudo systemctl restart teiresias        # or: teiresias service restart
```

(`teiresias init --allowed-host <name>` does the same at set-up; `teiresias hosts list` and `teiresias hosts remove <name>` show and undo it.) The name is kept in the settings file as `LOCAL_MIND_ALLOWED_HOSTS`.

Adding a name also makes Teiresias trust the `X-Forwarded-Proto` header that `tailscale serve` sets (to `https`), so the sign-in cookie is marked `Secure` and a browser sends it only over HTTPS. It trusts that header, and `X-Forwarded-For` (the caller's tailnet address, which counts sign-in tries), **only on a connection from the same computer**, which is where `tailscale serve` is. A connection from anywhere else cannot claim to be a proxy.

**Wrong passwords and the lockout.** Sign-in allows 5 tries a minute per client (an IPv6 client counts as its /64), and 30 a minute for the whole house, counted in memory (a restart clears it). The sixth try is refused with "Too many tries" and the number of seconds to wait; the wait is at most a minute, and a right password clears the count. Behind `tailscale serve` every connection reaches Teiresias from `127.0.0.1`, so what tells one tailnet device from another is the `X-Forwarded-For` entry `tailscale serve` adds. That is what `LOCAL_MIND_TRUST_PROXY` makes Teiresias read, and **adding a name with `teiresias hosts add` turns it on for you**, so each device is counted separately and one person mistyping does not lock out the others.

If you have set `LOCAL_MIND_TRUST_PROXY=0` (or the setting is missing because you edited the settings by hand without adding a name), every device counts as `127.0.0.1`: five wrong tries from anyone lock everyone out of signing in for up to a minute. It is safe to leave `LOCAL_MIND_TRUST_PROXY=1` on behind `tailscale serve`, because Teiresias believes those headers only on a connection from the same computer, which is where `tailscale serve` runs, and only the right-most `X-Forwarded-For` entry is used, which is the one the proxy added. It is not safe if anything else can reach the Teiresias port from outside the machine through a proxy that does not set the header; the port stays on `127.0.0.1` for that reason.

## 6. Open it

Go to `https://<machine>.<tailnet>.ts.net/` from a device on your tailnet. The dashboard asks for the **setup code** and the password you choose. Get the code from the server:

```sh
ssh <server> teiresias status        # shows the code while the house has no password
# or, to make a fresh one (the earlier one stops working):
ssh <server> teiresias setup-code --new
```

Run like that, with no terminal, `status` prints plain aligned rows with no colour. In an interactive SSH session the code is amber if your terminal has colour, and `NO_COLOR=1` turns that off:

```text
  Teiresias 0.2.0  running (process 4242)

  Setup     waiting for a password
  Code      K7QM-2XVA-9BDT
  Open      https://mind.<tailnet>.ts.net/
            and type the code there, once, with the password

  Listens   127.0.0.1:8797 (this computer only)
  Allowed   mind.<tailnet>.ts.net
  Database  127.0.0.1:54400, answering
  Home      /var/lib/teiresias
```

(The `Open` row shows the address on the server itself, `http://127.0.0.1:8797/`; use the tailnet name you added with `teiresias hosts add`, which the `Allowed` row lists.)

```text
$ ssh <server> teiresias setup-code --new
  ok Made a new code. Any earlier one no longer works.
  Code      P3WN-8CJT-6KAF
  Open      http://127.0.0.1:8797/
            and type the code there, once, with the password
```

(A server set up before the code existed has no code: the dashboard says so, and `teiresias setup-code --new` over SSH makes one. A house that already has a password is not asked for one.) Wrong codes are limited to 5 a minute per client; behind `tailscale serve` the client is the tailnet address `X-Forwarded-For` carries. The code works once and is gone when the password is set.

The dashboard then goes on to the first-run guide: the database checks, an optional Cloudflare account, your first mind's name, what it may send, and a connector for the AI app you pick. The connector's address is the tailnet name you opened the dashboard at, so it works for an app that runs on a device on your tailnet, such as Claude Code on your laptop; its secret is shown once, on that page.

An app that calls from its company's computers is not on your tailnet, even when the phone or browser you use it in is. ChatGPT gets in through OpenAI's tunnel, with nothing opened: [chatgpt.md](chatgpt.md). Claude Desktop, Claude.ai and the Claude phone app cannot connect yet. To talk with a mind from your phone, use Claude Code's [Remote Control](https://code.claude.com/docs/en/remote-control). The README's [table of apps](../README.md#3-connect-a-client-the-first-landing) has them all.

## What keeps it safe

- Nothing listens outside the machine. A scan of the server's public address finds nothing of Teiresias.
- The path in is your tailnet (WireGuard, authenticated devices) and then the dashboard's password; a wrong password is rate-limited (5 tries a minute per address, an IPv6 address counted as its /64, and 30 a minute for the whole house).
- A web page cannot reach it under another name: sign-in answers only to `localhost` and the names you added.
- The secrets and the database password are in files only your user can read, never on a command line.
- Keep a backup somewhere else: `teiresias backup --to <folder>` (it holds every memory and your keys), then copy that folder off the server.

## If something is wrong

| You see | Look at |
|---|---|
| "This server does not answer to that address for signing in" | the name is not added: `teiresias hosts list`, then `teiresias hosts add <name>` and restart |
| `tailscale serve` says HTTPS is not enabled | enable HTTPS certificates in the admin console's DNS page |
| "Too many tries" for everyone after one person's mistakes | `LOCAL_MIND_TRUST_PROXY` is off, so all tailnet devices count as one; wait the seconds it names (at most a minute), and see section 5 |
| 502 from the tailnet name | Teiresias is not running (`teiresias status`), or `tailscale serve` points at the wrong port |
| the service keeps restarting | `journalctl -u teiresias -n 50`; most often the home was never set up (`teiresias init`) or another Teiresias holds the lock |
