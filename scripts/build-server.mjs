/**
 * Bundle the command line (src/cli/bin.ts) and everything it reaches into one file, dist/cli.mjs, that runs with
 * plain `node`: no tsx, no node_modules at runtime.
 *
 *   npm run build:server      then      node dist/cli.mjs start
 *
 * The app's other files travel beside it, not inside it: migrations/postgres, dashboard/dist and the Postgres
 * bundle (src/cli/app-root.ts finds them). esbuild is the one tsx already depends on; it is found through tsx so no
 * package is added. Nothing here is minified: a stack trace from the bundle stays readable.
 */
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(root, "package.json"));
// esbuild is installed under tsx; resolve it from there.
const esbuild = createRequire(require.resolve("tsx/package.json"))("esbuild");

const out = path.join(root, "dist", "cli.mjs");
mkdirSync(path.dirname(out), { recursive: true });

const result = await esbuild.build({
  entryPoints: [path.join(root, "src", "cli", "bin.ts")],
  outfile: out,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  sourcemap: false,
  minify: false,
  legalComments: "none",
  // pg looks for the optional native driver only when asked for it; it is not part of the install.
  external: ["pg-native"],
  // The cue's list of common English words travels inside the bundle (src/shared/common-english.ts reads this when it is set).
  define: { __COMMON_ENGLISH__: JSON.stringify(readFileSync(path.join(root, "src", "shared", "data", "common-english.txt"), "utf8")) },
  // The sources are CommonJS-style TypeScript: a few use __dirname and require, which an ES module does not have.
  banner: {
    js: [
      "import { createRequire as __createRequire } from 'node:module';",
      "import { fileURLToPath as __fileURLToPath } from 'node:url';",
      "import { dirname as __dirnameOf } from 'node:path';",
      "const require = __createRequire(import.meta.url);",
      "const __filename = __fileURLToPath(import.meta.url);",
      "const __dirname = __dirnameOf(__filename);",
    ].join("\n"),
  },
  logLevel: "warning",
  metafile: true,
});

// The word list is SCOWL's, which asks that its copyright and permission notice go with every copy: the file's own header (the
// lines that start with #) is written beside the bundle, and the release archive carries it (scripts/release/assemble.mjs).
const wordList = readFileSync(path.join(root, "src", "shared", "data", "common-english.txt"), "utf8");
const notice = wordList.split(/\r?\n/).filter((line) => line.startsWith("#")).map((line) => line.replace(/^# ?/, "")).join("\n");
writeFileSync(path.join(root, "dist", "THIRD-PARTY-SCOWL.txt"), `Word list in dist/cli.mjs: SCOWL (Spell Checker Oriented Word Lists), Kevin Atkinson, permissive licence.\n\n${notice}\n`);

const bytes = Object.values(result.metafile.outputs)[0].bytes;
console.log(`dist/cli.mjs  ${(bytes / 1024).toFixed(0)} KB  (esbuild ${esbuild.version})`);
