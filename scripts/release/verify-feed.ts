/**
 * Check a list of releases the way a running Teiresias does, with the keys this source ships (TRUSTED_RELEASE_KEYS in
 * src/updates/keys.ts): the signature, then the shape. The release workflow runs it on the list it has just signed, so a
 * signing key that is not one the program trusts fails the release, instead of publishing a list every house refuses.
 *
 *   npx tsx scripts/release/verify-feed.ts <folder holding releases.json and releases.json.sig>
 *
 * Exit 0 when the list is believed, 1 when it is not (and why), 2 when it was not given a folder.
 */
import path from "node:path";

import { FeedError, newestOf, parseFeed, verifyFeed } from "../../src/updates/feed";
import { parseLocation, readFeedFiles } from "../../src/updates/fetch";
import { TRUSTED_RELEASE_KEYS, type TrustedKey } from "../../src/updates/keys";

/** The list in `folder`, believed as a running Teiresias would believe it with `keys`; a FeedError says why not. Returns what to print. */
export async function verifyFolder(folder: string, keys: readonly TrustedKey[] = TRUSTED_RELEASE_KEYS): Promise<string> {
  const files = await readFeedFiles(parseLocation(path.resolve(folder)));
  const key = verifyFeed(files.bytes, files.signature, keys);
  const feed = parseFeed(files.bytes);
  return `verify-feed: signed by ${key}; ${feed.releases.length} release(s), newest ${newestOf(feed.releases).version}, issued ${feed.issued}`;
}

async function main(argv: string[]): Promise<number> {
  const folder = argv[0];
  if (!folder) {
    console.error("verify-feed: say which folder: npx tsx scripts/release/verify-feed.ts <folder>");
    return 2;
  }
  try {
    console.log(await verifyFolder(folder));
    return 0;
  } catch (error) {
    if (error instanceof FeedError) {
      console.error(`verify-feed: ${error.message}`);
      if (error.code === "no-keys") console.error("verify-feed: src/updates/keys.ts has no trusted release key yet (the owner pastes the public key there).");
      return 1;
    }
    throw error;
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => void (process.exitCode = code),
    (error) => {
      console.error(`verify-feed: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    },
  );
}
