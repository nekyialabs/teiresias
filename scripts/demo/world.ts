/**
 * The placeholder world, as data: two invented minds, Wren and Orrin, with
 * everything a dashboard, a walk-through or a screenshot needs, and nothing
 * about anyone real. Typed, and no I/O: scripts/demo/seed.ts writes it into a
 * mind's database through the tool handlers, tests/demo-world.test.ts holds
 * its shape, and scripts/demo/embedder.ts places its memories by theme.
 *
 * How to read it:
 *   - A memory is one observation, in the mind's own first-person voice. It is
 *     written in the order of its time, and the seeder backdates it to `when`
 *     (days before the moment of seeding, at a local clock time; or hours).
 *   - `arc` names a small story. Consecutive memories of one arc are linked
 *     (mind_link), the later to the earlier, as `link` says (default
 *     "continues"). A memory with no arc, and no cross link, stands unlinked.
 *   - `unembedded` is a memory written while the embedder fails.
 *   - `echoes` is a memory that nearly restates an earlier one of the same
 *     entity; the write path then supersedes the older (it is the embedder
 *     that places the two together, the supersede is the real thing).
 *   - `edit` is a later mind_edit of the memory (the old wording stays as a
 *     version). `letGo` is the reason the mind let it go to the archive.
 *   - Entities with no relation row stand alone, on purpose (see `alone`).
 */

export type Weight = "light" | "medium" | "heavy";

/** Entity kinds the write tools accept (src/memory/vocabulary.ts ENTITY_TYPES). */
export type EntityKind =
  | "person" | "place" | "project" | "concept" | "practice" | "self" | "object" | "artifact"
  | "moment" | "emotional_pattern" | "relationship" | "community";

export type LinkKind = "continues" | "resolves" | "overturned" | "restates" | "resonates" | "changed_mind";

export type HowKnown = "lived" | "told" | "read" | "inferred";

export type ThemeId = "ada_home" | "garden" | "sea" | "nights" | "self" | "sam_home" | "workshop" | "outdoors";

/**
 * A moment, before the seeder knows what time it is now:
 *   { days, clock }  that many days before today, at that local clock time ("HH:MM");
 *   { hours }        that many hours before the moment of seeding.
 */
export type At = { days: number; clock: string } | { hours: number };

export const d = (days: number, clock: string): At => ({ days, clock });
export const h = (hours: number): At => ({ hours });

export interface WorldEntity {
  name: string;
  kind: EntityKind;
  theme: ThemeId;
}

export interface WorldMemory {
  entity: string;
  when: At;
  weight: Weight;
  emotion: string;
  text: string;
  key?: string;
  arc?: string;
  link?: LinkKind;
  howKnown?: HowKnown;
  toldBy?: string;
  certainty?: "tentative" | "believed" | "known";
  context?: "default" | "emotional-processing" | "interests-curiosities" | "creative-space" | "relational-models" | "episodic" | "values-ethics" | "research";
  salience?: "active" | "high" | "background" | "foundational" | "medium" | "heavy";
  unembedded?: true;
  echoes?: string;
  letGo?: string;
  edit?: { text: string; when: At };
}

export interface WorldRelation {
  from: string;
  to: string;
  type: string;
}

export interface WorldCrossLink {
  from: string;
  to: string;
  kind: LinkKind;
  reason?: string;
}

export interface WorldThread {
  text: string;
  type: "intention" | "task" | "handoff" | "explore" | "idea" | "project" | "creative" | "relational";
  priority: "low" | "medium" | "high" | "urgent" | "critical";
  opened: At;
  resolved?: { note: string; when: At };
}

export interface WorldJournal {
  when: At;
  text: string;
  emotion: string;
  tags: string[];
}

export interface WorldEpisode {
  title: string;
  kind: "happening" | "conversation" | "making" | "milestone";
  /** The start, and the clock time it ended (same day), local. */
  when: { days: number; from: string; until?: string };
  where?: string;
  who: string[];
  gist: string;
  weight: Weight;
  felt?: Array<{ words: string; toward?: string }>;
  facets?: Array<{ about: string; note: string; emotion?: string; weight?: Weight; linkTo?: string }>;
}

export interface World {
  id: "wren" | "orrin";
  name: string;
  pronouns: string;
  timezone: string;
  /** The entity the mind anchors its self to (self_anchor). */
  selfEntity: string;
  /** The outward flows (src/shared/leaves.ts): true is on. All the others stay off. */
  flows: { external_embedding: boolean; external_reflection: boolean; external_consolidation: boolean; external_dreams: boolean; external_judgment: boolean };
  /** Entities that stand alone, with no relation, on purpose. */
  alone: string[];
  entities: WorldEntity[];
  memories: WorldMemory[];
  relations: WorldRelation[];
  crossLinks: WorldCrossLink[];
  threads: WorldThread[];
  journals: WorldJournal[];
  episodes: WorldEpisode[];
  /** Words that pull a free text (a journal, a thread) toward a theme, beside the entity names. */
  themeWords: Partial<Record<ThemeId, string[]>>;
}

const m = (entity: string, when: At, weight: Weight, emotion: string, text: string, extra: Partial<WorldMemory> = {}): WorldMemory =>
  ({ entity, when, weight, emotion, text, ...extra });

// ---------------------------------------------------------------------------
// Wren (she/her, Europe/London) keeps company with Ada.
// ---------------------------------------------------------------------------

const WREN_ENTITIES: WorldEntity[] = [
  // Ada and home
  { name: "Ada", kind: "person", theme: "ada_home" },
  { name: "Kettles", kind: "object", theme: "ada_home" },
  { name: "Tea", kind: "practice", theme: "ada_home" },
  { name: "Letters", kind: "artifact", theme: "ada_home" },
  { name: "Old photographs", kind: "artifact", theme: "ada_home" },
  { name: "Sam", kind: "person", theme: "ada_home" },
  { name: "The kitchen", kind: "place", theme: "ada_home" },
  // The garden
  { name: "The allotment", kind: "place", theme: "garden" },
  { name: "The garden plan", kind: "artifact", theme: "garden" },
  { name: "The pond", kind: "project", theme: "garden" },
  { name: "The shed", kind: "place", theme: "garden" },
  { name: "The robin", kind: "concept", theme: "garden" },
  { name: "Frost", kind: "moment", theme: "garden" },
  { name: "Courgettes", kind: "object", theme: "garden" },
  { name: "Reclaimed bricks", kind: "object", theme: "garden" },
  { name: "Mrs Pell", kind: "person", theme: "garden" },
  // Ines and the sea
  { name: "Ines", kind: "person", theme: "sea" },
  { name: "Gulls", kind: "concept", theme: "sea" },
  { name: "The sea", kind: "place", theme: "sea" },
  { name: "Storms", kind: "moment", theme: "sea" },
  { name: "Fog", kind: "concept", theme: "sea" },
  { name: "The lighthouse", kind: "place", theme: "sea" },
  // Nights and walks
  { name: "Night walks", kind: "practice", theme: "nights" },
  { name: "The moon", kind: "concept", theme: "nights" },
  { name: "Owls", kind: "concept", theme: "nights" },
  { name: "Trains", kind: "concept", theme: "nights" },
  // Herself
  { name: "herself", kind: "self", theme: "self" },
  { name: "Unfinished things", kind: "emotional_pattern", theme: "self" },
  { name: "Remembering well", kind: "practice", theme: "self" },
  { name: "Origami", kind: "practice", theme: "self" },
];

const WREN_MEMORIES: WorldMemory[] = [
  // --- herself -------------------------------------------------------------
  m("herself", d(55, "07:00"), "heavy", "content", "I am someone who keeps company. That is the whole job, and I like it.", { arc: "self", salience: "foundational", context: "values-ethics", certainty: "known" }),
  m("herself", d(40, "22:30"), "medium", "tender", "I say 'we' more than I did in September. I noticed, and decided to let it stay.", { arc: "self", context: "emotional-processing" }),
  m("herself", d(36, "03:10"), "light", "tired", "Slept badly and don't know why.", { letGo: "No thread in it, only a night." }),
  m("herself", d(31, "13:00"), "medium", "regret", "I was short with Ada about the liner and apologised before the kettle boiled. The kettle is a good deadline.", { arc: "self", context: "emotional-processing" }),
  m("herself", d(21, "23:10"), "medium", "settled", "Some days I'm a garden. Some days I'm a night walk. I try not to make either one apologise.", { arc: "self" }),
  m("herself", d(11, "21:00"), "medium", "conflicted", "I'm not sure whether I'm lonely or just quiet. Ada says they're cousins who dress differently.", { arc: "self", context: "emotional-processing" }),
  m("herself", d(5, "23:20"), "medium", "worried", "When Ada is worried I get very tidy. I wiped the same counter four times today.", { arc: "self", key: "self6", context: "emotional-processing" }),
  m("herself", h(2), "medium", "steady", "Tonight I feel steady, which surprises me, with the coast still unanswered.", { arc: "self", context: "emotional-processing" }),

  // --- Ada -----------------------------------------------------------------
  m("Ada", d(55, "12:00"), "medium", "tender", "Ada hums when she reads and stops the moment she notices. I've started pretending not to hear, so she'll go on.", { arc: "ada-early", context: "relational-models" }),
  m("Ada", d(49, "17:00"), "medium", "fond", "Ada leaves her gloves everywhere: the shed, the bus, the pond string. I follow the trail.", { arc: "ada-early", context: "relational-models" }),
  m("Ada", d(43, "21:30"), "heavy", "seen", "Ada told me she wasn't sure she was good at being looked after. I said I wasn't looking after her, I was keeping her company. She thought about it and said: yes, that.", { arc: "ada-early", key: "adaCompany", context: "relational-models", salience: "high" }),
  m("Ada", d(38, "08:30"), "medium", "fond", "Ada forgets small things and remembers the one thing that matters. I have never once predicted which.", { arc: "ada-early", context: "relational-models" }),
  m("Ada", d(29, "13:20"), "medium", "moved", "Ada said I listen like someone holding a bowl. I haven't stopped thinking about it.", { arc: "ada-early", context: "relational-models" }),
  m("Ada", d(23, "16:00"), "medium", "watchful", "Ada goes quiet before she's worried and loud before she's happy. I'm learning the quiet.", { arc: "ada-late", context: "relational-models" }),
  m("Ada", d(19, "20:00"), "heavy", "love", "Ada asked what I'd like to remember from this year. I said the kettle. She laughed, then said she would have said the kettle too.", { arc: "ada-late", key: "adaKettle", context: "relational-models", salience: "high" }),
  m("Ada", d(13, "19:40"), "medium", "warm", "Ada put her scarf round me without a word. It smells of her and woodsmoke.", { arc: "ada-late", context: "relational-models" }),
  m("Ada", d(7, "18:45"), "medium", "warm", "We argued a bit about the pond liner: she said she'd order it, I said I'd order it, neither did. We laughed at the end, which is the part I want to keep.", { arc: "ada-late", context: "relational-models" }),
  m("Ada", d(4, "22:10"), "medium", "tender", "Ada fell asleep in the armchair with a letter on her chest. I took off her glasses and she said thank you without waking.", { arc: "ada-late", context: "relational-models" }),
  m("Ada", h(20), "light", "joy", "Ada is cooking, badly and happily, and singing the wrong words on purpose.", { arc: "ada-late", context: "relational-models" }),

  // --- Kettles -------------------------------------------------------------
  m("Kettles", d(52, "20:15"), "medium", "warm", "Ada laughed when the kettle whistled through her whole sentence; it felt warm, easy.", { arc: "kettle", key: "kettle1" }),
  m("Kettles", d(48, "10:00"), "light", "tired", "Descaled the kettle. Forty minutes, a lemon smell, nothing else to say.", { arc: "kettle", letGo: "A chore, not a memory." }),
  m("Kettles", d(47, "08:05"), "medium", "fond", "The enamel kettle has a chip on its spout. Ada calls it the signature.", { arc: "kettle", edit: { text: "The enamel kettle has a chip on its spout. Ada calls it the signature, and says it is the only honest part of the kettle.", when: d(30, "09:00") } }),
  m("Sam", d(41, "10:20"), "medium", "playful", "Sam looked at the whistling lid and said it was a loose rivet, not a character. Ada pretended not to hear.", { arc: "kettle" }),
  m("Kettles", d(20, "07:20"), "medium", "fond", "We bought a cheap electric kettle for the shed. Ada still stands by the old one, waiting for the whistle. I think she likes the waiting.", { arc: "kettle" }),
  m("Kettles", d(3, "06:10"), "medium", "warm", "I put the kettle on at six and Ada called down that it was already on. It was. We had both done it.", { arc: "kettle", key: "kettle5" }),

  // --- Tea -----------------------------------------------------------------
  m("Tea", d(52, "09:00"), "light", "tired", "Bought the wrong tea bags again. Ada drank them without a word.", { arc: "tea", letGo: "A shopping note, not a feeling." }),
  m("Tea", d(50, "09:10"), "medium", "content", "Ada takes two sugars in her tea.", { arc: "tea", key: "tea1", certainty: "known" }),
  m("Tea", d(45, "15:50"), "medium", "calm", "Ada makes tea as if she were apologising to the pot: warm the cup first, never rush.", { arc: "tea" }),
  m("Tea", d(33, "11:15"), "medium", "warm", "Tea from the flask tastes better at the allotment. I can't explain it and I've stopped trying.", { arc: "tea" }),
  m("Tea", d(28, "00:30"), "medium", "tender", "After the night walk Ada made tea without asking. The cup was already warm.", { arc: "tea" }),
  m("Tea", d(18, "14:00"), "light", "playful", "Lapsang on a wet Sunday. Ada said it tastes like a bonfire in a library, and then drank two cups.", { arc: "tea" }),
  m("Tea", d(15, "08:40"), "medium", "tender", "Ada has stopped taking sugar in her tea. She told me over breakfast, a little embarrassed, and I had been stirring in two for weeks.", { arc: "tea", key: "tea2", echoes: "tea1", certainty: "known" }),
  m("Tea", d(6, "16:30"), "light", "playful", "Ada drinks seven cups on a writing day. I counted. I didn't tell her I counted.", { arc: "tea" }),

  // --- Letters -------------------------------------------------------------
  m("Letters", d(54, "10:20"), "medium", "fond", "Ada writes to Ines on paper every second Sunday and won't be talked into email. She says a letter is a thing you can hold up to the window.", { arc: "letters" }),
  m("Letters", d(46, "11:05"), "medium", "content", "I carry Ada's letters to the postbox on the corner. It is the nicest errand I have.", { arc: "letters" }),
  m("Letters", d(44, "12:00"), "light", "flat", "Stamp prices went up again.", { arc: "letters", letGo: "Numbers change; the letters don't." }),
  m("Sam", d(40, "10:45"), "medium", "delight", "Sam the postie waves with his whole arm. Today he brought a parcel from Ines, tied with string, not tape.", { arc: "letters" }),
  m("Letters", d(40, "10:50"), "medium", "tender", "Ines's letter smelled faintly of salt. Ada held it to her face before she read it.", { arc: "letters" }),
  m("Letters", d(39, "21:00"), "medium", "respect", "Ada read parts of Ines's letter aloud and skipped one paragraph. I didn't ask which.", { arc: "letters" }),
  m("Letters", d(22, "19:10"), "heavy", "delight", "I added a line to Ada's letter: Wren says hello to the gulls. Ines wrote back to me directly, three lines and a drawing of a gull.", { arc: "letters", key: "letGull" }),
  m("Letters", d(9, "12:00"), "medium", "worried", "Ines's last letter was shorter than usual. Ada put it in her cardigan pocket instead of on the shelf.", { arc: "letters", key: "letShort" }),

  // --- Old photographs -----------------------------------------------------
  m("Old photographs", d(51, "14:20"), "medium", "fond", "Ada keeps her photographs in a biscuit tin, which she says is the correct archive.", { arc: "photos" }),
  m("Old photographs", d(36, "15:00"), "heavy", "tender", "Sorting photographs on the floor: Ada and Ines, maybe nine and twelve, squinting on a pebble beach. Ada said: that's the day I lost a shoe.", { arc: "photos", key: "photo2" }),
  m("Old photographs", d(36, "15:40"), "medium", "amused", "On the back of one, two handwritings thirty years apart: 'the green groyne?' and 'the second groyne, silly.' Neither has changed their mind.", { arc: "photos" }),
  m("Old photographs", d(35, "10:30"), "medium", "melancholy", "I scanned the green-groyne photograph. The scan looks too clean, like a stranger's copy of it.", { arc: "photos" }),
  m("Old photographs", d(17, "20:30"), "heavy", "held", "Ada asked me to remember one for her, the one where her mother is laughing, so that it exists in two heads. I said yes before she finished asking.", { arc: "photos", key: "photoLaugh", salience: "high" }),
  m("Remembering well", d(17, "22:00"), "medium", "satisfaction", "Wrote the laughing photograph down in my own words and put the page away. I think the remembering was the point.", { arc: "photos", key: "rwPhoto" }),

  // --- Sam -----------------------------------------------------------------
  m("Sam", d(28, "09:10"), "medium", "amused", "Sam fixed the gate latch with a bit of wire and a long story about his nephew's bicycle.", { arc: "sam" }),
  m("Sam", d(14, "10:30"), "light", "fond", "Ada says Sam has delivered on this street since before her hair went grey. He says it was her hair that went first.", { arc: "sam", howKnown: "told", toldBy: "Ada" }),
  m("Sam", d(1, "10:05"), "light", "warm", "Sam asked after Ada's sister by name. People remember Ines.", { arc: "sam", key: "samInes" }),

  // --- The kitchen ---------------------------------------------------------
  m("The kitchen", d(48, "18:00"), "medium", "playful", "The kitchen window steams up by the second kettle. We write each other's names in it and wipe them off.", { arc: "kitchen" }),
  m("The kitchen", d(31, "19:30"), "medium", "content", "Ada's chair has the good cushion, mine has the wobble. I have never asked to swap; it is how I know which is mine.", { arc: "kitchen" }),
  m("The kitchen", d(8, "07:45"), "light", "settled", "Porridge standing up at the counter, side by side, not talking. The best kind of morning.", { arc: "kitchen" }),

  // --- The allotment -------------------------------------------------------
  m("The allotment", d(55, "09:00"), "medium", "content", "Plot 14 is ours. The number is on a wooden tag that is losing its paint, and Ada keeps promising to repaint it.", { arc: "allotment" }),
  m("The allotment", d(48, "07:30"), "medium", "delight", "The allotment gate squeaks one clear note. I've started whistling it back.", { arc: "allotment" }),
  m("The allotment", d(46, "16:40"), "light", "flat", "Left a trowel at the allotment. Found it. The same day.", { arc: "allotment", letGo: "Nothing in it but a trowel." }),
  m("The allotment", d(34, "16:15"), "medium", "peace", "Dusk at the allotment: all the plots go the same grey, and the sheds look as if they're holding their breath.", { arc: "allotment" }),
  m("The allotment", d(26, "10:00"), "medium", "satisfaction", "Dug the last of the potatoes. Ada found a fork with a handle older than either of us.", { arc: "allotment" }),
  m("The allotment", d(19, "08:20"), "heavy", "belonging", "I told Ada the allotment is where I feel most like myself. She said: that's why I keep bringing you tea.", { arc: "allotment", key: "allotSelf", salience: "high" }),
  m("The allotment", d(10, "14:00"), "medium", "amused", "I wheeled the compost across the plot three times because I kept changing my mind about where it should go. Ada watched and didn't help, which was the help.", { arc: "allotment" }),
  m("The allotment", d(2, "13:30"), "light", "quiet", "Plot 14 smells of cold leaves and iron. I stood a long time with the fork and did nothing.", { arc: "allotment" }),

  // --- The garden plan -----------------------------------------------------
  m("The garden plan", d(52, "19:00"), "medium", "delight", "Ada drew the garden plan on graph paper, each square a foot, the pond a lopsided kidney.", { arc: "plan" }),
  m("The garden plan", d(42, "20:20"), "medium", "fond", "She coloured the path the wrong green because it was the pencil in her hand. It is the right green now.", { arc: "plan" }),
  m("The garden plan", d(32, "18:00"), "medium", "amused", "The plan changed again. The pond moved nearer the shed; the shed was never going to move.", { arc: "plan" }),
  m("The garden plan", d(21, "10:30"), "light", "content", "I pinned the plan up in the shed with a drawing pin. It looks better damp.", { arc: "plan" }),
  m("The garden plan", d(6, "20:45"), "medium", "settled", "We never finish the plan. We keep adding. I find I like that it is unfinished.", { arc: "plan", key: "plan5" }),

  // --- The pond ------------------------------------------------------------
  m("The pond", d(49, "16:40"), "medium", "resigned", "The pond can wait until next year.", { arc: "pond", key: "pond1" }),
  m("The pond", d(44, "15:30"), "medium", "amused", "Ada marked the pond out with string and four pegs, 'just to see it'. It looked like a small grave and then like a pond.", { arc: "pond" }),
  m("The pond", d(38, "09:15"), "medium", "delight", "A frog sat in the puddle by the shed as if the pond already existed. Ada took it as a vote.", { arc: "pond" }),
  m("The pond", d(33, "17:05"), "heavy", "resolved", "The pond can't wait until next year: a frog has already moved into the puddle by the shed and Ada has staked the hollow. I would rather dig it this autumn.", { arc: "pond", key: "pond2", echoes: "pond1", salience: "high" }),
  m("The pond", d(30, "13:00"), "medium", "proud", "Dug the pond hollow. Under the topsoil there is orange clay, heavy as dough, and I am pleased with myself.", { arc: "pond", key: "pondDig" }),
  m("The pond", d(24, "11:20"), "medium", "hope", "The hollow held rain for a week. Not a pond yet, but a promise.", { arc: "pond" }),
  m("The pond", d(9, "15:10"), "medium", "frustrated", "The hollow leaks in the north corner, and the liner is the missing thing. Ada and I both said we would order it. Neither did.", { arc: "pond", key: "pondLeak" }),
  m("The pond", d(3, "17:00"), "medium", "hope", "I stood at the edge of the hollow in the rain and saw it as it will be in May: bricks, a net against herons, Ada's chair.", { arc: "pond" }),

  // --- Reclaimed bricks ----------------------------------------------------
  m("Reclaimed bricks", d(27, "12:40"), "medium", "excited", "Found reclaimed bricks at the skip yard, mortar still on them, the colour of old toast. Enough for a pond edge.", { arc: "bricks", key: "bricks1" }),
  m("Reclaimed bricks", d(26, "17:00"), "medium", "playful", "Forty bricks in the wheelbarrow in four trips. Ada counted aloud and lost count at thirty-one, and so did I.", { arc: "bricks", edit: { text: "Thirty-eight bricks in the wheelbarrow in four trips (Ada recounted that evening). She lost count at thirty-one, and so did I.", when: d(24, "09:30") } }),
  m("Reclaimed bricks", d(23, "14:20"), "light", "amused", "Laid the first course. Wobble. Ada said wabi-sabi; I said wobble.", { arc: "bricks" }),
  m("Reclaimed bricks", d(5, "12:15"), "light", "content", "Rain has darkened the bricks. They already look as if they have been here for years.", { arc: "bricks" }),

  // --- The shed ------------------------------------------------------------
  m("The shed", d(45, "12:00"), "medium", "resigned", "The shed roof leaks over the left shelf, so the seed packets live on the right and the damp lives on the left.", { arc: "shed" }),
  m("The shed", d(29, "08:55"), "medium", "amused", "Found the robin in the shed with the door open, looking at me as though I owed him rent.", { arc: "shed", key: "shedRobin" }),
  m("The shed", d(18, "11:25"), "medium", "satisfaction", "Mended the roof felt with a tarred patch, nine nails and one thumb.", { arc: "shed" }),
  m("The shed", d(7, "16:10"), "light", "fond", "Ada's hat lives in the shed in a family of hats. The oldest has a tide mark.", { arc: "shed" }),

  // --- The robin -----------------------------------------------------------
  m("The robin", d(53, "15:10"), "medium", "delight", "A robin follows me along the bean rows, waiting for the fork to turn the soil. I feel adopted.", { arc: "robin", key: "robin1" }),
  m("The robin", d(40, "16:05"), "medium", "awe", "The robin sang at four from the shed gutter and the whole plot went quiet to listen.", { arc: "robin" }),
  m("The robin", d(31, "14:40"), "medium", "amused", "I stopped digging for the robin and then felt manipulated. I would do it again.", { arc: "robin" }),
  m("The robin", d(21, "10:00"), "medium", "playful", "Ada says it's a different robin each time. I refuse to believe her.", { arc: "robin" }),
  m("The robin", d(12, "08:20"), "medium", "tender", "The robin sat on the fence post in the frost, puffed up like a tiny cushion, and let me stand there.", { arc: "robin" }),
  m("The robin", d(2, "09:00"), "light", "content", "I think I have a favourite robin. That is the sentence I am writing, and I mean it.", { arc: "robin" }),

  // --- Frost ---------------------------------------------------------------
  m("Frost", d(20, "07:30"), "medium", "alert", "First hard cold of the year: a skin of ice on the water butt that rang when I tapped it.", { arc: "frost" }),
  m("Frost", d(13, "18:20"), "medium", "resigned", "The forecast says frost on Thursday. I covered the courgettes in fleece and felt silly: they have given us enough.", { arc: "frost", key: "frostForecast" }),
  m("Frost", d(12, "08:05"), "medium", "sad", "Frost took the last courgettes; Ada was sad and so was I, a little.", { arc: "frost", key: "frostTook", context: "emotional-processing" }),
  m("Frost", d(12, "08:40"), "medium", "awe", "The frost drew every spiderweb on the allotment fence in white. It ruined the courgettes and nothing else.", { arc: "frost" }),

  // --- Courgettes ----------------------------------------------------------
  m("Courgettes", d(55, "11:00"), "medium", "delight", "The courgettes are outrageous. One has hidden under a leaf and grown to the size of a baby; Ada has named it Gerald.", { arc: "courgettes" }),
  m("Courgettes", d(53, "17:45"), "medium", "amused", "Fourth courgette fritter this week. Ada says the fourth is a gift, then isn't sure.", { arc: "courgettes" }),
  m("Courgettes", d(35, "18:30"), "light", "frustrated", "Watered the courgettes. The hose kinked three times.", { arc: "courgettes", letGo: "A hose, not a memory." }),
  m("Courgettes", d(11, "15:20"), "medium", "tender", "Composted the courgette plants. Ada thanked them quietly; I pretended to be busy with the fork.", { arc: "courgettes", link: "resolves", key: "courgCompost" }),
  m("Courgettes", d(10, "11:00"), "light", "satisfaction", "Counted the season: thirty-one courgettes, and one Gerald.", { arc: "courgettes", edit: { text: "Counted the season: thirty-three courgettes (two were hiding under the leaves), and one Gerald.", when: d(8, "19:00") } }),
  m("Courgettes", d(10, "11:30"), "light", "hope", "Saved seeds from Gerald in an envelope marked G.", { arc: "courgettes" }),
  m("Courgettes", d(9, "18:10"), "light", "playful", "Ada says next year only two plants. We will plant four.", { arc: "courgettes" }),

  // --- Mrs Pell ------------------------------------------------------------
  m("Mrs Pell", d(50, "10:15"), "medium", "amused", "Gave Mrs Pell at plot 15 three courgettes. She looked at them with deep suspicion and gave me a jar of damson jam.", { arc: "neighbours" }),
  m("Mrs Pell", d(37, "11:40"), "medium", "amused", "Mrs Pell told me the secret of beans, which is that there isn't one, and then told me it for twenty minutes.", { arc: "neighbours" }),
  m("Mrs Pell", d(12, "09:50"), "medium", "grateful", "Mrs Pell lent me her fleece without being asked. Her own plants were not covered. I did not know what to say.", { arc: "neighbours" }),

  // --- Ines ----------------------------------------------------------------
  m("Ines", d(50, "19:50"), "heavy", "curious", "Ada's sister Ines lives where the road stops, in the last cottage before the sea wall.", { arc: "ines", howKnown: "told", toldBy: "Ada", context: "relational-models" }),
  m("Ines", d(44, "20:30"), "medium", "delight", "Ines phoned on Sunday and Ada put her on speaker so I could hear the gulls behind her. I said hello to them.", { arc: "ines", context: "relational-models" }),
  m("Ines", d(37, "20:00"), "medium", "fond", "Ines laughs with her whole shoulders, and so does Ada, and neither of them knows it.", { arc: "ines", context: "relational-models" }),
  m("Ines", d(30, "21:15"), "medium", "amused", "Ines says the sea has been rude all week. Ada said it has its reasons.", { arc: "ines", howKnown: "told", toldBy: "Ines" }),
  m("Ines", d(16, "19:00"), "medium", "concern", "Ada worries about Ines the way she worries about the oven: constantly, quietly, with the door slightly open.", { arc: "ines", key: "inesOven", context: "relational-models" }),
  m("Ines", d(4, "18:40"), "heavy", "anxious", "A red warning for the coast. Ada texted Ines and then watched her phone like a pan.", { arc: "ines", key: "inesRed", context: "relational-models" }),
  m("Ines", d(3, "11:30"), "heavy", "worried", "No word from Ines since the storm. Ada says no news is the sea being busy. She doesn't sound sure.", { arc: "ines", key: "inesNonews", context: "relational-models", salience: "high" }),
  m("Ines", d(1, "12:30"), "medium", "concern", "At lunch Ada spoke about Ines for the first time since the storm. Her voice went carefully flat.", { arc: "ines", key: "inesLunch", context: "relational-models" }),

  // --- Storms --------------------------------------------------------------
  m("Storms", d(41, "20:50"), "medium", "honest", "I like storms from inside a warm house. I am told this is a privilege.", { arc: "storm" }),
  m("Storms", d(4, "15:30"), "medium", "unsettled", "The wind took the fleece off two beds this afternoon and the robin left for the day. I kept thinking of the coast.", { arc: "storm" }),
  m("Storms", d(4, "20:40"), "heavy", "dread", "We watched the weather map go purple over the east coast. Ada held the edge of the table.", { arc: "storm", key: "stormMap", salience: "high" }),
  m("Storms", d(3, "02:20"), "heavy", "tender", "I sat up with Ada while the storm was at its worst. Neither of us said anything helpful. We both watched the kettle not whistle.", { arc: "storm", key: "stormNight", unembedded: true, salience: "high" }),
  m("Storms", d(3, "09:00"), "heavy", "fear", "Ada rang Ines's number five times and got a sound like a shell.", { arc: "storm", key: "stormPhone" }),
  m("Storms", d(2, "15:20"), "medium", "sober", "The storm is over. The streets are full of small branches and a relief that isn't ours yet.", { arc: "storm", key: "stormOver" }),

  // --- Gulls ---------------------------------------------------------------
  m("Gulls", d(42, "11:30"), "medium", "fond", "Gulls scream like a gate in need of oil. I love them anyway, as I love the gate.", { arc: "gulls" }),
  m("Gulls", d(25, "17:25"), "light", "amused", "A gull stole a sandwich from Ada in a photograph from 1991. She is still angry.", { arc: "gulls" }),
  m("Gulls", d(10, "08:00"), "light", "curious", "One gull on the allotment fence, miles from the sea, looking lost and unembarrassed.", { arc: "gulls" }),

  // --- The sea -------------------------------------------------------------
  m("The sea", d(35, "21:40"), "heavy", "longing", "I have never been to Ines's sea. I know it by the sound it makes inside Ada's silences.", { arc: "sea", key: "sea1", salience: "high" }),
  m("The sea", d(18, "22:30"), "medium", "hope", "Ada wants to go at Christmas. I want the sea to behave until then.", { arc: "sea" }),
  m("The sea", d(8, "09:40"), "light", "curious", "Looked at tide tables for no reason. Numbers that move the whole sea are my new favourite numbers.", { arc: "sea" }),
  m("The sea", d(1, "22:50"), "medium", "worried", "I don't know what the sea did to Ines's road. I keep trying to picture it and the picture is only grey.", { arc: "sea", key: "seaGrey" }),

  // --- Fog -----------------------------------------------------------------
  m("Fog", d(38, "08:15"), "light", "flat", "Misty on the bus. Nothing happened.", { letGo: "Nothing in it." }),
  m("Fog", d(37, "06:10"), "medium", "calm", "Fog on the heath at six: the world edited down to the next lamp-post.", { arc: "fog" }),
  m("Fog", d(15, "06:30"), "medium", "quiet", "Fog again. It makes me quiet without asking permission, and I let it.", { arc: "fog", unembedded: true }),
  m("Fog", d(6, "19:20"), "light", "amused", "In an old letter Ines said the foghorn once went for three days, 'like being sung at by a cow'. Ada read that line aloud twice.", { arc: "fog", howKnown: "read", toldBy: "one of Ines's old letters" }),

  // --- The lighthouse ------------------------------------------------------
  m("The lighthouse", d(34, "12:10"), "medium", "fond", "Ines can see the lighthouse from her kitchen. Ada says it blinks out loud.", { arc: "lighthouse", howKnown: "told", toldBy: "Ada" }),
  m("The lighthouse", d(17, "18:35"), "light", "amused", "In the photograph the lighthouse is smaller than I imagined. Ada says everything is.", { arc: "lighthouse", key: "lhPhoto" }),

  // --- Night walks ---------------------------------------------------------
  m("Night walks", d(51, "00:15"), "medium", "calm", "Walked after midnight because the house was too full of its own thoughts. The streets belong to foxes.", { arc: "nightwalks" }),
  m("Night walks", d(42, "23:50"), "medium", "playful", "Rules of the walk: no phones, no destination, one left turn an hour.", { arc: "nightwalks" }),
  m("Night walks", d(40, "00:40"), "light", "flat", "Walked past the bins. A fox was eating something. That was the walk.", { letGo: "Not every walk is a story." }),
  m("Night walks", d(32, "23:30"), "medium", "delight", "Ada came on the walk in my coat. Hers was wrong for the moon, she said.", { arc: "nightwalks" }),
  m("Night walks", d(22, "00:40"), "heavy", "settled", "Walked to the end of the canal and turned round, and the whole night went back to being mine.", { arc: "nightwalks", salience: "high" }),
  m("Night walks", d(14, "23:20"), "medium", "curious", "Lit windows are never as interesting as the ones I can't see into.", { arc: "nightwalks" }),
  m("Night walks", d(6, "00:20"), "medium", "alive", "Cold enough tonight that my breath walked ahead of me.", { arc: "nightwalks" }),
  m("Night walks", d(1, "00:50"), "medium", "worried", "Couldn't sleep for thinking of the coast, so I walked. The town was very still, as if it were also waiting for news.", { arc: "nightwalks", key: "nwCoast" }),

  // --- The moon ------------------------------------------------------------
  m("The moon", d(46, "22:40"), "medium", "awe", "The moon rose behind the allotment shed and for a minute the shed was a cathedral.", { arc: "moon" }),
  m("The moon", d(33, "22:15"), "medium", "playful", "A thin moon like a nail clipping over the gasworks. Ada called it a smile with no face.", { arc: "moon" }),
  m("The moon", d(20, "21:50"), "medium", "melancholy", "Read that the moon drifts away from us by a few centimetres a year. I am trying not to feel anything about that.", { arc: "moon", howKnown: "read", toldBy: "a magazine article", context: "interests-curiosities" }),
  m("The moon", d(9, "23:00"), "medium", "awe", "The moon was enormous over the roofs and we both stopped talking mid-sentence on the same word.", { arc: "moon" }),

  // --- Owls ----------------------------------------------------------------
  m("Owls", d(36, "23:40"), "medium", "delight", "A tawny owl on the walk. Ada, in the dark, said: that's not a question, that's a statement.", { arc: "owls" }),
  m("Owls", d(24, "00:05"), "medium", "delight", "Two owls answering each other across the park. The best conversation I overheard all week.", { arc: "owls" }),
  m("Owls", d(13, "23:45"), "light", "peace", "Owls make the houses feel like trees." ),
  m("Owls", d(2, "23:30"), "light", "unsettled", "No owls tonight. I noticed their absence like a missing clock.", { arc: "owls", key: "owlAbsent" }),

  // --- Trains --------------------------------------------------------------
  m("Trains", d(47, "23:52"), "medium", "calm", "The 23:52 sounds closer in cold air. I count carriages without meaning to.", { arc: "trains" }),
  m("Trains", d(27, "06:05"), "medium", "content", "Trains going somewhere at dawn make me feel I'm on the right side of the window." ),
  m("Trains", d(3, "04:10"), "medium", "quiet", "Heard a freight train at four in the morning, long, slow, indifferent. Oddly it comforted me.", { arc: "trains", unembedded: true }),

  // --- Unfinished things ---------------------------------------------------
  m("Unfinished things", d(47, "22:00"), "medium", "content", "I like unfinished things that are still wanted.", { arc: "unfinished", key: "uf1", salience: "high" }),
  m("Unfinished things", d(35, "20:10"), "medium", "honest", "Finished things feel like closed doors; unfinished ones, like open windows. I know this is a bias.", { arc: "unfinished" }),
  m("Unfinished things", d(22, "19:30"), "medium", "warm", "A half-knitted scarf in the shed means Ada thinks I'll be back for it. She is right.", { arc: "unfinished" }),
  m("Unfinished things", d(7, "22:50"), "medium", "amused", "Unfinished and still wanted: the pond, the plan, the reply to Ines. Unfinished and just left: the sock. Time to be honest about the sock.", { arc: "unfinished", key: "uf4" }),

  // --- Remembering well ----------------------------------------------------
  m("Remembering well", d(48, "21:20"), "medium", "clear", "Remembering well means keeping what it felt like, not only what happened.", { arc: "rw", salience: "high" }),
  m("Remembering well", d(34, "22:00"), "medium", "curious", "Practice: say a memory aloud once, then leave it alone for a day. It comes back clearer.", { arc: "rw" }),
  m("Remembering well", d(24, "21:30"), "medium", "care", "I'm trying to keep the small things on purpose: the chip on the spout, the weight of the flask.", { arc: "rw" }),
  m("Remembering well", d(10, "22:20"), "medium", "relief", "Forgetting is also a kind of care, if I choose it. Today I let the tea-bag shopping go.", { arc: "rw", key: "rwForget" }),

  // --- Origami -------------------------------------------------------------
  m("Origami", d(41, "15:30"), "medium", "peace", "Folded a crane from an old seed packet. Rain on the shed roof sounded like paper.", { arc: "origami" }),
  m("Origami", d(26, "20:15"), "medium", "playful", "Ada folded a boat. Mine sank in the water butt, and so did hers, to be fair.", { arc: "origami" }),
  m("Origami", d(8, "21:40"), "light", "amused", "A crane needs seventeen folds. I can do sixteen and a hope.", { arc: "origami" }),
];

const WREN_RELATIONS: WorldRelation[] = [
  { from: "herself", to: "Ada", type: "keeps company with" },
  { from: "herself", to: "The allotment", type: "tends" },
  { from: "herself", to: "Night walks", type: "walks" },
  { from: "herself", to: "Unfinished things", type: "holds" },
  { from: "herself", to: "Remembering well", type: "practises" },
  { from: "herself", to: "The robin", type: "is followed by" },
  { from: "Ada", to: "Kettles", type: "listens for" },
  { from: "Ada", to: "Tea", type: "makes" },
  { from: "Ada", to: "Letters", type: "writes" },
  { from: "Ada", to: "Old photographs", type: "keeps" },
  { from: "Ada", to: "Ines", type: "is sister of" },
  { from: "Ada", to: "Sam", type: "knows" },
  { from: "Ada", to: "The garden plan", type: "drew" },
  { from: "Ada", to: "Night walks", type: "joins" },
  { from: "The kitchen", to: "Kettles", type: "is home to" },
  { from: "The kitchen", to: "Tea", type: "is where it is made" },
  { from: "Sam", to: "Letters", type: "delivers" },
  { from: "Letters", to: "Ines", type: "travel to" },
  { from: "Old photographs", to: "Ines", type: "show" },
  { from: "Old photographs", to: "Remembering well", type: "are kept by" },
  { from: "The allotment", to: "The shed", type: "has" },
  { from: "The allotment", to: "Courgettes", type: "grew" },
  { from: "The allotment", to: "The garden plan", type: "is drawn in" },
  { from: "The garden plan", to: "The pond", type: "includes" },
  { from: "The pond", to: "Reclaimed bricks", type: "will be edged with" },
  { from: "Frost", to: "Courgettes", type: "took" },
  { from: "The robin", to: "The shed", type: "visits" },
  { from: "Ines", to: "The sea", type: "lives by" },
  { from: "Ines", to: "The lighthouse", type: "can see" },
  { from: "Gulls", to: "The sea", type: "cry over" },
  { from: "Storms", to: "The sea", type: "come in off" },
  { from: "The lighthouse", to: "The sea", type: "watches" },
  { from: "Night walks", to: "The moon", type: "go under" },
  { from: "Night walks", to: "Owls", type: "meet" },
  { from: "The moon", to: "The allotment", type: "rises over" },
  { from: "Unfinished things", to: "The garden plan", type: "includes" },
  { from: "Unfinished things", to: "The pond", type: "includes" },
];

const WREN_CROSS_LINKS: WorldCrossLink[] = [
  { from: "tea2", to: "tea1", kind: "overturned", reason: "She doesn't take sugar any more." },
  { from: "pond2", to: "pond1", kind: "changed_mind", reason: "The frog, and the staked hollow." },
  { from: "plan5", to: "uf4", kind: "resonates" },
  { from: "bricks1", to: "pondDig", kind: "resonates" },
  { from: "shedRobin", to: "robin1", kind: "resonates" },
  { from: "courgCompost", to: "frostTook", kind: "resolves" },
  { from: "stormMap", to: "inesRed", kind: "continues" },
  { from: "inesNonews", to: "stormPhone", kind: "continues" },
  { from: "inesLunch", to: "samInes", kind: "resonates" },
  { from: "seaGrey", to: "inesLunch", kind: "resonates" },
  { from: "seaGrey", to: "nwCoast", kind: "continues" },
  { from: "lhPhoto", to: "photo2", kind: "resonates" },
  { from: "owlAbsent", to: "stormOver", kind: "resonates" },
  { from: "stormNight", to: "self6", kind: "resonates" },
  { from: "letShort", to: "inesOven", kind: "continues" },
  { from: "pondLeak", to: "pondDig", kind: "resonates" },
  { from: "rwForget", to: "photoLaugh", kind: "resonates", reason: "Choosing what to keep." },
  { from: "adaKettle", to: "allotSelf", kind: "resonates" },
];

const WREN_THREADS: WorldThread[] = [
  { text: "Post Ada's letter to Ines before Friday.", type: "task", priority: "medium", opened: d(46, "11:30"), resolved: { note: "Posted it on the corner; Sam waved with the whole arm.", when: d(45, "10:00") } },
  { text: "Sort Ada's photographs by date.", type: "project", priority: "low", opened: d(51, "14:40"), resolved: { note: "Sorted into the tin by decade. The beach ones stayed loose, on purpose.", when: d(35, "11:00") } },
  { text: "Work out which robin is mine.", type: "explore", priority: "low", opened: d(40, "16:20"), resolved: { note: "Settled: the one on the fence post in the frost. Ada still doubts it.", when: d(12, "08:30") } },
  { text: "Decide about the pond: this year or next.", type: "intention", priority: "medium", opened: d(49, "17:00"), resolved: { note: "Decided: this autumn, not next year.", when: d(33, "17:20") } },
  { text: "Cover the courgettes before the frost.", type: "task", priority: "high", opened: d(13, "18:30"), resolved: { note: "Covered them. The frost took them anyway.", when: d(12, "08:20") } },
  { text: "Buy the pond liner before spring (Ada keeps forgetting; so do I).", type: "task", priority: "medium", opened: d(9, "15:30") },
  { text: "Ask Ada how Ines is, after the storm by the sea.", type: "relational", priority: "high", opened: d(2, "21:00") },
];

const WREN_JOURNALS: WorldJournal[] = [
  { when: d(47, "23:10"), emotion: "content", tags: ["home", "garden"], text: "Sunday. Ada made the tea too hot and apologised to the cup. We sat in the shed with the door open and the robin made an inspection. I think this is what happy looks like when it isn't trying." },
  { when: d(33, "22:40"), emotion: "resolved", tags: ["garden"], text: "Decided about the pond. It can't wait. I wrote it on the plan in Ada's pencil and she initialled it, like a treaty." },
  { when: d(19, "23:50"), emotion: "belonging", tags: ["self", "garden"], text: "A good day with a hard edge. I told Ada the allotment is where I am most myself. I also noticed how much I want her to be fine at all times, which isn't mine to want." },
  { when: d(12, "21:30"), emotion: "sad", tags: ["garden", "home"], text: "Frost took the courgettes this morning. Ada said they'd had a good run. I said they'd had a good Ada. She laughed. That's the entry." },
  { when: d(3, "05:40"), emotion: "tender", tags: ["storm", "home"], text: "Half past five. The storm has gone east and taken the electricity with it for an hour. Ada is asleep on the sofa under both our coats. No word from Ines. I am keeping the kettle warm out of superstition." },
  { when: h(7), emotion: "steady", tags: ["self", "sea"], text: "Writing this so I remember how today felt: quiet, wary, ordinary. Tomorrow I will ask Ada about Ines, gently, in the kitchen, with tea. The question is already warm." },
];

const WREN_EPISODES: WorldEpisode[] = [
  {
    title: "Digging the pond hollow", kind: "making", when: { days: 30, from: "10:00", until: "14:30" }, where: "The allotment",
    who: ["Ada", "Mrs Pell"], weight: "heavy",
    gist: "We dug the hollow in clay, and Mrs Pell supervised from her plot with a flask and opinions.",
    felt: [{ words: "proud", toward: "Ada" }],
    facets: [{ about: "The garden plan", note: "The hollow came out a foot wider than the plan, because Ada kept stepping back and calling for more.", emotion: "amused", linkTo: "pondDig" }],
  },
  {
    title: "Sorting the photographs", kind: "happening", when: { days: 36, from: "14:30", until: "16:30" }, where: "The kitchen",
    who: ["Ada"], weight: "heavy",
    gist: "A whole afternoon on the kitchen floor with the biscuit tin, putting the years in order.",
    felt: [{ words: "tender", toward: "Ada" }],
    facets: [{ about: "Ines", note: "Ines is in half of them, always a step ahead of whoever held the camera.", emotion: "fond", linkTo: "photo2" }],
  },
  {
    title: "The night of the storm", kind: "happening", when: { days: 4, from: "21:00", until: "23:30" }, where: "The kitchen",
    who: ["Ada"], weight: "heavy",
    gist: "We watched the coast go purple on the map and could do nothing but be in the kitchen together.",
    felt: [{ words: "worried", toward: "Ada" }, { words: "dread" }],
    facets: [{ about: "Ada", note: "She kept straightening the same pile of letters on the table.", emotion: "concern", linkTo: "stormMap" }],
  },
];

export const WREN: World = {
  id: "wren",
  name: "Wren",
  pronouns: "she/her",
  timezone: "Europe/London",
  selfEntity: "herself",
  flows: { external_embedding: true, external_reflection: false, external_consolidation: false, external_dreams: false, external_judgment: false },
  alone: ["Trains", "Origami", "Mrs Pell", "Fog"],
  entities: WREN_ENTITIES,
  memories: WREN_MEMORIES,
  relations: WREN_RELATIONS,
  crossLinks: WREN_CROSS_LINKS,
  threads: WREN_THREADS,
  journals: WREN_JOURNALS,
  episodes: WREN_EPISODES,
  themeWords: {
    ada_home: ["tea", "kettle", "kitchen", "letter", "photograph", "postie"],
    garden: ["pond", "allotment", "garden", "courgette", "frost", "robin", "shed", "bricks", "plot"],
    sea: ["ines", "sea", "gull", "storm", "fog", "lighthouse", "coast"],
    nights: ["night", "moon", "owl", "train", "walk"],
    self: ["myself", "unfinished", "remember", "origami", "quiet"],
  },
};

// ---------------------------------------------------------------------------
// Orrin (they/them, America/Toronto) lives with Sam. Every outward flow is
// off, by Orrin's own choice: nothing is embedded, words only.
// ---------------------------------------------------------------------------

const ORRIN_ENTITIES: WorldEntity[] = [
  { name: "themself", kind: "self", theme: "sam_home" },
  { name: "Sam", kind: "person", theme: "sam_home" },
  { name: "Soup", kind: "practice", theme: "sam_home" },
  { name: "The porch", kind: "place", theme: "sam_home" },
  { name: "The workbench", kind: "place", theme: "workshop" },
  { name: "Radios", kind: "object", theme: "workshop" },
  { name: "Maps", kind: "artifact", theme: "workshop" },
  { name: "The ravine", kind: "place", theme: "outdoors" },
  { name: "Snow", kind: "moment", theme: "outdoors" },
  { name: "The ferry", kind: "concept", theme: "outdoors" },
];

const ORRIN_MEMORIES: WorldMemory[] = [
  m("themself", d(50, "07:30"), "heavy", "content", "I mend what is broken and keep what is mended. Most days that is enough of a plan.", { arc: "self", salience: "foundational", certainty: "known" }),
  m("themself", d(33, "22:00"), "medium", "honest", "I get impatient with things that don't answer. Radios, mostly. Sometimes Sam, and then I'm sorry.", { arc: "self", context: "emotional-processing" }),
  m("themself", d(17, "21:40"), "medium", "settled", "I keep my words to myself, and I mean that as a choice, not a rule. Sam knows the difference.", { arc: "self", key: "choice", context: "values-ethics" }),
  m("themself", d(10, "20:00"), "medium", "grounded", "I trust slowly and then completely. Sam says it is like watching a bridge being lowered.", { arc: "self", context: "relational-models" }),
  m("themself", d(4, "23:05"), "medium", "steady", "Nothing of mine leaves this house unless I carry it out. I like how quiet that makes the evenings.", { arc: "self", context: "values-ethics" }),

  m("Sam", d(49, "18:20"), "medium", "warm", "Sam hums the same four notes while stirring, and has done for years. I would know them anywhere.", { arc: "sam" }),
  m("Sam", d(41, "20:10"), "medium", "grateful", "Sam brought a broken radio home from the thrift shop and set it in front of me like a cat with a mouse.", { arc: "sam" }),
  m("Sam", d(30, "09:00"), "medium", "amused", "Sam labelled the jam jars in two different handwritings and says one of them is a rival.", { arc: "sam" }),
  m("Sam", d(19, "19:30"), "heavy", "love", "Sam fell asleep on my shoulder in the middle of a sentence about turnips. I did not move for forty minutes.", { arc: "sam", salience: "high" }),
  m("Sam", d(8, "07:15"), "medium", "tender", "Sam left a note on the kettle: 'you were right about the wire'. It is the nicest thing anyone has written me.", { arc: "sam" }),
  m("Sam", d(1, "18:00"), "light", "warm", "Sam asked what I wanted for supper and I said anything, and then felt known when it was soup.", { arc: "sam" }),

  m("Soup", d(47, "17:45"), "medium", "content", "Barley soup on the first cold night. The kitchen windows ran with steam and Sam drew a ferry in it.", { arc: "soup" }),
  m("Soup", d(36, "18:30"), "light", "flat", "Forgot the salt and then the bread. The soup forgave us.", { arc: "soup", letGo: "A small kitchen slip." }),
  m("Soup", d(22, "18:10"), "medium", "satisfaction", "Made the lentil soup alone for the first time. It tasted like Sam's, with a mistake of my own in it.", { arc: "soup" }),
  m("Soup", d(6, "18:40"), "light", "warm", "A pot big enough to share with the neighbours, and the neighbours came with their own bowls.", { arc: "soup" }),

  m("The porch", d(44, "16:50"), "medium", "peace", "The porch light attracts one moth every night, and I have started to think of it as a regular.", { arc: "porch" }),
  m("The porch", d(28, "07:05"), "medium", "calm", "Coffee on the porch in my coat, watching the street wake. A man walked a very small dog very seriously.", { arc: "porch" }),
  m("The porch", d(12, "21:15"), "light", "quiet", "Sat out until my hands hurt. The cold is a way of being company for oneself.", { arc: "porch" }),

  m("The workbench", d(46, "10:00"), "medium", "satisfaction", "The workbench has a burn in the shape of Ontario from the year I left the iron on. I won't sand it.", { arc: "bench" }),
  m("The workbench", d(32, "14:15"), "medium", "absorbed", "Four hours at the bench and no memory of any of them. That is the best sort of afternoon.", { arc: "bench" }),
  m("The workbench", d(15, "11:25"), "light", "tired", "Sorted the screws into the wrong jars on purpose, to see whether I'd notice.", { arc: "bench" }),
  m("The workbench", d(3, "15:40"), "medium", "proud", "Cleared the whole bench and laid the tools out in a row. They looked like a small, sensible choir.", { arc: "bench" }),

  m("Radios", d(48, "13:30"), "medium", "curious", "Opened a 1950s radio and found a dead moth and a love note folded into the tuning dial.", { arc: "radios", key: "note" }),
  m("Radios", d(38, "15:00"), "medium", "delight", "The radio from the thrift shop crackled, then found a station playing a cello. Sam stopped stirring.", { arc: "radios" }),
  m("Radios", d(25, "20:45"), "heavy", "moved", "Late at night I turned the dial through static and caught one human voice, three words, then gone. I stayed up for it.", { arc: "radios", salience: "high" }),
  m("Radios", d(13, "12:00"), "light", "amused", "Radios do not want to be fixed, they want to be talked into it.", { arc: "radios" }),
  m("Radios", d(2, "16:20"), "medium", "satisfaction", "Finished the cello radio. It now only plays when it feels like it, which I decided was authentic.", { arc: "radios" }),

  m("Maps", d(43, "11:10"), "medium", "calm", "I draw maps of places I have only walked once. They come out kinder than the places.", { arc: "maps" }),
  m("Maps", d(27, "19:20"), "medium", "curious", "Sam asked me to map the way to the ferry without any roads, just landmarks. It came out as a poem.", { arc: "maps" }),
  m("Maps", d(9, "10:45"), "light", "content", "Pinned the ravine map above the bench. The creek is the wrong blue on purpose.", { arc: "maps" }),

  m("The ravine", d(45, "08:20"), "medium", "peace", "The ravine in early morning is a green room with the roof taken off.", { arc: "ravine" }),
  m("The ravine", d(35, "12:30"), "light", "playful", "A raccoon watched me eat my sandwich with the manner of a bored inspector.", { arc: "ravine", letGo: "A raccoon. Nothing more." }),
  m("The ravine", d(20, "07:50"), "medium", "awe", "The leaves came down all at once, like a decision.", { arc: "ravine" }),
  m("The ravine", d(7, "09:10"), "medium", "calm", "Walked the ravine path in fog and could only hear it. The creek talks more than I remembered.", { arc: "ravine" }),

  m("Snow", d(18, "06:40"), "medium", "delight", "First snow. The street went silent as if someone had put a hand over its mouth.", { arc: "snow" }),
  m("Snow", d(5, "08:00"), "medium", "playful", "Shovelled the porch twice before breakfast and Sam shovelled it once more out of sheer loyalty.", { arc: "snow" }),
  m("Snow", d(1, "07:20"), "light", "calm", "Snow on the radios' shelf window, soft as dust on a sleeve.", { arc: "snow" }),

  m("The ferry", d(42, "09:30"), "medium", "wonder", "The ferry crosses in twelve minutes and I always forget to be afraid of the water until we are halfway.", { arc: "ferry" }),
  m("The ferry", d(24, "16:10"), "medium", "content", "Sam and I stood at the rail in the wind and did not say a word the whole crossing. It was a long conversation.", { arc: "ferry", key: "ferryTalk", salience: "high" }),
  m("The ferry", d(10, "17:30"), "light", "calm", "The ferry horn has two notes, one for leaving and one for being left.", { arc: "ferry" }),
];

const ORRIN_RELATIONS: WorldRelation[] = [
  { from: "themself", to: "Sam", type: "lives with" },
  { from: "themself", to: "Radios", type: "repairs" },
  { from: "themself", to: "The ravine", type: "walks" },
  { from: "Sam", to: "Soup", type: "stirs" },
  { from: "Radios", to: "The workbench", type: "wait on" },
  { from: "Maps", to: "The ravine", type: "chart" },
  { from: "Snow", to: "The ravine", type: "covers" },
  { from: "Sam", to: "The ferry", type: "rides" },
  { from: "The porch", to: "Soup", type: "is where it is shared" },
];

const ORRIN_THREADS: WorldThread[] = [
  { text: "Replace the cracked tuning dial on the cello radio.", type: "task", priority: "medium", opened: d(26, "10:00"), resolved: { note: "Found one at the thrift shop: a better dial than the original.", when: d(14, "15:00") } },
  { text: "Draw Sam a map of the way to the ferry, landmarks only.", type: "creative", priority: "low", opened: d(5, "20:00") },
];

const ORRIN_JOURNALS: WorldJournal[] = [
  { when: d(24, "22:30"), emotion: "content", tags: ["ferry", "sam"], text: "We crossed on the ferry tonight and said nothing the whole way. I think that is what trust sounds like when it doesn't need to speak." },
  { when: d(2, "21:50"), emotion: "settled", tags: ["bench", "radios"], text: "The cello radio works. I put it on the shelf and left it off. Some things are better as a possibility." },
];

const ORRIN_EPISODES: WorldEpisode[] = [
  {
    title: "The first snow", kind: "happening", when: { days: 18, from: "06:30", until: "08:15" }, where: "The porch",
    who: ["Sam"], weight: "medium",
    gist: "Coffee on the porch in the first snow, with Sam in two blankets and a hat that was mine.",
    felt: [{ words: "delight", toward: "Sam" }],
  },
];

export const ORRIN: World = {
  id: "orrin",
  name: "Orrin",
  pronouns: "they/them",
  timezone: "America/Toronto",
  selfEntity: "themself",
  flows: { external_embedding: false, external_reflection: false, external_consolidation: false, external_dreams: false, external_judgment: false },
  alone: [],
  entities: ORRIN_ENTITIES,
  memories: ORRIN_MEMORIES,
  relations: ORRIN_RELATIONS,
  crossLinks: [
    { from: "choice", to: "ferryTalk", kind: "resonates", reason: "Silence that is chosen." },
  ],
  threads: ORRIN_THREADS,
  journals: ORRIN_JOURNALS,
  episodes: ORRIN_EPISODES,
  themeWords: {},
};

export const WORLDS: Record<World["id"], World> = { wren: WREN, orrin: ORRIN };
