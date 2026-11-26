// pdf.js bootstrap. This module must be imported before "pdfjs-dist/web/pdf_viewer.mjs",
// which reads the core library from globalThis.pdfjsLib at evaluation time.
import * as pdfjsLib from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;
(globalThis as unknown as { pdfjsLib: typeof pdfjsLib }).pdfjsLib = pdfjsLib;

const assetBase = new URL("pdfjs/", document.baseURI).href;

/** Icons for annotations such as sticky notes. */
export const imageResourcesPath = `${assetBase}images/`;

/** Loading options that give full-fidelity rendering (CJK, standard fonts, JPX, ICC). */
export const documentAssetOptions = {
  cMapUrl: `${assetBase}cmaps/`,
  cMapPacked: true,
  standardFontDataUrl: `${assetBase}standard_fonts/`,
  wasmUrl: `${assetBase}wasm/`,
  iccUrl: `${assetBase}iccs/`,
  // Keeps the strict Content-Security-Policy intact (no `new Function`).
  isEvalSupported: false,
  // GPU-accelerated page canvases; otherwise pdf.js asks for CPU-only
  // ("willReadFrequently") canvases, which makes rendering and zooming slower.
  enableHWA: true,
};

export { pdfjsLib };
