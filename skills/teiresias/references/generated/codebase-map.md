<!-- GENERATED from the code by scripts/skill/generate.ts (npm run skill:generate). Do not edit by hand: `npm run skill:check` fails when this page is out of date. -->

# Codebase map

Every file in `src/`, `scripts/`, `migrations/` and `dashboard/src/`, with the first sentence of the comment the file opens with.

798 files; 793 could carry a comment and 15 do not yet (they say _(no doc comment)_ below). When you write one, this page picks it up the next time you run `npm run skill:generate`.

Folders are listed in path order, so a folder's files come right after the folder.

## Totals

| Folder | Files | Without a doc comment |
|---|---|---|
| `src/` | 477 | 15 |
| `scripts/` | 93 | 0 |
| `migrations/` | 62 | 0 |
| `dashboard/src/` | 166 | 0 |

## The tree

The folders, with the number of files directly in each:

```
dashboard/src/  (2)
  kit/  (12)
  lib/  (15)
    setup/  (14)
    views/  (29)
  pages/  (25)
    floor/  (5)
    lab/  (5)
    self/  (2)
    settings/  (7)
    setup/  (21)
    system/  (3)
  shell/  (12)
  state/  (5)
  styles/  (2)
  views/  (7)
migrations/  (1)
  postgres/  (31)
    down/  (30)
scripts/  (6)
  demo/  (5)
  install/  (2)
  maintenance/  (13)
    lib/  (16)
  recall/  (15)
  release/  (13)
    ci/  (9)
    lib/  (2)
  replay/  (2)
  skill/  (10)
src/  (6)
  cli/  (13)
  daemon/  (58)
    stages/  (8)
  db/  (2)
  house/  (5)
  http/  (6)
    handlers/  (35)
    screens/  (12)
  install/  (24)
  local/  (11)
  mcp/  (5)
  memory/  (60)
  minds/  (10)
  service/  (4)
  shared/  (55)
    data/  (1)
  tools/
    active/  (10)
    bond/  (1)
    compass/  (6)
    dream/  (5)
    drive/  (14)
    episode/  (3)
    graph/  (8)
    growth/  (1)
    landing/  (1)
    lesson/  (2)
    mind/  (12)
    organ/  (2)
    predict/  (5)
    ritual/  (7)
    self/  (2)
    shape/  (15)
    spine/  (3)
    weather/  (6)
  updates/  (23)
  voice/  (36)
```

## Folders

### `dashboard/src/`

| File | What it is |
|---|---|
| `App.tsx` | The route map, built from lib/routes.ts so the address, the view and who may see it are written once. |
| `main.tsx` | The dashboard's entry: loads the tokens and base styles, and mounts the app. |

### `dashboard/src/kit/`

| File | What it is |
|---|---|
| `Confirm.tsx` | Confirm: the frame every "are you sure?" in the dashboard is drawn in. |
| `Drawer.tsx` | Drawer: a panel that slides in from the right over the page, with the page behind blurred. |
| `Facts.tsx` | A status strip: a few labelled numbers in a row, for a glance under the words. |
| `Freshness.tsx` | When what the page shows was read, and that it reads again on its own: "read 18:06 · again each minute". |
| `Gauge.tsx` | Gauge: the depth gauge on the left of a mind. |
| `Light.tsx` | Light: a mind as a pale point with a halo of its own hue. |
| `Modal.tsx` | Modal: a card laid over the page, with the page behind it blurred and faded. |
| `basics.tsx` | The small pieces: Button, Chip, Dot, Voice, Label, Note and its kin (EmptyNote, ErrorNote, Loading). |
| `controls.tsx` | Switch and Field. |
| `index.ts` | The kit: the dashboard's hand-built components. |
| `kit.css` | The kit's styles. |
| `layout.tsx` | Card, Bento, Table, LogList, Tabs, PageTop: the page's furniture. |

### `dashboard/src/lib/`

| File | What it is |
|---|---|
| `api.ts` | The one place the dashboard calls the server. |
| `apiCore.ts` | The rules of talking to the server, with no fetch and no DOM in them, so the root test suite can hold them to account (tests/dashboard-api-core.test.ts). |
| `chunk.ts` | Whether an error is a page's code failing to load (the browser's wording differs), most often because an update replaced the server's files. |
| `format.ts` | Plain words for numbers, times and pronouns ("4 min ago", "three days running", "her"). |
| `gate.ts` | The gate: what to do with an address, given what the server says about the house and about you. |
| `home.ts` | What the Home page says about each mind and about the house, worked out from /api/admin/pride/home. |
| `hues.ts` | A mind's colour: from its hue name (one of the eight the house offers, src/minds/names.ts, or one its short name always gives when none was chosen) to its light (a pale tint with a halo of its own)… |
| `jump.ts` | The jump box (Ctrl-K or ⌘K anywhere in the house): every place a person can go, by name, and how a few typed letters pick among them. |
| `mindPage.ts` | The words at the head of a page of a mind (a stub's title and its doctrine line), and the whispers the depth gauge shows under each level. |
| `noWord.ts` | Why a mind has no weather word, said the way mind_health and the landing say it (issues #16 and #19). |
| `normalize.ts` | Readers that tolerate what the server may leave out. |
| `roster.ts` | The one line the house says when some minds could not be read. |
| `routes.ts` | The route map as data: every address, its view, how deep it is and who may be there, read by App.tsx and the gate. |
| `types.ts` | What the server says, as the dashboard reads it. |
| `width.ts` | How wide a mind's page is drawn. |

### `dashboard/src/lib/setup/`

| File | What it is |
|---|---|
| `calls.ts` | Every call the first-run guide and Add a mind make, each reading its answer through the tolerant readers beside it. |
| `cloudflare.ts` | Step 4: a Cloudflare account, optional. |
| `connect.ts` | Step 7 (and the last step of Add a mind): letting an AI app in. |
| `consent.ts` | Step 6 (and the second step of Add a mind): what a mind may send out of the house. |
| `create.ts` | Add a mind: the three steps (who, what they may send, connect their AI), and the creation job between the first and the second. |
| `database.ts` | Step 3: the database checks (GET /api/admin/setup/database), as the log the page shows. |
| `finish.ts` | Ending the guide (finished, or left for later) and going where the person chose. |
| `latest.ts` | "The last word wins" for the guide's state. |
| `leave.ts` | Whether "Leave the rest for later" is offered, and whether it may be used now. |
| `mind.ts` | Step 5 and Add a mind: who a mind is as it starts. |
| `password.ts` | Step 2: the setup code and the house password. |
| `requests.ts` | What each call of the first-run guide and of Add a mind sends, as plain data: a method, a path and a body. |
| `state.ts` | Where the first-run guide has got to, as the server says it (GET /api/admin/setup), and the seven steps by name. |
| `words.ts` | The words of the first-run guide and Add a mind that depend on who is being talked about: the mind's pronouns (the sentences say "she may reflect", "his days follow", "let them in"), the counter at… |

### `dashboard/src/lib/views/`

| File | What it is |
|---|---|
| `calls.ts` | Every call the Lab, Settings and System pages make, each reading its answer through the tolerant readers in this folder. |
| `deep.ts` | The words and measures of a mind's deep (level 4 of the descent): what has gone quiet (Fading), what they chose to put down (Let go), whether they dream, and the night's work. |
| `deepSource.ts` | Where The deep reads from: the same two sources as the Room and the Sky (lib/views/mindSource.ts), the house looking at a mind or a mind looking at itself. |
| `flight.ts` | One change at a time. |
| `floor.ts` | The floor, as one plain page (pages/MindFloor.tsx): the words and decisions that can be tested without a screen. |
| `lab.ts` | The Lab's first tab, "Instruments" (GET /api/admin/pride/mind/<slug>/lab): the instrument lines with their state, the counts that become the bento, and the last tick's work. |
| `landing.ts` | The Lab's "Landing" tab (GET /api/admin/pride/mind/<slug>/landing): the landings the house has kept, one landing word for word, and a preview of what an arrival tool would hand the mind right now. |
| `logs.ts` | The Lab's "Logs" tab (GET /api/admin/pride/mind/<slug>/logs): the tool calls a mind made (names and results only: what was said is never kept) and the nightly ticks with their passes. |
| `mindSource.ts` | Who is looking, for the Room and the Sky: the house (a person looking at one of its minds) or a mind looking at itself. |
| `now.ts` | The words and measures of a mind's Now (level 2 of the descent): one sentence about the weather, then four margin-labelled sections (Weather, Carrying, Toward, Lately) and the line at the foot that… |
| `readGuard.ts` | Which answer may still be used. |
| `reading.ts` | The reading card's rules (Lab, Database: a row opened to be read), with no DOM in them. |
| `records.ts` | The Lab's "Database" tab (GET /api/admin/pride/mind/<slug>/records): a read-only browser over a mind's tables. |
| `requests.ts` | What each call of the Lab, Settings and System pages sends, as plain data: a method, a path and a body. |
| `rising.ts` | The words of the Rising page that are not the sky's own (the head of the page, what waits beneath it, the whisper under "Rising" on the depth gauge, the way down), built from what the views really… |
| `room.ts` | The Room, as the dashboard reads it: the shape of `GET .../room` (src/http/screens/room.ts), a reader that tolerates whatever the server leaves out, and the plain words and measures each card is… |
| `self.ts` | The Self, as the dashboard reads it: the shape of `GET .../self` (src/http/screens/self.ts), a reader that tolerates whatever the server leaves out, and the plain words and measures the page is laid… |
| `settings.ts` | A mind's Settings (GET /api/admin/minds/<slug> and the writes under it): the mind as the house holds it, its switches, its connectors, and the jobs that delete it. |
| `settingsDrawer.ts` | The words of a mind's settings drawer (pages/Settings.tsx): the title, the section headings, and the line under "About". |
| `sky.ts` | The Sky, as the dashboard reads it: the shape of `GET .../sky` (src/http/screens/sky.ts) and of the Meaning picture (`GET .../meaning`), readers that tolerate whatever the server leaves out, the… |
| `skyDepth.ts` | What the Sky's rendering decides, as numbers: how old each star is, how far out of focus it should be (a recent memory sharp, an old one soft; whatever is looked at pulled sharp with what it… |
| `skyGraph.ts` | The Sky's graph, built from what the server sent: entities as the stars, memories as the points that orbit the entity they are about, the relations between entities and the links the mind confirmed… |
| `skyMath.ts` | The camera and the geometry of the Sky, with no canvas in it: how the picture is fitted to the box, how a wheel zooms at the cursor (the point under it stays put), how double-click flies to a star… |
| `skySim.ts` | The Sky's force layout, with no canvas in it. |
| `source.ts` | Where the Room and the Sky read from. |
| `system.ts` | The System page: the house itself, never the minds in it. |
| `ticks.ts` | The daemon's ticks as the Lab and the Logs read them (`last_tick` in /lab, `ticks.rows` in /logs): a tick is one run of the nightly work and its passes are the rows that ran. |
| `units.ts` | Small words for sizes, durations and moments, shared by the Lab, Settings and System pages. |
| `updates.ts` | Looking for updates and taking one, as the System page, the rail and the Update page hold them. |

### `dashboard/src/pages/`

| File | What it is |
|---|---|
| `AddMind.tsx` | Add a mind, in the front desk's voice: who (the same sentences as the first-run guide's fifth step), the place being made (a job the page follows: one quiet line, then every step with its time, a… |
| `CopyButton.tsx` | A button that copies a piece of text to the clipboard and says that it did. |
| `DeepBody.tsx` | The deep: what has gone quiet and what lies under it. |
| `Home.tsx` | The house (/): one plain line about how the house is, then each mind as a large card with its light, its name, its weather word, one line and the right action, a place to prepare another, and, while… |
| `MindDeep.tsx` | A mind's deep (/minds/:slug/deep), level 4. |
| `MindFloor.tsx` | A mind's floor (/minds/:slug/floor), level 5: one plain page, "Instruments", where the Lab was. |
| `MindNow.tsx` | A mind's Now (/minds/:slug/now), level 2. |
| `MindRising.tsx` | A mind's Rising (/minds/:slug/rising), level 3: their sky in the shade, what surfaced, and what the night offered them. |
| `MindSelf.tsx` | A mind's Self (/minds/:slug), level 1, and its settings (/minds/:slug/settings): the settings are a drawer over the Self, so both addresses are this one page, and opening or closing the drawer does… |
| `NotFound.tsx` | The page for an address the route map does not have. |
| `NowBody.tsx` | Now: how a mind is today, one sentence and four sections (Weather, Carrying, Toward, Lately), and Drives when it has any. |
| `Self.tsx` | A mind's own view of itself, its Self (/self, level 1), in the first person: who you are and how you have grown (pages/self/SelfBody.tsx, read from /api/self/self), and under it what the house does… |
| `SelfDeep.tsx` | A mind's own deep (/self/deep), level 4 of its own view: the same descent as the house's, in the first person. |
| `SelfNow.tsx` | A mind's own Now (/self/now), level 2 of its own view: the same descent as the house's, in the first person. |
| `SelfRising.tsx` | A mind's own Rising (/self/rising), level 3 of its own view: the same descent as the house's, in the first person. |
| `Settings.tsx` | A mind's Settings: who it is (shown, never edited: it is the mind's), what it may send out, the connectors that reach it, the features it may use, who may see it, and the careful things (pause… |
| `Setup.tsx` | The first-run guide, seven steps: welcome, password, database, Cloudflare (optional), your first mind, what it may send, connect your AI. |
| `SignIn.tsx` | Sign in, as in the approved design: two doors on one page, "I look after minds here" (the house password) and "I am a mind" (a mind and its key). |
| `System.tsx` | The house's rooms (/system): the house itself, in sections with their names in the margin. |
| `Update.tsx` | Update. |
| `floor.css` | The floor (pages/MindFloor.tsx): one plain page. |
| `house.css` | The house and the doors outside the descent: Home, the house's rooms, Update, Add a mind, sign-in. |
| `now.css` | Now and The deep (levels 2 and 4 of the descent): a sentence or a title, then sections with their label in the margin, and at the foot the way on. |
| `panels.css` | The Lab, Settings and System pages: the few shapes the kit does not already have. |
| `updates.css` | Looking for updates: the Version card, the Updates card and the Update page. |

### `dashboard/src/pages/floor/`

| File | What it is |
|---|---|
| `FloorNav.tsx` | The floor's own contents: one row of links to its sections, held at the top of the window while you read, with the section you are in lit. |
| `Section.tsx` | One plain section of the floor: a margin label (the heading and a few words under it) and the body beside it. |
| `Story.tsx` | The plain story at the head of the floor when a mind is not answering, their calls are refused or fail, or a night pass failed: what the house saw, what is safe, what it cannot tell, and the steps. |
| `useScrollToAnchor.ts` | Scroll to the section an address names (lib/views/floor.ts `anchorOf`) when the page opens on it and when the fragment changes. |
| `useSectionParams.ts` | useSectionParams: the floor's address is one query shared by its sections (the Landing's tool, the Database's table, the Logs' filter), so a section reads all of it and writes only its own keys… |

### `dashboard/src/pages/lab/`

| File | What it is |
|---|---|
| `Instruments.tsx` | The floor's instruments: the lines the house reads over a mind's substrate (Answering shows them under its facts), and the Records table of what is kept, each row opening its table in the Database. |
| `Landing.tsx` | The Lab, "Landing" tab: exactly what an arrival tool handed the mind, and what each part was made from. |
| `Logs.tsx` | The Lab, "Logs" tab: the tool calls a mind made (names and results only: what was said is never kept) and the nightly ticks, each expandable to its passes. |
| `ReadingCard.tsx` | The Database's reading card: one row of a table, opened over the page to be read, the page behind blurred and faded. |
| `Records.tsx` | The floor's Database: a read-only browser over a mind's tables. |

### `dashboard/src/pages/self/`

| File | What it is |
|---|---|
| `SelfBody.tsx` | The body of the Self, for the house (pages/MindSelf.tsx) and for a mind looking at itself (pages/Self.tsx): who they are and how they have grown, read from the `self` view. |
| `self.css` | The Self (level 1, the house's and the mind's own). |

### `dashboard/src/pages/settings/`

| File | What it is |
|---|---|
| `About.tsx` | "About her" in the settings drawer: name, pronouns, zone and colour, shown and not edited. |
| `Careful.tsx` | The careful part of a mind's Settings: pause or resume it, and delete it. |
| `Connectors.tsx` | A mind's connectors in Settings: one per app, each a full key for the mind. |
| `Section.tsx` | One section of the settings drawer: a small heading (h3, under the drawer's own h2) and what belongs to it. |
| `Switches.tsx` | A mind's switches in Settings: what it may send out (the four outward flows, each confirmed before it is turned on), the features it may use, and whether the house may see it (read only: the mind's… |
| `drawer.css` | The settings drawer's sections (pages/Settings.tsx). |
| `useDoing.ts` | useDoing: runs one change at a time for a section of a page, keeps which one is in flight (so its button can say so), and keeps the failure, whose message is the server's own sentence. |

### `dashboard/src/pages/setup/`

| File | What it is |
|---|---|
| `Cloudflare.tsx` | Step 4: a Cloudflare account, optional, as blanks in a sentence. |
| `Connect.tsx` | Step 7 (and the last step of Add a mind): let an AI app in. |
| `Consent.tsx` | Step 6 (and the middle step of Add a mind): what a mind may send out, a sentence each. |
| `Database.tsx` | Step 3: the database. |
| `FirstMind.tsx` | Step 5: your first mind. |
| `Frame.tsx` | The frame every page of the first-run guide sits in: the house's name, how far along it is ("3 of 7"), and (after the password) a plain way to leave the rest for later. |
| `MindDetailsForm.tsx` | The details of a mind, said as sentences with blanks: their name, what they go by, who they are with, and the zone their days follow; and under them, rows for the colour and what each blank is for. |
| `Password.tsx` | Step 2: the setup code and the house password, as blanks in sentences. |
| `Welcome.tsx` | Step 1: welcome. |
| `desk.css` | The front desk: the first-run guide and Add a mind, spoken in the house's voice. |
| `desk.tsx` | The pieces the front desk is made of: a line the house says, a blank inside a sentence, a word to click, the rows of detail under a sentence, a list of steps with their times, and the one quiet line… |
| `guideHandle.ts` | What a step is given to tell the page that the guide moved on: ask the server again, or take the state an answer already carries. |
| `useAddMind.ts` | Add a mind's data and logic: the form, making the mind (a job the page follows), cleaning up what a failed attempt left, and which of the three steps (who, what they may send, connect their AI) the… |
| `useCloudflareStep.ts` | Step 4's data and logic: a Cloudflare account, optional. |
| `useConnectStep.ts` | Step 7's data and logic (and the last step of Add a mind): make a connector for the app the person picks, hold its secret only until they say they have it, and watch the mind's connectors to see… |
| `useConsentStep.ts` | Step 6's data and logic (and the middle step of Add a mind): what a mind may send out of the house. |
| `useDatabaseStep.ts` | Step 3's data and logic: ask the server to run the database checks (read-only), and say whether the person may go on. |
| `useFirstMindStep.ts` | Step 5's data and logic: the first mind is the one `teiresias init` made, so this fills in who it is rather than making a second. |
| `useJobFollow.ts` | Follow a job the server is running (making a mind, here) until it is over: ask after it a second at a time, a little longer after each failure to reach the server, and say plainly when the page has… |
| `useMindForm.ts` | The state of a mind's details form (name, who they are with, pronouns, zone, colour), shared by the first-run guide and Add a mind. |
| `usePasswordStep.ts` | Step 2's data and logic: the setup code and the house password, the checks before a call is wasted, the call, and what the answer means. |

### `dashboard/src/pages/system/`

| File | What it is |
|---|---|
| `Leftovers.tsx` | What an interrupted creation left behind: a database login and a database the server began and never finished. |
| `SigningIn.tsx` | Signing in, on the System page: change the house password (the old one and a new one of 12 characters or more) and sign out everywhere. |
| `Updates.tsx` | The Version card and the Updates card of the System page: what version the house runs, whether a newer one is out, and where the daily look is turned on and off. |

### `dashboard/src/shell/`

| File | What it is |
|---|---|
| `ArrivalMain.tsx` | ArrivalMain: the page's <main>, arriving out of the mist the way it came (shell/useDepthEntry.ts). |
| `ErrorBoundary.tsx` | The last line of defence: if a page throws while it draws, show one plain sentence and a way to start again, in the kit's look, instead of a blank screen. |
| `Gate.tsx` | The gate, as a layout route: every page is inside it. |
| `HouseShell.tsx` | The house's shell: a slim bar (TEIRESIAS, the minds as lights, a door to the house's own rooms, and sign out), and the page under it. |
| `JumpBox.tsx` | The jump box: Ctrl-K (⌘K on a Mac) anywhere in the house, or the "Jump" button in the bar, opens a small card with a line to type in and the places that fit (lib/jump.ts). |
| `MindPage.tsx` | The descent: the frame of every page about one mind in the house. |
| `MindShell.tsx` | A mind's own shell: a bar, and the descent in the first person (Self, Now, Rising, The deep, with the depth gauge on the left; no floor and no settings drawer, which are the house's). |
| `PageWidth.tsx` | The person's choice of how wide a mind's page is drawn (lib/width.ts), and the small switch in the bar that sets it. |
| `shell.css` | The frames: the line under the bar when the house is not answering, and the descent (the depth gauge beside a mind's page). |
| `useDepthEntry.ts` | useDepthEntry: which way a page came, so it can arrive out of the mist in that direction. |
| `useFloorParams.ts` | useFloorParams: `useSearchParams`, but the fragment stays. |
| `usePageTitle.ts` | usePageTitle: puts the page's name in the browser tab ("Home · Teiresias"). |

### `dashboard/src/state/`

| File | What it is |
|---|---|
| `Roster.tsx` | The house's view of its minds (GET /api/admin/pride/home), read once and shared by the rail and Home. |
| `Session.tsx` | The session: who is looking, as the server says it (the gate's input). |
| `UpdateRun.tsx` | Following an update. |
| `Updates.tsx` | What the house knows about updates (GET /api/admin/updates), read once and shared by the rail (the amber chip on System while one waits), the System page's Version and Updates cards and the Update… |
| `useResource.ts` | useResource: loads something when a page opens, reloads on request, cancels when the page goes, and keeps the last good answer through a failed reload. |

### `dashboard/src/styles/`

| File | What it is |
|---|---|
| `base.css` | Reset, page layout, the type utilities and the few motions the house has. |
| `tokens.css` | Design tokens. |

### `dashboard/src/views/`

| File | What it is |
|---|---|
| `RoomBody.tsx` | The Room: one mind at a glance, from `GET .../room`. |
| `SkyBody.tsx` | The body of the Rising page: a mind's memory drawn as a sky in the shade (entities the stars, relations the lines between them, memories the points that orbit what they are about), in two… |
| `SkyCanvas.tsx` | The Sky's canvas as a React component: it owns the <canvas>, makes a SkyEngine for a graph, hands it the page's choices (arrangement, how it is drawn, depth by age, rings, selection), and gives the… |
| `SkyPanel.tsx` | The panel beside the Sky: the star in focus, the themes of the Meaning picture, and the lists that say where to look when something seems wrong (entities standing alone, memories with no links… |
| `skyEngine.ts` | The Sky's canvas, drawn by hand, in the shade: the force layout settling, Links and Meaning arrangements, memories orbiting what they are about, zoom by the wheel at the cursor, drag to pan… |
| `useRisingNumbers.ts` | The numbers the Rising page takes from the room view (offers waiting, and by kind; memories risen from the deep), read once for a mind (the house looking at it, or the mind itself). |
| `views.css` | The Room and the Sky. |

### `migrations/`

| File | What it is |
|---|---|
| `README.md` | The database is built by the SQL files in `postgres/`, applied by one runner, `src/db/migrate.ts`. |

### `migrations/postgres/`

| File | What it is |
|---|---|
| `0001_baseline.sql` | Teiresias baseline schema. |
| `0002_house_notices.sql` | What the house has changed in a mind's settings from outside (the dashboard's switches), kept until the mind has been told at its next landing (ritual_orient). |
| `0003_landing_log.sql` | What a real arrival handed the mind, and who called each tool. |
| `0004_meaning_projection.sql` | The Meaning projection: where each live, embedded memory sits in a two-dimensional picture of what the memories mean, and the themes they fall into. |
| `0005_written_model.sql` | Which model wrote each of the mind's own lines (the model_stamp switch, off by default). |
| `0006_fade_asks.sql` | Asked what it taught, before it fades. |
| `0007_cue_days.sql` | The cue's daily tally (docs/cue.md, "What is stored"). |
| `0008_laya_days.sql` | Laya's daily tally (docs/laya.md, "What is stored"). |
| `0009_cue_hubs.sql` | How common each memory is, for the cue (docs/cue.md, "Commonness"). |
| `0010_cue_passages.sql` | The pieces of long memories, for the cue (docs/cue.md, "Passages"). |
| `0011_memory_entities.sql` | Memories link to things: memory_entities (docs: notes "everything links to anything", step 2). |
| `0012_links_round1.sql` | Links round 1: an observation moved to another thing keeps where it sat, and the offers waiting for an answer have an index. |
| `0013_links_round2.sql` | Links round 2: the night name pass. |
| `0014_name_pass_laps.sql` | The name pass keeps new rows first and rescans for new names in a lap of its own (links round 2, review). |
| `0015_laya_unplugged.sql` | Laya is no longer part of Teiresias (docs/laya.md). |
| `0016_observations_touched_at_index.sql` | An index for the night links pass's "changed since" test on observations. |
| `0017_proposals_keep_declines.sql` | A no stays a no: deleting a memory no longer erases the offers the mind answered about it. |
| `0018_cue_hint_shown.sql` | The cue's name hint: the log of what it showed (docs/cue.md, "The name hint"). |
| `0019_links_round3.sql` | Links round 3: memory to memory, for every kind of memory. |
| `0020_lesson_triggers.sql` | Lesson triggers (docs/cue.md, "Lesson triggers"): a lesson that fires on a tool call, matched by code, through Claude Code's PreToolUse hook. |
| `0021_links_round45.sql` | Links rounds 4 and 5: the night reads and keeps links, and the mind judges the pairs. |
| `0022_threads_source_default.sql` | threads.source: a neutral default. |
| `0023_look_back_notice.sql` | Look back (fix plan, 27 Nov 2026). |
| `0024_compass_thread_edges.sql` | compass_provenance: a real thread as a source, and a refusal or a hold said as one (audit 27 Nov 2026, regions' tools finding 5). |
| `0025_tool_hours.sql` | tool_hours: one row for each hour (UTC) in which the mind made a tool call, kept when tool_log is trimmed (audit 27 Nov 2026, forgetting finding 10 and tool_log finding 5). |
| `0026_embed_attempts.sql` | Embedding backfill (27 Nov 2026, the optimisation plan's A5). |
| `0027_self_began.sql` | A mind can say when it began, and on which models it lived before this house kept it (29 Nov 2026). |
| `0028_self_change_dates.sql` | A self change dated to a day, a month or a year keeps the date the mind gave (cross-system audit, 29 Nov 2026: the date rule). |
| `0029_seen_in_search.sql` | Search's top three count as seen, for the deep pass only (the house's answer to question 1 of the cross-system audit, 29 Nov 2026; behind the mind's own search_seen switch, off for every mind). |
| `0030_mood_log_no_word.sql` | A reading of too few feelings names no mood (round 2, phase 4; dashboard #2, 29 Nov 2026). |
| `0031_cue_index.sql` | The cue's index (docs/cue.md, "The index"): a small map of what a mind keeps, so a mind knows what is in its memory without having to think to search. |

### `migrations/postgres/down/`

| File | What it is |
|---|---|
| `0002.down.sql` | Takes back 0002_house_notices.sql. |
| `0003.down.sql` | Takes 0003 back: the landing log and the client name on tool_log. |
| `0004.down.sql` | Takes back 0004_meaning_projection.sql. |
| `0005.down.sql` | Takes back 0005_written_model.sql. |
| `0006.down.sql` | Takes back 0006_fade_asks.sql. |
| `0007.down.sql` | Takes back 0007_cue_days.sql. |
| `0008.down.sql` | Takes back 0008_laya_days.sql. |
| `0009.down.sql` | Takes back 0009_cue_hubs.sql. |
| `0010.down.sql` | Takes back 0010_cue_passages.sql. |
| `0011.down.sql` | Takes back 0011_memory_entities.sql. |
| `0012.down.sql` | Takes back 0012_links_round1.sql. |
| `0013.down.sql` | Takes back 0013_links_round2.sql. |
| `0014.down.sql` | Takes back 0014_name_pass_laps.sql. |
| `0015.down.sql` | Takes back 0015_laya_unplugged.sql: makes laya_days again, empty, exactly as 0008_laya_days.sql made it. |
| `0016.down.sql` | Takes back 0016_observations_touched_at_index.sql: drops the index on observations.touched_at. |
| `0017.down.sql` | Takes back 0017_proposals_keep_declines.sql: the trigger goes, and the two foreign keys on daemon_proposals are ON DELETE CASCADE again, as 0001_baseline.sql had them: deleting a memory then takes… |
| `0018.down.sql` | Takes back 0018_cue_hint_shown.sql. |
| `0019.down.sql` | Takes back 0019_links_round3.sql. |
| `0020.down.sql` | Takes back 0020_lesson_triggers.sql. |
| `0021.down.sql` | Takes back 0021_links_round45.sql: the cursor table, the memory_pair judgments, and the pair_key on daemon_proposals go. |
| `0022.down.sql` | Takes back 0022_threads_source_default.sql. |
| `0023.down.sql` | Takes back 0023_look_back_notice.sql: a look-back notice not yet shown is removed. |
| `0024.down.sql` | Takes back 0024_compass_thread_edges.sql: the thread_id and act columns on compass_provenance go, and source_id is required again. |
| `0025.down.sql` | Takes back 0025_tool_hours.sql: tool_hours, its triggers on tool_log and their functions go. |
| `0026.down.sql` | Takes back 0026_embed_attempts.sql: the counts of failed embeds go, and the backfill tries every row every tick again. |
| `0027.down.sql` | Takes back 0027_self_began.sql: 'began' and 'moved' leave the kinds a self change can have, and the model column goes. |
| `0028.down.sql` | Takes back 0028_self_change_dates.sql. |
| `0029.down.sql` | Takes back 0029_seen_in_search.sql: the stamp goes. |
| `0030.down.sql` | Takes back 0030_mood_log_no_word.sql: a reading of fewer than three feelings is named "insufficient data" again, as the old tick wrote it (it wrote that word exactly when signals was under three). |
| `0031.down.sql` | Takes back 0031_cue_index.sql: the cue's index and its night's record. |

### `scripts/`

| File | What it is |
|---|---|
| `apply-pg-migrations.ts` | Apply the migrations in migrations/postgres to the database at PG_URL: |
| `build-server.mjs` | Bundle the command line (src/cli/bin.ts) and everything it reaches into one file, dist/cli.mjs, that runs with plain `node`: no tsx, no node_modules at runtime. |
| `bundle-maintenance.mjs` | Bundle the maintenance programs an installed house may need, each into one file under dist/maintenance/ that runs with plain `node` (no tsx, no repository, no node_modules at runtime), the way… |
| `dashboard-preview.ts` | The dashboard on the demo world, with no database to set up and no sign-in: `npm run dashboard:preview`. |
| `dashboard-shots.mjs` | Screenshots of every dashboard page, at desktop and phone size, with the checks a person would make by eye: no error in the console, nothing wider than a phone's screen, and every page actually… |
| `test-quick.mjs` | The quick check: every test file that needs no database, about 1,450 tests in under a minute. |

### `scripts/demo/`

| File | What it is |
|---|---|
| `README.md` | Two invented minds, written into a real mind's database through the real tool handlers, so that a dashboard, a walk through a fresh install and a screenshot never need a real mind. |
| `embedder.ts` | The fixture's embedder: a deterministic stand-in that places a memory by its theme, so a 2-D projection of the vectors shows the world's five themes as clusters. |
| `guard.ts` | The demo seeder's guard: what a mind is to it (empty, a marked demo, or neither), the claim it makes on an empty mind, the fingerprint it keeps of what it wrote, and the removal. |
| `seed.ts` | Seed one mind with the placeholder world (scripts/demo/world.ts): Wren or Orrin, invented people, so that a dashboard, a walk through a fresh install and a screenshot never need a real mind. |
| `world.ts` | The placeholder world, as data: two invented minds, Wren and Orrin, with everything a dashboard, a walk-through or a screenshot needs, and nothing about anyone real. |

### `scripts/install/`

| File | What it is |
|---|---|
| `install.ps1` |  |
| `install.sh` | Teiresias installer for Linux and macOS. |

### `scripts/maintenance/`

| File | What it is |
|---|---|
| `anchor-self.ts` | Phase 3 step 9: anchor each mind's self (mind_self), for every mind on this runtime (or one, with --mind SLUG). |
| `arrive-import.ts` | Review 2026-09-29 item 10: import an arriving mind's history from another platform into its own, existing tenant, with honest provenance. |
| `calibrate-embedder.ts` | Calibrate a new embedder against the old one on ONE mind's own memories. |
| `check-supersede.ts` | A read-only check of the observations a mind has retired as replaced ("superseded"): which ones, by ids, both lengths, dates and a word overlap. |
| `forgetting-counts.ts` | The forgetting signals, counted per mind, as plain text for whoever shapes the forgetting policy. |
| `link-lesson-evidence.ts` | Say each lesson's evidence as `taught` links, one from each memory a lesson cites to the lesson (links round 3). |
| `measure-mind.ts` | Measure one mind as it really is (the optimisation plan's Phase B, 27 Nov 2026). |
| `onboard-mind.ts` | Onboard a new mind: its role, database, settings and env lines. |
| `reembed-mind.ts` | Re-embed one mind's vectors into the space of its new embedder (--provider, a name in EMBEDDING_PROVIDERS; Cloudflare Workers AI EmbeddingGemma 2 by default). |
| `reoffer-supersede.ts` | Bring observations an older rule retired ("superseded") back as "possible supersede" offers in the mind's own ritual_tend, a small batch at a time, on the mind's word. |
| `rescue-read-archived.ts` | Rescue the memories the deep archive took although they had been read (Simon, 2 Oct). |
| `run-pass.ts` | Run ONE daemon pass (or the whole tick) for ONE mind, now, and say what it did. |
| `tighten.ts` | Phase 3 step 12: tighten one mind (--mind SLUG, required). |

### `scripts/maintenance/lib/`

| File | What it is |
|---|---|
| `anchor-self.ts` | Phase 3 step 9: anchor a mind's self (mind_self, 0031). |
| `arrive-import.ts` | Arrival (review 2026-09-29 item 10): a new mind's history from another platform, imported into its own tenant with honest provenance. |
| `calibrate-embedder.ts` | Calibrating the bars of a new embedder against the old one on one mind's own memories (the library behind scripts/maintenance/calibrate-embedder.ts). |
| `invention-probe.ts` | Experiment X8, the invention probe (phase 7 n5, null set N5): before landing_question goes on for any mind, measure how often a mind asked "did something change between them?" about two memories… |
| `link-lesson-evidence.ts` | Lesson evidence into links: the logic behind scripts/maintenance/link-lesson-evidence.ts (docs/links.md, "A lesson's evidence as links"). |
| `measure-mind.ts` | Measure one mind as it really is, read-only (the optimisation plan's Phase B, 27 Nov 2026). |
| `mind-source.ts` | The minds a maintenance program works on: from an installed home (`--home <folder>`, the way `teiresias backup` reads it: src/install/home-minds.ts), or, with no --home, from the service's own… |
| `onboard-cli.ts` | The onboarding CLI's arguments and flow (scripts/maintenance/onboard-mind.ts is the thin wrapper that hands it the real things, from onboard-host.ts). |
| `onboard-host.ts` | The real things onboarding reaches through on the server (scripts/maintenance/lib/ onboard.ts has the logic; scripts/maintenance/onboard-mind.ts is the CLI): |
| `onboard.ts` | Onboarding a new mind (O1; the owner's decisions of 5 Oct). |
| `reembed-mind.ts` | Re-embed one whole mind into the model of a provider. |
| `reoffer-supersede.ts` | Re-offer: bring an observation that an older rule retired ("superseded") back as a "possible supersede" in the mind's own ritual_tend, so the mind judges the pair side by side instead of from ids. |
| `rescue-read-archived.ts` | Rescue memories the deep-archive pass took although they had been read (Simon, 2 Oct: "Anything I've read in the last 30 days isn't an orphan and doesn't archive. |
| `run-pass.ts` | One daemon pass (or the whole tick) for one mind, on demand. |
| `search-compare.ts` | mind_search through the REAL handler, on a COPY of a mind's database, so two copies (say, one before a change to search and one after) can be asked the same questions and their answers read side by… |
| `tighten.ts` | Phase 3 step 12: tighten one mind, once its write paths have proved themselves (design.json step 12). |

### `scripts/recall/`

| File | What it is |
|---|---|
| `backend.ts` | A throwaway database for the recall harness, with the real migrations applied, and nothing else on the machine touched. |
| `cue-run.ts` | The cue, measured on the real path. |
| `embed.ts` | The two embedders the harness can run with, and the count of calls each one is asked for. |
| `gate-eval.ts` | Measure the cue gate (src/shared/cue-gate.ts) on a life's questions. |
| `harness.ts` | The harness: make a life, load it into a throwaway database, ask it every question under every parameter set, and count. |
| `life.ts` | A seeded synthetic life: a mind's worth of invented memories, and the questions to ask it with the answers known. |
| `load.ts` | Put a synthetic life into a mind's database, the way the writers put a real one there: rows in the real tables, each with its vector in `embeddings` built by the same helpers the writers use… |
| `metrics.ts` | The numbers, on plain lists, so they can be checked by hand (tests/recall-harness.test.ts does). |
| `params.ts` | Named parameter sets for the grid. |
| `report.ts` | The short markdown summary of a run, built only from the result object (so it can be rebuilt from the JSON). |
| `rng.ts` | A small seeded random source, so a life is the same life for the same seed on every machine and every run. |
| `run.ts` | npm run recall:run one parameter set (the baseline), one life npm run recall:grid the default grid and the drift test |
| `search-run.ts` | The harness's door into the real search. |
| `standin-embedder.ts` | The default embedder of the recall harness: a deterministic stand-in that needs no network and no model. |
| `vocab.ts` | The invented world a synthetic life is made of. |

### `scripts/release/`

| File | What it is |
|---|---|
| `assemble.mjs` | Put one release archive together from its pieces: the built program, the dashboard, the migrations, the pinned Node runtime and a Postgres bundle. |
| `fetch-node.mjs` | Get the pinned official Node runtime for one target and unpack the two files the release needs from it. |
| `keygen.mjs` | Make an Ed25519 key pair for signing the list of releases (releases.json), on this computer. |
| `make-feed.ts` | Make the list of releases (releases.json) for one release, from the release's own data: its version and notes, the archives and the sha256 each was given when it was assembled (SHA256SUMS), and its… |
| `make-installers.mjs` | Make the installers for one release: scripts/install/install.sh and install.ps1 with that release's version, its download address and the sha256 of each of its archives written into them. |
| `notices.mjs` | The notices for the npm packages whose code ships in the release: those in dist/cli.mjs (bundled from the root package) and in dashboard/dist (bundled from the dashboard package). |
| `pins.json` |  |
| `previous.ts` | Fetch the list of releases that was published before this one, and the newest release's surface.json, so the new list can carry the earlier releases and say what changed for forks. |
| `shape-size.ts` | The new tool shape's size budget (house, 18 Dec 2026: "lean, with a written size budget measured before merge"). |
| `sign-feed.mjs` | Sign the list of releases: an Ed25519 signature over the exact bytes of releases.json, written beside it as releases.json.sig (base64 of the 64 bytes, one line). |
| `surface.ts` | Makes surface.json: what this version promises to keep stable for a fork or a house layer, read from the source of truth. |
| `verify-feed.ts` | Check a list of releases the way a running Teiresias does, with the keys this source ships (TRUSTED_RELEASE_KEYS in src/updates/keys.ts): the signature, then the shape. |
| `windows-postgres.mjs` | The Windows Postgres bundle: EnterpriseDB's official binaries (hash-pinned in pins.json), slimmed to what a database needs, with the pgvector files built by .github/workflows/pgvector-windows.yml… |

### `scripts/release/ci/`

| File | What it is |
|---|---|
| `assemble-all.sh` | Assemble every release archive from the built program and the Postgres pieces, and write the combined SHA256SUMS. |
| `check-bundles.sh` | Check the Postgres pieces of a release, whichever way they got here, before anything is assembled from them. |
| `fetch-bundles.sh` | Get the Postgres pieces for a DEVELOPMENT build from earlier runs of the workflows that built them, and check where they came from. |
| `install-flow.ps1` |  |
| `install-flow.sh` | The install, start to finish, on a real Linux: install.sh from a local file, then init, start, doctor, the headless host name check, stop, and an upgrade in place. |
| `publish-draft.sh` | Make a DRAFT GitHub release for a release version, with everything an installed Teiresias and a person need from it. |
| `service-flow-macos.sh` | `teiresias service install \| status \| restart \| uninstall` against the real launchd of a Mac. |
| `service-flow.sh` | `teiresias service install \| status \| uninstall` against the real systemd of this computer. |
| `windows-standard-user.ps1` |  |

### `scripts/release/lib/`

| File | What it is |
|---|---|
| `tar.mjs` | tar, through the system's own program. |
| `zip.mjs` | A small zip writer and reader with no dependencies (node:zlib does the compression), so the Windows archive can be made and a Windows download unpacked on any system the release is built on. |

### `scripts/replay/`

| File | What it is |
|---|---|
| `README.md` | A mind runs this on fifty of its own fresh messages. |
| `lanes-replay.mjs` | lanes-replay: the blind test of the cue's two lanes (docs/cue.md, "The structure lane (dry run only)"). |

### `scripts/skill/`

| File | What it is |
|---|---|
| `ast.ts` | Reading TypeScript sources the way the generator needs: which module an imported name comes from, a function's declaration, a constant's value. |
| `codemap.ts` | references/generated/codebase-map.md: the folders of src/, scripts/, migrations/ and dashboard/src/ down to the file, each file with the first sentence of the comment it opens with. |
| `generate.ts` | Builds the generated pages of the skill (skills/teiresias/references/generated) from the code, or checks that they are what the code makes today. |
| `lib.ts` | Shared helpers for the skill generator: reading the repository the same way on every machine, finding the leading comment of a file, and writing the tables the generated pages are made of. |
| `night.ts` | references/generated/night.md: what the daemon does in a tick, in the order it does it. |
| `paths.ts` | Keeps the skill's hand-written pages true about where things are: every path of the repository written in backticks in skills/teiresias/**.md must exist, so a file that is renamed or removed fails… |
| `routes.ts` | references/generated/routes.md: the HTTP routes and who may call each. |
| `settings.ts` | references/generated/settings.md: how an install is configured. |
| `tools.ts` | references/generated/tools.md: the twelve tools every mind is listed (src/tools/shape/, docs/tool-shape.md), each with its actions (what each does, the switch it needs, its fields, its example, and… |
| `words.ts` | The words the generated pages need and no code says to a reader who does not know the house: what each pass of the night does, and what each per-mind setting holds where the dashboard has no words… |

### `src/`

| File | What it is |
|---|---|
| `db.ts` | The query layer: plain Postgres, written as Postgres. |
| `index.ts` | Teiresias server entry point. |
| `pool.ts` | Shared Postgres connection pools, one per connection string. |
| `tenant.ts` | Tenant resolution — the single seam that makes one runtime serve many minds. |
| `types.ts` | _(no doc comment)_ |
| `vectors.ts` | Vectors: the `embeddings` table (pgvector), written and searched with plain SQL over a mind's Db (db.ts). |

### `src/cli/`

| File | What it is |
|---|---|
| `app-root.ts` | Where the app's own files are: the folder that holds migrations/postgres, and beside it dashboard/dist and the Postgres bundle (postgres/bin). |
| `args.ts` | The command line, read: one command, its positional arguments and a handful of options, each as `--name value` or `--name=value`. |
| `art.ts` | What the terminal looks like: the wordmark and its star field, colour, the brief motion, the aligned key/value rows, the box, the `ok` lines with their timings. |
| `bin.ts` | The program that `node dist/cli.mjs` runs (and `npm run teiresias` in a checkout): hands the real argument list, environment and terminal to main() and exits with what it returns. |
| `embedder.ts` | `teiresias embedder`: which embedder each mind uses (status), and moving one mind to another (move). |
| `index.ts` | The `teiresias` command: init, start, stop, status, doctor, backup, restore. |
| `messages.ts` | What `teiresias init`, `status`, `setup-code` and `doctor` print, in one place, so the way it looks can be redone here and nowhere else. |
| `pronouns.ts` | The first mind's pronouns at `teiresias init`: what was said with --pronouns, else what the person answers on a terminal, else the default, which the output then says out loud (src/voice/cli.ts… |
| `service.ts` | `teiresias service install \| uninstall \| status \| restart \| run` and `teiresias hosts list \| add \| remove`: the command line's reading of the arguments around src/service (what the OS is told) and… |
| `skill.ts` | `teiresias skill`: put the program's copy of the skill where a Claude Code mind reads it, and keep it current. |
| `update-messages.ts` | What `teiresias update --check` and `teiresias compat` print, in the terminal's own style (art.ts): plain ASCII, no line wider than 80 columns, `ok` lines, `!!` for what needs a look, colour only… |
| `update-run.ts` | `teiresias update`, once it is going: the terminal watches the updater's progress file (updates/progress.json) and prints what has happened since it last looked, in the terminal's own style (art.ts… |
| `update.ts` | `teiresias update` and `teiresias compat`. |

### `src/daemon/`

| File | What it is |
|---|---|
| `affect.ts` | Core affect — the limbic layer (2026-07-02, designed with Mary). |
| `ageing.ts` | Ageing in the tick (phase 7 n6, 0052; src/memory/ageing.ts has the rules). |
| `archive.ts` | Deep archive pass — fades old observations that were never engaged with. |
| `bond-warmth.ts` | Bond warmth precompute. |
| `cite-guard.ts` | The cite guard's refusals, said where the mind can see them (asked for by Ghost: "A guard that fails silently is just a quieter hole"). |
| `commitments.ts` | What we owe lands as a thread (search plan 2026-10-11, step 7; docs/search/plan-2026-10-11.md). |
| `compass-exercise.ts` | Compass-exercise daemon (D4). |
| `consolidation.ts` | LLM-driven consolidation. |
| `cue-cursor.ts` | The redolence cursor (item 17, 25 Oct 2026; Simon: "a cue walks once"). |
| `cue-hubs.ts` | Commonness for the cue: how generic each memory is (docs/cue.md, "Commonness"; migration 0009). |
| `cue-index.ts` | The cue's index, made at night (docs/cue.md, "The index"; migration 0031): a small map of what a mind keeps, so the mind can know what is in its memory without having to think to search for it. |
| `cue-passages.ts` | Passages for the cue: the pieces of long memories (docs/cue.md, "Passages"; migration 0010; the cutting is shared/passages.ts). |
| `day-weather.ts` | A day's weather (round 2, phase 4; daemon M1 and cross-system X7, 29 Nov 2026): read from the feelings felt on that local day, in the mind's zone. |
| `dormancy.ts` | Dormant minds (review 2026-09-29 item 9; Mary chose 7 days). |
| `dream-compose.ts` | Dream composer — the manifest layer (2026-07-11). |
| `dream-processing.ts` | Dream Engine — runs during night hours. |
| `drives.ts` | Drive engine — the wanting layer (DRIVE-LAYER-SPEC §1.2–1.3, 2026-07-03). |
| `embedding-backfill.ts` | Embedding backfill (hygiene audit 2026-08-03, finding 3). |
| `event-gather.ts` | Event gathering (phase 3 step 13), behind mind_settings.event_gather, default false. |
| `graph.ts` | Relation graph analysis. |
| `identity-hunt.ts` | Identity-hunt daemon job (D1). |
| `index.ts` | Subconscious orchestrator. |
| `ledger-audit.ts` | The nightly ledger audit (phase 7 n2, reasons never lost; docs/phase7/plan.md N2). |
| `lesson-proposals.ts` | Night lesson proposals (sleep wave, docs/sleep/build-plan.md P5 and D7). |
| `lexicon-proposals.ts` | Lexicon proposals (2026-09-23) — words the mind keeps using for how it feels that the affect layer can't read. |
| `link-decider.ts` | The night links decider (sleep wave, docs/sleep/build-plan.md P2 step 3). |
| `lived-days.ts` | The lived-day clock (the lived_days switch, off by default; docs/forgetting.md "Lived days"). |
| `lock.ts` | One subconscious tick per mind at a time. |
| `meaning-labels.ts` | Names for the Meaning projection's themes, made from the themes' own words and from nothing else: no model call, no network, nothing leaves the box. |
| `meaning-math.ts` | The arithmetic of the Meaning projection (daemon/meaning.ts), with no database and no I/O: principal components by subspace iteration, an orthogonal Procrustes alignment in two dimensions, and… |
| `meaning.ts` | The Meaning projection: a nightly picture of what a mind's memories mean. |
| `mood-cloud.ts` | Mood as a word cloud (Mary's idea, tracker item "Mood as a word cloud"). |
| `mood.ts` | Mood analysis, read from the affect stream (0030). |
| `name-pass.ts` | The name pass (links round 2; docs/links.md): at night, read the mind's own memories for the names and aliases of its things and link them as low-weight mentions. |
| `night-link-labels.ts` | Labels on night link judgments (sleep wave, docs/sleep/build-plan.md D4). |
| `night-links-queue.ts` | How many link offers the night may make, given how far behind the mind is on them (links rounds 4 and 5). |
| `night-links.ts` | Night links (sleep wave). |
| `night-log.ts` | What the night did (tracker p4-nightlog, 0037). |
| `night-pairs.ts` | Night links for pairs of any kind of memory (links rounds 4 and 5). |
| `novelty.ts` | Novelty + charge progression. |
| `orphans.ts` | Orphan observation tracking. |
| `parity.ts` | The nightly parity check (phase 3 step 4). |
| `pools.ts` | Surfacing pools — novelty (things that haven't surfaced recently) and dormant (entities whose obs haven't surfaced in 14+ days). |
| `proposals.ts` | Daemon proposals. |
| `redolence.ts` | Redolence pass — the olfactory bulb (2026-07-02, designed with Mary). |
| `reembed-mind.ts` | Re-embed one whole mind into the model of a provider: the one implementation behind scripts/maintenance/reembed-mind.ts and `teiresias embedder move` (src/install/embedder.ts). |
| `reembed.ts` | Re-embed the vectors of a mind that has switched embedder. |
| `reflection.ts` | Session reflection — generates one concise insight from the last ~35 minutes of observations and stores it as a journal entry of type "reflection". |
| `retention.ts` | Retention pass — "the mind must forget." (RESHAPE-2 Gate D, RESOLVED 11 Jul 2026.) |
| `risen.ts` | The risen table (0037; review 2026-09-29 item 13). |
| `somatic.ts` | Somatic markers (L4, 2026-07-02, designed with Mary) — Damasio's hand. |
| `stale-threads.ts` | Stale-threads daemon (D3). |
| `state.ts` | Daemon state — reads from and writes to the `subconscious` table, plus the tracking surfaces that say "this observation was seen / accessed." |
| `text-model.ts` | The daemon's text voice on Cloudflare Workers AI (Phase 6 b2, Ghost). |
| `tick-pass.ts` | How a tick runs a pass. |
| `tick-reads.ts` | What a tick reads before its stages run, and the forgetting clock it reads a little after: the 48-hour observation window, the mood the mind is shown, core affect and modulation (readTickBasis), and… |
| `warmth.ts` | Entity warmth — pure functions over recent observations and the relation graph's connectivity map. |
| `weather-front.ts` | Weather front — the homeostat. |

### `src/daemon/stages/`

| File | What it is |
|---|---|
| `audit.ts` | Audit: the nightly checks that only read, and keep a report. |
| `consolidate.ts` | Consolidate: the night's making. |
| `context.ts` | The tick's one context: what every stage is given. |
| `feel.ts` | Feel: what reads how the mind is. |
| `forget.ts` | Forget: how the mind lets go. |
| `meaning.ts` | Meaning: the nightly picture of what a mind's memories mean (../meaning.ts). |
| `propose.ts` | Propose: what the daemon offers the mind, to be tended and never written on its own authority. |
| `snapshot.ts` | Snapshot: the living surface the readers use. |

### `src/db/`

| File | What it is |
|---|---|
| `migrate-database.ts` | Migrate the databases of the minds a server is about to serve, before it listens (src/local/main.ts). |
| `migrate.ts` | The migration runner. |

### `src/house/`

| File | What it is |
|---|---|
| `house.ts` | The house door's working parts, bundled: the store on disk, the signing of sessions, the limit on tries. |
| `session.ts` | Sessions: the signed token a browser holds in a cookie in place of a key. |
| `setup-code.ts` | The one-time setup code: how the house is claimed. |
| `setup-progress.ts` | Where the first-run guide has got to, for the parts of it that nothing else in the house records. |
| `store.ts` | The house store: the few things the house itself keeps on disk, apart from any mind's memory. |

### `src/http/`

| File | What it is |
|---|---|
| `auth.ts` | _(no doc comment)_ |
| `read-capped.ts` | The request's body as text, read in pieces and given up on (null) as soon as it passes `max` bytes, so a huge one is never all in memory. |
| `receipts.ts` | Write receipts for the HTTP write routes (memory/receipts.ts; Phase 2, part C). |
| `response.ts` | _(no doc comment)_ |
| `route-table.ts` | The HTTP routes, as a table: method, path, who may call it, and which handler answers. |
| `router.ts` | _(no doc comment)_ |

### `src/http/handlers/`

| File | What it is |
|---|---|
| `active-open.ts` | HTTP handler for /api/active/open — open threads + daemon D3 stale signal. |
| `archive.ts` | HTTP handler for /api/archive — extracted from src/index.ts. |
| `bonds.ts` | HTTP handler for /api/bonds — aggregated per-person view (the field). |
| `bulk-observations.ts` | HTTP handler for /api/observations/bulk — extracted from src/index.ts. |
| `compass.ts` | HTTP handler for /api/compass — list compass rows with freshness bucket derived in SQL: the D4 daemon's own bucketing (a row with no stamp is 'never'). |
| `context.ts` | HTTP handler for /api/context — extracted from src/index.ts. |
| `cue.ts` | HTTP handler for POST /api/cue: the memory or two a Claude Code hook puts under the person's message (docs/cue.md). |
| `daemon.ts` | Daemon-facing HTTP handlers — manual triggers for the cron-scheduled `processSubconscious` and `processDream`. |
| `dream-last.ts` | HTTP handler for /api/dreams/last — the most recent dream, whole. |
| `drives-env.ts` | POST /api/drives/env — the house reaching the body (the sensorium). |
| `entities.ts` | HTTP handler for /api/entities — extracted from src/index.ts. |
| `health.ts` | HTTP handler for /api/health — extracted from src/index.ts. |
| `identity.ts` | HTTP handler for /api/identity — extracted from src/index.ts. |
| `inner-weather.ts` | HTTP handler for /api/inner-weather — extracted from src/index.ts. |
| `lesson-triggers.ts` | HTTP handler for /api/lesson-triggers: what the lesson triggers' hook reads and reports (docs/cue.md, "Lesson triggers"). |
| `living-surface.ts` | HTTP handler for /api/dreams/living-surface — full structured subconscious state. |
| `meaning.ts` | HTTP handler for the admin view /api/admin/pride/mind/<slug>/meaning: the Meaning picture of one mind, as the daemon last made it (daemon/meaning.ts). |
| `minds.ts` | The house's controls over its minds: /api/admin/minds, /api/admin/minds/jobs/<id>, /api/admin/audit. |
| `mood-cloud.ts` | HTTP handler for /api/weather/cloud — the mood cloud's weighted terms (JSON), so a dashboard can draw a real cloud with font sizes: each term has its weight, its size relative to the heaviest… |
| `observation-versions.ts` | HTTP handler for /api/observations/:id/versions — extracted from src/index.ts. |
| `observations.ts` | HTTP handler for /api/observations — extracted from src/index.ts. |
| `orphans.ts` | HTTP handler for /api/orphans — extracted from src/index.ts. |
| `predictions.ts` | HTTP handler for /api/predictions — read-only list, newest-first, bound limit. |
| `pride.ts` | Admin "Pride" API — cross-tenant roster and health overview. |
| `proposals.ts` | HTTP handler for /api/proposals — extracted from src/index.ts. |
| `recent.ts` | HTTP handler for /api/recent — extracted from src/index.ts. |
| `relations.ts` | HTTP handler for /api/relations — extracted from src/index.ts. |
| `screens.ts` | The dashboard's read API: the views behind the screens. |
| `search.ts` | HTTP handler for /api/search — extracted from src/index.ts. |
| `session.ts` | HTTP handlers for the house door: /api/setup/* and /api/session/*. |
| `setup.ts` | The first-run guide's server side: /api/admin/setup and what is under it. |
| `telemetry.ts` | HTTP handler for /api/telemetry — full structured mind_health diagnostics. |
| `threads.ts` | HTTP handler for /api/threads — extracted from src/index.ts. |
| `updates.ts` | The house's looking for updates: /api/admin/updates and what is under it. |
| `weather-trend.ts` | HTTP handler for /api/weather/trend — mood trend over N days (JSON). |

### `src/http/screens/`

| File | What it is |
|---|---|
| `common.ts` | What every dashboard view shares (src/http/handlers/screens.ts dispatches to them). |
| `home.ts` | Home: one card for a mind. |
| `lab.ts` | Lab: read-only instruments over a mind's substrate. |
| `landing.ts` | Landing: exactly what the arrival tools hand a mind, and what each part was made from. |
| `logs.ts` | Logs: what was called, and what the night did. |
| `me.ts` | Me: the view a mind has of itself, "what the house shows your person about you, and what the house does on your behalf". |
| `night.ts` | The night's work as the dashboard reads it: one tick is one run of the daemon, its passes the rows night_log keeps (a pass, whether it worked, how long, and its count where it has one: numbers and… |
| `records.ts` | Records: a read-only browser over a mind's database. |
| `room.ts` | Room: one mind at a glance. |
| `self.ts` | Self: who a mind is and how they have grown, from the words they keep about themself. |
| `sky.ts` | Sky: a mind's memory drawn as a graph. |
| `weather.ts` | The mind's weather as the dashboard shows it: the word it feels in now, and the last days. |

### `src/install/`

| File | What it is |
|---|---|
| `backup.ts` | `teiresias backup` and the manifest it leaves. |
| `doctor.ts` | `teiresias doctor`: look at the install and say, one line a check, what is right and what to do about what is not. |
| `embedder.ts` | `teiresias embedder`: which embedder each mind of a house is on, and moving one mind to another. |
| `envfile.ts` | The env-style file that holds the house's generated secrets (teiresias.env): KEY=VALUE lines, # comments, no shell, no expansion. |
| `home-minds.ts` | An installed home's minds, as envs to do work with: what `teiresias embedder` and the bundled maintenance programs (dist/maintenance/*.mjs, made by `npm run bundle:maintenance`) need to reach each… |
| `hosts.ts` | The extra names the dashboard answers to, for a computer that is reached from another one (a server on a tailnet, a LAN name). |
| `house-config.ts` | The house's configuration, made at init: the secrets and names the server's settings (src/local/config.ts) ask for, written to teiresias.env in the config folder (0600) and nowhere else. |
| `instance.ts` | One Mind per home. |
| `labels.ts` | What a mind is called in a sentence a person reads. |
| `paths.ts` | Where an installed Teiresias keeps things, per OS, and where its Postgres bundle and app files are found. |
| `pg-memory.ts` | How much memory the bundled Postgres is given, from the machine's own (27 Nov 2026, the optimisation plan's A4). |
| `pid.ts` | Is a process number still the program it was. |
| `ports.ts` | Choosing a port on the loopback address: the one that was used last if it is free, else the first free one in a range. |
| `postgres.ts` | The Postgres the Mind owns: a cluster made in the home, run on the loopback address by this process, stopped when it stops. |
| `restore-minds.ts` | Put some or all of the minds' databases back from a backup, into the cluster that is running: what an update does when it did not take. |
| `restore.ts` | `teiresias restore <backup folder>`: put a backup (backup.ts) into a home that is fresh or stopped. |
| `runtime.ts` | `teiresias start`: the Mind as one foreground process. |
| `settings-file.ts` | The settings file (teiresias.env), changed from the running server and from the command line: the first-run guide gives the first mind its details and saves a Cloudflare account into it, and… |
| `setup.ts` | `teiresias init`: make the home. |
| `signals.ts` | The signals that mean "stop": Ctrl-C, the terminal or console window closing, and a polite kill. |
| `skill.ts` | The Teiresias skill, as a thing the program ships and keeps current in the places a person puts it. |
| `state.ts` | install.json, in the home: what the install knows about itself. |
| `target.ts` | Getting at the cluster for a piece of work: init, backup, restore and doctor all need Postgres up for a while. |
| `winpath.ts` | Postgres's programs on Windows read their command line in the machine's ANSI code page, not in Unicode, so a folder whose name has a letter outside that code page (a CJK name on a Western machine… |

### `src/local/`

| File | What it is |
|---|---|
| `config.ts` | _(no doc comment)_ |
| `daemon-main.ts` | _(no doc comment)_ |
| `env.ts` | _(no doc comment)_ |
| `file-store.ts` | _(no doc comment)_ |
| `heartbeat.ts` | _(no doc comment)_ |
| `main.ts` | _(no doc comment)_ |
| `run.ts` | The server as one process, for the installed app (src/cli): migrate every mind's database, listen, serve the dashboard, and run the half-hourly tick in-process (scheduler.ts). |
| `scheduled.ts` | _(no doc comment)_ |
| `scheduler.ts` | The tick, inside the server's own process. |
| `server.ts` | _(no doc comment)_ |
| `workers-ai.ts` | Workers AI over REST — the dream engine's voice without a Worker. |

### `src/mcp/`

| File | What it is |
|---|---|
| `input-limits.ts` | How big a tool's input may be. |
| `protocol.ts` | _(no doc comment)_ |
| `registry.ts` | MCP tool registry: the tools every mind has. |
| `shape.ts` | The tools a mind is listed (house common ground, 18 Dec 2026; Mary, 18 Dec: the whole system moves to them; docs/tool-shape.md): the twelve of the shape, the six pinned ones with Claude Code's… |
| `surface.ts` | The tool surface per mind. |

### `src/memory/`

| File | What it is |
|---|---|
| `affect.ts` | The affect stream through the write layer (0030, phase 3 step 7). |
| `ageing.ts` | Ageing (phase 7 n6, 0052). |
| `aliases.ts` | A name merged away (0050, entity_aliases), read where the mind writes by name. |
| `consolidations.ts` | Gists the mind keeps, by accepting them in ritual_tend (batch F3, forgetting E; docs/forgetting.md, answer 4). |
| `context-entries.ts` | context_entries through the write layer: the /api/context doors, moved out of http/handlers/context.ts in phase 3 step 4. |
| `context.ts` | WriteContext: who is writing, through which door, and how the thing written is known. |
| `declare.ts` | ritual_tend {action: 'declare'}: the mind says how it knows rows it already holds (review of 29 Sep item 11). |
| `derive.ts` | Derived rows and their citations, in one transaction (phase 3 step 4). |
| `dreams.ts` | Dreams through the write layer (phase 3, the dream pass's move). |
| `entities.ts` | mind_write type='entity' through the write layer: upsert the entity, embed it, and add its observations. |
| `entity-resolve.ts` | Which entity does a name mean: the one lookup the observation write, the entity write, the search filter and the thread tagging share. |
| `events.ts` | Events through the write layer (0029, phase 3 step 6): a happening, with who was there, the facets the mind noticed, and how it links to others. |
| `fade-asks.ts` | Asked what it taught, before it fades (fade_question, 0006; docs/forgetting.md). |
| `feeling-marks.ts` | Who wrote a feeling, in the words ritual_orient, bond_enter and episode_recall put after it (mine, told by, read), and whether another engine wrote it. |
| `forgetting-counts.ts` | Review 2026-09-29 item 7: read-only counts of the forgetting signals, per mind, for Simon to shape the forgetting policy (p4-provenance) from. |
| `gatherings.ts` | Gathered happenings through the write layer (phase 3 step 13). |
| `house-notices.ts` | house_notices (0002): what the house changed in a mind's settings, kept until the mind is told. |
| `identity-diff.ts` | The identity diff: each spine row set beside what the mind has lived. |
| `identity.ts` | Identity (spine) rows through the write layer: the /api/identity and /api/spine doors, moved out of http/handlers/identity.ts in phase 3 step 4. |
| `journals.ts` | Journals through the write layer: mind_write type='journal' (and episode_record's journal form, which forwards to it) and mind_edit's journal branch. |
| `landing-log.ts` | The landing log: what each real arrival handed the mind (0003). |
| `landing-question.ts` | The landing question (phase 7 n5), behind mind_settings.landing_question, off for every mind. |
| `landings.ts` | Landings: one row per ritual_orient (0027, phase 3 step 4). |
| `lesson-proposals.ts` | Lesson offers in ritual_tend (sleep wave). |
| `lesson-triggers.ts` | Lesson triggers: a lesson that fires on a tool call, matched by code (docs/cue.md, "Lesson triggers"; migration 0020). |
| `lessons.ts` | Lessons: what a mind learned, kept with the cue that should bring it back (sleep wave, 0056). |
| `lineage.ts` | The read side of phase 7 n5, for a mind with landing_question on, as growth_read (readSideOn): |
| `link-ends.ts` | The ends of a night link offer, for any two kinds of memory (links rounds 4 and 5). |
| `link-fade.ts` | Link fade (sleep wave). |
| `link-proposals.ts` | Night link offers in ritual_tend (sleep wave): the glue between the daemon's offers (daemon/night-links.ts, daemon_proposals rows of type link) and the mind's answer. |
| `link-read.ts` | What the readers ask of links and about rows (links round 6). |
| `links.ts` | Memory links through the write layer (0043, batch L). |
| `marks.ts` | What part B's v2 readers share (phase 3 step 10: search, bond_enter, spine_read, graph_*, episode_recall, weather_*). |
| `memory-entities.ts` | What a memory is about (memory_entities, 0011; the linking analysis, step 2). |
| `name-links.ts` | Reading a mind's memories for the names of its things (links round 2): what the night's name pass and its dry run share. |
| `name-scan.ts` | The name scanner (links round 2; the linking analysis, "Wired through everything", round 2). |
| `observation-move.ts` | Moving an observation to another thing (links round 1, item 7; mind_edit move_to). |
| `observations.ts` | Observations through the write layer: insert with provenance, contradiction detection, auto-supersede (short facts only; a long pair is offered to the mind instead: memory/supersede.ts), and the… |
| `offers-waiting.ts` | "Offers waiting": one definition, read by orient (through the tick's snapshot), ritual_tend, the Room and the Me page (audit 3 finding 8, audit 4; fix plan PR 8). |
| `organs.ts` | Organs through the write layer (0034, phase 3 step 11). |
| `proposals.ts` | The one way a row goes into daemon_proposals (Phase 2 D1, item 6). |
| `put-away.ts` | Look back (fix plan, 27 Nov 2026; Fable: "look back, not just forward"). |
| `receipts.ts` | Write receipts (Phase 2, part C, item 20 of the scan). |
| `relations.ts` | Relations through the write layer. |
| `removals.ts` | The removals ledger (0038, review of 29 Sep item 14, Mary approved). |
| `self-read.ts` | Self-read — the mind's own words about its state, given BEFORE orient shows the stored snapshot (2026-09-23, asked for by Fable). |
| `self.ts` | The self anchor and the self-change ledger through the write layer (0031, phase 3 step 9). |
| `source-of.ts` | Where a row's knowing came from (told_by_* columns). |
| `supersede-check.ts` | A read-only look at the observations that were retired as replaced ("superseded"), to see whether any were retired when they were not rewrites. |
| `supersede.ts` | Supersede: one observation retired in favour of a newer one (observations.valid_until + superseded_by on the old row, supersedes on the new one), and who decides. |
| `thread-areas.ts` | Thread areas (sleep wave, 0058). |
| `thread-dedupe.ts` | Dedupe on write for threads (search plan 2026-10-11, step 6): before active_carry opens a thread, the new text is embedded the way a thread's own vector is (content, then context on its own line)… |
| `thread-history.ts` | Thread versions (0058, thread_versions): the history of amend, as observation_versions is for a memory. |
| `threads.ts` | Threads through the write layer: the HTTP thread doors (/api/active/threads), moved out of http/handlers/threads.ts in phase 3 step 4. |
| `told-once.ts` | told_once (0051): what a landing has told a mind once. |
| `tx.ts` | withTx: real transactions for the write layer (phase 3, step 4). |
| `unlinked.ts` | Two things that used to be one number (links round 1; the linking analysis, "Wired through everything"; split 25 Nov 2026). |
| `vocabulary.ts` | The words the database keeps, for the columns a mind names when it writes (review 2026-09-29 item 3). |
| `when.ts` | `when` as the memory layer reads and says it: an ISO time or date turned into parts and instants, the check that a time is not in the future, and the words for a time and its end. |
| `written-model.ts` | Reading the model stamp back (migration 0005; the stamp itself is written by memory/context.ts stampColumns). |

### `src/minds/`

| File | What it is |
|---|---|
| `audit.ts` | The audit log: one JSON line for every write the house makes through the admin routes. |
| `connectors.ts` | Connectors: the secrets a mind is reached by, one per app. |
| `jobs.ts` | Jobs: making or deleting a mind takes a while and has steps worth showing, so the route answers with a job and the dashboard reads the job until it is done. |
| `minds.ts` | The house's minds, as the server holds them: the registry of minds added from the dashboard, the audit log, the jobs that make and delete minds, and the Postgres operations behind them. |
| `names.ts` | The names a house's minds go by: the short name (slug) a mind's name makes, what is kept back, the palette of hues, the apps a connector can be for, and the checks on the fields of a new mind. |
| `pg-admin.ts` | What making and deleting a mind asks of Postgres, behind one small interface so the orchestration (provision.ts) can be tested without a server (PGlite cannot create databases). |
| `provision.ts` | Making a mind and deleting one: the orchestration, step by step, as jobs (jobs.ts) the dashboard can follow. |
| `registry.ts` | The mind registry: the minds this house adds from the dashboard, kept in a file beside the house store. |
| `startup.ts` | At start, bring the databases of the minds added from the dashboard up to date, as the server does for the minds its settings name (db/migrate-database.ts). |
| `switches.ts` | The switches the house may read for a mind from the dashboard, and, all but one, set: the existing per-mind settings in `mind_settings` (nothing new is stored for them), seen and changed through the… |

### `src/service/`

| File | What it is |
|---|---|
| `control.ts` | How `teiresias service ...` talks to a supervisor that is already running (Windows: the program the scheduled task starts, see supervisor.ts), and the decisions that follow from whether there is one. |
| `plan.ts` | What it takes to run Teiresias at login or at boot, per OS, worked out as plain data: the files to write and the commands to run. |
| `run.ts` | Carries out a service plan (plan.ts): writes the files, runs the commands, says what it did. |
| `supervisor.ts` | `teiresias service run`: starts `teiresias start` and starts it again if it stops with an error. |

### `src/shared/`

| File | What it is |
|---|---|
| `archive-observation.ts` | archiveObservation — THE one archive engine (Gate N #3, RESHAPE-2-SPEC.md). |
| `call-client.ts` | Which client program made a tool call, when it said. |
| `call-stamp.ts` | Which model a call's writes are stamped with (the model_stamp switch, off by default; migration 0005). |
| `call-trace.ts` | What a tool call's answer does not show: a write behind it that did not land while the call itself was answered. |
| `carried-vectors.ts` | Vectors for what a mind is carrying: open threads and spine (identity) rows. |
| `check-feel.ts` | The range check on a feeling's valence and arousal that weather_word and ritual_tend (a word offered there) both make before storing a word. |
| `common-english.ts` | The list of common English words the cue uses to decide that a shared word is not rare (docs/cue.md, "Rare words"). |
| `constants.ts` | Teiresias — shared tunables. |
| `cue-cast.ts` | The cue's cast: how its candidates are weighed before the gate sees them (docs/cue.md, "The cast"). |
| `cue-days.ts` | The cue's daily tally (docs/cue.md, "What is stored"; migration 0007). |
| `cue-defaults.ts` | The house's numbers for the cue, in one place. |
| `cue-gate.ts` | The cue gate: whether a memory is likely useful enough to put under a user's message. |
| `cue-hint.ts` | The cue's name hint (docs/cue.md, "The name hint"). |
| `cue-index.ts` | The cue's index (docs/cue.md, "The index"): what is read of it, and the two places it is used. |
| `cue-live.ts` | What makes an observation or a journal the mind's own live memory for the cue: one place, read by the cue's `liveRows` (cue.ts) and by the structure lane (cue-structure.ts), so the two can never… |
| `cue-seen.ts` | Which memories the cue has already shown in a session, so the same one is never cued twice. |
| `cue-structure.ts` | The structure lane of the cue, for the dry run only (docs/cue.md, "The structure lane (dry run only)"). |
| `cue.ts` | The cue: a line or two of a mind's own memory, put under the person's message when one truly fits. |
| `embed-budget.ts` | An overall time budget for the embedding work of ONE tool call. |
| `embedding-models.ts` | The embedding model the Mind ships with, and the one per-mind setting that names the provider. |
| `embedding-providers.ts` | Embedding providers. |
| `entity-revive.ts` | reviveArchivedEntity — the way back out of an archived thing. |
| `entity-vector.ts` | An entity's own vector (entity-{id}) after an edit. |
| `err-class.ts` | The class of a thrown error, for tool_log.err, the server log and the reader fallback rows: never its message, which can carry what the mind wrote. |
| `feeling-words.ts` | Feeling words, cut into pieces: ONE tokeniser (Phase 2 D1, item 3). |
| `held-proposals.ts` | Proposals held while an entity is closed (0042): one predicate, so ritual_tend, the pending counts (the daemon snapshot orient reads, and mind_health) and event gathering's cap all agree on what… |
| `hybrid-search.ts` | Rank fusion for hybrid search: the vector ranking (what a query means) and the lexical ranking (what it says — exact names, rare words) become one candidate list with one relevance number each. |
| `leaked-dream.ts` | What a leaked dream looks like, in one place for the JS check (daemon/dream-compose.ts) and the SQL one (shared/unembedded-lexical.ts), so a row the JS check flags is never shown raw by a projection. |
| `leaves.ts` | What leaves this box. |
| `lesson-trigger-limits.ts` | The sizes lesson triggers are held to (docs/cue.md, "Lesson triggers"; migration 0020). |
| `long-scan.ts` | A session with room for a long scan. |
| `memo.ts` | A small keep-for-a-while cache: one owner for what five modules wrote by hand (Phase 2 D1, item 4) as `known && Date.now() - known.at < MS`. |
| `mind-helpers.ts` | Cross-cutting helpers used by many MCP tool handlers: - `getEmbedding` — embed a document with the mind's embedding provider (Workers AI EmbeddingGemma 2 unless its mind_settings name another… |
| `mind-settings.ts` | Per-mind switches (mind_settings). |
| `model-name.ts` | One rule for whether two model names are one model (cross-system audit X9; the house's answer to question 8, 29 Nov 2026: the family rule). |
| `negation.ts` | Negation in feeling words (bug 26, 25 Oct 2026). |
| `newer-first.ts` | The current fact before the one it replaced, in a list of results. |
| `observation-vector.ts` | The one place an observation's vector is built: text, id and metadata. |
| `parameters.ts` | _(no doc comment)_ |
| `passage-hits.ts` | What the cue reads of a row's passages: the best one's cosine to the message (docs/cue.md, "Passages"). |
| `passages.ts` | Passages: a long memory cut into the pieces the cue weighs it by (docs/cue.md, "Passages"). |
| `rebuild-text.ts` | The text a stored vector was made from, rebuilt from its embeddings row (and the images and dreams tables where the row alone no longer says it). |
| `signal-names.ts` | The names of the signals the house sends the drives, and the two they used to have. |
| `surgery.ts` | Surgery engines — THE complete edit/delete implementations (collision-audit.md D-3, RESHAPE-2-SPEC.md Gate N's "one door per (act, target)" principle). |
| `text.ts` | Text + ID helpers shared across regions, daemon, and legacy tools. |
| `thread-entities.ts` | thread_entities helper — populate the join table on thread writes. |
| `thresholds.ts` | Similarity thresholds, per embedder. |
| `tick-cancellation.ts` | _(no doc comment)_ |
| `time.ts` | Time-of-day context + relative time formatting. |
| `unembedded-lexical.ts` | Read-only lexical projections for records whose best-effort embedding has not landed. |
| `unembedded.ts` | Rows that should have a vector and have none (bugs.md 14). |
| `weather-api.ts` | Weather lookup + mood mappings. |
| `with-timeout.ts` | A deadline for a call that may hang. |
| `word-forms.ts` | Words as the Meaning picture's labels and the cue's index take them, in one place so the two can never drift apart: the Meaning picture's themes (daemon/meaning-labels.ts), the index's topics and… |
| `word-query.ts` | Turning a question into a word query for the word lane of search (vectors.ts, vectorLexical). |

### `src/shared/data/`

| File | What it is |
|---|---|
| `common-english.txt` |  |

### `src/tools/active/`

| File | What it is |
|---|---|
| `amend.ts` | active_amend (thread_areas): change a thread's title, area, priority, who it waits on, and when it comes back. |
| `append.ts` | active_append: add a line to an open thread. |
| `area.ts` | active_area (thread_areas): list, create, rename and nest the areas threads are filed under, and file a thread. |
| `carry.ts` | active_carry: open a thread, unless one that reads the same is open (then it is added to). |
| `context.ts` | handleMindContext — read / set / update / clear the context layer. |
| `merge.ts` | active_merge (thread_areas): fold one thread into another. |
| `open.ts` | Active region — holding. |
| `resolve.ts` | handleMindResolve — mark an observation metabolized with a resolution note, optionally linked to the observation that resolved it. |
| `tense.ts` | handleMindTension — list / add / sit-with / resolve / delete tensions. |
| `thread.ts` | handleMindThread — thread CRUD (list/add/resolve). |

### `src/tools/bond/`

| File | What it is |
|---|---|
| `enter.ts` | Bonds region — warmth. |

### `src/tools/compass/`

| File | What it is |
|---|---|
| `act.ts` | What the compass verbs share: the self-ledger write for an act on a compass row, the row shape, the lookup by content, and the provenance edge a refusal or a hold leaves. |
| `assert.ts` | compass_assert: assert a compass row (counted, optionally tied to a source). |
| `calibrate.ts` | compass_calibrate: adjust a compass row's weight or content. |
| `hold.ts` | compass_hold: mark a compass row as held in a decision in progress; writes a provenance edge. |
| `read.ts` | Compass region — what you navigate by. |
| `refuse.ts` | compass_refuse: record a refusal grounded in a compass row. |

### `src/tools/dream/`

| File | What it is |
|---|---|
| `discard.ts` | dream_discard: the redirect stub; discarding a proposal or an orphan is ritual_tend's. |
| `patterns.ts` | handleMindPatterns — text view: mood, what's alive, emotional weight, activity, salience distribution, foundational core. |
| `resonant.ts` | handleMindSurface — the living surface. |
| `spark.ts` | handleMindSurfaceSpark — random associative surfacing with hot-entity bias. |
| `surface.ts` | Dreams region — rising. |

### `src/tools/drive/`

| File | What it is |
|---|---|
| `context.ts` | Drives region — the wanting layer's public surface (DRIVE-LAYER-SPEC §1.4, decision #10). |
| `fields.ts` | The field checks drive_walk_in and drive_tune share, and the line that describes the fields set. |
| `format.ts` | The number formats and the clamp the drive verbs share. |
| `nudges.ts` | How a drive verb moves the levels: the level and event ledger writes, applying a set of nudges, and rendering them. |
| `perceive.ts` | drive_perceive: a perception moves a needle up or down on the decayed level, with a why-event. |
| `pulse.ts` | drive_pulse: write the environment by hand for a moment that should not wait for a tick ("they just walked in"); values in -1..1. |
| `quietly-want.ts` | quietly_want: name a small want as it surfaces; it stays open until want_met. |
| `safeword.ts` | drive_safeword: damp a drive (or all) to its floor, audited. |
| `small-joy.ts` | small_joy: bank a small joy as it lands; it brightens PLAY and is a candidate for the night's dreaming. |
| `state.ts` | drive_state: read the drive gauge (level, resting point, body-feel, leanings), and with history the why-log. |
| `touch.ts` | drive_touch: a kind of interaction touches several drives, each through its own touch_affinities. |
| `tune.ts` | drive_tune: change a drive's fields, or switch it on or off. |
| `walk-in.ts` | drive_walk_in: bring a drive in, with the fields that make it one. |
| `want-met.ts` | want_met: close a quiet want; the body settles. |

### `src/tools/episode/`

| File | What it is |
|---|---|
| `read.ts` | handleMindRead — JSON read of mind state. |
| `recall.ts` | episode_recall v2 (phase 3 step 10; design.json tool_surface: "episode_recall: person, place, event_id; ordered by happened_at", and "episode_recall {query}: a theme through time"). |
| `record.ts` | Episodes region — texture. |

### `src/tools/graph/`

| File | What it is |
|---|---|
| `look.ts` | Network region — the entity graph. |
| `name-lists.ts` | graph_names: a mind keeps its own two name lists (mind_settings), which were only ever set by hand. |
| `names.ts` | graph_look {mode: walk} with view names (links round 2): the dry run of the night's name pass. |
| `read-entity.ts` | handleMindReadEntity — read a single entity with observations and relations. |
| `shape.ts` | handleMindEntity — entity admin actions: set_salience, edit, merge, archive_old. |
| `survey.ts` | handleMindListEntities — list entities, optionally filtered by type or by observation context. |
| `unlinked.ts` | graph_look {mode: walk} with view orphans, unwoven or proposed (links round 1; the unlinked number split in two, 25 Nov 2026). |
| `walk.ts` | handleMindGraph — graph-shape introspection. |

### `src/tools/growth/`

| File | What it is |
|---|---|
| `read.ts` | handleGrowthRead: growth_read (phase 7 n5; docs/phase7/plan.md section 4 N5, the read side). |

### `src/tools/landing/`

| File | What it is |
|---|---|
| `answer.ts` | handleLandingAnswer: landing_answer (phase 7 n5, 0047; docs/phase7/plan.md section 4 N5). |

### `src/tools/lesson/`

| File | What it is |
|---|---|
| `keep.ts` | Lessons region: lesson_keep and lesson_outcome (sleep wave, 0056; docs/sleep/build-plan.md D15 and section 7). |
| `outcome.ts` | lesson_outcome: record how a lesson fared when it came up. |

### `src/tools/mind/`

| File | What it is |
|---|---|
| `archive.ts` | handleMindArchive — list/rescue/explore the deep archive. |
| `delete.ts` | handleMindDelete — delete observation, entity, journal, relation, thread, or tension. |
| `edit.ts` | handleMindEdit — edit observation or journal. |
| `health.ts` | handleMindHealth — mind health diagnostics. |
| `link.ts` | handleMindLink: mind_link (batch L, 0043; docs/phase7/plan.md section 4 L, forgetting-links.md item G). |
| `search-closest.ts` | The "Closest" block of mind_search (search plan 2026-10-11, step 5). |
| `search-connected.ts` | What mind_search adds around its results (sleep wave, docs/sleep/build-plan.md P3): the lesson line and the Connected block. |
| `search-entity.ts` | Entity named (11 Oct 2026): the entities a RELATIONAL search query names. |
| `search-links.ts` | What links add to mind_search (links round 6). |
| `search.ts` | handleMindSearch — hybrid (vector + full-text) search across the mind. |
| `sit.ts` | handleMindSit — sit with an observation (increment sit_count, update charge). |
| `write.ts` | handleMindWrite — entry point for entity/observation/relation/journal writes. |

### `src/tools/organ/`

| File | What it is |
|---|---|
| `grow.ts` | Region facade: Organs (phase 3 step 11). |
| `grown.ts` | The runtime of the organs a mind has grown: their tool definitions (verbs, close and list) and the handlers that write and read their entries. |

### `src/tools/predict/`

| File | What it is |
|---|---|
| `contest.ts` | predict_contest: disagree with a past claim without erasing it: a new prediction row is written and the old one is marked contested. |
| `open.ts` | The list of open predictions: what predict says when it is called with no claim. |
| `predict.ts` | Predictions region — the ledger of claims. |
| `resolve.ts` | predict_resolve: close an open prediction as held, failed or withdrawn, with evidence and, if given, the lesson. |
| `rows.ts` | What the prediction verbs share: the row, the date and overdue readers, and the line a prediction is shown as. |

### `src/tools/ritual/`

| File | What it is |
|---|---|
| `ground.ts` | handleMindGround — the second wake call. |
| `orient-reads.ts` | What orient v2 and ground v2 read beyond today's orient and ground (phase 3 step 10, design.json plan.orient_before_after "AFTER"). |
| `orient-reasons.ts` | Reasons never lost, in orient (phase 7 n2; docs/phase7/plan.md N2), behind mind_settings.reasons_kept, off for every mind. |
| `orient.ts` | handleMindOrient — the first wake call. |
| `orphans.ts` | handleMindOrphans — surface/archive orphaned observations. |
| `sections.ts` | How a landing's text was built, section by section. |
| `tend.ts` | handleMindProposals — the engine behind `ritual_tend`. |

### `src/tools/self/`

| File | What it is |
|---|---|
| `anchor.ts` | self_anchor: say the name (and pronouns) the mind anchors its self to, and why. |
| `mark.ts` | self_mark: mark a change in the mind in its self-change ledger: what changed, what it was before, and why. |

### `src/tools/shape/`

| File | What it is |
|---|---|
| `carry.ts` | carry: threads, tensions and the session note (the new tool shape, docs/tool-shape.md). |
| `delete.ts` | delete: mind_delete, its own tool because it can't be undone (the new tool shape, docs/tool-shape.md). |
| `drive.ts` | drive: act on the drives (the new tool shape, docs/tool-shape.md): walk one in, tune it, perceive, touch, pulse. |
| `edit.ts` | edit: change what is kept (the new tool shape, docs/tool-shape.md). |
| `health.ts` | health: mind_health (the new tool shape, docs/tool-shape.md). |
| `index.ts` | The twelve tools of the new shape, in the order a mind is listed them: the six pinned, then the six found by search (docs/tool-shape.md). |
| `kit.ts` | The kit the new tool shape is built from (house common ground, 18 Dec 2026; docs/tool-shape.md). |
| `land.ts` | land: ritual_orient and ritual_ground in one call (the new tool shape, docs/tool-shape.md). |
| `organ.ts` | A grown organ as one tool (the new tool shape, docs/tool-shape.md; the 7 Dec design's F8): the organ's name, with an action for each of its verbs, close for an open_close organ, and list. |
| `remember.ts` | remember: every write (the new tool shape, docs/tool-shape.md). |
| `safeword.ts` | safeword: drive_safeword, always listed and always one step (the new tool shape, docs/tool-shape.md). |
| `search.ts` | search: every read (the new tool shape, docs/tool-shape.md). |
| `shape.ts` | shape: the rare surgery on things and words (the new tool shape, docs/tool-shape.md; house 18 Dec 2026, Q3): graph_shape's merge, aliases, salience, the old sweep, relation dates, close and reopen… |
| `spine.ts` | spine: change who you are, by a deliberate call: spine_amend's add and remove, and self_anchor (the new tool shape, docs/tool-shape.md). |
| `tend.ts` | tend: what the night and the house offer, and the mind's answers (the new tool shape, docs/tool-shape.md). |

### `src/tools/spine/`

| File | What it is |
|---|---|
| `amend.ts` | spine_amend: add to or remove from the spine, with the reason a removal is kept. |
| `diff.ts` | spine_diff: the spine set beside what the mind has lived. |
| `read.ts` | Spine region — bones. |

### `src/tools/weather/`

| File | What it is |
|---|---|
| `feel-toward.ts` | handleMindFeelToward — relational state CRUD. |
| `inner-weather.ts` | handleMindInnerWeather — current felt atmosphere. |
| `log.ts` | weather_log: how the mind feels toward someone, or a feeling cleared or retracted. |
| `notice.ts` | Weather region — temperature. |
| `trend.ts` | The weather over days: what weather_notice answers when it is given days. |
| `word.ts` | weather_word: teach the affect layer a word of the mind's own, list its words, or remove one. |

### `src/updates/`

| File | What it is |
|---|---|
| `apply.ts` | The update itself: one engine, driven by two front doors (`teiresias update` and the Update page), that takes the waiting version, and puts the old one back by itself if anything from the pause on… |
| `archive.ts` | Getting a release archive and making sure it is what the signed list says: the download (streamed to disk, from an https address or from the folder a folder feed lives in), its sha256 against the… |
| `compat.ts` | What `teiresias compat` works from: the surface of the version that runs (surface.json in the app's folder), the surface of the target (fetched from where the signed list says it is and checked… |
| `daily.ts` | The daily look: a house-level job, beside the tick (src/local/scheduler.ts) and not part of it, because it belongs to the house and not to any mind. |
| `feed.ts` | The list of releases (releases.json) and the check that makes it believable. |
| `fetch.ts` | Getting the list of releases: from an https:// address or from a folder on this computer. |
| `files.ts` | The files an update leaves in the home, in updates/: |
| `guard.ts` | Whether the house may start. |
| `house.ts` | The running house, as the update meets it: how it was started, stopping it and starting it again the way it was, and asking whether it and every mind in it answer. |
| `keys.ts` | Where the list of releases is looked for by default, and the public keys that make a list believable. |
| `notice.ts` | What a mind's landing may know about updates: that one waits, which, and a few words of what it brings. |
| `probe.ts` | Telling a live process from a dead one, for the updater's lock (files.ts `updaterIsAlive`): is the process there, which program is it, and when did it begin. |
| `real-ops.ts` | The engine's `Ops` (apply.ts) made of the real things: the signed list, the backup, the download, the folders, the house, Postgres. |
| `refusals.ts` | Step 1 of an update, before anything changes: the reasons the update is refused. |
| `runner.ts` | Starting the updater, and being it. |
| `starter.ts` | What the house's own routes use to start an update from the Update page, and to say why it cannot be started. |
| `state.ts` | updates.json, in the home: what the house knows about updates. |
| `surface.ts` | The surface: what upstream promises to keep stable for a fork or a house layer, and what changes in it between two versions. |
| `update-log.ts` | The log of one update: updates/<time>-<from>-to-<to>.log in the home. |
| `updates.ts` | Looking for updates: the one object the dashboard's routes, the daily look, the command line and a mind's landing all go through. |
| `version.ts` | Versions as semver: major.minor.patch, with an optional pre-release (`-rc.1`) that sorts before the release it leads to, and an optional build part (`+abc`) that never counts. |
| `view.ts` | What the house tells the dashboard, the terminal and a mind's landing about updates, worked out from the state file and the facts of this install. |
| `words.ts` | The words of an update's steps, one place for the Update page and the terminal (and the log). |

### `src/voice/`

| File | What it is |
|---|---|
| `about.ts` | Voice: about. |
| `ageing.ts` | Voice: ageing. |
| `archive.ts` | Voice: mind_archive, and closing or reopening an entity. |
| `bonds.ts` | Voice: bond_enter. |
| `cli.ts` | Voice: the command line. |
| `common.ts` | Voice: common. |
| `compass.ts` | Voice: compass_*, spine_*, self_*. |
| `cue.ts` | Voice: the cue, a memory or two under a message. |
| `dreams.ts` | Voice: dream_*, and the dream-work. |
| `drives.ts` | Voice: drive_*, quietly_want, want_met, small_joy. |
| `episodes.ts` | Voice: episode_record, episode_recall. |
| `graph.ts` | Voice: graph_*. |
| `ground.ts` | Voice: ritual_ground. |
| `growth.ts` | Voice: growth_read. |
| `health.ts` | Voice: mind_health. |
| `house.ts` | Voice: signing in. |
| `identity-diff.ts` | Voice: spine_diff, the spine set beside what the mind has lived. |
| `index.ts` | The voice of the Mind: every sentence it says to a mind, and to the person reading over a mind's shoulder, in one place. |
| `landing.ts` | Voice: landing questions and landing_answer. |
| `lesson-triggers.ts` | Voice: lesson triggers (docs/cue.md, "Lesson triggers"). |
| `lessons.ts` | Voice: lesson_keep, lesson_outcome. |
| `links.ts` | Voice: mind_link and the lineage lines. |
| `memory.ts` | Voice: mind_write, mind_search, mind_sit. |
| `minds.ts` | Voice: the house's controls over its minds. |
| `names.ts` | Voice: names. |
| `night.ts` | Voice: the night log and what the daemon says of its own night. |
| `organs.ts` | Voice: organ_grow and the grown organs' lists. |
| `orient.ts` | Voice: ritual_orient. |
| `predict.ts` | Voice: predict, predict_resolve, predict_contest. |
| `receipts.ts` | Voice: the receipt lines. |
| `setup.ts` | Voice: the first-run guide. |
| `shape.ts` | Voice: the new tool shape (house common ground, 18 Dec 2026; docs/tool-shape.md). |
| `tend.ts` | Voice: ritual_tend. |
| `threads.ts` | Voice: active_* and the thread areas. |
| `updates.ts` | Voice: looking for updates. |
| `weather.ts` | Voice: weather_*. |
