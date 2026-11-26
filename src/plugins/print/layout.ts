export interface PageSize {
  /** Width in PDF points (1/72 inch), after applying the page's rotation. */
  width: number;
  height: number;
}

/** Canvas size for printing a page box at `dpi`, capped to `maxPixels` total. */
export function printCanvasSize(page: PageSize, dpi: number, maxPixels: number): { width: number; height: number; scale: number } {
  let scale = dpi / 72;
  const pixels = page.width * scale * page.height * scale;
  if (pixels > maxPixels) scale *= Math.sqrt(maxPixels / pixels);
  return { width: Math.floor(page.width * scale), height: Math.floor(page.height * scale), scale };
}
