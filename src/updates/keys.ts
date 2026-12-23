/**
 * Where the list of releases is looked for by default, and the public keys that make a list believable.
 *
 * Both are part of the program's source on purpose. A list that came from the release host and was checked with a key
 * that came from the same host would prove nothing (whoever could swap the list could swap the key), so the keys a
 * running version trusts are the ones it was built with. See docs/updates.md.
 */

/**
 * The public address of the release host: a folder or a `releases.json` on an https:// address. It is the list of the
 * newest published GitHub release of this repository (a draft or a pre-release is never "latest"). Were it empty, a build
 * would not look anywhere on its own and would say "no release host is set for this build" (a house can still be pointed
 * at a feed by hand: TEIRESIAS_RELEASES).
 */
export const RELEASES_FEED_URL = "https://github.com/nekyialabs/teiresias/releases/latest/download/releases.json";

/** One public key a list may be signed by: an Ed25519 key as the base64 of its 32 raw bytes. */
export interface TrustedKey {
  /** A short name for the key, for a person reading a refusal ("2026-a"). Not used in the check. */
  id: string;
  publicKey: string;
}

/**
 * The keys this version trusts to sign a list of releases, newest last. A list is believed when its signature
 * (`releases.json.sig`) is made by any one of them.
 *
 * Rotating a key takes two releases. In the first, the new key is added beside the old one (the list is still signed
 * with the old key, which every installed version trusts) so that this release trusts both. Once the houses have taken
 * it, the list is signed with the new key, and a later release drops the old key here. A version that has only the old
 * key stops believing lists signed with the new one until it is updated by hand, which is the point of the order.
 *
 * "2026-a" is the owner's first real key, made with scripts/release/keygen.mjs on 23 Dec 2026; its private half is the
 * repository secret TEIRESIAS_RELEASE_SIGNING_KEY and the owner's own backup, never the repository. With no key a build
 * cannot believe any list, and says so rather than trust one.
 */
export const TRUSTED_RELEASE_KEYS: readonly TrustedKey[] = [
  { id: "2026-a", publicKey: "02SOYAOyNb8yV1RUC+SbGGj9msYvqIWwPQ8+9fPGAdo=" },
];
