import path from "node:path";
import { fileURLToPath } from "node:url";

export const isWindows = process.platform === "win32";
export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
export const fixtures = path.join(root, "tests/fixtures");
export const artifacts = path.join(root, "tests/e2e/artifacts");
export const fixture = (name) => path.join(fixtures, name);

/** The debug build from `npx tauri build --debug --no-bundle`; SIMPLER_PDF_APP overrides it. */
export const application =
  process.env.SIMPLER_PDF_APP ||
  path.join(process.env.CARGO_TARGET_DIR || path.join(root, "src-tauri/target"), "debug", isWindows ? "simpler-pdf.exe" : "simpler-pdf");
