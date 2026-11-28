/**
 * What `teiresias update --check` and `teiresias compat` print, in the terminal's own style (art.ts): plain ASCII, no
 * line wider than 80 columns, `ok` lines, `!!` for what needs a look, colour only where art.ts allows it. Every function
 * returns lines. The words follow the Updates design (lab/2026-11-02-updates, T7 and T8): "ok", "!!", "Nothing was changed."
 *
 * Exit codes. `update --check`: 0 up to date (or the waiting version was skipped), 10 an update is waiting, 1 it could
 * not look, 2 the command was not understood. `compat`: 0 nothing to look at, 4 something to look at, 1 the target's
 * surface could not be had, 2 the command or the layer file was not understood.
 */
import type { CompatResult } from "../updates/compat";
import type { LayerPart, SurfaceDiff } from "../updates/surface";
import { tablesTouched } from "../updates/surface";
import type { UpdateView } from "../updates/view";
import { WIDTH, paint, wrap, type Look } from "./art";

/** An address a person can open (a list read from a folder names its notes by a path beside it, which is not one). */
const isAddress = (s: string): boolean => s.startsWith("https://");

export const EXIT_UP_TO_DATE = 0;
export const EXIT_COULDNT_LOOK = 1;
export const EXIT_NOT_UNDERSTOOD = 2;
export const EXIT_WAITING = 10;
export const EXIT_COMPAT_LOOK = 4;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-11-01" or an ISO time as "1 Nov". */
export function dayLabel(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso;
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1] ?? m[2]}`;
}

export const kindWords = (kind: string): string => `a ${kind} update`;

/** Lines no wider than the terminal, the first after `first`, the rest under `rest`. */
function hang(first: string, rest: string, text: string): string[] {
  const width = WIDTH - Math.max(first.length, rest.length);
  return wrap(text, width).map((line, index) => (index === 0 ? first : rest) + line);
}

// ─── update ─────────────────────────────────────────────────────────────────────

// worded: DRAFT, awaiting the house
export const TAKE_IT = ["  Take it with: teiresias update", "  It backs up first, and puts this version back by itself if the new one fails."];

// worded: DRAFT, awaiting the house
export const NO_LOG = "There is no log yet: no update has been made here.";
// worded: DRAFT, awaiting the house
export const NOT_SET_UP = "This computer is not set up yet, so there is nothing to update. Run `teiresias init` first.";
// worded: DRAFT, awaiting the house
export const ALREADY_RUNNING = "An update is already running. Nothing was changed; wait for it to finish (`teiresias update --log` says how it is going).";
// worded: DRAFT, awaiting the house
export const SOURCE = "This runs from source, so it is updated with git, not by this program. Nothing was changed.";
// worded: DRAFT, awaiting the house
export const QUESTION = (to: string): string => `Back up and update to ${to}?`;
// worded: DRAFT, awaiting the house
export const NEEDS_YES = "There is no terminal to ask in, so this needs --yes (`teiresias update --yes`). Nothing was changed.";
// worded: DRAFT, awaiting the house
export const DECLINED = "No update was started. Nothing was changed.";
// worded: DRAFT, awaiting the house
export const COULD_NOT_START = "The updater could not be started. Nothing was changed.";
// worded: DRAFT, awaiting the house
export const NOTHING_TO_RECOVER = "No update was left half-done, so there is nothing to finish.";
// worded: DRAFT, awaiting the house
export const RECOVERING = (from: string, to: string): string => `Finishing the update from ${from} to ${to} that stopped part-way.`;

/** The updater went away without saying how it ended. */
export function updaterWentAway(look: Look): string[] {
  return [
    ...hang(`  ${paint(look, "red", "!!")} `, "     ", "The updater stopped without saying how it ended. The house may be half-way through an update."),
    ...hang("     ", "     ", "Run `teiresias update --recover` to finish putting things right (it restores from the backup the update made), and `teiresias update --log` to see how far it got.").map((l) => paint(look, "dim", l)),
  ];
}

/** The line that says what is done first, under what the update brings. */
export function firstRow(look: Look, minds: readonly string[], to: string): string[] {
  const key = paint(look, "dim", "First".padEnd(12));
  const who = minds.length === 1 ? "it" : minds.length === 2 ? "both" : "every mind";
  return hang(`  ${key}`, " ".repeat(14), `the download, checked; then, with the house paused, a backup of ${who} (before-${to})`);
}

/** The names of the minds as a sentence says them: "Wren", "Wren and Orrin", "Wren, Orrin and Bram". */
export function listNames(names: readonly string[]): string {
  if (names.length === 0) return "the minds";
  if (names.length === 1) return names[0];
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** What the update would be, as the update's own question will show it (the same block, so the two read alike). */
export function releaseBlock(look: Look, view: UpdateView, minds: readonly string[]): string[] {
  const r = view.release;
  if (!r) return [];
  const out: string[] = [
    `  ${paint(look, "bright", `Teiresias ${view.version}  ->  `)}${paint(look, "amber", r.version)}     ${paint(look, "dim", `released ${dayLabel(r.date)}, ${kindWords(r.kind)}`)}`,
    "",
    `  ${paint(look, "dim", "What's new")}`,
  ];
  for (const note of r.notes) out.push(...hang("    - ", "      ", note));
  // (a folder feed names its notes by a path beside the list, which is not an address a person can open: the line is left out)
  if (isAddress(r.notesUrl)) out.push(...hang("    ", "    ", `All the notes: ${r.notesUrl}`).map((l) => paint(look, "dim", l)));
  out.push("");
  const key = (k: string): string => paint(look, "dim", k.padEnd(12));
  const row = (k: string, text: string): string[] => hang(`  ${key(k)}`, " ".repeat(14), text);
  const plural = minds.length === 1 ? "pauses" : "pause";
  out.push(...row("Your minds", `${listNames(minds)} ${plural} for about a minute`));
  out.push(...row("Databases", r.migrations.count === 0 ? "no changes" : `${r.migrations.count} ${r.migrations.count === 1 ? "change" : "changes"} each${r.migrations.summary ? ` (${r.migrations.summary})` : ""}`));
  out.push(...row("For forks", r.forForks.summary));
  return out;
}

/** What `update --check` prints, and the code it ends with. */
export function checkLines(look: Look, view: UpdateView, minds: readonly string[]): { lines: string[]; code: number } {
  const bad = paint(look, "red", "!!");
  const ok = paint(look, "dim", "ok");
  const last = view.lastLook;
  const damaged = view.stateProblem
    ? hang("  ", "  ", "What the house remembered about updates could not be read, so it was kept aside and looking is off until it is turned on again.").map((l) => paint(look, "amber", l))
    : [];
  if (view.status === "updating") {
    return { lines: [`  ${bad} An update is running, so nothing was looked at. Wait for it to finish.`], code: EXIT_COULDNT_LOOK };
  }
  if (view.status === "no-host") {
    return {
      lines: [
        // worded: DRAFT (Fable), awaiting Simon
        `  ${bad} Updates are not switched on for this build: no release host is set in it, so there is nowhere to look.`,
        ...hang("     ", "     ", "Nothing can be taken with teiresias update until a release is published. Upgrade by hand with the installer of a newer version, which backs the house up first.").map((l) => paint(look, "dim", l)),
        ...hang("     ", "     ", "To look at a list of releases you have, set TEIRESIAS_RELEASES to its address (https://) or to a folder that holds releases.json and releases.json.sig.").map((l) => paint(look, "dim", l)),
      ],
      code: EXIT_COULDNT_LOOK,
    };
  }
  // An update that did not take is not "up to date": the version still waits, and the exit code says so (10), whatever else is true.
  if (view.status === "put-back" && view.putBack) {
    const p = view.putBack;
    const on = dayLabel(p.at);
    const head = p.failed
      ? `${p.version} didn't take on ${on}, and putting ${view.version} back did not work either.`
      : `${p.version} didn't take on ${on} and was put back; ${view.release ? "it still waits" : "nothing is waiting now"}.`;
    return {
      lines: [
        ...damaged,
        `  ${paint(look, "amber", "!!")} ${paint(look, "bright", head)}`,
        ...(p.note ? hang("     ", "     ", p.note).map((l) => paint(look, "dim", l)) : []),
        ...(p.failed ? hang("     ", "     ", "Run `teiresias update --recover` to try again. Nothing was deleted.").map((l) => paint(look, "dim", l)) : []),
        ...hang("     ", "     ", "What happened, with no memories in it: teiresias update --log").map((l) => paint(look, "dim", l)),
        ...(last?.outcome === "couldnt-look" ? hang("     ", "     ", `The last look did not work either: ${last.reason?.text ?? "the look did not work."}`).map((l) => paint(look, "dim", l)) : []),
      ],
      code: view.release ? EXIT_WAITING : EXIT_UP_TO_DATE,
    };
  }
  // A look that did not work says so and ends 1, whatever was known before: what was last known to wait is told as that, not as news.
  if (last?.outcome === "couldnt-look") {
    const known = view.release && view.status !== "skipped" ? [...hang("     ", "     ", `Last known: ${view.release.version} was waiting, from a look that worked earlier.`).map((l) => paint(look, "dim", l))] : [];
    return {
      lines: [
        ...damaged,
        `  ${bad} Couldn't look for updates.`,
        ...hang("     ", "     ", last.reason?.text ?? "The look did not work."),
        ...known,
        ...hang("     ", "     ", "Nothing is wrong with the house, and nothing was changed.").map((l) => paint(look, "dim", l)),
      ],
      code: EXIT_COULDNT_LOOK,
    };
  }
  if (view.status === "waiting" && view.release) {
    const source = view.install === "source";
    return {
      lines: [
        ...damaged,
        ...releaseBlock(look, view, minds),
        "",
        `  ${paint(look, "amber", "*")}  ${paint(look, "bright", `${view.release.version} is waiting.`)} Nothing was changed.`,
        ...(source
          ? hang("     ", "     ", "This runs from source, so it is updated with git, not by this program.").map((l) => paint(look, "dim", l))
          : TAKE_IT.map((l) => paint(look, "dim", `   ${l.trimStart()}`))),
      ],
      code: EXIT_WAITING,
    };
  }
  // Every state has its own case: none falls through to "the newest there is".
  switch (view.status) {
    case "skipped": {
      if (!view.release) break;
      const skip = view.skipped.find((s) => s.version === view.release!.version);
      return { lines: [`  ${ok} ${view.release.version} is out, and you skipped it${skip ? ` on ${dayLabel(skip.at)}` : ""}. Nothing is waiting.`], code: EXIT_UP_TO_DATE };
    }
    case "ahead":
      return { lines: [...damaged, `  ${ok} You run ${view.version}, which is newer than anything listed. Nothing is waiting.`], code: EXIT_UP_TO_DATE };
    case "up-to-date":
      return { lines: [...damaged, `  ${ok} ${view.version} is the newest there is`], code: EXIT_UP_TO_DATE };
    case "looking-off":
      // (the look just made worked, or it would have ended above: the daily look being off is only said, not mistaken for a failure)
      return {
        lines: [...damaged, `  ${ok} ${view.version} is the newest there is`, ...hang("     ", "     ", "Looking about once a day is off; this look was asked for.").map((l) => paint(look, "dim", l))],
        code: EXIT_UP_TO_DATE,
      };
    case "never-looked":
      // (a look was just asked for, so this is a look that left nothing behind: that is not "up to date")
      return { lines: [...damaged, `  ${bad} Nothing has been looked at yet, so there is nothing to say about updates.`], code: EXIT_COULDNT_LOOK };
    case "couldnt-look":
      return { lines: [...damaged, `  ${bad} Couldn't look for updates.`, ...hang("     ", "     ", last?.reason?.text ?? "The look did not work.")], code: EXIT_COULDNT_LOOK };
    case "waiting":
    case "put-back":
      break;
    default: {
      const unhandled: never = view.status;
      void unhandled;
    }
  }
  // (a state without the release it is about: nothing is told as news)
  return { lines: [...damaged, `  ${bad} There is nothing to say about updates in the state the house is in (${view.status}).`], code: EXIT_COULDNT_LOOK };
}

// ─── compat ─────────────────────────────────────────────────────────────────────

const KEY = 19;

function tag(look: Look, problem: boolean): string {
  return problem ? paint(look, "amber", "!!") : paint(look, "dim", "ok");
}

/** What is wrong, one problem after another under the row's key (each with a dash when there are several). */
function problemRows(head: string, problems: readonly string[]): string[] {
  const pad = " ".repeat(5 + KEY);
  const many = problems.length > 1;
  const out: string[] = [];
  problems.forEach((problem, index) => {
    wrap(problem, WIDTH - 5 - KEY - (many ? 2 : 0)).forEach((line, n) => {
      out.push(`${index === 0 && n === 0 ? head : pad}${many ? (n === 0 ? "- " : "  ") : ""}${line}`);
    });
  });
  return out;
}

/** "  ok Tools you call     14 of 14 there, same shapes": a part of a layer's check, and what is wrong in it. */
function partLines(look: Look, key: string, part: LayerPart, fine: string): string[] {
  const head = `  ${tag(look, part.problems.length > 0)} ${paint(look, "dim", key.padEnd(KEY))}`;
  if (part.total === 0) return [`${head}${paint(look, "dim", "none listed")}`];
  if (part.problems.length === 0) return [`${head}${fine}`];
  return problemRows(head, part.problems.map((p) => p.reason));
}

const things = (n: number): string => `${n} ${n === 1 ? "thing" : "things"}`;

/** What is changed with no layer: one row per part of the stable surface. */
function plainRows(look: Look, d: SurfaceDiff): { lines: string[]; count: number } {
  const lines: string[] = [];
  let count = 0;
  const row = (key: string, problems: string[], fine: string): void => {
    count += problems.length;
    const head = `  ${tag(look, problems.length > 0)} ${paint(look, "dim", key.padEnd(KEY))}`;
    if (problems.length === 0) lines.push(`${head}${fine}`);
    else lines.push(...problemRows(head, problems));
  };
  const toolAdds = d.tools.added.length ? ` (${d.tools.added.length} added)` : "";
  row("Tools", [...d.tools.removed.map((n) => `Tool ${n} is gone`), ...d.tools.changed.map((t) => `Tool ${t.name} changed: ${t.details.join("; ")}`)], `none gone or changed${toolAdds}`);
  const routeAdds = d.routes.added.length ? ` (${d.routes.added.length} added)` : "";
  row("Routes", [...d.routes.removed.map((r) => `Route ${r} is gone`), ...d.routes.authChanged.map((r) => `Route ${r.route} is now for ${r.to} (was ${r.from})`)], `none gone or changed${routeAdds}`);
  const settingAdds = d.settings.added.length ? ` (${d.settings.added.length} added)` : "";
  row("Settings", [...d.settings.removed.map((k) => `Setting ${k} is gone`), ...d.settings.defaultChanged.map((s) => `Switch ${s.key} now starts ${s.to} (was ${s.from})`)], `none gone or changed${settingAdds}`);
  const added = d.migrations.added;
  const migrationFine = added.length === 0 ? "no new database changes" : `${added.length} new (${added.map((m) => m.id.split("_")[0]).join(", ")}), touching ${tablesTouched(added).join(", ") || "no table that holds data"}`;
  row("Database", [...d.migrations.editedInPlace.map((id) => `Migration ${id} was edited after it shipped`), ...d.migrations.removed.map((id) => `Migration ${id} is no longer there`)], migrationFine);
  return { lines, count };
}

/** What `compat` prints, and the code it ends with. */
export function compatLines(look: Look, result: CompatResult): { lines: string[]; code: number } {
  const { report, diff, release, layer } = result;
  const lines: string[] = [];
  let count: number;
  if (report && layer) {
    lines.push(`  ${paint(look, "bright", `Your layer against ${result.to}`)}     ${paint(look, "dim", `house layer: ${report.name}`)}`, "");
    const t = report.tools;
    const r = report.routes;
    const s = report.settings;
    lines.push(...partLines(look, "Tools you call", t, `${t.total} of ${t.total} there, same shapes`));
    lines.push(...partLines(look, "Routes you use", r, `${r.total} of ${r.total} answer as before`));
    lines.push(...partLines(look, "Settings you read", s, `${s.total} of ${s.total} unchanged`));
    lines.push(...partLines(look, "Your migrations", report.migrations, `${report.migrations.total} of ${report.migrations.total} clear of what ${result.to} adds`));
    count = report.count;
  } else {
    lines.push(`  ${paint(look, "bright", `What changes from ${result.from} to ${result.to}`)}     ${paint(look, "dim", "in what upstream keeps stable")}`, "");
    const plain = plainRows(look, diff);
    lines.push(...plain.lines);
    count = plain.count;
  }
  lines.push("", `  ${paint(look, "bright", count === 0 ? "0 things to look at." : `${things(count)} to look at before you update.`)} Nothing was changed.`);
  if (isAddress(release.notesUrl)) lines.push(...hang("  ", "  ", `The release notes, for forks: ${release.notesUrl}#for-forks`).map((l) => paint(look, "dim", l)));
  if (!layer) {
    lines.push(...hang("  ", "  ", "To check your own layer against this, give it a layer file: teiresias compat --layer <file>. See skills/teiresias/references/updating-safely.md.").map((l) => paint(look, "dim", l)));
  }
  return { lines, code: count === 0 ? EXIT_UP_TO_DATE : EXIT_COMPAT_LOOK };
}

/** `compat` could not get the target's surface (or the list): nothing was compared. */
export function compatCouldnt(look: Look, why: string): string[] {
  return [
    `  ${paint(look, "red", "!!")} Couldn't get what the target keeps stable, so nothing was compared.`,
    ...hang("     ", "     ", why),
    ...hang("     ", "     ", "Nothing was changed."),
  ];
}
