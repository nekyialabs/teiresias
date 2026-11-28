/**
 * A throwaway database for the recall harness, with the real migrations applied, and nothing else on the machine touched.
 *
 *   pglite  Postgres in WebAssembly with pgvector, served on a free port chosen by the OS. The default: it needs
 *           nothing installed, so it is what CI and the smoke test use.
 *   pg      A real Postgres from a bundle (TEIRESIAS_PG_BIN, or --pg-bin): its own temp data folder, a free port, a
 *           password-less superuser that is reachable only on 127.0.0.1, all removed on stop. It never reads a
 *           house's folder or another Postgres's data, and it never uses a fixed port.
 *
 * Either way the search code reaches it the way it reaches a mind's database: an Env with a connection string, the
 * production pool, the production query layer.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, existsSync, mkdtempSync, openSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { Client } from "pg";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

import { migrate, pgClientExecutor, pgliteExecutor, readMigrationFiles } from "../../src/db/migrate";
import { openBundle, runTool, toolEnvironment } from "../../src/install/postgres";
import { closePool } from "../../src/pool";
import type { Env } from "../../src/types";

export type BackendKind = "pglite" | "pg";

export interface Backend {
  kind: BackendKind;
  /** One line for the report: what this database is. */
  description: string;
  env: Env;
  stop(): Promise<void>;
}

function envFor(connectionString: string): Env {
  return { POSTGRES: { connectionString }, MIND_TENANT_SLUG: "WREN" } as unknown as Env;
}

export async function startPglite(): Promise<Backend> {
  const db = await PGlite.create({ extensions: { vector } });
  await migrate(pgliteExecutor(db), readMigrationFiles());
  const server = new PGLiteSocketServer({ db, host: "127.0.0.1", port: 0, maxConnections: 32 });
  await server.start();
  const connectionString = `postgresql://postgres@${server.getServerConn()}/postgres`;
  return {
    kind: "pglite",
    description: "PGlite (Postgres in WebAssembly) with pgvector, real migrations",
    env: envFor(connectionString),
    async stop() {
      await closePool(connectionString);
      await server.stop();
      await new Promise((resolve) => setImmediate(resolve));
      await db.close();
    },
  };
}

/** A port the OS says is free right now. */
async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Wait until the new Postgres takes a connection, or say that it did not. */
async function waitUntilReady(port: number, child: ChildProcess): Promise<void> {
  for (let attempt = 0; attempt < 120; attempt++) {
    if (child.exitCode !== null) break;
    const probe = new Client({ connectionString: `postgresql://postgres@127.0.0.1:${port}/postgres`, connectionTimeoutMillis: 1000 });
    try {
      await probe.connect();
      await probe.end();
      return;
    } catch {
      await probe.end().catch(() => undefined);
      await sleep(250);
    }
  }
  throw new Error("The temp Postgres did not start (its log is in the temp folder, removed on exit).");
}

export async function startRealPostgres(binDir: string): Promise<Backend> {
  const bundle = await openBundle(binDir);
  if (!bundle.pgvector) throw new Error(`The Postgres bundle at ${binDir} has no pgvector (no vector.control beside it).`);
  const root = mkdtempSync(path.join(os.tmpdir(), "teiresias-recall-pg-"));
  const data = path.join(root, "data");
  const log = path.join(root, "postgres.log");
  let child: ChildProcess | null = null;
  let exited: Promise<void> = Promise.resolve();
  const port = await freePort();

  const cleanup = async (): Promise<void> => {
    if (child) {
      // pg_ctl finds the postmaster by the pid file in our own data folder and asks it to stop; if it will not, it is ended.
      await runTool(bundle.program("pg_ctl"), ["-D", data, "-m", "fast", "-w", "stop"], { timeoutMs: 60_000 }).catch(() => undefined);
      await Promise.race([exited, sleep(15_000)]);
      if (child.exitCode === null) child.kill();
      await Promise.race([exited, sleep(5_000)]);
      child = null;
    }
    // The data folder is ours (made just above), and only that folder is removed.
    for (let attempt = 0; attempt < 5 && existsSync(root); attempt++) {
      try {
        rmSync(root, { recursive: true, force: true });
      } catch {
        await sleep(500);
      }
    }
  };

  try {
    const init = await runTool(
      bundle.program("initdb"),
      ["-D", data, "-U", "postgres", "-A", "trust", "-E", "UTF8", "--locale=C", "--locale-provider=builtin", "--builtin-locale=C.UTF-8", "--no-instructions"],
      { timeoutMs: 120_000 },
    );
    if (init.code !== 0) throw new Error(`initdb failed: ${init.stderr.trim().split(/\r?\n/).pop() ?? ""}`);

    // The postmaster is our own child, started hidden (no console window on Windows), its words going to a log in the temp folder.
    // Fast and unsafe on purpose: it is a throwaway database that nothing depends on.
    const logFd = openSync(log, "a");
    const postmaster = spawn(
      bundle.program("postgres"),
      ["-D", data, "-p", String(port), "-c", "listen_addresses=127.0.0.1", "-c", "fsync=off", "-c", "synchronous_commit=off", "-c", "full_page_writes=off"],
      { env: toolEnvironment(), stdio: ["ignore", logFd, logFd], windowsHide: true },
    );
    closeSync(logFd);
    child = postmaster;
    exited = new Promise((resolve) => postmaster.once("exit", () => resolve()));
    postmaster.once("error", () => undefined);
    await waitUntilReady(port, postmaster);

    const admin = new Client({ connectionString: `postgresql://postgres@127.0.0.1:${port}/postgres` });
    await admin.connect();
    try {
      await admin.query("CREATE DATABASE recall");
    } finally {
      await admin.end();
    }
    const connectionString = `postgresql://postgres@127.0.0.1:${port}/recall`;
    const client = new Client({ connectionString });
    await client.connect();
    try {
      await migrate(pgClientExecutor(client), readMigrationFiles());
    } finally {
      await client.end();
    }
    return {
      kind: "pg",
      description: `PostgreSQL ${bundle.version} with pgvector ${bundle.pgvector}, real migrations, temp cluster on 127.0.0.1:${port}`,
      env: envFor(connectionString),
      async stop() {
        await closePool(connectionString);
        await cleanup();
      },
    };
  } catch (e) {
    await cleanup();
    throw e;
  }
}
