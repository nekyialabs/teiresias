/**
 * What the house's own routes use to start an update from the Update page, and to say why it cannot be started. It is held by the
 * house's `Updates` object (src/updates/updates.ts), which a mind is never given (`forMinds` in src/index.ts takes it off every
 * request that is for a mind), so nothing a mind can reach can start one.
 *
 * It does what `teiresias update` does before it starts the updater: reads the list again and checks its signature, and gathers the
 * facts step 1 judges. If anything is in the way it says what, and changes nothing. Otherwise it starts the updater
 * (src/updates/runner.ts) and answers at once with the run's name; the page follows the progress file.
 */
import { homedir } from "node:os";

import type { Layout } from "../install/paths";
import { realProbe, realOps } from "./real-ops";
import { houseNow, serviceKindOf } from "./house";
import { launchUpdater, newRunId, LaunchError } from "./runner";
import { refusalsOf, type Refusal } from "./refusals";
import { platformName, type Updates } from "./updates";
import type { Exec } from "../service/run";

export interface StarterOptions {
  layout: Layout;
  /** The program's folder. */
  installDir: string;
  env: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  exec?: Exec;
  /** Tests: how the updater is started. */
  launch?: typeof launchUpdater;
  userHome?: string;
}

export interface UpdateStarter {
  /** Why nothing can be started from the page, or the refusals found now. Reads the disk and the database; no network. */
  refusals(): Promise<Refusal[]>;
  /** Check again, now (the list, its signature, the facts), and start the updater. */
  start(version: string): Promise<{ started: true; runId: string } | { started: false; refusals: Refusal[] }>;
}

export function makeStarter(updates: Updates, o: StarterOptions): UpdateStarter {
  const platform = o.platform ?? process.platform;
  const opsFor = () =>
    realOps({
      layout: o.layout, installDir: o.installDir, env: o.env, platform, updates, from: updates.version, platformName: platformName(platform), probe: realProbe(),
      exec: o.exec, userHome: o.userHome, selfPid: process.pid,
    });
  return {
    async refusals() {
      const state = updates.rawState();
      const archive = state.newest?.archive ?? null;
      const release = state.newest?.release ?? null;
      if (!release || !archive) return [];
      const facts = await opsFor().gatherFacts({ release, archive, location: { kind: "folder", dir: o.installDir, label: "" } }, false, false);
      return refusalsOf(facts, "page");
    },
    async start(version) {
      const ops = opsFor();
      const verified = await ops.verified(version);
      if ("code" in verified) return { started: false, refusals: [verified] };
      const facts = await ops.gatherFacts(verified, true);
      const refusals = refusalsOf(facts, "page");
      if (refusals.length > 0) return { started: false, refusals };
      const { now } = houseNow(o.layout, process.pid);
      const service = now === "service" ? serviceKindOf(platform, o.userHome ?? homedir()) : null;
      const runId = newRunId();
      try {
        await (o.launch ?? launchUpdater)({
          layout: o.layout, installDir: o.installDir, env: o.env, kind: "update", runId, from: updates.version, to: version, from_: "page", service, platform, exec: o.exec,
        });
      } catch (error) {
        const why = error instanceof LaunchError ? error.message : "The updater could not be started.";
        return { started: false, refusals: [{ code: "mode-unknown", text: `${why} Nothing was changed.` }] };
      }
      return { started: true, runId };
    },
  };
}
