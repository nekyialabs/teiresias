/**
 * Make an Ed25519 key pair for signing the list of releases (releases.json), on this computer.
 *
 *   node scripts/release/keygen.mjs --out <folder outside the repository> [--id 2026-a]
 *
 * Writes two files into the folder: `release-signing-key.txt` (the PRIVATE key, as the base64 of its 32-byte seed; mode
 * 0600) and `release-signing-key.pub` (the public half, as the base64 of its 32 raw bytes), and prints the line to paste
 * into TRUSTED_RELEASE_KEYS in src/updates/keys.ts. The private key never goes in the repository, in a command line or in a
 * log: it goes into the release secret `TEIRESIAS_RELEASE_SIGNING_KEY` (and a backup the owner keeps), and
 * scripts/release/sign-feed.mjs reads it from that environment variable. A folder inside the repository is refused.
 *
 * This is for the owner's one real key and for trying the whole path by hand; the tests make throwaway keys in memory.
 */
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** A new key pair: { seed, publicKey }, both base64 (the seed is the secret). */
export function newKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const seed = privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32);
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  return { seed: Buffer.from(seed).toString("base64"), publicKey: Buffer.from(raw).toString("base64") };
}

/** Whether `folder` is the repository or inside it. */
export function insideRepository(folder, repo = REPO) {
  const rel = path.relative(repo, path.resolve(folder));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function main(argv) {
  const value = (name) => {
    const at = argv.indexOf(`--${name}`);
    return at >= 0 ? argv[at + 1] : undefined;
  };
  const out = value("out");
  if (!out) {
    console.error("keygen: say where to put the key files with --out <folder outside the repository>");
    return 2;
  }
  if (insideRepository(out)) {
    console.error("keygen: that folder is inside the repository. A private key never goes in the repository; choose another folder.");
    return 1;
  }
  const secret = path.join(out, "release-signing-key.txt");
  if (existsSync(secret)) {
    console.error(`keygen: ${secret} is already there; it was not replaced. Move it away first if you mean to make another.`);
    return 1;
  }
  const { seed, publicKey } = newKeyPair();
  const id = value("id") ?? `${new Date().getUTCFullYear()}-a`;
  mkdirSync(out, { recursive: true });
  writeFileSync(secret, `${seed}\n`, { mode: 0o600 });
  writeFileSync(path.join(out, "release-signing-key.pub"), `${publicKey}\n`);
  console.log(`Wrote the private key to ${secret} (keep it secret; it is the value of TEIRESIAS_RELEASE_SIGNING_KEY)`);
  console.log("and the public key beside it. Paste this into TRUSTED_RELEASE_KEYS in src/updates/keys.ts:");
  console.log("");
  console.log(`  { id: ${JSON.stringify(id)}, publicKey: ${JSON.stringify(publicKey)} },`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
