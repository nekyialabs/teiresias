/** The number formats and the clamp the drive verbs share. */

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const fmt = (n: number) => n.toFixed(2);
export const fmtDelta = (n: number) => `${n >= 0 ? "+" : ""}${n.toFixed(2)}`;
