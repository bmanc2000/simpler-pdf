import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

// pdf.js ships global class names (.sidebar, .dialog, ...). Our stylesheet must
// not reuse any of them, or pdf.js rules leak into the app UI.
describe("styles.css", () => {
  it("does not reuse pdf.js class names", () => {
    const require = createRequire(import.meta.url);
    const ours = readFileSync(new URL("../../src/styles.css", import.meta.url), "utf8");
    const theirs = readFileSync(require.resolve("pdfjs-dist/web/pdf_viewer.css"), "utf8");
    const classes = (css: string) => new Set([...css.matchAll(/\.([a-zA-Z][\w-]*)/g)].map((m) => m[1]));
    const pdfjsClasses = classes(theirs);
    // Deliberate: styling pdf.js's own elements (e.g. the page shadow on .canvasWrapper).
    const allowed = new Set(["pdfViewer", "page", "canvasWrapper", "textLayer", "highlight", "selected"]);
    const collisions = [...classes(ours)].filter((name) => pdfjsClasses.has(name) && !allowed.has(name));
    expect(collisions).toEqual([]);
  });
});
