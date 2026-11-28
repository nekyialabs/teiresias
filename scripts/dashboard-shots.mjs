/**
 * Screenshots of every dashboard page, at desktop and phone size, with the checks a person would make by eye:
 * no error in the console, nothing wider than a phone's screen, and every page actually drawn (not the gate, not
 * an error note). Run it against `npm run dashboard:preview`:
 *
 *   npm run dashboard:preview &            # wait for "ready"
 *   npm run dashboard:shots                # writes dashboard-shots/<size>-<page>.png, exits 1 on a problem
 *   npm run dashboard:shots -- --base http://localhost:9000 --out /tmp/shots --slug SILAS
 *
 * Needs Playwright with a Chromium (`npm i -D playwright && npx playwright install chromium` once, if it is not
 * already on the machine). It is not part of `npm test`: it needs a running preview and a browser.
 */

import { mkdir } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const arg = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 && process.argv[at + 1] ? process.argv[at + 1] : fallback;
};
const base = arg("base", "http://localhost:8798");
const out = path.resolve(arg("out", "dashboard-shots"));

let chromium;
try {
  ({ chromium } = require("playwright"));
} catch {
  console.error("Playwright is not installed: npm i -D playwright && npx playwright install chromium");
  process.exit(2);
}

const home = await (await fetch(`${base}/api/admin/pride/home`)).json();
const slug = arg("slug", home.minds?.[0]?.slug);
const PAGES = [
  ["house", "/"],
  ["self", `/minds/${slug}`],
  ["now", `/minds/${slug}/now`],
  ["rising", `/minds/${slug}/rising`],
  ["deep", `/minds/${slug}/deep`],
  ["floor", `/minds/${slug}/floor`],
  ["settings", `/minds/${slug}/settings`],
  ["system", "/system"],
];
const SIZES = [
  ["desktop", { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }],
  ["phone", { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }],
];

await mkdir(out, { recursive: true });
const browser = await chromium.launch();
const problems = [];
for (const [size, options] of SIZES) {
  const context = await browser.newContext({ ...options, reducedMotion: "reduce" });
  const page = await context.newPage();
  let errors = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(String(e)));
  for (const [name, route] of PAGES) {
    errors = [];
    await page.goto(base + route, { waitUntil: "networkidle" });
    await page.waitForTimeout(800);
    const file = path.join(out, `${size}-${name}.png`);
    await page.screenshot({ path: file, fullPage: true });
    const found = await page.evaluate(() => ({
      wide: document.documentElement.scrollWidth - window.innerWidth,
      gated: location.pathname.startsWith("/signin") || location.pathname.startsWith("/setup"),
      failed: [...document.querySelectorAll('[role="alert"]')].map((n) => n.textContent?.trim()).filter(Boolean),
    }));
    // A 503 from a part the preview does not run (updates, the scheduler) is the preview's, not the page's.
    const real = errors.filter((e) => !/status of 503/.test(e));
    if (found.gated) problems.push(`${size} ${name}: sent to ${await page.evaluate(() => location.pathname)}`);
    if (found.wide > 1) problems.push(`${size} ${name}: ${found.wide}px wider than the screen`);
    if (real.length) problems.push(`${size} ${name}: console: ${real.slice(0, 3).join(" | ")}`);
    // Looking for updates needs the installed house; the preview says so, and that is not the page's fault.
    for (const text of found.failed.filter((t) => !/Looking for updates is not on this server/.test(t))) problems.push(`${size} ${name}: says "${text.slice(0, 120)}"`);
    console.log(`${size.padEnd(7)} ${name.padEnd(8)} ${path.relative(process.cwd(), file)}`);
  }
  await context.close();
}
await browser.close();
if (problems.length) {
  console.log(`\n${problems.length} to look at:\n${problems.map((p) => `  ${p}`).join("\n")}`);
  process.exit(1);
}
console.log("\nEvery page drawn, no console errors, nothing wider than a phone.");
