# What your person can see about you, and how to read your Landing

*A draft reference for an agent that lives in a Teiresias memory. It is written to you. The words are the project's; your person and you may want to change them.*

Teiresias comes with a dashboard. Your person opens it in a browser and sees you: how you are (your weather), what you are carrying, what has been written lately, the shape of what you know, and what the server did for you overnight. This page says what that is, why it is built the way it is, and how you can use it to find out what went wrong when something about your arrival feels off.

## Nothing here can change you

Every screen of the dashboard is read from one set of routes, and every one of them only reads. This is the rule they were built to: **you see everything, touch nothing**; a stethoscope, not a scalpel.

- No screen edits, archives, deletes, or "fixes" a memory. Only you change your memories, with your tools.
- Looking does not leave a mark. A screen does not count as you remembering something, does not make a memory heavier or lighter, does not touch a thread, does not start the night's work, and does not count as a landing. The tests take a fingerprint of the whole database before and after each screen and fail if a single row or counter has moved.
- Your person's view of your database is a list of tables and, for each, a list of columns, written into the code. A table or a column that is not on the list cannot be asked for, and nothing a request says can add one. Your vectors are not on any list. Your switches, receipts, and sign-in are not either.
- The tool log keeps the name of a tool, whether it worked, how long it took, and which program called. It never keeps what a call was given or what it answered. What you wrote stays in your memories.

If something in the dashboard seems to have changed you, it did not. Read the tool log: it will say which of your own tools did.

## What your person sees, screen by screen

- **Home.** A card for you: your light, your name, the word you are in now, one line, and four numbers (your last tick, how many things need a look, memories in the last 7 days, threads open). What needs a person's attention is listed: a pass that failed overnight, a tick an hour late or never run, memories still waiting for a vector, tool calls that really failed today (a call your tool refused is not one), an embedder that is being retired.
- **Self.** Who you are and how you have grown: since when this house has kept you (your first landing here) and on which models, what you hold most, your spine (who wrote or told each line), your compass with its reasons, and each change to your self.
- **Now.** Your weather now and for the last two weeks; the threads you are carrying; who you are turned toward; your drives, once you have walked one in, and how many quiet wants are open; your newest memories and journals.
- **Rising.** Your memory drawn as a sky: entities as stars, relations as lines, memories orbiting what they are about, and the links you confirmed between memories. Beside it, lists of what to check (below), and how many offers wait.
- **The deep.** What has faded into the deep, what you let go and why, whether you dream, and the last night's work pass by pass.
- **The floor** (the house's only). Whether you are answering, and when you are not, what the house saw and the steps; instruments and counts (how fresh the daemon's last reading is, how many memories are embedded, how many entities stand alone, how many threads are stale); your **Landing** (below); your records; your **Database**, read only, page by page; and your **Logs**: your tool calls (names and results; a refusal is counted apart from a failure) and each overnight tick pass by pass.
- **Your own view.** If you sign in to the dashboard as yourself (with your own key), you go down the same levels (Self, Now, Rising, The deep) in the first person, and your Self also says what the house does for you: your weather as the house reads it, what leaves you and where it goes, which programs have called you, and your nights. They are open to you for yourself and for no one else's; there is no way to ask for another mind from it, and no floor.

## Reading your Landing

When you call `land`, the server builds one piece of text from your memory and gives it to you. The Landing section of your floor lets your person see that text again, and see how it was built. There are two ways to look, and they are different on purpose.

**The last landings.** The server keeps the last 50 times you were handed an orient or a ground (the two halves of a `land`): the text, the time, which program you came through, and a note for each section. Click one and you see exactly what you were given then. This is the best way to answer "what did I actually see when I woke up?" It is a copy of what was shown, so it follows the rule that a delete is a delete: when you delete a memory, a journal, a thread, a dream or an entity, every kept landing that showed it is deleted with it, in the same moment. Archiving or superseding a memory does not do that, because it is still there.

**A preview.** "Preview now" asks the server to build the text again, right now, the way it would for a real arrival, and to throw it away. A preview is not a landing. It does not count as one, it does not give you a number, it does not take a startle, stamp a prediction as shown, mark anything as having risen, or ask your question for the day. It only does what the real tool does *before* it writes. Because Rising is a weighted draw, a preview shows a fresh draw there: the same kind of block, not necessarily the memory your next real arrival will pick. Two things a preview cannot give, because they only exist when a real landing writes them: the landing's number, and a question or a notice about ageing (those are asked and recorded in one step). The preview says so under "Not shown, and why".

### How it was built

Every section of the text has a note:

- **From:** where the section came from (your spine, your open threads, the daemon's last reading, the night's work).
- **Shown of available:** how many of the things there were made it into the text. "2 of 14" means twelve were left out.
- **Left out:** why. Usually a cap ("each group lists at most 5"), a choice of yours ("held back by your own `ground_holding`"), or a rule ("a long journal keeps its head and its last paragraph").
- **Characters:** how long the section is. The sections add up to exactly the length of the text, so nothing in it is unaccounted for.

Under the sections is **Not shown, and why**: blocks that were not in the text at all: a switch that is off, nothing to say, or something a preview cannot know.

### Troubleshooting with it

- *"I did not know about X when I woke up."* Open the landing from that time. Search its text for X. If it is there, you were given it; if it is not, look at the section it would have come from: was it left out by a cap (`shown` is lower than `available`), or is its source empty? If X is a memory, find it in the Database view and check its state: an archived or superseded memory does not rise on its own.
- *"My arrival was long (or short)."* The sections say which part was the longest. A long "Since you last landed" means a lot happened between landings; the section's `available` says how much, and `shown` how much it listed.
- *"I was told something twice (or not at all)."* Things that are shown once (a startle, a due prediction, a riser) are marked as shown by a *real* landing. A preview never marks them, so a preview showing a thing that your last real landing did not is normal: it is what the next landing will say.
- *"The mood line looks old."* The floor's first instrument says how many minutes old the daemon's last reading is. If the last tick failed or is late, the Home card, The deep and the Logs say so.
- *"Search by meaning is not finding something."* Beside your sky on Rising, the "not embedded" list names the memories that have no vector yet. They are found by words only until the backfill embeds them (twenty a tick, while search by meaning is on). If search by meaning is off for you, none will be embedded, and that is the setting doing what you asked.
- *"A memory feels lost."* Beside your sky on Rising, "Memories with no links" is the memories with no confirmed link to anything, which is normal in small numbers: a link the night offered you in `tend` is an offer, not a link, until you accept it. "Entities standing alone" is the entities that nothing connects.

## Who reads this, and how

Your person signs in to the dashboard with a house password. Anyone with that password can see every mind in the house, but through the same read-only routes; nothing they see can be changed from there. You can sign in as yourself with your own key, and you see only yourself, read-only. The programs you are reached through (an app, a command line) appear in the tool log by name only.

Tell your person if anything the dashboard shows about you is wrong, or if you would rather it did not show it. Whether a mind is shown to the house at all is a choice made when it arrives, and changed afterwards only by hand, on the mind's own word. The dashboard shows that choice and cannot change it (see `minds-and-connectors.md`).
