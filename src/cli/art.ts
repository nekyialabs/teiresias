/**
 * What the terminal looks like: the wordmark and its star field, colour, the brief motion, the aligned key/value
 * rows, the box, the `ok` lines with their timings. The words are in messages.ts; this is only how they are drawn.
 *
 * Plain ASCII on purpose, so it reads the same in PowerShell 5.1, over SSH, in a log and to a screen reader. There is
 * no colour library: colour is a handful of SGR codes, and only when it is wanted.
 *
 *   colour   only when stdout is a terminal and neither NO_COLOR nor CI is set (and TERM is not "dumb")
 *   motion   only when stdout is a terminal and TERM is not "dumb": the one working line of `init` is rewritten with
 *            a carriage return, never an escape sequence, so a person who has set NO_COLOR gets none of any kind.
 *            (The banner's twinkle, a second and a bit, is the installers' own: install.sh, when it is allowed colour.)
 *   neither  the same text, with no escape sequence, all at once.
 *
 * Nothing here reads the environment or the terminal by itself: `lookOf` is given them, so a test can say what it
 * likes (tests/cli-output.test.ts).
 */

export type Environment = Record<string, string | undefined>;

/** How output is to be drawn. */
export interface Look {
  /** stdout is a terminal. */
  tty: boolean;
  /** SGR colour codes may be written. */
  color: boolean;
  /** Something may move (a spinner line, the banner's twinkle). */
  motion: boolean;
}

/** Plain text, no escape sequence anywhere: what a pipe, a log, CI and a test get. */
export const PLAIN: Look = { tty: false, color: false, motion: false };

const isSet = (value: string | undefined): boolean => value !== undefined && value !== "";

/** Colour and motion for this terminal and environment (the rules are at the top of this file). */
export function lookOf(env: Environment, tty: boolean): Look {
  if (!tty) return PLAIN;
  const dumb = env.TERM === "dumb";
  return { tty: true, color: !dumb && !isSet(env.NO_COLOR) && !isSet(env.CI), motion: !dumb };
}

// ─── Colour ────────────────────────────────────────────────────────────────────

const ESC = String.fromCharCode(27);

/** The few tones used. Basic 16-colour codes, which every terminal that has colour understands. */
export type Tone = "dim" | "text" | "bright" | "amber" | "blue" | "green" | "red";
const SGR: Record<Tone, string> = { dim: "90", text: "37", bright: "1;97", amber: "33", blue: "94", green: "32", red: "31" };

/** `text` in a tone, when colour is on; otherwise as it is. */
export const paint = (look: Look, tone: Tone, text: string): string => (look.color && text !== "" ? `${ESC}[${SGR[tone]}m${text}${ESC}[0m` : text);

/** What a person sees of `text`: without its colour codes. */
export const visible = (text: string): string => text.replace(new RegExp(`${ESC}\\[[0-9;]*[A-Za-z]`, "g"), "");

export const padEndVisible = (text: string, width: number): string => text + " ".repeat(Math.max(0, width - visible(text).length));

// ─── The widest a line may be ──────────────────────────────────────────────────

/** No line is wider than this (a terminal is at least 80 columns; one is left spare). */
export const WIDTH = 78;

/** `text` in lines no wider than `width` (it breaks at spaces; a word longer than the line is left whole). */
export function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line === "") line = word;
    else if (line.length + 1 + word.length <= width) line += ` ${word}`;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line !== "") lines.push(line);
  return lines.length > 0 ? lines : [""];
}

// ─── The wordmark ──────────────────────────────────────────────────────────────

/**
 * "Teiresias" in slanted letters, five rows. These are the rows the owner picked, kept exactly: do not redraw them.
 */
export const WORD: readonly string[] = [
  "  ______     _                _           ",
  " /_  __/__  (_)_______  _____(_)___ ______",
  "  / / / _ \\/ / ___/ _ \\/ ___/ / __ `/ ___/",
  " / / /  __/ / /  /  __(__  ) / /_/ (__  ) ",
  "/_/  \\___/_/_/   \\___/____/_/\\__,_/____/  ",
];

/** Where the wordmark sits in the banner. */
export const WORD_LEFT = 10;

/**
 * The banner as the installers print it still: a star field round the wordmark and the line under it (gen.py
 * `opt_wordmark`). A "." is a star that stays; a "*" is a star that twinkles when the installer has motion. Nothing
 * else in these rows is a "." or a "*". The installers draw it themselves (install.sh, install.ps1: nothing of this
 * program is on the computer yet), and tests/release-installer-*.test.ts hold what they print to these rows.
 */
export const BANNER: readonly string[] = [
  "       .         . *     . .     *",
  "    .. .                                                     . .",
  "            ______     _                _                        .",
  "           /_  __/__  (_)_______  _____(_)___ ______             .",
  "            / / / _ \\/ / ___/ _ \\/ ___/ / __ `/ ___/            .",
  "           / / /  __/ / /  /  __(__  ) / /_/ (__  )      .",
  ".    *.   /_/  \\___/_/_/   \\___/____/_/\\__,_/____/          .  .",
  "",
  "                      a home for an AI mind's memory",
  "             .           .             .               .   .    *",
];

/**
 * The two dots over the i's, as [row, column] in WORD: the tittles. They are the "_" over each "(_)", and light
 * amber when the house is ready.
 */
export const I_DOTS: ReadonlyArray<readonly [number, number]> = [
  [0, 13], [0, 30],
  [1, 12], [1, 13], [1, 14], [1, 29], [1, 30], [1, 31],
];

/**
 * The wordmark at the end of `init`, five rows. With colour, the two dots over the i's are amber: the house is lit.
 * `indent` is how far in it is drawn.
 */
export function wordmark(look: Look, lit: boolean, indent = WORD_LEFT): string[] {
  const dots = new Set(I_DOTS.map(([r, c]) => `${r}:${c}`));
  return WORD.map((row, r) => {
    const trimmed = row.replace(/\s+$/, "");
    let out = "";
    for (let c = 0; c < trimmed.length; c += 1) {
      const ch = trimmed[c];
      out += lit && look.color && dots.has(`${r}:${c}`) && ch !== " " ? paint(look, "amber", ch) : paint(look, "dim", ch);
    }
    return " ".repeat(indent) + out;
  });
}

// ─── Lines ─────────────────────────────────────────────────────────────────────

/** 1234 ms as "1.2s"; under a tenth of a second is "<0.1s"; ten seconds and over are whole. */
export function timeLabel(ms: number): string {
  if (ms < 100) return "<0.1s";
  if (ms < 10_000) return `${(Math.round(ms / 100) / 10).toFixed(1)}s`;
  return `${Math.round(ms / 1000)}s`;
}

/** A path or address that does not fit on an ok line goes on a line of its own under it, indented to the text. */
export const detailLine = (text: string): string => `     ${text}`;

/** The column the times end at. */
export const TIME_COLUMN = 76;

/** "  ok <what>" with its time ending at TIME_COLUMN. A text too long for that keeps two spaces before the time. */
export function okLine(look: Look, what: string, ms: number | null): string {
  const left = `  ${paint(look, "dim", "ok")} ${what}`;
  if (ms === null) return left;
  const time = timeLabel(ms);
  const gap = Math.max(2, TIME_COLUMN - visible(left).length - time.length);
  return left + " ".repeat(gap) + paint(look, "dim", time);
}

/** An ok line, and under it, when there is one, the detail that would not fit on it. */
export const okLines = (look: Look, what: string, ms: number | null, detail?: string): string[] => [okLine(look, what, ms), ...(detail ? [detailLine(detail)] : [])];

/** Rows of key and value, the keys in a column: "  Code      K7QM-2XVA-9BDT". A value that is too long is wrapped under itself. */
export interface Row {
  key: string;
  value: string;
  tone?: Tone;
}

export const KEY_WIDTH = 10;

export function rows(look: Look, list: readonly Row[]): string[] {
  const out: string[] = [];
  for (const row of list) {
    const lines = wrap(row.value, WIDTH - 2 - KEY_WIDTH);
    lines.forEach((line, index) => {
      const key = index === 0 ? row.key : "";
      out.push(`  ${paint(look, "dim", key.padEnd(KEY_WIDTH))}${row.tone ? paint(look, row.tone, line) : line}`);
    });
  }
  return out;
}

/**
 * A box of ASCII, `inner` columns of text wide. Each line is padded to it; a line may carry colour. `+---+` and `|`
 * draw on every terminal there is; no character outside ASCII is used.
 */
export function box(look: Look, lines: readonly string[], inner = 60): string[] {
  const edge = `+${"-".repeat(inner + 2)}+`;
  const side = paint(look, "dim", "|");
  return [paint(look, "dim", edge), ...lines.map((line) => `${side} ${padEndVisible(line, inner)} ${side}`), paint(look, "dim", edge)];
}

// ─── Work in progress, one line at a time ─────────────────────────────────────

/** A spinner made of ASCII. */
export const SPINNER: readonly string[] = ["-", "\\", "|", "/"];

export interface StepsOut {
  /** A finished line (newline added). */
  line(text: string): void;
  /** Raw text, for rewriting the working line; absent when output is not a terminal that can take it. */
  raw?(text: string): void;
  now(): number;
}

export interface Timer {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const realTimer: Timer = { set: (fn, ms) => setInterval(fn, ms), clear: (handle) => clearInterval(handle as ReturnType<typeof setInterval>) };

/**
 * The steps of something that takes a while. `begin` says what is being done: on a terminal that is one line,
 * rewritten with a carriage return (a spinner of ASCII); anywhere else it prints nothing. `done` ends the step as an
 * `ok` line with how long it took. Only one step is working at a time.
 */
export class Steps {
  private started = 0;
  private handle: unknown = null;
  private frame = 0;
  private doing = "";
  private shown = 0;

  constructor(
    private readonly out: StepsOut,
    private readonly look: Look,
    private readonly timer: Timer = realTimer,
  ) {}

  /** Whether a working line is being drawn. */
  private get moving(): boolean {
    return this.look.motion && this.out.raw !== undefined;
  }

  begin(doing: string): void {
    this.stop();
    this.doing = doing;
    this.started = this.out.now();
    if (!this.moving) return;
    this.draw();
    this.handle = this.timer.set(() => {
      this.frame = (this.frame + 1) % SPINNER.length;
      this.draw();
    }, 100);
  }

  /** The step is over: its `ok` line, with its time, and under it the detail (a path) that would not fit. */
  done(what: string, detail?: string): void {
    const took = this.out.now() - this.started;
    this.stop();
    for (const line of okLines(this.look, what, took, detail)) this.out.line(line);
  }

  /** A note between steps (not timed). */
  note(text: string): void {
    this.stop();
    this.out.line(text);
  }

  /** Nothing more is going to be said by this step (it failed, or the whole thing ended): the working line goes. */
  stop(): void {
    if (this.handle !== null) this.timer.clear(this.handle);
    this.handle = null;
    if (this.shown > 0 && this.out.raw) this.out.raw(`\r${" ".repeat(this.shown)}\r`);
    this.shown = 0;
  }

  private draw(): void {
    const text = `  ${SPINNER[this.frame]} ${this.doing}`.slice(0, WIDTH);
    this.shown = Math.max(this.shown, text.length);
    this.out.raw?.(`\r${text.padEnd(this.shown)}`);
  }
}
