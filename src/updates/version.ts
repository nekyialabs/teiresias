/**
 * Versions as semver: major.minor.patch, with an optional pre-release (`-rc.1`) that sorts before the release it leads
 * to, and an optional build part (`+abc`) that never counts. Only what the update check needs: reading one, putting two
 * in order, saying whether one is a pre-release and how big a step from one to another is.
 */

export interface Version {
  major: number;
  minor: number;
  patch: number;
  /** The dot-separated pre-release identifiers, [] for a release. */
  pre: string[];
}

const PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/** The version a text names, or null when it is not a semver. */
export function parseVersion(text: string): Version | null {
  const m = PATTERN.exec(text);
  if (!m) return null;
  const numbers = [m[1], m[2], m[3]].map(Number);
  if (!numbers.every(Number.isSafeInteger)) return null;
  const pre = m[4] ? m[4].split(".") : [];
  // A numeric pre-release identifier has no leading zero (semver 2.0.0, item 9): "rc.01" is not a version.
  if (pre.some((id) => /^\d+$/.test(id) && id.length > 1 && id.startsWith("0"))) return null;
  return { major: numbers[0], minor: numbers[1], patch: numbers[2], pre };
}

export const isVersion = (text: string): boolean => parseVersion(text) !== null;

const isNumeric = (id: string): boolean => /^\d+$/.test(id);

/** Negative if a comes before b, positive if after, 0 if they are the same version (semver precedence). */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) throw new Error(`not a version: ${!x ? a : b}`);
  for (const key of ["major", "minor", "patch"] as const) {
    if (x[key] !== y[key]) return x[key] < y[key] ? -1 : 1;
  }
  // A release comes after its own pre-releases.
  if (x.pre.length === 0 || y.pre.length === 0) return x.pre.length === y.pre.length ? 0 : x.pre.length === 0 ? 1 : -1;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    if (isNumeric(p) && isNumeric(q)) return Number(p) < Number(q) ? -1 : 1;
    if (isNumeric(p) !== isNumeric(q)) return isNumeric(p) ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

export function isPrerelease(text: string): boolean {
  const v = parseVersion(text);
  return v !== null && v.pre.length > 0;
}

export type UpdateKind = "patch" | "minor" | "major";

/**
 * How big the step from `from` to `to` is, by the first number that differs. With nothing to compare against it goes by
 * the shape of the number: x.0.0 is a major, x.y.0 a minor, anything else a patch.
 */
export function kindOfStep(from: string | null, to: string): UpdateKind {
  const t = parseVersion(to);
  if (!t) throw new Error(`not a version: ${to}`);
  const f = from === null ? null : parseVersion(from);
  if (!f) return t.minor === 0 && t.patch === 0 ? "major" : t.patch === 0 ? "minor" : "patch";
  if (t.major !== f.major) return "major";
  if (t.minor !== f.minor) return "minor";
  return "patch";
}
