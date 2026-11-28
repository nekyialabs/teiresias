/**
 * The program that `node dist/cli.mjs` runs (and `npm run teiresias` in a checkout): hands the real argument list,
 * environment and terminal to main() and exits with what it returns. Nothing else lives here, so everything the CLI
 * does can be run from a test with fakes.
 */
import { realpathSync } from "node:fs";
import { createInterface } from "node:readline";

import { main } from "./index";
import { InputClosed } from "./args";
import * as say from "../voice/cli";

// A reader that goes away (`teiresias status | head`) is not an error worth a stack trace.
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EPIPE") process.exit(process.exitCode ?? 0);
    throw error;
  });
}

main(process.argv.slice(2), {
  env: process.env,
  scriptPath: process.argv[1] ? realpathSync(process.argv[1]) : process.cwd(),
  io: {
    out: (line) => process.stdout.write(`${line}\n`),
    err: (line) => process.stderr.write(`${line}\n`),
    // A terminal can have its working line rewritten (art.ts); anything else is only ever given whole lines.
    ...(process.stdout.isTTY ? { tty: true, raw: (text: string) => void process.stdout.write(text) } : {}),
    // A question can be asked only where there is someone to answer it.
    ...(process.stdout.isTTY && process.stdin.isTTY
      ? {
          ask: (question: string) =>
            new Promise<string>((resolve, reject) => {
              const rl = createInterface({ input: process.stdin, output: process.stdout });
              let answered = false;
              // Ctrl-D (or a pipe that ends) closes the reader with the question still open: said, not waited on for ever.
              rl.once("close", () => {
                if (!answered) reject(new InputClosed());
              });
              rl.question(question, (answer) => {
                answered = true;
                rl.close();
                resolve(answer);
              });
            }),
        }
      : {}),
  },
}).then(
  (code) => {
    process.exitCode = code;
  },
  (error) => {
    process.stderr.write(`${say.STOPPED_UNEXPECTEDLY(error instanceof Error ? error.message.split("\n")[0] : "error")}\n`);
    process.exitCode = 1;
  },
);
