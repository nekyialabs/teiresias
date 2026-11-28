/**
 * How a landing's text was built, section by section.
 *
 * ritual_orient and ritual_ground draw their text in one pass, appending to a
 * single string. A SectionTrace is told, between the blocks, "the text since
 * the last close is the section called X, made from Y, showing N of M": it
 * measures the text and keeps the note. It never touches the text, so a
 * landing's words are the same with a trace or without one.
 *
 * The notes go two places: the dashboard's Landing preview (a landing made
 * without being counted, tools/ritual/preview.ts) and the landing log (a real
 * landing keeps what it handed the mind, memory/landing-log.ts). They are
 * about where the text came from and how much was left out, never about what
 * the text says: no memory text is in a note.
 */

/** One block of a landing's text, and how it was made. */
export interface LandingSection {
  /** A stable name for the block, for a program to match on. */
  key: string;
  /** The block's name as a person reads it. */
  name: string;
  /** What the block is made from, in a sentence. */
  from: string;
  /** How many of what there was were shown; null when the block is not a count of things. */
  shown: number | null;
  /** How many there were to show; null as for `shown`. */
  available: number | null;
  /** What was left out and why, in a sentence; null when nothing was. */
  left_out: string | null;
  /** The block's length in characters. */
  chars: number;
}

/** A block that was not in the text, and why. */
export interface NotShown {
  name: string;
  why: string;
}

/** What a block says about itself when it is closed. */
export interface SectionNote {
  key: string;
  name: string;
  from: string;
  shown?: number | null;
  available?: number | null;
  left_out?: string | null;
}

export class SectionTrace {
  readonly sections: LandingSection[] = [];
  readonly notShown: NotShown[] = [];
  /** The rows the text names or quotes, as 'table:id' (memory/landing-log.ts keeps them, so a delete can reach the copy). */
  readonly cited = new Set<string>();
  private mark = 0;

  /**
   * Close the block that ends where `text` ends now. A block with no text is not a section (say
   * why with `absent` when that is worth saying); the text since the last close is what it holds.
   */
  close(text: string, note: SectionNote): void {
    const chars = text.length - this.mark;
    this.mark = text.length;
    if (chars <= 0) return;
    this.sections.push({
      key: note.key,
      name: note.name,
      from: note.from,
      shown: note.shown ?? null,
      available: note.available ?? null,
      left_out: note.left_out ?? null,
      chars,
    });
  }

  /** Say that the text names or quotes this row. */
  cite(table: string, id: string | number): void {
    this.cited.add(`${table}:${id}`);
  }

  /** Say that a block is not in the text, and why. */
  absent(name: string, why: string): void {
    this.notShown.push({ name, why });
  }
}

/** The size of a text in characters, and a rough size in tokens (four characters to one), for a person to judge by. */
export function sizeOf(text: string): { chars: number; approx_tokens: number } {
  return { chars: text.length, approx_tokens: Math.round(text.length / 4) };
}
