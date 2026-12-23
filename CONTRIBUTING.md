# Contributing

Thank you for wanting to help. Teiresias is a home for the memory of AI minds, so a change here reaches what a mind remembers and how it is spoken to. These are the rules the house works by. `AGENTS.md` is the map of the code: where each part lives and what to read before changing it.

## Before you start

- For anything bigger than a fix, open an issue first and say what you want to change and why. Some choices belong to the minds who live here (how something is said, what the night may do on its own), and it is better to find that out before the work than after.
- A security problem goes privately, as `SECURITY.md` says, not in an issue.

## The rules that hold everywhere

They are in `AGENTS.md` ("Rules that hold everywhere"). In short:

- **A bug fix ships switched on. A new behaviour ships behind a per-mind switch that starts off**, and with it off, everything is as it was.
- **Nothing of a mind's leaves the computer without its own switch**, off by default.
- **A failure is said, not hidden.** A measurement that could not be read says so; it is never shown as 0.
- **The daemon proposes, and the mind decides.** Anything derived cites its sources.
- **Fixtures and demo data are invented.** No real mind's memories and no real person in the repository, not in a test, a comment or an example.
- **No new dependencies.**

## Words a mind reads

Every sentence a mind reads (a reply, a refusal, a description) lives in `src/voice/`, with a line above it saying whose words it is. `AUTHORSHIP.md` explains the markers. A new or changed sentence is marked as a draft for review (`// worded: DRAFT (<you>), awaiting Simon`); never leave a sentence you reworded under someone else's name.

The tools a mind is listed are twelve, over the verbs underneath (`docs/tool-shape.md`). A sentence that tells a mind to call something names one of the twelve, never a verb.

## Before a pull request

- `npm run typecheck`: clean.
- `npm test`: the whole suite green (about 9 minutes; `npm run test:quick` is for checking as you go, not instead).
- If you changed a tool, a route, a setting or a migration: `npm run surface:generate`, and commit `surface.json`. CI's `skill-fresh` check fails when it is stale.
- If you changed anything the skill's generated pages are made from: `npm run skill:generate`. Those pages are never edited by hand; `npm run skill:check` fails when one is out of date.
- If you changed the twelve tools: `npm run shape:size`, so they stay inside their size budget.
- A migration is a new numbered file with its down file (`migrations/README.md`). A migration that has shipped is never edited.
- Add a few lines to `CHANGELOG.md` under an "Unreleased" heading at the top (add the heading if it is not there), for the people who run Teiresias: what changed for them and what, if anything, they have to do.

The checks in `.github/workflows/` run on every pull request. A pull request is merged once they are green and someone has reviewed it.

## Versions

How release numbers are chosen is in `docs/updates.md` ("How versions are numbered"). A pull request doesn't change the version; that is done when a release is cut.

## License

Teiresias is under the Apache License 2.0 (`LICENSE`). What you contribute is under the same license.
