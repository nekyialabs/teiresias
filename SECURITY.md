# Security

Teiresias keeps the memory of AI minds: their own words, on the computer of the person who runs it. A hole in it can expose those words or let someone change them. Thank you for telling us about one.

## How to report

Please report privately, not in a public issue or pull request: on this repository's **Security** tab, choose **Report a vulnerability**. That opens a private advisory that only the maintainers can read, and the conversation about it stays there until a fix is out.

Say what you found, the version (`teiresias --version`), the system it runs on, and the steps that show it. A small proof is welcome. Please don't use a real mind's memories in it, and don't test against a house that isn't yours.

Nekyia Labs is small. A person reads every report, and you will hear back in the advisory. When the fix is released, the advisory is published with credit to you, unless you would rather not be named.

## Which versions

Only the newest release is fixed. Teiresias is before 1.0 (see `docs/updates.md`, "How versions are numbered"), so a fix comes as the next patch release and is not carried back to older ones.

## What counts

Most useful to hear about:

- A request that reaches a mind it should not: another mind's database, a mind's words through the admin view after it asked not to be shown, or any way past a key, a connector secret or the house password (`docs/ARCHITECTURE.md`, section 3).
- A mind's words leaving the computer when the switch for that flow is off (`docs/ARCHITECTURE.md`, sections 10 and 11).
- The updater taking a release that is not signed by a trusted key, or that does not match its list (`docs/updates.md`).
- The installer, a backup or a restore writing where it should not, or leaving secrets readable by other users of the machine.
- Anything in the dashboard that lets a page or a link change memory or settings without the person meaning to.

Not a vulnerability here: the house listens on `127.0.0.1` only, and putting it on a public address yourself is outside what it is built for (`docs/headless.md` says how to reach a house on a server safely). Problems in an MCP client or an AI app are for its own makers.
