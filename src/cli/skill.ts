/**
 * `teiresias skill`: put the program's copy of the skill where a Claude Code mind reads it, and keep it current.
 *
 *   skill install [--to <skills folder>] [--force]   copy it into <skills folder>/teiresias (default ~/.claude/skills), with a marker beside it, and
 *                                                    record the folder in the house. A folder that is not one it made is refused unless --force.
 *   skill status                                     each recorded install: its version, and whether it matches the program's copy (files changed by
 *                                                    hand are named).
 *   skill update [--force]                           refresh every recorded install. A file changed by hand is kept, the new one is written beside it
 *                                                    as <file>.teiresias-new, and it is said; --force writes over it.
 *   skill pack --out <file.zip> [--force]            a zip of the skill, for an app that takes a skill as an upload (Claude Desktop, claude.ai).
 *
 * Exit codes: 0 done, 1 it could not be done (or an install could not be refreshed), 2 the command was not understood. The logic is in
 * src/install/skill.ts; everything said is in src/voice/cli.ts. `teiresias update` calls refreshAfterUpdate when a version is in.
 */
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import type { Layout } from "../install/paths";
import {
  SkillError, defaultSkillsFolder, lookAtInstall, packEntries, programVersion, readInstalls, recordInstall, refreshInstalls, skillFolderIn, skillSourceOf, syncSkill,
  type RefreshOutcome,
} from "../install/skill";
import { inspectHome } from "../install/setup";
import * as say from "../voice/cli";
import type { Flags } from "./args";
import type { CliIO } from "./index";
// @ts-expect-error a plain JavaScript module (the release's zip writer), with no type declarations
import { writeZip } from "../../scripts/release/lib/zip.mjs";

export interface SkillCommandContext {
  layout: Layout;
  appRoot: string | null;
  flags: Flags;
  io: CliIO;
  /** Tests only: stands in for the person's home folder, where Claude Code's skills folder is. */
  userHome?: string;
}

export async function skillCommand(sub: string | undefined, c: SkillCommandContext): Promise<number> {
  if (sub === undefined) {
    c.io.err(say.SKILL_NEEDS_SUBCOMMAND);
    return 2;
  }
  if (sub !== "install" && sub !== "status" && sub !== "update" && sub !== "pack") {
    c.io.err(say.SKILL_UNKNOWN_SUBCOMMAND(sub));
    return 2;
  }
  // What can be refused from the arguments alone is, before anything is read.
  if (sub === "pack") {
    if (!c.flags.out) {
      c.io.err(say.SKILL_PACK_NEEDS_OUT);
      return 2;
    }
    if (!c.flags.out.toLowerCase().endsWith(".zip")) {
      c.io.err(say.SKILL_PACK_NEEDS_ZIP(c.flags.out));
      return 2;
    }
  }
  try {
    switch (sub) {
      case "install":
        return install(c);
      case "status":
        return status(c);
      case "update":
        return update(c);
      default:
        return await pack(c);
    }
  } catch (error) {
    if (error instanceof SkillError) {
      c.io.err(error.code === "no-source" ? say.SKILL_NO_SOURCE : error.message);
      return 1;
    }
    throw error;
  }
}

/** The program's copy, or the reason there is none. */
function sourceOf(c: SkillCommandContext): string {
  const source = skillSourceOf(c.appRoot);
  if (!source) throw new SkillError("no-source", say.SKILL_NO_SOURCE);
  return source;
}

function install(c: SkillCommandContext): number {
  const source = sourceOf(c);
  const base = c.flags.to ? path.resolve(c.flags.to) : defaultSkillsFolder(c.userHome ?? os.homedir());
  const dest = skillFolderIn(base);
  const report = syncSkill({ source, dest, version: programVersion(c.appRoot), force: c.flags.force });
  for (const line of say.SKILL_SYNCED(report)) c.io.out(line);
  // The house keeps the list; a folder that is not a house has no place to keep one.
  if (inspectHome(c.layout) === "initialized") {
    recordInstall(c.layout.dataDir, dest);
    c.io.out(say.SKILL_RECORDED(c.layout.dataDir));
  } else {
    c.io.out(say.SKILL_NOT_RECORDED);
  }
  return 0;
}

function status(c: SkillCommandContext): number {
  const installs = readInstalls(c.layout.dataDir);
  if (installs.length === 0) {
    c.io.out(say.SKILL_STATUS_NONE);
    return 0;
  }
  const source = sourceOf(c);
  const program = programVersion(c.appRoot);
  c.io.out(say.SKILL_STATUS_PROGRAM(program));
  for (const dest of installs) for (const line of say.SKILL_STATUS({ ...lookAtInstall(dest, source), program })) c.io.out(line);
  return 0;
}

/** Says what a set of refreshes did; returns whether any of them needs the person's attention (it could not be done). */
function tellOutcomes(outcomes: readonly RefreshOutcome[], io: CliIO): boolean {
  let problem = false;
  for (const o of outcomes) {
    switch (o.result.kind) {
      case "refreshed":
        for (const line of say.SKILL_SYNCED(o.result.report)) io.out(line);
        break;
      case "gone":
        io.out(say.SKILL_GONE(o.path));
        break;
      case "unmarked":
        io.err(say.SKILL_UNMARKED_SKIPPED(o.path));
        problem = true;
        break;
      case "failed":
        io.err(say.SKILL_REFRESH_FAILED(o.path, o.result.why));
        problem = true;
        break;
    }
  }
  return problem;
}

function update(c: SkillCommandContext): number {
  if (readInstalls(c.layout.dataDir).length === 0) {
    c.io.out(say.SKILL_UPDATE_NONE);
    return 0;
  }
  const source = sourceOf(c);
  const outcomes = refreshInstalls({ home: c.layout.dataDir, source, version: programVersion(c.appRoot), force: c.flags.force });
  return tellOutcomes(outcomes, c.io) ? 1 : 0;
}

async function pack(c: SkillCommandContext): Promise<number> {
  const source = sourceOf(c);
  const out = path.resolve(c.flags.out!);
  if (existsSync(out) && !c.flags.force) {
    c.io.err(say.SKILL_PACK_EXISTS(c.flags.out!));
    return 1;
  }
  const entries = packEntries(source);
  await writeZip(out, [{ name: "teiresias/", dir: true }, ...entries.map((e) => ({ ...e, mode: 0o644 }))]);
  c.io.out(say.SKILL_PACKED(c.flags.out!, entries.length, programVersion(c.appRoot)));
  return 0;
}
