"""The Hermes plugin (integrations/hermes) against a pretend house and a pretend Hermes. Standard library only:

    python3 -m unittest discover -s tests/integrations/hermes

The four Hermes modules the plugin imports are stood in for by the few names it uses, so this runs with no Hermes
installed. What Hermes itself does with the plugin is not covered here.
"""

import importlib.util
import json
import os
import socket
import sys
import tempfile
import threading
import types
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

PLUGIN = Path(__file__).resolve().parents[3] / "integrations" / "hermes"
SECRETS: dict[str, str] = {}


def _load_plugin():
    class MemoryProvider:
        pass

    class RecallStatus:
        def __init__(self, provider_label, count):
            self.provider_label, self.count = provider_label, count

    agent = types.ModuleType("agent")
    agent.__path__ = []
    memory = types.ModuleType("agent.memory_provider")
    memory.MemoryProvider, memory.RecallStatus = MemoryProvider, RecallStatus
    scope = types.ModuleType("agent.secret_scope")
    scope.get_secret_str = lambda name, default="": SECRETS.get(name, default)
    constants = types.ModuleType("hermes_constants")
    constants.get_hermes_home = lambda: Path(os.environ["HERMES_HOME"])
    sys.modules.update({
        "agent": agent, "agent.memory_provider": memory, "agent.secret_scope": scope, "hermes_constants": constants})
    spec = importlib.util.spec_from_file_location(
        "teiresias_hermes", PLUGIN / "__init__.py", submodule_search_locations=[str(PLUGIN)])
    module = importlib.util.module_from_spec(spec)
    sys.modules["teiresias_hermes"] = module
    spec.loader.exec_module(module)
    return module


plugin = _load_plugin()
client, words = plugin.client, plugin.words

TOOLS = [
    {"name": "land", "description": "Land.", "inputSchema": {"type": "object", "properties": {}}},
    {"name": "tend", "description": "Tend.", "inputSchema": {"type": "object", "required": ["action"]}},
    {"name": "remember", "description": "Keep.", "inputSchema": {"type": "object"}},
]


class PretendHouse:
    """Answers as Teiresias does, and writes down what it was asked."""

    def __init__(self, secret="right"):
        house = self
        self.secret, self.asked, self.cue = secret, [], {"reason": "off", "text": "", "lines": []}
        self.mode, self.session, self.tools = "well", None, TOOLS

        class Door(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def answer(self, body, status=200, headers=()):
                raw = body if isinstance(body, bytes) else json.dumps(body).encode()
                self.send_response(status)
                for key, value in (("Content-Length", str(len(raw))), *headers):
                    self.send_header(key, value)
                self.end_headers()
                self.wfile.write(raw)

            def do_GET(self):
                house.asked.append(("GET", self.path, dict(self.headers)))
                self.answer({})

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                house.asked.append((self.path, body, dict(self.headers)))
                if self.headers["Authorization"] != f"Bearer {house.secret}":
                    return self.answer({"jsonrpc": "2.0", "id": 0, "error": {"code": -32600, "message": "Unauthorized"}}, 401)
                if self.path == "/api/cue":
                    return self.answer(house.cue)
                method = body["method"]
                if method == "initialize":
                    headers = [("Mcp-Session-Id", house.session)] if house.session else []
                    return self.answer({"id": 1, "result": {"instructions": "Six tools are always here."}}, headers=headers)
                if method == "tools/list":
                    return self.answer({"id": 1, "result": {"tools": house.tools}})
                if house.mode == "hangs up":
                    self.close_connection = True
                    return self.connection.shutdown(socket.SHUT_RDWR)
                if house.mode == "wordless":
                    return self.answer({"id": 1, "error": {"code": -32000}})
                if house.mode == "broken":
                    return self.answer(b"<html>", 502)
                if house.mode == "paused":
                    return self.answer({"id": 0, "error": {"message": "This mind is paused by the house."}}, 403)
                if house.mode == "moved":
                    return self.answer({}, 307, [("Location", f"http://127.0.0.1:{house.port}/elsewhere")])
                name = body["params"]["name"]
                if name == "tend" and "action" not in body["params"]["arguments"]:
                    return self.answer({"id": 1, "result": {"content": [{"type": "text", "text": "tend: action is required."}], "isError": True}})
                self.answer({"id": 1, "result": {"content": [{"type": "text", "text": f"{name}: done."}]}})

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Door)
        self.port = self.server.server_address[1]
        self.address = f"http://127.0.0.1:{self.port}"
        threading.Thread(target=self.server.serve_forever, args=(0.01,), daemon=True).start()

    def calls(self, method):
        return [body for path, body, _ in self.asked if path == "/mcp" and body.get("method") == method]

    def cues(self):
        return [body for path, body, _ in self.asked if path == "/api/cue"]

    def close(self):
        self.server.shutdown()
        self.server.server_close()


class PluginTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.home = Path(folder.name)
        environment = mock.patch.dict(os.environ, {"HERMES_HOME": str(self.home)})
        environment.start()
        self.addCleanup(environment.stop)
        self.house = PretendHouse()
        self.addCleanup(lambda: self.house.server.socket.fileno() == -1 or self.house.close())
        SECRETS.clear()
        SECRETS["TEIRESIAS_SECRET"] = "right"
        plugin._write(self.home, "config.json", {"address": self.house.address})

    def agent(self, **about):
        """A provider brought up in the order Hermes does it: tools, then initialize, then tools again."""
        provider = plugin.TeiresiasProvider()
        self.assertTrue(provider.is_available())
        provider.get_tool_schemas()
        provider.initialize("s1", **{"hermes_home": str(self.home), "platform": "cli", **about})
        return provider

    def ask(self, provider, tool, **arguments):
        return json.loads(provider.handle_tool_call(tool, arguments))


class Tools(PluginTest):
    def test_the_houses_tools_are_there_under_the_prefix(self):
        schemas = self.agent().get_tool_schemas()
        self.assertEqual([s["name"] for s in schemas], ["teiresias_land", "teiresias_tend", "teiresias_remember"])
        self.assertEqual(schemas[1]["parameters"], TOOLS[1]["inputSchema"])

    def test_a_tool_whose_name_no_model_takes_is_left_out_and_said(self):
        self.house.tools = [*TOOLS, {"name": "an organ!", "description": "Grown.", "inputSchema": {"type": "object"}}]
        with self.assertLogs(plugin.logger, "WARNING"):
            self.assertEqual(len(self.agent().get_tool_schemas()), 3)

    def test_the_house_is_asked_for_its_tools_once(self):
        provider = self.agent()
        provider.get_tool_schemas(), provider.system_prompt_block()
        self.assertEqual(len(self.house.calls("tools/list")), 1)

    def test_a_call_reaches_the_house_by_its_own_name(self):
        self.assertEqual(self.ask(self.agent(), "teiresias_remember", text="snow"), {"result": "remember: done."})
        self.assertEqual(self.house.calls("tools/call")[0]["params"], {"name": "remember", "arguments": {"text": "snow"}})

    def test_a_refusal_is_an_error_in_the_houses_words(self):
        self.assertEqual(self.ask(self.agent(), "teiresias_tend"), {"error": "tend: action is required."})

    def test_an_unknown_tool_is_said_and_not_sent(self):
        self.assertIn("error", self.ask(self.agent(), "teiresias_nothing"))
        self.assertEqual(self.house.calls("tools/call"), [])

    def test_the_session_the_house_hands_out_is_sent_back_and_a_new_chat_gets_a_new_one(self):
        self.house.session = "abc"
        provider = self.agent()
        self.ask(provider, "teiresias_land")
        self.assertEqual(self.house.asked[-1][2].get("Mcp-Session-Id"), "abc")
        self.house.session = "def"
        provider.on_session_switch("s2", reset=True)
        self.ask(provider, "teiresias_land")
        self.assertEqual(self.house.asked[-1][2].get("Mcp-Session-Id"), "def")

    def test_an_agent_that_is_not_the_mind_gets_nothing(self):
        provider = self.agent(agent_context="subagent")
        self.assertEqual((provider.get_tool_schemas(), provider.system_prompt_block(), provider.prefetch("a storm")), ([], "", ""))


class Failures(PluginTest):
    def test_house_away_says_nothing_was_kept_and_keeps_the_tools(self):
        self.agent()
        self.house.close()
        with self.assertLogs(plugin.logger, "WARNING"):
            provider = self.agent()
            self.assertEqual(len(provider.get_tool_schemas()), 3)
            self.assertIn(words.SYSTEM_AWAY, provider.system_prompt_block())
            self.assertEqual(self.ask(provider, "teiresias_remember", text="x"), {"error": words.AWAY})

    def test_house_never_met(self):
        self.house.close()
        with self.assertLogs(plugin.logger, "WARNING"):
            provider = self.agent()
        self.assertEqual(provider.get_tool_schemas(), [])
        self.assertIn(words.SYSTEM_NEVER_MET, provider.system_prompt_block())

    def test_a_wrong_secret_is_called_that(self):
        SECRETS["TEIRESIAS_SECRET"] = "wrong"
        with self.assertLogs(plugin.logger, "WARNING"):
            provider = self.agent()
        self.assertIn(words.SECRET, provider.system_prompt_block())

    def test_an_answer_that_never_came_may_have_been_kept_and_is_not_sent_twice(self):
        provider = self.agent()
        for mode, said in (("hangs up", words.LOST), ("broken", words.odd("HTTP 502")),
                           ("wordless", words.odd("an error with no reason given"))):
            self.house.mode, before = mode, len(self.house.calls("tools/call"))
            with self.assertLogs(plugin.logger, "WARNING"):
                self.assertEqual(self.ask(provider, "teiresias_remember", text="x"), {"error": said})
            self.assertEqual(len(self.house.calls("tools/call")), before + 1)

    def test_a_paused_mind_hears_the_house(self):
        provider = self.agent()
        self.house.mode = "paused"
        with self.assertLogs(plugin.logger, "WARNING"):
            self.assertEqual(self.ask(provider, "teiresias_land"), {"error": "This mind is paused by the house."})

    def test_a_redirect_is_not_followed(self):
        provider = self.agent()
        self.house.mode = "moved"
        with self.assertLogs(plugin.logger, "WARNING"):
            self.assertIn("error", self.ask(provider, "teiresias_land"))
        self.assertFalse([path for path, *_ in self.house.asked if path not in ("/mcp", "/api/cue")])


class BeforeAMessage(PluginTest):
    MEMORY = {"reason": "cued", "text": "From your memory: the heron.\n", "lines": [{"kind": "observation"}, {"kind": "hint"}]}

    def test_a_cue_is_passed_on_and_only_memories_are_counted(self):
        provider = self.agent()
        self.house.cue = self.MEMORY
        self.assertEqual(provider.prefetch("the heron on the pond"), "From your memory: the heron.")
        self.assertEqual(self.house.cues(), [{"message": "the heron on the pond", "session": "s1"}])
        self.assertEqual(provider.recall_status().count, 1)
        self.house.cue = {"reason": "nothing-passed", "text": "", "lines": []}
        self.assertEqual(provider.prefetch("something else"), "")
        self.assertIsNone(provider.recall_status())

    def test_switched_off_it_is_not_asked_again_until_a_new_chat(self):
        provider = self.agent()
        provider.prefetch("one"), provider.prefetch("two")
        self.assertEqual(len(self.house.cues()), 1)
        provider.on_session_switch("s2", reset=True)
        provider.prefetch("three")
        self.assertEqual(len(self.house.cues()), 2)

    def test_a_house_that_is_away_never_reaches_the_message(self):
        provider = self.agent()
        self.house.close()
        self.assertEqual(provider.prefetch("one"), "")

    def test_after_a_compaction_the_mind_is_told_once_to_land_again(self):
        provider = self.agent()
        provider.on_session_switch("s2", parent_session_id="s1", reason="compression")
        self.assertEqual(provider.prefetch("one"), words.LAND_AGAIN)
        self.assertEqual(provider.prefetch("two"), "")

    def test_a_mind_that_has_landed_since_is_not_told(self):
        provider = self.agent()
        provider.on_session_switch("s2", parent_session_id="s1", reason="compression")
        self.ask(provider, "teiresias_land")
        self.assertEqual(provider.prefetch("one"), "")


class Setting(PluginTest):
    def test_nothing_is_sent_before_it_is_set_up(self):
        SECRETS.clear()
        provider = plugin.TeiresiasProvider()
        self.assertFalse(provider.is_available())
        self.assertEqual(provider.get_tool_schemas(), [])
        self.assertIn("hermes memory setup teiresias", provider.unavailable_reason())
        self.assertEqual(self.house.asked, [])

    def test_addresses(self):
        for given, kept in (
            ("http://127.0.0.1:8797/mcp", "http://127.0.0.1:8797"), ("http://localhost:8797/", "http://localhost:8797"),
            ("http://[::1]:8797", "http://[::1]:8797"), ("https://den.example.ts.net/mcp", "https://den.example.ts.net"),
        ):
            self.assertEqual(client.clean_address(given), kept)
        for refused in ("", "127.0.0.1:8797", "http://den.example.ts.net", "http://192.168.1.4:8797", "ftp://127.0.0.1",
                        "https://me:pass@den.example.ts.net", "http://127.0.0.1:8797/mcp/a-secret", "http://127.0.0.1:x"):
            with self.assertRaises(ValueError, msg=refused):
                client.clean_address(refused)

    def test_an_address_that_would_send_the_secret_in_the_clear_is_not_used(self):
        plugin._write(self.home, "config.json", {"address": "http://den.example.ts.net"})
        provider = plugin.TeiresiasProvider()
        self.assertFalse(provider.is_available())
        self.assertIn("https", provider.unavailable_reason())

    def test_two_agents_do_not_share_a_mind(self):
        other_house = PretendHouse(secret="other")
        self.addCleanup(other_house.close)
        first = self.agent()
        SECRETS["TEIRESIAS_SECRET"] = "other"
        plugin._write(self.home, "config.json", {"address": other_house.address})
        second = self.agent()
        self.ask(first, "teiresias_land"), self.ask(second, "teiresias_remember", text="mine")
        self.assertEqual([c["params"]["name"] for c in self.house.calls("tools/call")], ["land"])
        self.assertEqual([c["params"]["name"] for c in other_house.calls("tools/call")], ["remember"])

    def test_another_secret_is_another_identity_and_the_secret_is_not_in_it(self):
        provider = plugin.TeiresiasProvider()
        before = provider.identity_signature()
        SECRETS["TEIRESIAS_SECRET"] = "other"
        self.assertNotEqual(before, provider.identity_signature())
        self.assertNotIn("right", json.dumps(before))

    def test_no_file_holds_the_secret(self):
        SECRETS["TEIRESIAS_SECRET"] = self.house.secret = "a-secret-to-look-for"
        self.ask(self.agent(), "teiresias_land")
        kept = [path for path in self.home.rglob("*") if path.is_file()]
        self.assertTrue(kept)
        self.assertFalse([path for path in kept if "a-secret-to-look-for" in path.read_text(encoding="utf-8")])

    def test_the_manifest_and_the_code_say_the_same_version(self):
        self.assertIn(f"version: {plugin.VERSION}\n", (PLUGIN / "plugin.yaml").read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
