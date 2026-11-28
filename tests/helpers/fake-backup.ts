// A small backup folder made by hand, with a manifest that is right about it: for the tests of what a restore will and
// will not accept, which need no Postgres.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { MANIFEST_FILE, MANIFEST_FORMAT, sha256Text, type BackupManifest } from "../../src/install/backup";

export function makeFakeBackup(
  roots: string[],
  options: { postgres?: string | null; label?: string } = {},
): { dir: string; manifest: BackupManifest } {
  const dir = mkdtempSync(path.join(tmpdir(), "teiresias-bk-"));
  roots.push(dir);
  mkdirSync(path.join(dir, "db"));
  mkdirSync(path.join(dir, "config"));
  mkdirSync(path.join(dir, "data"));
  writeFileSync(path.join(dir, "db", "mind_wren.dump"), "PGDMP-pretend");
  writeFileSync(path.join(dir, "config", "teiresias.env"), "BASE_MIND_SLUG=WREN\nA=1\n");
  writeFileSync(path.join(dir, "data", "house.json"), "{}\n");
  const entry = (rel: string, text: string) => ({ path: rel, bytes: Buffer.byteLength(text), sha256: sha256Text(text) });
  const manifest: BackupManifest = {
    format: MANIFEST_FORMAT,
    createdAt: "2026-10-31T18:15:00.000Z",
    postgres: options.postgres === undefined ? "18.6" : options.postgres,
    pgvector: "0.8.7",
    migrations: "0004",
    minds: [{ ...entry("db/mind_wren.dump", "PGDMP-pretend"), slug: "WREN", label: options.label ?? "Wren", source: "settings", database: "mind_wren", role: "mind_wren_app" }],
    files: [entry("config/teiresias.env", "BASE_MIND_SLUG=WREN\nA=1\n"), entry("data/house.json", "{}\n")],
  };
  writeFileSync(path.join(dir, MANIFEST_FILE), JSON.stringify(manifest));
  return { dir, manifest };
}
