/**
 * The house store: the few things the house itself keeps on disk, apart from any mind's memory.
 *
 *   <data dir>/house.json   (mode 0600 where the OS has modes)
 *     { "version": 1,
 *       "password": null | { algorithm: "scrypt", N, r, p, keylen, salt, hash, setAt },
 *       "secret":   null | "<base64, 32 random bytes>",   // signs sessions
 *       "epoch":    <integer> }                           // "sign out everywhere" raises it
 *
 * The password is stored only as a scrypt hash with its own salt, and the cost parameters are stored with
 * it, so a later release can raise the cost and still check an old hash. The secret is made the first time
 * something needs to sign a session. Every write is a temp file and a rename, so a crash leaves the old file
 * or the new one, never half of either.
 *
 * Nothing here is ever logged, and nothing here returns the hash or the secret to a caller that could put
 * it in a response: the secret leaves as a Buffer for the HMAC, the hash is read only by verifyPassword.
 *
 * A file that exists but cannot be understood is an error, never "no password set": that would let the
 * first-run setup be used to take over a house whose file was damaged.
 */
import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

export interface ScryptParams {
  N: number;
  r: number;
  p: number;
  keylen: number;
}

export interface PasswordRecord extends ScryptParams {
  algorithm: "scrypt";
  salt: string;
  hash: string;
  setAt: string;
}

interface HouseFile {
  version: 1;
  password: PasswordRecord | null;
  secret: string | null;
  epoch: number;
}

export const DEFAULT_SCRYPT: ScryptParams = { N: 32768, r: 8, p: 1, keylen: 64 };

export class HouseStoreError extends Error {}

function maxmemFor(params: ScryptParams): number {
  // scrypt needs about 128 * N * r bytes; leave room over that so the limit is never the thing that fails.
  return 256 * params.N * params.r + 1024 * 1024;
}

function derive(password: string, salt: Buffer, params: ScryptParams): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      password.normalize("NFKC"),
      salt,
      params.keylen,
      { N: params.N, r: params.r, p: params.p, maxmem: maxmemFor(params) },
      (error, key) => (error ? reject(error) : resolve(key)),
    );
  });
}

export async function hashPassword(
  password: string,
  params: ScryptParams = DEFAULT_SCRYPT,
  now: Date = new Date(),
): Promise<PasswordRecord> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, params);
  return {
    algorithm: "scrypt",
    N: params.N,
    r: params.r,
    p: params.p,
    keylen: params.keylen,
    salt: salt.toString("base64"),
    hash: key.toString("base64"),
    setAt: now.toISOString(),
  };
}

function usable(record: PasswordRecord): boolean {
  const positive = (n: unknown): n is number => Number.isInteger(n) && (n as number) > 0;
  return (
    record.algorithm === "scrypt" &&
    positive(record.N) &&
    positive(record.r) &&
    positive(record.p) &&
    positive(record.keylen) &&
    record.N <= 1 << 22 &&
    typeof record.salt === "string" &&
    typeof record.hash === "string"
  );
}

/** Checks a password against a stored record, using the parameters stored in it. */
export async function verifyPassword(password: string, record: PasswordRecord): Promise<boolean> {
  if (!usable(record)) return false;
  const expected = Buffer.from(record.hash, "base64");
  const actual = await derive(password, Buffer.from(record.salt, "base64"), record);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export class HouseStore {
  private readonly file: string;
  /**
   * The file as last read, against its size, modified time and inode: a request with a cookie asks for the secret and
   * the epoch, once for each mind it might be for, so the request path costs one stat, not a read and a parse each
   * time. A change made by hand (deleting the file to recover) is seen on the next request.
   */
  private cache: { signature: string; state: HouseFile } | null = null;

  constructor(readonly dir: string, readonly scryptParams: ScryptParams = DEFAULT_SCRYPT) {
    this.file = path.join(dir, "house.json");
  }

  private signature(): string | null {
    try {
      const info = statSync(this.file);
      return `${info.size}:${info.mtimeMs}:${info.ino}`;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new HouseStoreError("house.json cannot be read");
    }
  }

  private read(): HouseFile {
    const signature = this.signature();
    if (signature === null) {
      this.cache = null;
      return { version: 1, password: null, secret: null, epoch: 0 };
    }
    if (this.cache?.signature === signature) return this.cache.state;
    const state = this.readFile();
    this.cache = { signature, state };
    return state;
  }

  private readFile(): HouseFile {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.file, "utf8"));
    } catch {
      throw new HouseStoreError("house.json cannot be read");
    }
    const f = parsed as Partial<HouseFile> | null;
    const password = f?.password ?? null;
    const secret = f?.secret ?? null;
    if (
      !f ||
      typeof f !== "object" ||
      f.version !== 1 ||
      !Number.isInteger(f.epoch) ||
      (password !== null && typeof password !== "object") ||
      (secret !== null && typeof secret !== "string")
    ) {
      throw new HouseStoreError("house.json is not in a shape this version understands");
    }
    return { version: 1, password, secret, epoch: f.epoch as number };
  }

  private write(state: HouseFile): void {
    mkdirSync(this.dir, { recursive: true });
    const temp = path.join(this.dir, `house.json.${randomBytes(6).toString("hex")}.tmp`);
    try {
      writeFileSync(temp, JSON.stringify(state, null, 2), { mode: 0o600 });
      try {
        chmodSync(temp, 0o600);
      } catch {
        /* the OS has no modes (Windows): the directory's own access is what protects it */
      }
      renameSync(temp, this.file);
    } catch (error) {
      rmSync(temp, { force: true });
      this.cache = null;
      throw error;
    }
    // The next read stats the file and finds the new signature: it reads what was just written once, then caches it.
    this.cache = null;
  }

  passwordSet(): boolean {
    return this.read().password !== null;
  }

  epoch(): number {
    return this.read().epoch;
  }

  /** The signing secret if one exists; it is not made here. */
  secretIfAny(): Buffer | null {
    const secret = this.read().secret;
    return secret ? Buffer.from(secret, "base64") : null;
  }

  /** The signing secret, made (and kept) the first time it is needed. */
  secret(): Buffer {
    const state = this.read();
    if (state.secret) return Buffer.from(state.secret, "base64");
    const secret = randomBytes(32);
    this.write({ ...state, secret: secret.toString("base64") });
    return secret;
  }

  passwordRecord(): PasswordRecord | null {
    return this.read().password;
  }

  /** Sets the password only if none is set. The check and the write run with nothing in between. */
  setPasswordIfNone(record: PasswordRecord): boolean {
    const state = this.read();
    if (state.password) return false;
    this.write({ ...state, password: record });
    return true;
  }

  /** Replaces the password and raises the epoch, so every earlier session stops working. Returns the new epoch. */
  replacePassword(record: PasswordRecord): number {
    const state = this.read();
    const epoch = state.epoch + 1;
    this.write({ ...state, password: record, epoch });
    return epoch;
  }

  /** Raises the epoch: every earlier session stops working. Returns the new epoch. */
  bumpEpoch(): number {
    const state = this.read();
    const epoch = state.epoch + 1;
    this.write({ ...state, epoch });
    return epoch;
  }
}
