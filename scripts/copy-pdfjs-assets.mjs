// Copies the pdf.js runtime assets (CMaps, standard fonts, ICC profiles, wasm
// decoders and annotation icons) into public/ so they ship with the renderer. Without these,
// CJK text, non-embedded fonts and JPEG2000 images render poorly or not at all.
import { cp, mkdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = path.dirname(fileURLToPath(new URL("../package.json", import.meta.url)));
const pdfjsDir = path.dirname(require.resolve("pdfjs-dist/package.json"));
const outDir = path.join(root, "public", "pdfjs");

await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });
for (const dir of ["cmaps", "standard_fonts", "iccs", "wasm"]) {
  await cp(path.join(pdfjsDir, dir), path.join(outDir, dir), { recursive: true });
}
// Icons used by the annotation layer (sticky notes, etc.).
await cp(path.join(pdfjsDir, "web", "images"), path.join(outDir, "images"), { recursive: true });
console.log(`pdf.js assets copied to ${path.relative(root, outDir)}`);
