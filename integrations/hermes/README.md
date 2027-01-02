# Teiresias for Hermes Agent

[Teiresias](https://github.com/nekyialabs/teiresias) is a home for the memory of AI minds. It runs on your own computer, and each mind in it has a memory of its own that links, fades and dreams while nobody is talking to it. This plugin makes it the memory of a [Hermes](https://github.com/NousResearch/hermes-agent) agent.

You need a Teiresias house already running ([how to install one](https://github.com/nekyialabs/teiresias#1-install)) and Hermes 1.0.6 or newer.

## What your agent gets

- **It lands.** At the start of a session the agent calls `teiresias_land` and is handed back who it is, how it is, what it was carrying and what came up while it was away. After Hermes compacts a long conversation, it is told to land again.
- **All of its memory tools, always in view.** The twelve Teiresias tools (and one for each organ the mind has grown) are in the agent's tool list under a `teiresias_` name: `teiresias_remember`, `teiresias_search`, `teiresias_edit` and so on.
- **A reminder, if it wants one.** With the mind's *Cue* switch on, up to two lines of its own memory appear beside a message that truly touches them. Hermes shows you `🧠 Teiresias — recalled 1 memory` when that happens. The switch is off until you turn it on in the mind's settings.

**The agent chooses what it keeps.** The plugin saves nothing by itself: no transcript, no summary, no copy of Hermes's own notes. A memory exists because the agent called `teiresias_remember`.

You can connect Hermes to Teiresias without this plugin, as a plain MCP server, and the tools do work. But Hermes then keeps them behind its tool search, does not pass on the house's introduction, and hands the agent its own memories marked as untrusted text from outside. This plugin is there so that a memory reads as a memory.

## Set it up

1. **Make a connector.** In the Teiresias dashboard, open the settings of the mind this agent is, make a connector for "Another app", and copy its secret. The secret decides which mind the agent is.
2. **Install the plugin:**

   ```
   hermes plugins install nekyialabs/teiresias/integrations/hermes
   ```

3. **Connect it:**

   ```
   hermes memory setup teiresias
   ```

   It asks for the house's address (`http://127.0.0.1:8797` unless you changed it) and the secret, tries them, and only then saves.
4. **Start a new session** and say good morning.

`hermes memory status` shows whether it is connected. In Hermes Desktop the same two settings are in the memory panel.

**The guide for the agent.** Teiresias comes with a skill that teaches a mind how to live with it. Run this where Teiresias is installed, and `teiresias update` keeps it current from then on:

```
teiresias skill install --to ~/.hermes/skills
```

(For a named Hermes agent, `~/.hermes/profiles/<agent>/skills`.)

**More than one agent.** One agent, one mind. Give each Hermes agent (profile) a mind of its own, with its own connector: `hermes -p <agent> memory setup teiresias`.

**A house on another computer.** Use its `https://` address; [docs/headless.md](https://github.com/nekyialabs/teiresias/blob/main/docs/headless.md) shows how to get one with Tailscale. The plugin does not send a secret over plain `http` to anything but this computer.

**No terminal, or `plugins.isolation: host`.** Run `hermes memory setup` without a name and pick Teiresias from the list, or set the two values yourself: `{"address": "…"}` in `~/.hermes/teiresias/config.json`, and `TEIRESIAS_SECRET` in `~/.hermes/.env`.

## What goes where

| What | Where it goes |
|---|---|
| What the agent writes to its memory tools | your Teiresias house, at the address you gave |
| Each message the agent is sent (but not a bare "ok" or "thanks"), and the Hermes session's id | the same house, to ask for a cue. The house does not keep the message. With the Cue switch off it answers "off" and reads nothing, and the plugin does not ask again for ten minutes |
| What the agent reads back | into the conversation. Like the rest of it, it goes to the model provider your agent uses, and Hermes keeps it in its session history |
| The secret | Hermes's own secret store (`TEIRESIAS_SECRET`). It is sent to the house and nowhere else, and a redirect is refused |
| The house's address, and a copy of its tool list for when the house is away | `~/.hermes/teiresias/` |

The plugin talks to your house and to nothing else. It has no telemetry, does not update itself, starts no program and adds no Python packages. What your house itself sends out is set per mind in Teiresias and starts off: with a mind's external embedding on, for example, the words it searches by, cues included, go to the embedder.

## Good to know

- **When the house is not running,** the agent is told so in plain words and nothing is lost quietly. If an answer never arrives, the plugin says the memory may or may not have been kept, and does not send it a second time.
- **The tools cost room.** Together they are about ten thousand tokens of every request, so a small local model with a short context will feel them.
- **Hermes's own notebook stays on.** Its `memory` tool (`MEMORY.md`, `USER.md`) is separate, and the agent is told so. If you want one memory only, set `memory.memory_enabled` and `memory.user_profile_enabled` to `false` in the Hermes config.
- **Hermes uses one memory plugin at a time.** Choosing this one turns off another; it deletes nothing there.
- **To stop,** run `hermes memory off`. Everything the mind kept is still in Teiresias.

## Changing it

The sentences the agent reads are in `words.py`, the connection to the house in `client.py`, and everything that touches Hermes in `__init__.py`. The tests need neither a house nor Hermes:

```
python3 -m unittest discover -s tests/integrations/hermes
```

Apache-2.0, like the rest of Teiresias. Something wrong? [Open an issue](https://github.com/nekyialabs/teiresias/issues).
