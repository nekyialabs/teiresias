/**
 * The invented world a synthetic life is made of. Nothing here is anyone's memory: topics, settings, objects and
 * verbs for a made-up household, and the syllables the rare names are built from.
 *
 * The one rule that matters: for each topic and each action there are two ways to say the same thing that share
 * no word. `mem` is what a memory says, `q` is what a paraphrased question says. life.ts checks the rule on
 * every paraphrase query it makes and drops a query that breaks it, so a stand-in embedder cannot pass a
 * paraphrase by shared words, and tests/recall-harness.test.ts checks that none is dropped from these tables.
 */

export interface Topic {
  id: string;
  /** What a memory calls the thing and the place; what a paraphrased question calls them. */
  obj: { mem: string; q: string };
  setting: { mem: string; q: string };
}

export const TOPICS: readonly Topic[] = [
  { id: "sailing", obj: { mem: "dinghy", q: "small boat" }, setting: { mem: "harbour", q: "jetty" } },
  { id: "allotment", obj: { mem: "greenhouse", q: "glasshouse" }, setting: { mem: "allotment", q: "vegetable plot" } },
  { id: "baking", obj: { mem: "sourdough starter", q: "leaven culture" }, setting: { mem: "kitchen", q: "scullery" } },
  { id: "pottery", obj: { mem: "kiln", q: "ceramic oven" }, setting: { mem: "studio", q: "workshop" } },
  { id: "chess", obj: { mem: "chessboard", q: "game set" }, setting: { mem: "clubroom", q: "society hall" } },
  { id: "birds", obj: { mem: "binoculars", q: "field glasses" }, setting: { mem: "reedbed", q: "marsh" } },
  { id: "language", obj: { mem: "textbook", q: "coursebook" }, setting: { mem: "classroom", q: "lecture room" } },
  { id: "band", obj: { mem: "amplifier", q: "speaker stack" }, setting: { mem: "rehearsal room", q: "practice space" } },
  { id: "hiking", obj: { mem: "rucksack", q: "backpack" }, setting: { mem: "trailhead", q: "footpath" } },
  { id: "cat", obj: { mem: "scratching post", q: "claw tower" }, setting: { mem: "conservatory", q: "sunroom" } },
  { id: "moving", obj: { mem: "wardrobe", q: "clothes cabinet" }, setting: { mem: "attic", q: "loft" } },
  { id: "stars", obj: { mem: "refractor", q: "star viewer" }, setting: { mem: "observatory", q: "dark field" } },
  { id: "cycling", obj: { mem: "bicycle", q: "two wheeler" }, setting: { mem: "velodrome", q: "cycle track" } },
  { id: "painting", obj: { mem: "easel", q: "paint stand" }, setting: { mem: "gallery", q: "exhibition hall" } },
  { id: "coffee", obj: { mem: "grinder", q: "bean mill" }, setting: { mem: "cafe", q: "coffeehouse" } },
  { id: "swimming", obj: { mem: "wetsuit", q: "bathing gear" }, setting: { mem: "lido", q: "pool deck" } },
];

export interface Action {
  id: string;
  /** Past tense, as a memory says it. */
  mem: string;
  /** The same act in other words, as a question says it ("When did I ___ the ..."). */
  q: string;
}

export const ACTIONS: readonly Action[] = [
  { id: "bought", mem: "bought", q: "acquire" },
  { id: "sold", mem: "sold", q: "part with" },
  { id: "finished", mem: "finished", q: "complete" },
  { id: "lost", mem: "lost", q: "mislay" },
  { id: "repaired", mem: "repaired", q: "mend" },
  { id: "planned", mem: "planned", q: "map out" },
  { id: "forgot", mem: "forgot", q: "overlook" },
  { id: "borrowed", mem: "borrowed", q: "take on loan" },
  { id: "cleaned", mem: "cleaned", q: "scrub" },
  { id: "photographed", mem: "photographed", q: "take pictures of" },
];

/** Where a moved thing ends up (temporal pairs). Memory words only. */
export const PLACES = ["shed", "garage", "spare room", "cellar", "porch", "landing"] as const;

/** Said about a place or a day in a filler line. */
export const MOODS = ["quiet", "crowded", "damp", "bright", "cold", "tidy", "noisy", "windy"] as const;
export const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;
export const CLOSINGS = [
  "It was a slow, good evening.",
  "I could not settle afterwards.",
  "Nothing needed deciding.",
  "I wrote it down so it would stay.",
  "The light went early.",
  "We left it there for now.",
] as const;

/** Words a question about nothing is built from. None is in any topic, action or filler line above. */
export const OFF_TOPIC = [
  "parliament", "invoice", "volcano", "mortgage", "cathedral", "spreadsheet", "glacier", "opera", "tribunal",
  "locomotive", "orchestra", "satellite", "lighthouse", "embassy", "pyramid", "cargo",
] as const;

export const FIRST_NAMES = [
  "Orrin", "Mira", "Teodor", "Selka", "Branwen", "Isolde", "Caspar", "Linnea", "Osric", "Petra", "Hollis", "Ines",
  "Jory", "Kestrel", "Lucan", "Maren", "Nils", "Odalys", "Pell", "Quentin", "Rosalind", "Sorrel", "Tamsin", "Ulric",
] as const;

/** What the rare names are built from: onset, middle, end. Joined they make words like "marrowby" and "quilickwen". */
export const ONSETS = [
  "mar", "quil", "thess", "orr", "vel", "ban", "hol", "pen", "dran", "fen", "kes", "lor", "ash", "wen", "tov", "cal",
  "brin", "sev", "ulm", "gar", "dov", "hes", "nim", "sar", "tre", "wyn", "yar", "zel", "bex", "cor",
] as const;
export const MIDS = ["ro", "lo", "a", "e", "i", "u", "ow", "ar", "en", "il", "an", "or"] as const;
export const ENDS = ["by", "en", "ick", "ow", "ane", "ith", "ard", "ell", "ley", "ton", "wick", "mere", "dale", "ric"] as const;
