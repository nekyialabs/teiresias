/**
 * The one-time setup code: how the house is claimed.
 *
 * Only the person at the terminal may claim a house and set its password. `teiresias init` makes a code and prints
 * it; the dashboard's first-run page asks for it with the password; the server refuses the password without it.
 * That is what keeps a headless install, reached over a tailnet before anyone has chosen a password, from being
 * claimed by whoever reaches the address first.
 *
 * The code: 12 characters from an alphabet of 32 that leaves out what is mistaken for something else (no 0, 1, I
 * or O), shown as three groups of four (K7QM-2XVA-9BDT). 12 x 5 bits is 60 bits, drawn from the operating system's
 * random source. Typing it is forgiving about case, spaces and dashes.
 *
 *   <home>/setup-code.json
 *     { "version": 1, "code": "K7QM2XVA9BDT" | null, "createdAt": "<iso>", "usedAt": "<iso>" | null }
 *
 * Where it is kept, and what that relies on. The file is in the home, written whole through a temp file and a
 * rename, mode 0600 where the OS has modes. On Windows there are no modes: the file relies on the home's own access
 * list, which a folder under the user's profile (the default, %LOCALAPPDATA%\Teiresias) gets from the profile, so it
 * is readable by that user, SYSTEM and administrators and by no other account. It is the same protection that
 * house.json, minds.json and the settings file have. It is not copied into a backup.
 *
 * It has to be readable in the home, because `teiresias status` and `teiresias setup-code` show it again to the
 * person at the terminal (they may have lost the first printing). The server reads the file only to check a try:
 * it keeps no copy in memory, it compares in constant time, and it never puts the code in a response, a log line
 * or /health. A code is used up when the password is set: the file then holds no code, only when it was used.
 * Failed tries are limited per client by the same limiter as sign-in (house/session.ts); at 60 bits, 5 tries a
 * minute cannot reach a code in any lifetime.
 *
 * A file that exists but cannot be understood is not "no code": the code is then unusable until `teiresias
 * setup-code --new` replaces it, and nothing is claimed in the meantime.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

/** 2-9 and A-Z without I and O: 32 characters, so each random byte maps to a character without bias (a byte & 31). */
export const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
export const CODE_LENGTH = 12;
export const CODE_BITS = Math.log2(CODE_ALPHABET.length) * CODE_LENGTH;

export type SetupCodeState = "none" | "ready" | "used" | "damaged";

export interface SetupCodeRecord {
  version: 1;
  code: string | null;
  createdAt: string;
  usedAt: string | null;
}

/** A fresh code, as twelve characters with no dashes. */
export function newCode(random: (size: number) => Buffer = randomBytes): string {
  const bytes = random(CODE_LENGTH);
  let code = "";
  for (let i = 0; i < CODE_LENGTH; i += 1) code += CODE_ALPHABET[bytes[i] & 31];
  return code;
}

/** K7QM2XVA9BDT as K7QM-2XVA-9BDT. */
export function showCode(code: string): string {
  return code.match(/.{1,4}/g)?.join("-") ?? code;
}

/** What a person typed, made into twelve upper-case characters: spaces, dashes and case do not matter. */
export function normaliseCode(typed: string): string {
  return typed.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

const digest = (text: string): Buffer => createHash("sha256").update(text, "utf8").digest();

/** The file operations a write makes, so a test can see how the temp file is made. */
export interface SetupCodeIo {
  writeFileSync: typeof writeFileSync;
  chmodSync: typeof chmodSync;
  renameSync: typeof renameSync;
}

const REAL_IO: SetupCodeIo = { writeFileSync, chmodSync, renameSync };

/** A temp file older than this was left by a write that died (a write takes milliseconds). */
export const STALE_TEMP_MS = 10_000;

export class SetupCodeStore {
  private readonly file: string;

  constructor(readonly dir: string, private readonly io: SetupCodeIo = REAL_IO) {
    this.file = path.join(dir, "setup-code.json");
  }

  /**
   * Take away temp files a write that died left behind: one holds a code, and the code is a secret. Called when the
   * server starts and by `teiresias setup-code`/`init`. A temp file younger than a few seconds may be a write in
   * progress in another process, and is left. Returns how many were removed.
   */
  sweepTemps(now: number = Date.now()): number {
    let removed = 0;
    let names: string[];
    try {
      names = readdirSync(this.dir);
    } catch {
      return 0;
    }
    for (const name of names) {
      if (!/^setup-code.json.[0-9a-f]+.tmp$/.test(name)) continue;
      const file = path.join(this.dir, name);
      try {
        if (now - statSync(file).mtimeMs < STALE_TEMP_MS) continue;
        rmSync(file, { force: true });
        removed += 1;
      } catch {
        /* gone already, or not ours to remove: the next sweep tries again */
      }
    }
    return removed;
  }

  /** Take the code file away altogether (a code that could not be marked used must not be left to be read). */
  discard(): void {
    rmSync(this.file, { force: true });
  }

  private read(): SetupCodeRecord | null {
    if (!existsSync(this.file)) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.file, "utf8"));
    } catch {
      throw new SetupCodeError("setup-code.json cannot be read");
    }
    const f = parsed as Partial<SetupCodeRecord> | null;
    const codeOk = f !== null && typeof f === "object" && (f.code === null || (typeof f.code === "string" && f.code.length === CODE_LENGTH));
    if (!f || typeof f !== "object" || f.version !== 1 || !codeOk || typeof f.createdAt !== "string" || !(f.usedAt === null || typeof f.usedAt === "string")) {
      throw new SetupCodeError("setup-code.json is not in a shape this version understands");
    }
    return { version: 1, code: f.code as string | null, createdAt: f.createdAt, usedAt: f.usedAt as string | null };
  }

  private write(record: SetupCodeRecord): void {
    mkdirSync(this.dir, { recursive: true });
    const temp = path.join(this.dir, `setup-code.json.${randomBytes(6).toString("hex")}.tmp`);
    try {
      // Made private and new in one step (never open to others for a moment, never over a file that is there).
      this.io.writeFileSync(temp, JSON.stringify(record, null, 2), { mode: 0o600, flag: "wx" });
      try {
        this.io.chmodSync(temp, 0o600);
      } catch {
        /* the OS has no modes (Windows): the home's own access list is what protects it */
      }
      this.io.renameSync(temp, this.file);
    } catch (error) {
      rmSync(temp, { force: true });
      throw error;
    }
  }

  state(): SetupCodeState {
    try {
      const record = this.read();
      if (!record) return "none";
      return record.code ? "ready" : "used";
    } catch {
      return "damaged";
    }
  }

  /** Make a code (replacing any earlier one) and return it with its time. For the command line; the server never calls this. */
  issue(now: Date = new Date()): { code: string; createdAt: string } {
    this.sweepTemps();
    const code = newCode();
    const createdAt = now.toISOString();
    this.write({ version: 1, code, createdAt, usedAt: null });
    return { code, createdAt };
  }

  /** The code, for the command line to show the person at the terminal. Null when there is none to show. */
  reveal(): { code: string; createdAt: string } | null {
    const record = this.read();
    return record?.code ? { code: record.code, createdAt: record.createdAt } : null;
  }

  /** When the code that was made was used, or null (never made, or not yet used). */
  usedAt(): string | null {
    return this.read()?.usedAt ?? null;
  }

  /** Whether what was typed is the code. Constant time; false when there is no code to be right about. */
  check(typed: string): boolean {
    let record: SetupCodeRecord | null;
    try {
      record = this.read();
    } catch {
      return false;
    }
    // Something is always compared, and always the same amount of it, so a missing code takes as long as a wrong one.
    const wanted = digest(record?.code ?? "\0no-code");
    const given = digest(normaliseCode(typed).slice(0, 64));
    return timingSafeEqual(wanted, given) && record?.code != null;
  }

  /** The code is used up: it is taken out of the file and the time is kept. */
  markUsed(now: Date = new Date()): void {
    const record = this.read();
    if (!record || !record.code) return;
    this.write({ version: 1, code: null, createdAt: record.createdAt, usedAt: now.toISOString() });
  }
}

export class SetupCodeError extends Error {}
