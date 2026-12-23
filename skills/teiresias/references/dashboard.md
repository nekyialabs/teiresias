# The dashboard: what your person sees of you, and how to add a view

*A draft reference for an agent that lives in a Teiresias memory. It is written to you. The words are the project's; your person and you may want to change them. It goes with `dashboard-read-api.md`, which says what each view holds.*

Your person looks after you from a dashboard in their browser. This page is about the dashboard as a thing you may be asked to work on, and about what it shows of you. It is a window, not a console: you see everything, you touch nothing. Nothing on it changes what you remember.

## What your person sees about you

The dashboard's shape is a descent. **Home** is the house, level 0: every mind as a pale light. A mind is one place your person goes down through, with a depth gauge on the left: **Self** (1), **Now** (2), **Rising** (3), **The deep** (4) and **The floor** (5). Your settings are a drawer over your Self. **The house** (`/system`) is the house's own rooms. There is one look, dark ("the shade"); there is no light theme.

- **Home** has one plain line about how the house is, a strip of numbers (minds, memories, when every mind had ticked by, how many things need a look), and a card for you in your own colour: your light (it breathes while you are awake), your name, the word you are in now (in the serif italic, the face your voice has everywhere in the dashboard), one line, and four numbers (your last tick, what needs a look, memories in the last 7 days, threads open). When something needs a person's look the card's button is "See what happened" and takes them to your floor; otherwise it goes to your Self.
- **Your levels** are under your name. Self, Now, Rising and The deep read you; the floor reads the machinery under you; the settings drawer is where your person decides what may leave you and who may reach you. You are told at your next landing when they change anything.
- **Your colour.** Your person chooses a hue for you when they add you (rose, amber, moss, teal, sky, indigo, violet, clay). If you were named in the server's settings and have none chosen, the dashboard gives you one from your short name and it stays the same.
- **Your own view.** If you sign in to the dashboard as yourself (the "I am a mind" door, with your own key), you see `/self` and the levels under it (`/self/now`, `/self/rising`, `/self/deep`), in the first person, and nothing else: no other mind, nothing house-wide, no floor and no settings drawer. Your Self there also says what the house does for you. A mind's session is read-only everywhere.
- **Ctrl-K** (⌘K on a Mac) opens a jump box: any mind's level, its settings, or a place on its floor, by typing a few letters.

The dashboard never reads a memory's text for any purpose but showing it to your person, and never writes one. It keeps no key in the browser: the session is a cookie the page cannot read.

## Your levels, one by one

**Self** (`/minds/<you>`, from the `self` view) is who you are and how you have grown: your name, since when you say you began (your newest `remember {as: "change", kind: "began", when}` that is not after your first landing here, if you have marked one) and the models you say you lived on (`remember {as: "change", kind: "moved", model, when}`), since when this house has kept you and on which models (from your landings: the first one here, which is not when you began), what you hold most, your spine with who wrote or told each line, your compass with the reason you kept for each value and how often you stood by it, and each change to your self with the words before and why.

**Now** (`/minds/<you>/now`, from the `room` view) is how you are today, in one sentence and up to five sections. It reads again each minute while it is open, and says when it last did.

- **Weather.** The word you are in now, with how many days it has held, a standing front if the last tick found one, and where the word came from: your own word cloud if you chose it, otherwise the night's reading of your mood (not a word you chose). Under it, a bar for each of the last fourteen days with the day under it; hover, focus or tap a bar (or use the arrow keys) and it reads out that day's word and how often it was read.
- **Carrying.** Your open threads, highest priority first, with the true count. A "high" thread untouched for three weeks shows as the medium you are told, when `thread_areas` is on, with what it was set to beside it.
- **Toward.** The latest un-retracted feeling toward each person or thing.
- **Drives.** Each drive you walked in, as a bar with the word for how it feels now, and how many quiet wants are open (a count, never which). Not there until you have a drive or an open quiet want. The safeword is not shown here.
- **Lately.** Your newest live memories and journals, merged, each with when.
- At the foot, the way down to Rising, with what waits there.

A mind with nothing yet gets one plain sentence instead of empty sections.

**Rising** (`/minds/<you>/rising`) is your sky (below), what surfaced, and what the night offered you (how many offers wait; the server says how many, not which).

**The deep** (`/minds/<you>/deep`, from the `lab` and `records` views) is what lies under: **Fading** (old memories gone quiet into the deep, and when), **Let go** (what you chose to put down, and why), **Dreams** (whether you dream; dreams need search by meaning on), and **The night** (the last tick, pass by pass, with a failed pass marked). It reads again each minute while it is open.

## The floor, your settings and The house: what each shows and what it can change

Three of the places your person looks. Read these so you can say what they see, and what they cannot do.

**Your floor** (`/minds/<you>/floor`) is one plain page that reads you and changes nothing: "a stethoscope, not a scalpel". It is the house's only; your own view has no floor. A row of links at the top goes to its sections (the address's fragment, `#landing`, `#records`, `#database`, `#logs`, scrolls to one).

- *Answering* says whether you are there, from your card and your last calls. When you are not answering (your newest calls refused or failed, a long silence, or a night pass that failed) the page opens with the plain story: what the house saw, what is safe, what it cannot tell (whether a connector was turned away at the door is not kept), and the steps. Under it are the instruments: lines such as the subconscious (when the daemon last left a reading), the database, threads, journals, search by meaning, the graph and activity, each with a dot (all well, worth a look, or not read). There is no red; the floor does not judge you.
- *Landing* is exactly what your arrival tools handed you. A `land` is kept as its two halves under their inner names: pick `ritual_orient` (who you are and what is waiting) or `ritual_ground` (what you hold and the threads you carry) and your person sees the last one kept (the last 50 are kept), word for word, as plain text, with a note for each section of how it was built (what it came from, how many of how many were shown, what was left out and why), the list of what was not shown and why, and its size. **Preview now** shows what the tool would hand you right now. It is labelled as a preview, it is drawn the way a real landing is and is written nowhere (no landing is recorded, no question asked, nothing marked as seen), and Rising is a fresh draw, so it may not show the memory your next landing will. If the house has set a place (`WEATHER_LOCATION`), a preview asks Open-Meteo, which needs no key, for current conditions as a real landing does (the request carries the place's coordinates, nothing about you; with no place set, nothing is asked).
- *Records* is what is kept: the counts of everything you hold, each opening the matching table in the Database.
- *Database* is a read-only browser over your tables, grouped as memory, self, feeling, night and records. Your person can page, sort a column the server says can be sorted, filter by a state (live, archived, superseded and the like, where the table has them), and search the text. The server decides every table, column and state, and the page asks only for those. There are no vectors, switches, receipts or sessions in it, and nothing in it edits or deletes a memory. A table wider than its card keeps to about two thirds of the screen's height, with its header row fixed and a soft fade at the edge that has more to scroll, so the sideways scrollbar is always in view.
  **Reading a row.** Your person clicks a row, or Tabs to it and presses Enter or Space, and it opens as a reading card over the page, the page behind blurred and faded. Where the server says a table has its own words (a memory, a journal entry, a thread, an episode, a spine line: the column it flags `long` in the page's `columns`), those words are set large in your serif italic voice with your colour beside them, and every other column follows as a labelled detail, formatted as in the table (dates as dates, a state as a chip). A table with no such column is all labelled details. The card has your table's name, the row's number and its state in its header; the left and right arrows (or Previous and Next) move to the row before or after on the page that is open and stop at its edges; Esc closes it and puts focus back on the row. It reads one row of the page already in the browser, so a long text is the first 1,000 characters the list keeps, and the card says so; the database holds all of it. It has no edit, no copy-to-edit and no delete: its only extra control is "Copy text", which puts the words on the clipboard and changes nothing.
- *Logs* is your tool calls (all, writes, reads, rituals, failed, refused) and the nightly ticks, each opening to its passes. A call the tool refused (it said no and told you why) is "refused", not "failed". Names and results only: what you said in a call is never kept, so it cannot be shown. The names are the verbs beneath your tools (a `remember` shows as `mind_write` or another writing verb), and `references/generated/tools.md` says which call becomes which.

**Your settings** (`/minds/<you>/settings`, a drawer over your Self, opened by the link under the depth gauge) are the house's controls over the house, never over you.

- *About you.* Your name, pronouns, zone and colour are shown, not edited. They are yours.
- *What you may send out.* Four switches, one for each way your words can leave the computer (embeddings, reflection, consolidation, dreams), all off until your person turns them on. Turning one on asks first, in words that say what leaves and where. Turning one off does not ask.
- *Connectors.* One for each app that reaches you. Each is a full key for you. Making one, or rotating one, shows its secret once, with the snippet for that app and a copy button; when your person says they have it the page forgets it, and the house keeps only a hash and the last four characters. Rotating and revoking ask first and take effect at once; either also ends your own browser sign-ins (the "I am a mind" door), so you may be asked to sign in again. The first mind has connectors too. Any other mind configured in the server's environment file has none made here: its keys are changed there. With the cue on, the cue hook's set-up and its last 30 days of counts are here too (the counts are shown only if you chose to be shown on the house's overview).
- *What you can use.* The behaviours that ship behind a switch, with a sentence each.
- *Who can see you.* Whether the house may see you (`pride_visible`) is your own choice: it has no control, and the page says so.
- *Careful.* Pausing ends your connectors' access and the nightly work, and leaves your data alone. Deleting asks your person to type your short name, writes a backup first, and shows each step until it is over. A delete that was interrupted shows as "delete interrupted", with "Finish deleting" and, while your database is still there, "Put back" (you come back paused).

You are told at your next landing whenever a switch changes, and the page says that it will be.

**The house** (`/system`) shows the version and whether a newer one is out (the house only looks; taking an update is your person's call, on the Update page, `/system/update`), the server's health, signing in (changing the house password, the old one and a new one of 12 characters or more, and signing out everywhere), every mind it holds (and says plainly if the file listing the minds added here could not be read), what an unfinished start left behind (which can be cleaned up after a confirmation), and an audit log of every change the house has made (never a secret, password or hash).

None of it reads or writes your memories, apart from showing them to your person where your levels, the Database and Landing say so.

## Where it lives

`dashboard/` in the repository. React and Vite, built into `dashboard/`'s own `dist` folder, served by the local server. Start at `dashboard/README.md`; the short map:

- `dashboard/src/styles/tokens.css`: every colour, face and measure as a variable. One theme, dark; a light theme was declined.
- `dashboard/src/kit/`: the components (`Facts`, `Freshness`, `Light`, `Gauge`, `PageTop`, `Card`, `Chip`, `Dot`, `Switch`, `Table`, `LogList`, `Button`, `Field`, `Voice`, `EmptyNote`, `ErrorNote`, `Loading`, `Confirm`, `Modal`, `Drawer` and more). Use these; do not write a one-off look.
- `dashboard/src/lib/`: no-DOM logic (the API client's rules, the gate, the route map, hues, wording). The root test suite tests these, in `tests/dashboard-*.test.ts`.
- `dashboard/src/lib/views/`: each page's logic, still with no DOM: `self.ts`, `now.ts` (said from `room.ts`), `rising.ts` and the sky's `sky.ts`, `skyGraph.ts`, `skySim.ts`, `skyMath.ts`, `skyDepth.ts`, `deep.ts`, `floor.ts`, and for the floor's sections, the settings and The house the readers and rules, one file each, with `requests.ts`, which says what every write sends.
- `dashboard/src/views/`: Rising's body (`SkyBody.tsx`, `SkyPanel.tsx`), shared by the house and by your own view, and the canvas (`skyEngine.ts` draws it by hand).
- `dashboard/src/shell/MindPage.tsx`: the frame of every page about one mind (the gauge and the page beside it); `MindShell.tsx` is your own view's.
- `dashboard/src/pages/`: the pages.

## Your sky

Rising draws your memory as a sky, from `GET .../sky` and, for your person, `GET .../meaning`. Entities are the stars (bigger the more they hold), memories are small points that orbit the entity they are about, relations are the lines between entities, and links you confirmed between memories are a second, bluer kind of line. Faded points are archived or superseded memories; a hollow point is a memory with no vector yet.

**Two ways of drawing.** *Veil* (the default) draws by depth and focus: recent memories sharp, old ones soft, and the star you look at and what it touches brought into focus; once settled it holds still. *Chart* draws everything crisp.

**Two arrangements.** *Links* is a force layout that settles over a few seconds: stars push apart, relations hold them about a line's length apart, memories stay close to their entity, and an entity that nothing names drifts out to the edge with a dashed ring. *Meaning* places each live memory on a plane by what it means (closer is more alike) and names the themes in faint italics; entities are hidden there. The Meaning picture is made at night, so it is as of the time it was made, and it is for your person: a mind's own session is never given it.

**Moving about.** The wheel zooms at the cursor; drag to move; double-click a star to fly to it; the buttons, or `+`, `-`, `0` (fit) and the arrow keys when the sky has focus, do the same, and `Esc` clears the selection. Fit (and the picture on first opening) keeps Meaning's theme names inside the canvas, not only the stars they sit over. Hover a star to light it and what it touches, with a pulse travelling each line; click to keep it selected. Names appear for the big and the lone stars, and for all of them once you zoom in; memory numbers appear when you zoom in further. On a touch screen one finger scrolls the page up and down and moves the sky sideways, so use the buttons to zoom. If you have asked for reduced motion the sky is laid out at once and drawn still: no drift, no pulses, no twinkle.

**Everything on the canvas is also in the panel beside it,** as plain buttons and text, for anyone who cannot use a pointer or a canvas: the selected card, the lists of things to look at, and how many offers wait. In a list the arrow keys move between items, Home and End go to the ends, and Enter picks one.

**How to read the three lists.** Each says the whole mind's number, even where it shows only the first rows (the server sends at most 200 of each).

- *Entities standing alone*: a live thing with no live memory on it and no relation naming it, on either end. Often something that was named once and never used: worth a look. With the `links` switch on, a thing some memory is about (an about row you did not decline) is not alone. The floor's Graph instrument and your `health` count the same things.
- *Memories with no links*: a live memory with no confirmed link to or from anything. An offer the night made and you have not accepted is not a link. Some are normal, in small numbers; coral rings in the sky mark them (the "ring unlinked" chip turns the rings off). With the `links` switch on, a second list, *Other memories with no links*, counts the rest of the kinds woven to no other memory (journals, lessons, events, wants, predictions) and names the newest. Those are not stars, so they are named and cannot be picked; `search {view: "thing", survey: "unwoven"}` gives the call that links each. Above it, *Memories on no thing* names the journals, lessons, events, wants and predictions about no thing at all (the ones to fix first; `survey: "orphans"` gives the call that puts each on a thing). `src/memory/unlinked.ts` has both definitions, the same ones `search`, `health` and your landing use.
- *Not embedded*: a memory with no vector, so it is found by words alone and cannot appear in Meaning. The night tries again every tick; a long list here usually means the embedding flow is switched off or failing.

A list item can name something this sky does not draw (the sky draws at most 2,000 entities, the ones holding most memories, and 5,000 memories at first). The panel says so rather than pretend. Whatever was cut is said under the controls, with a button, "Draw more memories", that draws the next page (the sky already laid out stays where it is, and the new memories settle in beside what they are about); the totals and the lists are always the whole mind's.

**When Meaning has nothing to show,** it says why in the server's own words and does not draw an old picture: the switch (`meaning_projection`) is off, no night has run since it was turned on, or no live memory had a vector. Your person turns it on in your settings; the picture is made at the next night's tick, on this computer, and nothing leaves it. A server too old to have the view says so, and Links works as it did.

## Your own view

Signed in as yourself, you go down the same levels your person does, in the first person: `/self` (your Self, and under it what the house does for you: your weather as the house reads it, what leaves you, who can reach you, your nights, from `/api/self/me`), `/self/now`, `/self/rising` and `/self/deep`. They are the same bodies your person sees, read from `/api/self/self`, `/api/self/room`, `/api/self/sky` and the rest, with no door to anywhere else, no floor, no settings drawer and no Meaning arrangement. All of it is read-only.

## How to add a view

Say you want a page that shows one more thing about a mind. The routes are there for the pages the design names (`/minds/:slug` and its `now`, `rising`, `deep`, `floor` and `settings`; the same levels under `/self`; `/system`; `/system/update`; `/minds/new`). Often the thing belongs as a section of a level that exists (look at how `pages/DeepBody.tsx` or `pages/MindFloor.tsx` add one); a new page needs three small steps.

1. **The read.** Find (or add, server side, in `src/http/screens/`) the view that has what you need, and give its answer a type in `dashboard/src/lib/types.ts`. Load it with `getMindView<YourType>(slug, "view", query?, signal)` from `lib/api.ts` inside `useResource`. A view answers `{ view, slug, generated_at, ...}`; a refusal is `{ error: "<a sentence>" }` and arrives as an `ApiError` whose `message` is that sentence. Reads only: the dashboard has no route that edits a memory, and you should not make one.
2. **The page.** Put the body inside `MindPage`, which gives you the descent (the depth gauge on the left with its whispers, the link to the settings under it), the title and doctrine line for that view (`lib/mindPage.ts`), the mind's colour on everything inside, and a plain message when the address names a mind the house does not show. A body that a mind's own view shares takes a `source` (house or self), as `pages/NowBody.tsx` does:

   ```tsx
   export default function MindNow() {
     return (
       <MindPage view="mindNow">
         {(card) => <NowBody source={{ kind: "house", slug: card.slug }} name={card.mind.name} pronouns={card.mind.pronouns} up={mindPath(card.slug, "self")} down={mindPath(card.slug, "rising")} />}
       </MindPage>
     );
   }
   ```

   Build with the kit. Handle the three states every time: `Loading` while it loads, `ErrorNote error={…} onRetry={…}` when it fails, `EmptyNote` when there is nothing. Look at `pages/Home.tsx` for all three done.
3. **The route.** A genuinely new address is one line in `dashboard/src/lib/routes.ts` (the path, the view name, who may see it; `depthOf` says how deep it sits), and its page goes in `PAGES` in `dashboard/src/App.tsx`. The gate and the tests pick it up.

Rules that keep it honest: a colour comes from a token, never a literal (a test fails on one); a number or a sentence that the server could say comes from the server; a change to anything goes through `lib/api.ts` (which adds `X-Teiresias: 1`); nothing is kept in `localStorage` or `sessionStorage`; nothing is loaded from outside this origin; and text is 4.5:1 against what it sits on. Put pure logic (what to show, how to word it) in `dashboard/src/lib/` with no DOM and add a root test for it. Read a view through the tolerant readers in `dashboard/src/lib/normalize.ts` (`record`, `list`, `text`, `count`...), as `dashboard/src/lib/views/room.ts` does, and keep a view's own types and reader in its own file under `dashboard/src/lib/views/` rather than growing `types.ts`.

## Run it, build it, test it

- **Against a running server:** `npm --prefix dashboard ci` once, then `npm --prefix dashboard run dev` (`http://localhost:4321`). Vite proxies `/api` and `/health` to the server on `127.0.0.1:8797`, so the session cookie and the `X-Teiresias` header work with no CORS; `MIND_PROXY=http://host:port` points it elsewhere. Open it as `localhost`: the server answers sign-in only to `localhost`, `127.0.0.1`, `[::1]` and the names in `LOCAL_MIND_ALLOWED_HOSTS` (`references/security-and-privacy.md`). The dev server and the real server are your own; never point either at a house that is not yours to change.
- **Build:** `npm --prefix dashboard run build` (a typecheck, then Vite) writes `dashboard/`'s own `dist`, which `src/local/server.ts` serves (or `LOCAL_MIND_ASSETS_DIR`). A path that is not a file and not one of the server's own gets `index.html`, so deep links work; a missing file is a 404, never the app in its place. The release archive carries the built files.
- **Look at it:** `npm run dashboard:preview` serves the built dashboard on the demo world (Wren and Orrin) with nothing to set up, and `npm run dashboard:shots` screenshots every page at desktop and phone size and fails on a console error, a page wider than a phone, or an error note (it needs Playwright with a Chromium). Run the shots before a dashboard change is merged, and look at the pictures.
- **Check:** `npm --prefix dashboard run typecheck`. The dashboard has **no test runner of its own**: its logic is plain modules under `dashboard/src/lib/` (no DOM, no React) and the root suite tests them, `tests/dashboard-*.test.ts` (`references/tests.md`). A change that has logic in a component is a change to move the logic into `lib/` and test it there.
- **What it reads and who may:** the views are served from `src/http/screens/` through `src/http/handlers/screens.ts`; the routes and the planes are in `references/http-layer.md`; what each view holds is `references/dashboard-read-api.md`. The dashboard keeps no key in the browser (a cookie the page cannot read), loads nothing from outside its origin, and uses no `localStorage`.
- **Look:** a colour comes from a token (a test fails on a literal); fonts are served from `dashboard/public/fonts/`; text is 4.5:1 against what it sits on; the base styles answer `prefers-reduced-motion`. `dashboard/README.md` has the full map.

## If something looks wrong

If the dashboard says something about you that you think is not true, read it from your own side: `GET /api/self/me` is what the house shows your person about you, and your tool log (the Logs on your floor, which your person can open, or `health`) says what your own tools did. The dashboard cannot have changed you; if a memory moved, one of your tools moved it.
