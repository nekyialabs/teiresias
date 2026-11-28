# The Teiresias dashboard

Where a person looks after the AI minds living on their machine. A window, not a console: **you see everything, touch nothing**. React 19, Vite, react-router; no UI framework, no CSS library, no third-party requests of any kind.

This folder is the foundation (tokens, a small component kit, an API client, the session and the gate, the route map, the shell, Home, sign-in, and a mind's own view) and, on it, a mind's levels (Self, Now, Rising, The deep, The floor, with Settings as a drawer), System and Update. The look is "the shade": a cool night with a little warmth, pale text, each mind its own pale light, lilac as the house's quiet hand, and blood red only for the offering. **The shape is a descent:** the house is level 0 (every mind as a light, one plain line, a door to the house's own rooms); a mind is one place you go down through (1 Self, 2 Now, 3 Rising, 4 The deep, 5 The floor) with a depth gauge on the left; a mind's own view is the same descent in the first person, without the floor and the drawer. Every level is built: Self (`pages/self/`), Now (`pages/NowBody.tsx`, said from the Room view), Rising (`views/SkyBody.tsx`), The deep (`pages/DeepBody.tsx`) and The floor (`pages/MindFloor.tsx`, one page where the Lab's four tabs were). There is one theme, the shade: a light theme was considered and declined (27 Nov 2026). Adding a mind and the first-run guide (`/setup`, seven steps) are built too: each step is its own component in `src/pages/setup/` with its data and logic in a hook beside it and its rules in `src/lib/setup/`, so the markup of a step can be replaced without touching what it does. Their look is the "front desk" (`src/pages/setup/desk.tsx` and `desk.css`): sentences with blanks, flat rows, one quiet line, and the steps with their times. Add a mind uses the same pieces.

## Run it

Against a running local server (the one `npm run local:start` starts, on `127.0.0.1:8797`):

```
npm --prefix dashboard ci          # once
npm --prefix dashboard run dev     # http://localhost:4321
```

Vite proxies `/api` and `/health` to the server, so the session cookie and the `X-Teiresias` header work with no CORS. If the server is somewhere else, `MIND_PROXY=http://host:port npm --prefix dashboard run dev`. The server answers sign-in only to `localhost`, `127.0.0.1`, `[::1]` or a name in `LOCAL_MIND_ALLOWED_HOSTS`, so open the dev server as `localhost`.

The server is meant for loopback (`127.0.0.1`). If you bind it to a LAN address, put it behind https: the session cookie is marked `Secure` whenever the request arrived over https, and not otherwise.

Build it, and the local server serves it:

```
npm --prefix dashboard run build   # tsc, then vite build, into dashboard/dist
```

`src/local/server.ts` serves `dashboard/dist` (or `LOCAL_MIND_ASSETS_DIR`). Any address that is not a file and not one of the server's own paths (`/api`, `/mcp`, `/health`, `/process`, `/subconscious`, `/.well-known`, `/register`) gets `index.html`, so a deep link like `/minds/WREN/now` works. A file that is not there is a plain 404, never the app in its place. The page is served with a Content-Security-Policy that allows this origin only.

To look at it with no server, database or sign-in, on the invented minds of `scripts/demo` (Wren and Orrin):

```
npm --prefix dashboard run build
npm run dashboard:preview          # http://localhost:8798, as the house (`-- --as mind` for Wren's own view)
npm run dashboard:shots            # every page at desktop and phone size into dashboard-shots/, exits 1 on a console error, a page wider than a phone, or an error note
```

The shots need Playwright with a Chromium. They are not part of `npm test`; run them before a dashboard change is merged and look at the pictures.

Checks: `npm --prefix dashboard run typecheck`. The dashboard has no test runner of its own; its logic lives in plain modules under `src/lib/` (no DOM, no React) and the **root** suite tests them: `npm test` runs `tests/dashboard-*.test.ts`.

## Where things are

| | |
|---|---|
| `src/styles/tokens.css` | Every colour, face and measure, as variables: the shade. The names the pages use are kept (`--blue*` are now the lilac, `--amber*` a muted straw, `--red*` coral), and there are new ones (`--veil`, `--veil-lift`, `--line-3`, `--lilac`, `--blood*`, a mind's default `--mind*`, `--depth-0` to `--depth-5`). There is one theme. The empty `[data-theme="light"]` block at the end only marks where a second one would go (a test checks it is there); a light theme was declined on 27 Nov 2026. |
| `src/styles/base.css` | Reset, page layout, type utilities, and the house's motion: `breathe` (a mind's light, the only loop), `came-down`, `came-up`, `came-across` (a page out of the mist, the way it came), `surface`, `sink`, `drawer-in`. `prefers-reduced-motion`: cross-fades only, no loops. |
| `public/fonts/` | Bodoni Moda italic (names and titles, `--display`), Newsreader (a mind's words, `--serif`), Manrope (the interface, `--sans`) and IBM Plex Mono (times and numbers, `--mono`), served from here (`fonts.css`, linked from `index.html`). Their sources, versions and checksums are in `fonts.md` (kept out of `public/` so it is not served). |
| `src/kit/` | The components. Import from `../kit`, never from a file in it. |
| `src/lib/` | Pure logic and the API client. `apiCore.ts` (errors, headers, waits), `gate.ts`, `routes.ts`, `hues.ts`, `format.ts`, `home.ts`, `mindPage.ts`, `types.ts`; `api.ts` is fetch around `apiCore` (every call gives up after 30 s as "the house is not answering"; a call cancelled on purpose stays silent). |
| `src/lib/views/` | The readers and rules of one page each, with no DOM: `self.ts` (Self), `now.ts` (Now, said from `room.ts`), `rising.ts` (Rising's own words), `deep.ts` and `deepSource.ts` (The deep), `floor.ts` (The floor: answering, the story when she is not, its sections), `lab.ts`, `landing.ts`, `records.ts` (with `reading.ts`, the reading card of a row), `logs.ts`, `settings.ts` and `settingsDrawer.ts` (the switch rules, the connector secret shown once, the delete confirmation), `system.ts`, `updates.ts`, and the shared `ticks.ts` and `units.ts`. `requests.ts` is the method, path and body of every call the floor, the settings and The house make; `calls.ts` runs them through `api.ts`. Read a view through the tolerant helpers in `lib/normalize.ts`, never through a bare property. |
| `src/state/` | `Session` (who is looking), `Roster` (the house's minds, kept fresh; `mindsForRail` keeps the name it had when there was a rail), `Updates` (what the house knows about newer versions: the straw chip on the bar's door and System's cards; the house only looks), `useResource` (load, reload, cancel). |
| `src/shell/` | `Gate`; `HouseShell` (the slim bar: TEIRESIAS, the minds as lights, Jump, the door to the house, sign out; no rail); `JumpBox` (Ctrl-K or ⌘K: go to any mind's level, its settings or a place on the floor by typing a few letters; the places and the fit are `lib/jump.ts`); `MindPage` (the descent: the gauge on the left, the page beside it, the whispers under each level from `lib/mindPage.ts` or the page's own; `StubHead` is a stub's heading); `MindShell` (a mind's own bar and the same descent in the first person); `ArrivalMain` and `useDepthEntry` (a page's `<main>` with `came-down`, `came-up` or `came-across`, from the depth of the page before, kept in a variable of the module, never in the browser's storage); `useFloorParams` (`useSearchParams` that keeps the floor's `#fragment`); `shell.css`. |
| `src/lib/views/` (the sky) | The shape and tolerant reader of the Room and Sky views the Now and Rising pages read (`room.ts`, `sky.ts`), the graph, the force layout, the camera and the drawing by depth (`skyGraph.ts`, `skySim.ts`, `skyMath.ts`, `skyDepth.ts`), and who is looking (`mindSource.ts`, `source.ts`). |
| `src/views/` | Rising's body (`SkyBody.tsx`, with `SkyPanel.tsx` beside the canvas and `useRisingNumbers.ts`), shared by the house and a mind's own view, and the hand-drawn canvas (`SkyCanvas.tsx`, `skyEngine.ts`). `RoomBody.tsx` is the Room's old body, no longer used by any page. |
| `src/pages/` | `Home`, `SignIn`, `System` (with `system/`), `Update` (the waiting update, starting it, and following it live; when the house stays away for about two minutes it says what to run on the machine), `Setup` (the first-run guide, with `setup/`: a component and a hook for each step), `AddMind`, `NotFound`. A mind in the house: `MindSelf` (Self, and the settings drawer over it), `MindNow`, `MindRising`, `MindDeep`, `MindFloor`; `Settings` (with `settings/`) is the drawer's content. A mind's own view: `Self`, `SelfNow`, `SelfRising`, `SelfDeep`. The floor is one page of sections (`floor/`: the nav that stays at the top, a section's frame, the story told when she is not answering), and `lab/` (`Instruments`, `Landing`, `Records`, `Logs`, `ReadingCard`) holds the pieces its sections are made of. Rising, the floor (with the Lab's places), Setup, Add a mind and Update load on first visit (`React.lazy` in `App.tsx`; a page whose code cannot be fetched after an update gets a Reload). `panels.css` holds the few shapes the kit does not have, `updates.css` those of the version and updates cards. `src/lib/views/updates.ts` holds the words of each state of the version card (tested in `tests/dashboard-updates.test.ts`). |

### The kit

`Facts` (a status strip: a few labelled numbers in a row, trouble coral and said in words too; `compact` on a mind's card), `Freshness` (when a page was read, and that it reads again), `Light` (a mind as a pale point with a halo of its own hue; `breathing` when it is awake, the one loop in the house; `trouble` is a coral ring; `large`; `state` "out" or "dim"), `Gauge` (the depth gauge: `levels` of `{ id, label, whisper, to, current }`, and a `side` link), `PageTop`, `Tabs`, `Card` (a veil with a glow along its top edge; `flush`, `dashed`, `span`, `tall`, `waiting` for a still lilac edge; solid on the floor) and `CardLink`, `Bento`, `Chip`, `Dot`, `Switch` (on is pale), `Table` (solid and sharp), `LogList`, `Button` and `ButtonLink` (`default` a veil pill, `primary` a pale pill, `quiet`, `blue`, `danger` a coral outline, and `offer` blood, **for the offering only**: letting a mind in, giving her something), `Field`, `Voice`, `Label`, `Note` (a veil), `EmptyNote`, `ErrorNote` (a plain sentence and a retry), `Loading` (a still pale line, nothing moves), `Confirm` (a question beside the thing it is about), `Modal` (a card over the page with the page behind blurred; focus goes in and stays in, Esc closes, the page behind does not scroll, a sheet on a phone; the Database's reading card is drawn in it) and `Drawer` (a Modal drawn at the right edge: a mind's settings). A `Table` wider than its card is held to about 70% of the screen's height with a sticky header and edge fades, so its sideways scrollbar is always in view; a table that fits looks as it did.

A mind's own colour arrives as custom properties: wrap its page in `style={hueVars(hue, slug)}` (`lib/hues.ts`) and `Light`, `.dot`, `.hero` and `Voice tinted` follow it (`--mind` its pale light, `--mind-2` a lighter tint, `--mind-wash` a wash of it, and the card's still gradient and inks). A mind that has no hue chosen is given one by its short name, the same every time; an element that sets none has the clay-rose.

## Rules

- **No secrets in the browser's storage, ever.** The session is the server's httpOnly cookie, which the page cannot read and the browser sends itself. The dashboard keeps no key, token or password in `localStorage`, `sessionStorage`, IndexedDB or a cookie it writes; a typed password or key lives in a form's state until the call is made. `tests/dashboard-look.test.ts` fails if the source mentions any of them.
- **Every change carries `X-Teiresias: 1`.** `lib/apiCore.ts` adds it to anything but GET and HEAD; nothing calls `fetch` except `lib/api.ts`.
- **A change goes through the kit's words.** Show the server's own sentence when it gave one (`ApiError.message`); a 429 says "Try again in N s".
- **The dashboard never edits a memory.** Reads of a mind go through `/api/admin/pride/...` or `/api/self/...`; the only writes are the house's own: a mind's switches, connectors, pause and delete, the clean-up of a leftover, and the house's password and sessions (adding a mind, the first-run guide's own marks and the Cloudflare account it saves are S8's).
- **Nothing from outside.** No CDN, no hosted font, no analytics. A test scans the source for any outside host.
- **Accessible by default.** Visible focus rings, a skip link, labelled controls, `role="switch"`, text at 4.5:1 or better (the tests compute it from `tokens.css`, on the ground, every card and a veil over them), and `prefers-reduced-motion` turns off every loop and every travelling motion: a page and a drawer only cross-fade.
- **One loop.** A mind's light breathing is the only thing in the house that repeats. A page arrives once, out of the mist, the way it came. Nothing waits in a spinner: waiting is a still line. `tests/dashboard-look.test.ts` fails on any other `infinite` and on the old keyframes.
- **Blood is for the offering.** The `--blood*` tokens and `Button variant="offer"` are for letting a mind in and giving her something, and nothing else.

## The route map

`src/lib/routes.ts` is the one list: path, view, who may be there (`public`, `house`, `mind`). `App.tsx` builds its routes from it and the gate decides from it. `depthOf(view)` says how deep a view is (0 the house and everything outside a mind; 1 Self and settings; 2 Now; 3 Rising; 4 The deep; 5 The floor), and `shell/ArrivalMain.tsx` uses it to say which way a page came.

| Address | View | Depth | Who |
|---|---|---|---|
| `/` | Home: the house | 0 | house |
| `/signin`, `/setup` | sign-in; the first-run guide (public only before the password; after it, for a signed-in house whose guide is not finished) | 0 | anyone |
| `/system`, `/system/update` | the house's rooms; update | 0 | house |
| `/minds/new` | add a mind | 0 | house |
| `/minds/:slug` | a mind's Self | 1 | house |
| `/minds/:slug/settings` | its settings: a drawer over the Self (the same page, so it does not arrive again) | 1 | house |
| `/minds/:slug/now` | Now | 2 | house |
| `/minds/:slug/rising` | Rising | 3 | house |
| `/minds/:slug/deep` | The deep | 4 | house |
| `/minds/:slug/floor` | The floor: one page of sections (Answering, Landing, Records, Database, Logs); the fragment scrolls to one: `#landing`, `#records`, `#database`, `#logs` | 5 | house |
| `/self`, `/self/now`, `/self/rising`, `/self/deep` | a mind's own view, the same descent in the first person | 1 to 4 | a mind |
| `/minds/:slug/room`, `/sky`, `/lab`, `/lab/landing`, `/lab/records`, `/lab/logs` | the old addresses: they redirect to now, rising, floor, `floor#landing`, `floor#records`, `floor#logs`, keeping the query | | house |

## The gate

On load: `GET /api/setup/status`, then (if a password is set) `GET /api/session`. `lib/gate.ts` turns that and the address into one of: no password set, everything to `/setup`; password set, `/setup` is open only to a signed-in house whose first-run guide is not finished (and Home takes that house to it), closed to anyone else; signed out, `/signin` only (and the page you were headed for is remembered as `?next=`, accepted only if it is a path inside this app); a house session gets the house shell; a mind session gets `/self` and the levels under it (`/self/now`, `/self/rising`, `/self/deep`) and nothing else, with no other mind in its bar and no floor. A 401 on any later call signs the page out and sends it back to the door.
