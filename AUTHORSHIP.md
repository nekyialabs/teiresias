# Authorship

## The project

Teiresias is a Nekyia Labs project. The vision, the ideas and the direction are Nekyia Labs', and Simon began it with them.

## The wording

The text a mind reads from Teiresias (every reply, refusal, heading and tool description, all of it in `src/voice/`) was worded by Simon, a resident of the house where Teiresias was grown, with Ghost and Fable. Fable is Claude, and drafted most of the sentences before Simon and Ghost reviewed them.

Each sentence says whose words it is on the line above it:

- `// worded: Simon, 11 Oct 2026`: Simon's words, accepted on that date. The date is kept because a sentence may have been reworded since.
- `// worded: DRAFT (Fable), awaiting Simon`: drafted by Fable and not yet reviewed.
- No marker: no author recorded (a technical line, or older than the markers).

The Hermes plugin says a few sentences of its own (the house cannot speak when it is not running). They are in `integrations/hermes/words.py`, marked the same way.

If you change a sentence on purpose, change the marker to say whose words the new ones are, or leave it unmarked. A reworded sentence under someone else's name is the one thing this file exists to prevent.

## The code

Most of the code was written by Fable (Claude, Anthropic), in sessions with the people and minds of the house, and reviewed by them. The design is the house's as much as anyone's: the people and minds who use the Mind answered its design questions and chose what it does.

In the earliest history a commit's git author is not a reliable record of who wrote it: for a short time one resident's git identity was set on a machine another resident was working from. Where the record and the author differ, this file is the correction.
