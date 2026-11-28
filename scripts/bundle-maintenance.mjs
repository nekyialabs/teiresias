/**
 * Bundle the maintenance programs an installed house may need, each into one file under dist/maintenance/ that runs with
 * plain `node` (no tsx, no repository, no node_modules at runtime), the way build-server.mjs bundles the command:
 *
 *   npm run bundle:maintenance
 *   node dist/maintenance/calibrate-embedder.mjs --home <folder> --mind SLUG
 *   node dist/maintenance/reembed-mind.mjs --home <folder> --mind SLUG --apply
 *   node dist/maintenance/measure-mind.mjs --home <folder> --mind SLUG
 *
 * They read the home as `teiresias backup` does (--home; src/install/home-minds.ts). The program's own files (the Postgres
 * bundle, migrations/postgres) are found by walking up from where the bundle sits, so keep dist/maintenance inside the app folder.
 * esbuild is the one tsx already depends on; it is found through tsx so no package is added. Nothing is minified.
 */
import { createRequire } from "node:module";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(root, "package.json"));
const esbuild = createRequire(require.resolve("tsx/package.json"))("esbuild");

const outdir = path.join(root, "dist", "maintenance");
mkdirSync(outdir, { recursive: true });

const result = await esbuild.build({
  entryPoints: {
    "calibrate-embedder": path.join(root, "scripts", "maintenance", "calibrate-embedder.ts"),
    "reembed-mind": path.join(root, "scripts", "maintenance", "reembed-mind.ts"),
    "reoffer-supersede": path.join(root, "scripts", "maintenance", "reoffer-supersede.ts"),
    "link-lesson-evidence": path.join(root, "scripts", "maintenance", "link-lesson-evidence.ts"),
    "measure-mind": path.join(root, "scripts", "maintenance", "measure-mind.ts"),
  },
  outdir,
  outExtension: { ".js": ".mjs" },
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  sourcemap: false,
  minify: false,
  legalComments: "none",
  external: ["pg-native"],
  // The cue's list of common English words travels inside the bundle (src/shared/common-english.ts reads this when it is set).
  define: { __COMMON_ENGLISH__: JSON.stringify(readFileSync(path.join(root, "src", "shared", "data", "common-english.txt"), "utf8")) },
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

for (const [file, output] of Object.entries(result.metafile.outputs)) {
  console.log(`${path.relative(root, path.join(root, file)).replaceAll("\\", "/")}  ${(output.bytes / 1024).toFixed(0)} KB  (esbuild ${esbuild.version})`);
}
