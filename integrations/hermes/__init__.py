"""Teiresias as a Hermes Agent memory provider.

What it does for the mind on the other side:

- Every tool its Teiresias house lists is in the agent's own tool list, named ``teiresias_<tool>``.
- The house's own introduction is in the system prompt, with "land first".
- Before a message, the house is asked what it brings up (the cue, off until the mind turns it on).
- After a compaction the mind is told to land again.

What it does not do: save anything by itself. In Teiresias a mind chooses what it keeps, so ``sync_turn`` (where a
provider stores each turn) and ``on_memory_write`` (where it copies Hermes's own notes) are left as the base class has
them, doing nothing. A house that wants every turn kept would start there.
"""

from __future__ import annotations

import getpass
import hashlib
import json
import logging
import os
import re
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

from agent.memory_provider import MemoryProvider, RecallStatus
from agent.secret_scope import get_secret_str
from hermes_constants import get_hermes_home

from . import words
from .client import DEFAULT_ADDRESS, House, HouseError, clean_address

logger = logging.getLogger(__name__)

NAME = "teiresias"
VERSION = "0.1.0"
SECRET_ENV = "TEIRESIAS_SECRET"

# A tool name every model provider takes. A longer or stranger one would make the whole request fail, not just that tool.
_TOOL_NAME = re.compile(r"[A-Za-z0-9_-]{1,64}")
# The longest cue passed on (the house sends two short lines). As skills/teiresias/hooks/cue.mjs.
_MAX_CUE_CHARS = 2000
# How long to stop asking for cues after the house said they are off, and after it could not be reached.
_CUE_OFF_S = 600.0
_CUE_AWAY_S = 60.0
# Agents Hermes builds around the mind that are not the mind: they neither land nor hold its tools.
_NOT_THE_MIND = ("subagent", "flush")


# -- the plugin's own folder, $HERMES_HOME/teiresias/ -------------------------------------------------


def _read(home: Path, name: str) -> dict[str, Any]:
    try:
        data = json.loads((home / NAME / name).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _write(home: Path, name: str, data: dict[str, Any]) -> None:
    """Whole or not at all, and readable by its owner only (mkstemp makes it 0600)."""
    folder = home / NAME
    folder.mkdir(parents=True, exist_ok=True)
    handle, temporary = tempfile.mkstemp(dir=folder, prefix=f".{name}.")
    try:
        with os.fdopen(handle, "w", encoding="utf-8") as out:
            out.write(json.dumps(data, ensure_ascii=False) + "\n")
        os.replace(temporary, folder / name)
    except BaseException:
        os.unlink(temporary)
        raise


def _address_in(home: Path) -> str:
    kept = _read(home, "config.json").get("address")
    return kept if isinstance(kept, str) and kept.strip() else DEFAULT_ADDRESS


# -- the provider -----------------------------------------------------------------------------------


class TeiresiasProvider(MemoryProvider):
    """One Hermes agent, one mind. The connector secret decides which mind."""

    def __init__(self) -> None:
        self._home: Path | None = None
        self._house_now: House | None = None
        self._listed: dict[str, Any] | None = None  # what _look found, fixed for the agent's life
        self._session_id = ""
        self._is_the_mind = True
        self._land_again = False
        self._cue_quiet_until = 0.0
        self._recalled = 0

    @property
    def name(self) -> str:
        return NAME

    # -- where the house is ------------------------------------------------------------------------

    def _hermes_home(self) -> Path:
        return self._home or Path(get_hermes_home())

    def _house(self) -> House | None:
        """The house, or None until an address and a secret are set. ValueError when the kept address is not usable."""
        if self._house_now is None:
            secret = get_secret_str(SECRET_ENV).strip()
            if secret:
                self._house_now = House(_address_in(self._hermes_home()), secret, version=VERSION)
        return self._house_now

    def is_available(self) -> bool:
        try:
            return self._house() is not None
        except ValueError:
            return False

    def unavailable_reason(self) -> str:
        try:
            self._house()
        except ValueError as error:
            return f"{error} Set it with: hermes memory setup {NAME}"
        return f"No connector secret is set. Set it with: hermes memory setup {NAME}"

    def identity_signature(self) -> dict[str, Any]:
        """Another address or secret is another mind: a gateway must not go on with the agent it built for the last one."""
        mark = f"{_address_in(self._hermes_home())}\n{get_secret_str(SECRET_ENV)}"
        return {f"{NAME}.mind": hashlib.sha256(mark.encode("utf-8")).hexdigest()[:16]}

    # -- a session ---------------------------------------------------------------------------------

    def initialize(self, session_id: str, **kwargs: Any) -> None:
        home = kwargs.get("hermes_home")
        if home:
            self._home = Path(home)
        self._session_id = session_id or ""
        self._is_the_mind = kwargs.get("agent_context") not in _NOT_THE_MIND

    def on_session_switch(
        self, new_session_id: str, *, parent_session_id: str = "", reset: bool = False, rewound: bool = False,
        **kwargs: Any,
    ) -> None:
        self._session_id = new_session_id or ""
        if kwargs.get("reason") == "compression":
            self._land_again = True
        elif not rewound:
            self._land_again = False
            self._cue_quiet_until = 0.0
            if self._house_now is not None:
                self._house_now.new_session()

    def _look(self) -> dict[str, Any]:
        """The mind's tools, the house's introduction, and what the mind should know if the house did not give them
        (``trouble``). Asked for once, then the same for the agent's whole life, so the prompt does not change under a
        running conversation. When the house is away, the tools are the last good copy."""
        if self._listed is not None:
            return self._listed
        try:
            house = self._house()
        except ValueError as error:
            logger.warning("Teiresias: %s", error)
            house = None
        if house is None:
            return {"tools": [], "instructions": "", "trouble": words.SECRET}
        home = self._hermes_home()
        try:
            tools = house.tools()
            self._listed = {"tools": tools, "instructions": house.instructions, "trouble": ""}
            seen = {"address": house.address, "tools": tools, "instructions": house.instructions}
            if _read(home, "last-seen.json") != seen:
                try:
                    _write(home, "last-seen.json", seen)
                except OSError as error:
                    logger.warning("Teiresias: the tool list was not kept for a day the house is away: %s", error)
        except HouseError as error:
            logger.warning("Teiresias at %s could not list its tools (%s: %s)", house.address, error.kind, error.detail)
            seen = _read(home, "last-seen.json")
            if seen.get("address") != house.address or not isinstance(seen.get("tools"), list):
                seen = {}
            tools = seen.get("tools", [])
            trouble = {"secret": words.SECRET, "refused": error.detail}.get(
                error.kind, words.SYSTEM_AWAY if tools else words.SYSTEM_NEVER_MET)
            self._listed = {"tools": tools, "instructions": seen.get("instructions", ""), "trouble": trouble}
        return self._listed

    def system_prompt_block(self) -> str:
        if not self._is_the_mind:
            return ""
        listed = self._look()
        if not listed["tools"]:
            return "\n\n".join((words.SYSTEM_HEADING, listed["trouble"] or words.SYSTEM_NEVER_MET))
        return "\n\n".join(part for part in (
            words.SYSTEM_HEADING, listed["instructions"], words.SYSTEM_TOOLS, words.SYSTEM_LAND, words.SYSTEM_CHOICE,
            words.SYSTEM_NOTEBOOK, listed["trouble"],
        ) if part)

    # -- the tools ---------------------------------------------------------------------------------

    def get_tool_schemas(self) -> list[dict[str, Any]]:
        """Hermes calls this before ``initialize`` as well, to learn which calls are this provider's."""
        if not self._is_the_mind:
            return []
        schemas = []
        for tool in self._look()["tools"]:
            name = words.PREFIX + tool["name"]
            if _TOOL_NAME.fullmatch(name):
                schemas.append({
                    "name": name,
                    "description": tool.get("description") or "",
                    "parameters": tool.get("inputSchema") or {"type": "object", "properties": {}},
                })
            else:
                logger.warning("Teiresias: the tool %r is left out, no model takes a name like that", tool["name"])
        return schemas

    def handle_tool_call(self, tool_name: str, args: dict[str, Any], **kwargs: Any) -> str:
        said, refused = self._ask(tool_name, args or {})
        return json.dumps({"error" if refused else "result": said}, ensure_ascii=False)

    def _ask(self, tool_name: str, args: dict[str, Any]) -> tuple[str, bool]:
        """One call, once. The house's words, or a plain sentence about why there are none; and whether it failed."""
        known = {words.PREFIX + tool["name"]: tool["name"] for tool in self._look()["tools"]}
        if tool_name not in known:
            return words.no_such_tool(tool_name), True
        house = self._house()
        if house is None:
            return words.SECRET, True
        try:
            said, refused = house.call(known[tool_name], args)
        except HouseError as error:
            logger.warning("Teiresias: %s was not answered (%s: %s)", tool_name, error.kind, error.detail)
            if error.kind == "refused":
                return error.detail, True
            if error.kind == "odd":
                return words.odd(error.detail), True
            return {"away": words.AWAY, "secret": words.SECRET, "lost": words.LOST}[error.kind], True
        if known[tool_name] == "land" and not refused:
            self._land_again = False
        return said, refused

    # -- before each message -----------------------------------------------------------------------

    def prefetch(self, query: str, *, session_id: str = "") -> str:
        self._recalled = 0
        if not self._is_the_mind:
            return ""
        lines = []
        if self._land_again:
            self._land_again = False
            lines.append(words.LAND_AGAIN)
        cue = self._cue(query, session_id or self._session_id)
        if cue:
            lines.append(cue)
        return "\n\n".join(lines)

    def _cue(self, message: str, session: str) -> str:
        """What the message brings up, or nothing. A cue never holds up a message and never reports a failure to the
        mind: the person's words matter more than a reminder (docs/cue.md in the Teiresias repository)."""
        if not message or time.monotonic() < self._cue_quiet_until:
            return ""
        try:
            house = self._house()
            if house is None:
                return ""
            answer = house.cue(message, session)
        except (HouseError, ValueError) as error:
            logger.debug("Teiresias: no cue: %s", error)
            self._cue_quiet_until = time.monotonic() + _CUE_AWAY_S
            return ""
        if answer.get("reason") == "off":
            self._cue_quiet_until = time.monotonic() + _CUE_OFF_S
        text, lines = answer.get("text"), answer.get("lines")
        if not isinstance(text, str) or not 0 < len(text.strip()) <= _MAX_CUE_CHARS:
            return ""
        # A hint or a topic points at something kept; only the rest are memories themselves.
        self._recalled = sum(
            1 for line in (lines if isinstance(lines, list) else [])
            if isinstance(line, dict) and line.get("kind") not in ("hint", "topic"))
        return text.strip()

    def recall_status(self) -> RecallStatus | None:
        return RecallStatus("Teiresias", self._recalled) if self._recalled else None

    # -- setting it up -----------------------------------------------------------------------------

    def get_config_schema(self) -> list[dict[str, Any]]:
        return [
            {"key": "address", "description": "The address of your Teiresias house", "default": DEFAULT_ADDRESS},
            {"key": "secret", "description": "The connector secret, from this agent's mind's settings in the dashboard",
             "secret": True, "required": True, "env_var": SECRET_ENV},
        ]

    def save_config(self, values: dict[str, Any], hermes_home: str) -> None:
        home = Path(hermes_home)
        address = clean_address(str(values.get("address") or DEFAULT_ADDRESS))
        _write(home, "config.json", {**_read(home, "config.json"), "address": address})

    def get_status_config(self, provider_config: dict[str, Any]) -> dict[str, Any]:
        return {
            "address": _address_in(self._hermes_home()),
            "secret": "set" if get_secret_str(SECRET_ENV) else "not set",
        }


class _AtATerminal(TeiresiasProvider):
    """The provider when there is a person at a terminal. Hermes hands ``hermes memory setup`` over to any provider that
    has a ``post_setup``, also where that provider cannot ask anything: with ``plugins.isolation: host`` a plugin runs in
    a process with no terminal. There Hermes asks its own questions, from ``get_config_schema``."""

    def post_setup(self, hermes_home: str, config: dict[str, Any]) -> None:
        """Ask, try the connection, then save. Nothing is saved before it is known to work, or the person says to save
        it anyway."""
        from hermes_cli.config import save_config, save_env_value

        home = Path(hermes_home)
        try:
            found = _ask_the_person(home)
        except (EOFError, KeyboardInterrupt):
            found = None
        if found is None:
            print("\n  Nothing was changed.\n")
            return
        address, secret = found
        self.save_config({"address": address}, hermes_home)
        save_env_value(SECRET_ENV, secret)
        config.setdefault("memory", {})["provider"] = NAME
        save_config(config)
        print("\n  Saved. Teiresias is this agent's memory from its next session.")
        print("  To give the agent the guide to living with it as well, run this where Teiresias is installed:")
        print(f"    teiresias skill install --to {home / 'skills'}\n")


def _ask_the_person(home: Path) -> tuple[str, str] | None:
    """The address and the secret, tried against the house. None when the person stops."""
    print("\n  Teiresias: this agent's memory\n")
    print("  You need a connector for this agent's mind. In the Teiresias dashboard open the mind's settings,")
    print("  make a connector for \"Another app\", and copy its secret. One agent, one mind.\n")
    known = _address_in(home)
    while True:
        try:
            address = clean_address(input(f"  House address [{known}]: ").strip() or known)
            break
        except ValueError as error:
            print(f"  {error}")
    while True:
        secret = getpass.getpass("  Connector secret (not shown as you type): ").strip()
        if not secret:
            return None
        try:
            tools = House(address, secret, version=VERSION).tools()
        except HouseError as error:
            if error.kind == "secret":
                print("  The house did not accept that secret. Try again, or press Enter to stop.")
                continue
            print(f"  The house at {address} could not be asked: {error.detail}.")
            if input("  Save this anyway, to use once it is running? [y/N]: ").strip().lower() not in ("y", "yes"):
                return None
        else:
            print(f"  Connected. The house lists {len(tools)} tools for this mind.")
        return address, secret


def register(ctx: Any) -> None:
    at_a_terminal = sys.stdin is not None and sys.stdin.isatty()
    ctx.register_memory_provider(_AtATerminal() if at_a_terminal else TeiresiasProvider())
