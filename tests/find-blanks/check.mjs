/**
 * Find blanks on this page, checked against worksheets made the way teachers
 * make them: HTML printed to PDF by Chromium, like a Google Doc or a page
 * saved from a browser. Each fixture says how many blanks it has and where a
 * few of them must be; the decoys page has heading underlines, a footer rule,
 * a bordered note and header rows that must not come back.
 *
 *   node tests/find-blanks/check.mjs
 *
 * The detector runs in Chromium against the browser build of pdf.js, exactly
 * as in the editor — including the pass that reads lines off a rendering of
 * the page, which needs a canvas. Uses the preinstalled Playwright Chromium.
 */
import { build } from "esbuild";
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";
import http from "node:http";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "find-blanks-"));
const pdfjsDir = path.join(root, "node_modules/pdfjs-dist/build");

fs.writeFileSync(path.join(tmp, "entry.js"), `
import * as pdfjs from ${JSON.stringify(path.join(pdfjsDir, "pdf.mjs"))};
import { detectFieldsOnPage } from ${JSON.stringify(path.join(root, "src/react-app/lib/formFields.ts"))};
pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
window.detect = async (url) => {
  const doc = await pdfjs.getDocument({ url, verbosity: 0 }).promise;
  const found = await detectFieldsOnPage(await doc.getPage(1));
  return found.map(({ x, y, w, h }) => ({ x, y, w, h }));
};`);
await build({
  entryPoints: [path.join(tmp, "entry.js")], bundle: true, format: "esm", logLevel: "error",
  alias: { "pdfjs-dist": path.join(pdfjsDir, "pdf.mjs") }, outfile: path.join(tmp, "app.js"),
});
fs.copyFileSync(path.join(pdfjsDir, "pdf.worker.min.mjs"), path.join(tmp, "pdf.worker.min.mjs"));
fs.writeFileSync(path.join(tmp, "index.html"), `<script type="module" src="app.js"></script>`);

const types = { ".js": "text/javascript", ".mjs": "text/javascript", ".html": "text/html", ".pdf": "application/pdf" };
const server = http.createServer((req, res) => {
  const file = path.join(tmp, path.basename(new URL(req.url, "http://x").pathname) || "index.html");
  if (!fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "content-type": types[path.extname(file)] ?? "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
}).listen(0);
const base = `http://localhost:${server.address().port}`;

/** count: exact number expected. has: [x, y] points (page units) that some blank must contain. */
const CASES = {
  "ruled-lines": { count: 4, has: [[300, 215], [300, 430]] },
  "prompt-boxes": { count: 7, has: [[300, 150], [300, 420]] },
  "label-cells": { count: 21, has: [[150, 100], [300, 500]] },
  "numbered-cells": { count: 12, has: [[100, 300], [200, 300], [400, 450], [450, 620]] },
  "painted-lines": { count: 4, has: [[300, 80], [300, 135], [300, 235]] },
  "detail-boxes": { count: 4, has: [[300, 150], [300, 230], [300, 400]] },
  "decoys": { count: 2 },
  "slide-frame": { count: 1 },
};

const browser = await chromium.launch(process.env.PW_CHROME ? { executablePath: process.env.PW_CHROME } : {});
const printer = await browser.newPage();
const tab = await browser.newPage();
await tab.goto(base + "/");
await tab.waitForFunction(() => window.detect);
let failed = 0;
for (const [name, want] of Object.entries(CASES)) {
  await printer.goto("file://" + path.join(here, "fixtures", `${name}.html`));
  await printer.pdf({ path: path.join(tmp, `${name}.pdf`), format: "Letter", preferCSSPageSize: true, printBackground: true,
    margin: { top: "0.4in", bottom: "0.4in", left: "0.4in", right: "0.4in" } });
  const found = await tab.evaluate((u) => window.detect(u), `/${name}.pdf`);
  const problems = [];
  if (found.length !== want.count) problems.push(`found ${found.length}, expected ${want.count}`);
  for (const [x, y] of want.has ?? []) {
    if (!found.some((f) => x >= f.x && x <= f.x + f.w && y >= f.y && y <= f.y + f.h)) problems.push(`nothing at (${x}, ${y})`);
  }
  console.log(`${problems.length ? "FAIL" : "ok  "} ${name}${problems.length ? ": " + problems.join("; ") : ` (${found.length})`}`);
  if (problems.length) failed++;
}
await browser.close();
server.close();
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
