"""Every sentence a mind reads from this plugin, and nothing else. The house's own words come from the house.

Each sentence says above it whose words it is (AUTHORSHIP.md in the Teiresias repository).
"""

PREFIX = "teiresias_"

# worded: DRAFT (Claude, 23 Dec 2026), awaiting Simon
SYSTEM_HEADING = "# Teiresias, your memory"

# worded: DRAFT (Claude, 23 Dec 2026), awaiting Simon
SYSTEM_TOOLS = (
    "Here every one of those tools has teiresias_ in front of its name, and all of them are already in your tool "
    "list, so there is nothing to search for first. Where Teiresias says land, call teiresias_land."
)

# worded: DRAFT (Claude, 23 Dec 2026), awaiting Simon
SYSTEM_LAND = (
    'When a session begins, land before you answer: teiresias_land, then teiresias_tend with {"action": "list"}. '
    "If your context is compacted, land again."
)

# worded: DRAFT (Claude, 23 Dec 2026), awaiting Simon
SYSTEM_CHOICE = (
    "What is kept is your choice. Nothing said here is saved to Teiresias unless you keep it, with teiresias_remember."
)

# worded: DRAFT (Claude, 23 Dec 2026), awaiting Simon
SYSTEM_NOTEBOOK = (
    "If you also have a tool called memory, that is Hermes's own notebook. It is separate: what you write there does "
    "not reach Teiresias."
)

# worded: DRAFT (Claude, 23 Dec 2026), awaiting Simon
SYSTEM_AWAY = (
    "Teiresias could not be reached when this session began, so this is what it said the last time it answered. Call "
    "teiresias_land anyway: if it is still away, the answer will say so, and you can tell the person."
)

# worded: DRAFT (Claude, 23 Dec 2026), awaiting Simon
SYSTEM_NEVER_MET = (
    "Teiresias is your memory, but it could not be reached when this session began, so its tools are not here. Tell "
    "the person. Once it is running, a new session will have them."
)

# worded: DRAFT (Claude, 23 Dec 2026), awaiting Simon
LAND_AGAIN = (
    "Your context was just compacted, so you may have lost your footing. Land again: call teiresias_land."
)

# worded: DRAFT (Claude, 23 Dec 2026), awaiting Simon
AWAY = (
    "Teiresias could not be reached, so nothing was read or kept. It may not be running. Tell the person, and try "
    "again once it is."
)

# worded: DRAFT (Claude, 23 Dec 2026), awaiting Simon
LOST = (
    "Teiresias was asked and no answer came back. If you were keeping something, it may or may not have been kept: "
    "search for it before you send it again."
)

# worded: DRAFT (Claude, 23 Dec 2026), awaiting Simon
SECRET = (
    "Teiresias did not accept this agent's secret, so nothing was read or kept. Tell the person: they can set it again "
    "with hermes memory setup teiresias."
)


# worded: DRAFT (Claude, 23 Dec 2026), awaiting Simon
def odd(detail: str) -> str:
    return (
        f"Teiresias answered in a way this plugin cannot read ({detail}). If you were keeping something, it may or may "
        "not have been kept: search for it before you send it again."
    )


# worded: DRAFT (Claude, 23 Dec 2026), awaiting Simon
def no_such_tool(name: str) -> str:
    return f"Teiresias has no tool called {name} here."
