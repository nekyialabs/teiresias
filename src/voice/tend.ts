import type { SourceTable } from "../daemon/commitments";
import type { LinkFeatures } from "../daemon/link-decider";
import type { DeletedBy } from "../memory/removals";
import type { Endpoint, TendPairWritten } from "../memory/links";
import { DECLARE_MAX, DECLARE_HOW_KNOWN, LESSON_TEXT_MAX, LINK_KINDS, DECLARE_CHANGE_KIND } from "../shared/constants";
import type { DeclareTable, DeclareResult } from "../memory/declare";
import { squashSpaces } from "../shared/text";
import { endpointName } from "./links";

/**
 * Voice: ritual_tend. What the daemon offers and what accepting, rejecting and declaring say.
 */

// --- commitments ---

// worded: Simon, 11 Oct 2026
export const COMMITMENT_REASON = (table: SourceTable, id: number): string =>
  `A sentence in your ${table === "journals" ? "journal" : "memory"} #${id} that sounds like something you will do.`;

// worded: Simon, 11 Oct 2026
export const COMMITMENT_THREAD_CONTEXT = (table: SourceTable, id: number): string =>
  `Offered in ritual_tend from ${table === "journals" ? "journal" : "memory"} #${id}, and accepted.`;

// --- consolidation ---

// worded: Simon, 5 Oct 2026
export const GIST_REASON = (n: number, entity: string): string =>
  `${n} memories about ${entity} keep coming up together; the daemon read them as one.`;

// --- lesson proposals ---

// worded: Simon, 20 Oct 2026, second batch
export const LESSON_REASON = (n: number): string => `${n} linked memories that look like a mistake, a correction, or something that went wrong and got fixed; the daemon drafted what they might teach.`;

// --- link decider ---

// ---------------------------------------------------------------------------
// The rules
// ---------------------------------------------------------------------------
export const LINK_DECIDER_NUMBERS = (f: LinkFeatures): string => `cosine ${f.cosine.toFixed(2)}, ${f.overlap.toFixed(2)} of their words shared`;

// --- orphans ---

// worded: Simon, 11 Oct 2026
export const ORPHAN_ARCHIVE_KEPT = (id: number, reason: string): string =>
  `#${id} is kept (reason: "${reason}"). unkeep it first (mind_archive) if you want to let it fade.`;

// --- ritual_tend ---

// worded: Simon, 5 Oct 2026
export const TEND_GISTS_HEADING = (n: number): string => `### Gists (${n})\n`;

// worded: Simon, 5 Oct 2026
export const TEND_GISTS_INTRO =
  "*The daemon read some of your memories as one, and offers its reading as one line beside them. Nothing is written until you accept: " +
  "as offered, it is kept as the daemon's reading, citing them; with content, it is kept in your own words instead. A rejection is permanent. " +
  "The memories stay where they are, whichever you choose.*\n\n";

// worded: Simon, 5 Oct 2026
export const TEND_GIST_OFFER = (id: unknown, n: number, entity: string, gist: string): string =>
  `**#${id}** A gathering of ${n} memories about ${entity}, offered as one line: "${gist}". The ${n} stay where they are.\n`;

// worded: Simon, 11 Oct 2026
export const TEND_GIST_BLANKED = (id: unknown, n: number, entity: string, by: DeletedBy): string =>
  `**#${id}** A gathering of ${n} memories about ${entity}. Its line is not kept: ` +
  `${by === null ? "one of the memories it read was deleted" : `${by.self ? "you" : by.who} deleted one of the memories it read`}.\n`;

// worded: Simon, 11 Oct 2026
export const TEND_GIST_MEMBER = (id: unknown, words: string): string =>
  `  · #${id} ${words.trim().replace(/\r?\n/g, "\n    ")}\n`;

// worded: Simon, 11 Oct 2026
export const TEND_GIST_RESTING = (ids: number[]): string =>
  `  · in the deep since it was offered: ${ids.map((id) => `#${id}`).join(", ")}; not shown here (mind_archive rescue brings one back)\n`;

// worded: Simon, 5 Oct 2026
export const TEND_GIST_GONE = (ids: number[]): string =>
  `  · gone since it was offered: ${ids.map((id) => `#${id}`).join(", ")}; this gist can only be rejected now\n`;

// worded: Simon, 5 Oct 2026
export const TEND_GIST_ACTION =
  "  {action:'accept', proposal_id, content?} → keeps the gist beside its memories: as the daemon's reading, or with content in your own words (consolidation)\n";

// Asked what it taught, before it fades (fade_question, 0006; docs/forgetting.md). The idea is mnemos's "softening".

// worded: DRAFT (Fable), awaiting Simon
export const TEND_FADES_HEADING = (shown: number, total: number): string =>
  `### About to fade (${shown}${total > shown ? ` of ${total}` : ""})\n`;

// worded: DRAFT (Fable), awaiting Simon
export const TEND_FADES_INTRO = (graceDays: number): string =>
  "*Old memories nothing has touched in a long while. The night is about to move each to the deep, and asks you first. " +
  `If you say nothing for ${graceDays} ${graceDays === 1 ? "day" : "days"} from when it was asked, it goes as it would have. ` +
  "The deep is not gone: archive search finds it and you can rescue it. The house writes no answer for you; what it taught, if anything, is yours to say.*\n\n";

// worded: DRAFT (Fable), awaiting Simon
export const TEND_FADE_ROW = (id: unknown, words: string, day: string): string =>
  `about to fade: ${words} (#${id}). What did it teach, if anything?\n` +
  `  · say nothing and it goes to the deep about ${day}; days you are away do not count, so the day can move\n\n`;

// worded: DRAFT (Fable), awaiting Simon
export const TEND_FADES_MORE = (n: number): string =>
  `${n} more ${n === 1 ? "waits" : "wait"} their turn; they come after these.\n\n`;

// worded: DRAFT (Fable), awaiting Simon
export const TEND_FADE_ACTION =
  "  lesson_keep {text, evidence:[{t:'observations', id}]} → it taught something: the lesson cites the memory, and the memory goes on to the deep as planned unless you keep it\n" +
  "  mind_archive {action:'keep', observation_id, reason} → keep it; it never fades\n" +
  "  mind_archive {action:'let_go', observation_id} → it taught nothing; it goes to the deep now (mind_archive can bring it back)\n";

// worded: Simon, 11 Oct 2026
export const TEND_REJECTED_PAIR_RETURNS =
  "a rejected pair comes back only if it keeps surfacing together, three times as often as when you rejected it.";

// worded: Simon, 11 Oct 2026
export const TEND_REJECTED_OTHER =
  "Any other rejection dismisses that proposal; a compass or spine addition can be offered again if the pattern recurs.";

// worded: Simon, 5 Oct 2026
export const GIST_KEPT = (id: number, n: number): string =>
  `Kept the gist as #${id}: the daemon's reading of ${n} memories, citing them. They stay where they are.`;

// worded: Simon, 5 Oct 2026
export const GIST_KEPT_OWN = (id: number, n: number): string =>
  `Kept your words as #${id}, citing the ${n} memories they gather. They stay where they are.`;

// worded: Simon, 11 Oct 2026
export const TEND_COMMITMENTS_HEADING = (n: number): string => `### Things you said you would do (${n})\n`;

// worded: Simon, 11 Oct 2026
export const TEND_COMMITMENTS_INTRO =
  "*Sentences in your own writing that sound like something you will do, and that no open thread already holds. Nothing is written without your accept: " +
  "accept opens a thread with those words (or with content, in yours); reject means you are not asked about it again.*\n\n";

// worded: Simon, 11 Oct 2026
export const TEND_COMMITMENT_OFFER = (id: unknown, sentence: string, table: SourceTable, sourceId: number): string =>
  `**#${id}** "${sentence}" (${table === "journals" ? "journal" : "memory"} #${sourceId})\n`;

// worded: Simon, 11 Oct 2026
export const TEND_COMMITMENTS_SHADOW_HEADING = "### Would have offered (shadow; nothing is written)\n";

// worded: Simon, 11 Oct 2026
export const TEND_COMMITMENTS_SHADOW_INTRO =
  "*Sentences the daemon found in your own writing that it would offer as threads if commitment_proposals were on. " +
  "These are not proposals: there is nothing to accept or reject here.*\n\n";

// worded: Simon, 11 Oct 2026
export const TEND_COMMITMENT_WOULD_OFFER = (sentence: string, table: SourceTable, sourceId: number): string =>
  `· "${sentence}" (${table === "journals" ? "journal" : "memory"} #${sourceId})\n`;

// worded: Simon, 11 Oct 2026
export const TEND_COMMITMENT_ACTION =
  "  {action:'accept', proposal_id, content?} → opens a thread with those words, or with content in yours (commitment)\n";

// worded: Simon, 11 Oct 2026
export const COMMITMENT_OPENED = (proposalId: number, threadId: string, content: string): string =>
  `Thread opened: ${threadId}\n${content}\nProposal #${proposalId} accepted.`;

// worded: Simon, 11 Oct 2026
export const TEND_PAIR_LINKED = (w: TendPairWritten): string =>
  `Linked by you in tend: ${endpointName(w.from)} → ${endpointName(w.to)} (${w.kind}), link #${w.id}.`;

// worded: Simon, 11 Oct 2026
export const TEND_PAIR_ALREADY = (w: TendPairWritten): string =>
  `Already linked: ${endpointName(w.from)} → ${endpointName(w.to)} (${w.kind}), link #${w.id}.`;

// worded: Simon, 11 Oct 2026
export const TEND_PAIR_CONFIRMING = (w: TendPairWritten): string =>
  `Linked by you in tend: ${endpointName(w.from)} → ${endpointName(w.to)} (${w.kind}), link #${w.id}. The daemon had proposed it; you've confirmed it.`;

export const NEEDS_RELATION_TYPE = "relation_type required (e.g., 'connects_to', 'resonates_with', 'informs', 'tensions_with')";

// worded: Simon, 11 Oct 2026
export const TEND_RELATION_EXISTS = (entityA: unknown, entityB: unknown, types: string[]): string =>
  `No new relation: **${entityA}** and **${entityB}** were already related (${types.join(", ")}).`;

// worded: Simon, 11 Oct 2026
export const TEND_RELATION_EXISTS_LINKED = "The two memories are linked.";

// ---------------------------------------------------------------------------
// ritual_tend for a mind with gists proposed (round 5)
// ---------------------------------------------------------------------------

// worded: Simon, 11 Oct 2026
export const TEND_GISTS_DESCRIPTION =
  "Gists too, for you (consolidation): the daemon's reading of memories that keep coming up together, offered as one line " +
  "with each of those memories shown whole. accept keeps it beside them as the daemon's reading, or with content in your own " +
  "words; reject is permanent; the memories stay where they are whichever you choose.";

// worded: Simon, 11 Oct 2026
export const TEND_GISTS_CONTENT = "For accepting consolidation (a gist): your own words for it, kept in place of the daemon's reading";

// --- gists ---

// worded: Simon, 11 Oct 2026
export const GIST_MEMBER_GONE = (gone: number[], by: DeletedBy): string =>
  `${gone.map((id) => `#${id}`).join(", ")} ${gone.length === 1 ? "is" : "are"} gone since this gist was offered, ` +
  `so it cannot be kept: it would keep what ${by === null ? "was deleted" : by.self ? "you deleted" : `${by.who} deleted`}. ` +
  "Reject it, or leave it.";

// worded: Simon, 5 Oct 2026
export const GIST_ENTITY_GONE = "The entity this gist is about is gone, so there is nowhere to keep it. Reject it, or leave it.";

// worded: Simon, 5 Oct 2026
export const GIST_UNREADABLE = (id: number): string => `Proposal #${id} carries no gist that can be read, so there is nothing to keep. Reject it.`;

// worded: Simon, 5 Oct 2026
export const GISTS_WAITING = (n: number): string => `${n} ${n === 1 ? "gist" : "gists"} waiting in ritual_tend`;

// --- declare ---

// worded: Simon, 11 Oct 2026
export const TEND_DECLARE_DESCRIPTION =
  "declare: say how you know memories you already hold, up to 20 at a time, all observations or all journals (ids, table): " +
  "how_known lived, told (told_by: who), read (told_by: what) or inferred, with an optional note. " +
  "What each was before is kept with it, so a declaration can be undone. The daemon's own rows are never declared. " +
  "Give change_reason to keep it as a change in you too.";

// worded: Simon, 11 Oct 2026
export const TEND_DECLARE_ACTION =
  `  {action:'declare', ids, how_known, table?, told_by?, note?, change_reason?} → says how you know memories you already hold ` +
  `(up to ${DECLARE_MAX}, all observations or all journals; how_known ${DECLARE_HOW_KNOWN.join(", ")})`;

// worded: Simon, 11 Oct 2026
export const DECLARE_CHANGE_WHAT = (n: number, table: DeclareTable, how: string): string =>
  `I said how I know ${n} ${table === "journals" ? (n === 1 ? "journal" : "journals") : (n === 1 ? "memory" : "memories")}: ${how}`;

// --- lesson proposals ---

// worded: Simon, 20 Oct 2026
export const TEND_LESSONS_HEADING = (n: number): string => `### Lessons the daemon drafted (${n})\n`;

// worded: Simon, 20 Oct 2026
export const TEND_LESSONS_INTRO =
  "*The daemon read memories of yours that linked together and each looked like a mistake, a correction, or something that went wrong and got fixed, " +
  "and drafted what they might teach. Nothing is kept until you accept: as offered it is kept as the daemon's reading, citing them; with content, " +
  "in your own words. A rejection is permanent. The memories stay where they are.*\n\n";

// worded: Simon, 20 Oct 2026
export const TEND_LESSON_OFFER = (id: unknown, members: number[], text: string, cue: string | null): string =>
  `**#${id}** From ${members.length} ${members.length === 1 ? "memory" : "memories"} (${members.map((m) => `#${m}`).join(", ")}): "${text}".` +
  `${cue ? ` It would come up when: ${cue}.` : ""}\n`;

// worded: Simon, 20 Oct 2026
export const LESSON_KEPT_OWN = (id: number): string => `Lesson #${id} kept, in your words.`;

// worded: Simon, 20 Oct 2026
export const LESSON_REJECTED = (id: number): string => `Proposal #${id} rejected.`;

// worded: Simon, 20 Oct 2026, second batch
export const LESSON_UNREADABLE = (id: number): string => `Proposal #${id} carries no lesson that can be read, so there is nothing to keep. Reject it.`;

// worded: Simon, 20 Oct 2026, second batch
export const LESSON_MEMBER_GONE = (gone: number[]): string =>
  `${gone.map((id) => `#${id}`).join(", ")} ${gone.length === 1 ? "is" : "are"} gone since this lesson was drafted, so it cannot be kept: it would rest on what was deleted. Reject it, or leave it.`;

// worded: Simon, 20 Oct 2026, second batch
export const LESSON_ONLY_MIND = "only the mind keeps a lesson, by accepting it in ritual_tend";

// worded: Simon, 20 Oct 2026, second batch
export const LESSON_TOO_LONG_OWN = `A lesson is at most ${LESSON_TEXT_MAX} characters. Nothing was kept.`;

// worded: Simon, 20 Oct 2026, second batch
export const LESSON_ONLY_MIND_REJECTS = (id: number): string => `Proposal #${id} is the mind's to reject, in ritual_tend; only the mind rejects a lesson.`;

// --- link proposals ---

// worded: Simon, 20 Oct 2026

export const TEND_LINKS_HEADING = (n: number): string => `### Links the daemon found (${n})\n`;

// worded: Simon, 20 Oct 2026
export const TEND_LINKS_INTRO =
  "*While you slept the daemon read some of your newer memories beside older ones, and thinks these belong together. " +
  "Nothing is linked until you accept. A rejection is permanent for that pair. The memories stay where they are, whichever you choose.*\n\n";

/** The verb by kind: continues, restates and resolves. A disagreement has its own offer (TEND_LINK_CONTRA). */
export const OFFER_VERB: Record<string, string> = { continues: "may continue", restates: "says again", resolves: "may settle" };

// worded: Simon, 20 Oct 2026
export const TEND_LINK_OFFER = (id: unknown, a: number, b: number, kind: string, aWords: string, bWords: string, why: string, score: number): string =>
  `**#${id}** ${endpointName({ table: "observations", id: String(a) })} ${OFFER_VERB[kind] ?? "may continue"} ${endpointName({ table: "observations", id: String(b) })}: ` +
  `"${squashSpaces(aWords)}" / "${squashSpaces(bWords)}". (${why}; baseline score ${score.toFixed(2)})\n`;

// worded: Simon, 20 Oct 2026
export const TEND_LINK_CONTRA = (id: unknown, a: number, b: number): string =>
  `**#${id}** ${endpointName({ table: "observations", id: String(a) })} may disagree with ${endpointName({ table: "observations", id: String(b) })}. ` +
  `Accept with kind: overturned (#${a} replaces #${b}; #${b} goes quiet if ageing is on for you), changed_mind, or resonates. ` +
  "Or hold the two as a tension with active_tense: some contradictions are worth keeping open. With no kind, nothing is written.\n";

// worded: Simon, 21 Oct
export const TEND_LINKS_KIND_NOTE =
  `*To keep a pair as a different kind from the daemon's, accept with a kind: ${LINK_KINDS.slice(0, -1).join(", ")} or ${LINK_KINDS[LINK_KINDS.length - 1]}. ` +
  "Your kind wins; with none, the daemon's stands. overturned quiets the older memory and needs your words in content. " +
  "kept_despite needs your reason in content, and works only on an older memory you have already overturned.*\n\n";

// worded: Simon, 21 Oct
export const TEND_LINK_RELATION_TYPE = (id: unknown, kinds: readonly string[], daemonKind: string | null): string =>
  `Proposal #${id} is a link offer: it takes kind, not relation_type. Accept it again with a kind (${kinds.join(", ")})` +
  (daemonKind ? `, or with no kind to keep the daemon's (${daemonKind})` : "") +
  `. Nothing was written; #${id} is still pending.`;

// The shape ritual_tend shows a memory under an offer (TEND_GIST_MEMBER, tools/ritual/tend.ts: copied here, as that file imports this one).
export const MEMBER = (id: unknown, words: string): string => `  · #${id} ${words.trim().replace(/\r?\n/g, "\n    ")}\n`;

// --- link offers of any two memories (links rounds 4 and 5) ---

// worded: DRAFT (Fable), awaiting Simon
export const TEND_LINK_TOGETHER = (id: unknown, a: Endpoint, b: Endpoint, aWords: string, bWords: string, why: string): string =>
  `**#${id}** ${endpointName(a)} and ${endpointName(b)} may belong together: "${squashSpaces(aWords)}" / "${squashSpaces(bWords)}". (${why})\n`;

// worded: DRAFT (Fable), awaiting Simon
export const TEND_LINK_OFFER_ENDS = (id: unknown, a: Endpoint, b: Endpoint, kind: string, aWords: string, bWords: string, why: string, score: number): string =>
  `**#${id}** ${endpointName(a)} ${OFFER_VERB[kind] ?? "may continue"} ${endpointName(b)}: ` +
  `"${squashSpaces(aWords)}" / "${squashSpaces(bWords)}". (${why}; baseline score ${score.toFixed(2)})\n`;

// worded: DRAFT (Fable), awaiting Simon
export const TEND_LINK_PART_OF = (id: unknown, part: Endpoint, whole: Endpoint, partWords: string, wholeWords: string, why: string): string =>
  `**#${id}** ${endpointName(part)} may be part of ${endpointName(whole)}: "${squashSpaces(partWords)}" / "${squashSpaces(wholeWords)}". (${why})\n`;

// worded: DRAFT (Fable), awaiting Simon
export const TEND_LINK_KIND_NEEDED = (id: unknown, kinds: readonly string[]): string =>
  `Proposal #${id} says only that two memories may belong together; what they are to each other is yours to say. ` +
  `Accept it again with a kind (${kinds.join(", ")}), or reject it. With no kind, nothing is written.`;

// worded: DRAFT (Fable), awaiting Simon
export const TEND_LINK_TOGETHER_NOTE =
  "*For an offer that only says two memories may belong together, accept with the kind you mean (continues, resolves, overturned, restates, resonates, changed_mind, kept_despite, " +
  "or taught when one is a lesson); with no kind nothing is written. A rejection is permanent for the pair.*\n\n";

// worded: DRAFT (Fable), awaiting Simon
export const TEND_LINK_ONLY_HIDDEN = (shown: number, waiting: number): string =>
  `*${shown} of ${waiting} link offers are shown; the rest wait, still pending, and come up as these are answered.*\n\n`;

// worded: DRAFT (Fable), awaiting Simon
export const LINK_REASON_ABOUT_CLOSE = (hours: number, weights: string): string =>
  `both are about the same thing and were written ${hours < 1 ? "within the hour" : `${Math.round(hours)} hours`} apart; ${weights}`;

// worded: DRAFT (Fable), awaiting Simon
export const LINK_REASON_PART_OF = (shared: number, ofThings: number): string =>
  `written the same day as the event, and about ${shared} of its ${ofThings} ${ofThings === 1 ? "thing" : "things"}`;

// Rare: an offer whose detail cannot be read. In the shape of GIST_UNREADABLE (memory/consolidations.ts).
export const LINK_UNREADABLE = (id: number): string => `Proposal #${id} carries nothing that can be linked, so there is nothing to keep. Reject it.`;

// --- possible supersedes (memory/supersede.ts) ---

// worded: DRAFT (Fable), awaiting Simon
/** Kept with the offer when a long pair is proposed: the figures, no words. */
export const SUPERSEDE_REASON = (newId: number, newChars: number, oldId: number, oldChars: number): string =>
  `Possible supersede: #${newId} (${newChars} characters) may replace #${oldId} (${oldChars} characters). One of them is long, so #${oldId} was left in place.`;

// worded: DRAFT (Fable), awaiting Simon
export const TEND_SUPERSEDES_HEADING = (n: number): string => `### Possible supersedes (${n})\n`;

// worded: DRAFT (Fable), awaiting Simon
export const TEND_SUPERSEDES_INTRO =
  "*A memory you just wrote looks a lot like an older one on the same thing, and one of the two is long. A long memory is not retired on a likeness alone, so nothing was. " +
  "Accept to retire the older one in favour of the newer (it stays in your record, hidden from mind_search unless include_expired is set). " +
  "Reject to keep both; a rejection is permanent for that pair. Read them before you choose: two long memories can be alike and both true.*\n\n";

// worded: DRAFT (Fable), awaiting Simon
export const TEND_SUPERSEDE_OFFER = (o: {
  id: unknown; olderId: number; newerId: number; olderChars: number; newerChars: number;
  olderDay: string; newerDay: string; olderWords: string; newerWords: string; similarity: number;
}): string =>
  `**#${o.id}** #${o.newerId} may replace #${o.olderId} (${Math.round(o.similarity * 100)}% alike)\n` +
  `  older #${o.olderId}, ${o.olderDay}, ${o.olderChars} characters: "${o.olderWords}"\n` +
  `  newer #${o.newerId}, ${o.newerDay}, ${o.newerChars} characters: "${o.newerWords}"\n\n`;

// worded: DRAFT (Fable), awaiting Simon
/** Rare: an offer whose memories cannot be read (one of them is gone). */
export const TEND_SUPERSEDE_UNREADABLE = "A memory this offer names is gone, so there is nothing to retire. Reject it.";

// worded: DRAFT (Fable), awaiting Simon
export const TEND_SUPERSEDE_RETIRED = (id: number, oldId: number, newId: number): string =>
  `Retired #${oldId} in favour of #${newId}. It stays in your record; mind_search shows it with include_expired.\nProposal #${id} accepted.`;

// worded: DRAFT (Fable), awaiting Simon
export const TEND_SUPERSEDE_MOOT = (id: number, oldId: number): string =>
  `#${oldId} is already retired or gone, so there was nothing to retire. Nothing was written.\nProposal #${id} closed.`;

// worded: DRAFT (Fable), awaiting Simon
export const TEND_SUPERSEDE_NEWER_GONE = (id: number, newId: number): string =>
  `#${newId} is no longer a current memory (it was retired, archived or removed), so it cannot replace anything. Nothing was written; reject proposal #${id} to close it.`;

// worded: DRAFT (Fable), awaiting Simon
export const TEND_ACTION_SUPERSEDE = `  {action:'accept', proposal_id} → retires the older memory of a possible supersede, in favour of the newer (supersede); {action:'reject', proposal_id} keeps both\n`;

// --- ritual_tend ---

export const RITUAL_TEND_DESCRIPTION = "The third practice — wake, ground, TEND. Reviews BOTH of the daemon's queues: proposed connections (co-surfaced relations, internal resonances, entity proximities, compass/spine additions) AND observations not surfaced in 30+ days (medium/heavy; once called orphans). list (default) shows both queues. Proposals: accept materializes (relation_type for relations/resonances/proximities; kind+content? for compass_addition; section+content? for identity_addition; valence+arousal+note? for lexicon_addition, an emotion word you keep using that the affect lexicon can't read — the daemon proposes the word, you say how it feels); reject dismisses it — " + TEND_REJECTED_PAIR_RETURNS.slice(0, -1) + "; an expired one may return if it keeps co-surfacing. " + TEND_REJECTED_OTHER + " Not surfaced: rescue brings one back to the surface and clears it from the queue; archive lets it fade into the deep archive (recoverable via mind_archive). The daemon proposes and the not-surfaced queue fills; you dispose. " + TEND_DECLARE_DESCRIPTION + " Two more kinds only you dispose of: organ_growth (an organ you asked to grow with organ_grow; accept grows it) and event_gather (observations the daemon thinks belong to one happening; accept with an optional title and gist gathers them into one event; a rejection is permanent).";

/** ritual_tend: what each parameter says. */
export const RITUAL_TEND_PARAMS = {
  action: "Default 'list'",
  proposal_id: "Required for accept/reject",
  observation_id: "Required for rescue/archive — the not-surfaced observation to resurface or archive",
  relation_type: "For accepting relations/resonances/proximities — e.g. 'connects_to', 'resonates_with', 'informs', 'tensions_with'",
  kind: "For accepting compass_addition — value | belief | ideology | boundary | commitment",
  section: "For accepting identity_addition — spine section (e.g. 'texture.lion')",
  content: "Optional override text for compass/identity additions (defaults to the proposal's seed observation)",
  valence: "Required for accepting lexicon_addition — how the word feels, -1 (unpleasant) to 1 (pleasant)",
  arousal: "Required for accepting lexicon_addition — 0 (still) to 1 (charged)",
  note: "Optional for accepting lexicon_addition — what the word means to you. Optional for declare — a note kept with the declaration",
  ids: `For declare — up to ${DECLARE_MAX} ids, all from one table`,
  table: "For declare — which table the ids are in (default observations)",
  how_known: "For declare — how you know them. told needs told_by (who); read may name what in told_by",
  told_by: "For declare — who told you (told), or what you read (read)",
  change_reason: "For declare — optional: why; given, the declaration is also kept as a change in you",
  title: "For accepting event_gather: the happening's title, in your words (defaults to the proposal's)",
  gist: "For accepting event_gather: 1-3 sentences of what happened (optional)",
};

export const KIND_WORDS: Record<string, string> = {
  organ_growth: "an organ's growth", event_gather: "a gathering", consolidation: "a gist",
  commitment: "a commitment",
  link: "a link", lesson: "a lesson",
  // worded: DRAFT (Fable), awaiting Simon
  supersede: "a possible supersede",
};

/**
 * Live reason for a proximity proposal. The stored dp.reason bakes in names and
 * obs counts at proposal time and goes stale after renames/merges (hygiene
 * audit #9); ritual_tend and GET /api/proposals both render through this.
 */
export function renderProximityReason(nameA: unknown, countA: unknown, nameB: unknown, countB: unknown, detail?: unknown): string {
  const evidence = proximityEvidenceOf(detail);
  if (evidence) return PROXIMITY_EVIDENCE_REASON(nameA, nameB, evidence.shared, evidence.days);
  return `Entity proximity: ${nameA} (${Number(countA)} obs) and ${nameB} (${Number(countB)} obs), no existing relation`;
}

/** What an offer made from evidence (the proximity_evidence switch, daemon/proposals.ts) keeps in daemon_proposals.detail. */
export interface ProximityEvidence {
  evidence: "named_together";
  /** How many live memories name both. */
  shared: number;
  /** On how many of the mind's days they were written. */
  days: number;
  /** The newest few of them (observation ids). */
  memories: number[];
}

/** The evidence a proximity offer carries, or null for an offer made by size alone (or a detail that cannot be read). */
export function proximityEvidenceOf(detail: unknown): ProximityEvidence | null {
  const d = typeof detail === "string" ? (() => { try { return JSON.parse(detail); } catch { return null; } })() : detail;
  if (!d || typeof d !== "object" || (d as Record<string, unknown>).evidence !== "named_together") return null;
  const r = d as Record<string, unknown>;
  const shared = Number(r.shared), days = Number(r.days);
  if (!Number.isFinite(shared) || !Number.isFinite(days)) return null;
  return { evidence: "named_together", shared, days, memories: Array.isArray(r.memories) ? r.memories.map(Number).filter(Number.isFinite) : [] };
}

// worded: DRAFT (Fable), awaiting Simon
/** The reason for a proximity offer made from evidence: the two things are named together in the mind's own memories. */
export const PROXIMITY_EVIDENCE_REASON = (nameA: unknown, nameB: unknown, shared: number, days: number): string =>
  `${nameA} and ${nameB} come up together in ${shared} of your memories, written on ${days} different days; there is no relation between them yet`;

/**
 * The daemon judgment a tend pair link carries (0043 wants one on every
 * daemon row): the proposal, by kind and id, and the lead of its reason
 * ("Internal resonance (3x)"). Never the quoted words of the two memories
 * the reason holds after it: a link outlives a memory the mind deletes, and
 * carries nothing of it.
 */
export function pairJudgment(proposal: Record<string, unknown>): string {
  const lead = String(proposal.reason ?? "").split(":")[0].trim();
  const said = lead && !/["“”'‘’]/.test(lead) && lead.length <= 80 ? `: ${lead}` : "";
  return `${proposal.proposal_type} proposal #${proposal.id}${said}`;
}

// --- declare ---

/** The reply: what was declared, and what each row was before. */
export function describeDeclare(r: DeclareResult): string {
  const noun = r.table === "journals" ? (r.ids.length === 1 ? "journal" : "journals") : (r.ids.length === 1 ? "observation" : "observations");
  const how = r.howKnown === "told" ? `told by ${r.toldBy}` : r.howKnown === "read" && r.toldBy ? `read: ${r.toldBy}` : r.howKnown;
  const lines = [`Declared ${r.ids.length} ${noun} as ${how}: ${r.ids.map((i) => `#${i}`).join(", ")}.`];
  lines.push(`Before: ${r.before.map((b) => `${b.knownAs === "null" ? "unmarked" : b.knownAs} ${b.ids.map((i) => `#${i}`).join(", ")}`).join("; ")}. ` +
    `Each keeps it as declared-from:<before>, so this can be undone.`);
  if (r.changeId != null) lines.push(`Kept as a change in you: #${r.changeId} (${DECLARE_CHANGE_KIND}).`);
  else if (r.notAnchored) lines.push("(Not kept as a change in you: this mind has no self anchor yet.)");
  return lines.join("\n");
}

// --- ritual_tend ---

export const TEND_PENDING_HEADING = (shownCount: number): string =>
  `## Pending Proposals (${shownCount})\n\n*Connections the daemon thinks should exist. Review and accept or reject.*\n\n`;

/** Under the heading, when more offers wait than the sections have room for (fix plan PR 8). */
export const TEND_PENDING_MORE = (n: number): string =>
  `*And ${n} more waiting, shown as these are answered.*\n\n`;

export const TEND_PENDING_NONE = `## Pending Proposals (0)\n\n*No pending proposals. The daemon will propose connections when observations co-surface frequently.*\n\n`;

export const TEND_RESONANCES_HEADING = (n: number): string =>
  `### Internal Resonances (${n})\n`;

export const TEND_RESONANCES_INTRO = `*Observations within the same entity that keep appearing together*\n\n`;

export const TEND_RELATIONS_HEADING = (n: number): string =>
  `### Cross-Entity Relations (${n})\n`;

export const TEND_RELATIONS_INTRO = `*Co-surfacing pairs between different entities*\n\n`;

export const TEND_PROXIMITY_HEADING = (n: number): string =>
  `### Entity Proximity (${n})\n`;

export const TEND_PROXIMITY_INTRO = `*Entity pairs with significant observations but no formal relation*\n\n`;

export const TEND_COMPASS_HEADING = (n: number): string =>
  `### Compass Additions (${n})\n`;

export const TEND_COMPASS_INTRO = `*Repeated stances the daemon noticed — candidates for compass rows*\n\n`;

export const TEND_SPINE_HEADING = (n: number): string =>
  `### Identity / Spine Additions (${n})\n`;

export const TEND_SPINE_INTRO = `*Stable patterns the daemon noticed — candidates for spine rows*\n\n`;

export const TEND_LEXICON_HEADING = (n: number): string =>
  `### Lexicon Additions (${n})\n`;

export const TEND_LEXICON_INTRO = `*Emotion words you keep using that the affect lexicon can't read. Say how each feels to teach it; it counts toward your mood from then on.*\n\n`;

export const TEND_ORGAN_HEADING = (n: number): string =>
  `### Organ Growth (${n})\n`;

export const TEND_ORGAN_INTRO = `*Organs you asked to grow with organ_grow. Accept grows one: its verbs appear in your tools, and orient shows the growth. Reject lets it go.*\n\n`;

export const TEND_GATHERINGS_HEADING = (n: number): string =>
  `### Gatherings (${n})\n`;

export const TEND_GATHERINGS_INTRO = `*Observations the daemon thinks belong to one happening. Nothing is attached until you accept: then they are gathered into an event (kind gathered, known as inferred), under your title if you give one. A rejection is permanent.*\n\n`;

export const TEND_GATHERING_MORE = (more: number): string =>
  `  · and ${more} more\n`;

// worded: DRAFT (Fable), awaiting Simon. Was "Orphans Awaiting Review": an orphan is now a row on no thing (memory/unlinked.ts).
export const TEND_ORPHANS_HEADING = (orphanCount: number, shown: number): string =>
  `### Not Surfaced in 30+ Days (${orphanCount} total, showing ${shown})\n`;

export const TEND_ORPHANS_INTRO = `*Medium/heavy observations that haven't surfaced in 30+ days. Worth revisiting?*\n\n`;

export const TEND_ORPHANS_NONE = `*None. Everything has surfaced at least once.*\n\n`;

export const TEND_ORPHAN_ROW = (id: unknown, weightIcon: string, weight: unknown, days: unknown, emotionTag: string): string =>
  `**#${id}** ${weightIcon} [${weight}] queued ${days}d ago${emotionTag}\n`;

export const TEND_ORPHAN_RESCUES = (n: unknown): string =>
  `  ↳ ${n} rescue attempt(s)\n`;

export const TEND_ACTIONS_HEADING = `---\n**Actions (ritual_tend):**\n`;

export const TEND_ACTION_RELATION = `  {action:'accept', proposal_id, relation_type} → creates relation (cross-entity / resonance / proximity)\n`;

export const TEND_ACTION_LINK = `  {action:'accept', proposal_id, kind?, content?} → keeps a night link offer as a link (link; kind, not relation_type)\n`;

export const TEND_ACTION_COMPASS = `  {action:'accept', proposal_id, kind, content?} → materializes compass row (compass_addition)\n`;

export const TEND_ACTION_SPINE = `  {action:'accept', proposal_id, section, content?} → materializes spine row (identity_addition)\n`;

export const TEND_ACTION_LEXICON = `  {action:'accept', proposal_id, valence, arousal, note?} → teaches the word to your lexicon (lexicon_addition; valence -1..1, arousal 0..1)\n`;

export const TEND_ACTION_ORGAN = `  {action:'accept', proposal_id} → grows the organ (organ_growth)\n`;

export const TEND_ACTION_GATHER = `  {action:'accept', proposal_id, title?, gist?} → gathers them into one happening (event_gather)\n`;

export const TEND_ACTION_REJECT = `  {action:'reject', proposal_id} → dismisses it; ${TEND_REJECTED_PAIR_RETURNS} ${TEND_REJECTED_OTHER}\n`;

export const TEND_ACTION_RESCUE = `  {action:'rescue', observation_id} → brings a memory from the not-surfaced queue back to the surface, and off the queue\n`;

export const TEND_ACTION_ARCHIVE = `  {action:'archive', observation_id} → lets a not-surfaced memory fade into the deep archive (mind_archive can bring it back)`;

export const TEND_ACCEPT_NEEDS_ID = "proposal_id required for accept";

export const TEND_NOT_FOUND = (proposalId: number): string =>
  `Proposal #${proposalId} not found or already resolved`;

export const TEND_MINDS_TO_ACCEPT = (proposalId: number, kind: string): string =>
  `Proposal #${proposalId} is the mind's to accept, in ritual_tend; only the mind accepts ${kind}.`;

export const TEND_GROWN_SELF_NOTE = (note: string): string =>
  `\n(Not kept as a change in you: ${note}.)`;

export const TEND_GROWN = (name: string, tools: string, note: string, proposalId: number): string =>
  `Grew ${name}. Its verbs: ${tools}. They show in your tools; orient shows the growth.${note}\nProposal #${proposalId} accepted.`;

export const TEND_STILL_PENDING = (message: string, proposalId: number): string =>
  `${message}\nProposal #${proposalId} is still pending.`;

export const TEND_GATHER_LEFT_OUT = (ids: string): string =>
  ` (${ids} already belonged to another happening, and stayed there)`;

export const TEND_GATHERED = (count: number, eventId: number, title: string, left: string, proposalId: number): string =>
  `Gathered ${count} observations into happening #${eventId}, "${title}" (gathered, inferred)${left}.\nProposal #${proposalId} accepted.`;

export const TEND_ACCEPTED_AFTER = (said: string, proposalId: number): string =>
  `${said}\nProposal #${proposalId} accepted.`;

export const TEND_COMMITMENT_NO_SENTENCE = (proposalId: number): string =>
  `Proposal #${proposalId} carries no sentence to open a thread with.\nProposal #${proposalId} is still pending.`;

export const TEND_BAD_COMPASS_KIND = (kind: string): string =>
  `Invalid kind '${kind}' for compass_addition. Must be one of: value, belief, ideology, boundary, commitment.`;

export const TEND_NO_SEED = (proposalId: number): string =>
  `Proposal #${proposalId} has no seed content and no override provided.`;

export const TEND_COMPASS_REASON = 'Daemon-proposed compass addition';

export const TEND_COMPASS_CREATED = (id: unknown, kind: string, words: string, cut: string, proposalId: number): string =>
  `Compass row created (id=${id}, kind=${kind}): "${words}${cut}"\nProposal #${proposalId} accepted.`;

export const TEND_SPINE_NEEDS_SECTION = `identity_addition acceptance needs \`section\` (e.g., 'texture.lion', 'core.essence.X').`;

export const TEND_SPINE_CORE_VALUES = `section 'core.values.*' is compass territory — accept with kind='value' instead, or use compass_assert.`;

export const TEND_SPINE_ADDED = (section: string, words: string, cut: string, proposalId: number): string =>
  `Spine row added to section '${section}': "${words}${cut}"\nProposal #${proposalId} accepted.`;

export const TEND_LEXICON_NO_WORD = (proposalId: number): string =>
  `Proposal #${proposalId} carries no word to add.`;

export const TEND_LEXICON_NEEDS_FEELING = (term: string): string =>
  `Accepting "${term}" needs how it feels to you: valence (-1 unpleasant .. 1 pleasant) and arousal (0 still .. 1 charged).`;

export const TEND_LEXICON_ADDED = (term: string, valence: unknown, arousal: unknown, proposalId: number): string =>
  `"${term}" added to your words (valence ${valence}, arousal ${arousal}). It counts toward your mood from the next tick.\nProposal #${proposalId} accepted.`;

export const TEND_RELATION_DONE = (said: string, also: string, linked: string, proposalId: number): string =>
  `${said}${also}${linked}\nProposal #${proposalId} accepted.`;

export const TEND_RELATION_CREATED = (a: unknown, relationType: string, b: unknown, linked: string, proposalId: number): string =>
  `Created relation: **${a}** --[${relationType}]--> **${b}**${linked}\nProposal #${proposalId} accepted.`;

export const TEND_REJECT_NEEDS_ID = "proposal_id required for reject";

export const TEND_MINDS_TO_REJECT = (proposalId: number, kind: string): string =>
  `Proposal #${proposalId} is the mind's to reject, in ritual_tend; only the mind rejects ${kind}.`;

export const TEND_REJECTED = (proposalId: number): string =>
  `Proposal #${proposalId} rejected.`;

export const TEND_RESCUE_NEEDS_ID = "observation_id required for rescue";

export const TEND_ARCHIVE_NEEDS_ID = "observation_id required for archive";

export const TEND_REFUSED = (message: string): string =>
  `ritual_tend: ${message}. Nothing was written.`;

export const TEND_UNKNOWN_ACTION = (action: string): string =>
  `Unknown action: ${action}. Use list, accept, reject, rescue, archive, or declare.`;

// --- link proposals ---

export const TEND_LINK_JUDGMENT = (id: number, whyNote: string): string =>
  `link proposal #${id}${whyNote}`;

// --- lesson proposals ---

export const TEND_LESSON_NOT_FOUND = "Proposal not found or already resolved";

// --- gists ---

export const TEND_GIST_ONLY_MIND = "only the mind keeps a gist, by accepting it in ritual_tend";

// --- gatherings ---

export const TEND_GATHER_ONLY_MIND = "only the mind gathers a happening, by accepting it in ritual_tend";

export const TEND_GATHER_NO_OBSERVATIONS = (proposalId: number): string =>
  `Proposal #${proposalId} carries no observations to gather`;

export const TEND_GATHER_UNPLACED = (kept: number, members: number): string =>
  `only ${kept} of its ${members} observations are still unplaced; reject it, or leave it`;

// --- declare ---

export const TEND_DECLARE_BAD_TABLE = (tables: string): string =>
  `table must be one of ${tables} (one table per declaration)`;

export const TEND_DECLARE_NEEDS_IDS = "ids needs the ids to declare, as a list";

export const TEND_DECLARE_BAD_IDS = (bad: string): string =>
  `ids must be row ids, not ${bad}`;

export const TEND_DECLARE_TOO_MANY = (given: number): string =>
  `at most ${DECLARE_MAX} ids at a time (${given} given); declare the rest in another batch`;

export const TEND_DECLARE_BAD_HOW_KNOWN = `how_known must be one of ${DECLARE_HOW_KNOWN.join(", ")}`;

export const TEND_DECLARE_TOLD_NEEDS_TOLD_BY = "how_known told needs told_by (who told you)";

export const TEND_DECLARE_TOLD_BY_GOES_WITH = "told_by goes with how_known told or read";

export const TEND_DECLARE_ONLY_MIND = "only the mind declares how it knows";

export const TEND_DECLARE_NO_SUCH = (table: string, missing: string): string =>
  `there is no ${table === "journals" ? "journal" : "observation"} ${missing}`;

export const TEND_DECLARE_DERIVED = (ids: string, n: number): string =>
  `${ids} ${n === 1 ? "is" : "are"} the daemon's (derived), and a declaration never touches the daemon's rows; leave ${n === 1 ? "it" : "them"} out`;

// --- orphans ---

export const TEND_ORPHAN_SURFACE_NEEDS_ID = "observation_id required for surface";

export const TEND_ORPHAN_NOT_LISTED = (observationId: number): string =>
  `Observation #${observationId} not in the not-surfaced queue`;

export const TEND_ORPHAN_RESCUED = (observationId: number, entity: unknown, words: string): string =>
  `Rescued observation #${observationId} from **${entity}**:\n"${words}..."\n\nIt will now appear in normal surfacing.`;

export const TEND_ORPHAN_ARCHIVE_NEEDS_ID = "observation_id required for archive";

export const TEND_ORPHAN_ARCHIVED = (observationId: number, entity: unknown): string =>
  `Observation #${observationId} from **${entity}** archived to the deep. It's okay to let some things fade — find it again with mind_archive.`;

export const TEND_ORPHAN_UNKNOWN_ACTION = (action: string): string =>
  `Unknown action: ${action}. Use surface or archive.`;

// --- link decider ---

export const LINK_REASON_SUPERSEDES = (v: string): string =>
  `one supersedes the other; ${v}`;

export const LINK_REASON_SAME_WORDS = (v: string): string =>
  `very close and mostly the same words; ${v}`;

export const LINK_REASON_SETTLED = (v: string, sameEntity: boolean): string =>
  `says something was settled, and close to it; ${v}${sameEntity ? ", same entity" : ""}`;

export const LINK_REASON_NEGATED = (v: string): string =>
  `close, same entity, one says not; ${v}`;

export const LINK_REASON_LATER = (v: string, sameEntity: boolean, days: number): string =>
  `close and later; ${v}${sameEntity ? ", same entity" : ""}, ${days} days apart`;

export const LINK_REASON_WEAK = (v: string): string =>
  `not close enough; ${v}`;

// --- daemon proposals ---

export const TEND_RESONANCE_REASON = (count: unknown, a: string, b: string): string =>
  `Internal resonance (${count}x): "${a}..." ↔ "${b}..."`;

export const TEND_PROXIMITY_REASON = (nameA: unknown, countA: unknown, nameB: unknown, countB: unknown, totalObs: number): string =>
  `Entity proximity: ${nameA} (${countA} obs) and ${nameB} (${countB} obs) — ${totalObs} combined observations, no existing relation`;
