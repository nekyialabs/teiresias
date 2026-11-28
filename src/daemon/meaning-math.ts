/**
 * The arithmetic of the Meaning projection (daemon/meaning.ts), with no
 * database and no I/O: principal components by subspace iteration, an
 * orthogonal Procrustes alignment in two dimensions, and k-means with a
 * silhouette to choose k. No dependency, no randomness that is not seeded:
 * the same numbers in give the same numbers out, to the last bit.
 *
 * The long loops are async and breathe now and then, so a night's work on
 * twenty thousand memories never holds the event loop for long enough to
 * starve the tick lock's heartbeat (daemon/lock.ts) or the server.
 */

/** Hands the event loop back for a turn. */
export type Breathe = () => Promise<void>;

/** The default: a macrotask, so timers and I/O run. */
export const breatheNow: Breathe = () => new Promise<void>((resolve) => setImmediate(resolve));

/** How many rows a loop goes through between breaths. */
const ROWS_PER_BREATH = 512;
/** How many leading axes the iteration waits for: the two that make the plane. */
const LEAD = 2;

/** A seeded generator in [0, 1): mulberry32. Deterministic across platforms. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

/** Scale every row of `data` (n rows of d numbers) to unit length, in place. A row of zeros stays zeros. */
export function normaliseRows(data: Float32Array, n: number, d: number): void {
  for (let i = 0; i < n; i++) {
    const o = i * d;
    let s = 0;
    for (let k = 0; k < d; k++) s += data[o + k] * data[o + k];
    if (s > 0) {
      const inv = 1 / Math.sqrt(s);
      for (let k = 0; k < d; k++) data[o + k] *= inv;
    }
  }
}

// ---------------------------------------------------------------------------
// Principal components
// ---------------------------------------------------------------------------

export interface PcaOptions {
  /** Seed for the starting directions. */
  seed?: number;
  /** At most this many rounds of subspace iteration. Default 40. */
  maxIterations?: number;
  /** Stop when the plane the leading two axes span has turned by less than this (the squared sine of the angle) between rounds. Default 1e-9. */
  tolerance?: number;
  breathe?: Breathe;
}

export interface Pca {
  /** How many components there are (at most the m asked for, and never more than n or d). */
  components: number;
  /** n rows of `components` numbers: where each row sits on each principal axis. Row-major. */
  scores: Float64Array;
  /** The principal axes, unit length, in order of the variance they carry: `components` arrays of d. */
  axes: Float64Array[];
  /** The sum of squared scores along each axis (divide by n for the variance). */
  eigenvalues: number[];
  /** Each axis's share of all the variance in the data (they sum to at most 1). */
  explained: number[];
  /** How many rounds of iteration it took. */
  iterations: number;
  /** True when the leading axes had settled to the tolerance; false when it stopped at the cap. */
  converged: boolean;
}

/** Modified Gram-Schmidt, twice over for stability, on `vectors` in order. A vector that collapses is left as zeros. */
function orthonormalise(vectors: Float64Array[]): void {
  for (let j = 0; j < vectors.length; j++) {
    const v = vectors[j];
    for (let pass = 0; pass < 2; pass++) {
      for (let p = 0; p < j; p++) {
        const u = vectors[p];
        let dot = 0;
        for (let k = 0; k < v.length; k++) dot += v[k] * u[k];
        for (let k = 0; k < v.length; k++) v[k] -= dot * u[k];
      }
    }
    let norm = 0;
    for (let k = 0; k < v.length; k++) norm += v[k] * v[k];
    norm = Math.sqrt(norm);
    if (norm > 1e-300) for (let k = 0; k < v.length; k++) v[k] /= norm;
    else v.fill(0);
  }
}

/**
 * The eigenvalues and eigenvectors of a small symmetric matrix (b by b, row-major), by cyclic Jacobi
 * rotation. Sorted by eigenvalue, largest first; `vectors[j]` is the j-th eigenvector.
 */
export function symmetricEigen(matrix: Float64Array, b: number): { values: number[]; vectors: Float64Array[] } {
  const a = Float64Array.from(matrix);
  const v = new Float64Array(b * b);
  for (let i = 0; i < b; i++) v[i * b + i] = 1;
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = 0;
    for (let p = 0; p < b; p++) for (let q = p + 1; q < b; q++) off += a[p * b + q] * a[p * b + q];
    if (off < 1e-30) break;
    for (let p = 0; p < b; p++) {
      for (let q = p + 1; q < b; q++) {
        const apq = a[p * b + q];
        if (Math.abs(apq) < 1e-300) continue;
        const theta = (a[q * b + q] - a[p * b + p]) / (2 * apq);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < b; k++) {
          const akp = a[k * b + p];
          const akq = a[k * b + q];
          a[k * b + p] = c * akp - s * akq;
          a[k * b + q] = s * akp + c * akq;
        }
        for (let k = 0; k < b; k++) {
          const apk = a[p * b + k];
          const aqk = a[q * b + k];
          a[p * b + k] = c * apk - s * aqk;
          a[q * b + k] = s * apk + c * aqk;
        }
        for (let k = 0; k < b; k++) {
          const vkp = v[k * b + p];
          const vkq = v[k * b + q];
          v[k * b + p] = c * vkp - s * vkq;
          v[k * b + q] = s * vkp + c * vkq;
        }
      }
    }
  }
  const order = Array.from({ length: b }, (_, i) => i).sort((x, y) => a[y * b + y] - a[x * b + x] || x - y);
  return {
    values: order.map((i) => a[i * b + i]),
    vectors: order.map((i) => Float64Array.from({ length: b }, (_, k) => v[k * b + i])),
  };
}

/**
 * The top `m` principal components of `data` (n rows of d numbers, row-major): the directions in which the
 * rows vary most, and where each row sits along them.
 *
 * The method is subspace (block power) iteration on the covariance, which is never formed: each round
 * multiplies the block of directions by X and then by X-transpose, and orthonormalises. The block is a
 * little wider than m (two extra directions), which makes the first m converge faster. When the rounds
 * stop (when the plane of the leading two axes has settled, or at `maxIterations`, which `converged`
 * reports), a Rayleigh-Ritz step on the small block turns it into the true principal axes in order. The data
 * is centred in place (the mean row is subtracted): the caller's array is changed.
 *
 * An axis has no sign of its own; each is turned so that the row lying furthest along it is positive,
 * which is a fixed rule and gives the same answer for the same data (the night-to-night alignment
 * is the Procrustes step, not this).
 */
export async function pca(data: Float32Array, n: number, d: number, m: number, options: PcaOptions = {}): Promise<Pca> {
  const { seed = 1, maxIterations = 40, tolerance = 1e-9, breathe = breatheNow } = options;
  const components = Math.max(0, Math.min(m, d, n));
  if (components === 0) return { components: 0, scores: new Float64Array(0), axes: [], eigenvalues: [], explained: [], iterations: 0, converged: true };

  // Centre.
  const mean = new Float64Array(d);
  for (let i = 0; i < n; i++) {
    const o = i * d;
    for (let k = 0; k < d; k++) mean[k] += data[o + k];
  }
  for (let k = 0; k < d; k++) mean[k] /= n;
  let totalSS = 0;
  for (let i = 0; i < n; i++) {
    const o = i * d;
    for (let k = 0; k < d; k++) {
      const x = data[o + k] - mean[k];
      data[o + k] = x;
      totalSS += x * x;
    }
    if (i % ROWS_PER_BREATH === ROWS_PER_BREATH - 1) await breathe();
  }

  const b = Math.min(components + 2, d, n);
  const random = seeded(seed);
  let Q: Float64Array[] = Array.from({ length: b }, () => Float64Array.from({ length: d }, () => random() * 2 - 1));
  orthonormalise(Q);

  const Y = new Float64Array(n * b);
  /** Y = X Q. */
  const project = async (): Promise<void> => {
    for (let i = 0; i < n; i++) {
      const o = i * d;
      for (let j = 0; j < b; j++) {
        const q = Q[j];
        let s = 0;
        for (let k = 0; k < d; k++) s += data[o + k] * q[k];
        Y[i * b + j] = s;
      }
      if (i % ROWS_PER_BREATH === ROWS_PER_BREATH - 1) await breathe();
    }
  };

  /** The block's own covariance, b by b, rotated to its principal axes (Rayleigh-Ritz): needs Y = X Q. */
  const ritz = (): { values: number[]; vectors: Float64Array[] } => {
    const B = new Float64Array(b * b);
    for (let i = 0; i < n; i++) {
      for (let p = 0; p < b; p++) {
        const yp = Y[i * b + p];
        for (let q = p; q < b; q++) B[p * b + q] += yp * Y[i * b + q];
      }
    }
    for (let p = 0; p < b; p++) for (let q = 0; q < p; q++) B[p * b + q] = B[q * b + p];
    return symmetricEigen(B, b);
  };
  /** The leading `LEAD` Ritz axes in d dimensions, those that carry any variance at all. */
  const leading = (eig: { values: number[]; vectors: Float64Array[] }): Float64Array[] => {
    const out: Float64Array[] = [];
    for (let c = 0; c < Math.min(LEAD, components); c++) {
      if (!(eig.values[c] > 1e-10 * eig.values[0])) break;
      const axis = new Float64Array(d);
      for (let j = 0; j < b; j++) {
        const w = eig.vectors[c][j];
        if (w !== 0) for (let k = 0; k < d; k++) axis[k] += w * Q[j][k];
      }
      out.push(axis);
    }
    return out;
  };

  // Each round: Y = X Q, the Ritz picture of the block, and, unless the leading axes have stopped moving, Q = orth(X-transpose Y).
  // "Stopped moving" is judged on the plane's own axes (the leading two), as the angle between the subspace they span this round and last:
  // the trailing directions of the block converge more slowly and are not what the picture waits for.
  let iterations = 0;
  let converged = false;
  let previous: Float64Array[] | null = null;
  let eig: { values: number[]; vectors: Float64Array[] };
  for (;;) {
    await project();
    eig = ritz();
    const lead = leading(eig);
    if (lead.length === 0) { converged = true; break; } // nothing varies
    if (previous && previous.length === lead.length) {
      let overlap = 0;
      for (const x of previous) for (const y of lead) { let dp = 0; for (let k = 0; k < d; k++) dp += x[k] * y[k]; overlap += dp * dp; }
      if (lead.length - overlap <= tolerance) { converged = true; break; }
    }
    if (iterations >= maxIterations) break;
    previous = lead;
    // Z = X-transpose Y.
    const Z: Float64Array[] = Array.from({ length: b }, () => new Float64Array(d));
    for (let i = 0; i < n; i++) {
      const o = i * d;
      for (let j = 0; j < b; j++) {
        const c = Y[i * b + j];
        if (c === 0) continue;
        const z = Z[j];
        for (let k = 0; k < d; k++) z[k] += c * data[o + k];
      }
      if (i % ROWS_PER_BREATH === ROWS_PER_BREATH - 1) await breathe();
    }
    Q = Z;
    orthonormalise(Q);
    iterations++;
  }

  const axes: Float64Array[] = [];
  const scores = new Float64Array(n * components);
  const eigenvalues: number[] = [];
  for (let c = 0; c < components; c++) {
    const u = eig.vectors[c];
    const axis = new Float64Array(d);
    for (let j = 0; j < b; j++) {
      const w = u[j];
      if (w === 0) continue;
      const q = Q[j];
      for (let k = 0; k < d; k++) axis[k] += w * q[k];
    }
    // The sign: the row furthest along the axis is positive (the first, when two are equally far).
    let furthest = 0;
    let at = 0;
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (let j = 0; j < b; j++) s += Y[i * b + j] * u[j];
      scores[i * components + c] = s;
      if (Math.abs(s) > furthest) { furthest = Math.abs(s); at = i; }
    }
    if (scores[at * components + c] < 0) {
      for (let k = 0; k < d; k++) axis[k] = -axis[k];
      for (let i = 0; i < n; i++) scores[i * components + c] = -scores[i * components + c];
    }
    axes.push(axis);
    eigenvalues.push(Math.max(0, eig.values[c]));
  }
  return {
    components,
    scores,
    axes,
    eigenvalues,
    explained: eigenvalues.map((v) => (totalSS > 0 ? v / totalSS : 0)),
    iterations,
    converged,
  };
}

// ---------------------------------------------------------------------------
// A layout in the plane
// ---------------------------------------------------------------------------

/** The first two columns of `scores` (n rows of `width`) as n rows of (x, y). A single column gives y = 0. */
export function planeOf(scores: Float64Array, n: number, width: number): Float64Array {
  const xy = new Float64Array(n * 2);
  for (let i = 0; i < n; i++) {
    xy[i * 2] = width > 0 ? scores[i * width] : 0;
    xy[i * 2 + 1] = width > 1 ? scores[i * width + 1] : 0;
  }
  return xy;
}

/**
 * Fit a layout (n rows of x, y; its mean about the origin already) into the unit disc, in place: scaled so
 * that 99 in 100 of the points lie within radius 1, and the few beyond pulled in to radius 1 along their own
 * direction. The scale depends only on the distances from the origin, so it does not change if the layout is
 * later rotated or reflected about the origin. Roughly [-1, 1] on both axes, exactly inside it.
 */
export function fitToUnitDisc(xy: Float64Array, n: number): void {
  if (n === 0) return;
  const radii = new Float64Array(n);
  for (let i = 0; i < n; i++) radii[i] = Math.hypot(xy[i * 2], xy[i * 2 + 1]);
  const sorted = Float64Array.from(radii).sort();
  const edge = sorted[Math.min(n - 1, Math.ceil(n * 0.99) - 1)];
  if (!(edge > 0)) return;
  for (let i = 0; i < n; i++) {
    let x = xy[i * 2] / edge;
    let y = xy[i * 2 + 1] / edge;
    const r = Math.hypot(x, y);
    if (r > 1) { x /= r; y /= r; }
    xy[i * 2] = x;
    xy[i * 2 + 1] = y;
  }
}

/** A 2 by 2 orthogonal map: (x, y) -> (a x + b y, c x + d y). */
export interface Orthogonal2 {
  a: number; b: number; c: number; d: number;
  /** True when the map turns the plane over (determinant -1). */
  reflected: boolean;
  /** The angle of the rotation part, in radians (after the reflection, if there is one). */
  angle: number;
}

export const IDENTITY2: Orthogonal2 = { a: 1, b: 0, c: 0, d: 1, reflected: false, angle: 0 };

/**
 * The rotation, or rotation with a reflection, that carries `moving` as near as it can to `fixed` (the same
 * rows in the same order, each an (x, y)): orthogonal Procrustes in the plane, about the origin, with no
 * change of scale. The reflection is used only when it is clearly better (a strictly smaller squared error), so
 * a layout that only turned is not also flipped. Fewer than three rows, or rows that fix no direction
 * (everything at the origin), give the identity: there is nothing to align to.
 */
export function procrustes2(fixed: Float64Array, moving: Float64Array, count: number): Orthogonal2 {
  if (count < 3) return IDENTITY2;
  // Rotation by t carries y to R(t) y; the sum of x . R(t) y is cos(t) A + sin(t) B.
  let A = 0, B = 0, A2 = 0, B2 = 0;
  for (let i = 0; i < count; i++) {
    const x1 = fixed[i * 2], x2 = fixed[i * 2 + 1];
    const y1 = moving[i * 2], y2 = moving[i * 2 + 1];
    A += x1 * y1 + x2 * y2;
    B += x2 * y1 - x1 * y2;
    // The same with y turned over first, (y1, -y2).
    A2 += x1 * y1 - x2 * y2;
    B2 += x2 * y1 + x1 * y2;
  }
  const rotated = Math.hypot(A, B);
  const reflectedFit = Math.hypot(A2, B2);
  if (!(rotated > 1e-12) && !(reflectedFit > 1e-12)) return IDENTITY2;
  if (reflectedFit > rotated * (1 + 1e-9) + 1e-12) {
    const t = Math.atan2(B2, A2);
    const c = Math.cos(t), s = Math.sin(t);
    // R(t) after the flip (x, y) -> (x, -y).
    return { a: c, b: s, c: s, d: -c, reflected: true, angle: t };
  }
  const t = Math.atan2(B, A);
  const c = Math.cos(t), s = Math.sin(t);
  return { a: c, b: -s, c: s, d: c, reflected: false, angle: t };
}

/** Apply `map` to every row of `xy`, in place. */
export function applyOrthogonal2(xy: Float64Array, n: number, map: Orthogonal2): void {
  if (map === IDENTITY2) return;
  for (let i = 0; i < n; i++) {
    const x = xy[i * 2], y = xy[i * 2 + 1];
    xy[i * 2] = map.a * x + map.b * y;
    xy[i * 2 + 1] = map.c * x + map.d * y;
  }
}

// ---------------------------------------------------------------------------
// Themes: k-means, and the silhouette to choose k
// ---------------------------------------------------------------------------

export interface Kmeans {
  k: number;
  /** The cluster of each row, 0..k-1. */
  assign: Int32Array;
  /** k rows of `width`. */
  centroids: Float64Array;
  /** The sum of squared distances of rows to their centroids. */
  inertia: number;
}

const sqDist = (a: Float64Array, ao: number, b: Float64Array, bo: number, width: number): number => {
  let s = 0;
  for (let k = 0; k < width; k++) {
    const t = a[ao + k] - b[bo + k];
    s += t * t;
  }
  return s;
};

/**
 * k-means on n rows of `width` numbers: k-means++ seeding from a seeded generator, then Lloyd's rounds until
 * no row moves (at most `maxIterations`). A cluster that empties is refilled with the row furthest from its
 * own centroid. The same rows, k and seed always give the same clusters.
 */
export async function kmeans(
  points: Float64Array, n: number, width: number, k: number,
  options: { seed?: number; maxIterations?: number; breathe?: Breathe } = {},
): Promise<Kmeans> {
  const { seed = 1, maxIterations = 40, breathe = breatheNow } = options;
  k = Math.max(1, Math.min(k, n));
  const random = seeded(seed);
  const centroids = new Float64Array(k * width);
  const nearest = new Float64Array(n).fill(Infinity);

  // k-means++: the first centre at random, each next one drawn in proportion to its squared distance from the nearest so far.
  let first = Math.min(n - 1, Math.floor(random() * n));
  for (let c = 0; c < k; c++) {
    for (let j = 0; j < width; j++) centroids[c * width + j] = points[first * width + j];
    let total = 0;
    for (let i = 0; i < n; i++) {
      const dd = sqDist(points, i * width, centroids, c * width, width);
      if (dd < nearest[i]) nearest[i] = dd;
      total += nearest[i];
    }
    if (c === k - 1) break;
    if (!(total > 0)) { first = Math.min(n - 1, Math.floor(random() * n)); continue; }
    let target = random() * total;
    first = n - 1;
    for (let i = 0; i < n; i++) {
      target -= nearest[i];
      if (target <= 0) { first = i; break; }
    }
    if (c % 2 === 1) await breathe();
  }

  const assign = new Int32Array(n).fill(-1);
  const sums = new Float64Array(k * width);
  const counts = new Int32Array(k);
  const owned = new Float64Array(n);
  for (let round = 0; round < maxIterations; round++) {
    let moved = 0;
    for (let i = 0; i < n; i++) {
      let best = 0, bestDist = Infinity;
      for (let c = 0; c < k; c++) {
        const dd = sqDist(points, i * width, centroids, c * width, width);
        if (dd < bestDist) { bestDist = dd; best = c; }
      }
      owned[i] = bestDist;
      if (assign[i] !== best) { assign[i] = best; moved++; }
      if (i % ROWS_PER_BREATH === ROWS_PER_BREATH - 1) await breathe();
    }
    if (moved === 0 && round > 0) break;
    sums.fill(0);
    counts.fill(0);
    for (let i = 0; i < n; i++) {
      const c = assign[i];
      counts[c]++;
      for (let j = 0; j < width; j++) sums[c * width + j] += points[i * width + j];
    }
    for (let c = 0; c < k; c++) {
      if (counts[c] > 0) {
        for (let j = 0; j < width; j++) centroids[c * width + j] = sums[c * width + j] / counts[c];
      } else {
        // Refill from the row furthest from where it belongs, and take it from its cluster.
        let far = 0;
        for (let i = 1; i < n; i++) if (owned[i] > owned[far]) far = i;
        for (let j = 0; j < width; j++) centroids[c * width + j] = points[far * width + j];
        owned[far] = 0;
        assign[far] = c;
      }
    }
  }
  let inertia = 0;
  for (let i = 0; i < n; i++) inertia += sqDist(points, i * width, centroids, assign[i] * width, width);
  return { k, assign, centroids, inertia };
}

/**
 * The mean silhouette of a clustering, over at most `sample` rows picked at an even stride (so the cost is
 * sample squared, not n squared). For each row: (b - a) / max(a, b), where a is its mean distance to the
 * others of its own cluster and b the smallest mean distance to another cluster. Near 1, the clusters are
 * compact and apart; near 0, they run into one another. A cluster with one sampled row scores 0 for it.
 */
export async function silhouette(
  points: Float64Array, n: number, width: number, assign: Int32Array, k: number,
  options: { sample?: number; breathe?: Breathe } = {},
): Promise<number> {
  const { sample = 800, breathe = breatheNow } = options;
  if (k < 2 || n < 3) return 0;
  const picked: number[] = [];
  const stride = Math.max(1, n / sample);
  for (let at = 0; at < n && picked.length < sample; at += stride) picked.push(Math.floor(at));
  const m = picked.length;
  let total = 0;
  const sums = new Float64Array(k);
  const counts = new Int32Array(k);
  for (let a = 0; a < m; a++) {
    sums.fill(0);
    counts.fill(0);
    const i = picked[a];
    for (let b = 0; b < m; b++) {
      if (a === b) continue;
      const j = picked[b];
      sums[assign[j]] += Math.sqrt(sqDist(points, i * width, points, j * width, width));
      counts[assign[j]]++;
    }
    const own = assign[i];
    if (counts[own] === 0) continue;
    const within = sums[own] / counts[own];
    let between = Infinity;
    for (let c = 0; c < k; c++) if (c !== own && counts[c] > 0) between = Math.min(between, sums[c] / counts[c]);
    if (!Number.isFinite(between)) continue;
    const scale = Math.max(within, between);
    if (scale > 0) total += (between - within) / scale;
    if (a % 64 === 63) await breathe();
  }
  return total / m;
}

export interface ChosenThemes extends Kmeans {
  /** The silhouette of the chosen k (0 when there was only one k to try). */
  silhouette: number;
}

/**
 * Cluster `points` into themes, choosing k by the best silhouette (a tie goes to the smaller k). k runs from 3 to 8, but
 * never more than a fifth of the rows, since a theme needs about five rows to mean anything: 15 rows or more allow 3,
 * 10 to 14 rows give exactly 2 themes, and below 10 rows there is one. A k whose smallest cluster would hold fewer than
 * the larger of 3 rows and 2 percent of them is passed over, since a theme of a stray memory or two is a label on an
 * outlier. Each k is tried from two seeds and the tighter clustering kept.
 */
export async function chooseThemes(
  points: Float64Array, n: number, width: number,
  options: { seed?: number; kMin?: number; kMax?: number; breathe?: Breathe } = {},
): Promise<ChosenThemes> {
  const { seed = 7, breathe = breatheNow } = options;
  const kMax = Math.min(options.kMax ?? 8, Math.floor(n / 5));
  const kMin = Math.min(options.kMin ?? 3, kMax);
  if (kMax < 2 || width === 0) {
    const one = await kmeans(points, n, width, 1, { seed, breathe });
    return { ...one, silhouette: 0 };
  }
  const floor = Math.max(3, Math.ceil(n * 0.02));
  let best: ChosenThemes | null = null;
  let fallback: Kmeans | null = null;
  for (let k = kMin; k <= kMax; k++) {
    let run: Kmeans | null = null;
    for (let restart = 0; restart < 2; restart++) {
      const candidate = await kmeans(points, n, width, k, { seed: seed + k * 101 + restart * 13, breathe });
      if (!run || candidate.inertia < run.inertia) run = candidate;
    }
    const sizes = new Int32Array(run!.k);
    for (const c of run!.assign) sizes[c]++;
    if (!fallback) fallback = run!;
    if (Math.min(...sizes) < floor) continue;
    const score = await silhouette(points, n, width, run!.assign, run!.k, { breathe });
    if (!best || score > best.silhouette + 1e-9) best = { ...run!, silhouette: score };
  }
  return best ?? { ...fallback!, silhouette: 0 };
}
