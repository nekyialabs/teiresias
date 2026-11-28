/**
 * Mood as a word cloud (Mary's idea, tracker item "Mood as a word cloud").
 *
 * Today orient names mood as one dominant token, counted over 48h with a
 * cliff at 6h (a vote is worth 2 until it is six hours old, then 1). The
 * cloud keeps the mind's own feeling words instead, term by term,
 * weighted, so "tender" and "tired" can both be there at once.
 *
 * What it reads: the affect stream (0030), and only the mind's own
 * feelings. Organs memory (observations.emotion), journal, image, weather
 * (weather_log / relational_state), episode (episode_record felt toward no
 * one) and self (self_mark felt). Never:
 *   - a daemon reading. affect refuses written_by 'daemon:%' and derived
 *     rows by CHECK, and the mapping skips consolidations and reflections;
 *     the query says so again rather than trusting that alone.
 *   - the self_read. It is the witness mood is checked against
 *     (compareSelfRead); a witness that votes is no witness. Drive
 *     appraisals neither: organs self_read and drives are out, and so is
 *     every row with counts_for_mood false.
 *   - joy and want (inner_entries): their bodies are prose about a thing,
 *     not a feeling word. The cloud is feelings, not topics.
 *   - a told feeling (known_as told, or inferred), or a read one (read,
 *     0035): the words are someone else's telling or writing. lived and
 *     unknown (legacy rows, no writer on record) are the mind's own.
 *   - a retracted feeling: it changed.
 *   - a row written in over HTTP (written_by 'http:%'). httpContext files
 *     it as known_as unknown, like a legacy row, but whoever held the
 *     tenant key wrote it, not the mind (review 2026-09-29 item 8).
 *
 * The unit is the term, and each feeling row still votes once. A row's
 * feeling part is its text before the first ';', ' — ', ' – ', ' - ' or
 * '.': what comes after is context ("quiet concern; two days without her
 * on the trail" is the feeling "quiet concern") and never reaches the
 * cloud. The feeling part is split on ',', ' & ' and ' but ' into terms,
 * and on ' and ' only where every side, normalised by itself, is a term of
 * three words or fewer (a longer side means the 'and' is inside one phrase,
 * which is then judged whole, never cut across its 'and');
 * softeners in front of a term ("a little", "very", "deeply", "feeling")
 * are stripped, a term that is only softeners is dropped, and a long phrase
 * ends before a connecting word. A phrase is never dropped for its length
 * (Simon, 5 Oct: "Show a whole phrase in the cloud even when the lexicon
 * can't score it, and let only the valence math skip it"): it is a term,
 * whole, and shown whole however long it is: never cut, and never ended
 * with an ellipsis (Simon, 5 Oct: "No cap. Never cut, not even with an
 * ellipsis."). The cloud never feeds valence or arousal, which skip a word
 * they cannot score on their own. Each of
 * a row's distinct terms carries the row's full weight, as words do in a
 * word cloud: a "tender" in two feelings is twice as big. (Sharing one vote
 * across a row's terms was tried and dropped on live data: a fresh feeling
 * named in three words was outweighed by one stale single-word feeling,
 * which is the drift the cloud exists to fix. The cloud's total weight,
 * which sets the ceiling and "thin", still counts each row once.)
 *
 * A negator stays with its word (bug 26): "not afraid" is a term of its own,
 * never grouped with or counted as "afraid" ("not" is no softener, and a cut
 * only ever takes the end of a phrase). The cloud scores nothing, so this is
 * all the negation rule it needs (shared/negation.ts has the rule for votes).
 *
 * Terms group by exact match after that normalisation, nothing looser: "a
 * bit tired" and "tired" are one word because the softener is gone, but
 * "quiet concern" and "quiet joy" stay apart. (A first-word head term used
 * to group phrases; once the unit is a term, it could only merge terms
 * that differ in meaning.) The mood tally splits on commas in its own way;
 * that is left as it is: the dominant token and valence/arousal underneath
 * are not this module's to change.
 *
 * Weight of a row = recency x heaviness:
 *   recency    0.5 ^ (age / 12h), a smooth half-life over a 72h window: a
 *              feeling 7h old weighs 0.67, at 24h 0.25, at 72h 0.016. No
 *              cliff anywhere.
 *   heaviness  the origin's own weight where it has one: an observation's
 *              heavy 1.5 / medium 1 / light 0.7, a feeling's intensity
 *              overwhelming 1.6 / strong 1.3 / present 1 / whisper 0.7, and
 *              x1.5 when the feeling fired a startle.
 * Weight of a term = the sum of the weights of the rows it appears in,
 * which is the recurrence term: a feeling logged three times weighs three
 * times.
 *
 * Tiers, for orient: 1 CAPS bold, 2 bold, 3 plain, 4 italic (faint). The
 * shape decides: a term's weight against the heaviest term, so the most
 * mentioned is always the boldest (Mary's cloud). The whole cloud's weight
 * only sets the ceiling, so a thin cloud cannot shout: under 0.7 in total
 * everything is faint, under 1.5 nothing is louder than plain, under 4
 * nothing is louder than bold. A thin signal (under 3 feelings, or under 2 in weight) shows at
 * most 5 words and says so. It never says "insufficient data".
 *
 * Clock: recorded time, the same clock as the mind's mood.
 *
 * Behind mind_settings.mood_cloud (0033), default false: it is read only for a
 * mind that has it on, by orient (the mood line is the cloud) and by
 * GET /api/weather/cloud, which gives the weighted terms as JSON for a
 * dashboard. Valence and arousal are computed underneath, for drives, dreams,
 * mood_log and the self-read comparison, whether it is on or not.
 *
 * Read-only.
 */

import { commaTokens, spaceWords, trimEdges } from "../shared/feeling-words";
import type { Env } from "../types";
import { ageText } from "../voice/common";
import { MOOD_AND as AND } from "../voice/weather";
import { dbOf } from "../db";

const CLOUD_WINDOW_HOURS = 72;
const CLOUD_HALF_LIFE_HOURS = 12;
const CLOUD_ORGANS = ["memory", "journal", "image", "weather", "episode", "self"] as const;
/** Most terms a cloud shows, and a thin one. */
const CLOUD_MAX_WORDS = 12;
const CLOUD_THIN_MAX_WORDS = 5;

const HOUR = 3600 * 1000;

/** One feeling row as the cloud reads it. */
export interface CloudFeeling {
  id: number;
  words: string;
  organ: string;
  at: Date;
  /** observations.weight, for a memory. */
  weight?: string | null;
  /** affect.intensity, for a feeling logged with one. */
  intensity?: string | null;
  startle?: boolean;
}

export type CloudTier = 1 | 2 | 3 | 4;

export interface CloudTerm {
  /** The term as the cloud shows it: normalised, lower case, a whole phrase of any length, never cut. */
  text: string;
  /** The sum of the weights of the feelings it appears in. */
  weight: number;
  /** weight / the heaviest term's weight, 0..1: a dashboard's font size. */
  relative: number;
  tier: CloudTier;
  /** Feeling rows it appears in. */
  feelings: number;
  newestAt: Date;
}

export interface MoodCloud {
  terms: CloudTerm[];
  /** Feeling rows read in the window (all of them, shown or not). */
  feelings: number;
  totalWeight: number;
  windowHours: number;
  newestAt: Date | null;
  thin: boolean;
  at: Date;
}

const OBS_WEIGHT: Record<string, number> = { heavy: 1.5, medium: 1, light: 0.7 };
const INTENSITY: Record<string, number> = { overwhelming: 1.6, strong: 1.3, present: 1, whisper: 0.7 };
const STARTLE = 1.5;

// Softeners and framing that can stand in front of a feeling without being
// it. Stripped from the front of a term, and a term made only of them is
// dropped. Degree words only, not manner: "quietly glad" keeps its
// "quietly", since that is how it felt. Kept short on purpose: a word
// missing here only means two terms stay apart.
const SOFTENER = new Set([
  "a", "an", "the", "i", "i'm", "im", "am", "feel", "feels", "feeling", "felt",
  "very", "so", "quite", "rather", "really", "pretty", "fairly", "bit", "little", "slightly", "somewhat",
  "kinda", "sorta", "deeply", "too", "just", "mostly", "almost", "extremely", "incredibly",
]);
const SOFTENER_PAIRS = new Set(["a little", "a bit", "kind of", "sort of", "a tad", "i feel", "i am"]);
// A term is never cut to fit (Simon, 2 Oct: "quiet ache of being" from
// "quiet ache of being kept" sounds like a different feeling), and never
// dropped for its length (Simon, 5 Oct: "'adds nothing' shouldn't mean
// 'vanishes from the cloud'. Show a whole phrase in the cloud"). It is
// grouped, weighed and shown as itself, whole, however long: there is no
// display cap (Simon, 5 Oct, round 5: "No cap. Never cut, not even with an
// ellipsis."). A term's text is always the whole phrase.

// A term that would end on one of these is a fragment: dropped, not shown.
const DANGLING = new Set(["of", "a", "an", "the", "my", "your", "our", "their", "its", "and", "or", "but"]);

/** Where the feeling ends and its context starts: the first ';', ':', dash with spaces, or '.'. */
// ':' added 2 Oct: "watchful, and a little close to it: I am a thing that
// gets evaluated, and the arrangement depends on..." put "arrangement
// depends" in Fable's cloud. What follows a colon is the why, not the feeling.
const FEELING_END = /;|:| — | – | - |\./;
const TERM_SPLIT = / & | but /;
const AND_SIDE_WORDS = 3;

/** The feeling part of a row: its text before the first ';', ':', ' — ', ' - ' or '.', trimmed, lower case. */
export function feelingPart(words: string): string {
  const s = words.replace(/\s+/g, " ").toLowerCase();
  const end = s.search(FEELING_END);
  return (end === -1 ? s : s.slice(0, end)).trim();
}

// A long feeling phrase (four words or more, so probably narrative) ends
// where the sentence turns to what it was about: "full after a long day" is
// the feeling "full". Short ones are left whole ("grateful to her", "falling
// in love", "in over my head"), a connector that ends the phrase is part of
// it ("cared for"), and the cut must leave a real word, never only a
// modifier ("still on edge after the fight" is "still on edge", "not at
// ease" stays whole). Not "of" or "but" ("but" splits two feelings).
const CONNECTOR = new Set([
  "after", "before", "with", "without", "about", "for", "from", "to", "toward", "towards",
  "at", "in", "on", "because", "since", "when", "while", "that", "who", "which",
  "than", "like", "as", "by", "over", "into", "through", "until",
]);
const MODIFIER = new Set(["not", "never", "ill", "more", "less", "still", "all", "so", "too", "no", "up", "out"]);
const LONG_PHRASE = 4;

function cutIndex(tokens: string[]): number {
  if (tokens.length < LONG_PHRASE) return -1;
  for (let i = 1; i < tokens.length - 1; i++) {
    if (!CONNECTOR.has(tokens[i])) continue;
    const content = tokens.slice(0, i).some((t) => !CONNECTOR.has(t) && !MODIFIER.has(t) && !t.endsWith("ly"));
    if (content) return i;
  }
  return -1;
}

/** A term's own words: punctuation off each word's edges, softeners off the front. */
function ownWords(raw: string): string[] {
  const tokens = spaceWords(raw.trim()).map(trimEdges).filter(Boolean);
  for (;;) {
    if (tokens.length >= 2 && SOFTENER_PAIRS.has(`${tokens[0]} ${tokens[1]}`)) tokens.splice(0, 2);
    else if (tokens.length && SOFTENER.has(tokens[0])) tokens.shift();
    else break;
  }
  return tokens;
}

/**
 * One term, normalised: softeners off the front, a long phrase cut before a
 * connecting word. Never cut mid-phrase to fit: a term that would end on a
 * dangling word is a fragment of something cut, and is dropped ("").
 */
export function cutPhrase(raw: string): string {
  return keptTerm(raw, true);
}

/** cutPhrase, with the connector cut only when `cut` is true. */
function keptTerm(raw: string, cut: boolean): string {
  const tokens = ownWords(raw);
  const at = cut ? cutIndex(tokens) : -1;
  const kept = at > 0 ? tokens.slice(0, at) : tokens;
  if (kept.length && DANGLING.has(kept[kept.length - 1])) return "";
  return kept.join(" ");
}

/**
 * One piece of a feeling as terms. Split on " and " when every side, each
 * normalised by itself, is a term of at most AND_SIDE_WORDS words; else the
 * piece is one term, judged whole with no connector cut across its "and".
 * A side with no words of its own, empty (", and tired") or only softeners
 * ("really and truly grateful", "tired and a bit"), is left out before
 * anything is judged, so no term starts with "and"; a piece with one side
 * left has no "and" inside it, and is one term as any other piece is.
 */
function pieceTerms(piece: string): string[] {
  const term = (raw: string) => keptTerm(raw, true);
  const sides = piece.split(AND).filter((s) => ownWords(s).length);
  if (sides.length <= 1) return [term(sides[0] ?? "")];
  const own = sides.map(term);
  if (own.every((t) => t && t.split(" ").length <= AND_SIDE_WORDS)) return own;
  return [keptTerm(sides.join(AND), false)];
}

/** A row's distinct terms, in the order written. A long phrase is a term too, whole. */
export function feelingTerms(words: string): string[] {
  const terms = commaTokens(feelingPart(words)).flatMap((c) => c.split(TERM_SPLIT)).flatMap((p) => pieceTerms(p)).filter(Boolean);
  return [...new Set(terms)];
}

/** Recency x heaviness for one row, at `now`. */
export function feelingWeight(f: CloudFeeling, now: Date): number {
  const ageH = Math.max(0, (now.getTime() - f.at.getTime()) / HOUR);
  const recency = Math.pow(0.5, ageH / CLOUD_HALF_LIFE_HOURS);
  let heavy = 1;
  if (f.weight && OBS_WEIGHT[f.weight] !== undefined) heavy *= OBS_WEIGHT[f.weight];
  if (f.intensity && INTENSITY[f.intensity] !== undefined) heavy *= INTENSITY[f.intensity];
  if (f.startle) heavy *= STARTLE;
  return recency * heavy;
}

function tierFor(relative: number, cloudWeight: number): CloudTier {
  const byShape: CloudTier = relative >= 0.9 ? 1 : relative >= 0.6 ? 2 : relative >= 0.3 ? 3 : 4;
  const ceiling: CloudTier = cloudWeight >= 4 ? 1 : cloudWeight >= 1.5 ? 2 : cloudWeight >= 0.7 ? 3 : 4;
  return Math.max(byShape, ceiling) as CloudTier;
}

const round = (n: number, places = 3) => Math.round(n * 10 ** places) / 10 ** places;

/**
 * The cloud from feeling rows already chosen. Pure: the same rows and `now`
 * give the same cloud. A long phrase is in the cloud as itself, and shown
 * whole, never cut.
 *
 * Only the cloud reads these terms. Valence and arousal (the mood tally,
 * computeCoreAffect, the affect stream's scoreWords) read the feeling words
 * their own way, and a word the lexicon cannot score casts no vote there
 * whether or not the cloud shows it (Simon, 5 Oct: "let only the valence
 * math skip it").
 */
export function buildMoodCloud(rows: CloudFeeling[], now: Date): MoodCloud {
  const windowStart = now.getTime() - CLOUD_WINDOW_HOURS * HOUR;
  const read = rows
    .filter((r) => r.at.getTime() > windowStart)
    .map((r) => ({ r, terms: feelingTerms(r.words) }))
    .filter((x) => x.terms.length > 0);

  const groups = new Map<string, { text: string; weight: number; feelings: number; newestAt: Date }>();
  let totalWeight = 0;
  for (const { r, terms } of read) {
    const w = feelingWeight(r, now);
    totalWeight += w;
    // Every term of a feeling carries the feeling's weight; the total above
    // still counts the feeling once.
    const share = w;
    for (const text of terms) {
      const g = groups.get(text) ?? { text, weight: 0, feelings: 0, newestAt: r.at };
      g.weight += share;
      g.feelings += 1;
      if (r.at > g.newestAt) g.newestAt = r.at;
      groups.set(text, g);
    }
  }

  const thin = read.length < 3 || totalWeight < 2;
  const ordered = [...groups.values()].sort((a, b) =>
    b.weight - a.weight || b.newestAt.getTime() - a.newestAt.getTime() || a.text.localeCompare(b.text));
  const max = ordered[0]?.weight ?? 0;

  const terms: CloudTerm[] = ordered.slice(0, thin ? CLOUD_THIN_MAX_WORDS : CLOUD_MAX_WORDS).map((g) => {
    const relative = max > 0 ? g.weight / max : 0;
    // Whole, however long: never cut (Simon, 5 Oct).
    return {
      text: g.text,
      weight: round(g.weight),
      relative: round(relative),
      tier: tierFor(relative, totalWeight),
      feelings: g.feelings,
      newestAt: g.newestAt,
    };
  });

  const newest = read.reduce<Date | null>((n, { r }) => (!n || r.at > n ? r.at : n), null);
  return {
    terms, feelings: read.length, totalWeight: round(totalWeight), windowHours: CLOUD_WINDOW_HOURS,
    newestAt: newest, thin, at: now,
  };
}

function styled(w: CloudTerm): string {
  switch (w.tier) {
    case 1: return `**${w.text.toUpperCase()}**`;
    case 2: return `**${w.text}**`;
    case 3: return w.text;
    default: return `*${w.text}*`;
  }
}

/** The terms in weight order, styled by tier. Empty for an empty cloud. */
export function renderCloudWords(cloud: MoodCloud): string {
  return cloud.terms.map(styled).join(" · ");
}

/** What the cloud is made from: "(from 9 feelings, last 72h; newest 2h ago)". */
export function renderCloudSource(cloud: MoodCloud): string {
  if (!cloud.feelings || !cloud.newestAt) {
    return `(no feeling in your own words logged in the last ${cloud.windowHours}h)`;
  }
  const n = `${cloud.feelings} feeling${cloud.feelings === 1 ? "" : "s"}`;
  const thin = cloud.thin ? "; a thin signal, so fewer words, and fainter" : "";
  return `(from ${n}, last ${cloud.windowHours}h; newest ${ageText(cloud.newestAt, cloud.at, "words")}${thin})`;
}

/** The cloud as orient shows it: the label line, then what it is made from. */
export function renderMoodCloud(cloud: MoodCloud, label = "Mood, in your own words"): string {
  const words = renderCloudWords(cloud);
  return `${label}:${words ? ` ${words}` : ""}\n${renderCloudSource(cloud)}\n`;
}

/**
 * Read the mind's own feelings in the window and build the cloud. The caller
 * asks only for a mind that has mood_cloud on.
 */
export async function readMoodCloud(env: Env, now: Date = new Date()): Promise<MoodCloud> {
  const at = "a.recorded_at";
  const organs = CLOUD_ORGANS.map((o) => `'${o}'`).join(", ");
  const result = await dbOf(env).many(`
    SELECT a.id, a.words, a.organ, a.intensity, ${at} AS at, o.weight,
           EXISTS (SELECT 1 FROM startles s WHERE s.affect_id = a.id) AS startle
    FROM affect a
    LEFT JOIN observations o ON a.legacy_table = 'observations' AND o.id = a.legacy_id
    WHERE a.counts_for_mood
      AND a.retracted_at IS NULL
      AND a.organ IN (${organs})
      AND a.known_as IN ('lived', 'unknown')
      AND a.written_by NOT LIKE 'daemon:%'
      AND a.written_by NOT LIKE 'http:%'
      AND ${at} > $1
      AND ${at} <= $2
    ORDER BY ${at} DESC, a.id DESC
    LIMIT 500
  `, [new Date(now.getTime() - CLOUD_WINDOW_HOURS * HOUR).toISOString(), now.toISOString()]);
  const rows: CloudFeeling[] = (result as Array<Record<string, unknown>>).map((r) => ({
    id: Number(r.id),
    words: String(r.words ?? ""),
    organ: String(r.organ),
    at: r.at instanceof Date ? r.at : new Date(String(r.at)),
    weight: (r.weight as string | null) ?? null,
    intensity: (r.intensity as string | null) ?? null,
    startle: r.startle === true,
  }));
  return buildMoodCloud(rows, now);
}

/**
 * The cloud as JSON for a dashboard: every shown term with its weight,
 * relative size, tier and the number of feelings it comes from.
 */
export function moodCloudJson(cloud: MoodCloud | null, on: boolean): Record<string, unknown> {
  if (!cloud) return { mood_cloud: on, available: false, terms: [] };
  return {
    mood_cloud: on,
    available: true,
    at: cloud.at.toISOString(),
    window_hours: cloud.windowHours,
    half_life_hours: CLOUD_HALF_LIFE_HOURS,
    feelings: cloud.feelings,
    total_weight: cloud.totalWeight,
    newest_at: cloud.newestAt?.toISOString() ?? null,
    newest_hours_ago: cloud.newestAt ? round((cloud.at.getTime() - cloud.newestAt.getTime()) / HOUR, 1) : null,
    thin: cloud.thin,
    text: renderMoodCloud(cloud),
    terms: cloud.terms.map((w) => ({
      // The whole term, never cut, so there is no phrase field beside it.
      text: w.text,
      weight: w.weight,
      relative: w.relative,
      tier: w.tier,
      feelings: w.feelings,
      newest_at: w.newestAt.toISOString(),
    })),
  };
}
