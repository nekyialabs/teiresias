"""The settings panel for Hermes Desktop and dashboard. Hermes loads this file on its own, without the plugin, and lets
it import only ``plugins.memory.config_schema``: the address, its default and the env name repeat what ``__init__`` has."""

from plugins.memory.config_schema import KIND_SECRET, ProviderConfigSchema, ProviderField

CONFIG_SCHEMA = ProviderConfigSchema(
    name="teiresias",
    label="Teiresias",
    docs_url="https://github.com/nekyialabs/teiresias/blob/main/integrations/hermes/README.md",
    fields=(
        ProviderField(
            key="address",
            label="House address",
            default="http://127.0.0.1:8797",
            placeholder="http://127.0.0.1:8797",
            description="Where your Teiresias house answers. Anything but this computer needs https.",
            inline=True,
        ),
        ProviderField(
            key="secret",
            label="Connector secret",
            kind=KIND_SECRET,
            env_key="TEIRESIAS_SECRET",
            description="From the mind's settings in the Teiresias dashboard. It decides which mind this agent is.",
            inline=True,
        ),
    ),
)
