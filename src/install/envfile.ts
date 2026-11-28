/**
 * The env-style file that holds the house's generated secrets (teiresias.env): KEY=VALUE lines, # comments, no
 * shell, no expansion. Written through a temp file and a rename with mode 0600 where the OS has modes. The values
 * this app generates are plain letters and digits, so nothing needs quoting; a value someone edits in by hand may be
 * wrapped in one pair of quotes, which is taken off.
 */
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";

export type EnvEntries = Record<string, string>;

export function parseEnvText(text: string): EnvEntries {
  const out: EnvEntries = {};
  for (const raw of text.replace(/^﻿/, "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = line.slice(eq + 1).trim();
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

/**
 * A value as it is written, so that reading it back gives exactly it. parseEnvText trims a value and takes one pair of
 * matching quotes off it, so a value that starts and ends with the same quote, or has a space at either end, would not
 * come back as it went in (a mind called "Wren", with the quotes, would come back as Wren). Such a value is wrapped in the
 * other kind of quote (one pair is all that is taken off, so what is inside needs no escaping). Every other value is
 * written as it is, as it always was.
 */
export function encodeValue(value: string): string {
  const quoted = value.length >= 2 && ((value.startsWith("\"") && value.endsWith("\"")) || (value.startsWith("'") && value.endsWith("'")));
  if (!quoted && value === value.trim()) return value;
  return value.startsWith("\"") ? `'${value}'` : `"${value}"`;
}

export function renderEnvText(entries: EnvEntries, header: string[] = []): string {
  const lines = header.map((h) => (h ? `# ${h}` : "#"));
  if (lines.length) lines.push("");
  for (const [key, value] of Object.entries(entries)) {
    if (/[\r\n]/.test(value)) throw new Error(`the value of ${key} has a line break`);
    lines.push(`${key}=${encodeValue(value)}`);
  }
  return `${lines.join("\n")}\n`;
}

/** Write a private file (the folder is made if need be): temp file, mode 0600, rename. */
export function writePrivateFile(file: string, contents: string | Buffer): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(temp, contents, { mode: 0o600 });
    try {
      chmodSync(temp, 0o600);
    } catch {
      /* the OS has no modes (Windows): the folder under the user's profile is what protects it */
    }
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** A random value of letters and digits only: safe in a URL, an env file, a SQL password and a SCRAM verifier. */
export function newSecret(bytes = 24): string {
  return randomBytes(bytes).toString("hex");
}

/**
 * `text` with the setting `key` set to `value` (or taken out when `value` is null), everything else left exactly as
 * it is: comments, order, line endings. A key that is only mentioned in a comment is not the setting; if the key is
 * not there it is added at the end. The last line that sets a key wins when the file is read, so that one is the
 * line changed and any earlier one for the same key is dropped.
 */
export function setEnvValue(text: string, key: string, value: string | null): string {
  if (value !== null && /[\r\n]/.test(value)) throw new Error(`the value of ${key} has a line break`);
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text === "" ? [] : text.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  const isSetting = (line: string): boolean => {
    const trimmed = line.trim();
    if (trimmed.startsWith("#")) return false;
    const eq = trimmed.indexOf("=");
    return eq > 0 && trimmed.slice(0, eq).trim() === key;
  };
  let last = -1;
  lines.forEach((line, index) => {
    if (isSetting(line)) last = index;
  });
  const kept: string[] = [];
  let placed = false;
  lines.forEach((line, index) => {
    if (!isSetting(line)) return void kept.push(line);
    if (index !== last) return;
    if (value !== null) kept.push(`${key}=${encodeValue(value)}`);
    placed = true;
  });
  if (!placed && value !== null) kept.push(`${key}=${encodeValue(value)}`);
  return kept.length === 0 ? "" : `${kept.join(newline)}${newline}`;
}
