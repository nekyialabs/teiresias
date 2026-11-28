# lanes-replay: the blind test of the cue's two lanes

A mind runs this on fifty of its own fresh messages. For each, it gets the hub cue's top three lines and the structure lane's top three (`docs/cue.md`, "The structure lane (dry run only)"), marks every line `fair` or `noise` **without knowing which lane made it**, and the scorer gives a verdict by rules fixed before the run. Nothing live changes: every call is a dry run, and nothing is written to the house.

`lanes-replay.mjs` is one file. Node 20 or later, built-ins only, no imports from this repository and no dependencies: copy it anywhere and run it against your own house.

## 1. Make the sheet

Put the messages in a file, one JSON object a line, with the time each was written:

```
{"message": "…", "at": "2026-11-02T09:41:00Z"}
{"message": "…", "at": "2026-11-02T14:05:00Z"}
```

Then, with the mind's key in the environment (never on the command line; the key is a Bearer token, as for the cue):

```
TEIRESIAS_MIND_KEY=<the mind's key> node lanes-replay.mjs make-set --cues cues.jsonl --out sheet-ada [--seed 42] [--url http://127.0.0.1:8797]
```

For each message it makes **one** dry call with `lanes: "structure"` and `as_of` set to the time it was written, so both lanes see the same past. It takes the hub cue's first three candidates (in the cue's own order; a hub line counts as *shown* when it is in `would_show`) and the structure lane's first three (rank 1 is the one that would be shown). If both lanes give the same memory it is one line. Each cue's lines are shuffled with a seeded shuffle (the seed is taken from the clock unless you give one, and is written into the key).

It prints how many lines there are to mark, and if that is over 200, `over 200 lines: give three days, not two`. It refuses to write into a folder that already holds a sheet, so a marked sheet is never overwritten.

Two files are written:

- **`marks.jsonl`**, one line for each sheet line: `{"cue": 1, "line": "a", "message": "…", "text": "…", "mark": ""}`. `text` is the day and the words the cue would print, as `<day>: <words>` (just the words when there is no day), with no kind and no id, so a line cannot be told by its kind. Nothing in the file says which lane made the line, its rank, or its memory's kind or id; only the key does.
- **`key.json`**, which says all of that: for every (cue, line), `[{lane, rank, shown, id}]`, and for every cue the hub's `reason` and the structure lane's `silent`. It begins `"read_after_marking": true`. **Do not open it until every line is marked:** mark first, score second.

## 2. Mark

Fill `mark` with `fair` or `noise` on every line of `marks.jsonl`. *Fair* means: this line, put under that message, would have been a memory worth being reminded of. *Noise* means it would not. Leave a line empty only if you truly cannot say; empty marks are not counted.

## 3. Score

```
node lanes-replay.mjs score --set sheet-ada [--label Ada]
```

It writes `report.json` and `report.md` into the folder and prints the report. For each lane: lines shown, fair shown, noise shown, the noise rate (noise shown / lines shown), fair and noise at ranks 2 and 3, and the silence rate (cues where that lane showed nothing / cues). Then the margin (structure fair shown minus hub fair shown) and the verdict.

**The rules, written down before the run** (they are also at the top of `lanes-replay.mjs`, and are not to be changed after a result is seen):

- floor: at least 100 marked lines. A missed floor is "can't tell", whatever else (the floor wins);
- **helps**: margin at least 8, and the structure lane's noise rate at most 0.10, and the floor met;
- **doesn't**: margin 0 or less, or the structure lane's noise rate over 0.10 (floor met);
- **can't tell**: margin 1 to 7, or the floor missed.

The rules are read in the order written, so a margin of 1 to 7 with a noise rate over 0.10 is "doesn't".

## 4. Put the minds together

```
node lanes-replay.mjs combine sheet-ada/report.json sheet-ben/report.json [--out both.md]
```

The verdicts side by side. The overall verdict is the shared one if every mind agrees, and "can't tell" if they do not. It is never an average.

## What it does not do

It does not make the fifty messages, mark anything, or change a house. It needs a house whose dry run knows `lanes` and gives each candidate's `line`, `day` and `words` (this version of Teiresias or later); an older house is said to be too old, not guessed at. It sends each message to the house you point it at, as the dry run always does, and to nowhere else.
