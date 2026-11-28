/**
 * What `teiresias compat` works from: the surface of the version that runs (surface.json in the app's folder), the
 * surface of the target (fetched from where the signed list says it is and checked against the sha256 the list gives),
 * their difference, and a layer file if there is one. Reading and fetching only; nothing is changed.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { FeedError, type FeedRelease } from "./feed";
import { MAX_SURFACE_BYTES, readListed, type FetchIo, type Location } from "./fetch";
import { SurfaceError, checkLayer, diffSurfaces, parseLayer, parseSurface, type Layer, type LayerReport, type Surface, type SurfaceDiff } from "./surface";
import type { Updates } from "./updates";
import { compareVersions, isPrerelease, isVersion } from "./version";

export const SURFACE_FILE = "surface.json";
export const LAYER_FILE = "teiresias-layer.json";

/** The surface of the version that runs. A SurfaceError says why it can't be had. */
export function runningSurface(appRoot: string | null, version: string): Surface {
  const file = appRoot ? path.join(appRoot, SURFACE_FILE) : null;
  if (!file || !existsSync(file)) {
    throw new SurfaceError(`This install has no ${SURFACE_FILE} (each release carries one), so what changes cannot be worked out from here.`);
  }
  const surface = parseSurface(readFileSync(file));
  if (surface.version !== version) {
    throw new SurfaceError(`The ${SURFACE_FILE} here is for ${surface.version}, not for the ${version} that runs, so it was not used.`);
  }
  return surface;
}

/** The surface of a listed release: fetched from the list's address for it, and only used if it is the file the signed list names. */
export async function targetSurface(location: Location, release: FeedRelease, io: FetchIo = {}): Promise<Surface> {
  const bytes = await readListed(location, release.surface.url, MAX_SURFACE_BYTES, io);
  if (createHash("sha256").update(bytes).digest("hex") !== release.surface.sha256) {
    throw new FeedError("surface-mismatch", `The surface file for ${release.version} is not the one the signed list names (its checksum differs), so it was not used.`);
  }
  let surface: Surface;
  try {
    surface = parseSurface(bytes);
  } catch (error) {
    throw new FeedError("surface-unreadable", `${error instanceof Error ? error.message : "The surface file cannot be read."} (${release.version})`);
  }
  if (surface.version !== release.version) throw new FeedError("surface-mismatch", `The surface file listed for ${release.version} says it is for ${surface.version}, so it was not used.`);
  return surface;
}

export interface CompatResult {
  from: string;
  to: string;
  release: FeedRelease;
  diff: SurfaceDiff;
  layer: Layer | null;
  report: LayerReport | null;
}

/** The nothing-to-compare answer: the house is up to date, or the version asked for is not in the list. */
export class NothingToCompare extends Error {
  constructor(readonly why: "up-to-date" | "not-listed" | "not-a-version", message: string) {
    super(message);
    this.name = "NothingToCompare";
  }
}

export interface CompatOptions {
  updates: Updates;
  appRoot: string | null;
  /** A version in the list; none means the one that waits. */
  version?: string;
  layerText?: string;
  io?: FetchIo;
}

/**
 * What changes between the running version and the target in what upstream keeps stable, and, with a layer file,
 * which of the things the layer leans on need a look. Throws FeedError (the list or the target's surface could not
 * be had), SurfaceError (this install's own surface, or the layer file, cannot be read) or NothingToCompare.
 */
export async function runCompat(o: CompatOptions): Promise<CompatResult> {
  const running = o.updates.version;
  const layer = o.layerText === undefined ? null : parseLayer(o.layerText);
  if (o.version !== undefined && !isVersion(o.version)) throw new NothingToCompare("not-a-version", `"${o.version.slice(0, 40)}" is not a version.`);
  const here = runningSurface(o.appRoot, running);
  const { feed, location } = await o.updates.openFeed();
  let release: FeedRelease | undefined;
  if (o.version !== undefined) {
    release = feed.releases.find((r) => r.version === o.version);
    if (!release) throw new NothingToCompare("not-listed", `${o.version} is not in the list of releases.`);
  } else {
    const eligible = feed.releases.filter((r) => compareVersions(r.version, running) > 0 && (o.updates.allowsPrereleases() || !isPrerelease(r.version)));
    release = eligible.sort((a, b) => compareVersions(b.version, a.version))[0];
    if (!release) throw new NothingToCompare("up-to-date", `Nothing newer than ${running} is waiting, so there is nothing to compare. Name a version to compare with it: teiresias compat <version>.`);
  }
  const there = await targetSurface(location, release, o.io ?? {});
  const diff = diffSurfaces(here, there);
  return { from: running, to: release.version, release, diff, layer, report: layer ? checkLayer(layer, here, there, diff) : null };
}
