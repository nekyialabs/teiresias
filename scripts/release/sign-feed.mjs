/**
 * Sign the list of releases: an Ed25519 signature over the exact bytes of releases.json, written beside it as
 * releases.json.sig (base64 of the 64 bytes, one line).
 *
 *   TEIRESIAS_RELEASE_SIGNING_KEY=<base64 seed> node scripts/release/sign-feed.mjs <releases.json> [--public <base64>]
 *
 * The private key is read from the environment variable and nowhere else: not an argument (where other users' tools can
 * see it), not a file in the repository. With no key the script stops and says "no signing key", so a real release
 * cannot go out unsigned by accident. It checks its own signature before it writes it, and with `--public` (the key in
 * src/updates/keys.ts) refuses to sign with a key that program would not trust. It prints which key signed (the first
 * eight bytes of the public key's sha256), never the key.
 */
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const KEY_VARIABLE = "TEIRESIAS_RELEASE_SIGNING_KEY";
const PKCS8_ED25519 = Buffer.from("302e020100300506032b657004220420", "hex");

/** The private key a seed (base64 of 32 bytes) stands for, or null when it is not one. */
export function privateKeyOf(seedBase64) {
  const text = (seedBase64 ?? "").trim();
  if (!/^[A-Za-z0-9+/]{43}=?$/.test(text)) return null;
  const seed = Buffer.from(text, "base64");
  if (seed.length !== 32) return null;
  return createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, seed]), format: "der", type: "pkcs8" });
}

/** The raw 32 bytes of a private key's public half, as base64. */
export function publicOf(privateKey) {
  return Buffer.from(createPublicKey(privateKey).export({ format: "der", type: "spki" }).subarray(-32)).toString("base64");
}

/** Sign `bytes`. Throws an Error whose message is the sentence to print. */
export function signFeed(bytes, seedBase64, expectPublic) {
  if (!seedBase64 || seedBase64.trim() === "") throw new Error(`no signing key: set ${KEY_VARIABLE} to the release signing key (the base64 seed that keygen.mjs made)`);
  const key = privateKeyOf(seedBase64);
  if (!key) throw new Error(`the signing key in ${KEY_VARIABLE} is not a key (it should be the 44 characters keygen.mjs wrote)`);
  const publicKey = publicOf(key);
  if (expectPublic && publicKey !== expectPublic.trim()) throw new Error("the signing key is not the one named with --public, so nothing was signed");
  const signature = sign(null, bytes, key);
  if (!verify(null, bytes, createPublicKey(key), signature)) throw new Error("the signature did not check, so nothing was written");
  return { signature: signature.toString("base64"), fingerprint: createHash("sha256").update(Buffer.from(publicKey, "base64")).digest("hex").slice(0, 16) };
}

function main(argv, env) {
  const file = argv.find((a, i) => !a.startsWith("--") && argv[i - 1] !== "--public");
  if (!file) {
    console.error("sign-feed: say which file to sign: node scripts/release/sign-feed.mjs <releases.json>");
    return 2;
  }
  const at = argv.indexOf("--public");
  try {
    const bytes = readFileSync(file);
    const { signature, fingerprint } = signFeed(bytes, env[KEY_VARIABLE], at >= 0 ? argv[at + 1] : undefined);
    writeFileSync(`${file}.sig`, `${signature}\n`);
    console.log(`signed ${path.basename(file)} (key ${fingerprint})`);
    return 0;
  } catch (error) {
    console.error(`sign-feed: ${error.message}`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2), process.env);
