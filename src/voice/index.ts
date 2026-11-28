/**
 * The voice of the Mind: every sentence it says to a mind, and to the person
 * reading over a mind's shoulder, in one place.
 *
 * One file for each tool area (orient, ground, memory, tend, links, lessons,
 * threads, drives, compass, predict, weather, dreams, night, health, receipts,
 * names, and the rest). A file holds the sentences of its tools as constants
 * (a sentence with nothing in it) and as functions (a sentence with values in
 * it, written as the template with the values as parameters). The tools
 * import what they say; they decide when to say it and with what.
 *
 * Why one place: so the wording can be read, reviewed and translated without
 * reading the code, and so the code reads as logic.
 *
 * Rules a voice file keeps:
 *   - It imports only shared/constants, shared/text, shared/time and other
 *     voice files (and types, which are erased). A tool imports its voice; the
 *     voice never imports a tool, or the two load into each other and a
 *     constant is read before it exists.
 *   - A sentence is moved whole and byte for byte; a newline inside it is the
 *     escape, so nothing is reindented into it.
 *   - Pure layout stays in the code: newlines between lines, joining a list,
 *     padding, a bar of block characters.
 *   - Each sentence says whose words it is, on the line above it:
 *       // worded: Simon, 11 Oct 2026
 *       // worded: DRAFT (Fable), awaiting Simon
 *     (see AUTHORSHIP.md). A sentence with no marker has no recorded author.
 *
 * Import from the area file you need. This file exports nothing.
 */
export {};
