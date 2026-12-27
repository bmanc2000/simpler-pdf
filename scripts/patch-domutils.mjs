// Dev only (the e2e tooling: webdriverio -> cheerio -> cheerio-select -> css-select). package.json
// overrides force domutils 4.1+ there, because every earlier release has security advisories. But
// domutils 4 no longer re-exports domhandler's isTag, which cheerio-select 2.1.0 (the latest) and
// css-select 5 (the newest it works with) still take from domutils, so add that export back.
// Remove this, and the overrides, once cheerio's selector packages work with domutils 4 by themselves.
import { existsSync } from "node:fs";
import { appendFile, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const EXPORT = 'export { isTag } from "domhandler";';
const modules = fileURLToPath(new URL("../node_modules", import.meta.url));

// Every installed copy: npm decides which ones are hoisted.
for (const entry of existsSync(modules) ? await readdir(modules, { recursive: true }) : []) {
  if (!/(^|[\\/])domutils[\\/]package\.json$/.test(entry)) continue;
  const dir = path.join(modules, path.dirname(entry));
  const { version } = JSON.parse(await readFile(path.join(dir, "package.json"), "utf8"));
  if (!version.startsWith("4.")) continue;
  const index = path.join(dir, "dist", "index.js");
  if ((await readFile(index, "utf8")).includes(EXPORT)) continue;
  await appendFile(index, `\n${EXPORT}\n`);
  console.log(`added isTag back to ${path.relative(modules, dir)} ${version}`);
}
