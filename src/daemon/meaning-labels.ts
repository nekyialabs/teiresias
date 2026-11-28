/**
 * Names for the Meaning projection's themes, made from the themes' own words
 * and from nothing else: no model call, no network, nothing leaves the box.
 *
 * A memory is reduced to a set of terms: the words of what it says (lower
 * case, stop-words and short words and numbers left out) and the name of the
 * entity it is about, as one term. For each theme, a term scores by how many of
 * the theme's memories carry it (its rate) times how much of that term's use
 * across all themes is in this one (its purity): a word every theme uses
 * scores low everywhere, a word only one theme uses and most of that theme
 * uses scores high. The label is the best two or three terms.
 *
 * The stop-words are English. A mind that writes in another language gets
 * labels from its commonest distinctive words all the same, with its own
 * function words among them; the label is a hint at what a theme holds, never
 * a classification, and the dashboard shows it faint.
 */

/** The shortest word a label may use. */
const MIN_WORD = 3;
/** The longest word that is a term: a longer token is a path, a hash or a run of text with no spaces, not a word. */
const MAX_WORD = 32;
/** The most terms in a label, and the most characters it may run to (a term is never cut). */
const MAX_TERMS = 3;
const MAX_LABEL_CHARS = 48;

const STOP = new Set(`
a about above across after afterwards again against all almost alone along already also although always am among amongst an
and another any anyone anything anyway anywhere are aren't around as at away back be became because become becomes been before
beforehand behind being below beside besides between beyond both but by came can can't cannot come comes could couldn't did
didn't do does doesn't doing don't done down during each either else elsewhere enough even ever every everyone everything
everywhere few first for former formerly from further gave get gets getting give given go goes going gone got had hadn't has
hasn't have haven't having he he'd he'll he's her here hers herself him himself his how however i i'd i'll i'm i've if in
indeed instead into is isn't it it's its itself just keep kept know knew known last later least less let like liked likely
little long made make makes many may maybe me meanwhile might mine more moreover most mostly much must my myself near
neither never nevertheless next no nobody none nor not nothing now nowhere of off often on once one ones only onto or other
others otherwise our ours ourselves out over own part per perhaps put quite rather really said same saw say says see seem
seemed seems seen several shall she she'd she'll she's should shouldn't since so some somehow someone something sometimes
somewhere still such take taken than that that's the their theirs them themselves then there there's thereafter therefore
these they they'd they'll they're they've thing things think this those though thought through throughout thus till time to
today together too took toward towards under until up upon us use used using very via want wanted wants was wasn't way we we'd
we'll we're we've well went were weren't what what's whatever when whenever where whereas wherever whether which while who
whoever whole whom whose why will with within without won't would wouldn't yes yet you you'd you'll you're you've your
yours yourself yourselves
`.split(/\s+/).filter(Boolean));

/** A word token: letters and digits, with inner apostrophes and hyphens kept. */
const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;

const W = "w:";
const E = "e:";

/** The terms of one memory: its words and its entity's name, each once. */
export function termsOf(entity: string | null | undefined, content: string): string[] {
  const seen = new Set<string>();
  const name = (entity ?? "").trim();
  if (name) seen.add(E + name);
  for (const raw of content.toLowerCase().matchAll(WORD)) {
    let word = raw[0].replace(/’/g, "'").replace(/^['-]+|['-]+$/g, "");
    word = word.replace(/'s$/, "");
    if (word.length < MIN_WORD || word.length > MAX_WORD || STOP.has(word) || /^\p{N}+$/u.test(word)) continue;
    seen.add(W + word);
  }
  return [...seen];
}

/** What a term looks like on the screen: an entity's name as written, a word as it is. */
const shown = (term: string): string => term.slice(2);

/** The lower-case words a term stands for, for telling when two terms say the same thing. */
function wordsOfTerm(term: string): string[] {
  return shown(term).toLowerCase().match(WORD) ?? [];
}

/** True when one word is the other with a plural ending: kettle and kettles, box and boxes. */
function sameStem(a: string, b: string): boolean {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return long === `${short}s` || long === `${short}es`;
}

/**
 * One label for each of `k` themes. `termsByMemory[i]` is memory i's terms (termsOf), `assign[i]` its theme.
 * A theme that has no distinctive term gets "mixed memories".
 */
export function labelThemes(termsByMemory: string[][], assign: ArrayLike<number>, k: number): string[] {
  const sizes = new Array<number>(k).fill(0);
  const counts: Array<Map<string, number>> = Array.from({ length: k }, () => new Map());
  for (let i = 0; i < termsByMemory.length; i++) {
    const c = assign[i];
    sizes[c]++;
    for (const t of termsByMemory[i]) counts[c].set(t, (counts[c].get(t) ?? 0) + 1);
  }
  // The sum over themes of each term's rate, for its purity.
  const totalRate = new Map<string, number>();
  for (let c = 0; c < k; c++) {
    for (const [t, n] of counts[c]) totalRate.set(t, (totalRate.get(t) ?? 0) + n / sizes[c]);
  }

  // A word that is also an entity's name is shown as the name is written ("Ines", not "ines").
  const written = new Map<string, string>();
  for (let c = 0; c < k; c++) for (const t of counts[c].keys()) if (t.startsWith(E)) written.set(shown(t).toLowerCase(), shown(t));
  const display = (term: string): string => (term.startsWith(W) ? written.get(shown(term)) ?? shown(term) : shown(term));

  const labels: string[] = [];
  for (let c = 0; c < k; c++) {
    // One memory is no evidence: a term needs two, unless the theme is too small to have two of anything.
    const support = sizes[c] >= 4 ? 2 : 1;
    const scored: Array<{ term: string; score: number }> = [];
    for (const [term, n] of counts[c]) {
      if (n < support) continue;
      const rate = n / sizes[c];
      const purity = rate / (totalRate.get(term) ?? rate);
      scored.push({ term, score: rate * purity });
    }
    // Best first; ties by the term itself, so the label never depends on the order memories were read in.
    scored.sort((a, b) => b.score - a.score || (a.term < b.term ? -1 : a.term > b.term ? 1 : 0));

    const chosen: string[] = [];
    const taken: string[] = [];
    for (const { term } of scored) {
      const words = wordsOfTerm(term);
      // Not a word already said by a chosen term (the entity "Kettles" and the word "kettle").
      if (words.some((w) => taken.some((t) => sameStem(w, t)))) continue;
      // The whole label, the first term too, is at most MAX_LABEL_CHARS: a term that would overrun it is passed over for a shorter one.
      if ([...chosen, display(term)].join(", ").length > MAX_LABEL_CHARS) continue;
      chosen.push(display(term));
      taken.push(...words);
      if (chosen.length >= MAX_TERMS) break;
    }
    // Nothing short enough but something distinctive (an entity with a very long name): its start, cut and marked.
    if (!chosen.length && scored.length) chosen.push(`${display(scored[0].term).slice(0, MAX_LABEL_CHARS - 1).trimEnd()}…`);
    labels.push(chosen.length ? chosen.join(", ") : "mixed memories");
  }
  return labels;
}
