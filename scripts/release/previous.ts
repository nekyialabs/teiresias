/**
 * Fetch the list of releases that was published before this one, and the newest release's surface.json, so the new list can
 * carry the earlier releases and say what changed for forks. Both are believed only as a running Teiresias would believe them:
 * the list's signature is checked against the keys this source ships, and the surface file against the sha256 the signed list gives.
 *
 *   npx tsx scripts/release/previous.ts --from <https address of the folder it was published to> --out <folder>
 *
 * Writes <out>/releases.json and <out>/surface.json. Exit 0 done; 1 it could not be had or could not be believed (and why).
 * A release must not go out with a list that forgot the earlier ones, so a failure here fails the job.
 */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { FeedError, newestOf, parseFeed, verifyFeed } from "../../src/updates/feed";
import { MAX_SURFACE_BYTES, parseLocation, readFeedFiles, readListed } from "../../src/updates/fetch";
import { TRUSTED_RELEASE_KEYS, type TrustedKey } from "../../src/updates/keys";
import type { FetchIo } from "../../src/updates/fetch";

/**
 * The published list at `from` (an https address; a folder works too, for a test), believed with `keys`, and its newest release's
 * surface, written into `out`. Returns what to print; a FeedError says why not.
 */
export async function fetchPrevious(from: string, out: string, keys: readonly TrustedKey[] = TRUSTED_RELEASE_KEYS, io: FetchIo = {}): Promise<string> {
  const location = parseLocation(from, io);
  const files = await readFeedFiles(location, io);
  verifyFeed(files.bytes, files.signature, keys);
  const feed = parseFeed(files.bytes);
  const newest = newestOf(feed.releases);
  const surface = await readListed(location, newest.surface.url, MAX_SURFACE_BYTES, io);
  if (createHash("sha256").update(surface).digest("hex") !== newest.surface.sha256) {
    throw new FeedError("surface-mismatch", `The surface file of ${newest.version} is not the one the signed list names, so it was not used.`);
  }
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, "releases.json"), files.bytes);
  writeFileSync(path.join(out, "surface.json"), surface);
  return `previous: ${feed.releases.length} release(s), newest ${newest.version}, signature checked`;
}

async function main(argv: string[]): Promise<number> {
  const value = (name: string): string | undefined => {
    const at = argv.indexOf(`--${name}`);
    return at >= 0 ? argv[at + 1] : undefined;
  };
  const from = value("from");
  const out = value("out");
  if (!from || !out) {
    console.error("previous: say where from and where to: --from <https address> --out <folder>");
    return 2;
  }
  try {
    console.log(await fetchPrevious(from, out));
    return 0;
  } catch (error) {
    console.error(`previous: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => void (process.exitCode = code));
}
