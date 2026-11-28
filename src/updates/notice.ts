/**
 * What a mind's landing may know about updates: that one waits, which, and a few words of what it brings. Nothing else.
 * This is the whole of what the mind-facing code (src/tools) is given: a read-only view, with no way to look, to skip, or to
 * start anything. The admin routes and the daily look use the full object (src/updates/updates.ts) on `env.UPDATES`, which
 * the router takes away from every request that is not for the house (src/index.ts).
 */
export interface WaitingUpdate {
  version: string;
  /** The version the house runs now. */
  from: string;
  kind: string;
  notes: string[];
  /** Database changes it brings, per mind. */
  migrations: number;
}

/** An update the house took since a mind last landed. */
export interface UpdatedNotice {
  version: string;
  from: string;
  notes: string[];
}

export interface UpdateNotice {
  /** The update that waits and has not been skipped, or null. */
  waitingForLanding(): WaitingUpdate | null;
  /** The update the house took lately, if this mind has not been told of it yet (reads; does not mark). */
  updatedForLanding(slug: string): UpdatedNotice | null;
  /** This mind has been told: it is not told again. The only thing a mind's side can write, and it is only that it was told. */
  toldAboutUpdate(slug: string): void;
}
