/**
 * The arithmetic of the Meaning projection (src/daemon/meaning-math.ts, meaning-labels.ts): principal
 * components on data whose axes are known, the plane's alignment from one night to the next, themes, and
 * names for themes. No database; every test is deterministic.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  applyOrthogonal2, chooseThemes, fitToUnitDisc, IDENTITY2, kmeans, normaliseRows, pca, planeOf, procrustes2,
  seeded, silhouette, symmetricEigen,
} from "../src/daemon/meaning-math";
import { labelThemes, termsOf } from "../src/daemon/meaning-labels";

const noBreath = async (): Promise<void> => {};

/** n rows in d dimensions: spread `sd[j]` along the orthonormal axis `axes[j]`, a little noise on every dimension. */
function cloud(n: number, d: number, axes: number[][], sd: number[], noise: number, seed: number): Float32Array {
  const random = seeded(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  const out = new Float32Array(n * d);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < axes.length; j++) {
      const a = sd[j] * gauss();
      for (let k = 0; k < d; k++) out[i * d + k] += a * axes[j][k];
    }
    for (let k = 0; k < d; k++) out[i * d + k] += noise * gauss();
  }
  return out;
}

const unit = (v: number[]): number[] => {
  const norm = Math.hypot(...v);
  return v.map((x) => x / norm);
};
const dot = (a: ArrayLike<number>, b: ArrayLike<number>): number => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};

// ---------------------------------------------------------------------------
// Principal components
// ---------------------------------------------------------------------------

test("pca finds the axes a cloud was built along, in order of the spread along them", async () => {
  const d = 12;
  // Two directions that are not along any coordinate, and orthogonal to each other.
  const u1 = unit([1, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1]);
  const u2 = unit([1, -1, 0, 0, 0, 0, 0, 0, 1, 0, -1, 0]);
  const u3 = unit([0, 0, 1, 1, 0, 0, 0, 0, 0, 1, 0, 0]);
  assert.ok(Math.abs(dot(u1, u2)) < 1e-12 && Math.abs(dot(u1, u3)) < 1e-12 && Math.abs(dot(u2, u3)) < 1e-12);
  const n = 600;
  const data = cloud(n, d, [u1, u2, u3], [6, 3, 1.5], 0.05, 4);
  // The truth to check against: the eigenvectors of the full covariance matrix, found a different way (Jacobi on 12 by 12).
  const mean = new Float64Array(d);
  for (let i = 0; i < n; i++) for (let k = 0; k < d; k++) mean[k] += data[i * d + k] / n;
  const cov = new Float64Array(d * d);
  for (let i = 0; i < n; i++) for (let p = 0; p < d; p++) for (let q = 0; q < d; q++) cov[p * d + q] += (data[i * d + p] - mean[p]) * (data[i * d + q] - mean[q]);
  const exact = symmetricEigen(cov, d);

  const fit = await pca(data, n, d, 3, { breathe: noBreath });

  assert.equal(fit.components, 3);
  for (let c = 0; c < 3; c++) {
    assert.ok(Math.abs(dot(fit.axes[c], exact.vectors[c])) > 1 - 1e-9, `axis ${c} is the covariance's eigenvector`);
    assert.ok(Math.abs(fit.eigenvalues[c] - exact.values[c]) < 1e-6 * exact.values[0], `eigenvalue ${c}`);
    assert.ok(Math.abs(Math.hypot(...fit.axes[c]) - 1) < 1e-9, "unit length");
  }
  // And they are the axes the cloud was built along, as far as 600 noisy rows can tell.
  for (const [axis, truth] of [[fit.axes[0], u1], [fit.axes[1], u2], [fit.axes[2], u3]] as const) {
    assert.ok(Math.abs(dot(axis, truth)) > 0.99, `an axis is ${dot(axis, truth)} of the way to the one it was built along`);
  }
  // The spread along each: about 6, 3 and 1.5 (the variance is eigenvalue / n).
  const sds = fit.eigenvalues.map((v) => Math.sqrt(v / n));
  assert.ok(Math.abs(sds[0] - 6) < 0.5 && Math.abs(sds[1] - 3) < 0.25 && Math.abs(sds[2] - 1.5) < 0.12, `spreads ${sds}`);
  assert.ok(fit.eigenvalues[0] > fit.eigenvalues[1] && fit.eigenvalues[1] > fit.eigenvalues[2]);
  // Three axes hold almost all of it.
  assert.ok(fit.explained.reduce((a, b) => a + b, 0) > 0.99);
  // The scores are the data projected on the axes, and the axes do not correlate.
  let cross = 0;
  for (let i = 0; i < n; i++) cross += fit.scores[i * 3] * fit.scores[i * 3 + 1];
  assert.ok(Math.abs(cross / n) < 1e-6, `the first two scores correlate by ${cross / n}`);
});

test("pca gives the same answer for the same data, and the same answer whatever it starts from", async () => {
  const d = 10;
  const axes = [unit([1, 0, 1, 0, 0, 0, 0, 0, 0, 0]), unit([0, 1, 0, 1, 0, 0, 0, 0, 0, 0])];
  const make = () => cloud(200, d, axes, [4, 2], 0.2, 9);
  const a = await pca(make(), 200, d, 4, { breathe: noBreath });
  const b = await pca(make(), 200, d, 4, { breathe: noBreath });
  assert.deepEqual(Array.from(a.scores), Array.from(b.scores), "bit for bit");
  assert.deepEqual(a.eigenvalues, b.eigenvalues);

  // A different starting direction reaches the same axes, signs included (the sign is a rule, not a draw).
  const c = await pca(make(), 200, d, 4, { seed: 99, breathe: noBreath });
  for (let k = 0; k < 2; k++) assert.ok(dot(a.axes[k], c.axes[k]) > 0.999999, `axis ${k} agrees`);
});

test("pca turns each axis so the point furthest along it is positive", async () => {
  const d = 5;
  const data = cloud(100, d, [unit([1, 0, 0, 0, 0])], [3], 0.01, 2);
  const fit = await pca(data, 100, d, 1, { breathe: noBreath });
  let furthest = 0, value = 0;
  for (let i = 0; i < 100; i++) if (Math.abs(fit.scores[i]) > furthest) { furthest = Math.abs(fit.scores[i]); value = fit.scores[i]; }
  assert.ok(value > 0);
});

test("pca copes with few rows, one row, and rows that are all alike", async () => {
  const one = await pca(Float32Array.from([1, 2, 3]), 1, 3, 10, { breathe: noBreath });
  assert.equal(one.components, 1);
  assert.deepEqual(Array.from(one.scores), [0]);
  const same = await pca(Float32Array.from([1, 2, 3, 1, 2, 3, 1, 2, 3]), 3, 3, 2, { breathe: noBreath });
  assert.ok(same.scores.every((v) => Math.abs(v) < 1e-9), "nothing varies");
  assert.deepEqual((await pca(new Float32Array(0), 0, 3, 2, { breathe: noBreath })).components, 0);
});

test("the small eigen-solver is right on a matrix it can be checked against", () => {
  // [[2, 1], [1, 2]] has eigenvalues 3 and 1, along (1, 1) and (1, -1).
  const { values, vectors } = symmetricEigen(Float64Array.from([2, 1, 1, 2]), 2);
  assert.ok(Math.abs(values[0] - 3) < 1e-12 && Math.abs(values[1] - 1) < 1e-12);
  assert.ok(Math.abs(Math.abs(dot(vectors[0], [Math.SQRT1_2, Math.SQRT1_2])) - 1) < 1e-12);
});

test("rows are made unit length, a row of zeros left alone", () => {
  const rows = Float32Array.from([3, 4, 0, 0, 0, 0]);
  normaliseRows(rows, 2, 3);
  assert.ok(Math.abs(rows[0] - 0.6) < 1e-6 && Math.abs(rows[1] - 0.8) < 1e-6);
  assert.deepEqual(Array.from(rows.slice(3)), [0, 0, 0]);
});

// ---------------------------------------------------------------------------
// The plane, and its alignment from one night to the next
// ---------------------------------------------------------------------------

function ring(n: number, seed: number): Float64Array {
  const random = seeded(seed);
  const xy = new Float64Array(n * 2);
  for (let i = 0; i < n; i++) {
    const r = 0.2 + 0.7 * random();
    const t = 2 * Math.PI * random();
    xy[i * 2] = r * Math.cos(t) * 1.6; // not round: a rotation is told from none
    xy[i * 2 + 1] = r * Math.sin(t) * 0.7;
  }
  return xy;
}

function turned(xy: Float64Array, angle: number, reflect: boolean): Float64Array {
  const out = new Float64Array(xy.length);
  const c = Math.cos(angle), s = Math.sin(angle);
  for (let i = 0; i < xy.length / 2; i++) {
    const x = xy[i * 2];
    const y = reflect ? -xy[i * 2 + 1] : xy[i * 2 + 1];
    out[i * 2] = c * x - s * y;
    out[i * 2 + 1] = s * x + c * y;
  }
  return out;
}

const maxGap = (a: Float64Array, b: Float64Array): number => Math.max(...Array.from(a, (v, i) => Math.abs(v - b[i])));

test("a layout that was rotated comes back aligned", () => {
  const before = ring(80, 3);
  for (const angle of [0.3, 1.9, -2.6, Math.PI]) {
    const now = turned(before, angle, false);
    const map = procrustes2(before, now, 80);
    assert.equal(map.reflected, false);
    applyOrthogonal2(now, 80, map);
    assert.ok(maxGap(now, before) < 1e-9, `rotated by ${angle}`);
  }
});

test("a layout that was reflected, and turned, comes back aligned", () => {
  const before = ring(80, 5);
  for (const angle of [0, 0.7, -1.4, 3]) {
    const now = turned(before, angle, true);
    const map = procrustes2(before, now, 80);
    assert.equal(map.reflected, true, "a reflection is found when it is the better fit");
    applyOrthogonal2(now, 80, map);
    assert.ok(maxGap(now, before) < 1e-9, `reflected and turned by ${angle}`);
  }
});

test("a layout that only moved a little is not flipped, and is pulled to where it was", () => {
  const before = ring(120, 8);
  const random = seeded(2);
  const now = turned(before, 0.5, false).map((v) => v + (random() - 0.5) * 0.03);
  const map = procrustes2(before, now, 120);
  assert.equal(map.reflected, false);
  applyOrthogonal2(now, 120, map);
  assert.ok(maxGap(now, before) < 0.06);
});

test("with fewer than three memories in common, or none apart from the origin, there is nothing to align to", () => {
  assert.equal(procrustes2(Float64Array.from([1, 0, 0, 1]), Float64Array.from([0, 1, 1, 0]), 2), IDENTITY2);
  assert.equal(procrustes2(new Float64Array(8), new Float64Array(8), 4), IDENTITY2);
});

test("the layout is fitted inside the unit disc, whatever its size, and rotating it afterwards keeps it inside", () => {
  const xy = ring(400, 6).map((v) => v * 37);
  fitToUnitDisc(xy, 400);
  for (let i = 0; i < 400; i++) assert.ok(Math.hypot(xy[i * 2], xy[i * 2 + 1]) <= 1 + 1e-12);
  // 99 in 100 are at or inside radius 1 before pulling in: most keep their distance ratio, so the cloud fills the disc.
  assert.ok(Math.max(...Array.from({ length: 400 }, (_, i) => Math.hypot(xy[i * 2], xy[i * 2 + 1]))) > 0.99);
  const spun = turned(xy, 1.1, true);
  for (let i = 0; i < 400; i++) assert.ok(Math.abs(spun[i * 2]) <= 1 + 1e-12 && Math.abs(spun[i * 2 + 1]) <= 1 + 1e-12);
});

test("planeOf takes the first two scores of each row", () => {
  const scores = Float64Array.from([1, 2, 3, 4, 5, 6]);
  assert.deepEqual(Array.from(planeOf(scores, 2, 3)), [1, 2, 4, 5]);
  assert.deepEqual(Array.from(planeOf(Float64Array.from([7, 8]), 2, 1)), [7, 0, 8, 0]);
});

// ---------------------------------------------------------------------------
// Themes
// ---------------------------------------------------------------------------

/** `perBlob` rows around each of the given centres, in `width` dimensions. */
function blobs(centres: number[][], perBlob: number, spread: number, seed: number): { points: Float64Array; truth: number[] } {
  const random = seeded(seed);
  const width = centres[0].length;
  const points = new Float64Array(centres.length * perBlob * width);
  const truth: number[] = [];
  let at = 0;
  for (let c = 0; c < centres.length; c++) {
    for (let i = 0; i < perBlob; i++) {
      for (let k = 0; k < width; k++) points[at * width + k] = centres[c][k] + (random() - 0.5) * spread;
      truth.push(c);
      at++;
    }
  }
  return { points, truth };
}

test("k-means finds well-separated blobs, and finds the same ones every time", async () => {
  const { points, truth } = blobs([[0, 0, 0], [10, 0, 0], [0, 10, 0]], 40, 1, 1);
  const a = await kmeans(points, 120, 3, 3, { seed: 5, breathe: noBreath });
  const b = await kmeans(points, 120, 3, 3, { seed: 5, breathe: noBreath });
  assert.deepEqual(Array.from(a.assign), Array.from(b.assign));
  // Each blob is one cluster, whatever the cluster numbers are.
  for (let c = 0; c < 3; c++) {
    const seen = new Set(Array.from(a.assign).filter((_, i) => truth[i] === c));
    assert.equal(seen.size, 1);
  }
  assert.equal(new Set(a.assign).size, 3);
});

test("k is chosen from the data: three blobs give three themes, five give five", async () => {
  const three = blobs([[0, 0, 0, 0], [12, 0, 0, 0], [0, 12, 0, 0]], 30, 1.5, 3);
  const found3 = await chooseThemes(three.points, 90, 4, { breathe: noBreath });
  assert.equal(found3.k, 3);
  const five = blobs([[0, 0, 0, 0], [12, 0, 0, 0], [0, 12, 0, 0], [0, 0, 12, 0], [0, 0, 0, 12]], 30, 1.5, 3);
  const found5 = await chooseThemes(five.points, 150, 4, { breathe: noBreath });
  assert.equal(found5.k, 5);
  assert.ok(found5.silhouette > 0.5);
  // Stable: asked again, the same.
  const again = await chooseThemes(five.points, 150, 4, { breathe: noBreath });
  assert.deepEqual(Array.from(again.assign), Array.from(found5.assign));
});

test("there are never fewer than one nor more than eight themes, and a handful of memories is one theme", async () => {
  const few = blobs([[0, 0], [5, 5]], 4, 1, 1);
  assert.equal((await chooseThemes(few.points, 8, 2, { breathe: noBreath })).k, 1);
  const many = blobs(Array.from({ length: 12 }, (_, i) => [i * 20, (i % 3) * 20]), 20, 1, 2);
  const k = (await chooseThemes(many.points, 240, 2, { breathe: noBreath })).k;
  assert.ok(k >= 3 && k <= 8, `k = ${k}`);
});

test("a silhouette is high for apart blobs and low for one smear cut in two", async () => {
  const apart = blobs([[0, 0], [20, 0]], 50, 1, 1);
  const good = await kmeans(apart.points, 100, 2, 2, { seed: 1, breathe: noBreath });
  assert.ok((await silhouette(apart.points, 100, 2, good.assign, 2, { breathe: noBreath })) > 0.9);
  const smear = blobs([[0, 0]], 100, 10, 1);
  const cut = await kmeans(smear.points, 100, 2, 2, { seed: 1, breathe: noBreath });
  assert.ok((await silhouette(smear.points, 100, 2, cut.assign, 2, { breathe: noBreath })) < 0.6);
});

// ---------------------------------------------------------------------------
// Names for themes
// ---------------------------------------------------------------------------

test("a memory's terms are its words without stop-words, short words and numbers, and its entity's name", () => {
  const terms = termsOf("The allotment", "I was out at the allotment today and the courgettes are 12 inches; Ada's kettle, too!");
  assert.ok(terms.includes("e:The allotment"));
  assert.ok(terms.includes("w:courgettes") && terms.includes("w:kettle") && terms.includes("w:inches"));
  assert.ok(terms.includes("w:ada"), "a possessive is cut back to its word");
  for (const gone of ["w:i", "w:was", "w:the", "w:out", "w:and", "w:are", "w:12", "w:too", "w:today"]) assert.ok(!terms.includes(gone), gone);
  assert.deepEqual(termsOf(null, "garden garden garden"), ["w:garden"], "each term once");
});

test("a theme is named from the words only it uses", () => {
  const memory = (entity: string, text: string) => termsOf(entity, text);
  const docs = [
    memory("The pond", "Dug out the pond edge and set the reclaimed bricks."),
    memory("The pond", "Frogs found the pond already; bricks are stacked by the shed."),
    memory("The shed", "The shed roof leaks over the bricks."),
    memory("The pond", "Pond liner arrived, bricks next."),
    memory("The sea", "Gulls over the harbour wall and a storm coming in from the sea."),
    memory("The sea", "Walked the harbour wall with the gulls."),
    memory("Ines", "Ines wrote about the harbour and the storm."),
    memory("The sea", "Storm warnings; the harbour closed."),
  ];
  const assign = [0, 0, 0, 0, 1, 1, 1, 1];
  const labels = labelThemes(docs, assign, 2);
  assert.match(labels[0], /bricks|pond/i);
  assert.match(labels[1], /harbour|storm|gulls|sea/i);
  assert.doesNotMatch(labels.join("|"), /\bthe\b|\bwas\b/);
  assert.ok(labels.every((l) => l.length <= 48 && l.split(", ").length <= 3));
  // A word both themes use comes after the word only one uses.
  const shared = [termsOf(null, "pond frogs"), termsOf(null, "pond frogs"), termsOf(null, "pond gulls"), termsOf(null, "pond gulls")];
  const [first, second] = labelThemes(shared, [0, 0, 1, 1], 2);
  assert.ok(first.startsWith("frogs") && second.startsWith("gulls"), `${first} / ${second}`);
});

test("the label does not depend on the order the memories are read in", () => {
  const docs = [
    termsOf("Tea", "kettle on the hob, tea going cold"),
    termsOf("Tea", "the kettle again, a second pot of tea"),
    termsOf("Letters", "wrote a letter to Ada and posted the letter"),
    termsOf("Letters", "an old letter found in the drawer"),
  ];
  const assign = [0, 0, 1, 1];
  const forward = labelThemes(docs, assign, 2);
  const backward = labelThemes([...docs].reverse(), [...assign].reverse(), 2);
  assert.deepEqual(forward, backward);
});

test("a theme with nothing distinctive is said so, and a plural is not named twice", () => {
  assert.deepEqual(labelThemes([termsOf(null, "ok")], [0], 1), ["mixed memories"]);
  const label = labelThemes([termsOf("Kettles", "the kettle"), termsOf("Kettles", "kettles again")], [0, 0], 1)[0];
  assert.equal(label.split(", ").filter((t) => /kettle/i.test(t)).length, 1, label);
});

// ---------------------------------------------------------------------------
// Stopping, and awkward data
// ---------------------------------------------------------------------------

test("pca stops when the plane's two axes have settled, and says so; cut short, it says that", async () => {
  const d = 40;
  const axes = [unit(Array.from({ length: d }, (_, k) => (k % 3 === 0 ? 1 : 0))), unit(Array.from({ length: d }, (_, k) => (k % 3 === 1 ? 1 : 0)))];
  const make = () => cloud(300, d, axes, [5, 3], 0.4, 21);
  const settled = await pca(make(), 300, d, 10, { breathe: noBreath });
  assert.equal(settled.converged, true);
  assert.ok(settled.iterations < 40, `settled in ${settled.iterations} rounds, not at the cap`);
  const cut = await pca(make(), 300, d, 10, { maxIterations: 1, breathe: noBreath });
  assert.equal(cut.converged, false);
  assert.equal(cut.iterations, 1);
});

test("pca on rows that are all alike, or rank one, settles at once with no NaN", async () => {
  const alike = await pca(new Float32Array(50 * 8).fill(0.3), 50, 8, 5, { breathe: noBreath });
  assert.equal(alike.converged, true);
  assert.ok(alike.scores.every((v) => v === 0));
  const line = new Float32Array(40 * 6);
  for (let i = 0; i < 40; i++) for (let k = 0; k < 6; k++) line[i * 6 + k] = (i - 20) * (k + 1);
  const fit = await pca(line, 40, 6, 5, { breathe: noBreath });
  assert.equal(fit.converged, true);
  assert.ok(fit.scores.every(Number.isFinite));
  assert.ok(fit.explained[0] > 0.999999 && fit.explained.slice(1).every((v) => v < 1e-9), "one axis carries all of it");
});

test("a token that is not a word is not a term, and a label is never longer than 48 characters, its first term included", () => {
  const junk = "x".repeat(40);
  const terms = termsOf("Garden", `see ${junk} and /var/lib/${"y".repeat(60)} but the courgettes are up`);
  assert.ok(terms.includes("w:courgettes"));
  assert.ok(!terms.some((t) => t.length > 34), "no long token became a term");

  // An entity with a name longer than any label may be: it is cut and marked, not allowed through whole.
  const longName = "The long-running and wholly unfinished project of rebuilding the old greenhouse at the end of the lane";
  const docs = [termsOf(longName, "glass"), termsOf(longName, "panes"), termsOf("Short", "glass")];
  const [label] = labelThemes(docs.slice(0, 2), [0, 0], 1);
  assert.ok(label.length <= 48, `${label.length}: ${label}`);
  assert.ok(label.length > 0 && label !== "mixed memories");

  // Several long names: the ones that fit are used, the rest passed over, and the whole is within the limit.
  const many = Array.from({ length: 6 }, (_, i) => termsOf(`A fairly long entity name number ${i} indeed`, "words about nothing in particular here"));
  for (const l of labelThemes(many, [0, 0, 0, 0, 0, 0], 1)) assert.ok(l.length <= 48, l);
});
