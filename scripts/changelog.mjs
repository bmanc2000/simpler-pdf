// Prints a version's section of CHANGELOG.md (without its heading). The release workflow
// uses it for the GitHub release and, through latest.json, the app's update dialog.
//
//   node scripts/changelog.mjs 1.4.0
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The text under "## <version>" (a date or other words may follow it); throws if there is none. */
export function changelogSection(markdown, version) {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const start = lines.findIndex((line) => line.startsWith("## ") && line.slice(3).trim().split(/\s+/)[0] === version);
  if (start === -1) throw new Error(`CHANGELOG.md has no section "## ${version}"`);
  const length = lines.slice(start + 1).findIndex((line) => /^##? /.test(line));
  const text = lines
    .slice(start + 1, length === -1 ? undefined : start + 1 + length)
    .join("\n")
    .trim();
  if (!text) throw new Error(`CHANGELOG.md's section "## ${version}" is empty`);
  return text;
}

export const readChangelog = () => readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8");

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    if (!process.argv[2]) throw new Error("Usage: node scripts/changelog.mjs <version>");
    console.log(changelogSection(readChangelog(), process.argv[2]));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
