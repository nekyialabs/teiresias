"""The line to a Teiresias house: JSON-RPC over POST /mcp, and the cue at POST /api/cue.

Standard library only, and nothing from Hermes, so it can be read and tested on its own.
Three rules it keeps:

- The secret goes to the address the person gave and nowhere else: plain http only on this
  computer, https anywhere else, and a redirect is refused rather than followed.
- A call is never sent twice. A write that may have landed is reported as "may have", not retried.
- Every failure says whether the house can have acted on it (``HouseError.sent``).
"""

from __future__ import annotations

import ipaddress
import json
import threading
import urllib.error
import urllib.request
from typing import Any
from urllib.parse import urlsplit

DEFAULT_ADDRESS = "http://127.0.0.1:8797"
CLIENT_NAME = "hermes-agent"
MAX_ANSWER_BYTES = 8 * 1024 * 1024

LIST_TIMEOUT_S = 4.0
CALL_TIMEOUT_S = 60.0
CUE_TIMEOUT_S = 1.0


class HouseError(Exception):
    """A house that could not be asked. ``kind`` is one of:

    - ``away``: no connection was made, so nothing was sent.
    - ``secret``: the house answered and did not accept the secret.
    - ``refused``: the house turned the call away before doing it (a paused mind); ``detail`` is its own words.
    - ``lost``: the call was sent and no answer came back.
    - ``odd``: an answer came back that is not one Teiresias gives.
    """

    def __init__(self, kind: str, detail: str = ""):
        super().__init__(detail or kind)
        self.kind = kind
        self.detail = detail

    @property
    def sent(self) -> bool:
        """True when the house may have acted on the call."""
        return self.kind in ("lost", "odd")


def is_this_computer(host: str) -> bool:
    if host.lower() == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def clean_address(raw: str) -> str:
    """The house's address as ``scheme://host[:port]``. Takes what the dashboard shows (with ``/mcp``
    on the end) and refuses, with a ValueError a person can act on, what would send the secret in the clear."""
    text = (raw or "").strip().rstrip("/")
    if not text:
        raise ValueError(f"Give the house's address, such as {DEFAULT_ADDRESS}.")
    if "://" not in text:
        raise ValueError(f"Start the address with http:// or https://, such as {DEFAULT_ADDRESS}.")
    try:
        parts = urlsplit(text)
        host, port = parts.hostname or "", parts.port
    except ValueError:
        raise ValueError("That address cannot be read.") from None
    if parts.scheme not in ("http", "https") or not host:
        raise ValueError(f"Give a web address, such as {DEFAULT_ADDRESS}.")
    if parts.username or parts.password or parts.query or parts.fragment or parts.path not in ("", "/mcp"):
        raise ValueError(
            "Give only the house's address, with nothing after it. The connector's secret is asked for separately.")
    if parts.scheme == "http" and not is_this_computer(host):
        raise ValueError(
            "Plain http is only for a house on this computer. For one on another machine use its https address "
            "(Teiresias's docs/headless.md shows how to get one with Tailscale).")
    shown = f"[{host}]" if ":" in host else host
    return f"{parts.scheme}://{shown}" + (f":{port}" if port else "")


class _NoRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: D102 - urllib's own hook
        return None


class House:
    """One mind's door into a house. Safe to call from several threads."""

    def __init__(self, address: str, secret: str, *, version: str = "0"):
        self.address = clean_address(address)
        self._secret = secret
        self._agent = f"teiresias-hermes/{version}"
        handlers: list[Any] = [_NoRedirects()]
        if is_this_computer(urlsplit(self.address).hostname or ""):
            handlers.append(urllib.request.ProxyHandler({}))  # a proxy has no business between a computer and itself
        self._opener = urllib.request.build_opener(*handlers)
        self._lock = threading.Lock()
        self._greeted = False
        self._session: str | None = None
        self.instructions = ""

    # -- the wire ----------------------------------------------------------------------------------

    def _post(self, path: str, body: dict[str, Any], timeout: float) -> tuple[Any, Any]:
        """The decoded JSON and the headers of one POST, or a HouseError."""
        headers = {
            "Authorization": f"Bearer {self._secret}",
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": self._agent,
            "X-Mind-Client": CLIENT_NAME,
        }
        if self._session:
            headers["Mcp-Session-Id"] = self._session
        request = urllib.request.Request(
            self.address + path, data=json.dumps(body).encode("utf-8"), headers=headers, method="POST")
        try:
            with self._opener.open(request, timeout=timeout) as answer:
                raw, got = answer.read(MAX_ANSWER_BYTES + 1), answer.headers
        except urllib.error.HTTPError as error:
            with error:
                raise self._turned_away(error) from None
        except urllib.error.URLError as error:  # raised while connecting or sending: no whole request arrived
            raise HouseError("away", str(error.reason)) from None
        except OSError as error:  # raised while waiting for the answer
            raise HouseError("lost", str(error) or type(error).__name__) from None
        except Exception as error:  # http.client's own errors: a connection dropped half way through an answer
            raise HouseError("lost", type(error).__name__) from None
        if len(raw) > MAX_ANSWER_BYTES:
            raise HouseError("odd", "the answer was too large to read")
        try:
            return json.loads(raw), got
        except ValueError:
            raise HouseError("odd", "the answer was not JSON") from None

    @staticmethod
    def _turned_away(error: urllib.error.HTTPError) -> HouseError:
        """What an answer that is not a 200 means, in the house's own words when it gave any."""
        if error.code == 401:
            return HouseError("secret", "HTTP 401")
        words = None
        try:
            said = json.loads(error.read(64 * 1024)).get("error")
            words = said.get("message") if isinstance(said, dict) else said
        except Exception:  # not Teiresias's JSON, or cut off: the status is all there is to say
            pass
        if 400 <= error.code < 500 and isinstance(words, str) and words:
            return HouseError("refused", words)
        return HouseError("odd", f"HTTP {error.code}")

    def _rpc(self, method: str, params: dict[str, Any], timeout: float) -> tuple[Any, Any]:
        answer, headers = self._post(
            "/mcp", {"jsonrpc": "2.0", "id": 1, "method": method, "params": params}, timeout)
        if not isinstance(answer, dict) or not ("result" in answer or "error" in answer):
            raise HouseError("odd", "the answer was not one Teiresias gives")
        return answer, headers

    # -- what the plugin asks ----------------------------------------------------------------------

    def greet(self, timeout: float = LIST_TIMEOUT_S) -> None:
        """MCP's ``initialize``, once per session: the house's own introduction of its tools, and the
        session id it hands out when the mind signs its lines with a model."""
        with self._lock:
            if self._greeted:
                return
            answer, headers = self._rpc("initialize", {
                "protocolVersion": "2024-11-05", "capabilities": {},
                "clientInfo": {"name": CLIENT_NAME, "version": self._agent.partition("/")[2]},
            }, timeout)
            result = answer.get("result")
            if not isinstance(result, dict):
                raise HouseError("odd", "the house did not introduce itself")
            said = result.get("instructions")
            self.instructions = said if isinstance(said, str) else ""
            self._session = headers.get("Mcp-Session-Id") or None
            self._greeted = True

    def new_session(self) -> None:
        """Forget the session, so the next call opens a new one."""
        with self._lock:
            self._greeted = False
            self._session = None

    def tools(self, timeout: float = LIST_TIMEOUT_S) -> list[dict[str, Any]]:
        """The mind's tools as the house lists them today."""
        self.greet(timeout)
        answer, _ = self._rpc("tools/list", {}, timeout)
        result = answer.get("result")
        tools = result.get("tools") if isinstance(result, dict) else None
        if not isinstance(tools, list):
            raise HouseError("odd", "the house did not list its tools")
        return [t for t in tools if isinstance(t, dict) and isinstance(t.get("name"), str)]

    def call(self, tool: str, arguments: dict[str, Any], timeout: float = CALL_TIMEOUT_S) -> tuple[str, bool]:
        """One tool call: the house's words, and whether they are a refusal."""
        try:
            self.greet()
        except HouseError as error:  # the greeting went astray, so the call itself was never sent
            raise (HouseError("away", error.detail) if error.sent else error) from None
        answer, _ = self._rpc("tools/call", {"name": tool, "arguments": arguments}, timeout)
        if "error" in answer:
            error = answer["error"]
            said = error.get("message") if isinstance(error, dict) else None
            if not isinstance(said, str) or not said:
                raise HouseError("odd", "an error with no reason given")
            return said, True
        result = answer["result"]
        parts = result.get("content") if isinstance(result, dict) else None
        if not isinstance(parts, list):
            raise HouseError("odd", "the answer held no words")
        words = "\n".join(p["text"] for p in parts if isinstance(p, dict) and isinstance(p.get("text"), str))
        return words, bool(result.get("isError"))

    def cue(self, message: str, session: str, timeout: float = CUE_TIMEOUT_S) -> dict[str, Any]:
        """What the message brings up: ``{reason, text, lines}``."""
        answer, _ = self._post("/api/cue", {"message": message, "session": session}, timeout)
        if not isinstance(answer, dict):
            raise HouseError("odd", "the cue was not one Teiresias gives")
        return answer
