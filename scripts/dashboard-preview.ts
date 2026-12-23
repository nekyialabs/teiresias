/**
 * The dashboard on the demo world, with no database to set up and no sign-in: `npm run dashboard:preview`.
 *
 * Two in-process databases (PGlite, as the tests use) are seeded with the invented minds of scripts/demo (Wren
 * and Orrin, see its README), the house is given a throwaway password, and every /api call is answered by the
 * real router with a house session (or, with `--as mind`, Wren's own session, for the /self pages). Everything
 * else is served from dashboard/dist, so build it first (`npm --prefix dashboard run build`).
 *
 *   npm run dashboard:preview                 # http://localhost:8798
 *   npm run dashboard:preview -- --port 9000 --as mind
 *
 * Nothing leaves this process: the embedder is the demo's deterministic stand-in and every outward flow is off
 * except Wren's embedding, which the stand-in answers. It is for looking at pages and taking screenshots
 * (scripts/dashboard-shots.mjs), never for a real mind.
 */

import { mkdtemp, readFile, rm } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import { ORRIN, WREN } from "./demo/world";
import { quietly, seedWorld } from "./demo/seed";
import { startTestDb } from "../tests/helpers/test-db";
import { appHandlers, fetchWith } from "../src/index";
import { CLIENT_ADDRESS_HEADER, House, envMindSlug } from "../src/house/house";
import { SESSION_COOKIE } from "../src/house/session";
import { Minds } from "../src/minds/minds";
import type { Env } from "../src/types";

const DIST = path.resolve(__dirname, "../dashboard/dist");
const TYPES: Record<string, string> = {
  ".js": "text/javascript", ".css": "text/css", ".html": "text/html; charset=utf-8", ".woff2": "font/woff2", ".ttf": "font/ttf",
  ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json", ".txt": "text/plain",
};
const BASE_KEY = "preview-wren-key";
const ORRIN_KEY = "preview-orrin-key";

function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 && process.argv[at + 1] ? process.argv[at + 1] : fallback;
}

async function main(): Promise<void> {
  const port = Number(arg("port", "8798"));
  const as = arg("as", "house");
  try {
    await readFile(path.join(DIST, "index.html"));
  } catch {
    throw new Error("dashboard/dist is not built: run `npm --prefix dashboard run build` first.");
  }

  const wren = await startTestDb({ MIND_TIMEZONE: WREN.timezone, MIND_NAME: WREN.name, MIND_PRONOUNS: WREN.pronouns } as Partial<Env>);
  const orrin = await startTestDb({ MIND_TIMEZONE: ORRIN.timezone, MIND_NAME: ORRIN.name, MIND_PRONOUNS: ORRIN.pronouns } as Partial<Env>);
  process.stdout.write("Seeding the demo world (about a minute)…\n");
  await quietly(() => seedWorld(wren.env, WREN, { embedder: "fake", withFlows: true, ticks: 3 }));
  await quietly(() => seedWorld(orrin.env, ORRIN, { embedder: "fake", ticks: 2 }));

  const dir = await mkdtemp(path.join(tmpdir(), "teiresias-preview-"));
  const house = new House({ dir, scrypt: { N: 1024, r: 8, p: 1, keylen: 64 } });
  // A throwaway password, so the gate treats the house as set up; nobody signs in with it.
  house.store.setPasswordIfNone({ algorithm: "scrypt", salt: "cHJldmlldw==", hash: "cHJldmlldw==", setAt: new Date().toISOString(), N: 1024, r: 8, p: 1, keylen: 64 });
  const env = {
    ...wren.env,
    MIND_API_KEY: BASE_KEY,
    MIND_NAME: WREN.name,
    MIND_PRONOUNS: WREN.pronouns,
    MIND_TIMEZONE: WREN.timezone,
    TENANT_SLUGS: "ORRIN",
    POSTGRES_ORRIN: orrin.env.POSTGRES,
    IMAGES_ORRIN: {},
    ORRIN_MIND_API_KEY: ORRIN_KEY,
    ORRIN_MIND_NAME: ORRIN.name,
    ORRIN_MIND_PRONOUNS: ORRIN.pronouns,
    ORRIN_MIND_TIMEZONE: ORRIN.timezone,
    HOUSE: house,
  } as unknown as Env;
  const slug = envMindSlug(env);
  // The minds as the house manages them (settings, pause, the list on System). No provisioner: nothing can be made or dropped here.
  (env as unknown as { MINDS: Minds }).MINDS = new Minds({ dir, host: "127.0.0.1", port: 1, provisioner: null, baseSlug: slug });
  const cookie = `${SESSION_COOKIE}=${as === "mind" ? house.issueMind(slug, BASE_KEY) : house.issueHouse()}`;

  const server = http.createServer((req, res) => {
    void (async () => {
      const url = req.url ?? "/";
      if (/^\/(api|health|img)(\/|$|\?)/.test(url)) {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
        headers.set("cookie", cookie);
        headers.set(CLIENT_ADDRESS_HEADER, "127.0.0.1");
        const body = req.method === "GET" || req.method === "HEAD" ? undefined : Buffer.concat(chunks);
        const answer = await fetchWith(new Request(`http://localhost${url}`, { method: req.method, headers, body }), env, appHandlers);
        res.writeHead(answer.status, Object.fromEntries(answer.headers));
        res.end(Buffer.from(await answer.arrayBuffer()));
        return;
      }
      const file = path.join(DIST, path.normalize(decodeURIComponent(url.split(/[?#]/)[0])).replace(/^(\.\.[/\\])+/, ""));
      try {
        const bytes = await readFile(file);
        res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" });
        res.end(bytes);
      } catch {
        res.writeHead(200, { "content-type": TYPES[".html"] });
        res.end(await readFile(path.join(DIST, "index.html")));
      }
    })().catch((error: unknown) => {
      res.writeHead(500, { "content-type": "text/plain" });
      res.end(String(error));
    });
  });

  const stop = async (): Promise<void> => {
    server.close();
    await wren.stop();
    await orrin.stop();
    await rm(dir, { recursive: true, force: true });
    process.exit(0);
  };
  process.on("SIGINT", () => void stop());
  process.on("SIGTERM", () => void stop());
  server.listen(port, "127.0.0.1", () => {
    process.stdout.write(`The dashboard on the demo world, as ${as === "mind" ? `${WREN.name} (the mind's own view, /self)` : "the house"}: http://localhost:${port}\nslug ${slug}\nready\n`);
  });
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
