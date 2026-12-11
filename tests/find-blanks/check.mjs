/**
 * Find blanks on this page, checked against worksheets made the way teachers
 * make them: HTML printed to PDF by Chromium, like a Google Doc or a page
 * saved from a browser. Each fixture says how many blanks it has and where a
 * few of them must be; the decoys page has heading underlines, a footer rule,
 * a bordered note and header rows that must not come back.
 *
 *   node tests/find-blanks/check.mjs
 *
 * Needs the preinstalled Playwright Chromium (or PW_CHROME) to print the PDFs.
 */
import { build } from "esbuild";
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "find-blanks-"));
const pdfjsPath = path.join(root, "node_modules/pdfjs-dist/legacy/build/pdf.mjs");

await build({
  entryPoints: [path.join(root, "src/react-app/lib/formFields.ts")],
  bundle: true, format: "esm", platform: "node", logLevel: "error",
  alias: { "pdfjs-dist": pdfjsPath },
  outfile: path.join(tmp, "formFields.mjs"),
});
const { detectFieldsOnPage } = await import(path.join(tmp, "formFields.mjs"));
const pdfjs = await import(pdfjsPath);

/** count: exact number expected. has: [x, y] points (page units) that some blank must contain. */
const CASES = {
  "ruled-lines": { count: 4, has: [[300, 215], [300, 430]] },
  "prompt-boxes": { count: 7, has: [[300, 150], [300, 420]] },
  "label-cells": { count: 21, has: [[150, 100], [300, 500]] },
  "numbered-cells": { count: 12, has: [[100, 300], [200, 300], [400, 450], [450, 620]] },
  "decoys": { count: 2 },
  "slide-frame": { count: 1 },
};

const browser = await chromium.launch(process.env.PW_CHROME ? { executablePath: process.env.PW_CHROME } : {});
const tab = await browser.newPage();
let failed = 0;
for (const [name, want] of Object.entries(CASES)) {
  const pdf = path.join(tmp, `${name}.pdf`);
  await tab.goto("file://" + path.join(here, "fixtures", `${name}.html`));
  await tab.pdf({ path: pdf, format: "Letter", preferCSSPageSize: true, printBackground: true,
    margin: { top: "0.4in", bottom: "0.4in", left: "0.4in", right: "0.4in" } });
  const doc = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(pdf)), verbosity: 0 }).promise;
  const found = await detectFieldsOnPage(await doc.getPage(1));
  const problems = [];
  if (found.length !== want.count) problems.push(`found ${found.length}, expected ${want.count}`);
  for (const [x, y] of want.has ?? []) {
    if (!found.some((f) => x >= f.x && x <= f.x + f.w && y >= f.y && y <= f.y + f.h)) problems.push(`nothing at (${x}, ${y})`);
  }
  console.log(`${problems.length ? "FAIL" : "ok  "} ${name}${problems.length ? ": " + problems.join("; ") : ` (${found.length})`}`);
  if (problems.length) failed++;
}
await browser.close();
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
