/**
 * A small keep-for-a-while cache: one owner for what five modules wrote by
 * hand (Phase 2 D1, item 4) as `known && Date.now() - known.at < MS`.
 *
 * Per key, each value is kept `ttlMs` from when it was set, on the same clock
 * the tests move (Date.now). A key of `undefined` is "no mind to key on" (a
 * bare fake env without a connection string): nothing is kept and nothing is
 * read, so such a caller reads every time, as it did.
 */

/** Every memo made, so a test can forget them all at once (resetMemosForTests). */
const all = new Set<{ clear(): void }>();

export class Memo<V> {
  private readonly kept = new Map<string, { value: V; at: number }>();

  constructor(readonly ttlMs: number) {
    all.add(this);
  }

  /** The value kept for `key`, if it was set less than ttlMs ago. */
  get(key: string | undefined): V | undefined {
    if (key === undefined) return undefined;
    const known = this.kept.get(key);
    return known && Date.now() - known.at < this.ttlMs ? known.value : undefined;
  }

  /** Keep `value` for `key`, from now. A key of undefined keeps nothing. */
  set(key: string | undefined, value: V): void {
    if (key !== undefined) this.kept.set(key, { value, at: Date.now() });
  }

  /**
   * The kept value for `key`, else what `load` returns, which is then kept.
   * `fresh` skips the kept value but still keeps the new one. A load that
   * throws keeps nothing and throws on.
   */
  async remember(key: string | undefined, load: () => Promise<V>, opts: { fresh?: boolean } = {}): Promise<V> {
    if (!opts.fresh) {
      const known = this.get(key);
      if (known !== undefined) return known;
    }
    const value = await load();
    this.set(key, value);
    return value;
  }

  /** Forget one key. */
  delete(key: string): void {
    this.kept.delete(key);
  }

  /** Forget everything kept. */
  clear(): void {
    this.kept.clear();
  }
}

/** Forget every memo in the process (tests that flip a switch the memos have kept). */
export function resetMemosForTests(): void {
  for (const m of all) m.clear();
}
