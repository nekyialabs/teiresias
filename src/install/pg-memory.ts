/**
 * How much memory the bundled Postgres is given, from the machine's own (27 Nov 2026, the optimisation plan's A4).
 *
 * Postgres's defaults are sized for any machine at all: shared_buffers 128 MB (its cache of the database) and
 * maintenance_work_mem 64 MB (the room an index build has). A mind of 100,000 memories is about 1 GB, so after a
 * restart its first search read the disk for nearly everything (7.3 s, then 0.43 s), and from about 18,000
 * memories its vector index no longer fit in 64 MB to build: putting back a 100k mind took 8.5 minutes of index
 * building instead of 2.
 *
 * Each is a share of the machine's memory between a floor (the default, so a small machine is as before) and a
 * ceiling, and is passed to `postgres` with -c when it starts, so a house made before this gets it on its next
 * start too. A setting the person has made themselves, in postgresql.conf or with ALTER SYSTEM, is theirs: it is
 * left alone and not passed.
 */

const MB = 1024 * 1024;

/** A setting: its name, its share of the machine's memory, and its floor and ceiling in megabytes. */
interface Sized {
  name: string;
  share: number;
  floorMb: number;
  ceilingMb: number;
}

const SIZED: readonly Sized[] = [
  // An eighth of the machine for the cache, up to 1 GB: a 100k mind's whole database on a 8 GB machine or larger.
  { name: "shared_buffers", share: 1 / 8, floorMb: 128, ceilingMb: 1024 },
  // A sixteenth for an index build (or a vacuum), up to 1 GB: a 100k vector index in one go on a 16 GB machine.
  { name: "maintenance_work_mem", share: 1 / 16, floorMb: 64, ceilingMb: 1024 },
];

/** The names of the settings a configuration file sets: uncommented `name = value` lines, any case. */
export function settingsSetIn(conf: string): Set<string> {
  const set = new Set<string>();
  for (const raw of conf.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const m = /^([A-Za-z_][A-Za-z0-9_.]*)\s*(=|\s)\s*\S/.exec(line);
    if (m) set.add(m[1].toLowerCase());
  }
  return set;
}

/**
 * The `-c name=value` arguments for `postgres`: each sized setting from `totalBytes` (os.totalmem()), in whole
 * megabytes, unless one of the configuration files (`confs`, their text) already sets it.
 */
export function memoryArgs(totalBytes: number, confs: readonly string[] = []): string[] {
  const own = new Set<string>();
  for (const conf of confs) for (const name of settingsSetIn(conf)) own.add(name);
  const args: string[] = [];
  for (const s of SIZED) {
    if (own.has(s.name)) continue;
    const mb = Math.min(s.ceilingMb, Math.max(s.floorMb, Math.floor((totalBytes * s.share) / MB)));
    args.push("-c", `${s.name}=${mb}MB`);
  }
  return args;
}
