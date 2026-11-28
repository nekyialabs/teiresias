/**
 * The name scanner (links round 2; the linking analysis, "Wired through everything", round 2).
 *
 * One pure function that reads a text and says which of a mind's things it names, by a name or an alias. It reads no database and
 * asks no model: matching a name is a job that needs no meaning, so code decides it alone. The night's name pass (daemon/name-pass.ts),
 * the dry run (graph_look walk names) and a thread's tagging (shared/thread-entities.ts) all use it, so the three agree.
 *
 *   input    the mind's live things, each with its name, its aliases and whether it is the mind's own self; and a text.
 *   output   the things the text names (how many times, by which of its names), and the names it skipped, each with its reason.
 *
 * What is matched: every name and alias, apart from case (and a curly apostrophe is the plain one), on word boundaries: "Nora" is
 * in "Nora's" and "Nora, who", never in "Noraville" or "senora". A name that starts or ends in something that is not a letter or a
 * digit ("C++") is bounded only on the side that is. Runs of white space are one space, so a name does not miss across a line break.
 *
 * Longest wins: when one name contains another ("Nora Ann" and "Nora") the longer match takes its span, and the shorter one inside
 * it is not counted. Two names that only overlap ("Nora Ann" and "Ann Lee" in "Nora Ann Lee") are both counted, as both are said.
 * A skipped name takes part in this too: "Will Smith", shared by two things, still stands over the "Will" inside it.
 *
 * Skipped, and said why (a name that is skipped is never linked, and a dry run shows each with its reason):
 *   short    fewer than 3 letters ("Al", "J.R.", "R2D2"): too easy to meet by accident.
 *   common   a common English word, by the list the cue uses (shared/common-english.ts, compared as the cue compares). A name of
 *            several words is common only if the whole phrase is. A hyphenated name is common only if the list holds it whole:
 *            "bramble-clock" is a name a mind gave a thing, not English, even when "bramble" and "clock" are both on the list.
 *            This is the one reason a mind's allow list lifts (below).
 *   shared   the same name or alias belongs to two or more live things: the words do not say which.
 *   self     the mind's own self thing, which is in nearly every row of a mind's memory: a link to it says nothing. The self is
 *            what the mind has anchored (mind_self; memory/self.ts), never guessed from entity_type: a caller that has no anchor
 *            gives no thing as self, and then nothing is skipped for this reason.
 *   A name is skipped for the first of these it meets, in this order: short, common, shared, self.
 *
 * The allow list (a mind's own, per mind, default empty; ScanOptions.allow): a name or alias of the mind's, each with a case rule.
 *   any      the name is matched in any case, as every name is.
 *   capital  the name is matched only where the text has its first letter as a capital ("Aware", not "aware"). The text is folded to
 *            find a name, so the capital is read from the original text at the match's first character (mapped through the folding:
 *            a run of white space, a curly apostrophe or a letter that folds to two are all accounted for). A name with no case in
 *            its first character (a digit) has nothing to require. A lower-case word is then not matched at all: not counted, not
 *            listed as skipped.
 * An allowed name skips `common` only; a name too short, held by two things, or the mind's own self is skipped as before. The same
 * name twice in the list: the stricter rule (capital) stands. An entry for a name that was not common changes nothing.
 * A hyphen is a boundary, as before: "Bramble-ish" names Bramble. But a longer name takes its span: with a thing "bramble-clock",
 * "the bramble-clock fired" names that thing and not Bramble.
 *
 * Bounds: build one scanner per run (buildNameScanner), then scan any number of texts with it. The scanner keeps the names in a map
 * by their first two characters and tries only those at a position that starts a word, so a text costs about its length times the
 * names that share a two-letter start, not the number of names: 50,000 characters against 1,000 things takes milliseconds.
 */

import { createHash } from "node:crypto";
import { commonEnglish, isCommonWord } from "../shared/common-english";

export type SkipReason = "short" | "common" | "shared" | "self";

/** A live thing as the scanner reads it. */
export interface ScanThing {
  id: number;
  name: string;
  aliases?: readonly string[];
  /** The mind's own self thing (the anchor, mind_self). Its names are skipped as `self`. */
  self?: boolean;
}

export interface NameHit {
  id: number;
  /** How many times the text names it (each match of any of its names). */
  count: number;
  /** The names the text used for it, as the thing keeps them, first used first. */
  names: string[];
}

export interface NameSkip {
  /** The name as the first thing to hold it wrote it. */
  name: string;
  reason: SkipReason;
  /** How many times the text has it (outside a longer name that holds it). */
  count: number;
}

export interface ScanResult {
  /** The things the text names, in the order it first names them. */
  things: NameHit[];
  /** The skipped names the text has, in the order it first has them. */
  skipped: NameSkip[];
}

export interface StaticSkip {
  name: string;
  reason: SkipReason;
  /** The things that hold the name. */
  things: number[];
}

/** How an allowed name is matched: in any case, or only with a capital first letter. */
export type CaseRule = "any" | "capital";

/** One entry of a mind's allow list: a name or alias, and its case rule. */
export interface AllowedName {
  name: string;
  case: CaseRule;
}

/** A name that is a common English word and is kept because the mind allowed it. */
export interface KeptAllowed {
  /** The name as the first thing to hold it wrote it. */
  name: string;
  /** The name as compared (folded). */
  key: string;
  rule: CaseRule;
  things: number[];
}

export interface NameScanner {
  /** The names and aliases that can be matched. */
  readonly kept: number;
  /** Every name the scanner skips, whatever a text says, with its reason, in name order. */
  readonly skips: readonly StaticSkip[];
  /** The names kept only because the mind allowed them (a common word, then not skipped for another reason), in name order. */
  readonly allowed: readonly KeptAllowed[];
  /** A fingerprint of the set the scanner was built from: the things (by id), their names and aliases, and which is the self. It changes when a thing, a name, an alias or the anchor does. */
  readonly hash: string;
  scan(text: string): ScanResult;
}

export interface ScanOptions {
  /** The common English words; the cue's list when not given. */
  common?: ReadonlySet<string>;
  /** The mind's allow list: names that are common English words and are kept anyway, each with a case rule. Empty when not given. */
  allow?: readonly AllowedName[];
}

/**
 * A name as compared: composed (NFC, so "José" typed with a combining accent is the one typed with é), lower case, plain apostrophes,
 * a plain hyphen for the Unicode hyphen (U+2010) and the non-breaking one (U+2011), one space for any run of white space, trimmed.
 * The scanned text goes through the same, so both sides agree.
 */
export function nameKey(s: string): string {
  return s.normalize("NFC").toLowerCase().normalize("NFC").replace(/[’‘ʼ]/g, "'").replace(/[‐‑]/g, "-").replace(/\s+/g, " ").trim();
}

/** The most entries an allow list holds; the rest are ignored. */
export const NAME_ALLOW_MAX = 500;

/**
 * Read a stored allow list (mind_settings 'name_allow', a JSON array). An entry is a name (case any) or {name, case: "any" | "capital"}
 * (case any when left out). Anything that is not an entry is dropped, so a list that cannot be read is an empty list: no name is
 * lifted from the common skip, which is what a mind without a list has.
 */
export function parseNameAllow(value: unknown): AllowedName[] {
  if (!Array.isArray(value)) return [];
  const out: AllowedName[] = [];
  for (const item of value) {
    if (out.length >= NAME_ALLOW_MAX) break;
    const name = typeof item === "string" ? item : item && typeof item === "object" && typeof (item as { name?: unknown }).name === "string" ? (item as { name: string }).name : null;
    if (name === null || !nameKey(name)) continue;
    const rule = typeof item === "object" && item !== null ? (item as { case?: unknown }).case : undefined;
    if (rule !== undefined && rule !== "any" && rule !== "capital") continue;
    out.push({ name: name.trim(), case: rule === "capital" ? "capital" : "any" });
  }
  return out;
}

/**
 * Where each character of the folded text came from in the original: the original, composed (NFC) but with its case, and for each
 * character of nameKey(text) the index in it. Built the way nameKey folds, one character at a time, so a letter that folds to two
 * (İ) and a run of white space that folds to one are both mapped. Null when the two do not come out the same length, and the caller
 * then reads no capital rather than a wrong one.
 */
function foldMap(text: string, folded: string): { original: string; at: number[] } | null {
  const original = text.normalize("NFC");
  const at: number[] = [];
  let out = "";
  let j = 0;
  for (const cp of original) {
    for (const c of cp.toLowerCase()) {
      if (/\s/.test(c)) {
        if (out === "" || out.endsWith(" ")) continue;
        out += " "; at.push(j);
      } else {
        out += c; at.push(j);
        if (c.length > 1) at.push(j);
      }
    }
    j += cp.length;
  }
  if (out.endsWith(" ")) { out = out.slice(0, -1); at.pop(); }
  return out.length === folded.length ? { original, at } : null;
}

/** Whether the first character of a name, as the text has it at `index` of the original, is a capital (a character with no case needs none). */
function capitalAt(original: string, index: number): boolean {
  const ch = String.fromCodePoint(original.codePointAt(index) ?? 0);
  if (ch.toLowerCase() === ch.toUpperCase()) return true;
  return /\p{Lu}/u.test(ch);
}

/** How many letters a name has (any script). */
const letters = (key: string): number => key.match(/\p{L}/gu)?.length ?? 0;

const WORD = /[\p{L}\p{N}\p{M}_]/u;
const isWordAt = (s: string, i: number): boolean => i >= 0 && i < s.length && WORD.test(s[i]);

interface Entry {
  key: string;
  /** The name as first written. */
  name: string;
  things: Set<number>;
  self: boolean;
  skip: SkipReason | null;
  /** Whether the name's first and last characters are word characters (then a match must sit on a boundary there). */
  boundStart: boolean;
  boundEnd: boolean;
  /** The name is common and the mind allowed it: `common` was lifted, and the case rule says how it is matched. */
  allowed: boolean;
  rule: CaseRule;
}

/**
 * The fingerprint of a set of things: every id with each of its names and aliases (as compared), and the self. `allowedLines` are the
 * names kept by a mind's allow list (as the scanner writes them): none for a mind without one, which leaves the fingerprint as it was.
 */
export function nameSetHash(things: readonly ScanThing[], allowedLines: readonly string[] = []): string {
  const lines: string[] = [...allowedLines];
  for (const t of things) {
    lines.push(`${t.id}${t.self ? "*" : ""}`);
    for (const n of [t.name, ...(t.aliases ?? [])]) {
      const k = nameKey(n);
      if (k) lines.push(`${t.id}\t${k}`);
    }
  }
  lines.sort();
  return createHash("sha256").update(lines.join("\n")).digest("hex");
}

/** Build the scanner for a set of things. One per run: it is the work of reading the names, and a text then costs only its own length. */
export function buildNameScanner(things: readonly ScanThing[], options: ScanOptions = {}): NameScanner {
  const common = options.common ?? commonEnglish();
  const entries = new Map<string, Entry>();
  // The allow list by name as compared; the stricter rule when a name is listed twice.
  const allow = new Map<string, CaseRule>();
  for (const a of options.allow ?? []) {
    const k = nameKey(a.name);
    if (k && !(allow.get(k) === "capital")) allow.set(k, a.case === "capital" ? "capital" : "any");
  }
  for (const t of things) {
    for (const written of [t.name, ...(t.aliases ?? [])]) {
      const key = nameKey(written);
      if (!key) continue;
      let e = entries.get(key);
      if (!e) {
        e = { key, name: written.trim(), things: new Set(), self: false, skip: null, boundStart: WORD.test(key[0]), boundEnd: WORD.test(key[key.length - 1]), allowed: false, rule: "any" };
        entries.set(key, e);
      }
      e.things.add(t.id);
      if (t.self) e.self = true;
    }
  }
  const allowedLines: string[] = [];
  for (const e of entries.values()) {
    // Short is first, so a name too short is skipped whatever the list says; the list lifts `common` and nothing else.
    const isCommon = letters(e.key) >= 3 && isCommonWord(e.key, common, false);
    const rule = allow.get(e.key);
    if (isCommon && rule) { e.allowed = true; e.rule = rule; allowedLines.push(`allow\t${e.key}\t${rule}`); }
    if (letters(e.key) < 3) e.skip = "short";
    else if (isCommon && !e.allowed) e.skip = "common";
    else if (e.things.size > 1) e.skip = "shared";
    else if (e.self) e.skip = "self";
  }

  // The names by their first two characters (one character for a one-character name), longest first: a text is tried only against
  // the names that start as it does at that place.
  const byStart = new Map<string, Entry[]>();
  const byFirst = new Map<string, Entry[]>();
  for (const e of entries.values()) {
    if (e.key.length === 1) { byFirst.set(e.key, [e]); continue; }
    const start = e.key.slice(0, 2);
    const list = byStart.get(start);
    if (list) list.push(e); else byStart.set(start, [e]);
  }
  for (const list of byStart.values()) list.sort((a, b) => b.key.length - a.key.length || (a.key < b.key ? -1 : 1));

  const skips: StaticSkip[] = [...entries.values()]
    .filter((e) => e.skip !== null)
    .map((e) => ({ name: e.name, reason: e.skip as SkipReason, things: [...e.things].sort((a, b) => a - b) }))
    .sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0));

  const allowed: KeptAllowed[] = [...entries.values()]
    .filter((e) => e.allowed && e.skip === null)
    .map((e) => ({ name: e.name, key: e.key, rule: e.rule, things: [...e.things].sort((a, b) => a - b) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

  function scan(text: string): ScanResult {
    const s = nameKey(text.length ? text : "");
    // Only a text scanned against a capital-rule name needs to know where its folded characters came from (built when one is tried).
    let origin: ReturnType<typeof foldMap> | undefined;
    // nameKey trims; positions are in the trimmed, folded text, which is all the result needs.
    const found: Array<{ start: number; end: number; entry: Entry }> = [];
    for (let i = 0; i < s.length; i++) {
      const candidates = byStart.get(s.slice(i, i + 2));
      const single = byFirst.get(s[i]);
      if (!candidates && !single) continue;
      let prevWord: boolean | null = null;
      for (const list of [candidates, single]) {
        if (!list) continue;
        for (const e of list) {
          if (!s.startsWith(e.key, i)) continue;
          if (e.boundStart) {
            if (prevWord === null) prevWord = isWordAt(s, i - 1);
            if (prevWord) continue;
          }
          const end = i + e.key.length;
          if (e.boundEnd && isWordAt(s, end)) continue;
          if (e.allowed && e.rule === "capital") {
            if (origin === undefined) origin = foldMap(text, s);
            if (!origin || !capitalAt(origin.original, origin.at[i])) continue;
          }
          found.push({ start: i, end, entry: e });
        }
      }
    }
    // Longest wins: drop a match that sits inside another. Sorted by start, then longest first, a match inside an earlier one ends
    // no later than the furthest end so far.
    found.sort((a, b) => a.start - b.start || b.end - a.end);
    const hits = new Map<number, NameHit>();
    const skipped = new Map<string, NameSkip>();
    let furthest = -1;
    for (const m of found) {
      if (m.end <= furthest) continue;
      furthest = m.end;
      const e = m.entry;
      if (e.skip) {
        const there = skipped.get(e.key);
        if (there) there.count++; else skipped.set(e.key, { name: e.name, reason: e.skip, count: 1 });
        continue;
      }
      const id = [...e.things][0];
      const hit = hits.get(id);
      if (!hit) hits.set(id, { id, count: 1, names: [e.name] });
      else {
        hit.count++;
        if (!hit.names.includes(e.name)) hit.names.push(e.name);
      }
    }
    return { things: [...hits.values()], skipped: [...skipped.values()] };
  }

  return { kept: [...entries.values()].filter((e) => !e.skip).length, skips, allowed, hash: nameSetHash(things, allowedLines), scan };
}

/** One text against one set of things: the scanner built and used once. For a run of many texts build the scanner once instead. */
export function scanNames(things: readonly ScanThing[], text: string, options: ScanOptions = {}): ScanResult {
  return buildNameScanner(things, options).scan(text);
}
