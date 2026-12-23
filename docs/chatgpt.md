# Connecting ChatGPT through a tunnel

ChatGPT calls a custom MCP server from OpenAI's computers, not from yours. So it cannot reach `http://127.0.0.1:8797/…`, and it cannot reach a `tailscale serve` name either, even when the browser you are typing in can. It says "Couldn't reach the MCP server".

Do not open the port to fix that ([headless.md](headless.md) says why). OpenAI has a way in that needs nothing opened, [Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels): a small program, `tunnel-client`, runs beside Teiresias, calls out to OpenAI over HTTPS, collects the requests meant for your mind and sends back the answers.

```text
ChatGPT  ->  OpenAI's tunnel  <-  tunnel-client  ->  Teiresias on 127.0.0.1
                              (calls out)        (same computer)
```

This was done with `tunnel-client` 0.0.23 on Linux in December 2026. Both programs change; where a screen or an option differs, OpenAI's guide is the one to follow.

## Before you start

- **The tunnel can use the whole mind.** `tunnel-client` adds the connector's secret to each request, so ChatGPT never has it, but anyone allowed to use the tunnel in the OpenAI organization or ChatGPT workspace it is linked to can read and write everything in that mind. Link it only to the ones you mean.
- **What the mind reads and writes in ChatGPT passes through OpenAI**, as with any AI app you connect.
- **One tunnel reaches one mind**, because the secret says which mind it is. For a second mind, make a second connector, a second tunnel and a second copy of the settings below, with its own health port.
- Your account must be allowed to make tunnels and add custom MCP servers. OpenAI's guide lists the permissions.

## 1. Make the connector

In the mind's settings, make a connector for ChatGPT. The address it shows, once, ends in `/mcp/<secret>`. You need only the part after `/mcp/`. Do not paste the address into ChatGPT.

## 2. Make the tunnel and its key

On OpenAI's platform site:

1. In [tunnel settings](https://platform.openai.com/settings/organization/tunnels), create a tunnel and link it to the ChatGPT workspace you will use. Note its id (`tunnel_…`).
2. In [API keys](https://platform.openai.com/settings/organization/api-keys), create a restricted key with only Tunnels **Read** and **Use**. It signs `tunnel-client` in to the tunnel. It is not what ChatGPT runs on.

## 3. Install tunnel-client

On the computer Teiresias runs on, download it from [its releases](https://github.com/openai/tunnel-client/releases/latest) and check the file against `SHA256SUMS.txt` there. The smaller `tunnel-client-runtime` is enough. These steps expect it at `~/.local/bin/tunnel-client-runtime`.

## 4. Save the two secrets

Each goes in a file only you can read. Typed this way, in bash, they are not shown and do not land in your shell's history:

```bash
mkdir -p ~/.config/teiresias-tunnel && chmod 700 ~/.config/teiresias-tunnel
cd ~/.config/teiresias-tunnel
(umask 077; read -rsp "OpenAI key: " v; printf '%s' "$v" > openai-key)
(umask 077; read -rsp "Connector secret: " v; printf 'Bearer %s' "$v" > mind-header)
```

## 5. Point it at the mind

Save this as `~/.config/teiresias-tunnel/tunnel.yaml`, with your own tunnel id and home folder, and the port `teiresias status` prints:

```yaml
config_version: 1
control_plane:
  tunnel_id: tunnel_<your tunnel id>
  api_key: file:/home/<you>/.config/teiresias-tunnel/openai-key
health:
  listen_addr: 127.0.0.1:8795
mcp:
  server_urls:
    - channel: main
      url: http://127.0.0.1:8797/mcp
  oauth_discovery: disabled
  extra_headers:
    Authorization: file:/home/<you>/.config/teiresias-tunnel/mind-header
```

The secret goes in a header, so it is not in the address or in anything that records addresses. `oauth_discovery` is off because Teiresias takes the secret and has no OAuth sign-in.

Try it:

```sh
~/.local/bin/tunnel-client-runtime run --config ~/.config/teiresias-tunnel/tunnel.yaml
```

In another terminal:

```sh
curl http://127.0.0.1:8795/readyz
```

It should say `ready` and nothing more. **Read the words, not only the status:** with a wrong secret it still answers 200, but says `ready (mcp initialize requires auth …)`. A wrong OpenAI key or tunnel id shows in the program's own output, as `poll failed` or `tunnel metadata fetch failed`.

## 6. Keep it running

ChatGPT reaches the mind only while `tunnel-client` runs. On Linux, stop the one you started and save this as `~/.config/systemd/user/teiresias-tunnel.service`:

```ini
[Unit]
Description=Teiresias to ChatGPT (OpenAI tunnel-client)

[Service]
ExecStart=%h/.local/bin/tunnel-client-runtime run --config %h/.config/teiresias-tunnel/tunnel.yaml
Restart=on-failure
RestartSec=15
NoNewPrivileges=yes

[Install]
WantedBy=default.target
```

```sh
systemctl --user daemon-reload
systemctl --user enable --now teiresias-tunnel
sudo loginctl enable-linger $USER      # start at boot, and stay up after you log out
```

## 7. Add it in ChatGPT

In [ChatGPT's plugins](https://chatgpt.com/plugins), press plus, then **Add custom MCP server**. Under **Connection** choose **Tunnel**, not Server URL, and pick your tunnel or paste its id. Set **Authentication** to **No authentication**: `tunnel-client` already adds the secret. Then create it.

Start a chat with it switched on and ask the mind to land.

## If something is wrong

| You see | Look at |
|---|---|
| "Couldn't reach the MCP server" | **Server URL** is chosen instead of **Tunnel**, or `tunnel-client` is not running |
| The tunnel is not in ChatGPT's list | it is not linked to this ChatGPT workspace, or your account lacks Tunnels **Use** |
| "Tunnels access required" on the platform site | your account needs the tunnel permissions in that organization |
| `/readyz` says `requires auth` | the secret is wrong, or was rotated or revoked; save the new one in `mind-header`, starting with `Bearer `, and restart |

## Taking it away

Revoke the connector in the mind's settings. That stops ChatGPT at once, whatever else is still running. Then turn the service off (`systemctl --user disable --now teiresias-tunnel`), and delete the tunnel and its key on OpenAI's site.
