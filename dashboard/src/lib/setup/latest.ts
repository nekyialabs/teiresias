/**
 * "The last word wins" for the guide's state. The page asks the server where the guide has got to (GET
 * /api/admin/setup) and also takes the state an answer already carries (the end of the guide, a mark made). An ask that
 * was made before such an answer, and comes back after it, would put the older state back (and could reopen a guide
 * that has just been finished). Each ask takes a ticket; taking an answer by hand cancels every ticket handed out
 * before it, and a later ask is current again.
 *
 * Pure (tests/dashboard-setup.test.ts).
 */

export class Latest {
  private n = 0;

  /** A new ask is made: its ticket, current until something newer happens. */
  begin(): number {
    this.n += 1;
    return this.n;
  }

  /** An answer was taken by hand: every ask before it is out of date. */
  invalidate(): void {
    this.n += 1;
  }

  isCurrent(ticket: number): boolean {
    return ticket === this.n;
  }
}
