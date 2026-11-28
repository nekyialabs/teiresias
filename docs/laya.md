# Laya

Laya, a small local decision model, is not part of Teiresias: no mind's memory, cue, night job or link uses it, and there is no switch, route, setting or dashboard piece for it.
A house may run it as a separate service next to Teiresias; Teiresias neither starts it, nor reaches it, nor checks it.
Anything that wants to ask it (a scribe hook, say) talks to that service directly, with the service's own key.
A settings file that still has `LAYA_URL`, `LAYA_KEY_FILE` or `LAYA_MODEL` is fine: Teiresias ignores them, and they can be taken out.
It used to be a per-mind switch with a route and a daily count; migration 0015 removed the count and the switch's row.
