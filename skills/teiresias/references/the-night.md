# The night: the daemon, its stages, passes and locks

This page is for the part of the code that works over your memory while you are away: `src/daemon/`. The list of stages and passes, in order, with what each needs and does, is `references/generated/night.md` (made from the code; do not copy it anywhere). This page says how a tick is built, what keeps two ticks from colliding, and how to add or change a pass. For adding a pass step by step, `references/building-on-it.md` ("Add a nightly pass") is the recipe; this page is the ground under it.

## What runs a tick, and when

- **An installed house** runs the tick inside the server process: `src/local/scheduler.ts` ticks every mind on the half hour, every `TICK_INTERVAL_MS` (30 minutes), at most `MAX_CONCURRENT_TICKS` (4) minds at once; the rest wait their turn in the same round (each mind has a pool of up to 5 connections, so a large house ticking all at once would pass Postgres's default of 100). A round that finishes with every mind through writes the **heartbeat** (`heartbeat` in the data folder, `src/local/heartbeat.ts`; a check of your own can alert when its modified time is older than 90 minutes). `/health` shows the scheduler's state (`starting`, `ok`, `late`, `failing`) as an aggregate only: no mind named, no error text, because `/health` is public.
- **A server set up by hand** has a timer that starts `src/local/daemon-main.ts` (`npm run local:daemon`) every thirty minutes: a fresh, short-lived process that runs one tick over every mind and then writes the heartbeat.
- **By hand, for one mind:** `scripts/maintenance/run-pass.ts --mind <SLUG> --pass <name>` runs one pass (or `--pass tick` the whole tick) through the daemon's own functions; the night-only passes refuse by day unless `--force`. And `POST /api/process` triggers one tick through the same lock (`src/http/handlers/daemon.ts`).
- **A paused mind is not ticked** (`daemonRoster` in `src/index.ts`, the roster the scheduler and the daemon read, built from `listTenants` in `src/tenant.ts`). A mind added from the dashboard is found at the start of each tick, with no restart.

## The shape of a tick

`src/daemon/index.ts` is short on purpose. `processSubconscious(env)` takes the mind's lock and runs `runSubconscious`, which builds one context (`src/daemon/stages/context.ts`: the 48-hour window, the mood, the relation graph, the moment the tick began, the record of its passes, whether it is night) and calls the stages in order. A stage is a module in `src/daemon/stages/` that runs its passes through `runPass`. Some stages are two functions because the tick has always interleaved them (`feel` and `feelBody`, `consolidate` and `rise`, `propose`, `offer` and `offerCommitments`).

**The order is not free.** A later pass often reads what an earlier one wrote in the same tick (the mood row the weather front reads, the pending cap the proposal passes share). Every such pair is written down in the comment at the top of `src/daemon/index.ts`, and `tests/tick-order.test.ts` fails if a pass moves. Read that comment before you move or add anything.

Two things are read after the stage that owns them, not at the start: the forgetting clock (`feel`) and what leaves this box (`consolidate`). Until read, `clockOf` and `leavesOf` throw rather than hand a stage a guess, so a stage run out of order fails loudly.

## A pass: what the runner promises and asks

`runPass` (`src/daemon/tick-pass.ts`) is the one door. It times the pass, records it, says a failure (tagged with the mind and the pass) and goes on, so one pass cannot stop the next. What it asks of a pass:

- Return a small result and, if you have a count, let the stage turn it into the night log's `n` (and `ref`, a row the pass made). Numbers and names only, never content.
- **Do not catch your own failure to hide it.** An outside model that fails, times out or returns broken text means the pass writes nothing and says so. There is no quiet fall-back to another provider.
- **Lock loss is the one failure that escapes.** `DaemonLockLost` is rethrown because the tick no longer owns the mind.
- A refusal by the cite guard is a failure too and its record says why (`src/daemon/cite-guard.ts`); the night log gives it a row of its own.

`readOrNull` is the same for the tick's opening reads: only a failure is put on the record, since a read that worked is not a pass.

## Locks and cancellation

- **One tick per mind at a time.** `src/daemon/lock.ts` takes a Postgres advisory lock on the mind's own database (one fixed key serves every mind, since advisory locks are per database), on a **dedicated** client held for the whole tick, never `dbOf(env)`. `processSubconscious` resolves `{ ran: false }` when another tick (the timer, a manual run, `/process`) holds it, and the others carry on. A half-open connection is caught by TCP keepalive and a `SELECT 1` heartbeat once a minute.
- **Lost lock fences the tick.** `src/shared/tick-cancellation.ts` carries the tick's `AbortSignal` in the async call tree (not a shared pool, so another mind or an HTTP request is never affected). `assertTickHeld` and `assertTickQuery` (called by `src/pool.ts`) refuse the next statement once the tick is aborted, except a rollback. Writes already committed are not reported as failures.
- **A tick has a limit.** The in-process scheduler aborts a tick after `TICK_TIMEOUT_MS` (20 minutes), marks that mind failed for the round and finishes the round without it; the mind's own mutex is kept until its work has settled, so a cancelled tick still winding down is not started over.
- **Nothing in a tick may hold a transaction across a network call.** The pool ends a transaction that sits idle too long (`src/pool.ts`).

## Night, day, dormancy

- `isNight` is 22:00 to 05:00 in the **mind's own** time zone (`isNightAt`, `src/shared/time.ts`, the zone from `MIND_TIMEZONE` or the mind's setting). The deep passes are night only: the deep archive, retention, the audits, the sleep wave (night links, link fade, lesson drafts), the Meaning projection. The dream is composed once a night in the small hours (01:00 to 05:00).
- **Dormancy** (setting `dormancy`): after 7 days without a tool call the forgetting clocks freeze and the night dreams only on something new. **Lived days** (`lived_days`, `src/daemon/lived-days.ts`) makes the clocks count days the mind did anything. Both feed one clock the forgetting passes read from the context.
- **Switches.** A pass that is new or optional is behind a per-mind switch read with `readMindFlag`; a mind with it off runs no pass and has no row for it, so its tick is what it was. Passes that send words outside also need their flow on (`src/shared/leaves.ts`, `references/security-and-privacy.md`).

## The night log and its readers

Every pass of a tick leaves one `night_log` row (`src/daemon/night-log.ts`): pass, ok, milliseconds, count. A pass that is switched off or has nothing to do leaves none, so there is no "skipped" state. `mind_health` reads last night as one line; orient says what happened since the last landing; the dashboard's The deep (the last tick) and the Logs on the floor show ticks pass by pass (`GET /api/admin/pride/mind/<slug>/logs`). The Meaning stage waits 18 hours after a failure (read from this log) so a failure that would repeat costs one attempt a night.

## Adding or changing a pass: the checklist

1. The pass is `src/daemon/<name>.ts`: one exported function of the mind's `env` (and `now`), with a one-sentence comment, which becomes its line in `references/generated/night.md`.
2. Call it from the stage whose theme fits, through `pass(name, fn, measure)`. The name is the `night_log` row.
3. Derived rows go through `src/memory/derive.ts` (cited, one transaction). A proposal goes through `src/memory/proposals.ts` and waits for the mind.
4. Put a new behaviour behind a switch that defaults off (`references/building-on-it.md`, "Add a switch"); a fix to a pass that is wrong ships on. If it sends words out, it needs a flow and a name (`references/security-and-privacy.md`).
5. Pin the order in `tests/tick-order.test.ts` and, if it reads or writes what another pass does, add a numbered line to the comment at the top of `src/daemon/index.ts`. `tests/tick.test.ts` holds the default switches' order.
6. `npm run skill:generate`: the night page reads your pass from the stage and refuses to write if its reading disagrees with the order test.

## Where to look when a night looks wrong

`references/troubleshooting.md` ("The night is not running") says what to read first. In short: `mind_health`, then `night_log`, then `GET /health` for the scheduler, then the `heartbeat` file.
