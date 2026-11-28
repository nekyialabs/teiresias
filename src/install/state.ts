/**
 * install.json, in the home: what the install knows about itself. Whether init finished, the ports Postgres and
 * the server use (chosen free at init and again at start if they have been taken since), and the Postgres major
 * version the cluster was made with. No secret is in it.
 */
import { existsSync, readFileSync } from "node:fs";

import { writePrivateFile } from "./envfile";
import * as say from "../voice/cli";

export const STATE_FORMAT = 1;

export interface InstallState {
  format: typeof STATE_FORMAT;
  createdAt: string;
  /** False until init has made the cluster, the config and the base mind; true after. */
  initialized: boolean;
  pgPort: number;
  serverPort: number;
  /** The slug of the mind init made. */
  baseSlug: string;
  /** From the bundle that made the cluster, e.g. "18.6". A cluster is only started by the same major version. */
  pgVersion: string | null;
}

export class StateError extends Error {}

export function readState(file: string): InstallState | null {
  if (!existsSync(file)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new StateError(say.STATE_UNREADABLE);
  }
  const s = parsed as Partial<InstallState> | null;
  if (
    !s || typeof s !== "object" || s.format !== STATE_FORMAT || typeof s.createdAt !== "string" || typeof s.initialized !== "boolean" ||
    !Number.isInteger(s.pgPort) || !Number.isInteger(s.serverPort) || typeof s.baseSlug !== "string"
  ) {
    throw new StateError(say.STATE_NOT_UNDERSTOOD);
  }
  return { ...(s as InstallState), pgVersion: typeof s.pgVersion === "string" ? s.pgVersion : null };
}

export function writeState(file: string, state: InstallState): void {
  writePrivateFile(file, `${JSON.stringify(state, null, 2)}\n`);
}
