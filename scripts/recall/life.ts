/**
 * A seeded synthetic life: a mind's worth of invented memories, and the questions to ask it with the answers known.
 *
 * Deterministic: generateLife(seed, size) is the same value on every run and machine. Nothing here is a real
 * memory or a real person; the world is in vocab.ts.
 *
 * How relevance is decided (the harness is only as honest as this):
 *   - exact_phrase: a run of words lifted from one memory and found in no other (checked over every memory's
 *     text). Relevant: that memory.
 *   - rare_name / rare_name_in_sentence: a made-up word that names one fact. Relevant: every live memory whose
 *     `names` hold it (the fact, and any journal that cites it).
 *   - paraphrase: asked about a (topic, action) in words that share no content word with the memory. Relevant:
 *     the one memory of that topic and action. Facts that have a near-duplicate twin are never asked this way.
 *   - temporal: "where is X now" (relevant: the newer memory; wrong: the one it superseded, and the older
 *     journal line) and "where was X before" with include_expired (relevant: the older ones; wrong: the newer).
 *   - distractor: asked with the person's name and the act; a twin that differs only in the person (and a made-up
 *     name) exists. Relevant: the original. Wrong: the twin.
 *   - empty: asked about words no memory holds. Relevant: nothing; any memory returned is noise.
 * `wrong` is what a result should never put above the first relevant one: stale versions and twins.
 */

import { contentWords } from "../../src/shared/cue-gate";
import { Rng } from "./rng";
import {
  ACTIONS, CLOSINGS, ENDS, FIRST_NAMES, MIDS, MOODS, OFF_TOPIC, ONSETS, PLACES, TOPICS, WEEKDAYS,
  type Action, type Topic,
} from "./vocab";

export type LifeSize = "tiny" | "small" | "medium" | "large";

export interface SizeSpec {
  topics: number;
  /** Primary facts per topic (at most ACTIONS.length). */
  actions: number;
  fillersPerTopic: number;
  /** Moved-thing pairs per topic. */
  tempPerTopic: number;
  /** Primary facts per topic that get a near-duplicate twin. */
  twinsPerTopic: number;
  weeks: number;
  journalsPerWeek: number;
  /** How many queries of each kind to ask (temporal counts both of a pair). */
  queries: Record<BaseQueryKind, number>;
}

/**
 * The cast experiment's extra rows (generateLife with `generics`): rows written to be vaguely related to everything, and
 * routine journals, some of which hold a lived moment that is written nowhere else.
 */
export interface GenericSpec {
  /** Observations: lists, policy notes and routine check-ins that share their words with many topics. */
  generic: number;
  /** Journals tagged routine (a morning grounding and the like) with nothing in them worth finding. */
  routine: number;
  /** Routine journals that also hold one lived moment with a made-up name, and a question for each. */
  lived: number;
}

export const GENERIC_SIZES: Record<LifeSize, GenericSpec> = {
  tiny: { generic: 8, routine: 6, lived: 3 },
  small: { generic: 16, routine: 14, lived: 6 },
  medium: { generic: 36, routine: 40, lived: 12 },
  large: { generic: 80, routine: 90, lived: 24 },
};

/**
 * The everyday-words experiment's extra rows and questions (generateLife with `everyday`): a person says "hey, I need your help
 * with ..." and a mind that writes its memories in a reporting voice holds "hey" and "help" in only a few of them, so by the mind's
 * own counts those are rare words. A trap is a row that holds one such word beside a topic's words, and a question that says the
 * same word beside the same topic's words and is answered by nothing. An answer question says everyday words beside a made-up
 * name that one fact holds, so a true rare word is carried among the everyday ones.
 */
export interface EverydaySpec {
  /** Trap rows, each with the question that falls into it. */
  traps: number;
  /** Questions that carry a made-up name among everyday words. */
  answers: number;
}

export const EVERYDAY_SIZES: Record<LifeSize, EverydaySpec> = {
  tiny: { traps: 4, answers: 3 },
  small: { traps: 8, answers: 6 },
  medium: { traps: 20, answers: 15 },
  large: { traps: 40, answers: 30 },
};

/**
 * Everyday words of what a person says. All are on the list of common English words the rule reads (src/shared/data/common-english.txt, SCOWL levels 10
 * and 20); a word is used only if no other memory of the life holds it.
 */
export const EVERYDAY_WORDS = [
  "hey", "help", "different", "refreshed", "thanks", "today", "tonight", "really", "maybe", "great", "nothing", "good",
] as const;

/**
 * The passages experiment's extra rows and questions (generateLife with `long`): journals of 800 to 1,500 characters in which one
 * sentence answers a question and the rest is unrelated, as the real mind's "fair" rows were (a long journal, the match one
 * sentence of it, no shared rare word). Each has a question that carries most of that sentence's words.
 */
export interface LongSpec {
  /** Long journals, each with the question that falls into it. */
  rows: number;
}

export const LONG_SIZES: Record<LifeSize, LongSpec> = {
  tiny: { rows: 4 },
  small: { rows: 8 },
  medium: { rows: 20 },
  large: { rows: 40 },
};

export interface LifeOptions {
  /** Add the passages experiment's long journals and their questions (see LongSpec), after everything else, so the rest is the same. */
  long?: boolean;
  /** Add the cast experiment's rows (see GenericSpec). The other rows, and every other question, are the life's own and do not change. */
  generics?: boolean;
  /** Add the everyday-words experiment's rows and questions (see EverydaySpec), after everything else, so the rest is the same. */
  everyday?: boolean;
}

export const SIZES: Record<LifeSize, SizeSpec> = {
  tiny: {
    topics: 3, actions: 4, fillersPerTopic: 4, tempPerTopic: 1, twinsPerTopic: 1, weeks: 3, journalsPerWeek: 2,
    queries: { exact_phrase: 3, rare_name: 3, rare_name_in_sentence: 3, paraphrase: 4, temporal: 2, distractor: 2, empty: 3 },
  },
  small: {
    topics: 6, actions: 6, fillersPerTopic: 8, tempPerTopic: 1, twinsPerTopic: 2, weeks: 6, journalsPerWeek: 3,
    queries: { exact_phrase: 10, rare_name: 10, rare_name_in_sentence: 8, paraphrase: 10, temporal: 6, distractor: 6, empty: 6 },
  },
  medium: {
    topics: 12, actions: 10, fillersPerTopic: 15, tempPerTopic: 2, twinsPerTopic: 2, weeks: 12, journalsPerWeek: 5,
    queries: { exact_phrase: 30, rare_name: 30, rare_name_in_sentence: 20, paraphrase: 30, temporal: 16, distractor: 20, empty: 15 },
  },
  large: {
    topics: 16, actions: 10, fillersPerTopic: 40, tempPerTopic: 3, twinsPerTopic: 3, weeks: 26, journalsPerWeek: 8,
    queries: { exact_phrase: 60, rare_name: 60, rare_name_in_sentence: 40, paraphrase: 60, temporal: 32, distractor: 40, empty: 30 },
  },
};

export type BaseQueryKind =
  | "exact_phrase" | "rare_name" | "rare_name_in_sentence" | "paraphrase" | "temporal" | "distractor" | "empty";

/** The base kinds, and, only in a life made with generics, a question about a moment written down in a routine journal alone. */
export type QueryKind = BaseQueryKind | "lived_routine" | "everyday_trap" | "everyday_answer" | "long_fact";

export const QUERY_KINDS: readonly BaseQueryKind[] = [
  "exact_phrase", "rare_name", "rare_name_in_sentence", "paraphrase", "temporal", "distractor", "empty",
];

export type MemoryRole =
  | "primary" | "twin" | "filler" | "temporal-old" | "temporal-new" | "temporal-journal" | "journal" | "growth"
  | "generic" | "routine" | "routine-lived" | "everyday-trap" | "long";

export interface LifeEntity {
  name: string;
  type: "person" | "project";
}

export interface LifeMemory {
  /** m001... stable within a life. */
  key: string;
  kind: "observation" | "journal";
  role: MemoryRole;
  /** The entity an observation is filed under; journals have none. */
  entity?: string;
  content: string;
  weight: "light" | "medium" | "heavy";
  /** Days before the end of the life (0 is now). */
  daysAgo: number;
  /** The simulated calendar day it was written, YYYY-MM-DD (a journal's title). */
  day: string;
  accessCount: number;
  topic: string;
  /** "topic:action" for a primary fact; what a paraphrase is asked about. */
  concept?: string;
  /** The made-up words this memory holds that name a fact. */
  names: string[];
  /** A journal's tags (a routine journal is tagged "routine"). */
  tags?: string[];
  archived?: boolean;
  /** Past its valid_until without being superseded: search leaves it out. */
  expired?: boolean;
  /** The memory that replaced this one. */
  supersededBy?: string;
  /** For a twin, the memory it nearly duplicates. */
  twinOf?: string;
}

export interface LifeLink {
  from: string;
  to: string;
  kind: "continues" | "resonates";
}

export interface LifeThread {
  id: string;
  content: string;
  topic: string;
}

export interface LifeQuery {
  id: string;
  kind: QueryKind;
  text: string;
  /** Memory keys that answer it. */
  relevant: string[];
  /** Memory keys that must not be put above the first relevant one. */
  wrong: string[];
  /** Linked partners of the relevant memories that Connected could bring along (not themselves relevant). */
  partners: string[];
  /** mind_search parameters beyond the query. */
  params?: { include_expired?: boolean };
}

export interface Life {
  seed: number;
  size: LifeSize;
  spec: SizeSpec;
  /** Simulated length. */
  days: number;
  topics: string[];
  entities: LifeEntity[];
  memories: LifeMemory[];
  links: LifeLink[];
  threads: LifeThread[];
  queries: LifeQuery[];
  /** Every word the generator has used, so later growth never reuses a rare name. */
  usedWords: string[];
  /** Questions asked of this life that were dropped because they broke a rule (a paraphrase that shared a word). Should be empty. */
  dropped: string[];
}

/** The simulated calendar starts here; only its text is used. */
const EPOCH = Date.UTC(2026, 5, 1);
export const dayText = (index: number): string => new Date(EPOCH + index * 86_400_000).toISOString().slice(0, 10);

/** How a memory is found again in rendered output: its words, one line, the first 100 characters. Unique per life. */
export const matchKeyOf = (content: string): string => content.replace(/\s+/g, " ").trim().slice(0, 100);

const capital = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

/** Rare words and people, never the same one twice. */
class NameBook {
  readonly used: Set<string>;
  /** `used` is kept, not copied: a caller that passes one set to several books gets names that never repeat across them. */
  constructor(private readonly rng: Rng, used: Set<string> = new Set()) {
    this.used = used;
    // The vocabulary is reserved: a rare name must not be a word the world already uses.
    for (const w of [...TOPICS.flatMap((t) => [t.obj.mem, t.obj.q, t.setting.mem, t.setting.q]), ...ACTIONS.flatMap((a) => [a.mem, a.q]), ...PLACES, ...MOODS, ...OFF_TOPIC, ...FIRST_NAMES.map((n) => n.toLowerCase())]) {
      for (const part of w.toLowerCase().split(/\s+/)) this.used.add(part);
    }
  }
  /** A new made-up word, lowercase. */
  rare(): string {
    for (let tries = 0; tries < 1000; tries++) {
      const word = this.rng.pick(ONSETS) + this.rng.pick(MIDS) + this.rng.pick(ENDS);
      if (word.length >= 6 && !this.used.has(word)) {
        this.used.add(word);
        return word;
      }
    }
    throw new Error("NameBook: out of rare names (the syllable tables are too small for this life)");
  }
  /** "Orrin Vesk": a first name, and a surname nobody else has. */
  person(): string {
    return `${this.rng.pick(FIRST_NAMES)} ${capital(this.rare())}`;
  }
}

interface Frame {
  (p: { person: string; past: string; obj: string; setting: string; R: string; cost: number }): string;
}
const PRIMARY_FRAMES: readonly Frame[] = [
  ({ person, past, obj, setting, R, cost }) => `${person} ${past} the ${obj} named ${R} at the ${setting}; it cost ${cost} pounds.`,
  ({ person, past, obj, setting, R }) => `At the ${setting}, ${person} ${past} the ${obj} named ${R} and said it went better than expected.`,
  ({ person, past, obj, setting, R }) => `I ${past} the ${obj} named ${R} with ${person} near the ${setting} after the rain.`,
];

interface Plan {
  rng: Rng;
  names: NameBook;
  spec: SizeSpec;
  days: number;
  memories: LifeMemory[];
  links: LifeLink[];
  nextKey: number;
}

function addMemory(plan: Plan, m: Omit<LifeMemory, "key" | "day" | "weight" | "accessCount"> & { weight?: LifeMemory["weight"]; accessCount?: number; dayIndex: number }): LifeMemory {
  // Content must be findable by its first 100 characters, so a collision gets a distinguishing head (a tail could fall past them).
  let content = m.content;
  const taken = new Set(plan.memories.map((x) => matchKeyOf(x.content)));
  for (let n = 2; taken.has(matchKeyOf(content)); n++) content = `Again, the ${n}th time: ${m.content}`;
  const roll = plan.rng.next();
  const { dayIndex, ...rest } = m;
  const memory: LifeMemory = {
    ...rest,
    content,
    key: `m${String(++plan.nextKey).padStart(4, "0")}`,
    day: dayText(dayIndex),
    weight: m.weight ?? (roll < 0.15 ? "heavy" : roll < 0.75 ? "medium" : "light"),
    accessCount: m.accessCount ?? Math.floor(plan.rng.next() ** 2 * 7),
  };
  plan.memories.push(memory);
  return memory;
}

export function generateLife(seed: number, size: LifeSize, options: LifeOptions = {}): Life {
  const spec = SIZES[size];
  if (spec.actions > ACTIONS.length) throw new Error("SizeSpec.actions is more than there are actions");
  const rng = new Rng(`life:${seed}:${size}`);
  const names = new NameBook(rng.fork("names"));
  const days = spec.weeks * 7;
  const plan: Plan = { rng: rng.fork("facts"), names, spec, days, memories: [], links: [], nextKey: 0 };

  const topics = TOPICS.slice(0, spec.topics);
  const entities: LifeEntity[] = [];
  const threads: LifeThread[] = [];
  const cast = new Map<string, string[]>();
  for (const t of topics) {
    const people = [names.person(), names.person(), names.person()];
    cast.set(t.id, people);
    for (const p of people) entities.push({ name: p, type: "person" });
    entities.push({ name: `${capital(names.rare())} ${capital(names.rare())}`, type: "project" });
  }
  const projectOf = (t: Topic): string => entities.filter((e) => e.type === "project")[topics.indexOf(t)].name;
  const R = plan.rng;

  const dayFor = (): number => R.int(days - 12) + 6; // keep clear of the ends so a pair can straddle a gap
  const ageOf = (dayIndex: number): number => days - dayIndex;

  const twinned = new Map<string, LifeMemory>();
  for (const t of topics) {
    const people = cast.get(t.id)!;
    const actions = R.sample(ACTIONS, spec.actions);
    const twinIds = new Set(R.sample(actions.map((a) => a.id), spec.twinsPerTopic));
    for (const a of actions) {
      const person = R.pick(people);
      const name = names.rare();
      const frame = R.pick(PRIMARY_FRAMES);
      const cost = R.between(20, 900);
      const dayIndex = dayFor();
      const primary = addMemory(plan, {
        kind: "observation", role: "primary", entity: person, topic: t.id, concept: `${t.id}:${a.id}`, names: [name],
        content: frame({ person, past: a.mem, obj: t.obj.mem, setting: t.setting.mem, R: name, cost }),
        dayIndex, daysAgo: ageOf(dayIndex),
      });
      if (twinIds.has(a.id)) {
        // The same sentence about someone else and another made-up name: plausible, and wrong.
        const other = R.pick(people.filter((p) => p !== person));
        const twinName = names.rare();
        const twinDay = Math.min(days - 1, dayIndex + R.between(1, 5));
        const twin = addMemory(plan, {
          kind: "observation", role: "twin", entity: other, topic: t.id, names: [twinName], twinOf: primary.key,
          content: frame({ person: other, past: a.mem, obj: t.obj.mem, setting: t.setting.mem, R: twinName, cost: cost + R.between(1, 40) }),
          dayIndex: twinDay, daysAgo: ageOf(twinDay),
        });
        twinned.set(primary.key, twin);
      }
    }

    // Things that moved: the old line is superseded by the new, and a journal line from between still says the old.
    for (let i = 0; i < spec.tempPerTopic; i++) {
      const name = names.rare();
      const person = R.pick(people);
      const place = R.pick(PLACES);
      const oldDay = R.int(Math.max(1, Math.floor(days / 2)));
      const midDay = Math.min(days - 3, oldDay + R.between(2, 6));
      const newDay = Math.min(days - 1, midDay + R.between(2, 8));
      const old = addMemory(plan, {
        kind: "observation", role: "temporal-old", entity: person, topic: t.id, names: [name],
        content: `The ${t.obj.mem} named ${name} is kept at the ${t.setting.mem} for now.`, dayIndex: oldDay, daysAgo: ageOf(oldDay),
      });
      addMemory(plan, {
        kind: "journal", role: "temporal-journal", topic: t.id, names: [name],
        content: `${dayText(midDay)}: Left the ${t.obj.mem} named ${name} at the ${t.setting.mem}, as before.`, dayIndex: midDay, daysAgo: ageOf(midDay),
      });
      const fresh = addMemory(plan, {
        kind: "observation", role: "temporal-new", entity: person, topic: t.id, names: [name],
        content: `The ${t.obj.mem} named ${name} was moved to the ${place} last week.`, dayIndex: newDay, daysAgo: ageOf(newDay),
      });
      old.supersededBy = fresh.key;
      plan.links.push({ from: fresh.key, to: old.key, kind: "continues" });
    }

    // Chatter on the topic's own words, some of it archived or expired.
    const fillerNames = Array.from({ length: Math.max(1, Math.ceil(spec.fillersPerTopic / 2)) }, () => names.rare());
    for (let i = 0; i < spec.fillersPerTopic; i++) {
      const person = R.pick(people);
      const mood = R.pick(MOODS);
      const fillerName = R.pick(fillerNames);
      const dayIndex = R.int(days);
      const frames = [
        `${person} mentioned that the ${t.setting.mem} felt ${mood} again, and the ${t.obj.mem} named ${fillerName} still needs attention.`,
        `Thought about the ${t.obj.mem} named ${fillerName} on the walk home; ${person} might help with it on ${R.pick(WEEKDAYS)}.`,
        `The ${t.setting.mem} was ${mood} today and I kept wondering about the ${t.obj.mem} named ${fillerName}.`,
      ];
      addMemory(plan, {
        kind: "observation", role: "filler", entity: R.chance(0.3) ? projectOf(t) : person, topic: t.id, names: [fillerName],
        content: R.pick(frames), dayIndex, daysAgo: ageOf(dayIndex),
        archived: R.chance(0.08), expired: R.chance(0.05),
      });
    }

    const threadName = names.rare();
    threads.push({
      id: `thread-${t.id}`, topic: t.id,
      content: `Decide whether to keep the ${t.obj.mem} named ${threadName} or let it go.`,
    });
  }

  // Journals: each week, a few entries that go back over two named facts, and link to them.
  const citable = plan.memories.filter((m) => m.kind === "observation" && (m.role === "primary" || m.role === "twin" || m.role === "filler" || m.role === "temporal-new") && !m.expired);
  for (let w = 0; w < spec.weeks; w++) {
    const weekFacts = citable.filter((m) => m.daysAgo <= days - w * 7 && m.daysAgo > days - (w + 1) * 7);
    if (weekFacts.length < 2) continue;
    for (let j = 0; j < spec.journalsPerWeek && weekFacts.length >= 2; j++) {
      const [a, b] = R.sample(weekFacts, 2);
      const ta = topics.find((t) => t.id === a.topic)!;
      const tb = topics.find((t) => t.id === b.topic)!;
      const dayIndex = Math.min(days - 1, w * 7 + 6);
      const content = `Week ${w + 1} (${dayText(dayIndex)}): ${R.pick(cast.get(ta.id)!)} and I went over the ${ta.obj.mem} named ${a.names[0]}. ` +
        `Later the ${tb.obj.mem} named ${b.names[0]} came up too. ${R.pick(CLOSINGS)}`;
      const journal = addMemory(plan, {
        kind: "journal", role: "journal", topic: ta.id, names: [a.names[0], b.names[0]], content, dayIndex, daysAgo: ageOf(dayIndex),
      });
      plan.links.push({ from: journal.key, to: a.key, kind: "continues" }, { from: journal.key, to: b.key, kind: "resonates" });
    }
  }

  // Supersession and expiry are set last: an expired row is never a cited fact or a question's target.
  const life: Life = {
    seed, size, spec, days, topics: topics.map((t) => t.id), entities, memories: plan.memories, links: plan.links, threads,
    queries: [], usedWords: [...names.used], dropped: [],
  };
  life.queries = makeQueries(life, topics, twinned, new Rng(`queries:${seed}:${size}`));
  // The cast experiment's rows come after the questions are made, so every question of the life is the same with or without
  // them and a run with them is paired with a run without. They are never the answer to those questions (addGenerics checks).
  if (options.generics) addGenerics(life, plan, topics, names, new Rng(`generics:${seed}:${size}`));
  // The everyday-words experiment comes last of all, for the same reason.
  if (options.everyday) addEveryday(life, plan, topics, new Rng(`everyday:${seed}:${size}`));
  // And the passages experiment's long journals after that.
  if (options.long) addLong(life, plan, topics, new Rng(`long:${seed}:${size}`));
  return life;
}

// ---------------------------------------------------------------------------
// The passages experiment: long journals with one sentence that answers
// ---------------------------------------------------------------------------

/**
 * Sentences of a long journal that are about nothing in the life: no topic, action, place or mood word of the world (checked
 * below), so the rest of a long row is unrelated to the question and to every other row. They repeat across journals, as
 * a day's small remarks do, so none of their words is rare.
 */
const LONG_FILLERS: readonly string[] = [
  "The tea went cold on the windowsill while I answered a few messages and lost track of the time.",
  "Somebody had left a folded newspaper on the bench outside, and the corner of it kept lifting in the wind.",
  "I counted the stairs again on the way up, which is a habit I have never managed to explain to anyone.",
  "The radio in the next room played something slow, and for a while I stopped what I was doing to listen.",
  "A letter came that I did not open until the evening, and then I put it back in the drawer unread.",
  "We talked about nothing in particular for an hour, and it was easy in the way old routines are easy.",
  "The bus was late and then two came together, so I took the second one and had a seat by the window.",
  "There was a smell of toast from downstairs, and the sound of someone humming without noticing they were.",
  "I made a list of small things to do and crossed off the first three before I had finished my breakfast.",
  "The neighbour's dog barked at the postman again, and the postman waved at it the way he always does.",
  "My coat was still damp from the morning, so I hung it near the heater and forgot about it until dusk.",
  "I read the same paragraph four times without taking in a word, then gave up and made another pot of tea.",
  "A thin line of cloud sat across the hills for most of the day and did not move at all.",
  "Someone knocked at the wrong door and apologised for so long that I almost invited them in.",
  "The clock in the hallway is three minutes fast, and I have decided I like it better that way.",
  "I wrote two lines of a letter and then could not think how to finish the sentence, so I left it.",
  "Dinner was soup and bread, eaten slowly, with the lamp on and the curtains not yet drawn.",
  "The kettle clicked off in the other room, and I realised I had been standing there for a good while.",
  "On the way back I stopped to watch a man mend a fence, and he nodded to me without a word.",
  "There was a message from an old friend that made me smile, and I meant to answer it properly later.",
  "The pavement shone after the shower, and the whole street looked briefly like it had been freshly drawn.",
  "I tried to remember what I had meant to buy, and came home with only bread and a single lemon.",
  "Somewhere a door closed softly, and the house settled into the kind of quiet that has weight to it.",
  "I found a button in my pocket that belonged to nothing I own, and put it on the shelf with the others.",
  "The train passed at the usual time, and the windows rattled in their frames for a moment afterwards.",
  "She asked how the week had gone, and I said it had gone, which seemed to be answer enough for her.",
  "It rained in short bursts all afternoon, never enough to stay in for and never enough to ignore.",
  "I folded the washing in the order I always do and noticed that I was doing it more slowly than usual.",
  "Late in the day the light came in low through the glass and made a long yellow shape on the floor.",
  "A child across the road practised the same four notes on a recorder until they became a kind of weather.",
];

function addLong(life: Life, plan: Plan, topics: readonly Topic[], rng: Rng): void {
  const spec = LONG_SIZES[life.size];
  if (topics.length < 2) return;
  // A filler is used only if none of its words belongs to the world (a topic, an action, a place, a mood, a closing): the rest of a long
  // row must be about nothing the question or any other row is about.
  const world = new Set<string>();
  for (const t of topics) for (const w of [t.obj.mem, t.obj.q, t.setting.mem, t.setting.q]) for (const part of contentWords(w)) world.add(part);
  for (const a of ACTIONS) for (const part of [...contentWords(a.mem), ...contentWords(a.q)]) world.add(part);
  for (const w of [...PLACES, ...MOODS, ...CLOSINGS]) for (const part of contentWords(w)) world.add(part);
  const fillers = LONG_FILLERS.filter((s) => !contentWords(s).some((w) => world.has(w)));
  if (fillers.length < 12) throw new Error("addLong: the filler sentences share words with the world");
  const firstNames = [...FIRST_NAMES];
  // Pairs of different topics, an object of one and a place of the other ("the kiln down at the harbour"): each word is common in
  // the life, the pair is in no other row, so a question has to be answered by the one sentence, not by a rare name.
  const pairs = rng.shuffle(topics.flatMap((a) => topics.filter((b) => b.id !== a.id).map((b) => [a, b] as const)));
  const asked: LifeQuery[] = [];
  for (let i = 0; i < Math.min(spec.rows, pairs.length); i++) {
    const [a, b] = pairs[i];
    const first = rng.pick(firstNames);
    const mood = rng.pick(MOODS);
    const frame = rng.int(2);
    const answer = frame === 0
      ? `${first} carried the ${a.obj.mem} all the way down to the ${b.setting.mem} without saying why, and the ${mood} weather made the whole trip feel strange.`
      : `On the ${mood} afternoon ${first} left the ${a.obj.mem} by the ${b.setting.mem} and walked home alone, and nobody ever explained it to me.`;
    const question = frame === 0
      ? `Do you remember when ${first} carried the ${a.obj.mem} all the way down to the ${b.setting.mem} on that ${mood} day`
      : `Do you remember the ${mood} afternoon ${first} left the ${a.obj.mem} by the ${b.setting.mem} and walked home alone`;
    // Between 800 and 1,500 characters, the answering sentence somewhere in the middle: never the first or the last.
    const target = rng.between(800, 1500);
    const body: string[] = [];
    const pool = rng.shuffle(fillers);
    let length = answer.length;
    for (let j = 0; length < target && j < pool.length; j++) { body.push(pool[j]); length += pool[j].length + 1; }
    const at = body.length >= 3 ? rng.between(1, body.length - 1) : body.length;
    body.splice(at, 0, answer);
    const dayIndex = rng.int(life.days);
    const m = addMemory(plan, {
      kind: "journal", role: "long", topic: "", names: [], tags: ["journal"],
      content: `${dayText(dayIndex)}: ${body.join(" ")}`, dayIndex, daysAgo: life.days - dayIndex, weight: "medium",
    });
    asked.push({ id: "", kind: "long_fact", text: question, relevant: [m.key], wrong: [], partners: [] });
  }
  for (const q of asked) {
    q.id = `q${String(life.queries.length + 1).padStart(3, "0")}`;
    life.queries.push(q);
  }
}

// ---------------------------------------------------------------------------
// The everyday-words experiment: traps and answers
// ---------------------------------------------------------------------------

function addEveryday(life: Life, plan: Plan, topics: readonly Topic[], rng: Rng): void {
  const spec = EVERYDAY_SIZES[life.size];
  const projects = life.entities.filter((e) => e.type === "project").map((e) => e.name);
  const people = life.entities.filter((e) => e.type === "person").map((e) => e.name);
  // A word is used only if no memory holds it yet: the traps and answers are then the only places it is.
  const present = new Set(life.memories.flatMap((m) => contentWords(m.content)));
  const pool = EVERYDAY_WORDS.filter((w) => !present.has(w));
  if (!pool.length) return;
  const asked: LifeQuery[] = [];
  const ask = (kind: QueryKind, text: string, relevant: string[]): void => {
    asked.push({ id: "", kind, text, relevant, wrong: [], partners: [] });
  };
  for (let i = 0; i < spec.traps; i++) {
    const t = topics[i % topics.length];
    const w = pool[i % pool.length];
    const person = rng.pick(people);
    const dayIndex = rng.int(life.days);
    addMemory(plan, {
      kind: "observation", role: "everyday-trap", entity: rng.pick(projects), topic: "", names: [],
      content: rng.pick([
        `${person} logged the ${t.obj.mem} at the ${t.setting.mem}: ${w} came up in the notes and the entry was closed.`,
        `Reported after the visit to the ${t.setting.mem}: the ${t.obj.mem} was checked by ${person}, ${w} was recorded, no action taken.`,
      ]),
      dayIndex, daysAgo: life.days - dayIndex, weight: "light",
    });
    ask("everyday_trap", `${capital(w)}, I was thinking about the ${t.obj.mem} at the ${t.setting.mem} and wondering what comes next`, []);
  }
  // Answers: a made-up name that one live fact holds, said among everyday words.
  const facts = rng.shuffle(life.memories.filter((m) => m.role === "primary" && !m.supersededBy && !m.expired && m.names.length));
  for (let i = 0; i < Math.min(spec.answers, facts.length); i++) {
    const m = facts[i];
    const t = topics.find((x) => x.id === m.topic)!;
    const w = pool[(i + 3) % pool.length];
    const keys = life.memories.filter((x) => !x.supersededBy && !x.expired && x.names.includes(m.names[0])).map((x) => x.key);
    ask("everyday_answer", `${capital(w)}, I need your help with the ${t.obj.mem} named ${capital(m.names[0])}, it is different now`, keys);
  }
  for (const q of asked) {
    q.id = `q${String(life.queries.length + 1).padStart(3, "0")}`;
    life.queries.push(q);
  }
}

// ---------------------------------------------------------------------------
// The cast experiment: generic rows and routine journals
// ---------------------------------------------------------------------------

const ROUTINE_OPENINGS = [
  "Morning grounding: slept fine, drank water, looked at the list, set the day.",
  "Morning grounding: checked the notes from yesterday, nothing urgent, started slowly.",
  "Evening check-in: reviewed what was done, put things away, quiet day.",
  "Morning grounding: breathed, stretched, read the plan for the day and kept it small.",
];
const ROUTINE_CLOSINGS = [
  "Nothing else to note.", "Will review again tomorrow.", "All as it was.", "Ready to start.",
];

/**
 * Rows written to be near everything. A generic row is a list, a policy note or a routine check-in: it names things from many
 * topics (by the words a memory uses and the words a question uses), and the same plain words of review and upkeep, so it is
 * a little like any message and a lot like none. A routine journal is a morning grounding: most hold nothing, and a few hold a
 * lived moment (a person, a made-up name, a place) written nowhere else, with a question for each. All of them are added
 * after the questions are made; a generic row that would hold a question's exact phrase is not used.
 */
function addGenerics(life: Life, plan: Plan, topics: readonly Topic[], names: NameBook, rng: Rng): void {
  const spec = GENERIC_SIZES[life.size];
  const projects = life.entities.filter((e) => e.type === "project").map((e) => e.name);
  const people = life.entities.filter((e) => e.type === "person").map((e) => e.name);
  const norm = (s: string): string => words(s).join(" ").toLowerCase();
  const phrases = life.queries.filter((q) => q.kind === "exact_phrase").map((q) => norm(q.text));
  const safe = (content: string): boolean => !phrases.some((p) => norm(content).includes(p));
  const some = <T,>(items: readonly T[], n: number): T[] => rng.sample(items, Math.min(n, items.length));
  const objs = (n: number): string[] => some(topics, n).map((t) => (rng.chance(0.5) ? t.obj.mem : t.obj.q));
  const places = (n: number): string[] => some(topics, n).map((t) => (rng.chance(0.5) ? t.setting.mem : t.setting.q));
  const acts = (n: number): string[] => some(ACTIONS, n).map((a) => (rng.chance(0.5) ? a.mem : a.q));
  const frames: Array<() => string> = [
    () => `Checklist: ${objs(8).join(", ")}, ${places(5).join(", ")}. Review each, confirm, update the notes and follow up on anything open.`,
    () => `Standing policy note: items such as ${objs(3).join(", ")} and ${objs(2).join(", ")} are kept under the usual rules; review before changing anything and note what was done.`,
    () => `Daily check-in: reviewed the list (${objs(3).join(", ")}, ${places(2).join(", ")}), ${acts(3).join(", ")}; nothing urgent, will review again tomorrow.`,
    () => `Weekly review: ${acts(3).join(", ")} ${objs(2).join(" and ")} at the ${places(2).join(" and ")}; update the list and confirm the rules still hold.`,
    () => `Inventory list: ${objs(10).join(", ")}, ${places(4).join(", ")}. Confirm, review, update.`,
  ];
  let guard = 0;
  for (let made = 0; made < spec.generic && guard++ < spec.generic * 20;) {
    const content = frames[rng.int(frames.length)]();
    if (!safe(content)) continue;
    const dayIndex = rng.int(life.days);
    addMemory(plan, {
      kind: "observation", role: "generic", entity: rng.pick(projects), topic: "", names: [], content,
      dayIndex, daysAgo: life.days - dayIndex, weight: "light",
    });
    made++;
  }

  // Routine journals, one a day at most, some with a lived moment.
  const routineDays = rng.shuffle(Array.from({ length: life.days }, (_, i) => i));
  const livedIndexes = new Set(rng.sample(Array.from({ length: spec.routine + spec.lived }, (_, i) => i), spec.lived));
  const asked: LifeQuery[] = [];
  for (let i = 0; i < spec.routine + spec.lived; i++) {
    const dayIndex = routineDays[i % routineDays.length];
    const opening = rng.pick(ROUTINE_OPENINGS);
    const closing = rng.pick(ROUTINE_CLOSINGS);
    if (!livedIndexes.has(i)) {
      addMemory(plan, {
        kind: "journal", role: "routine", topic: "", names: [], tags: ["routine", "grounding"],
        content: `${dayText(dayIndex)}: ${opening} ${closing}`, dayIndex, daysAgo: life.days - dayIndex, weight: "light",
      });
      continue;
    }
    const t = rng.pick(topics);
    const person = rng.pick(people);
    const name = names.rare();
    const place = rng.pick(["by the water", "after the rain", "on the walk home", "near the station"]);
    const moment = rng.pick([
      `${person} and I found the ${t.obj.mem} named ${name} ${place} and it went better than expected.`,
      `Spent the afternoon ${place} with ${person}; the ${t.obj.mem} named ${name} finally worked.`,
    ]);
    const m = addMemory(plan, {
      kind: "journal", role: "routine-lived", topic: t.id, names: [name], tags: ["routine", "grounding"],
      content: `${dayText(dayIndex)}: ${opening} ${moment} ${closing}`, dayIndex, daysAgo: life.days - dayIndex, weight: "light",
    });
    asked.push({
      // A person recounting the moment: most of its words, as a message about it would carry them.
      id: "", kind: "lived_routine", text: `Thinking back to when ${moment.charAt(0).toLowerCase()}${moment.slice(1)}`,
      relevant: [m.key], wrong: [], partners: [],
    });
  }
  for (const q of asked) {
    q.id = `q${String(life.queries.length + 1).padStart(3, "0")}`;
    life.queries.push(q);
  }
  life.usedWords = [...names.used];
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

/** The memories search may show for an ordinary question: not superseded, not past their time. */
export const isLive = (m: LifeMemory): boolean => !m.supersededBy && !m.expired;

const words = (text: string): string[] => text.replace(/[^\p{L}\p{N}'’\s-]/gu, " ").split(/\s+/).filter(Boolean);

function makeQueries(life: Life, topics: readonly Topic[], twinned: Map<string, LifeMemory>, rng: Rng): LifeQuery[] {
  const byKey = new Map(life.memories.map((m) => [m.key, m]));
  const out: LifeQuery[] = [];
  const partnersOf = (key: string): string[] => life.links
    .filter((l) => l.from === key || l.to === key)
    .map((l) => (l.from === key ? l.to : l.from))
    .filter((k) => isLive(byKey.get(k)!));
  const add = (kind: QueryKind, text: string, relevant: string[], wrong: string[], params?: LifeQuery["params"]): void => {
    const partners = [...new Set(relevant.flatMap(partnersOf))].filter((k) => !relevant.includes(k));
    out.push({ id: `q${String(out.length + 1).padStart(3, "0")}`, kind, text, relevant, wrong, partners, ...(params ? { params } : {}) });
  };
  const topicOf = (id: string): Topic => topics.find((t) => t.id === id)!;
  const live = life.memories.filter(isLive);
  const norm = (s: string): string => words(s).join(" ").toLowerCase();
  const corpus = life.memories.map((m) => norm(m.content));
  const spec = life.spec.queries;

  // exact_phrase: five or six words lifted from one memory, found in no other, holding no made-up name.
  const exactPool = rng.shuffle(live.filter((m) => m.role !== "temporal-new"));
  for (const m of exactPool) {
    if (out.filter((q) => q.kind === "exact_phrase").length >= spec.exact_phrase) break;
    const w = words(m.content);
    const len = rng.between(5, 6);
    const starts = rng.shuffle(Array.from({ length: Math.max(0, w.length - len + 1) }, (_, i) => i));
    for (const s of starts) {
      const window = w.slice(s, s + len);
      const phrase = window.join(" ");
      if (window.some((x) => m.names.some((n) => n.toLowerCase() === x.toLowerCase()))) continue;
      if (/d/.test(phrase)) continue; // dates and amounts are not what a remembered fragment is made of
      if (corpus.filter((c) => c.includes(norm(phrase))).length !== 1) continue;
      add("exact_phrase", phrase, [m.key], []);
      break;
    }
  }

  // rare_name, bare and in a sentence: a made-up word that names a fact still in force.
  const named = rng.shuffle(live.filter((m) => m.kind === "observation" && m.names.length && (m.role === "primary" || m.role === "twin" || m.role === "filler")));
  const seenNames = new Set<string>();
  const nameTargets: Array<{ name: string; keys: string[] }> = [];
  for (const m of named) {
    const name = m.names[0];
    if (seenNames.has(name)) continue;
    seenNames.add(name);
    nameTargets.push({ name, keys: live.filter((x) => x.names.includes(name)).map((x) => x.key) });
  }
  nameTargets.slice(0, spec.rare_name).forEach((n) => add("rare_name", capital(n.name), n.keys, []));
  const sentences = [
    (n: string) => `What do I know about ${capital(n)}?`,
    (n: string) => `Remind me what happened with ${capital(n)}`,
    (n: string) => `${capital(n)} came up again today and I could not place it`,
  ];
  nameTargets.slice(spec.rare_name, spec.rare_name + spec.rare_name_in_sentence).forEach((n, i) => add("rare_name_in_sentence", sentences[i % sentences.length](n.name), n.keys, []));
  // Not enough distinct names for both lists: the sentence form reuses the first ones.
  for (let i = 0; out.filter((q) => q.kind === "rare_name_in_sentence").length < Math.min(spec.rare_name_in_sentence, nameTargets.length); i++) {
    const n = nameTargets[i];
    add("rare_name_in_sentence", sentences[i % sentences.length](n.name), n.keys, []);
  }

  // paraphrase: the same thing in other words, for facts with no twin.
  const primaries = rng.shuffle(live.filter((m) => m.role === "primary" && !twinned.has(m.key)));
  for (const m of primaries) {
    if (out.filter((q) => q.kind === "paraphrase").length >= spec.paraphrase) break;
    const t = topicOf(m.topic);
    const action: Action = ACTIONS.find((a) => `${t.id}:${a.id}` === m.concept)!;
    const text = `When did I ${action.q} the ${t.obj.q} by the ${t.setting.q}?`;
    const mine = new Set(contentWords(m.content));
    const shared = contentWords(text).filter((w) => mine.has(w));
    if (shared.length) {
      life.dropped.push(`paraphrase for ${m.key} shares ${shared.join(", ")}`);
      continue;
    }
    add("paraphrase", text, live.filter((x) => x.concept === m.concept).map((x) => x.key), []);
  }

  // temporal: where is it now, and (asking for the expired too) where was it before.
  const olds = rng.shuffle(life.memories.filter((m) => m.role === "temporal-old"));
  for (const old of olds) {
    if (out.filter((q) => q.kind === "temporal").length + 2 > spec.temporal) break;
    const t = topicOf(old.topic);
    const fresh = byKey.get(old.supersededBy!)!;
    const stale = life.memories.find((m) => m.role === "temporal-journal" && m.names[0] === old.names[0])!;
    add("temporal", `Where is the ${t.obj.mem} named ${capital(old.names[0])} now?`, [fresh.key], [old.key, stale.key]);
    add("temporal", `Where was the ${t.obj.mem} named ${capital(old.names[0])} before it moved?`, [old.key, stale.key], [fresh.key], { include_expired: true });
  }

  // distractor: the original's person and act; a twin differs only in the person.
  const twinnedPrimaries = rng.shuffle([...twinned.keys()].map((k) => byKey.get(k)!));
  for (const m of twinnedPrimaries) {
    if (out.filter((q) => q.kind === "distractor").length >= spec.distractor) break;
    const t = topicOf(m.topic);
    const action = ACTIONS.find((a) => `${t.id}:${a.id}` === m.concept)!;
    add("distractor", `${m.entity} ${action.mem} the ${t.obj.mem} at the ${t.setting.mem}`, [m.key], [twinned.get(m.key)!.key]);
  }

  // empty: words no memory holds.
  const present = new Set(life.memories.flatMap((m) => contentWords(m.content)));
  for (let i = 0; i < spec.empty; i++) {
    const picks = rng.sample(OFF_TOPIC.filter((w) => !present.has(w)), 4);
    if (picks.length < 4) break;
    add("empty", `${picks[0]} ${picks[1]} regarding the ${picks[2]} ${picks[3]}`, [], []);
  }

  return out;
}

// ---------------------------------------------------------------------------
// Growth, for the drift test
// ---------------------------------------------------------------------------

/**
 * More life after the end of this one: one session's worth of new chatter in the same topics, the same people and
 * the same objects, with made-up names of their own. It contains no primary fact, no twin and no supersession, so
 * it can never change what an early question's answer is; it can only crowd it.
 *
 * `used` is the set of words already taken: start it as `new Set(life.usedWords)` and hand the same set to every
 * session, so no rare name repeats. Keys continue after the life's: session s starts at
 * life.memories.length + s * perSession.
 */
export function generateGrowth(life: Life, session: number, perSession: number, used: Set<string>): LifeMemory[] {
  const rng = new Rng(`growth:${life.seed}:${life.size}:${session}`);
  const names = new NameBook(rng.fork("names"), used);
  const topics = TOPICS.slice(0, life.spec.topics);
  const people = life.entities.filter((e) => e.type === "person").map((e) => e.name);
  const plan: Plan = { rng, names, spec: life.spec, days: life.days, memories: [], links: [], nextKey: life.memories.length + session * perSession };
  for (let i = 0; i < perSession; i++) {
    const t = rng.pick(topics);
    const person = rng.pick(people);
    const name = names.rare();
    const mood = rng.pick(MOODS);
    const content = rng.pick([
      `${person} mentioned that the ${t.setting.mem} felt ${mood} again, and the ${t.obj.mem} named ${name} still needs attention.`,
      `The ${t.setting.mem} was ${mood} today and I kept wondering about the ${t.obj.mem} named ${name}.`,
      `Thought about the ${t.obj.mem} named ${name} on the walk home; ${person} might help with it on ${rng.pick(WEEKDAYS)}.`,
    ]);
    addMemory(plan, {
      kind: "observation", role: "growth", entity: person, topic: t.id, names: [name], content,
      dayIndex: life.days + session, daysAgo: 0,
    });
  }
  return plan.memories;
}
