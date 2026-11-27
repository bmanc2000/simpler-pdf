import type { PDFDocumentProxy } from "pdfjs-dist";
import { pdfjsLib } from "../../viewer/pdfjs";
import { printCanvasSize, type PageSize } from "./layout";
import type { SheetLayout } from "./sheet-layout";

export interface PrintRenderOptions {
  /** Raster resolution relative to the page's size on paper. 300 DPI is crisp on office printers. */
  dpi?: number;
  /** Upper bound on pixels per page image, to keep memory in check. */
  maxPixelsPerPage?: number;
  /** Include annotations (comments, stamps) and filled-in form fields. */
  annotations: boolean;
  /** Draw a thin border around each page (useful with several pages per sheet). */
  pageBorders?: boolean;
  signal?: AbortSignal;
  onProgress?(done: number, total: number): void;
}

export class PrintCancelledError extends Error {
  constructor() {
    super("Printing was cancelled");
    this.name = "PrintCancelledError";
  }
}

/** Every page's size in points, with its own rotation applied. */
export async function pageSizes(pdf: PDFDocumentProxy): Promise<PageSize[]> {
  const sizes: PageSize[] = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const { width, height } = (await pdf.getPage(n)).getViewport({ scale: 1 });
    sizes.push({ width, height });
  }
  return sizes;
}

const pt = (value: number) => `${Math.round(value * 1000) / 1000}pt`;

/**
 * Builds the print-only DOM inside `container`: one element per sheet of paper,
 * holding high-resolution images of its pages at the positions `layout` gives.
 * The caller then prints and calls the returned cleanup function.
 */
export async function preparePrint(pdf: PDFDocumentProxy, container: HTMLElement, layout: SheetLayout, options: PrintRenderOptions): Promise<() => void> {
  const dpi = options.dpi ?? 300;
  const maxPixels = options.maxPixelsPerPage ?? 5000 * 5000;
  const objectUrls: string[] = [];
  const style = document.createElement("style");
  const cleanup = () => {
    container.replaceChildren();
    style.remove();
    document.body.classList.remove("printing");
    for (const url of objectUrls) URL.revokeObjectURL(url);
  };

  try {
    const { width, height } = layout.paper;
    style.textContent = [
      `@page { size: ${pt(width)} ${pt(height)}; margin: 0; }`,
      // Whole CSS pixels tall: WebKitGTK paginates at whole pixels, so a sheet a fraction of a pixel
      // taller than the paper (A4 is 1122.5px) would spill onto an extra, blank page.
      `#${container.id} > .print-sheet { width: ${pt(width)}; height: ${Math.floor((height * 4) / 3)}px; }`,
    ].join("\n");
    document.head.append(style);

    const optionalContentConfigPromise = pdf.getOptionalContentConfig({ intent: "print" });
    const annotationMode = options.annotations ? pdfjsLib.AnnotationMode.ENABLE_STORAGE : pdfjsLib.AnnotationMode.DISABLE;
    const printAnnotationStorage = pdf.annotationStorage.print;
    const canvas = document.createElement("canvas");
    // CPU-backed: every page is read back with toBlob(), which is slow from a GPU canvas.
    const context = canvas.getContext("2d", { alpha: false, willReadFrequently: true })!;
    const total = layout.sheets.reduce((sum, sheet) => sum + sheet.length, 0);
    let done = 0;

    for (const placements of layout.sheets) {
      const sheet = document.createElement("div");
      sheet.className = "print-sheet";
      for (const placement of placements) {
        if (options.signal?.aborted) throw new PrintCancelledError();
        const page = await pdf.getPage(placement.page);
        const target = printCanvasSize(placement, dpi, maxPixels);
        canvas.width = target.width;
        canvas.height = target.height;
        context.fillStyle = "#fff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        // Render already rotated and scaled, so the image drops straight into its box.
        const viewport = page.getViewport({ scale: target.scale * placement.scale, rotation: (page.rotate + placement.rotate) % 360 });
        await page.render({ canvas, canvasContext: context, viewport, intent: "print", annotationMode, optionalContentConfigPromise, printAnnotationStorage }).promise;

        const blob = await new Promise<Blob>((resolve, reject) =>
          canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not encode page image"))), "image/png"),
        );
        const url = URL.createObjectURL(blob);
        objectUrls.push(url);
        const img = document.createElement("img");
        img.src = url;
        img.alt = "";
        Object.assign(img.style, { left: pt(placement.x), top: pt(placement.y), width: pt(placement.width), height: pt(placement.height) });
        if (options.pageBorders) img.style.outline = "0.5pt solid #000";
        await img.decode();
        sheet.append(img);
        page.cleanup();
        options.onProgress?.(++done, total);
      }
      container.append(sheet);
    }
    canvas.width = canvas.height = 0;
    document.body.classList.add("printing");
    return cleanup;
  } catch (error) {
    cleanup();
    throw error;
  }
}
